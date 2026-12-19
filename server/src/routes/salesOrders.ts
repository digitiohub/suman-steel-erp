// Phase 4b — the sales order and credit control (S01–S15, H01–H05, C08, C09, E14, N10). One save path whatever the order
// comes from. The steps and who may take them are in db/schema/028_sales_order.sql; the routes check first, in plain words.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { redactMoney } from '../money/redact.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { checkOrderLines, idOf, isoDate, needReason, notFound, saveOrderLines } from '../purchase/lines.js';
import { readOrderLines, saveSalesOrderLines, workOutOrder } from '../sales/order.js';
import { FREIGHT_OF_SALE, orderPdf, quotationTitle, type OrderDocument } from '../sales/pdf.js';
import { groupLines, MARGIN_JSON, refuseUnsavable, visibleMargins, type LineRecord, type Margin, type Worked } from '../sales/quotation.js';
import { may } from './customers.js';
import { documentHistory } from './requisitions.js';
import { checkAllowance, checkSalesperson, optionalDecimal } from './sales.js';
import { todayIn } from './vendors.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object', maxProperties: 60 };
const query = { type: 'object', additionalProperties: true };
const MAKE = 'sales.order.create';
/** Sales, Accounts and Owners make them; the Accounts head allows credit; Purchase and Stores work from them (Stores without rates). */
export const READ_SALES_ORDERS = 'any:sales.order.create|customer.credit.override|sales.delivery.create|stock.cut';
export const SALES_ORDER_WORDS: Record<string, string> = { draft: 'Draft', confirmed: 'Confirmed', held: 'On hold', closed: 'Closed', cancelled: 'Cancelled' };
const SOURCES = ['direct', 'quotation', 'document', 'repeat'];
const SOURCE_WORDS: Record<string, string> = { direct: 'Typed', quotation: 'From a quotation', document: 'Read from the customer’s order', repeat: 'Repeat order' };
const HEAD_COLUMNS = ['customer_id', 'site_id', 'bill_address_id', 'ship_address_id', 'salesperson_id', 'order_date', 'delivery_date', 'po_no', 'po_date', 'verbal_by', 'freight_terms', 'payment_terms', 'other_terms', 'advance_pct',
  'allow_width_mm', 'allow_length_mm', 'allow_thick_mm', 'internal_note'];
const CREDIT = `jsonb_build_object('exposure', k.exposure::text, 'creditLimit', k.credit_limit::text, 'over', k.over, 'problem', k.problem)`;

/** A confirmed order with a line whose chosen RFQ vendor has no purchase order for it yet. */
const TO_BUY = `EXISTS (SELECT 1 FROM erp.sales_order_line l JOIN erp.rfq_line rl ON rl.id = l.rfq_line_id JOIN erp.rfq_reply r ON r.id = rl.chosen_reply_id JOIN erp.rfq_vendor v ON v.id = r.rfq_vendor_id
   WHERE l.order_id = o.id AND o.status = 'confirmed' AND NOT EXISTS (SELECT 1 FROM erp.sales_order_purchase x WHERE x.order_id = o.id AND x.vendor_id = v.vendor_id))`;

