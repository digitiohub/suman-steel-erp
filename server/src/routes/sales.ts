// Phase 4a — quotations and sales orders (E01–E15, S01–S15) with the credit check (H01–H05) and the sales settings.
// Migration 024 holds the rules; this file reads the screen's words, checks amounts as text and lets the database
// refuse what it must. Nothing is deleted: a quotation is marked lost, an order is cancelled with a reason.
//
//   sales.quotation.create     make, change, send, revise, mark lost, accept a quotation
//   sales.order.create         make, change a draft, confirm, amend, hold, release, repeat
//   customer.credit.override   approve an order above the credit limit (H01, H05)
//   Owner                      approve a low-margin quotation (E12), cancel a confirmed order (S13), release an advance order (S09)

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { fromPaise, paise } from '../decimal.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, needReason, notFound } from '../purchase/lines.js';
import { rupeeText } from '../purchase/pdf.js';
import {
  alertOwner, anyObject, BASIS_SHORT, checkSalesLines, dateField, FREIGHT, FREIGHT_LABELS, idField, idParams, must, oneOf, registerList, rupeesField, stepsOf, textField, throwIfAny,
  type Body, type Errors, type SalesLine,
} from '../sales/common.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/pdf.js';
import { may } from './customers.js';
import { documentHistory } from './requisitions.js';
import { todayIn } from './vendors.js';

export const READ_QUOTES = 'any:sales.quotation.create|sales.order.create|report.view';
export const READ_SALES_ORDERS = 'any:sales.order.create|sales.delivery.create|sales.invoice.create|report.view';
const READ_CHOICES = 'any:sales.quotation.create|sales.order.create|sales.delivery.create|sales.invoice.create|money.receipt.create';

export const QUOTE_WORDS: Record<string, string> = { draft: 'Draft', sent: 'Sent', accepted: 'Accepted', lost: 'Lost' };
export const ORDER_WORDS: Record<string, string> = { draft: 'Draft', confirmed: 'Confirmed', closed: 'Closed', short_closed: 'Short-closed', cancelled: 'Cancelled' };

