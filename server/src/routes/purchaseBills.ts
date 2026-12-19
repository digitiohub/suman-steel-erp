// Phase 3c — the purchase bill (B01–B14, F01–F03, A01–A04). Migration 022 holds the rules; this file takes the
// screen's words, checks the amounts as text, and lets the database refuse what it must.
//
//   purchase.bill.create    enter, change a draft, submit, cancel a draft, ask for a correction after posting
//   purchase.bill.approve   return for correction, approve and post (never the person who entered or submitted it, A01),
//                           decide a correction after posting (never the person who asked, A04)
//   Owner                   release the GRNs held by another person's draft (B02); GST override (B06)
// Nothing is deleted: a draft is cancelled with a reason; a posted bill is changed only by a debit note or an amendment.

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { parseDecimal, tooManyDecimals } from '../decimal.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, isoDate, needReason, notFound } from '../purchase/lines.js';
import { documentHistory } from './requisitions.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

// Bills are money documents (RP10): read only by those who enter or approve them, never by report readers alone.
export const READ_BILLS = 'any:purchase.bill.create|purchase.bill.approve';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const listQuery = {
  type: 'object',
  properties: { q: { type: 'string', maxLength: 100 }, status: { type: 'string', maxLength: 20 }, page: { type: 'integer', minimum: 1, maximum: 100000 }, pageSize: { type: 'integer', minimum: 5, maximum: 200 } },
  additionalProperties: true,
};

export const BILL_WORDS: Record<string, string> = { draft: 'Draft', submitted: 'Waiting for approval', posted: 'Posted', cancelled: 'Cancelled' };
const KINDS = ['material', 'expense'] as const;
const UNITS = ['kg', 'pcs', 'bar', 'm', 'nos'] as const;
const GST_RATES = ['0', '0.1', '0.25', '1.5', '3', '5', '12', '18', '28', '40'];

interface LineInput {
  grnLineId: number | null;
  description: string;
  hsnId: number | null;
  unit: (typeof UNITS)[number] | null;
  quantity: string | null;
  weightKg: string | null;
  weightSource: 'vendor' | 'ours';
  weightReason: string | null;
  rate: string;
  gstRateOverride: string | null;
}
interface ChargeInput {
  chargeId: number;
  amount: string;
  addToLanded: boolean;
}
interface BillInput {
  kind: (typeof KINDS)[number];
  vendorId: number;
  vendorInvoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  supplyState: string | null;
  transporterId: number | null;
  lrNo: string | null;
  vehicleNo: string | null;
  remarks: string | null;
  gstOverrideReason: string | null;
  grnIds: number[];
  lines: LineInput[];
  charges: ChargeInput[];
}

/** An amount or weight sent as text, counted on the text (CLAUDE.md). */
export function decimalField(v: unknown, places: number, label: string, errors: Record<string, string>, key: string, required: boolean): string | null {
  const d = parseDecimal(v, places);
  if (d === null) {
    if (required) errors[key] = `Enter the ${label}.`;
    return null;
  }
  if (!d.ok) {
    errors[key] = d.reason === 'not-text' ? `Send the ${label} as text.` : d.reason === 'places' ? tooManyDecimals(`The ${label}`, String(v), places) : `The ${label} is a number, for example 95.50.`;
    return null;
  }
  if (d.units === 0n) errors[key] = `The ${label} must be more than zero.`;
  if (d.value.split('.')[0]!.length > 11) errors[key] = `The ${label} is too large.`;
  return d.value;
}