export function registerSalesOrderRoutes(app: FastifyInstance): void {
  const shapeCodes = async () => new Set((await app.db.query<{ code: string }>('SELECT code FROM erp.shape')).rows.map((r) => r.code));
  const seesRates = (request: FastifyRequest) => may(request, MAKE) || may(request, 'customer.credit.override') || may(request, 'sales.invoice.create');
  interface Head { id: number; status: string; number: string | null; revision: number; customerId: number }
  async function lock(db: pg.PoolClient, orderId: number): Promise<Head> {
    const { rows } = await db.query<Head>(`SELECT id::int AS id, status, number, revision::int AS revision, customer_id::int AS "customerId" FROM erp.sales_order WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!rows[0]) throw notFound('sales order');
    return rows[0];
  }

  // ---------- what the form needs ----------
  app.get('/sales-orders/choices', { config: { permission: MAKE } }, async (request) => {
    const [people, processes, settings] = await Promise.all([
      app.db.query(`SELECT id::int AS id, full_name AS name FROM erp.app_user WHERE is_active AND erp.user_may(id, 'sales.enquiry.create') ORDER BY full_name`),
      app.db.query(`SELECT id::int AS id, name, rate_basis AS "rateBasis", sell_rate::text AS "sellRate", face_rule AS "faceRule" FROM erp.mg_process WHERE is_active ORDER BY lower(name)`),
      app.db.query(`SELECT mg_shapes AS "mgShapes", to_char(erp.add_working_days($1::date, 3), 'YYYY-MM-DD') AS "usualDelivery" FROM erp.sales_settings ORDER BY company_id LIMIT 1`, [todayIn(app)]),
    ]);
    return { today: todayIn(app), me: request.user!.id, salespeople: people.rows, processes: processes.rows, freight: Object.entries(FREIGHT_OF_SALE).map(([key, name]) => ({ key, name })), ...settings.rows[0]! };
  });

  // The customer's plants with their addresses and credit; what stands against a new order is said before it is typed (H01–H03).
  app.get<{ Params: { id: number } }>('/sales-orders/customers/:id', { config: { permission: MAKE }, schema: { params: idParams } }, async (request) => {
    const [c, sites, terms, late] = await Promise.all([
      app.db.query(`SELECT id::int AS id, legal_name AS name, status, credit_hold AS "onHold", credit_hold_reason AS "holdReason" FROM erp.customer WHERE id = $1`, [request.params.id]),
      app.db.query(
        `SELECT s.id::int AS id, s.plant_name AS name, s.credit_basis AS "creditBasis", s.credit_days::int AS "creditDays", s.credit_limit::text AS "creditLimit", s.no_limit AS "noLimit", e.total::text AS exposure,
                (SELECT jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'text', erp.address_text(a.id), 'isDefault', a.is_default) ORDER BY a.is_default DESC, a.id) FROM erp.address a WHERE a.customer_site_id = s.id AND a.is_active) AS addresses
           FROM erp.customer_site s CROSS JOIN LATERAL erp.site_exposure(s.id) e WHERE s.customer_id = $1 AND s.is_active ORDER BY s.site_no`, [request.params.id]),
      app.db.query(`SELECT coalesce(c.payment_terms, s.payment_terms) AS "paymentTerms", coalesce(c.other_terms, s.other_terms) AS "otherTerms" FROM erp.sales_settings s LEFT JOIN erp.customer_sales_terms c ON c.customer_id = $1 ORDER BY s.company_id LIMIT 1`, [request.params.id]),
      // H02: overdue invoices are shown for information; only the credit limit stops an order.
      app.db.query(`SELECT count(*)::int AS invoices, sum(balance)::text AS amount, max(days_overdue)::int AS days, (array_agg(number ORDER BY due_date))[1:5] AS numbers FROM erp.receivable WHERE customer_id = $1 AND balance > 0 AND days_overdue > 0`, [request.params.id]),
    ]);
    if (!c.rows[0]) throw notFound('customer');
    return { overdue: late.rows[0].invoices ? late.rows[0] : null, customer: c.rows[0], plants: sites.rows.map((s) => ({ ...s, addresses: s.addresses ?? [] })), terms: terms.rows[0] };
  });

  // S02: the products of a grade, to choose what a size is cut from, with what is in stock.
  app.get<{ Querystring: { gradeId?: string } }>('/sales-orders/products', { config: { permission: MAKE }, schema: { querystring: query } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT p.id::int AS id, p.code, erp.product_label(p.id) AS label, p.shape_code AS "shapeCode", coalesce(st.kg, 0)::text AS "stockKg"
         FROM erp.product p LEFT JOIN LATERAL (SELECT sum(b.weight_kg) AS kg FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0 WHERE sp.product_id = p.id) st ON true
        WHERE p.grade_id = $1 AND p.is_active ORDER BY coalesce(st.kg, 0) DESC, p.code LIMIT 200`, [idOf(request.query.gradeId)]);
    return { products: rows };
  });

  // E14: what an accepted quotation, even an expired one, gives a new order.
  app.get<{ Params: { id: number } }>('/sales-orders/from-quotation/:id', { config: { permission: MAKE }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT q.id::int AS id, q.number, q.revision::int AS revision, q.status, coalesce(q.customer_id, p.customer_id)::int AS "customerId", p.name AS prospect, q.salesperson_id::int AS "salespersonId", q.customer_po_ref AS "poNo", q.accepted_by_name AS "verbalBy",
              q.payment_terms AS "paymentTerms", q.other_terms AS "otherTerms", trim_scale(q.allow_width_mm)::text AS "allowWidthMm", trim_scale(q.allow_length_mm)::text AS "allowLengthMm", trim_scale(q.allow_thick_mm)::text AS "allowThickMm",
              erp.quotation_document(q.id)->'lines' AS lines, (SELECT o.id::int FROM erp.sales_order o WHERE o.quotation_id = q.id AND o.status <> 'cancelled') AS "orderId"
         FROM erp.quotation q LEFT JOIN erp.prospect p ON p.id = q.prospect_id WHERE q.id = $1`, [request.params.id]);
    const q = rows[0];
    if (!q) throw notFound('quotation');
    if (q.status !== 'accepted') throw new FlowError(409, 'Only an accepted quotation becomes an order (E14).');
    if (q.orderId) throw new FlowError(409, 'This quotation is already an order.');
    return { ...q, title: quotationTitle(q) };
  });

  // ---------- the live preview ----------
  async function decorate(request: FastifyRequest, worked: Worked[], margins: Margin[]) {
    const groups = groupLines(worked.map((w) => w.line));
    const seen = new Map(visibleMargins(margins, may(request, 'margin.view'), may(request, 'cost.view'))?.map((m) => [m.lineNo, m]));
    return worked.map((w) => ({ ...w.line, problem: w.problem, ...groups.get(w.line.lineNo), ...(seen.has(w.line.lineNo) ? { margin: seen.get(w.line.lineNo) } : {}) }));
  }
  app.post<{ Body: Record<string, unknown> }>('/sales-orders/preview', { config: { permission: MAKE }, schema: { body: anyObject } }, async (request) => {
    const b = request.body;
    const { lines, errors } = readOrderLines(b.lines);
    const head: FieldErrors = {};
    const [aw, al, at] = checkAllowance(b, head);
    const shapes = await shapeCodes();
    const customerId = b.customerId ? idOf(b.customerId) : null;
    const { rows } = await app.db.query<{ company: number; inter: boolean | null; export: boolean }>(
      `SELECT k.id AS company, coalesce((SELECT a.state_code FROM erp.address a WHERE a.id = $2), c.state_code) <> k.state_code AS inter, coalesce(c.is_overseas, false) AS export
         FROM (SELECT id, state_code FROM erp.company ORDER BY id LIMIT 1) k LEFT JOIN erp.customer c ON c.id = $1`, [customerId, b.shipAddressId ? idOf(b.shipAddressId) : null]);
    const p = rows[0]!;
    const out = await workOutOrder(app.db, { company_id: p.company, customer_id: customerId, quotation_id: b.quotationId ? idOf(b.quotationId) : null, order_date: isoDate(b.orderDate) ?? todayIn(app), is_export: p.export, inter_state: p.inter,
      allow_width_mm: aw, allow_length_mm: al, allow_thick_mm: at }, lines.filter((l) => shapes.has(l.shape_code)));
    return { lines: await decorate(request, out.lines, out.margins), totals: out.totals, interState: p.inter, isExport: p.export, errors: { ...errors, ...head } };
  });

  // ---------- list ----------
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; status?: string; mine?: string; credit?: string; buy?: string; customerId?: string; from?: string; to?: string; page?: number; pageSize?: number } }>(
      all ? '/sales-orders/export.xlsx' : '/sales-orders', { config: { permission: READ_SALES_ORDERS }, schema: { querystring: query } }, async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const status = SALES_ORDER_WORDS[request.query.status ?? ''] ? request.query.status! : null;
        const where = `($1 = '' OR o.number ILIKE $2 OR c.legal_name ILIKE $2 OR o.po_no ILIKE $2 OR EXISTS (SELECT 1 FROM erp.sales_order_line l JOIN erp.grade g ON g.id = l.grade_id WHERE l.order_id = o.id AND g.code ILIKE $2))
                       AND ($3::text IS NULL OR o.status = $3) AND ($4::bigint IS NULL OR o.salesperson_id = $4) AND ($5::bigint IS NULL OR o.customer_id = $5) AND ($6::date IS NULL OR o.order_date >= $6) AND ($7::date IS NULL OR o.order_date <= $7)
                       AND (NOT $8 OR (o.status = 'draft' AND o.credit_asked_at IS NOT NULL AND o.credit_approved_by IS NULL)) AND (NOT $9 OR (o.status = 'confirmed' AND ${TO_BUY})) AND ($10 OR o.status NOT IN ('draft', 'cancelled'))`;
        const args = [q, likePattern(q), status, request.query.mine === 'yes' ? request.user!.id : null, idOf(request.query.customerId), isoDate(request.query.from), isoDate(request.query.to), request.query.credit === 'asked', request.query.buy === 'yes', seesRates(request)];
        const from = 'erp.sales_order o JOIN erp.customer c ON c.id = o.customer_id JOIN erp.app_user u ON u.id = o.salesperson_id';
        const [list, total] = await Promise.all([
          app.db.query(
            `SELECT o.id::int AS id, o.number, o.revision::int AS revision, o.status, c.legal_name AS customer, (SELECT plant_name FROM erp.customer_site WHERE id = o.site_id) AS plant, o.po_no AS "poNo", u.full_name AS salesperson, to_char(o.order_date, 'YYYY-MM-DD') AS date,
                    to_char(o.delivery_date, 'YYYY-MM-DD') AS "deliveryDate", o.status = 'confirmed' AND o.delivery_date < $11::date AS late, o.credit_asked_at IS NOT NULL AND o.credit_approved_by IS NULL AND o.status = 'draft' AS "creditAsked",
                    t.j->>'weightKg' AS "weightKg", t.j->>'subTotal' AS "subTotal", t.j->>'grandTotal' AS "grandTotal"
               FROM ${from} CROSS JOIN LATERAL (SELECT erp.quotation_totals_json(erp.sales_order_lines_of(o.id), o.inter_state) AS j) t WHERE ${where} ORDER BY o.id DESC LIMIT $12 OFFSET $13`,
            [...args, todayIn(app), all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${from} WHERE ${where}`, args),
        ]);
        const rows = redactMoney(list.rows.map((r) => ({ ...r, title: quotationTitle(r as { number: string | null; revision: number }), statusLabel: SALES_ORDER_WORDS[r.status as string] })), seesRates(request));
        if (all)
          return sendWorkbook(reply, 'sales-orders.xlsx', 'Sales orders', [['Order', 'title'], ['Date', 'date'], ['Customer', 'customer'], ['Plant', 'plant'], ['Customer PO', 'poNo'], ['Status', 'statusLabel'], ['Delivery', 'deliveryDate'], ['Salesperson', 'salesperson'], ['Kg', 'weightKg'], ['Before GST', 'subTotal'], ['Total', 'grandTotal']], rows);
        return { orders: rows, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, MAKE) } };
      });
  }

  // ---------- one order ----------
  async function document(orderId: number): Promise<OrderDocument> {
    const { rows } = await app.db.query<{ d: OrderDocument | null }>('SELECT erp.sales_order_document($1) AS d', [orderId]);
    if (!rows[0]?.d) throw notFound('sales order');
    return rows[0].d;
  }
  app.get<{ Params: { id: number } }>('/sales-orders/:id', { config: { permission: READ_SALES_ORDERS }, schema: { params: idParams } }, async (request) => {
    const oid = request.params.id;
    const [doc, head, checks, margins, revisions, kept, buys] = await Promise.all([
      document(oid),
      app.db.query(
        `SELECT o.customer_id::int AS "customerId", o.site_id::int AS "siteId", o.bill_address_id::int AS "billAddressId", o.ship_address_id::int AS "shipAddressId", o.salesperson_id::int AS "salespersonId", o.source, o.quotation_id::int AS "quotationId",
                (SELECT number FROM erp.quotation WHERE id = o.quotation_id) AS "quotationNumber", o.repeat_of::int AS "repeatOf", (SELECT number FROM erp.sales_order WHERE id = o.repeat_of) AS "repeatOfNumber",
                trim_scale(o.allow_width_mm)::text AS "allowWidthMm", trim_scale(o.allow_length_mm)::text AS "allowLengthMm", trim_scale(o.allow_thick_mm)::text AS "allowThickMm", o.internal_note AS "internalNote", o.status_reason AS "statusReason",
                cu.full_name AS "createdBy", o.created_at AS "createdAt", fu.full_name AS "confirmedBy", o.confirmed_at AS "confirmedAt", ak.full_name AS "creditAskedBy", o.credit_asked_at AS "creditAskedAt", ab.full_name AS "creditApprovedBy",
                o.credit_approved_upto::text AS "creditApprovedUpto", o.credit_reason AS "creditReason", rb.full_name AS "advanceReleasedBy", o.advance_release_reason AS "advanceReleaseReason"
           FROM erp.sales_order o JOIN erp.app_user cu ON cu.id = o.created_by LEFT JOIN erp.app_user fu ON fu.id = o.confirmed_by LEFT JOIN erp.app_user ak ON ak.id = o.credit_asked_by LEFT JOIN erp.app_user ab ON ab.id = o.credit_approved_by
           LEFT JOIN erp.app_user rb ON rb.id = o.advance_released_by WHERE o.id = $1`, [oid]),
      app.db.query(
        `SELECT erp.sales_order_problems($1) AS problems, erp.sales_order_confidential($1) AS words, (SELECT ${CREDIT} FROM erp.sales_order_credit($1) k) AS credit,
                (SELECT jsonb_build_object('due', a.due::text, 'received', a.received::text, 'waiting', a.waiting) FROM erp.sales_order_advance($1) a) AS advance,
                (SELECT jsonb_agg(jsonb_build_object('n', l.line_no, 'p', erp.sales_order_line_problem(l, erp.sales_order_as_quotation(o)))) FROM erp.sales_order o CROSS JOIN LATERAL unnest(erp.sales_order_lines_of(o.id)) l WHERE o.id = $1) AS lines`, [oid]),
      app.db.query<{ m: Margin[] | null }>(`SELECT jsonb_agg(${MARGIN_JSON} ORDER BY m.line_no) AS m FROM erp.sales_order o CROSS JOIN LATERAL erp.quotation_margins(erp.sales_order_lines_of(o.id), o.company_id) m WHERE o.id = $1`, [oid]),
      app.db.query(`SELECT r.revision::int AS revision, r.reason, r.created_at AS at, u.full_name AS "by", r.snapshot->'totals'->>'grandTotal' AS "grandTotal" FROM erp.sales_order_revision r LEFT JOIN erp.app_user u ON u.id = r.created_by WHERE r.order_id = $1 ORDER BY r.revision DESC`, [oid]),
      app.db.query(
        `SELECT r.id::int AS id, l.line_no::int AS "lineNo", sp.number AS "barNumber", erp.product_label(sp.product_id) AS product, b.weight_kg::text AS "weightKg", u.full_name AS "keptBy", r.kept_at AS "keptAt"
           FROM erp.stock_reservation r JOIN erp.sales_order_line l ON l.id = r.order_line_id JOIN erp.stock_piece sp ON sp.id = r.piece_id LEFT JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' LEFT JOIN erp.app_user u ON u.id = r.kept_by
          WHERE l.order_id = $1 AND r.released_at IS NULL ORDER BY l.line_no, sp.number`, [oid]),
      app.db.query(`SELECT p.po_id::int AS id, coalesce(o.number, o.draft_number, 'Draft') AS number, v.legal_name AS vendor, o.status FROM erp.sales_order_purchase p JOIN erp.purchase_order o ON o.id = p.po_id JOIN erp.vendor v ON v.id = p.vendor_id WHERE p.order_id = $1 ORDER BY p.po_id`, [oid]),
    ]);
    const h = head.rows[0]!;
    const c = checks.rows[0]!;
    const o = doc.order;
    const make = may(request, MAKE);
    const draft = o.status === 'draft';
    const out = doc.lines.some((l) => l.dispatched !== '0');
    const problemOf = new Map(((c.lines ?? []) as { n: number; p: Worked['problem'] }[]).map((x) => [x.n, x.p]));
    const toBuy = (await app.db.query<{ v: number }>(`SELECT count(*)::int AS v FROM erp.sales_order o WHERE o.id = $1 AND ${TO_BUY}`, [oid])).rows[0]!.v > 0;
    const body = {
      order: { ...o, ...h, title: quotationTitle(o), statusLabel: SALES_ORDER_WORDS[o.status], sourceLabel: SOURCE_WORDS[h.source as string], freightLabel: o.freightTerms ? FREIGHT_OF_SALE[o.freightTerms] : null },
      party: doc.party,
      lines: await decorate(request, doc.lines.map((line) => ({ line, problem: draft ? (problemOf.get(line.lineNo) ?? null) : null })), margins.rows[0]!.m ?? []),
      totals: doc.totals,
      problems: draft ? c.problems : [],
      confidentialWords: c.words,
      credit: c.credit,
      advance: o.advancePct === '0' ? null : c.advance,
      revisions: revisions.rows,
      kept: kept.rows,
      purchases: buys.rows,
      may: {
        edit: draft && make, confirm: draft && make, amend: o.status === 'confirmed' && make, hold: o.status === 'confirmed' && make, release: o.status === 'held' && make, cancel: draft ? make : ['confirmed', 'held'].includes(o.status) && !out && request.user!.isOwner,
        close: o.status === 'confirmed' && out && make, repeat: make, print: !draft && o.status !== 'cancelled' && seesRates(request), askCredit: draft && make && c.credit.over && !h.creditAskedAt && !may(request, 'customer.credit.override'),
        allowCredit: ['draft', 'confirmed', 'held'].includes(o.status) && c.credit.over && c.credit.problem !== null && may(request, 'customer.credit.override'), releaseAdvance: o.status === 'confirmed' && o.advancePct !== '0' && c.advance.waiting && request.user!.isOwner,
        keep: o.status === 'confirmed' && (make || may(request, 'stock.cut')), buy: o.status === 'confirmed' && toBuy && may(request, 'purchase.order.create'), history: may(request, 'activity.log.view'),
      },
    };
    return redactMoney(body, seesRates(request));
  });
  app.get<{ Params: { id: number } }>('/sales-orders/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({ entries: await documentHistory(app, 'sales_order', request.params.id) }));
  app.get<{ Params: { id: number; revision: number } }>('/sales-orders/:id/revisions/:revision', { config: { permission: READ_SALES_ORDERS }, schema: { params: { type: 'object', properties: { id, revision: { type: 'integer', minimum: 0, maximum: 10000 } } } } }, async (request) => {
    const { rows } = await app.db.query<{ snapshot: OrderDocument; reason: string }>('SELECT snapshot, reason FROM erp.sales_order_revision WHERE order_id = $1 AND revision = $2', [request.params.id, request.params.revision]);
    if (!rows[0]) throw notFound('earlier version');
    return redactMoney({ ...rows[0].snapshot, reason: rows[0].reason, title: quotationTitle(rows[0].snapshot.order) }, seesRates(request));
  });
  // S11: only a confirmed order is printed; a confidential word is taken out first (E13).
  app.get<{ Params: { id: number } }>('/sales-orders/:id/confirmation.pdf', { config: { permission: 'any:sales.order.create|customer.credit.override|sales.invoice.create' }, schema: { params: idParams } }, async (request, reply) => {
    const d = await document(request.params.id);
    if (d.order.status === 'draft' || d.order.status === 'cancelled') throw new FlowError(409, 'Only a confirmed order is printed for the customer (S11).');
    const words = (await app.db.query<{ w: string[] }>('SELECT erp.sales_order_confidential($1) AS w', [request.params.id])).rows[0]!.w;
    if (words.length) throw new FlowError(409, `The order contains confidential words (${words.join(', ')}): amend it and take them out (E13).`);
    return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${quotationTitle(d.order).replaceAll('/', '-')}.pdf"`).send(await orderPdf(d));
  });

  // ---------- make and change ----------
  async function readAll(request: FastifyRequest): Promise<{ values: unknown[]; lines: LineRecord[] }> {
    const b = request.body as Record<string, unknown>;
    const errors: FieldErrors = {};
    const text = (key: string, label: string, max: number) => {
      const t = String(b[key] ?? '').trim();
      if (t.length > max) errors[key] = `${label}: at most ${max} characters.`;
      return t || null;
    };
    const date = (key: string, label: string) => {
      if (!b[key]) return null;
      const d = isoDate(b[key]);
      if (!d) errors[key] = `Enter ${label} as a date.`;
      return d;
    };
    const customerId = idOf(b.customerId);
    const customer = customerId ? (await app.db.query<{ name: string; status: string; hold: string | null }>(`SELECT legal_name AS name, status, CASE WHEN credit_hold THEN credit_hold_reason END AS hold FROM erp.customer WHERE id = $1`, [customerId])).rows[0] : null;
    if (!customer) errors.customerId = 'Choose the customer. A prospect is first made a customer (C04, E02).';
    else if (customer.status !== 'active') errors.customerId = `This customer is ${customer.status}: choose an active customer.`;
    else if (customer.hold) errors.customerId = `${customer.name} is on credit hold (${customer.hold}): an Owner or the Accounts head releases it first (C08, H03).`;
    const salesperson = await checkSalesperson(app, request, b.salespersonId, errors);
    const orderDate = date('orderDate', 'the order date') ?? todayIn(app);
    if (orderDate > todayIn(app)) errors.orderDate = 'The order date is not later than today.';
    const deliveryDate = date('deliveryDate', 'the delivery date');
    const poDate = date('poDate', 'the PO date');
    if (poDate && poDate > todayIn(app)) errors.poDate = 'The PO date is not later than today.';
    const freight = clean(b.freightTerms as string) || null;
    if (freight && !FREIGHT_OF_SALE[freight]) errors.freightTerms = 'Choose the freight terms (S10).';
    const advance = optionalDecimal(b.advancePct, 2, 'The advance (%)', errors, 'advancePct', 100n, true);
    const values = [customerId, idOf(b.siteId), idOf(b.billAddressId), idOf(b.shipAddressId), salesperson, orderDate, deliveryDate, text('poNo', 'PO number', 100), poDate, text('verbalBy', 'Who gave the order', 200), freight,
      text('paymentTerms', 'Payment', 300), text('otherTerms', 'Other terms', 1000), advance ?? '0', ...checkAllowance(b, errors), text('internalNote', 'Internal note', 1000)];
    const read = readOrderLines(b.lines);
    refuseUnsavable(read.lines, { ...errors, ...read.errors }, await shapeCodes());
    return { values, lines: read.lines };
  }
  async function checkNow(db: pg.PoolClient, orderId: number): Promise<void> {
    const { rows } = await db.query<{ p: string[]; c: string | null }>('SELECT erp.sales_order_problems($1) AS p, (erp.sales_order_credit($1)).problem AS c', [orderId]);
    const all = [...rows[0]!.p, ...(rows[0]!.c ? [rows[0]!.c] : [])];
    if (all.length) throw new FlowError(409, all.join(' '));
  }

  app.post<{ Body: Record<string, unknown> }>('/sales-orders', { config: { permission: MAKE }, schema: { body: anyObject } }, async (request, reply) => {
    const { values, lines } = await readAll(request);
    const quotationId = request.body.quotationId ? idOf(request.body.quotationId) : null;
    const repeatOf = request.body.repeatOf ? idOf(request.body.repeatOf) : null;
    const asked = String(request.body.source ?? '');
    const source = quotationId ? 'quotation' : repeatOf ? 'repeat' : asked === 'document' && SOURCES.includes(asked) ? 'document' : 'direct';
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      // E02: the first order of a prospect: from now on this prospect is that customer.
      if (quotationId) await db.query(`UPDATE erp.prospect p SET customer_id = $2 FROM erp.quotation q WHERE q.id = $1 AND p.id = q.prospect_id AND p.customer_id IS NULL`, [quotationId, values[0]]);
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO erp.sales_order (${HEAD_COLUMNS.join(', ')}, company_id, created_by, source, quotation_id, repeat_of) VALUES (${[...HEAD_COLUMNS, 1, 2, 3, 4, 5].map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id::int AS id`,
        [...values, await companyId(db), request.user!.id, source, quotationId, repeatOf]);
      await saveSalesOrderLines(db, rows[0]!.id, lines.map((l) => ({ ...l, id: null })));
      return rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  // A draft is simply changed; a confirmed order is amended, with the reason (S12).
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/sales-orders/:id', { config: { permission: MAKE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const { values, lines } = await readAll(request);
    const status = (await app.db.query<{ status: string }>('SELECT status FROM erp.sales_order WHERE id = $1', [request.params.id])).rows[0]?.status;
    const reason = status === 'confirmed' ? needReason(request.body.reason, 'the amendment') : undefined;
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== status || (cur.status !== 'draft' && cur.status !== 'confirmed')) throw new FlowError(409, `This order is ${(SALES_ORDER_WORDS[cur.status] ?? cur.status).toLowerCase()}: ${cur.status === 'held' ? 'release it first' : 'it does not change; repeat it as a new order'} (S12, S15).`);
      const sets = HEAD_COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(', ');
      if (reason) {
        if (cur.customerId !== values[0]) throw new FlowError(409, 'A confirmed order stays with its customer. For another customer, make a new order.');
        if (!values[6]) throw new FlowError(409, 'Enter the delivery date (S05).');
        await db.query(`INSERT INTO erp.sales_order_revision (order_id, revision, snapshot, reason, created_by) VALUES ($1, $2, '{}', $3, $4)`, [cur.id, cur.revision, reason, request.user!.id]);
      }
      await db.query(`UPDATE erp.sales_order SET ${sets}${reason ? ', revision = revision + 1' : ''} WHERE id = $1`, [cur.id, ...values]);
      await saveSalesOrderLines(db, cur.id, lines);
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- the steps ----------
  app.post<{ Params: { id: number } }>('/sales-orders/:id/confirm', { config: { permission: MAKE }, schema: { params: idParams } }, async (request) => {
    const number = await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft is confirmed.');
      await checkNow(db, cur.id);
      const n = await nextDocumentNumber(db, 'sales_order', 'sales_order', todayIn(app), request.user!.id);
      await db.query(`UPDATE erp.sales_order SET status = 'confirmed', number = $2, document_number_id = $3, confirmed_at = now(), confirmed_by = $4 WHERE id = $1`, [cur.id, n.formatted, n.id, request.user!.id]);
      return n.formatted;
    }).catch(rethrowDb);
    return { number };
  });

  const STEPS: Record<string, { to: string; from: string[]; words: string; refused: string }> = {
    hold: { to: 'held', from: ['confirmed'], words: 'the hold', refused: 'Only a confirmed order is put on hold (S13).' },
    release: { to: 'confirmed', from: ['held'], words: 'the release', refused: 'This order is not on hold.' },
    cancel: { to: 'cancelled', from: ['draft', 'confirmed', 'held'], words: 'the cancellation', refused: 'This order is finished: it is not cancelled any more.' },
    close: { to: 'closed', from: ['confirmed'], words: 'closing it short', refused: 'Only a confirmed order is closed short (S14).' },
  };
  for (const [step, s] of Object.entries(STEPS)) {
    app.post<{ Params: { id: number }; Body: { reason?: string } }>(`/sales-orders/:id/${step}`, { config: { permission: MAKE }, schema: { params: idParams, body: anyObject } }, async (request) => {
      const reason = needReason(request.body.reason, s.words);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lock(db, request.params.id);
        if (!s.from.includes(cur.status)) throw new FlowError(409, s.refused);
        if (step === 'cancel' && cur.status !== 'draft' && !request.user!.isOwner) throw new FlowError(403, 'Only an Owner cancels a confirmed order (S13).');
        await db.query(`UPDATE erp.sales_order SET status = $2, status_reason = $3 WHERE id = $1`, [cur.id, s.to, reason]);
      }).catch(rethrowDb);
      return { ok: true };
    });
  }

  // H01: Sales asks; an Owner or the Accounts head allows this order up to today's figure, with a reason.
  app.post<{ Params: { id: number } }>('/sales-orders/:id/ask-credit', { config: { permission: MAKE }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'draft') throw new FlowError(409, 'Credit is asked for a draft, before it is confirmed (H01).');
      await db.query(`UPDATE erp.sales_order SET credit_asked_by = $2, credit_asked_at = now(), credit_approved_by = NULL, credit_approved_upto = NULL, credit_reason = NULL WHERE id = $1`, [cur.id, request.user!.id]);
    }).catch(rethrowDb);
    return { ok: true };
  });
  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/sales-orders/:id/allow-credit', { config: { permission: 'customer.credit.override' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'going over the limit');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = await lock(db, request.params.id);
      if (!['draft', 'confirmed', 'held'].includes(cur.status)) throw new FlowError(409, 'This order is finished.');
      const k = (await db.query<{ over: boolean; exposure: string }>('SELECT k.over, k.exposure::text AS exposure FROM erp.sales_order_credit($1) k', [cur.id])).rows[0]!;
      if (!k.over) throw new FlowError(409, 'This order is within the credit limit: nothing to allow.');
      await db.query(`UPDATE erp.sales_order SET credit_approved_by = $2, credit_approved_upto = $3::numeric, credit_reason = $4 WHERE id = $1`, [cur.id, request.user!.id, k.exposure, reason]);
    }).catch(rethrowDb);
    return { ok: true };
  });
  // S09: only an Owner lets an order go out before its advance.
  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/sales-orders/:id/release-advance', { config: { permission: MAKE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'letting it go without the advance');
    if (!request.user!.isOwner) throw new FlowError(403, 'Only an Owner lets an order go without its advance (S09).');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'confirmed') throw new FlowError(409, 'Only a confirmed order waits for its advance.');
      await db.query('UPDATE erp.sales_order SET advance_released_by = $2, advance_release_reason = $3 WHERE id = $1', [cur.id, request.user!.id, reason]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- bars kept for the order (N10) ----------
  app.get<{ Params: { id: number }; Querystring: { line?: string } }>('/sales-orders/:id/bars', { config: { permission: 'any:sales.order.create|stock.cut' }, schema: { params: idParams, querystring: query } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT sp.id::int AS id, sp.number AS "barNumber", erp.product_label(sp.product_id) AS product, b.pieces::int AS pieces, b.weight_kg::text AS "weightKg", trim_scale(sp.length_mm)::text AS "lengthMm", k.code AS rack, p.grade_id = l.grade_id AS "sameGrade",
              (SELECT o.number FROM erp.stock_reservation r JOIN erp.sales_order_line x ON x.id = r.order_line_id JOIN erp.sales_order o ON o.id = x.order_id WHERE r.piece_id = sp.id AND r.released_at IS NULL) AS "keptFor"
         FROM erp.sales_order_line l JOIN erp.product p ON p.grade_id = l.grade_id OR EXISTS (SELECT 1 FROM erp.grade_equivalent e WHERE e.status = 'approved' AND e.grade_a = least(p.grade_id, l.grade_id) AND e.grade_b = greatest(p.grade_id, l.grade_id))
         JOIN erp.stock_piece sp ON sp.product_id = p.id JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0 LEFT JOIN erp.rack k ON k.id = b.rack_id
        WHERE l.order_id = $1 AND l.line_no = $2 ORDER BY p.id = l.product_id DESC, p.grade_id = l.grade_id DESC, sp.number LIMIT 200`, [request.params.id, idOf(request.query.line)]);
    return { bars: rows };
  });
  app.post<{ Params: { id: number }; Body: { line?: unknown; pieceIds?: unknown } }>('/sales-orders/:id/keep', { config: { permission: 'any:sales.order.create|stock.cut' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const pieces = (Array.isArray(request.body.pieceIds) ? request.body.pieceIds : []).map(idOf).filter((x): x is number => x !== null);
    if (!pieces.length) throw new FlowError(400, 'Tick the bars to keep.');
    await withActor(app.db, actorOf(request), async (db) => {
      const l = (await db.query<{ id: number }>('SELECT id::int AS id FROM erp.sales_order_line WHERE order_id = $1 AND line_no = $2', [request.params.id, idOf(request.body.line)])).rows[0];
      if (!l) throw notFound('order line');
      for (const p of pieces) await db.query('INSERT INTO erp.stock_reservation (piece_id, order_line_id, kept_by) VALUES ($1, $2, $3)', [p, l.id, request.user!.id]);
    }).catch(rethrowDb);
    return { ok: true };
  });
  app.post<{ Params: { id: number }; Body: { reservationId?: unknown; reason?: string } }>('/sales-orders/:id/free', { config: { permission: 'any:sales.order.create|stock.cut' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'releasing the bar');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const r = await db.query(`UPDATE erp.stock_reservation r SET released_at = now(), released_by = $3, release_reason = $4 FROM erp.sales_order_line l WHERE r.id = $2 AND l.id = r.order_line_id AND l.order_id = $1 AND r.released_at IS NULL`, [request.params.id, idOf(request.body.reservationId), request.user!.id, reason]);
      if (!r.rowCount) throw notFound('kept bar');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- back to back: the draft purchase order of the chosen Vendor RFQ (owner, 28 Nov 2026) ----------
  app.post<{ Params: { id: number } }>('/sales-orders/:id/buy', { config: { permission: 'purchase.order.create' }, schema: { params: idParams } }, async (request) => {
    const today = todayIn(app);
    const made = await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'confirmed') throw new FlowError(409, 'The purchase order is made for a confirmed order.');
      const { rows } = await db.query<{ vendorId: number; productId: number; unit: string; quantity: string; lengthMm: string | null; rate: string; rateBasis: string; note: string; days: number | null; point: string | null; delivery: string; broker: string | null }>(
        `SELECT v.vendor_id::int AS "vendorId", l.product_id::int AS "productId", l.unit, trim_scale(l.quantity)::text AS quantity, CASE WHEN s.per = 'length' THEN trim_scale((coalesce(l.rough_dims, l.dims)->>'length')::numeric)::text END AS "lengthMm", r.rate::text AS rate, r.rate_basis AS "rateBasis",
                left(concat_ws(', ', 'For ' || o.number || ' line ' || l.line_no, 'make ' || r.make, r.condition), 200) AS note, r.payment_days::int AS days, d.name AS point, to_char(greatest(o.delivery_date, $2::date), 'YYYY-MM-DD') AS delivery,
                CASE WHEN r.brokerage_pct > 0 THEN 'Brokerage ' || trim_scale(r.brokerage_pct) || ' %' END AS broker
           FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id JOIN erp.shape s ON s.code = l.shape_code JOIN erp.rfq_line rl ON rl.id = l.rfq_line_id JOIN erp.rfq_reply r ON r.id = rl.chosen_reply_id JOIN erp.rfq_vendor v ON v.id = r.rfq_vendor_id
           LEFT JOIN erp.delivery_point d ON d.id = r.delivery_point_id
          WHERE l.order_id = $1 AND NOT EXISTS (SELECT 1 FROM erp.sales_order_purchase x WHERE x.order_id = o.id AND x.vendor_id = v.vendor_id) ORDER BY v.vendor_id, l.line_no`, [cur.id, today]);
      if (!rows.length) throw new FlowError(409, 'No line of this order has a chosen Vendor RFQ reply still to be ordered.');
      const ids: number[] = [];
      for (const vendorId of new Set(rows.map((r) => r.vendorId))) {
        const own = rows.filter((r) => r.vendorId === vendorId);
        const bad = (await db.query<{ p: string | null }>('SELECT erp.vendor_po_problem($1) AS p', [vendorId])).rows[0]!.p;
        if (bad) throw new FlowError(409, bad);
        const lines = await checkOrderLines(app.db, own, null);
        const f = own[0]!;
        const po = (await db.query<{ id: number }>(
          `INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, mtc_required, note, created_by, inter_state) VALUES ($1, $2, $3::date, $4::date, $5, $6, false, $7, $8, false) RETURNING id::int AS id`,
          [await companyId(db), vendorId, today, f.delivery, f.days ?? 0, f.point ? 'ex_works' : 'paid', [f.point ? `Delivery point: ${f.point}` : null, f.broker].filter(Boolean).join('. ') || null, request.user!.id])).rows[0]!.id;
        await saveOrderLines(db, po, lines, today);
        await db.query('INSERT INTO erp.sales_order_purchase (order_id, po_id, vendor_id, created_by) VALUES ($1, $2, $3, $4)', [cur.id, po, vendorId, request.user!.id]);
        ids.push(po);
      }
      return ids;
    }).catch(rethrowDb);
    return { purchaseOrders: made };
  });
}