const money = (v?: string | null) => rupeeText(v ?? null);
const trimQty = (s?: string | null) => (!s ? '' : s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/** The line columns both documents share, as the screen reads them. */
const LINE_JSON = (c: string) => `jsonb_build_object('id', ${c}.id, 'lineNo', ${c}.line_no, 'productId', ${c}.product_id, 'product', erp.product_label(${c}.product_id),
  'customerGrade', ${c}.customer_grade, 'unit', ${c}.unit, 'quantity', ${c}.quantity::text, 'lengthMm', trim_scale(${c}.length_mm)::text, 'widthMm', trim_scale(${c}.width_mm)::text,
  'weightKg', ${c}.weight_kg::text, 'rate', ${c}.rate::text, 'rateBasis', ${c}.rate_basis, 'finishSize', ${c}.finish_size, 'roughSize', ${c}.rough_size, 'lightCut', ${c}.light_cut,
  'mgProcessId', ${c}.mg_process_id, 'mgProcess', (SELECT name FROM erp.mg_process WHERE id = ${c}.mg_process_id), 'mgQuantity', ${c}.mg_quantity::text, 'mgRate', ${c}.mg_rate::text,
  'mgAmount', ${c}.mg_amount::text, 'amount', ${c}.amount::text, 'gstRate', trim_scale(${c}.gst_rate)::text, 'note', ${c}.note,
  'sizeProblem', erp.sales_size_problem(${c}.finish_size, ${c}.rough_size, ${c}.light_cut))`;

/** Saves the lines of a draft: all of them again, in order. The weight is the typed one, else the product's own formula. */
async function saveLines(db: pg.PoolClient, table: 'quotation_line' | 'sales_order_line', parent: 'quotation_id' | 'order_id', parentId: number, lines: SalesLine[]): Promise<void> {
  await db.query(`DELETE FROM erp.${table} WHERE ${parent} = $1`, [parentId]);
  const count: Record<string, number> = {};
  for (const l of lines) {
    const n = (count[l.option] = (count[l.option] ?? 0) + 1);
    const cols = ['product_id', 'customer_grade', 'unit', 'quantity', 'length_mm', 'width_mm', 'weight_kg', 'rate', 'rate_basis', 'finish_size', 'rough_size', 'light_cut', 'mg_process_id', 'mg_quantity', 'mg_rate', 'note'];
    const vals = [l.productId, l.customerGrade, l.unit, l.quantity, l.lengthMm, l.widthMm, l.weightKg, l.rate, l.rateBasis, l.finishSize, l.roughSize, l.lightCut, l.mgProcessId, l.mgQuantity, l.mgRate, l.note];
    const opt = table === 'quotation_line' ? ', option_code' : '';
    await db.query(
      `INSERT INTO erp.${table} (${parent}, line_no${opt}, ${cols.join(', ')})
       SELECT $1, $2${opt ? ', $19' : ''}, $3, $4, $5, $6::numeric, $7::numeric, $8::numeric,
              CASE WHEN $5 = 'kg' THEN $6::numeric ELSE coalesce($9::numeric, erp.sales_line_weight($3, $5, $6::numeric, $7::numeric, $8::numeric)) END,
              $10::numeric, $11, $12, $13, $14, $15, $16::numeric, $17::numeric, $18`,
      [parentId, n, ...vals, ...(opt ? [l.option] : [])],
    );
  }
}

async function siteOf(db: pg.PoolClient, siteId: number): Promise<{ id: number; customerId: number; active: boolean }> {
  const r = await db.query<{ id: number; customerId: number; active: boolean }>(
    `SELECT s.id::int AS id, s.customer_id::int AS "customerId", s.is_active AND erp.party_usable_for_new_document('customer', s.customer_id) AS active FROM erp.customer_site s WHERE s.id = $1`,
    [siteId],
  );
  if (!r.rows[0]) throw notFound('customer plant');
  return r.rows[0];
}

/** An address of this plant, of the kind asked, or a refusal (C12). */
async function addressOf(db: pg.PoolClient, siteId: number, addressId: number | null, kind: 'billing' | 'delivery'): Promise<number | null> {
  if (addressId === null) {
    const d = await db.query<{ id: number }>(`SELECT id::int AS id FROM erp.address WHERE customer_site_id = $1 AND kind = $2 AND is_active ORDER BY is_default DESC, id LIMIT 1`, [siteId, kind]);
    return d.rows[0]?.id ?? null;
  }
  const r = await db.query(`SELECT 1 FROM erp.address WHERE id = $1 AND customer_site_id = $2 AND kind = $3 AND is_active`, [addressId, siteId, kind]);
  if (r.rowCount === 0) throw new FlowError(400, `That ${kind} address is not one of this plant’s (C12).`);
  return addressId;
}

// ---------------------------------------------------------------------------------------------------------------
// Quotation
// ---------------------------------------------------------------------------------------------------------------
interface QuoteInput {
  customerSiteId: number | null;
  prospectName: string | null;
  prospectContact: string | null;
  prospectState: string | null;
  validUntil: string | null;
  freightTerms: string | null;
  terms: string | null;
  note: string | null;
  lines: SalesLine[];
}

function checkQuote(raw: Body): QuoteInput {
  const errors: Errors = {};
  const customerSiteId = idField(raw.customerSiteId, 'customer', errors, 'customerSiteId');
  const prospectName = textField(raw.prospectName, 120, 'customer’s name', errors, 'prospectName');
  if (!customerSiteId && !prospectName) errors.customerSiteId = 'Choose the customer, or type a new customer’s name (E02).';
  const prospectState = clean(raw.prospectState) || null;
  if (prospectState && !/^\d{2}$/.test(prospectState)) errors.prospectState = 'Choose the state from the list.';
  const input = {
    customerSiteId,
    prospectName: customerSiteId ? null : prospectName,
    prospectContact: textField(raw.prospectContact, 200, 'contact', errors, 'prospectContact'),
    prospectState: customerSiteId ? null : prospectState,
    validUntil: dateField(raw.validUntil, 'valid-until date', errors, 'validUntil'),
    freightTerms: oneOf(raw.freightTerms, FREIGHT, 'freight terms', errors, 'freightTerms'),
    terms: textField(raw.terms, 2000, 'terms', errors, 'terms'),
    note: textField(raw.note, 500, 'note', errors, 'note'),
    lines: checkSalesLines(raw.lines, true, errors),
  };
  throwIfAny(errors);
  return input;
}

async function saveQuote(db: pg.PoolClient, id: number | null, q: QuoteInput, userId: number, today: string): Promise<number> {
  if (q.customerSiteId && !(await siteOf(db, q.customerSiteId)).active) throw new FlowError(409, 'This customer (or plant) is not active.');
  const days = (await db.query<{ d: number }>('SELECT quote_validity_days AS d FROM erp.sales_settings ORDER BY company_id LIMIT 1')).rows[0]!.d;
  if (id === null) {
    id = (await db.query<{ id: number }>(
      `INSERT INTO erp.quotation (company_id, customer_site_id, prospect_name, prospect_contact, prospect_state, quote_date, valid_until, freight_terms, terms, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::date, coalesce($7::date, $6::date + $8::int), $9, $10, $11, $12) RETURNING id::int AS id`,
      [await companyId(db), q.customerSiteId, q.prospectName, q.prospectContact, q.prospectState, today, q.validUntil, days, q.freightTerms, q.terms, q.note, userId],
    )).rows[0]!.id;
  } else {
    // A change to a draft takes away an earlier margin approval: the Owner approves what is sent (E12).
    await must(db, `UPDATE erp.quotation SET customer_site_id = $2, prospect_name = $3, prospect_contact = $4, prospect_state = $5, valid_until = coalesce($6::date, valid_until),
                      freight_terms = $7, terms = $8, note = $9, margin_approved_by = NULL, margin_approved_at = NULL WHERE id = $1 AND status = 'draft'`,
      [id, q.customerSiteId, q.prospectName, q.prospectContact, q.prospectState, q.validUntil, q.freightTerms, q.terms, q.note],
      'Only a draft quotation is changed. A sent quotation is revised, with a reason (E06).');
  }
  await saveLines(db, 'quotation_line', 'quotation_id', id, q.lines);
  return id;
}

// ---------------------------------------------------------------------------------------------------------------
// Sales order
// ---------------------------------------------------------------------------------------------------------------
interface OrderInput {
  customerSiteId: number;
  billingAddressId: number | null;
  deliveryAddressId: number | null;
  poNo: string | null;
  poDate: string | null;
  verbalBy: string | null;
  deliveryDate: string | null;
  freightTerms: string | null;
  advanceAmount: string | null;
  note: string | null;
  lines: SalesLine[];
}

function checkOrder(raw: Body): OrderInput {
  const errors: Errors = {};
  const input = {
    customerSiteId: idField(raw.customerSiteId, 'customer and plant', errors, 'customerSiteId', true) ?? 0,
    billingAddressId: idField(raw.billingAddressId, 'billing address', errors, 'billingAddressId'),
    deliveryAddressId: idField(raw.deliveryAddressId, 'delivery address', errors, 'deliveryAddressId'),
    poNo: textField(raw.poNo, 40, 'customer’s PO number', errors, 'poNo'),
    poDate: dateField(raw.poDate, 'PO date', errors, 'poDate'),
    verbalBy: textField(raw.verbalBy, 80, 'name of the person who gave the verbal order', errors, 'verbalBy'),
    deliveryDate: dateField(raw.deliveryDate, 'delivery date', errors, 'deliveryDate'),
    freightTerms: oneOf(raw.freightTerms, FREIGHT, 'freight terms', errors, 'freightTerms'),
    advanceAmount: rupeesField(raw.advanceAmount, 'advance', errors, 'advanceAmount'),
    note: textField(raw.note, 500, 'note', errors, 'note'),
    lines: checkSalesLines(raw.lines, false, errors),
  };
  throwIfAny(errors);
  return input;
}

async function saveOrder(db: pg.PoolClient, id: number | null, o: OrderInput, userId: number, today: string, extra: { quotationId?: number; repeatOf?: number } = {}): Promise<number> {
  if (!(await siteOf(db, o.customerSiteId)).active) throw new FlowError(409, 'This customer (or plant) is not active.');
  const billing = await addressOf(db, o.customerSiteId, o.billingAddressId, 'billing');
  const delivery = await addressOf(db, o.customerSiteId, o.deliveryAddressId, 'delivery');
  const values = [o.customerSiteId, billing, delivery, o.poNo, o.poDate, o.verbalBy, o.deliveryDate, o.freightTerms, o.advanceAmount, o.note];
  if (id === null) {
    id = (await db.query<{ id: number }>(
      `INSERT INTO erp.sales_order (company_id, order_date, created_by, quotation_id, repeat_of_id, customer_site_id, billing_address_id, delivery_address_id, po_no, po_date, verbal_by, delivery_date, freight_terms, advance_amount, note)
       VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12::date, $13, $14::numeric, $15) RETURNING id::int AS id`,
      [await companyId(db), today, userId, extra.quotationId ?? null, extra.repeatOf ?? null, ...values],
    )).rows[0]!.id;
  } else {
    // An approval of the credit was for the order as it was: a changed draft is approved again (H01).
    await must(db, `UPDATE erp.sales_order SET customer_site_id = $2, billing_address_id = $3, delivery_address_id = $4, po_no = $5, po_date = $6::date, verbal_by = $7, delivery_date = $8::date,
                      freight_terms = $9, advance_amount = $10::numeric, note = $11, credit_approved_by = CASE WHEN status = 'draft' THEN NULL ELSE credit_approved_by END,
                      credit_approved_total = CASE WHEN status = 'draft' THEN NULL ELSE credit_approved_total END WHERE id = $1 AND status IN ('draft', 'confirmed')`,
      [id, ...values], 'This order is closed or cancelled: it does not change (S15).');
  }
  await saveLines(db, 'sales_order_line', 'order_id', id, o.lines);
  return id;
}

/** What the order screen shows of the customer: credit limit and what is used of it (H01), hold (H03). */
async function creditFacts(db: pg.Pool | pg.PoolClient, siteId: number, exceptOrder: number | null) {
  const r = await db.query(
    `SELECT s.credit_basis AS "creditBasis", s.credit_days AS "creditDays", s.credit_limit::text AS "creditLimit", s.no_limit AS "noLimit", c.credit_hold AS "creditHold",
            c.credit_hold_reason AS "creditHoldReason", erp.credit_used(s.id, $2)::text AS used
       FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = $1`,
    [siteId, exceptOrder],
  );
  return r.rows[0] ?? null;
}

export function registerSalesRoutes(app: FastifyInstance): void {
  const me = (request: FastifyRequest) => request.user!.id;

  // -------- settings ----------------------------------------------------------------------------------------
  const SETTINGS = `quote_validity_days AS "quoteValidityDays", delivery_days AS "deliveryDays", margin_limit_pct::text AS "marginLimitPct", over_send_pct::text AS "overSendPct",
    weight_tolerance_pct::text AS "weightTolerancePct", discount_limit_pct::text AS "discountLimitPct", invoice_back_days AS "invoiceBackDays",
    eway_inter_limit::text AS "ewayInterLimit", eway_intra_limit::text AS "ewayIntraLimit", row_version::int AS "rowVersion"`;
  app.get('/sales-settings', { config: { permission: 'company.settings' } }, async (request) => ({
    settings: (await app.db.query(`SELECT ${SETTINGS} FROM erp.sales_settings ORDER BY company_id LIMIT 1`)).rows[0],
    processes: (await app.db.query(`SELECT id::int AS id, code, name, basis, rate::text AS rate, charge_id::int AS "chargeId", is_active AS "isActive" FROM erp.mg_process ORDER BY id`)).rows,
    charges: (await app.db.query(`SELECT id::int AS id, name FROM erp.charge WHERE is_active AND confirmed_at IS NOT NULL AND applies_to IN ('sales', 'both') ORDER BY name`)).rows,
    may: { edit: may(request, 'company.settings') },
  }));
  app.put<{ Body: Body }>('/sales-settings', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: Errors = {};
    const pct = (k: string, label: string) => {
      const v = clean(b[k]);
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(v) || Number(v.split('.')[0]) > 100) errors[k] = `The ${label} is a percentage from 0 to 100, for example 5 or 2.50.`;
      return v;
    };
    const whole = (k: string, label: string, max: number) => {
      const v = clean(b[k]);
      if (!/^\d{1,3}$/.test(v) || Number(v) > max) errors[k] = `The ${label} is a whole number up to ${max}.`;
      return v;
    };
    const values = [
      whole('quoteValidityDays', 'validity of a quotation', 180), whole('deliveryDays', 'delivery time', 90), pct('marginLimitPct', 'margin limit'), pct('overSendPct', 'over-send limit'),
      pct('weightTolerancePct', 'weight tolerance'), pct('discountLimitPct', 'discount limit'), whole('invoiceBackDays', 'days an invoice may be dated back', 30),
      rupeesField(b.ewayInterLimit, 'e-way bill limit between states', errors, 'ewayInterLimit', true), rupeesField(b.ewayIntraLimit, 'e-way bill limit within the state', errors, 'ewayIntraLimit', true),
    ];
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      await db.query(
        `UPDATE erp.sales_settings SET quote_validity_days = $1::int, delivery_days = $2::int, margin_limit_pct = $3::numeric, over_send_pct = $4::numeric, weight_tolerance_pct = $5::numeric,
                discount_limit_pct = $6::numeric, invoice_back_days = $7::int, eway_inter_limit = $8::numeric, eway_intra_limit = $9::numeric, updated_by = $10, updated_at = now()`,
        [...values, me(request)],
      );
      // L13: the weight tolerance changes only with the Owner (the route is company.settings, which only Owners hold).
    }).catch(rethrowDb);
    return { ok: true };
  });

  // -------- what the forms pick from -------------------------------------------------------------------------
  app.get<{ Querystring: { q?: string } }>('/sales/choices', { config: { permission: READ_CHOICES } }, async () => {
    const [sites, products, processes, states] = await Promise.all([
      app.db.query(
        `SELECT s.id::int AS id, c.id::int AS "customerId", c.code, c.legal_name AS customer, s.plant_name AS plant, c.state_code AS "stateCode", c.credit_hold AS "creditHold",
                s.credit_basis AS "creditBasis",
                coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'isDefault', a.is_default, 'stateCode', a.state_code,
                                                              'text', a.line1 || coalesce(', ' || a.line2, '') || ', ' || a.city || coalesce(' ' || a.pincode, '')) ORDER BY a.kind, a.is_default DESC, a.id)
                            FROM erp.address a WHERE a.customer_site_id = s.id AND a.is_active), '[]') AS addresses
           FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id
          WHERE s.is_active AND erp.party_usable_for_new_document('customer', c.id) ORDER BY c.legal_name, s.site_no`,
      ),
      app.db.query(
        `SELECT p.id::int AS id, erp.product_label(p.id) AS label, p.sell_unit AS unit, CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind"
           FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.is_active ORDER BY 2`,
      ),
      app.db.query(`SELECT id::int AS id, name, basis, rate::text AS rate FROM erp.mg_process WHERE is_active ORDER BY id`),
      app.db.query(`SELECT code, name FROM erp.gst_state ORDER BY name`),
    ]);
    return { sites: sites.rows, products: products.rows, processes: processes.rows, states: states.rows, freight: FREIGHT.map((f) => ({ value: f, label: FREIGHT_LABELS[f] })) };
  });

  /** The last rate this customer paid for a product, and the average (E07: shown beside the rate box). */
  app.get<{ Querystring: { productId?: string; siteId?: string } }>('/sales/last-rate', { config: { permission: READ_CHOICES } }, async (request) => {
    const productId = idOf(request.query.productId);
    if (!productId) return { last: null };
    const r = await app.db.query(
      `SELECT (SELECT l.rate::text || ' ' || l.rate_basis FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id
                WHERE l.product_id = $1 AND o.status <> 'draft' AND o.status <> 'cancelled' AND ($2::bigint IS NULL OR o.customer_site_id = $2) AND l.rate IS NOT NULL ORDER BY o.confirmed_at DESC LIMIT 1) AS last,
              (SELECT round(avg(l.rate), 2)::text FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id
                WHERE l.product_id = $1 AND o.status IN ('confirmed', 'closed', 'short_closed') AND l.rate_basis = 'per_kg') AS average`,
      [productId, idOf(request.query.siteId)],
    );
    return r.rows[0];
  });

  // -------- quotations ---------------------------------------------------------------------------------------
  const Q_FROM = `erp.quotation q LEFT JOIN erp.customer_site s ON s.id = q.customer_site_id LEFT JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL erp.quotation_totals(q.id, 'A') t`;
  registerList(app, {
    path: '/quotations', permission: READ_QUOTES, key: 'quotations', from: Q_FROM, order: 'q.id DESC', file: 'quotations',
    columns: `q.id::int AS id, q.number, q.revision, q.status, coalesce(c.legal_name || ' · ' || s.plant_name, q.prospect_name || ' (new)') AS customer,
              to_char(q.quote_date, 'YYYY-MM-DD') AS "quoteDate", to_char(q.valid_until, 'YYYY-MM-DD') AS "validUntil", q.valid_until < erp.today_ist() AND q.status = 'sent' AS expired,
              t.grand_total::text AS "grandTotal", (SELECT count(DISTINCT option_code)::int FROM erp.quotation_line WHERE quotation_id = q.id) AS options`,
    search: ['q.number', 'c.legal_name', 's.plant_name', 'q.prospect_name'],
    statuses: { draft: `q.status = 'draft'`, sent: `q.status = 'sent' AND q.valid_until >= erp.today_ist()`, expired: `q.status = 'sent' AND q.valid_until < erp.today_ist()`, accepted: `q.status = 'accepted'`, lost: `q.status = 'lost'` },
    date: 'q.quote_date',
    excel: [['Number', 'number'], ['Revision', 'revision'], ['Status', 'statusLabel'], ['Customer', 'customer'], ['Date', 'quoteDate'], ['Valid until', 'validUntil'], ['Total of option A (₹)', 'grandTotal']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: r.expired ? 'Expired' : QUOTE_WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'sales.quotation.create') } }),
  });

  async function quoteBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT q.id::int AS id, q.number, q.revision, q.status, q.customer_site_id::int AS "customerSiteId", c.legal_name AS customer, s.plant_name AS plant,
              q.prospect_name AS "prospectName", q.prospect_contact AS "prospectContact", q.prospect_state AS "prospectState",
              coalesce(c.state_code, q.prospect_state) AS "stateCode", coalesce(c.state_code, q.prospect_state) IS NOT NULL AND coalesce(c.state_code, q.prospect_state) <> co.state_code AS "interState",
              to_char(q.quote_date, 'YYYY-MM-DD') AS "quoteDate", to_char(q.valid_until, 'YYYY-MM-DD') AS "validUntil", q.valid_until < erp.today_ist() AND q.status = 'sent' AS expired,
              q.freight_terms AS "freightTerms", q.terms, q.note, q.accepted_option AS "acceptedOption", q.status_reason AS "statusReason",
              mu.full_name AS "marginApprovedBy", cu.full_name AS "madeBy", erp.quotation_low_margin(q.id) AS "lowMarginLines", q.row_version::int AS "rowVersion",
              (SELECT o.id::int FROM erp.sales_order o WHERE o.quotation_id = q.id ORDER BY o.id DESC LIMIT 1) AS "orderId"
         FROM erp.quotation q CROSS JOIN LATERAL (SELECT state_code FROM erp.company ORDER BY id LIMIT 1) co LEFT JOIN erp.customer_site s ON s.id = q.customer_site_id LEFT JOIN erp.customer c ON c.id = s.customer_id
         JOIN erp.app_user cu ON cu.id = q.created_by LEFT JOIN erp.app_user mu ON mu.id = q.margin_approved_by WHERE q.id = $1`,
      [id],
    )).rows[0];
    if (!head) throw notFound('quotation');
    const seeCost = may(request, 'cost.view') || may(request, 'margin.view');
    const lines = (await app.db.query(
      `SELECT ${LINE_JSON('c')} || jsonb_build_object('option', c.option_code,
                'costPerKg', CASE WHEN $2 THEN c.cost_per_kg::text END,
                'marginPct', CASE WHEN $2 THEN erp.sales_margin_pct(c.amount, c.weight_kg, c.cost_per_kg)::text END,
                'lowMargin', coalesce(erp.sales_margin_pct(c.amount, c.weight_kg, c.cost_per_kg), -1) < (SELECT margin_limit_pct FROM erp.sales_settings ORDER BY company_id LIMIT 1)) AS l
         FROM erp.quotation_line_calc c WHERE c.quotation_id = $1 ORDER BY c.option_code, c.line_no`,
      [id, seeCost],
    )).rows.map((r) => r.l);
    const options = [...new Set(lines.map((l) => l.option as string))];
    const totals = Object.fromEntries(await Promise.all(options.map(async (o) => [o, (await app.db.query(`SELECT taxable::text, gst::text, round_off::text AS "roundOff", grand_total::text AS "grandTotal" FROM erp.quotation_totals($1, $2)`, [id, o])).rows[0]])));
    const revisions = (await app.db.query(`SELECT r.revision, r.reason, u.full_name AS "madeBy", to_char(r.made_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "madeAt" FROM erp.quotation_revision r LEFT JOIN erp.app_user u ON u.id = r.made_by WHERE r.quotation_id = $1 ORDER BY r.revision DESC`, [id])).rows;
    const make = may(request, 'sales.quotation.create');
    const needsApproval = head.lowMarginLines > 0 && !head.marginApprovedBy;
    return {
      quotation: { ...head, statusLabel: head.expired ? 'Expired' : QUOTE_WORDS[head.status] },
      lines, options, totals, revisions,
      may: {
        edit: head.status === 'draft' && make,
        send: head.status === 'draft' && make && !needsApproval,
        approveMargin: head.status === 'draft' && needsApproval && request.user!.isOwner,
        revise: head.status === 'sent' && make,
        accept: head.status === 'sent' && make && may(request, 'sales.order.create'),
        lost: (head.status === 'sent' || head.status === 'draft') && make,
        print: !needsApproval && head.status !== 'lost',
        seeCost,
      },
    };
  }
  app.get<{ Params: { id: number } }>('/quotations/:id', { config: { permission: READ_QUOTES }, schema: { params: idParams } }, async (request) => quoteBody(request.params.id, request));
  app.get<{ Params: { id: number } }>('/quotations/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({ entries: await documentHistory(app, 'quotation', request.params.id) }));

  app.post<{ Body: Body }>('/quotations', { config: { permission: 'sales.quotation.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const q = checkQuote(request.body);
    const id = await withActor(app.db, actorOf(request), (db) => saveQuote(db, null, q, me(request), todayIn(app))).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  app.put<{ Params: { id: number }; Body: Body }>('/quotations/:id', { config: { permission: 'sales.quotation.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const q = checkQuote(request.body);
    await withActor(app.db, actorOf(request), (db) => saveQuote(db, request.params.id, q, me(request), todayIn(app))).catch(rethrowDb);
    return { ok: true };
  });

  const qstep = stepsOf(app, '/quotations');
  // E04, E12: sent → it takes its number the first time; the database refuses a low margin nobody approved.
  qstep('send', 'sales.quotation.create', async (db, id, request) => {
    const cur = (await db.query<{ number: string | null; status: string }>('SELECT number, status FROM erp.quotation WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!cur) throw notFound('quotation');
    if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft quotation is sent.');
    const via = oneOf(request.body?.via, ['email', 'whatsapp', 'hand', 'other'] as const, 'way it was sent', {}, 'via') ?? 'other';
    const number = cur.number ?? (await nextDocumentNumber(db, 'quotation', 'quotation', todayIn(app), me(request))).formatted;
    await db.query(`UPDATE erp.quotation SET status = 'sent', number = $2, sent_via = $3, sent_by = $4, sent_at = now() WHERE id = $1`, [id, number, via, me(request)]);
    return { number };
  });
  qstep('approve-margin', 'owner', async (db, id, request) => {
    await must(db, `UPDATE erp.quotation SET margin_approved_by = $2, margin_approved_at = now() WHERE id = $1 AND status = 'draft'`, [id, me(request)], 'Only a draft quotation is approved.');
  });
  // E06: the sent version is kept whole; the quotation becomes a draft of the next revision.
  qstep('revise', 'sales.quotation.create', async (db, id, request, reason) => {
    const cur = (await db.query<{ revision: number; status: string }>('SELECT revision, status FROM erp.quotation WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (cur?.status !== 'sent') throw new FlowError(409, 'Only a sent quotation is revised.');
    await db.query(`INSERT INTO erp.quotation_revision (quotation_id, revision, snapshot, reason, made_by) VALUES ($1, $2, erp.quotation_snapshot($1), $3, $4)`, [id, cur.revision, reason, me(request)]);
    await db.query(`UPDATE erp.quotation SET status = 'draft', revision = revision + 1, margin_approved_by = NULL, margin_approved_at = NULL WHERE id = $1`, [id]);
  }, 'the revision');
  qstep('lost', 'sales.quotation.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.quotation SET status = 'lost', status_reason = $2 WHERE id = $1 AND status IN ('draft', 'sent')`, [id, reason], 'This quotation is already accepted or lost.');
  }, 'marking it lost');
  // E10, E14: the customer accepts one option; only that option becomes a draft order, even when the quotation has expired.
  qstep('accept', 'sales.order.create', async (db, id, request) => {
    const q = (await db.query<{ status: string; site: number | null; freight: string | null; number: string }>(
      'SELECT status, customer_site_id::int AS site, freight_terms AS freight, number FROM erp.quotation WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!q) throw notFound('quotation');
    if (q.status !== 'sent') throw new FlowError(409, 'Only a sent quotation is accepted.');
    const option = /^[A-E]$/.test(clean(request.body?.option)) ? clean(request.body?.option) : 'A';
    const site = q.site ?? idOf(request.body?.customerSiteId);
    if (!site) throw new FlowError(400, 'This quotation was made for a new customer: add the customer in Customers first, then choose it here (E02).');
    const lines = (await db.query(`SELECT * FROM erp.quotation_line WHERE quotation_id = $1 AND option_code = $2 ORDER BY line_no`, [id, option])).rows;
    if (lines.length === 0) throw new FlowError(409, `Option ${option} has no lines.`);
    const orderId = await saveOrder(db, null, {
      customerSiteId: site, billingAddressId: null, deliveryAddressId: null, poNo: null, poDate: null, verbalBy: null, deliveryDate: null, freightTerms: q.freight, advanceAmount: null,
      note: `From quotation ${q.number}, option ${option}`,
      lines: lines.map((l) => ({
        id: null, option: 'A', productId: Number(l.product_id), customerGrade: l.customer_grade, unit: l.unit, quantity: l.quantity, lengthMm: l.length_mm, widthMm: l.width_mm, weightKg: l.weight_kg,
        rate: l.rate, rateBasis: l.rate_basis, finishSize: l.finish_size, roughSize: l.rough_size, lightCut: l.light_cut, mgProcessId: l.mg_process_id ? Number(l.mg_process_id) : null,
        mgQuantity: l.mg_quantity, mgRate: l.mg_rate, note: l.note,
      })),
    }, me(request), todayIn(app), { quotationId: id });
    await db.query(`UPDATE erp.quotation SET status = 'accepted', accepted_option = $2, customer_site_id = $3 WHERE id = $1`, [id, option, site]);
    return { orderId };
  });

  app.get<{ Params: { id: number } }>('/quotations/:id/quotation.pdf', { config: { permission: READ_QUOTES }, schema: { params: idParams } }, async (request, reply) => {
    const d = await quoteBody(request.params.id, request);
    if (!d.may.print) throw new FlowError(409, 'A line is below your margin limit, or its cost is not known: an Owner approves the quotation before it is printed (E12).');
    const q = d.quotation;
    const multi = d.options.length > 1;
    const rows = (d.lines as Record<string, string | null>[]).map((l) => [
      multi ? `${l.option}${l.lineNo}` : String(l.lineNo),
      `${l.product}${l.customerGrade ? ` (${l.customerGrade})` : ''}${l.finishSize ? `\nFinish ${l.finishSize}${l.roughSize ? `, rough ${l.roughSize}` : ''}${l.lightCut ? ', light cut' : ''}` : ''}${l.mgProcess ? `\n${l.mgProcess}: ${trimQty(l.mgQuantity)} × ${money(l.mgRate)}` : ''}`,
      `${trimQty(l.quantity)} ${l.unit}${l.lengthMm ? ` × ${l.lengthMm} mm` : ''}`,
      l.weightKg ?? '—',
      `${money(l.rate)}${BASIS_SHORT[l.rateBasis!] ?? ''}`,
      money(addMoney(l.amount, l.mgAmount)),
    ]);
    const totals = d.options.flatMap((o) => {
      const t = d.totals[o]!;
      const p = multi ? `Option ${o} — ` : '';
      return [[`${p}Value`, money(t.taxable)], [`${p}GST`, money(t.gst)], [`${p}Total`, money(t.grandTotal)]] as [string, string][];
    });
    const pdf = await documentPdf(app.db, {
      title: 'Quotation', number: q.number ? `${q.number}${q.revision ? ` Rev ${q.revision}` : ''}` : 'Draft', date: q.quoteDate, watermark: q.status === 'draft' ? 'DRAFT' : null,
      party: [q.customer ? `${q.customer} · ${q.plant}` : q.prospectName, q.prospectContact ?? ''],
      facts: [['Valid until', pdfDay(q.validUntil)], ['Freight', q.freightTerms ? FREIGHT_LABELS[q.freightTerms] ?? null : null]],
      columns: [{ label: '#', w: 26 }, { label: 'Item', w: 205 }, { label: 'Quantity', w: 75 }, { label: 'Approx. kg', w: 60, right: true }, { label: 'Rate', w: 70, right: true }, { label: 'Value', w: 79, right: true }],
      rows, totals,
      notes: ['GST is shown as one figure, at the rate of each product.', 'Weights are approximate; the material is billed on the rate basis of each line.', ...(q.terms ? ['Terms:', q.terms] : [])].filter(Boolean),
    });
    return sendPdf(reply, `${q.number ?? 'draft-quotation'}`, pdf);
  });

  // -------- sales orders -------------------------------------------------------------------------------------
  const O_FROM = `erp.sales_order o JOIN erp.customer_site s ON s.id = o.customer_site_id JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL erp.sales_order_totals(o.id) t`;
  registerList(app, {
    path: '/sales-orders', permission: READ_SALES_ORDERS, key: 'orders', from: O_FROM, order: 'o.id DESC', file: 'sales-orders',
    columns: `o.id::int AS id, o.number, o.status, o.on_hold AS "onHold", c.legal_name || ' · ' || s.plant_name AS customer, o.po_no AS "poNo",
              to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate", to_char(o.delivery_date, 'YYYY-MM-DD') AS "deliveryDate", t.grand_total::text AS "grandTotal",
              (SELECT string_agg(DISTINCT erp.product_label(l.product_id), ', ') FROM erp.sales_order_line l WHERE l.order_id = o.id) AS products`,
    search: ['o.number', 'o.po_no', 'c.legal_name', 's.plant_name'],
    statuses: { draft: `o.status = 'draft'`, confirmed: `o.status = 'confirmed' AND NOT o.on_hold`, hold: `o.on_hold`, closed: `o.status IN ('closed', 'short_closed')`, cancelled: `o.status = 'cancelled'` },
    ids: { siteId: 'o.customer_site_id', customerId: 's.customer_id' },
    date: 'o.order_date',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Customer', 'customer'], ['Customer PO', 'poNo'], ['Order date', 'orderDate'], ['Delivery date', 'deliveryDate'], ['Products', 'products'], ['Total (₹)', 'grandTotal']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: r.onHold ? 'On hold' : ORDER_WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'sales.order.create') } }),
  });

  async function orderBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT o.id::int AS id, o.number, o.status, o.on_hold AS "onHold", o.hold_reason AS "holdReason", o.customer_site_id::int AS "customerSiteId", c.id::int AS "customerId",
              c.legal_name AS customer, s.plant_name AS plant, c.gstin, o.billing_address_id::int AS "billingAddressId", o.delivery_address_id::int AS "deliveryAddressId",
              (SELECT a.line1 || coalesce(', ' || a.line2, '') || ', ' || a.city || coalesce(' ' || a.pincode, '') FROM erp.address a WHERE a.id = o.billing_address_id) AS "billingAddress",
              (SELECT a.line1 || coalesce(', ' || a.line2, '') || ', ' || a.city || coalesce(' ' || a.pincode, '') FROM erp.address a WHERE a.id = o.delivery_address_id) AS "deliveryAddress",
              erp.sales_inter_state(o.customer_site_id, o.delivery_address_id) AS "interState",
              to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate", o.po_no AS "poNo", to_char(o.po_date, 'YYYY-MM-DD') AS "poDate", o.verbal_by AS "verbalBy",
              to_char(o.delivery_date, 'YYYY-MM-DD') AS "deliveryDate", o.freight_terms AS "freightTerms", o.advance_amount::text AS "advanceAmount",
              ru.full_name AS "advanceReleasedBy", o.advance_release_reason AS "advanceReleaseReason", au.full_name AS "creditApprovedBy", o.credit_approved_total::text AS "creditApprovedTotal",
              o.quotation_id::int AS "quotationId", (SELECT number FROM erp.quotation WHERE id = o.quotation_id) AS quotation,
              o.repeat_of_id::int AS "repeatOfId", (SELECT number FROM erp.sales_order WHERE id = o.repeat_of_id) AS "repeatOf", o.note, o.status_reason AS "statusReason",
              cu.full_name AS "madeBy", fu.full_name AS "confirmedBy", o.row_version::int AS "rowVersion",
              CASE WHEN o.status = 'draft' THEN erp.sales_order_problems(o.id) ELSE '{}' END AS problems,
              CASE WHEN o.status = 'draft' THEN erp.sales_credit_problem(o.id) END AS "creditProblem"
         FROM erp.sales_order o JOIN erp.customer_site s ON s.id = o.customer_site_id JOIN erp.customer c ON c.id = s.customer_id JOIN erp.app_user cu ON cu.id = o.created_by
         LEFT JOIN erp.app_user fu ON fu.id = o.confirmed_by LEFT JOIN erp.app_user ru ON ru.id = o.advance_released_by LEFT JOIN erp.app_user au ON au.id = o.credit_approved_by WHERE o.id = $1`,
      [id],
    )).rows[0];
    if (!head) throw notFound('sales order');
    const [lines, totals, amendments, credit] = await Promise.all([
      app.db.query(`SELECT ${LINE_JSON('c')} || jsonb_build_object('cgst', c.cgst::text, 'sgst', c.sgst::text, 'igst', c.igst::text) AS l FROM erp.sales_order_line_calc c WHERE c.order_id = $1 ORDER BY c.line_no`, [id]),
      app.db.query(`SELECT taxable::text, cgst::text, sgst::text, igst::text, round_off::text AS "roundOff", grand_total::text AS "grandTotal", complete FROM erp.sales_order_totals($1)`, [id]),
      app.db.query(`SELECT a.seq, a.reason, u.full_name AS "madeBy", to_char(a.made_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "madeAt" FROM erp.sales_order_amendment a LEFT JOIN erp.app_user u ON u.id = a.made_by WHERE a.order_id = $1 ORDER BY a.seq DESC`, [id]),
      creditFacts(app.db, head.customerSiteId, id),
    ]);
    const make = may(request, 'sales.order.create');
    const open = head.status === 'confirmed';
    return {
      order: { ...head, statusLabel: head.onHold ? 'On hold' : ORDER_WORDS[head.status] },
      lines: lines.rows.map((r) => r.l), totals: totals.rows[0], amendments: amendments.rows, credit,
      may: {
        edit: head.status === 'draft' && make,
        confirm: head.status === 'draft' && make,
        approveCredit: head.status === 'draft' && !!head.creditProblem && may(request, 'customer.credit.override'),
        amend: open && make,
        hold: open && !head.onHold && make,
        release: open && head.onHold && make,
        releaseAdvance: open && !!head.advanceAmount && !head.advanceReleasedBy && request.user!.isOwner,
        cancel: (head.status === 'draft' && make) || (open && request.user!.isOwner),
        shortClose: open && make,
        repeat: head.status !== 'draft' && make,
        print: head.status !== 'draft' && head.status !== 'cancelled',
      },
    };
  }
  app.get<{ Params: { id: number } }>('/sales-orders/:id', { config: { permission: READ_SALES_ORDERS }, schema: { params: idParams } }, async (request) => orderBody(request.params.id, request));
  app.get<{ Params: { id: number } }>('/sales-orders/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({ entries: await documentHistory(app, 'sales_order', request.params.id) }));
  app.get<{ Querystring: { siteId?: string } }>('/sales/credit', { config: { permission: READ_CHOICES } }, async (request) => {
    const site = idOf(request.query.siteId);
    return { credit: site ? await creditFacts(app.db, site, null) : null };
  });

  app.post<{ Body: Body }>('/sales-orders', { config: { permission: 'sales.order.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const o = checkOrder(request.body);
    const id = await withActor(app.db, actorOf(request), (db) => saveOrder(db, null, o, me(request), todayIn(app))).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  app.put<{ Params: { id: number }; Body: Body }>('/sales-orders/:id', { config: { permission: 'sales.order.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const o = checkOrder(request.body);
    await withActor(app.db, actorOf(request), async (db) => {
      const st = (await db.query<{ status: string }>('SELECT status FROM erp.sales_order WHERE id = $1 FOR UPDATE', [request.params.id])).rows[0];
      if (!st) throw notFound('sales order');
      if (st.status !== 'draft') throw new FlowError(409, 'A confirmed order changes only through Amend, with a reason (S12).');
      await saveOrder(db, request.params.id, o, me(request), todayIn(app));
    }).catch(rethrowDb);
    return { ok: true };
  });

  /** H04: no approval to confirm; a line below the margin limit (or without a known cost) sends the Owner an alert. */
  async function marginAlert(db: pg.PoolClient, orderId: number, what: string) {
    const low = (await db.query<{ n: number; num: string }>(
      `SELECT count(*)::int AS n, max(o.number) AS num FROM erp.sales_order_line_calc c JOIN erp.sales_order o ON o.id = c.order_id, erp.sales_settings s
        WHERE c.order_id = $1 AND coalesce(erp.sales_margin_pct(c.amount, c.weight_kg, erp.product_cost_per_kg(c.product_id)), -1) < s.margin_limit_pct`, [orderId])).rows[0]!;
    if (low.n > 0) await alertOwner(db, 'sales_low_margin', 'sales_order', orderId, `Sales order ${low.num} was ${what} with ${low.n} line(s) below your margin limit or without a known cost.`);
  }

  const ostep = stepsOf(app, '/sales-orders');
  // S02, S04, S05, H01, H03: the database checks everything and says what is missing; the number is taken only then.
  ostep('confirm', 'sales.order.create', async (db, id, request) => {
    const cur = (await db.query<{ status: string }>('SELECT status FROM erp.sales_order WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (cur?.status !== 'draft') throw new FlowError(409, 'Only a draft order is confirmed.');
    const today = todayIn(app);
    const number = (await nextDocumentNumber(db, 'sales_order', 'sales_order', today, me(request))).formatted;
    await db.query(
      `UPDATE erp.sales_order SET status = 'confirmed', number = $2, confirmed_by = $3, confirmed_at = now(),
              delivery_date = coalesce(delivery_date, erp.working_days_after($4::date, (SELECT delivery_days FROM erp.sales_settings ORDER BY company_id LIMIT 1))) WHERE id = $1`,
      [id, number, me(request), today],
    );
    await marginAlert(db, id, 'confirmed');
    return { number };
  });
  ostep('approve-credit', 'customer.credit.override', async (db, id, request) => {
    await must(db, `UPDATE erp.sales_order SET credit_approved_by = $2, credit_approved_total = (erp.sales_order_totals(id)).grand_total WHERE id = $1 AND status = 'draft'`, [id, me(request)], 'Only a draft order’s credit is approved.');
  }, 'approving the credit');
  ostep('hold', 'sales.order.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.sales_order SET on_hold = true, hold_reason = $2 WHERE id = $1 AND status = 'confirmed' AND NOT on_hold`, [id, reason], 'Only a confirmed order that is not on hold is held.');
  }, 'the hold');
  ostep('release', 'sales.order.create', async (db, id) => {
    await must(db, `UPDATE erp.sales_order SET on_hold = false, hold_reason = NULL WHERE id = $1 AND on_hold`, [id], 'This order is not on hold.');
  }, 'releasing the hold');
  ostep('release-advance', 'owner', async (db, id, request, reason) => {
    await must(db, `UPDATE erp.sales_order SET advance_released_by = $2, advance_release_reason = $3 WHERE id = $1 AND advance_amount IS NOT NULL AND advance_released_by IS NULL`, [id, me(request), reason], 'This order has no advance waiting to be released.');
  }, 'releasing the order without its advance');
  ostep('cancel', 'sales.order.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.sales_order SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status IN ('draft', 'confirmed')`, [id, reason], 'This order is already closed or cancelled.');
  }, 'cancelling');
  ostep('short-close', 'sales.order.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.sales_order SET status = 'short_closed', status_reason = $2 WHERE id = $1 AND status = 'confirmed'`, [id, reason], 'Only a confirmed order is short-closed.');
  }, 'short-closing');
  // S15: a new draft from an earlier order — every line, or the lines picked.
  ostep('repeat', 'sales.order.create', async (db, id, request) => {
    const src = (await db.query('SELECT * FROM erp.sales_order WHERE id = $1', [id])).rows[0];
    if (!src) throw notFound('sales order');
    const picked = Array.isArray(request.body?.lineIds) ? (request.body.lineIds as unknown[]).map(idOf).filter((x): x is number => x !== null) : [];
    const lines = (await db.query(`SELECT * FROM erp.sales_order_line WHERE order_id = $1 AND (cardinality($2::bigint[]) = 0 OR id = ANY ($2)) ORDER BY line_no`, [id, picked])).rows;
    if (lines.length === 0) throw new FlowError(400, 'Pick at least one line to repeat.');
    const orderId = await saveOrder(db, null, {
      customerSiteId: Number(src.customer_site_id), billingAddressId: src.billing_address_id ? Number(src.billing_address_id) : null, deliveryAddressId: src.delivery_address_id ? Number(src.delivery_address_id) : null,
      poNo: null, poDate: null, verbalBy: null, deliveryDate: null, freightTerms: src.freight_terms, advanceAmount: null, note: null,
      lines: lines.map((l) => ({
        id: null, option: 'A', productId: Number(l.product_id), customerGrade: l.customer_grade, unit: l.unit, quantity: l.quantity, lengthMm: l.length_mm, widthMm: l.width_mm, weightKg: l.weight_kg,
        rate: l.rate, rateBasis: l.rate_basis, finishSize: l.finish_size, roughSize: l.rough_size, lightCut: l.light_cut, mgProcessId: l.mg_process_id ? Number(l.mg_process_id) : null,
        mgQuantity: l.mg_quantity, mgRate: l.mg_rate, note: l.note,
      })),
    }, me(request), todayIn(app), { repeatOf: id });
    return { orderId };
  });

  // S12: Amend — the order as it was is kept whole, with the reason; the Owner gets an alert. No approval.
  app.post<{ Params: { id: number }; Body: Body }>('/sales-orders/:id/amend', { config: { permission: 'sales.order.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body?.reason, 'the amendment');
    const o = checkOrder(request.body);
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = (await db.query<{ status: string; number: string; site: number }>('SELECT status, number, customer_site_id::int AS site FROM erp.sales_order WHERE id = $1 FOR UPDATE', [request.params.id])).rows[0];
      if (cur?.status !== 'confirmed') throw new FlowError(409, 'Only a confirmed order is amended.');
      if (cur.site !== o.customerSiteId) throw new FlowError(409, 'The customer of a confirmed order does not change: cancel it and make a new one.');
      await db.query(`INSERT INTO erp.sales_order_amendment (order_id, seq, reason, before, made_by)
                      SELECT $1, coalesce(max(seq), 0) + 1, $2, erp.sales_order_snapshot($1), $3 FROM erp.sales_order_amendment WHERE order_id = $1`, [request.params.id, reason, me(request)]);
      await db.query(`SELECT set_config('erp.order_amend', $1, true)`, [String(request.params.id)]);
      await saveOrder(db, request.params.id, o, me(request), todayIn(app));
      const problems = (await db.query<{ p: string[] }>('SELECT erp.sales_order_problems($1) AS p', [request.params.id])).rows[0]!.p;
      if (problems.length) throw new FlowError(409, `The amended order is not complete: ${problems.join(' ')}`);
      await db.query(`SELECT set_config('erp.order_amend', '', true)`);
      await alertOwner(db, 'sales_order_amended', 'sales_order', request.params.id, `Sales order ${cur.number} was amended: ${reason}`);
      await marginAlert(db, request.params.id, 'amended');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // S11: the customer's print — confirmed orders only; finish (and rough) size, pieces and kg, the rate basis; never internal fields.
  app.get<{ Params: { id: number } }>('/sales-orders/:id/order.pdf', { config: { permission: READ_SALES_ORDERS }, schema: { params: idParams } }, async (request, reply) => {
    const d = await orderBody(request.params.id, request);
    if (!d.may.print) throw new FlowError(409, 'Only a confirmed order is printed for the customer (S11).');
    const o = d.order;
    const t = d.totals!;
    const pdf = await documentPdf(app.db, {
      title: 'Order confirmation', number: o.number, date: o.orderDate,
      party: [`${o.customer} · ${o.plant}`, o.billingAddress ?? '', o.gstin ? `GSTIN ${o.gstin}` : ''],
      deliverTo: o.deliveryAddress ? [o.deliveryAddress] : [],
      facts: [['Your PO', o.poNo ? `${o.poNo}${o.poDate ? ` of ${pdfDay(o.poDate)}` : ''}` : o.verbalBy ? `Verbal order from ${o.verbalBy}` : null], ['Delivery by', pdfDay(o.deliveryDate)], ['Freight', o.freightTerms ? FREIGHT_LABELS[o.freightTerms] ?? null : null]],
      columns: [{ label: '#', w: 22 }, { label: 'Item', w: 210 }, { label: 'Quantity', w: 80 }, { label: 'Approx. kg', w: 60, right: true }, { label: 'Rate', w: 70, right: true }, { label: 'Value', w: 73, right: true }],
      rows: (d.lines as Record<string, string | null>[]).map((l) => [
        String(l.lineNo),
        `${l.product}${l.customerGrade ? ` (${l.customerGrade})` : ''}${l.finishSize ? `\nFinish ${l.finishSize}${l.mgProcess && l.roughSize ? `, rough ${l.roughSize}` : ''}${l.lightCut ? ', light cut' : ''}` : ''}${l.mgProcess ? `\n${l.mgProcess}` : ''}`,
        `${trimQty(l.quantity)} ${l.unit}${l.lengthMm ? ` × ${l.lengthMm} mm` : ''}`,
        l.weightKg ?? '—',
        l.rate ? `${money(l.rate)}${BASIS_SHORT[l.rateBasis!] ?? ''}` : '—',
        money(addMoney(l.amount, l.mgAmount)),
      ]),
      totals: [['Value before GST', money(t.taxable)], ...(o.interState ? [['IGST', money(t.igst)]] : [['CGST', money(t.cgst)], ['SGST', money(t.sgst)]]) as [string, string][], ['Round-off', money(t.roundOff)], ['Total', money(t.grandTotal)]],
      notes: ['Weights are approximate; the material is billed on the scale weight and the rate basis of each line.'],
    });
    return sendPdf(reply, o.number, pdf);
  });
}

/** "120.50" + "45.00" → "165.50", exactly: summed in whole paise. */
export function addMoney(...vs: (string | null | undefined)[]): string | null {
  const parts = vs.filter((v): v is string => typeof v === 'string' && v !== '');
  return parts.length ? fromPaise(parts.reduce((s, v) => s + paise(v), 0n)) : null;
}
