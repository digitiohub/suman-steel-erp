// Phase 3a — purchase orders (O01–O16), the purchase settings (O04, O14) and the product picker for purchase lines.
//
//   purchase.order.create   Owners, Purchase — make a draft, confirm (number PO/26-27/0001), send, revise, cancel,
//                           short-close, repeat
//   purchase.order.approve  Owners — approve an order above the Owner's value limit, on the version seen (013)
//   company.settings        Owners — the approval limit and the two over-receipt limits
//   cost.view               rates, values and the last-rate hint; a reader without it sees quantities only
//   reading                 anyone who makes or approves orders, or sees the operational reports (report.view)
//   History                 activity.log.view
// Nothing is deleted: an order is cancelled (O11) or short-closed (O12) with a reason; a revision keeps the
// earlier version (O13). Receipt statuses are set only by the GRN of step 3b (O09).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { parseDecimal } from '../decimal.js';
import { exactChanges, readable } from '../humanize.js';
import { cancelDocumentNumber, nextDocumentNumber } from '../numbering.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean } from '../parties/rules.js';
import {
  BASIS_WORDS,
  checkOrderLines,
  DEFAULT_BASIS,
  DRAFT_RATE_WORDINGS,
  DRAFT_RATE_WORDS,
  FREIGHT_TERMS,
  FREIGHT_WORDS,
  idOf,
  isoDate,
  needReason,
  notFound,
  previewLines,
  RATE_BASES,
  refreshGst,
  saveOrderLines,
  SEND_VIA,
  UNIT_WORDS,
  UNITS,
  VIA_WORDS,
  type DraftRateWording,
  type OrderLineInput,
  type RateBasis,
  type Unit,
} from '../purchase/lines.js';
import { purchaseOrderPdf, whatsappText } from '../purchase/pdf.js';
import { requireReviewed } from '../review.js';
import { may } from './customers.js';
import { documentHistory, qty } from './requisitions.js';
import { todayIn } from './vendors.js';

export const READ_ORDERS = 'any:purchase.order.create|purchase.order.approve|report.view';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const versionBody = { type: 'object', properties: { version: { type: 'string', maxLength: 100 }, note: { type: 'string', maxLength: 300 } } };
const listQuery = {
  type: 'object',
  properties: {
    q: { type: 'string', maxLength: 100 },
    status: { type: 'string', maxLength: 30 },
    approval: { type: 'string', maxLength: 20 },
    from: { type: 'string', maxLength: 10 },
    to: { type: 'string', maxLength: 10 },
    page: { type: 'integer', minimum: 1, maximum: 100000 },
    pageSize: { type: 'integer', minimum: 5, maximum: 200 },
  },
  additionalProperties: true,
};

export const STATUS_WORDS: Record<string, string> = {
  draft: 'Draft',
  confirmed: 'Confirmed',
  sent: 'Sent',
  partially_received: 'Partially received',
  received: 'Received',
  closed: 'Closed',
  short_closed: 'Short-closed',
  cancelled: 'Cancelled',
};
export const APPROVAL_WORDS: Record<string, string> = { not_needed: '', pending: 'Waiting for the Owner', approved: 'Approved by the Owner' };
/** The approval note when an Owner's own Confirm (or revision) approves an order above the limit (owner, 12 Nov 2026). */
export const NO_GST_WORDS = 'Unregistered supplier — no GST charged';
export const OWNER_CONFIRM_NOTE = 'Confirmed by an Owner: no separate approval needed (O04).';

/** Money fields hidden from a reader without cost.view (role_permissions.md: purchase rates are cost.view). */
const MONEY_KEYS = ['rate', 'amount', 'cgst', 'sgst', 'igst', 'taxable', 'roundOff', 'grandTotal', 'gstTotal'];
function hideMoney<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const k of MONEY_KEYS) if (k in out) out[k] = null;
  return out as T;
}

interface Header {
  vendorId: number;
  deliveryDate: string;
  deliveryLateReason: string | null;
  paymentDays: number;
  freightTerms: (typeof FREIGHT_TERMS)[number];
  mtcRequired: boolean;
  note: string | null;
}