export function checkBillInput(raw: Record<string, unknown>, today: string): BillInput {
  const errors: Record<string, string> = {};
  const kind = clean(raw.kind) as (typeof KINDS)[number];
  if (!KINDS.includes(kind)) errors.kind = 'Choose a material bill or an expense bill (B01).';
  const vendorId = idOf(raw.vendorId);
  if (!vendorId) errors.vendorId = 'Choose the vendor.';
  const vendorInvoiceNo = clean(raw.vendorInvoiceNo);
  if (!vendorInvoiceNo) errors.vendorInvoiceNo = 'Enter the vendor’s invoice number (B08).';
  else if (vendorInvoiceNo.length > 40) errors.vendorInvoiceNo = 'The invoice number is longer than 40 characters.';
  const invoiceDate = isoDate(raw.invoiceDate);
  if (!invoiceDate) errors.invoiceDate = 'Enter the invoice date (B09).';
  else if (invoiceDate > today) errors.invoiceDate = 'The invoice date is in the future (B09).';
  const dueDate = isoDate(raw.dueDate);
  if (!dueDate) errors.dueDate = 'Enter the due date: it is compulsory (B10).';
  else if (invoiceDate && dueDate < invoiceDate) errors.dueDate = 'The due date is before the invoice date (B10).';
  const supplyState = clean(raw.supplyState) || null;
  if (supplyState && !/^\d{2}$/.test(supplyState)) errors.supplyState = 'The supplier’s state is a two-digit GST state code, for example 27 (B06).';
  const transporterId = raw.transporterId == null || raw.transporterId === '' ? null : idOf(raw.transporterId);
  if (raw.transporterId != null && raw.transporterId !== '' && !transporterId) errors.transporterId = 'Choose the transporter from the list.';
  const lrNo = clean(raw.lrNo) || null;
  const vehicleNo = clean(raw.vehicleNo) || null;
  const remarks = clean(raw.remarks) || null;
  if (lrNo && lrNo.length > 40) errors.lrNo = 'The LR number is longer than 40 characters.';
  if (vehicleNo && vehicleNo.length > 20) errors.vehicleNo = 'The vehicle number is longer than 20 characters.';
  if (remarks && remarks.length > 500) errors.remarks = 'The remarks are longer than 500 characters.';
  const gstOverrideReason = clean(raw.gstOverrideReason) || null;
  if (gstOverrideReason && (gstOverrideReason.length < 8 || gstOverrideReason.length > 300)) errors.gstOverrideReason = 'Give the reason for the GST override in 8 to 300 characters (B06).';

  const grnIds = Array.isArray(raw.grnIds) ? raw.grnIds.map(idOf) : [];
  if (grnIds.some((g) => g === null)) errors.grnIds = 'A GRN on the bill is not valid.';
  if (kind === 'material' && grnIds.length === 0) errors.grnIds = 'A material bill is made from one or more GRNs (B01).';

  const lines: LineInput[] = [];
  const rawLines = Array.isArray(raw.lines) ? (raw.lines as Record<string, unknown>[]) : [];
  if (rawLines.length > 200) errors.lines = 'A bill has at most 200 lines.';
  rawLines.slice(0, 200).forEach((l, i) => {
    const n = i + 1;
    const key = (f: string) => `lines.${i}.${f}`;
    const grnLineId = l.grnLineId == null || l.grnLineId === '' ? null : idOf(l.grnLineId);
    if (kind === 'material' && !grnLineId) errors[key('grnLineId')] = `Line ${n}: a material line belongs to a GRN line (B01).`;
    if (kind === 'expense' && grnLineId) errors[key('grnLineId')] = `Line ${n}: an expense bill has no GRN lines (B01).`;
    const unit = (clean(l.unit) || null) as LineInput['unit'];
    if (unit && !UNITS.includes(unit)) errors[key('unit')] = `Line ${n}: choose kg, pcs, bar, m or nos.`;
    const description = clean(l.description);
    if (kind === 'expense' && !description) errors[key('description')] = `Line ${n}: say what the bill is for.`;
    const hsnId = l.hsnId == null || l.hsnId === '' ? null : idOf(l.hsnId);
    if (kind === 'expense' && !hsnId) errors[key('hsnId')] = `Line ${n}: choose the SAC of the service.`;
    const quantity = decimalField(l.quantity, 3, `quantity of line ${n}`, errors, key('quantity'), kind === 'expense');
    const weightKg = decimalField(l.weightKg, 3, `billed kg of line ${n}`, errors, key('weightKg'), false);
    const rate = decimalField(l.rate, 2, `rate of line ${n}`, errors, key('rate'), true);
    const weightSource = clean(l.weightSource) === 'ours' ? 'ours' : 'vendor';
    const weightReason = clean(l.weightReason) || null;
    if (weightSource === 'ours' && !weightReason) errors[key('weightReason')] = `Line ${n}: say why our weight is used instead of the vendor’s (B04).`;
    const gstRateOverride = clean(l.gstRateOverride) || null;
    if (gstRateOverride && !GST_RATES.includes(String(Number(gstRateOverride)))) errors[key('gstRateOverride')] = `Line ${n}: not a GST rate.`;
    lines.push({ grnLineId, description, hsnId, unit, quantity, weightKg, weightSource, weightReason, rate: rate ?? '0', gstRateOverride });
  });
  if (kind === 'expense' && lines.length === 0) errors.lines = 'Add at least one line.';

  const charges: ChargeInput[] = [];
  (Array.isArray(raw.charges) ? (raw.charges as Record<string, unknown>[]) : []).slice(0, 50).forEach((c, i) => {
    const chargeId = idOf(c.chargeId);
    if (!chargeId) errors[`charges.${i}.chargeId`] = `Charge ${i + 1}: choose the charge.`;
    const amount = decimalField(c.amount, 2, `amount of charge ${i + 1}`, errors, `charges.${i}.amount`, true);
    charges.push({ chargeId: chargeId ?? 0, amount: amount ?? '0', addToLanded: c.addToLanded === true });
  });

  if (Object.keys(errors).length > 0) throw new FieldsError(errors, `Some details need correcting — ${Object.values(errors).slice(0, 3).join(' ')}`);
  return { kind, vendorId: vendorId!, vendorInvoiceNo, invoiceDate: invoiceDate!, dueDate: dueDate!, supplyState, transporterId, lrNo, vehicleNo, remarks, gstOverrideReason, grnIds: grnIds as number[], lines, charges };
}