export function registerPurchaseOrderRoutes(app: FastifyInstance): void {
  // ---------- settings (O04, O14) ----------
  app.get('/purchase-settings', { config: { permission: 'any:purchase.order.create|purchase.order.approve|company.settings' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT s.po_approval_limit::text AS "approvalLimit", s.over_receipt_staff_pct::text AS "staffPct", s.over_receipt_owner_pct::text AS "ownerPct",
              s.weight_tolerance_pct::text AS "tolerancePct", s.calc_tolerance_pct::text AS "calcTolerancePct", s.weight_limit_pct::text AS "weightLimitPct", u.full_name AS "updatedBy", s.updated_at AS "updatedAt"
         FROM erp.purchase_settings s LEFT JOIN erp.app_user u ON u.id = s.updated_by WHERE s.company_id = $1`,
      [await companyId(app.db)],
    );
    return { settings: rows[0], may: { edit: may(request, 'company.settings'), history: may(request, 'activity.log.view') } };
  });

  app.get('/purchase-settings/history', { config: { permission: 'activity.log.view' } }, async () => {
    const { rows } = await app.db.query(
      `SELECT l.id, l.at, u.full_name AS "userName", l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
         FROM erp.activity_log l LEFT JOIN erp.app_user u ON u.id = l.user_id WHERE l.table_name = 'purchase_settings' AND l.record_id = $1::text ORDER BY l.id DESC LIMIT 500`,
      [await companyId(app.db)],
    );
    const exact = rows.map(exactChanges);
    const words = await readable(app.db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
    return { entries: exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel })) };
  });

  app.put<{ Body: { approvalLimit?: unknown; staffPct?: unknown; ownerPct?: unknown; tolerancePct?: unknown; calcTolerancePct?: unknown; weightLimitPct?: unknown } }>(
    '/purchase-settings',
    { config: { permission: 'company.settings' }, schema: { body: anyObject } },
    async (request) => {
      const errors: Record<string, string> = {};
      const limit = parseDecimal(request.body.approvalLimit, 2);
      if (!limit || !limit.ok || limit.value.split('.')[0]!.length > 12) errors.approvalLimit = 'The approval limit is an amount in rupees, for example 500000.';
      const pct = (v: unknown, key: string, label: string, optional: boolean) => {
        const d = parseDecimal(v, 2);
        if (d === null) {
          if (!optional) errors[key] = `Enter ${label}.`;
          return null;
        }
        if (!d.ok || d.units > 10000n) {
          errors[key] = `${label.replace(/^./, (c) => c.toUpperCase())} is a percentage from 0 to 100, at most 2 decimals.`;
          return null;
        }
        return d;
      };
      const staff = pct(request.body.staffPct, 'staffPct', 'the extra Purchase may accept', false);
      const owner = pct(request.body.ownerPct, 'ownerPct', 'the extra only an Owner may accept', true);
      // Q05: the weight tolerance; a request without it (an older screen) keeps the current one.
      const tolerance = request.body.tolerancePct === undefined ? null : pct(request.body.tolerancePct, 'tolerancePct', 'the tolerance against the vendor’s weight', false);
      const calcTolerance = request.body.calcTolerancePct === undefined ? null : pct(request.body.calcTolerancePct, 'calcTolerancePct', 'the tolerance against the calculated weight', false);
      const weightLimit = request.body.weightLimitPct === undefined ? null : pct(request.body.weightLimitPct, 'weightLimitPct', 'the upper limit', false);
      // Q05 (owner, 13 Nov 2026): the upper limit is never below either tolerance.
      if (weightLimit?.ok && ((tolerance?.ok && weightLimit.units < tolerance.units) || (calcTolerance?.ok && weightLimit.units < calcTolerance.units))) {
        errors.weightLimitPct = 'The upper limit is never below a tolerance (Q05).';
      }
      if (staff && owner && owner.units < staff.units) errors.ownerPct = 'The Owner’s limit is never below the limit for Purchase (O14).';
      if (Object.keys(errors).length) throw new FieldsError(errors);
      const company = await companyId(app.db);
      await withActor(app.db, actorOf(request), (db) =>
        db.query(
          `UPDATE erp.purchase_settings SET po_approval_limit = $2::numeric, over_receipt_staff_pct = $3::numeric, over_receipt_owner_pct = $4::numeric,
                  weight_tolerance_pct = coalesce($6::numeric, weight_tolerance_pct), calc_tolerance_pct = coalesce($7::numeric, calc_tolerance_pct),
                  weight_limit_pct = coalesce($8::numeric, weight_limit_pct), updated_by = $5, updated_at = now()
            WHERE company_id = $1`,
          [company, limit!.ok ? limit!.value : null, staff!.value, owner?.value ?? null, request.user!.id, tolerance?.ok ? tolerance.value : null,
           calcTolerance?.ok ? calcTolerance.value : null, weightLimit?.ok ? weightLimit.value : null],
        ),
      ).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- O06 holidays (owner, 12 Nov 2026): kept by the Owners; the next working day skips them ----------
  app.get('/purchase-settings/holidays', { config: { permission: 'any:purchase.order.create|purchase.order.approve|company.settings' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT h.id::int AS id, to_char(h.holiday_date, 'YYYY-MM-DD') AS date, h.name, h.is_active AS "isActive", h.status_reason AS "statusReason", u.full_name AS "addedBy"
         FROM erp.public_holiday h LEFT JOIN erp.app_user u ON u.id = h.created_by WHERE h.company_id = $1 ORDER BY h.holiday_date DESC, h.id DESC`,
      [await companyId(app.db)],
    );
    return { holidays: rows, may: { edit: may(request, 'company.settings') } };
  });

  app.post<{ Body: { date?: unknown; name?: unknown } }>('/purchase-settings/holidays', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Record<string, string> = {};
    const date = isoDate(request.body.date);
    if (!date) errors.date = 'Enter the date of the holiday.';
    const name = clean(request.body.name);
    if (!name) errors.name = 'Enter the name of the holiday, for example Diwali.';
    else if (name.length > 100) errors.name = 'The name is longer than 100 characters.';
    if (Object.keys(errors).length) throw new FieldsError(errors);
    const company = await companyId(app.db);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const { rows } = await db.query<{ id: number }>('INSERT INTO erp.public_holiday (company_id, holiday_date, name, created_by) VALUES ($1, $2::date, $3, $4) RETURNING id::int AS id', [company, date, name, request.user!.id]);
      return rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.post<{ Params: { id: number }; Body: { reason?: string } }>(
    '/purchase-settings/holidays/:id/deactivate',
    { config: { permission: 'company.settings' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'removing the holiday');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const { rowCount } = await db.query('UPDATE erp.public_holiday SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
        if (!rowCount) throw new FlowError(409, 'This holiday is not on the list any more.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- pickers ----------
  // Active products for a requisition or order line, with what the line needs (buying unit, default mill length).
  app.get<{ Querystring: { q?: string } }>(
    '/purchase/products',
    { config: { permission: 'any:purchase.requisition.create|purchase.order.create' }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 } } } } },
    async (request) => {
      const q = clean(request.query.q);
      const { rows } = await app.db.query(
        `SELECT p.id::int AS id, p.code, erp.product_label(p.id) AS label, p.buy_unit AS "buyUnit", s.per, s.code AS shape,
                (SELECT trim_scale(m.length_mm)::text FROM erp.product_mill_length m WHERE m.product_id = p.id ORDER BY m.seq LIMIT 1) AS "millLength"
           FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code
          WHERE p.is_active AND ($1 = '' OR p.code ILIKE $2 OR erp.product_label(p.id) ILIKE $2)
          ORDER BY erp.product_label(p.id)`, // every active product: the forms pick from the whole list (Codex review)
        [q, likePattern(q)],
      );
      return { products: rows.map((r) => ({ ...r, unitWord: UNIT_WORDS[r.buyUnit as Unit], defaultBasis: DEFAULT_BASIS[r.buyUnit as Unit] })) };
    },
  );

  // Vendors for an order: every active supplier-type vendor, with the reason when it cannot be used (V05, V06, V09, O03).
  app.get<{ Querystring: { q?: string } }>(
    '/purchase-orders/vendor-choices',
    { config: { permission: 'purchase.order.create' }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 } } } } },
    async (request) => {
      const q = clean(request.query.q);
      const { rows } = await app.db.query(
        `SELECT v.id::int AS id, v.code, v.legal_name AS name, v.gstin, v.state_code AS "stateCode", s.name AS state, v.credit_days AS "creditDays",
                erp.vendor_po_problem(v.id) AS problem, v.is_unregistered AS unregistered
           FROM erp.vendor v JOIN erp.gst_state s ON s.code = v.state_code
          WHERE v.status = 'active' AND EXISTS (SELECT 1 FROM unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t WHERE 'material_purchase' = ANY (e.uses))
            AND ($1 = '' OR v.legal_name ILIKE $2 OR v.code ILIKE $2 OR v.gstin ILIKE $2)
          ORDER BY erp.vendor_po_problem(v.id) IS NOT NULL, v.legal_name`,
        [q, likePattern(q)],
      );
      return { vendors: rows };
    },
  );

  // O01: the last order's vendor, rate and date for this product, beside the rate box (never filled in).
  app.get<{ Querystring: { productId?: number } }>(
    '/purchase-orders/last-rate',
    { config: { permission: 'cost.view' }, schema: { querystring: { type: 'object', required: ['productId'], properties: { productId: id } } } },
    async (request) => {
      const { rows } = await app.db.query(
        `SELECT o.id::int AS "poId", o.number, to_char(o.po_date, 'YYYY-MM-DD') AS "poDate", v.legal_name AS vendor, l.rate::text AS rate, l.rate_basis AS "rateBasis"
           FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id JOIN erp.vendor v ON v.id = o.vendor_id
          WHERE l.product_id = $1 AND o.status NOT IN ('draft', 'cancelled') AND l.rate IS NOT NULL
          ORDER BY o.po_date DESC, o.id DESC LIMIT 1`,
        [request.query.productId],
      );
      const r = rows[0];
      return { last: r ? { ...r, basisWord: BASIS_WORDS[r.rateBasis as RateBasis] } : null };
    },
  );

  // ---------- register (O16) ----------
  const LIST_COLUMNS = `o.id::int AS id, o.number, o.status, o.approval, to_char(o.po_date, 'YYYY-MM-DD') AS "poDate", to_char(o.delivery_date, 'YYYY-MM-DD') AS "deliveryDate",
         v.code AS "vendorCode", v.legal_name AS vendor, o.revision, o.freight_terms AS "freightTerms", o.mtc_required AS "mtcRequired",
         o.inter_state AS "interState", t.taxable::text AS taxable, (t.cgst + t.sgst + t.igst)::text AS "gstTotal", t.grand_total::text AS "grandTotal",
         (SELECT count(*)::int FROM erp.purchase_order_line l WHERE l.po_id = o.id) AS lines,
         (SELECT string_agg(erp.product_label(l.product_id), ', ' ORDER BY l.line_no) FROM erp.purchase_order_line l WHERE l.po_id = o.id) AS products,
         o.sent_via AS "sentVia", u.full_name AS "createdBy", o.draft_number AS "draftNumber", v.is_unregistered AS "vendorUnregistered"`;

  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; status?: string; approval?: string; from?: string; to?: string; page?: number; pageSize?: number } }>(
      all ? '/purchase-orders/export.xlsx' : '/purchase-orders',
      { config: { permission: READ_ORDERS }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const status = Object.keys(STATUS_WORDS).includes(request.query.status ?? '') ? request.query.status! : null;
        const approval = ['pending', 'approved'].includes(request.query.approval ?? '') ? request.query.approval! : null;
        const from = isoDate(request.query.from);
        const to = isoDate(request.query.to);
        const where = `($1 = '' OR o.number ILIKE $2 OR v.legal_name ILIKE $2 OR v.code ILIKE $2
                         OR EXISTS (SELECT 1 FROM erp.purchase_order_line l WHERE l.po_id = o.id AND erp.product_label(l.product_id) ILIKE $2))
                       AND ($3::text IS NULL OR o.status = $3) AND ($4::text IS NULL OR o.approval = $4)
                       AND ($5::date IS NULL OR o.po_date >= $5) AND ($6::date IS NULL OR o.po_date <= $6)`;
        const args = [q, likePattern(q), status, approval, from, to];
        const [list, total] = await Promise.all([
          app.db.query(
            `SELECT ${LIST_COLUMNS} FROM erp.purchase_order o JOIN erp.vendor v ON v.id = o.vendor_id JOIN erp.app_user u ON u.id = o.created_by
              CROSS JOIN LATERAL erp.po_totals(o.id) t WHERE ${where} ORDER BY o.number IS NULL DESC, o.id DESC LIMIT $7 OFFSET $8`,
            [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize],
          ),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.purchase_order o JOIN erp.vendor v ON v.id = o.vendor_id WHERE ${where}`, args),
        ]);
        const money = may(request, 'cost.view');
        const rows = list.rows.map((r) => {
          const row = { ...r, statusLabel: STATUS_WORDS[r.status], approvalLabel: APPROVAL_WORDS[r.approval], freightLabel: FREIGHT_WORDS[r.freightTerms as 'paid'], gstKind: r.interState ? 'IGST' : 'CGST + SGST' };
          return money ? row : hideMoney(row);
        });
        if (all) {
          return sendWorkbook(reply, 'purchase-orders.xlsx', 'Purchase orders', [
            ['Number', 'number'], ['Date', 'poDate'], ['Vendor code', 'vendorCode'], ['Vendor', 'vendor'], ['Status', 'statusLabel'], ['Approval', 'approvalLabel'], ['Revision', 'revision'],
            ['Products', 'products'], ['Delivery date', 'deliveryDate'], ['Freight', 'freightLabel'], ['MTC required', 'mtcRequired'], ['GST', 'gstKind'],
            ['Value before GST (₹)', 'taxable'], ['GST (₹)', 'gstTotal'], ['Total (₹)', 'grandTotal'], ['Made by', 'createdBy'],
          ], rows);
        }
        return { orders: rows, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'purchase.order.create'), money } };
      },
    );
  }

  // ---------- the live form: weight, value and GST without saving ----------
  app.post<{ Body: { vendorId?: unknown; lines?: unknown; orderId?: unknown } }>(
    '/purchase-orders/preview',
    { config: { permission: 'purchase.order.create' }, schema: { body: anyObject } },
    async (request) => {
      const vendorId = idOf(request.body.vendorId);
      const orderId = idOf(request.body.orderId);
      let lines: OrderLineInput[];
      try {
        lines = await checkOrderLines(app.db, request.body.lines, orderId);
      } catch (err) {
        if (err instanceof FieldsError) return { problems: err.fields };
        throw err;
      }
      const vendor = vendorId
        ? await app.db.query<{ inter: boolean; unregistered: boolean }>(
            'SELECT v.state_code IS DISTINCT FROM c.state_code AS inter, v.is_unregistered AS unregistered FROM erp.vendor v, erp.company c WHERE v.id = $1 AND c.id = $2',
            [vendorId, await companyId(app.db)],
          )
        : null;
      const onDate = orderId ? ((await app.db.query<{ d: string }>(`SELECT to_char(po_date, 'YYYY-MM-DD') AS d FROM erp.purchase_order WHERE id = $1`, [orderId])).rows[0]?.d ?? todayIn(app)) : todayIn(app);
      const noGst = vendor?.rows[0]?.unregistered ?? false;
      const p = await previewLines(app.db, lines, vendor?.rows[0]?.inter ?? false, onDate, noGst);
      const limit = (await app.db.query<{ v: string; above: boolean }>('SELECT po_approval_limit::text AS v, $2::numeric > po_approval_limit AS above FROM erp.purchase_settings WHERE company_id = $1', [await companyId(app.db), p.totals.grandTotal])).rows[0]!;
      return { ...p, lengths: lines.map((l) => l.lengthMm), interState: vendor?.rows[0]?.inter ?? false, noGst, approvalLimit: limit.v, aboveLimit: limit.above };
    },
  );

  // ---------- one order ----------
  async function orderBody(orderId: number, request: FastifyRequest) {
    const head = await app.db.query(
      `SELECT ${LIST_COLUMNS}, o.vendor_id::int AS "vendorId", v.gstin AS "vendorGstin", vs.name AS "vendorState", o.delivery_late_reason AS "deliveryLateReason",
              o.payment_days AS "paymentDays", o.note, o.revision_reason AS "revisionReason", o.status_reason AS "statusReason", o.short_close_choice AS "shortCloseChoice",
              au.full_name AS "approvedBy", o.approved_at AS "approvedAt", o.approval_note AS "approvalNote", cu.full_name AS "confirmedBy", o.confirmed_at AS "confirmedAt",
              su.full_name AS "sentBy", o.sent_at AS "sentAt", o.repeat_of::int AS "repeatOf", (SELECT r.number FROM erp.purchase_order r WHERE r.id = o.repeat_of) AS "repeatOfNumber",
              t.cgst::text AS cgst, t.sgst::text AS sgst, t.igst::text AS igst, t.round_off::text AS "roundOff", t.complete,
              erp.review_version('purchase_order', o.id) AS version, o.draft_rate_wording AS "draftRateWording",
              erp.vendor_po_problem(o.vendor_id) AS "vendorProblem", o.no_gst AS "noGst"
         FROM erp.purchase_order o JOIN erp.vendor v ON v.id = o.vendor_id JOIN erp.gst_state vs ON vs.code = v.state_code JOIN erp.app_user u ON u.id = o.created_by
         LEFT JOIN erp.app_user au ON au.id = o.approved_by LEFT JOIN erp.app_user cu ON cu.id = o.confirmed_by LEFT JOIN erp.app_user su ON su.id = o.sent_by
        CROSS JOIN LATERAL erp.po_totals(o.id) t WHERE o.id = $1`,
      [orderId],
    );
    const o = head.rows[0];
    if (!o) throw notFound('purchase order');
    const [lines, sends, revisions, problems, settings] = await Promise.all([
      app.db.query(
        `SELECT c.id::int AS id, c.line_no AS "lineNo", c.product_id::int AS "productId", erp.product_label(c.product_id) AS product, c.unit, c.quantity::text AS quantity,
                trim_scale(c.length_mm)::text AS "lengthMm", c.weight_kg::text AS "weightKg", c.weight_typed AS "weightTyped", c.rate::text AS rate, c.rate_basis AS "rateBasis",
                h.code AS hsn, c.gst_rate::text AS "gstRate", c.amount::text AS amount, c.cgst::text AS cgst, c.sgst::text AS sgst, c.igst::text AS igst,
                c.received_qty::text AS received, c.returned_qty::text AS returned, c.note, c.requisition_line_id::int AS "requisitionLineId",
                q.id::int AS "requisitionId", q.number AS "requisitionNumber", rl.line_no AS "requisitionLineNo", to_char(rl.required_by, 'YYYY-MM-DD') AS "requiredBy",
                pl.closed_qty::text AS "closedQty", pl.close_choice AS "closeChoice", pl.close_reason AS "closeReason", cu.full_name AS "closedBy",
                to_char(pl.closed_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "closedOn",
                greatest(c.quantity - c.received_qty - pl.closed_qty, 0)::text AS balance
           FROM erp.purchase_order_line_calc c JOIN erp.hsn_code h ON h.id = c.hsn_id
           JOIN erp.purchase_order_line pl ON pl.id = c.id LEFT JOIN erp.app_user cu ON cu.id = pl.closed_by
           LEFT JOIN erp.purchase_requisition_line rl ON rl.id = c.requisition_line_id LEFT JOIN erp.purchase_requisition q ON q.id = rl.requisition_id
          WHERE c.po_id = $1 ORDER BY c.line_no`,
        [orderId],
      ),
      app.db.query(
        `SELECT s.id::int AS id, s.revision, s.via, s.sent_at AS "sentAt", s.note, s.draft, u.full_name AS "recordedBy", s.recorded_at AS "recordedAt"
           FROM erp.purchase_order_send s LEFT JOIN erp.app_user u ON u.id = s.recorded_by WHERE s.po_id = $1 ORDER BY s.id DESC`,
        [orderId],
      ),
      app.db.query(
        `SELECT r.revision, r.reason, u.full_name AS "revisedBy", r.created_at AS "revisedAt", r.snapshot->'totals'->>'grandTotal' AS "grandTotal"
           FROM erp.purchase_order_revision r LEFT JOIN erp.app_user u ON u.id = r.created_by WHERE r.po_id = $1 ORDER BY r.revision DESC`,
        [orderId],
      ),
      o.status === 'draft' ? app.db.query<{ p: string[] }>('SELECT erp.po_confirm_problems($1) AS p', [orderId]) : null,
      app.db.query<{ limit: string; above: boolean }>('SELECT po_approval_limit::text AS limit, $2::numeric > po_approval_limit AS above FROM erp.purchase_settings WHERE company_id = $1', [await companyId(app.db), o.grandTotal]),
    ]);
    const money = may(request, 'cost.view');
    const status = o.status as string;
    const canMake = may(request, 'purchase.order.create');
    const order = {
      ...o,
      statusLabel: STATUS_WORDS[status],
      approvalLabel: APPROVAL_WORDS[o.approval],
      freightLabel: FREIGHT_WORDS[o.freightTerms as 'paid'],
      // Owner, 13 Nov 2026: an Unregistered supplier charges no GST (reverse charge: the CA, step 3c).
      gstKind: o.noGst ? NO_GST_WORDS : o.interState ? 'IGST' : 'CGST + SGST',
      approvalLimit: settings.rows[0]!.limit,
      aboveLimit: settings.rows[0]!.above,
      confirmProblems: problems?.rows[0]?.p ?? [],
      draftRateWordingLabel: o.draftRateWording ? DRAFT_RATE_WORDS[o.draftRateWording as DraftRateWording] : null,
      // O04 (owner, 12 Nov 2026): an Owner's own Confirm of an order above the limit is his approval.
      ownerConfirmApproves: may(request, 'purchase.order.approve'),
    };
    const shownLines = lines.rows.map((l) => {
      const row = {
        ...l, quantityText: qty(l.quantity), unitWord: UNIT_WORDS[l.unit as Unit], basisWord: l.rateBasis ? BASIS_WORDS[l.rateBasis as RateBasis] : null, received: qty(l.received), returned: qty(l.returned),
        closed: qty(l.closedQty), balance: qty(l.balance),
        // Owner, 13 Nov 2026: less than ordered arrived — Purchase or an Owner closes the balance of this line, with a reason.
        mayCloseBalance: status === 'partially_received' && canMake && l.closeChoice === null && l.balance !== '0.000' && l.received !== '0.000',
      };
      return money ? row : hideMoney(row);
    });
    return {
      order: money ? order : hideMoney(order),
      lines: shownLines,
      sends: sends.rows.map((s) => ({ ...s, viaLabel: VIA_WORDS[s.via as 'email'] })),
      revisions: revisions.rows.map((r) => (money ? r : hideMoney(r))),
      may: {
        money,
        edit: status === 'draft' && canMake,
        confirm: status === 'draft' && canMake,
        approve: o.approval === 'pending' && may(request, 'purchase.order.approve'),
        send: ['confirmed', 'sent', 'partially_received'].includes(status) && o.approval !== 'pending' && canMake,
        pdf: status !== 'draft' && status !== 'cancelled' && (canMake || may(request, 'purchase.order.approve')) && money,
        // 2r1 (owner, 12 Nov 2026): a draft is sent before its rates are final; its PDF once it has its DPO reference.
        sendDraft: status === 'draft' && canMake && !o.vendorProblem && lines.rows.length > 0,
        draftPdf: status === 'draft' && o.draftNumber !== null && (canMake || may(request, 'purchase.order.approve')) && money,
        revise: ['confirmed', 'sent', 'partially_received'].includes(status) && canMake,
        cancel: ['draft', 'confirmed', 'sent'].includes(status) && canMake && !lines.rows.some((l) => l.received !== '0.000'),
        shortClose: status === 'partially_received' && canMake,
        repeat: status !== 'draft' && canMake,
        history: may(request, 'activity.log.view'),
      },
    };
  }

  app.get<{ Params: { id: number } }>('/purchase-orders/:id', { config: { permission: READ_ORDERS }, schema: { params: idParams } }, async (request) => orderBody(request.params.id, request));

  app.get<{ Params: { id: number } }>('/purchase-orders/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await documentHistory(app, 'purchase_order', request.params.id),
  }));

  // O13: an earlier version, exactly as it was.
  app.get<{ Params: { id: number; revision: number } }>(
    '/purchase-orders/:id/revisions/:revision',
    { config: { permission: READ_ORDERS }, schema: { params: { type: 'object', properties: { id, revision: { type: 'integer', minimum: 0, maximum: 1000 } } } } },
    async (request) => {
      const { rows } = await app.db.query<{ snapshot: Record<string, unknown>; reason: string; revisedBy: string; revisedAt: string }>(
        `SELECT r.snapshot, r.reason, u.full_name AS "revisedBy", r.created_at AS "revisedAt" FROM erp.purchase_order_revision r LEFT JOIN erp.app_user u ON u.id = r.created_by
          WHERE r.po_id = $1 AND r.revision = $2`,
        [request.params.id, request.params.revision],
      );
      if (!rows[0]) throw notFound('revision');
      const snap = rows[0].snapshot as { lines: Record<string, unknown>[]; totals: Record<string, unknown> };
      if (!may(request, 'cost.view')) {
        snap.lines = snap.lines.map((l) => hideMoney(l));
        snap.totals = hideMoney(snap.totals);
      }
      return { revision: { ...rows[0], snapshot: snap } };
    },
  );

  // O10: the order as a PDF for the vendor (our company's details; no customer, sales order or requisition — O15).
  app.get<{ Params: { id: number } }>(
    '/purchase-orders/:id/order.pdf',
    { config: { permission: 'any:purchase.order.create|purchase.order.approve' }, schema: { params: idParams } },
    async (request, reply) => {
      if (!may(request, 'cost.view')) throw new FlowError(403, 'The order shows purchase rates: you do not have permission to see them.');
      const pdf = await purchaseOrderPdf(app.db, request.params.id);
      return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${pdf.fileName}"`).send(pdf.buffer);
    },
  );

  // O10: the text to share on WhatsApp (the person sends it from their phone, then marks the order sent).
  app.get<{ Params: { id: number } }>(
    '/purchase-orders/:id/whatsapp',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams } },
    async (request) => {
      if (!may(request, 'cost.view')) throw new FlowError(403, 'The order shows purchase rates: you do not have permission to see them.');
      return { text: await whatsappText(app.db, request.params.id) };
    },
  );

  /** How, when and with what note an order (or a draft) went to the vendor (O10). */
  function sendDetails(body: { via?: unknown; sentAt?: unknown; note?: unknown }): { via: string; sentAt: Date; note: string | null } {
    const via = clean(body.via);
    if (!(SEND_VIA as readonly string[]).includes(via)) throw new FieldsError({ via: 'Say how it was sent: by email, on WhatsApp, by hand or other.' });
    const now = app.clock.now();
    let sentAt = now;
    const typed = clean(body.sentAt);
    if (typed) {
      const d = new Date(typed);
      if (Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(typed)) throw new FieldsError({ sentAt: 'When it was sent: a date and time.' });
      if (d.getTime() > now.getTime() + 60_000) throw new FieldsError({ sentAt: 'The time it was sent cannot be in the future.' });
      sentAt = d;
    }
    const note = clean(body.note) || null;
    if (note && note.length > 300) throw new FieldsError({ note: 'The note is longer than 300 characters.' });
    return { via, sentAt, note };
  }

  // ---------- make, change ----------
  async function checkHeader(body: Record<string, unknown>, today: string, fixedVendor?: number): Promise<Header> {
    const errors: Record<string, string> = {};
    const vendorId = fixedVendor ?? idOf(body.vendorId);
    let creditDays = 0;
    if (!vendorId) errors.vendorId = 'Choose the vendor.';
    else if (fixedVendor === undefined) {
      const v = await app.db.query<{ problem: string | null; days: number }>('SELECT erp.vendor_po_problem(id) AS problem, credit_days AS days FROM erp.vendor WHERE id = $1', [vendorId]);
      if (!v.rows[0]) errors.vendorId = 'Choose the vendor.';
      else if (v.rows[0].problem) errors.vendorId = v.rows[0].problem;
      creditDays = v.rows[0]?.days ?? 0;
    }
    const deliveryDate = isoDate(body.deliveryDate);
    if (!deliveryDate) errors.deliveryDate = 'Enter the delivery date.';
    else if (deliveryDate < today) errors.deliveryDate = 'The delivery date has already passed.';
    const late = clean(body.deliveryLateReason) || null;
    if (late && late.length > 300) errors.deliveryLateReason = 'The reason is longer than 300 characters.';
    const daysText = clean(body.paymentDays);
    let paymentDays = creditDays;
    if (daysText) {
      if (!/^\d{1,3}$/.test(daysText) || Number(daysText) > 365) errors.paymentDays = 'Payment terms: a whole number of days from 0 to 365.';
      else paymentDays = Number(daysText);
    }
    const freight = clean(body.freightTerms);
    if (!(FREIGHT_TERMS as readonly string[]).includes(freight)) errors.freightTerms = 'Choose the freight terms: Paid, To-Pay or Ex-works (O07).';
    const note = clean(body.note) || null;
    if (note && note.length > 1000) errors.note = 'The terms are longer than 1000 characters.';
    if (Object.keys(errors).length) throw new FieldsError(errors);
    return { vendorId: vendorId!, deliveryDate: deliveryDate!, deliveryLateReason: late, paymentDays, freightTerms: freight as Header['freightTerms'], mtcRequired: body.mtcRequired === true, note };
  }

  /** O06: a delivery later than a requisition's required-by date needs a reason (said on the form; Confirm checks it again). */
  async function checkLate(lines: OrderLineInput[], header: Header): Promise<void> {
    const ids = lines.map((l) => l.requisitionLineId).filter((x): x is number => x !== null);
    if (!ids.length || header.deliveryLateReason) return;
    const { rows } = await app.db.query<{ d: string | null }>(`SELECT to_char(min(required_by), 'DD Mon YYYY') AS d FROM erp.purchase_requisition_line WHERE id = ANY ($1) AND required_by < $2::date`, [ids, header.deliveryDate]);
    if (rows[0]?.d) throw new FieldsError({ deliveryLateReason: `The delivery date is later than a requisition’s required-by date (${rows[0].d}): give the reason (O06).` });
  }

  app.post<{ Body: Record<string, unknown> }>('/purchase-orders', { config: { permission: 'purchase.order.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const today = todayIn(app);
    const header = await checkHeader(request.body, today);
    const lines = await checkOrderLines(app.db, request.body.lines, null);
    await checkLate(lines, header);
    const company = await companyId(app.db);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, delivery_late_reason, payment_days, freight_terms, mtc_required, note, created_by, inter_state)
         VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8, $9, $10, false) RETURNING id::int AS id`,
        [company, header.vendorId, today, header.deliveryDate, header.deliveryLateReason, header.paymentDays, header.freightTerms, header.mtcRequired, header.note, request.user!.id],
      );
      await saveOrderLines(db, rows[0]!.id, lines, today);
      return rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/purchase-orders/:id',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const today = todayIn(app);
      const header = await checkHeader(request.body, today);
      const lines = await checkOrderLines(app.db, request.body.lines, request.params.id);
      await checkLate(lines, header);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'A confirmed order changes only by a revision, with a reason (O13).');
        await db.query(
          `UPDATE erp.purchase_order SET vendor_id = $2, po_date = $3::date, delivery_date = $4::date, delivery_late_reason = $5, payment_days = $6, freight_terms = $7, mtc_required = $8, note = $9 WHERE id = $1`,
          [request.params.id, header.vendorId, today, header.deliveryDate, header.deliveryLateReason, header.paymentDays, header.freightTerms, header.mtcRequired, header.note],
        );
        await saveOrderLines(db, request.params.id, lines, today);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Confirm (O03, O04, O09): one set of checks, the version seen, the number ----------
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/purchase-orders/:id/confirm',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: versionBody } },
    async (request) => {
      const today = todayIn(app);
      const result = await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        await requireReviewed(db, 'purchase_order', request.params.id, request.body.version);
        if (cur.status !== 'draft') throw new FlowError(409, 'This order has already been confirmed.');
        // The order date is today; every line takes the GST rate in force today (G05).
        await db.query('UPDATE erp.purchase_order SET po_date = $2::date WHERE id = $1', [request.params.id, today]);
        await refreshGst(db, request.params.id, today);
        const problems = (await db.query<{ p: string[] }>('SELECT erp.po_confirm_problems($1) AS p', [request.params.id])).rows[0]!.p;
        if (problems.length) throw new FieldsError({ confirm: problems.join('\n') }, 'The order cannot be confirmed yet:');
        const above = (await db.query<{ above: boolean }>('SELECT t.grand_total > s.po_approval_limit AS above FROM erp.po_totals($1) t, erp.purchase_settings s WHERE s.company_id = $2', [request.params.id, cur.companyId])).rows[0]!.above;
        const doc = await nextDocumentNumber(db, 'purchase_order', 'purchase_order', today, request.user!.id);
        // O04 (owner, 12 Nov 2026): an Owner who confirms his own order above the limit approves it in the same step;
        // the activity log shows him as the approver. Anyone else's large order waits for an Owner.
        const approval = !above ? 'not_needed' : may(request, 'purchase.order.approve') ? 'approved' : 'pending';
        await db.query(
          `UPDATE erp.purchase_order SET status = 'confirmed', number = $2, document_number_id = $3, confirmed_by = $4, confirmed_at = now(), approval = $5,
                  approved_by = CASE WHEN $5 = 'approved' THEN $4::bigint END, approved_at = CASE WHEN $5 = 'approved' THEN now() END,
                  approval_note = CASE WHEN $5 = 'approved' THEN $6 END
            WHERE id = $1`,
          [request.params.id, doc.formatted, doc.id, request.user!.id, approval, OWNER_CONFIRM_NOTE],
        );
        return { number: doc.formatted, approval };
      }).catch(rethrowDb);
      return result;
    },
  );

  // ---------- Owner's approval (O04), on exactly the version seen (013) ----------
  app.post<{ Params: { id: number }; Body: { version?: string; note?: string } }>(
    '/purchase-orders/:id/approve',
    { config: { permission: 'purchase.order.approve' }, schema: { params: idParams, body: versionBody } },
    async (request) => {
      const note = clean(request.body.note) || null;
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        await requireReviewed(db, 'purchase_order', request.params.id, request.body.version);
        if (cur.approval !== 'pending') throw new FlowError(409, 'This order is not waiting for approval.');
        await db.query(`UPDATE erp.purchase_order SET approval = 'approved', approved_by = $2, approved_at = now(), approval_note = $3 WHERE id = $1`, [request.params.id, request.user!.id, note]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Send (O10): who, how and when ----------
  app.post<{ Params: { id: number }; Body: { via?: unknown; sentAt?: unknown; note?: unknown } }>(
    '/purchase-orders/:id/send',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const { via, sentAt, note } = sendDetails(request.body);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        if (cur.approval === 'pending') throw new FlowError(409, `This order is above the Owner’s limit: it waits for an Owner’s approval before it can be sent (O04).`);
        if (!['confirmed', 'sent', 'partially_received'].includes(cur.status)) throw new FlowError(409, 'Only a confirmed order is sent to the vendor (O10).');
        if (cur.confirmedAt && sentAt.getTime() < cur.confirmedAt.getTime() - 60_000) throw new FieldsError({ sentAt: 'It cannot have been sent before it was confirmed.' });
        await db.query('INSERT INTO erp.purchase_order_send (po_id, revision, via, sent_at, note, recorded_by) VALUES ($1, $2, $3, $4, $5, $6)', [request.params.id, cur.revision, via, sentAt, note, request.user!.id]);
        await db.query(
          `UPDATE erp.purchase_order SET status = CASE WHEN status = 'confirmed' THEN 'sent' ELSE status END, sent_at = $2, sent_by = $3, sent_via = $4 WHERE id = $1`,
          [request.params.id, sentAt, request.user!.id, via],
        );
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Send a draft before its rates are final (owner, 12 Nov 2026; O10, O13) ----------
  // The first draft send gives the draft its permanent reference DPO/26-27/0001 (gap-free: in this transaction);
  // every draft send is recorded (who, how, when). The draft stays a draft: rates are entered, then Confirm as usual.
  app.post<{ Params: { id: number }; Body: { via?: unknown; sentAt?: unknown; note?: unknown; rateWording?: unknown } }>(
    '/purchase-orders/:id/send-draft',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const { via, sentAt, note } = sendDetails(request.body);
      const wording = clean(request.body.rateWording);
      if (!(DRAFT_RATE_WORDINGS as readonly string[]).includes(wording)) {
        throw new FieldsError({ rateWording: 'Say what the rate column shows for lines without a rate: “As negotiated” or “Through broker”.' });
      }
      const today = todayIn(app);
      return withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft is sent as a draft; a confirmed order is sent as the order (O10).');
        const problem = (await db.query<{ p: string | null }>('SELECT erp.vendor_po_problem(vendor_id) AS p FROM erp.purchase_order WHERE id = $1', [request.params.id])).rows[0]!.p;
        if (problem) throw new FlowError(409, problem);
        const lineCount = (await db.query('SELECT 1 FROM erp.purchase_order_line WHERE po_id = $1', [request.params.id])).rowCount;
        if (!lineCount) throw new FlowError(409, 'Add at least one line before sending the draft.');
        let draftNumber = cur.draftNumber;
        if (!draftNumber) {
          const doc = await nextDocumentNumber(db, 'purchase_order_draft', 'purchase_order_draft', today, request.user!.id);
          draftNumber = doc.formatted;
          await db.query('UPDATE erp.purchase_order SET draft_number = $2, draft_document_number_id = $3, draft_rate_wording = $4 WHERE id = $1', [request.params.id, doc.formatted, doc.id, wording]);
        } else {
          await db.query('UPDATE erp.purchase_order SET draft_rate_wording = $2 WHERE id = $1 AND draft_rate_wording IS DISTINCT FROM $2', [request.params.id, wording]);
        }
        await db.query('INSERT INTO erp.purchase_order_send (po_id, revision, via, sent_at, note, recorded_by, draft) VALUES ($1, 0, $2, $3, $4, $5, true)', [request.params.id, via, sentAt, note, request.user!.id]);
        return { draftNumber };
      }).catch(rethrowDb);
    },
  );

  // ---------- Revise (O13): Rev 1, Rev 2 … with a reason; the earlier version kept; the vendor never changes ----------
  app.post<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/purchase-orders/:id/revise',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'the revision');
      const today = todayIn(app);
      const cur0 = (await app.db.query<{ vendor: number }>('SELECT vendor_id::int AS vendor FROM erp.purchase_order WHERE id = $1', [request.params.id])).rows[0];
      if (!cur0) throw notFound('purchase order');
      if (idOf(request.body.vendorId) !== null && idOf(request.body.vendorId) !== cur0.vendor) {
        throw new FieldsError({ vendorId: 'The vendor cannot be changed once the order is confirmed — cancel it and raise a new order (O13).' });
      }
      const header = await checkHeader(request.body, today, cur0.vendor);
      const lines = await checkOrderLines(app.db, request.body.lines, request.params.id);
      await checkLate(lines, header);
      const result = await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        await requireReviewed(db, 'purchase_order', request.params.id, request.body.version);
        if (!['confirmed', 'sent', 'partially_received'].includes(cur.status)) throw new FlowError(409, 'Only a confirmed, sent or partly received order is revised (O13).');
        await db.query(`SELECT set_config('erp.po_revision', $1, true)`, [String(request.params.id)]);
        const snap = (await db.query<{ s: unknown }>('SELECT erp.po_snapshot($1) AS s', [request.params.id])).rows[0]!.s;
        await db.query('INSERT INTO erp.purchase_order_revision (po_id, revision, snapshot, reason, created_by) VALUES ($1, $2, $3, $4, $5)', [request.params.id, cur.revision, snap, reason, request.user!.id]);
        await saveOrderLines(db, request.params.id, lines, cur.poDate);
        // A revised order stays confirmed, so every line must be as complete as at Confirm (O03, O13).
        const problems = (await db.query<{ p: string[] }>('SELECT erp.po_problems($1, false) AS p', [request.params.id])).rows[0]!.p;
        if (problems.length) throw new FieldsError({ confirm: problems.join('\n') }, 'The revised order is not complete:');
        const check = (
          await db.query<{ raises: boolean; above: boolean }>(
            `SELECT erp.po_revision_raises($1, $2::jsonb) AS raises, t.grand_total > s.po_approval_limit AS above FROM erp.po_totals($1) t, erp.purchase_settings s WHERE s.company_id = $3`,
            [request.params.id, JSON.stringify(snap), cur.companyId],
          )
        ).rows[0]!;
        // O13 + O04: a higher rate or quantity above the limit waits for the Owner again; within the limit nothing waits.
        const ownerApproves = check.raises && check.above && may(request, 'purchase.order.approve');
        const approval = ownerApproves ? 'approved' : check.raises && check.above ? 'pending' : !check.above && cur.approval === 'pending' ? 'not_needed' : cur.approval;
        await db.query(
          `UPDATE erp.purchase_order SET revision = revision + 1, revision_reason = $2, delivery_date = $3::date, delivery_late_reason = $4, payment_days = $5, freight_terms = $6,
                  mtc_required = $7, note = $8, approval = $9,
                  approved_by = CASE WHEN $10 THEN $11::bigint WHEN $9 = 'approved' THEN approved_by END,
                  approved_at = CASE WHEN $10 THEN now() WHEN $9 = 'approved' THEN approved_at END,
                  approval_note = CASE WHEN $10 THEN $12 WHEN $9 = 'approved' THEN approval_note END,
                  status = CASE WHEN status = 'sent' THEN 'confirmed' ELSE status END
            WHERE id = $1`,
          [request.params.id, reason, header.deliveryDate, header.deliveryLateReason, header.paymentDays, header.freightTerms, header.mtcRequired, header.note, approval, ownerApproves, request.user!.id, OWNER_CONFIRM_NOTE],
        );
        await db.query(`SELECT set_config('erp.po_revision', '', true)`);
        return { revision: cur.revision + 1, approval };
      }).catch(rethrowDb);
      return result;
    },
  );

  // ---------- Cancel (O11) ----------
  app.post<{ Params: { id: number }; Body: { reason?: string } }>(
    '/purchase-orders/:id/cancel',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'cancelling the order');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        // O11 (Codex P1, 24 Nov 2026): a posted, non-reversed GRN blocks cancelling, even when QC rejected every bar and the
        // net received quantity is 0 — the database refuses it too.
        const got = await db.query('SELECT 1 FROM erp.purchase_order_line l WHERE l.po_id = $1 AND (l.received_qty > 0 OR erp.po_line_has_receipts(l.id))', [request.params.id]);
        if (got.rowCount) throw new FlowError(409, 'A GRN has been posted against this order: it cannot be cancelled. If the vendor will not send the rest, close the order instead (O11).');
        if (!['draft', 'confirmed', 'sent'].includes(cur.status)) throw new FlowError(409, `A ${STATUS_WORDS[cur.status]!.toLowerCase()} order cannot be cancelled (O11).`);
        await db.query(`UPDATE erp.purchase_order SET status = 'cancelled', status_reason = $2 WHERE id = $1`, [request.params.id, reason]);
        if (cur.documentNumberId) await cancelDocumentNumber(db, cur.documentNumberId);
        if (cur.draftDocumentNumberId && !cur.documentNumberId) await cancelDocumentNumber(db, cur.draftDocumentNumberId);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Short-close (O12, R06): only from Partially received; balance back to the requisition, or closed ----------
  app.post<{ Params: { id: number }; Body: { reason?: string; choice?: string } }>(
    '/purchase-orders/:id/short-close',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'short-closing the order');
      const choice = clean(request.body.choice);
      if (!['return', 'close'].includes(choice)) throw new FieldsError({ choice: 'Choose: send the unreceived balance back to the requisition, or close it completely (O12).' });
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        if (cur.status !== 'partially_received') throw new FlowError(409, 'Only a partially received order is short-closed (O12).');
        await db.query(`SELECT set_config('erp.po_short_close', $1, true)`, [String(request.params.id)]);
        if (choice === 'return') {
          await db.query(
            // A line whose balance was already closed keeps the choice made for it (Codex, 16 Nov 2026).
            `UPDATE erp.purchase_order_line SET returned_qty = greatest(quantity - received_qty, 0)
              WHERE po_id = $1 AND requisition_line_id IS NOT NULL AND quantity > received_qty AND closed_at IS NULL`,
            [request.params.id],
          );
        }
        await db.query(`UPDATE erp.purchase_order SET status = 'short_closed', status_reason = $2, short_close_choice = $3 WHERE id = $1`, [request.params.id, reason, choice]);
        await db.query(`SELECT set_config('erp.po_short_close', '', true)`);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Close the balance of one line (owner, 13 Nov 2026): less than ordered arrived ----------
  // Purchase or an Owner closes what is still to come on one line of a partly received order, with a reason, choosing to
  // send it back to its requisition ('return') or to close it ('close'), as O12 does for a whole order. Logged.
  app.post<{ Params: { id: number; lineId: number }; Body: { reason?: string; choice?: string; version?: string } }>(
    '/purchase-orders/:id/lines/:lineId/close-balance',
    { config: { permission: 'purchase.order.create' }, schema: { params: { type: 'object', properties: { id: idParams.properties.id, lineId: idParams.properties.id } }, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'closing the balance of the line');
      const choice = clean(request.body.choice);
      if (!['return', 'close'].includes(choice)) throw new FieldsError({ choice: 'Choose: send the balance back to the requisition, or close it (O12).' });
      const result = await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockOrder(db, request.params.id);
        await requireReviewed(db, 'purchase_order', request.params.id, typeof request.body.version === 'string' ? request.body.version : undefined);
        if (cur.status !== 'partially_received') throw new FlowError(409, 'The balance of a line is closed on a partly received order.');
        const line = (await db.query<{ balance: string; requisition: boolean; closed: boolean; received: string }>(
          `SELECT greatest(quantity - received_qty, 0)::text AS balance, requisition_line_id IS NOT NULL AS requisition, closed_at IS NOT NULL AS closed, received_qty::text AS received
             FROM erp.purchase_order_line WHERE id = $1 AND po_id = $2 FOR UPDATE`,
          [request.params.lineId, request.params.id],
        )).rows[0];
        if (!line) throw notFound('order line');
        if (line.closed) throw new FlowError(409, 'The balance of this line is already closed.');
        if (line.balance === '0.000') throw new FlowError(409, 'Nothing is still to come on this line.');
        if (line.received === '0.000') throw new FlowError(409, 'Nothing has arrived on this line yet: revise or short-close the order instead (O12, O13).');
        if (choice === 'return' && !line.requisition) throw new FieldsError({ choice: 'This line did not come from a requisition: choose Close.' });
        await db.query(`SELECT set_config('erp.po_line_close', $1, true)`, [String(request.params.id)]);
        await db.query(
          `UPDATE erp.purchase_order_line SET closed_qty = $2::numeric, close_choice = $3, close_reason = $4, closed_by = $5, closed_at = now(),
                  returned_qty = CASE WHEN $3 = 'return' THEN returned_qty + $2::numeric ELSE returned_qty END
            WHERE id = $1`,
          [request.params.lineId, line.balance, choice, reason, request.user!.id],
        );
        const open = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM erp.purchase_order_line WHERE po_id = $1 AND received_qty + closed_qty < quantity', [request.params.id])).rows[0]!.n;
        if (open === 0) await db.query(`UPDATE erp.purchase_order SET status = 'received' WHERE id = $1`, [request.params.id]);
        await db.query(`SELECT set_config('erp.po_line_close', '', true)`);
        return { closed: qty(line.balance), orderStatus: open === 0 ? 'received' : 'partially_received' };
      }).catch(rethrowDb);
      return { ok: true, ...result };
    },
  );

  // ---------- Repeat (O01): a new draft with the same vendor, products, quantities and rates ----------
  app.post<{ Params: { id: number } }>(
    '/purchase-orders/:id/repeat',
    { config: { permission: 'purchase.order.create' }, schema: { params: idParams } },
    async (request, reply) => {
      const today = todayIn(app);
      const src = (await app.db.query('SELECT * FROM erp.purchase_order WHERE id = $1', [request.params.id])).rows[0];
      if (!src) throw notFound('purchase order');
      if (src.status === 'draft') throw new FlowError(409, 'A draft is not repeated: change it instead.');
      const problem = (await app.db.query<{ p: string | null }>('SELECT erp.vendor_po_problem($1) AS p', [src.vendor_id])).rows[0]!.p;
      if (problem) throw new FlowError(409, problem);
      const { rows: srcLines } = await app.db.query(
        `SELECT l.product_id::int AS "productId", l.quantity::text AS quantity, l.unit, l.length_mm::text AS "lengthMm", CASE WHEN l.weight_typed THEN l.weight_kg::text END AS "weightKg",
                l.rate::text AS rate, l.rate_basis AS "rateBasis", l.note FROM erp.purchase_order_line l JOIN erp.product p ON p.id = l.product_id WHERE l.po_id = $1 AND p.is_active ORDER BY l.line_no`,
        [request.params.id],
      );
      if (!srcLines.length) throw new FlowError(409, 'None of this order’s products is active any more (P12).');
      const lines = await checkOrderLines(app.db, srcLines, null);
      const vendorDays = (await app.db.query<{ d: number }>('SELECT credit_days AS d FROM erp.vendor WHERE id = $1', [src.vendor_id])).rows[0]!.d;
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, mtc_required, note, created_by, inter_state, repeat_of)
           VALUES ($1, $2, $3::date, erp.next_working_day($3::date), $4, $5, $6, $7, $8, false, $9) RETURNING id::int AS id`,
          [src.company_id, src.vendor_id, today, vendorDays, src.freight_terms, src.mtc_required, src.note, request.user!.id, src.id],
        );
        await saveOrderLines(db, rows[0]!.id, lines, today);
        return rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  // What a new order starts with: the delivery date (O06), the units and bases, the freight terms.
  app.get('/purchase-orders/defaults', { config: { permission: 'purchase.order.create' } }, async () => ({
    deliveryDate: (await app.db.query<{ d: string }>(`SELECT to_char(erp.next_working_day($1::date), 'YYYY-MM-DD') AS d`, [todayIn(app)])).rows[0]!.d,
    today: todayIn(app),
    units: UNITS.map((u) => ({ value: u, label: UNIT_WORDS[u] })),
    bases: RATE_BASES.map((b) => ({ value: b, label: BASIS_WORDS[b] })),
    freightTerms: FREIGHT_TERMS.map((f) => ({ value: f, label: FREIGHT_WORDS[f] })),
    sendVia: SEND_VIA.map((v) => ({ value: v, label: VIA_WORDS[v] })),
  }));
}

interface Locked {
  status: string;
  approval: string;
  revision: number;
  companyId: number;
  poDate: string;
  documentNumberId: number | null;
  confirmedAt: Date | null;
  draftNumber: string | null;
  draftDocumentNumberId: number | null;
}

async function lockOrder(db: pg.PoolClient, orderId: number): Promise<Locked> {
  const { rows } = await db.query<Locked>(
    `SELECT status, approval, revision, company_id AS "companyId", to_char(po_date, 'YYYY-MM-DD') AS "poDate", document_number_id::int AS "documentNumberId", confirmed_at AS "confirmedAt",
            draft_number AS "draftNumber", draft_document_number_id::int AS "draftDocumentNumberId"
       FROM erp.purchase_order WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  if (!rows[0]) throw notFound('purchase order');
  // The lines are part of the version an approver sees (013): lock them too.
  await db.query('SELECT 1 FROM erp.purchase_order_line WHERE po_id = $1 ORDER BY id FOR UPDATE', [orderId]);
  return rows[0];
}