export function registerPurchaseBillRoutes(app: FastifyInstance): void {
  const LIST_COLUMNS = `b.id::int AS id, b.number, b.status, b.kind, b.vendor_id::int AS "vendorId", v.legal_name AS vendor, b.vendor_invoice_no AS "invoiceNo",
         to_char(b.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(b.due_date, 'YYYY-MM-DD') AS "dueDate", t.grand_total::text AS "grandTotal",
         u.full_name AS "enteredBy", CASE WHEN b.status = 'posted' THEN erp.bill_balance(b.id)::text END AS balance`;
  const LIST_FROM = `FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id JOIN erp.app_user u ON u.id = b.created_by CROSS JOIN LATERAL erp.bill_totals(b.id) t`;

  app.get<{ Querystring: { q?: string; status?: string; page?: number; pageSize?: number } }>(
    '/purchase-bills',
    { config: { permission: READ_BILLS }, schema: { querystring: listQuery } },
    async (request) => {
      const { page, pageSize } = paging(request.query);
      const q = clean(request.query.q);
      const status = Object.keys(BILL_WORDS).includes(request.query.status ?? '') ? request.query.status : null;
      const where = `($1 = '' OR b.number ILIKE $2 OR b.vendor_invoice_no ILIKE $2 OR v.legal_name ILIKE $2) AND ($3::text IS NULL OR b.status = $3)`;
      const [list, total] = await Promise.all([
        app.db.query(`SELECT ${LIST_COLUMNS} ${LIST_FROM} WHERE ${where} ORDER BY b.id DESC LIMIT $4 OFFSET $5`, [q, likePattern(q), status, pageSize, (page - 1) * pageSize]),
        app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id WHERE ${where}`, [q, likePattern(q), status]),
      ]);
      return { bills: list.rows.map((r) => ({ ...r, statusLabel: BILL_WORDS[r.status as string] })), total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'purchase.bill.create') } };
    },
  );

  // What the bill form offers: vendors that can be billed (any active vendor), transporters, the confirmed purchase charges and the SACs of services.
  app.get('/purchase-bills/choices', { config: { permission: 'any:purchase.bill.create|purchase.bill.approve' } }, async () => {
    const [vendors, transporters, charges, sacs] = await Promise.all([
      app.db.query(`SELECT v.id::int AS id, v.code, v.legal_name AS name, v.state_code AS "stateCode", v.credit_days AS "creditDays" FROM erp.vendor v WHERE v.status = 'active' AND v.replaced_by_id IS NULL ORDER BY v.legal_name`),
      app.db.query(`SELECT v.id::int AS id, v.legal_name AS name FROM erp.vendor v WHERE v.status = 'active' AND EXISTS (SELECT 1 FROM erp.list_entry e WHERE e.id = ANY (v.type_ids) AND e.name = 'Transporter') ORDER BY v.legal_name`),
      app.db.query(`SELECT c.id::int AS id, c.name, c.add_to_landed_cost AS "addToLanded", c.itc_blocked AS "itcBlocked" FROM erp.charge c WHERE c.is_active AND c.confirmed_at IS NOT NULL AND c.applies_to IN ('purchase', 'both') ORDER BY c.name`),
      app.db.query(`SELECT h.id::int AS id, h.code, h.description FROM erp.hsn_code h WHERE h.kind = 'SAC' AND h.status = 'verified' ORDER BY h.code`),
    ]);
    return { vendors: vendors.rows, transporters: transporters.rows, charges: charges.rows, sacs: sacs.rows };
  });

  // The GRNs of a vendor that can still be billed (B02): posted, and not held by a live bill.
  app.get<{ Querystring: { vendorId?: number } }>(
    '/purchase-bills/available-grns',
    { config: { permission: 'purchase.bill.create' }, schema: { querystring: { type: 'object', properties: { vendorId: id }, required: ['vendorId'] } } },
    async (request) => {
      const { rows } = await app.db.query(
        `SELECT g.id::int AS id, g.number, to_char(g.grn_date, 'YYYY-MM-DD') AS "grnDate", g.challan_no AS "challanNo",
                (SELECT sum(k.gross)::text FROM erp.grn_line l CROSS JOIN LATERAL erp.grn_line_kg(l.id) k WHERE l.grn_id = g.id) AS "kg",
                coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'lineNo', l.line_no, 'product', erp.product_label(l.product_id), 'unit', l.unit, 'rateBasis', l.rate_basis,
                                                              'orderRate', l.rate::text, 'receivedQty', l.received_qty::text, 'vendorKg', l.vendor_weight_kg::text, 'actualKg', l.actual_weight_kg::text) ORDER BY l.line_no)
                            FROM erp.grn_line l WHERE l.grn_id = g.id), '[]'::jsonb) AS lines
           FROM erp.grn g
          WHERE g.vendor_id = $1 AND g.status = 'posted' AND NOT EXISTS (SELECT 1 FROM erp.purchase_bill_grn h WHERE h.grn_id = g.id AND h.active)
          ORDER BY g.id DESC LIMIT 100`,
        [request.query.vendorId],
      );
      return { grns: rows };
    },
  );

  async function billBody(billId: number, request: import('fastify').FastifyRequest) {
    const head = await app.db.query(
      `SELECT b.id::int AS id, b.number, b.status, b.kind, b.vendor_id::int AS "vendorId", v.legal_name AS vendor, v.code AS "vendorCode", v.gstin AS "vendorGstin",
              b.vendor_invoice_no AS "invoiceNo", to_char(b.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(b.due_date, 'YYYY-MM-DD') AS "dueDate",
              to_char(b.bill_date, 'YYYY-MM-DD') AS "billDate", b.supply_state AS "supplyState", b.inter_state AS "interState", b.gst_override_reason AS "gstOverrideReason",
              b.transporter_id::int AS "transporterId", tr.legal_name AS transporter, b.lr_no AS "lrNo", b.vehicle_no AS "vehicleNo", b.remarks, b.return_note AS "returnNote",
              b.status_reason AS "statusReason", b.created_by::int AS "createdById", b.submitted_by::int AS "submittedById",
              cu.full_name AS "enteredBy", su.full_name AS "submittedBy", pu.full_name AS "postedBy", b.row_version::int AS "rowVersion",
              erp.bill_problems(b.id, b.kind, b.vendor_id, b.invoice_date, b.bill_date, b.supply_state, b.gst_override_by IS NOT NULL) AS problems
         FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id JOIN erp.app_user cu ON cu.id = b.created_by
         LEFT JOIN erp.vendor tr ON tr.id = b.transporter_id LEFT JOIN erp.app_user su ON su.id = b.submitted_by LEFT JOIN erp.app_user pu ON pu.id = b.posted_by WHERE b.id = $1`,
      [billId],
    );
    const b = head.rows[0];
    if (!b) throw notFound('bill');
    const [grns, lines, charges, totals, amendments] = await Promise.all([
      app.db.query(`SELECT g.id::int AS id, g.number, g.challan_no AS "challanNo", h.active FROM erp.purchase_bill_grn h JOIN erp.grn g ON g.id = h.grn_id WHERE h.bill_id = $1 AND h.active ORDER BY g.id`, [billId]),
      app.db.query(
        `SELECT c.id::int AS id, c.line_no AS "lineNo", c.grn_line_id::int AS "grnLineId", g.number AS grn, c.description, c.hsn_id::int AS "hsnId", c.unit, c.quantity::text AS quantity,
                c.length_mm::text AS "lengthMm", c.weight_kg::text AS "weightKg", c.weight_source AS "weightSource", c.weight_reason AS "weightReason", c.rate_basis AS "rateBasis",
                c.rate::text AS rate, c.order_rate::text AS "orderRate", coalesce(c.order_rate IS NOT NULL AND c.rate > c.order_rate, false) AS "aboveOrder",
                c.rate_approved_by IS NOT NULL AS "rateAccepted", c.gst_rate::text AS "gstRate", c.gst_rate_override::text AS "gstRateOverride", c.amount::text AS amount,
                c.cgst::text AS cgst, c.sgst::text AS sgst, c.igst::text AS igst,
                ll.accepted_kg::text AS "acceptedKg", ll.charges::text AS "landedCharges", ll.freight::text AS "landedFreight", ll.landed_total::text AS "landedTotal", ll.landed_per_kg::text AS "landedPerKg"
           FROM erp.purchase_bill_line_calc c LEFT JOIN erp.grn_line gl ON gl.id = c.grn_line_id LEFT JOIN erp.grn g ON g.id = gl.grn_id
           LEFT JOIN erp.bill_line_landed ll ON ll.bill_line_id = c.id WHERE c.bill_id = $1 ORDER BY c.line_no`,
        [billId],
      ),
      app.db.query(
        `SELECT c.id::int AS id, c.charge_id::int AS "chargeId", c.charge_name AS name, c.amount::text AS amount, c.add_to_landed AS "addToLanded", c.itc_blocked AS "itcBlocked",
                c.gst_rate::text AS "gstRate", c.cgst::text AS cgst, c.sgst::text AS sgst, c.igst::text AS igst FROM erp.purchase_bill_charge_calc c WHERE c.bill_id = $1 ORDER BY c.id`,
        [billId],
      ),
      app.db.query(`SELECT taxable::text, cgst::text, sgst::text, igst::text, round_off::text AS "roundOff", grand_total::text AS "grandTotal", complete FROM erp.bill_totals($1)`, [billId]),
      app.db.query(
        `SELECT a.id::int AS id, a.status, a.reason, a.new_invoice_no AS "newInvoiceNo", to_char(a.new_invoice_date, 'YYYY-MM-DD') AS "newInvoiceDate", a.new_lr_no AS "newLrNo",
                a.new_vehicle_no AS "newVehicleNo", a.new_remarks AS "newRemarks", a.new_transporter_id::int AS "newTransporterId", ru.full_name AS "requestedBy", a.requested_by::int AS "requestedById",
                du.full_name AS "decidedBy", a.decision_note AS "decisionNote"
           FROM erp.purchase_bill_amendment a JOIN erp.app_user ru ON ru.id = a.requested_by LEFT JOIN erp.app_user du ON du.id = a.decided_by WHERE a.bill_id = $1 ORDER BY a.id DESC`,
        [billId],
      ),
    ]);
    const me = request.user!.id;
    const posted = b.status === 'posted';
    return {
      bill: { ...b, statusLabel: BILL_WORDS[b.status as string], balance: posted ? (await app.db.query<{ b: string }>('SELECT erp.bill_balance($1)::text AS b', [billId])).rows[0]!.b : null },
      grns: grns.rows,
      lines: lines.rows,
      charges: charges.rows,
      totals: totals.rows[0],
      amendments: amendments.rows,
      may: {
        edit: b.status === 'draft' && may(request, 'purchase.bill.create'),
        submit: b.status === 'draft' && may(request, 'purchase.bill.create'),
        return: b.status === 'submitted' && (may(request, 'purchase.bill.approve') || may(request, 'purchase.bill.create')),
        post: b.status === 'submitted' && may(request, 'purchase.bill.approve') && me !== b.createdById && me !== b.submittedById,
        cancel: b.status === 'draft' && may(request, 'purchase.bill.create'),
        amend: posted && may(request, 'purchase.bill.create'),
        decide: posted && may(request, 'purchase.bill.approve'),
        release: b.status === 'draft' && request.user!.isOwner,
      },
    };
  }

  app.get<{ Params: { id: number } }>('/purchase-bills/:id', { config: { permission: READ_BILLS }, schema: { params: idParams } }, async (request) => billBody(request.params.id, request));
  app.get<{ Params: { id: number } }>('/purchase-bills/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await documentHistory(app, 'purchase_bill', request.params.id),
  }));

  /** Saves a draft: the header, the GRNs it holds, its lines and its charges. A GRN left out is released; one added is held (B02). */
  async function saveBill(db: pg.PoolClient, billId: number | null, input: BillInput, userId: number, isOwner: boolean, today: string): Promise<number> {
    const vendor = await db.query<{ state_code: string }>('SELECT state_code FROM erp.vendor WHERE id = $1', [input.vendorId]);
    if (!vendor.rows[0]) throw notFound('vendor');
    const supply = input.supplyState ?? vendor.rows[0].state_code;
    if (input.gstOverrideReason && !isOwner) throw new FlowError(403, 'Only an Owner can override the GST of a bill (B06).');
    const override = input.gstOverrideReason ? userId : null;
    if (billId === null) {
      const r = await db.query<{ id: number }>(
        `INSERT INTO erp.purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, transporter_id, lr_no, vehicle_no, remarks,
                                        gst_override_by, gst_override_reason, created_by)
         VALUES ($1, $2, $3, $4, $5::date, $6::date, $7::date, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id::int AS id`,
        [await companyId(db), input.kind, input.vendorId, input.vendorInvoiceNo, input.invoiceDate, today, input.dueDate, supply, input.transporterId, input.lrNo, input.vehicleNo, input.remarks, override, input.gstOverrideReason, userId],
      );
      billId = r.rows[0]!.id;
    } else {
      const cur = await db.query<{ status: string; kind: string }>('SELECT status, kind FROM erp.purchase_bill WHERE id = $1 FOR UPDATE', [billId]);
      if (!cur.rows[0]) throw notFound('bill');
      if (cur.rows[0].status !== 'draft') throw new FlowError(409, 'Only a draft bill is changed. A submitted bill is returned for correction first (A02).');
      if (cur.rows[0].kind !== input.kind) throw new FlowError(409, 'A bill cannot change from material to expense or back (B01).');
      await db.query(
        `UPDATE erp.purchase_bill SET vendor_id = $2, vendor_invoice_no = $3, invoice_date = $4::date, due_date = $5::date, supply_state = $6, transporter_id = $7, lr_no = $8, vehicle_no = $9,
                remarks = $10, gst_override_by = coalesce($11, gst_override_by), gst_override_reason = coalesce($12, gst_override_reason) WHERE id = $1`,
        [billId, input.vendorId, input.vendorInvoiceNo, input.invoiceDate, input.dueDate, supply, input.transporterId, input.lrNo, input.vehicleNo, input.remarks, override, input.gstOverrideReason],
      );
    }
    // GRNs: release the ones taken off, hold the new ones.
    const held = await db.query<{ grn_id: number }>('SELECT grn_id::int AS grn_id FROM erp.purchase_bill_grn WHERE bill_id = $1 AND active', [billId]);
    const had = new Set(held.rows.map((r) => r.grn_id));
    const want = new Set(input.grnIds);
    for (const g of had) {
      if (!want.has(g)) {
        await db.query(`DELETE FROM erp.purchase_bill_line WHERE bill_id = $1 AND grn_line_id IN (SELECT id FROM erp.grn_line WHERE grn_id = $2)`, [billId, g]);
        await db.query(`UPDATE erp.purchase_bill_grn SET active = false, released_by = $3, released_at = now(), note = 'Taken off the draft' WHERE bill_id = $1 AND grn_id = $2 AND active`, [billId, g, userId]);
      }
    }
    for (const g of want) {
      if (!had.has(g)) {
        await db.query(
          `INSERT INTO erp.purchase_bill_grn (bill_id, grn_id) VALUES ($1, $2)
           ON CONFLICT (bill_id, grn_id) DO UPDATE SET active = true, released_by = NULL, released_at = NULL, note = NULL`,
          [billId, g],
        );
      }
    }
    await db.query('DELETE FROM erp.purchase_bill_line WHERE bill_id = $1', [billId]);
    await db.query('DELETE FROM erp.purchase_bill_charge WHERE bill_id = $1', [billId]);
    let n = 0;
    for (const l of input.lines) {
      n += 1;
      if (l.grnLineId) {
        const gl = await db.query<{ grn_id: number; unit: string; rate_basis: string | null; received_qty: string | null; actual: string | null; label: string; hsn_id: number; length_mm: string | null }>(
          `SELECT gl.grn_id::int AS grn_id, gl.unit, gl.rate_basis, gl.received_qty::text AS received_qty, gl.actual_weight_kg::text AS actual, erp.product_label(gl.product_id) AS label,
                  p.hsn_id::int AS hsn_id, (SELECT pol.length_mm::text FROM erp.purchase_order_line pol WHERE pol.id = gl.po_line_id) AS length_mm
             FROM erp.grn_line gl JOIN erp.product p ON p.id = gl.product_id WHERE gl.id = $1`,
          [l.grnLineId],
        );
        const g = gl.rows[0];
        if (!g || !want.has(g.grn_id)) throw new FlowError(400, `Line ${n}: that GRN line is not on a GRN of this bill (B02).`);
        const weight = l.weightKg ?? (l.weightSource === 'ours' ? g.actual : null);
        const quantity = l.quantity ?? g.received_qty ?? weight ?? '1';
        await db.query(
          `INSERT INTO erp.purchase_bill_line (bill_id, line_no, grn_line_id, description, hsn_id, unit, quantity, length_mm, weight_kg, weight_source, weight_reason, rate_basis, rate, gst_rate_override)
           VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10, $11, $12, $13::numeric, $14::numeric)`,
          [billId, n, l.grnLineId, g.label, g.hsn_id, g.unit, quantity, g.length_mm, weight, l.weightSource, l.weightReason, g.rate_basis ?? 'per_kg', l.rate, l.gstRateOverride],
        );
      } else {
        await db.query(
          `INSERT INTO erp.purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate, gst_rate_override)
           VALUES ($1, $2, $3, $4, $5, $6::numeric, 'per_service', $7::numeric, $8::numeric)`,
          [billId, n, l.description, l.hsnId, l.unit ?? 'nos', l.quantity, l.rate, l.gstRateOverride],
        );
      }
    }
    for (const c of input.charges) {
      await db.query('INSERT INTO erp.purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) VALUES ($1, $2, $3::numeric, $4)', [billId, c.chargeId, c.amount, c.addToLanded]);
    }
    return billId;
  }

  app.post<{ Body: Record<string, unknown> }>('/purchase-bills', { config: { permission: 'purchase.bill.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const today = todayIn(app);
    const input = checkBillInput(request.body, today);
    const newId = await withActor(app.db, actorOf(request), (db) => saveBill(db, null, input, request.user!.id, request.user!.isOwner, today)).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/purchase-bills/:id', { config: { permission: 'purchase.bill.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const today = todayIn(app);
    const input = checkBillInput(request.body, today);
    await withActor(app.db, actorOf(request), (db) => saveBill(db, request.params.id, input, request.user!.id, request.user!.isOwner, today)).catch(rethrowDb);
    return { ok: true };
  });

  const step = (path: string, permission: string, work: (db: pg.PoolClient, billId: number, request: import('fastify').FastifyRequest, reason: string) => Promise<unknown>, reasonRequired?: string) =>
    app.post<{ Params: { id: number }; Body: Record<string, unknown> }>(`/purchase-bills/:id/${path}`, { config: { permission }, schema: { params: idParams } }, async (request) => {
      const reason = reasonRequired ? needReason(request.body?.reason, reasonRequired) : null;
      const out = await withActor(app.db, actorOf(request, reason), (db) => work(db, request.params.id, request, reason ?? '')).catch(rethrowDb);
      return out ?? { ok: true };
    });

  // A01: Draft → Submitted. The bill is checked as it is saved; the database refuses what is missing and says what.
  step('submit', 'purchase.bill.create', async (db, billId, request) => {
    await db.query(`UPDATE erp.purchase_bill SET status = 'submitted', submitted_by = $2, submitted_at = now() WHERE id = $1 AND status = 'draft'`, [billId, request.user!.id]).then((r) => {
      if (r.rowCount === 0) throw new FlowError(409, 'Only a draft bill is submitted.');
    });
  });
  // A02: back for correction at any stage before posting.
  step('return', 'any:purchase.bill.approve|purchase.bill.create', async (db, billId, _request, note) => {
    const r = await db.query(`UPDATE erp.purchase_bill SET status = 'draft', return_note = $2 WHERE id = $1 AND status = 'submitted'`, [billId, note]);
    if (r.rowCount === 0) throw new FlowError(409, 'Only a submitted bill is returned for correction.');
  }, 'sending it back');
  // A03: approve and post; B05: the approver accepts any rate above the order's, knowingly.
  step('post', 'purchase.bill.approve', async (db, billId, request) => {
    const r = await db.query<{ number: string }>('SELECT number FROM erp.bill_post($1, $2)', [billId, (request.body as { acceptHigherRates?: unknown } | undefined)?.acceptHigherRates === true]);
    return { number: r.rows[0]!.number };
  });
  step('cancel', 'purchase.bill.create', async (db, billId, _request, reason) => {
    const r = await db.query(`UPDATE erp.purchase_bill SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'draft'`, [billId, reason]);
    if (r.rowCount === 0) throw new FlowError(409, 'Only a draft bill is cancelled; a posted bill is corrected by a debit note or an amendment.');
  }, 'cancelling the draft');
  // B02: the Owner frees the GRNs held by a draft.
  step('release-grns', 'owner', async (db, billId, request, note) => {
    await db.query(`UPDATE erp.purchase_bill_grn SET active = false, released_by = $2, released_at = now(), note = $3 WHERE bill_id = $1 AND active`, [billId, request.user!.id, note]);
  }, 'releasing the GRNs');

  // A04: a correction after posting — asked by one person, decided by another.
  app.post<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/purchase-bills/:id/amendments',
    { config: { permission: 'purchase.bill.create' }, schema: { params: idParams, body: anyObject } },
    async (request, reply) => {
      const b = request.body;
      const reason = needReason(b.reason, 'the correction');
      const errors: Record<string, string> = {};
      const invoiceDate = clean(b.invoiceDate) ? isoDate(b.invoiceDate) : null;
      if (clean(b.invoiceDate) && !invoiceDate) errors.invoiceDate = 'The invoice date is not a date.';
      const transporterId = b.transporterId ? idOf(b.transporterId) : null;
      if (Object.keys(errors).length) throw new FieldsError(errors);
      const values = [clean(b.invoiceNo) || null, invoiceDate, transporterId, clean(b.lrNo) || null, clean(b.vehicleNo) || null, clean(b.remarks) || null];
      if (values.every((v) => v === null)) throw new FlowError(400, 'Say what is to be corrected: the invoice number or date, the transporter, LR, vehicle or remarks (A04).');
      const newId = await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.purchase_bill_amendment (bill_id, reason, new_invoice_no, new_invoice_date, new_transporter_id, new_lr_no, new_vehicle_no, new_remarks, requested_by)
           VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9) RETURNING id::int AS id`,
          [request.params.id, reason, ...values, request.user!.id],
        );
        return r.rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.post<{ Params: { id: number }; Body: { approve: boolean; note?: string } }>(
    '/purchase-bill-amendments/:id/decide',
    { config: { permission: 'purchase.bill.approve' }, schema: { params: idParams, body: { type: 'object', required: ['approve'], properties: { approve: { type: 'boolean' }, note: { type: 'string', maxLength: 300 } } } } },
    async (request) => {
      const note = clean(request.body.note) || null;
      await withActor(app.db, actorOf(request, note), async (db) => {
        const r = await db.query(
          `UPDATE erp.purchase_bill_amendment SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 AND status = 'requested'`,
          [request.params.id, request.body.approve ? 'approved' : 'refused', request.user!.id, note],
        );
        if (r.rowCount === 0) throw new FlowError(409, 'This request has already been decided.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // Payables (B13): posted bills only, with their balance after debit notes (D04). Payments join in Phase 4.
  app.get('/payables/bills', { config: { permission: READ_BILLS } }, async () => {
    const { rows } = await app.db.query(
      `SELECT p.bill_id::int AS "billId", p.number, v.legal_name AS vendor, p.vendor_invoice_no AS "invoiceNo", to_char(p.invoice_date, 'YYYY-MM-DD') AS "invoiceDate",
              to_char(p.due_date, 'YYYY-MM-DD') AS "dueDate", p.total::text AS total, p.balance::text AS balance
         FROM erp.payable_bill p JOIN erp.vendor v ON v.id = p.vendor_id WHERE p.balance > 0 ORDER BY p.due_date, p.bill_id LIMIT 500`,
    );
    return { bills: rows };
  });
}
