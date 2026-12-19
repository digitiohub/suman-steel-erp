// Phase 4c — receipts from customers (M01–M17), what customers owe (U01–U04) and payments to vendors (W01–W15, X01, X04,
// X05). Migration 027 holds the rules. Amounts travel as text.
//
//   money.receipt.create   enter, apply, take back, bounce, cancel and move receipts
//   money.payment.create   enter payments, mark them paid
//   Owner                  approve payments (W: only the Owner, for now)

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { fromPaise, paise } from '../decimal.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, FieldsError, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean } from '../parties/rules.js';
import { idOf, notFound } from '../purchase/lines.js';
import { rupeeText } from '../purchase/pdf.js';
import { alertOwner, anyObject, dateField, idField, idParams, must, oneOf, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/documentPdf.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

export const READ_RECEIPTS = 'any:money.receipt.create|sales.invoice.create|report.view';
export const READ_PAYMENTS = 'any:money.payment.create|money.payment.approve|purchase.bill.approve';
const MODES = ['neft', 'rtgs', 'upi', 'imps', 'cheque', 'dd', 'cash'] as const;
const MODE_WORDS: Record<string, string> = { neft: 'NEFT', rtgs: 'RTGS', upi: 'UPI', imps: 'IMPS', cheque: 'Cheque', dd: 'Demand draft', cash: 'Cash' };
const RECEIPT_WORDS: Record<string, string> = { posted: 'Received', bounced: 'Bounced', cancelled: 'Cancelled' };
const PAYMENT_WORDS: Record<string, string> = { draft: 'Draft', approved: 'Approved — to pay', paid: 'Paid', cancelled: 'Cancelled' };
export const READ_MONTHS = 'any:purchase.bill.create|money.receipt.create|sales.invoice.create';
const TDS_SECTIONS = ['194Q', '194C', '194J', '194H'] as const;
const money = (v?: string | null) => rupeeText(v ?? null);
/** A bill of the due list (alias d) that already stands on a payment not marked paid yet (W12). */
const PLANNED = `EXISTS (SELECT 1 FROM erp.vendor_payment_allocation a JOIN erp.vendor_payment p ON p.id = a.payment_id WHERE p.status IN ('draft', 'approved') AND (d.kind = 'bill' AND a.bill_id = d.id OR d.kind = 'transporter' AND a.transporter_bill_id = d.id))`;
const dueParams = { type: 'object', properties: { kind: { type: 'string', enum: ['bill', 'transporter'] }, id: { type: 'integer', minimum: 1 } } };
/** W11: the reason one bill is kept back from payment, or nothing. */
const HELD = `(SELECT h.reason || ' (' || hu.full_name || ')' FROM erp.payable_hold h JOIN erp.app_user hu ON hu.id = h.held_by WHERE h.released_at IS NULL AND (d.kind = 'bill' AND h.bill_id = d.id OR d.kind = 'transporter' AND h.transporter_bill_id = d.id))`;

export function registerMoneyRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;

  // =============================================================================================================
  // Receipts
  // =============================================================================================================
  registerList(app, {
    path: '/receipts', permission: READ_RECEIPTS, key: 'receipts', order: 'r.id DESC', file: 'receipts',
    from: `erp.receipt r JOIN erp.customer c ON c.id = r.customer_id`,
    columns: `r.id::int AS id, r.number, r.status, c.legal_name AS customer, to_char(r.receipt_date, 'YYYY-MM-DD') AS "receiptDate", r.mode, r.amount::text AS amount, r.tds_amount::text AS "tdsAmount", r.tds_section AS "tdsSection", to_char(r.tds_seen_on, 'YYYY-MM-DD') AS "tdsSeenOn",
              coalesce(r.utr, r.cheque_no) AS reference, erp.receipt_unallocated(r.id)::text AS "onAccount"`,
    search: ['r.number', 'c.legal_name', 'r.utr', 'r.cheque_no'],
    statuses: { posted: `r.status = 'posted'`, bounced: `r.status = 'bounced'`, cancelled: `r.status = 'cancelled'`, on_account: `r.status = 'posted' AND erp.receipt_unallocated(r.id) > 0`,
      tds_waiting: `r.status = 'posted' AND r.tds_amount > 0 AND r.tds_seen_on IS NULL` },
    ids: { customerId: 'r.customer_id' }, date: 'r.receipt_date',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Customer', 'customer'], ['Date', 'receiptDate'], ['Mode', 'modeLabel'], ['Amount (₹)', 'amount'], ['TDS (₹)', 'tdsAmount'], ['TDS section', 'tdsSection'], ['TDS seen on', 'tdsSeenOn'], ['Reference', 'reference'], ['On account (₹)', 'onAccount']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: RECEIPT_WORDS[r.status as string], modeLabel: MODE_WORDS[r.mode as string] })),
    extra: (request) => ({ may: { create: may(request, 'money.receipt.create') } }),
  });

  app.get('/money/choices', { config: { permission: 'any:money.receipt.create|money.payment.create|money.payment.approve' } }, async () => ({
    customers: (await app.db.query(`SELECT id::int AS id, code, legal_name AS name FROM erp.customer WHERE replaced_by_id IS NULL ORDER BY legal_name`)).rows,
    vendors: (await app.db.query(`SELECT v.id::int AS id, v.code, v.legal_name AS name, v.msme_udyam IS NOT NULL AS msme, erp.vendor_is_transporter(v.id) AS transporter,
                                          coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'label', b.bank_name || ' ' || right(b.account_number, 4)) ORDER BY b.is_default DESC, b.id)
                                                      FROM erp.vendor_bank_account b WHERE b.vendor_id = v.id AND erp.bank_account_usable_for_payment(b.id)), '[]') AS accounts
                                     FROM erp.vendor v WHERE v.status = 'active' ORDER BY v.legal_name`)).rows,
    modes: MODES.map((m) => ({ value: m, label: MODE_WORDS[m] })),
  }));

  /** The posted invoices of a customer with what each still owes, oldest due first (M: the allocation screen). */
  app.get<{ Querystring: { customerId?: string } }>('/receipts/open-invoices', { config: { permission: READ_RECEIPTS } }, async (request) => {
    const customer = idOf(request.query.customerId);
    if (!customer) return { invoices: [], orders: [] };
    const [invoices, orders] = await Promise.all([
      app.db.query(
        `SELECT r.invoice_id::int AS id, r.number, to_char(r.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(r.due_date, 'YYYY-MM-DD') AS "dueDate", r.total::text AS total,
                r.balance::text AS balance, r.days_overdue AS "daysOverdue" FROM erp.receivable r WHERE r.customer_id = $1 AND r.balance > 0 ORDER BY r.due_date, r.invoice_id`, [customer]),
      app.db.query(
        `SELECT o.id::int AS id, o.number, CASE WHEN a.due > a.received THEN (a.due - a.received)::text END AS "advanceAmount" FROM erp.sales_order o CROSS JOIN LATERAL erp.sales_order_advance(o.id) a
          WHERE o.customer_id = $1 AND o.status IN ('confirmed', 'held') ORDER BY o.id DESC`, [customer]),
    ]);
    return { invoices: invoices.rows, orders: orders.rows };
  });

  async function receiptBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT r.id::int AS id, r.number, r.status, r.customer_id::int AS "customerId", c.legal_name AS customer, to_char(r.receipt_date, 'YYYY-MM-DD') AS "receiptDate", r.amount::text AS amount,
              r.mode, r.bank, r.cheque_no AS "chequeNo", to_char(r.cheque_date, 'YYYY-MM-DD') AS "chequeDate", r.utr, r.tds_amount::text AS "tdsAmount", r.tds_section AS "tdsSection", to_char(r.tds_seen_on, 'YYYY-MM-DD') AS "tdsSeenOn", r.advance_order_id::int AS "advanceOrderId",
              (SELECT number FROM erp.sales_order WHERE id = r.advance_order_id) AS "advanceOrder", r.note, r.status_reason AS "statusReason", u.full_name AS "madeBy",
              erp.receipt_unallocated(r.id)::text AS "onAccount"
         FROM erp.receipt r JOIN erp.customer c ON c.id = r.customer_id JOIN erp.app_user u ON u.id = r.created_by WHERE r.id = $1`, [id])).rows[0];
    if (!head) throw notFound('receipt');
    const allocations = (await app.db.query(
      `SELECT a.id::int AS id, a.invoice_id::int AS "invoiceId", i.number AS invoice, a.amount::text AS amount, mu.full_name AS "madeBy", a.undone_at IS NOT NULL AS undone, a.undo_reason AS "undoReason"
         FROM erp.receipt_allocation a JOIN erp.sales_invoice i ON i.id = a.invoice_id LEFT JOIN erp.app_user mu ON mu.id = a.made_by WHERE a.receipt_id = $1 ORDER BY a.id`, [id])).rows;
    const moves = (await app.db.query(
      `SELECT m.id::int AS id, c.legal_name AS "from", m.reason, u.full_name AS "by", m.moved_on::text AS "on" FROM erp.receipt_move m JOIN erp.customer c ON c.id = m.from_customer_id JOIN erp.app_user u ON u.id = m.moved_by
        WHERE m.receipt_id = $1 ORDER BY m.id`, [id])).rows;
    const make = may(request, 'money.receipt.create');
    const posted = head.status === 'posted';
    return { receipt: { ...head, statusLabel: RECEIPT_WORDS[head.status], modeLabel: MODE_WORDS[head.mode] }, allocations, moves,
      may: { allocate: posted && make && paise(head.onAccount) > 0n, undo: posted && make, bounce: posted && make && head.mode === 'cheque', cancel: posted && make, move: posted && make,
        tdsSeen: posted && make && head.tdsAmount !== '0.00' && !head.tdsSeenOn } };
  }
  app.get<{ Params: { id: number } }>('/receipts/:id', { config: { permission: READ_RECEIPTS }, schema: { params: idParams } }, async (request) => receiptBody(request.params.id, request));

  async function allocate(db: pg.PoolClient, receiptId: number, raw: unknown, userId: number): Promise<void> {
    if (raw === 'auto') {
      await db.query('SELECT erp.receipt_auto_allocate($1, $2)', [receiptId, userId]);
      return;
    }
    const errors: Errors = {};
    const rows = (Array.isArray(raw) ? (raw as Body[]) : []).slice(0, 200).map((a, i) => ({
      invoiceId: idField(a.invoiceId, `invoice ${i + 1}`, errors, `allocations.${i}.invoiceId`, true),
      amount: rupeesField(a.amount, `amount for invoice ${i + 1}`, errors, `allocations.${i}.amount`, true),
    }));
    throwIfAny(errors);
    for (const a of rows) await db.query('INSERT INTO erp.receipt_allocation (receipt_id, invoice_id, amount, made_by) VALUES ($1, $2, $3::numeric, $4)', [receiptId, a.invoiceId, a.amount, userId]);
  }

  app.post<{ Body: Body }>('/receipts', { config: { permission: 'money.receipt.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const customerId = idField(b.customerId, 'customer', errors, 'customerId', true);
    const receiptDate = dateField(b.receiptDate, 'receipt date', errors, 'receiptDate', true);
    const amount = rupeesField(b.amount, 'amount', errors, 'amount', true);
    const mode = oneOf(b.mode, MODES, 'mode', errors, 'mode', true);
    const chequeNo = textField(b.chequeNo, 6, 'cheque number', errors, 'chequeNo');
    if (mode === 'cheque' && !chequeNo) errors.chequeNo = 'Enter the cheque number: it is compulsory for a cheque.';
    if (chequeNo && !/^\d{6}$/.test(chequeNo)) errors.chequeNo = 'A cheque number has 6 digits.';
    const utr = textField(b.utr, 30, 'UTR', errors, 'utr');
    if (utr && utr.length < 6) errors.utr = 'The UTR is at least 6 characters.';
    const tds = rupeesField(b.tdsAmount, 'TDS', errors, 'tdsAmount') ?? '0';
    const section = oneOf(b.tdsSection, TDS_SECTIONS, 'TDS section', errors, 'tdsSection', paise(tds) > 0n);   // M11
    const values = [customerId, receiptDate, amount, mode, textField(b.bank, 80, 'bank', errors, 'bank'), mode === 'cheque' ? chequeNo : null, dateField(b.chequeDate, 'cheque date', errors, 'chequeDate'), utr,
      tds, idField(b.advanceOrderId, 'order', errors, 'advanceOrderId'), textField(b.note, 300, 'note', errors, 'note'), paise(tds) > 0n ? section : null];
    throwIfAny(errors);
    const out = await withActor(app.db, actorOf(request), (db) => makeReceipt(db, me(request), values, b.allocations ?? 'auto')).catch(rethrowDb);
    return reply.code(201).send(out);
  });
  /** values: customer, date, amount, mode, bank, cheque no., cheque date, UTR, TDS, advance order, note, TDS section. */
  async function makeReceipt(db: pg.PoolClient, userId: number, values: unknown[], allocations: unknown) {
    const number = (await nextDocumentNumber(db, 'receipt', 'receipt', values[1] as string, userId)).formatted;
    const id = (await db.query<{ id: number }>(
      `INSERT INTO erp.receipt (company_id, number, customer_id, receipt_date, amount, mode, bank, cheque_no, cheque_date, utr, tds_amount, advance_order_id, note, tds_section, created_by)
       VALUES ($1, $2, $3, $4::date, $5::numeric, $6, $7, $8, $9::date, $10, $11::numeric, $12, $13, $14, $15) RETURNING id::int AS id`,
      [await companyId(db), number, ...values, userId])).rows[0]!.id;
    if (!values[9]) await allocate(db, id, allocations, userId);   // an advance against an order stays on account (S09)
    return { id, number };
  }

  // M14: a deposited post-dated cheque that clears becomes a receipt, applied to the oldest invoices.
  stepsOf(app, '/pdc-cheques')('clear', 'money.receipt.create', async (db, id, request) => {
    const c = (await db.query<{ customer_id: number; amount: string; bank: string; cheque_no: string; cheque_date: string }>(
      `SELECT customer_id::int, amount::text, bank, cheque_no, cheque_date::text FROM erp.pdc_cheque WHERE id = $1 AND status = 'deposited' FOR UPDATE`, [id])).rows[0];
    if (!c) throw new FlowError(409, 'Only a deposited cheque clears.');
    const r = await makeReceipt(db, me(request), [c.customer_id, todayIn(app), c.amount, 'cheque', c.bank, c.cheque_no, c.cheque_date, null, '0', null, 'Post-dated cheque cleared', null], 'auto');
    await db.query(`UPDATE erp.pdc_cheque SET status = 'cleared', receipt_id = $2 WHERE id = $1`, [id, r.id]);
    return r;
  });

  const rstep = stepsOf(app, '/receipts');
  rstep('allocate', 'money.receipt.create', async (db, id, request) => allocate(db, id, request.body?.allocations ?? 'auto', me(request)));
  // M: a bounced cheque comes off its invoices, the customer goes on credit hold, the Owner hears.
  rstep('bounce', 'money.receipt.create', async (db, id, request, reason) => {
    const r = await must(db, `UPDATE erp.receipt SET status = 'bounced', status_reason = $2 WHERE id = $1 AND status = 'posted' AND mode = 'cheque' RETURNING number, customer_id`, [id, reason], 'Only a received cheque bounces.');
    await db.query(`UPDATE erp.customer SET credit_hold = true, credit_hold_reason = $2, credit_hold_by = $3, credit_hold_at = now() WHERE id = $1 AND NOT credit_hold`,
      [r.rows[0].customer_id, `Cheque bounced on receipt ${r.rows[0].number}: ${reason}`.slice(0, 300), me(request)]);
    await alertOwner(db, 'cheque_bounced', 'receipt', id, `Cheque on receipt ${r.rows[0].number} bounced: ${reason}. The customer is on credit hold.`);
  }, 'the bounce');
  rstep('cancel', 'money.receipt.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.receipt SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'posted'`, [id, reason], 'Only a received receipt is cancelled.');
  }, 'cancelling');
  // M17: one step — off the wrong customer's invoices, over to the right one, onto theirs.
  rstep('move', 'money.receipt.create', async (db, id, request, reason) => {
    const to = idOf(request.body?.customerId);
    if (!to) throw new FieldsError({ customerId: 'Choose the customer the money really came from.' });
    await db.query(`UPDATE erp.receipt_allocation SET undone_by = $2, undone_at = now(), undo_reason = left('Moved to another customer: ' || $3, 300) WHERE receipt_id = $1 AND undone_at IS NULL`, [id, me(request), reason]);
    await must(db, `UPDATE erp.receipt SET customer_id = $2, advance_order_id = NULL WHERE id = $1 AND status = 'posted' AND customer_id <> $2`, [id, to], 'Only a received receipt is moved, and to another customer.');
    await allocate(db, id, 'auto', me(request));
  }, 'moving it');
  // M11: the TDS is in our Form 26AS, or its certificate came.
  rstep('tds-seen', 'money.receipt.create', async (db, id, request) => {
    await must(db, `UPDATE erp.receipt SET tds_seen_on = erp.today_ist(), tds_seen_by = $2 WHERE id = $1 AND status = 'posted' AND tds_amount > 0 AND tds_seen_on IS NULL`, [id, me(request)], 'No TDS of this receipt is waiting.');
  });
  app.post<{ Params: { id: number }; Body: Body }>('/receipt-allocations/:id/undo', { config: { permission: 'money.receipt.create' }, schema: { params: idParams } }, async (request) => {
    const reason = clean(request.body?.reason);
    if (!reason) throw new FlowError(400, 'Give a reason for taking the money off the invoice (M09).');
    await withActor(app.db, actorOf(request, reason), (db) => must(db, `UPDATE erp.receipt_allocation SET undone_by = $2, undone_at = now(), undo_reason = $3 WHERE id = $1 AND undone_at IS NULL`,
      [request.params.id, me(request), reason.slice(0, 300)], 'This allocation is already taken back.')).catch(rethrowDb);
    return { ok: true };
  });

  // =============================================================================================================
  // What customers owe (U01–U04)
  // =============================================================================================================
  const RECEIVABLE_SQL = `SELECT r.invoice_id::int AS id, r.number, c.legal_name AS customer, s.plant_name AS plant, r.customer_id::int AS "customerId", to_char(r.invoice_date, 'YYYY-MM-DD') AS "invoiceDate",
           to_char(r.due_date, 'YYYY-MM-DD') AS "dueDate", r.total::text AS total, r.balance::text AS balance, r.days_overdue AS "daysOverdue", erp.ageing_bucket(r.days_overdue) AS bucket
      FROM erp.receivable r JOIN erp.customer c ON c.id = r.customer_id JOIN erp.customer_site s ON s.id = r.customer_site_id
     WHERE r.balance <> 0 AND ($1::bigint IS NULL OR r.customer_id = $1) ORDER BY c.legal_name, r.due_date, r.invoice_id`;
  app.get<{ Querystring: { customerId?: string } }>('/receivables', { config: { permission: READ_RECEIPTS } }, async (request) => {
    const customer = idOf(request.query.customerId);
    const [rows, ageing] = await Promise.all([
      app.db.query(RECEIVABLE_SQL, [customer]),
      app.db.query(
        `SELECT c.id::int AS "customerId", c.legal_name AS customer, c.credit_hold AS "creditHold", sum(r.balance)::text AS total,
                jsonb_object_agg(b.bucket, b.amount) AS buckets
           FROM (SELECT r.customer_id, erp.ageing_bucket(r.days_overdue) AS bucket, sum(r.balance)::text AS amount FROM erp.receivable r WHERE r.balance <> 0 GROUP BY 1, 2) b
           JOIN erp.customer c ON c.id = b.customer_id JOIN erp.receivable r ON r.customer_id = c.id AND erp.ageing_bucket(r.days_overdue) = b.bucket AND r.balance <> 0
          WHERE $1::bigint IS NULL OR c.id = $1 GROUP BY c.id, c.legal_name, c.credit_hold ORDER BY sum(r.balance) DESC`, [customer]),
    ]);
    return { invoices: rows.rows, customers: ageing.rows, buckets: ['Not due', '1–30', '31–60', '61–90', '91–120', '121–180', 'Over 180'] };
  });
  app.get<{ Querystring: { customerId?: string } }>('/receivables/export.xlsx', { config: { permission: READ_RECEIPTS } }, async (request, reply) => {
    const { rows } = await app.db.query(RECEIVABLE_SQL, [idOf(request.query.customerId)]);
    return sendWorkbook(reply, 'outstanding.xlsx', 'Outstanding', [['Customer', 'customer'], ['Plant', 'plant'], ['Invoice', 'number'], ['Date', 'invoiceDate'], ['Due', 'dueDate'], ['Total (₹)', 'total'], ['Still owed (₹)', 'balance'], ['Days overdue', 'daysOverdue'], ['Age', 'bucket']], rows);
  });
  // U04: the customer's statement for any period — invoices, credit notes, receipts, TDS and write-offs in date order with the
  // running balance; money once entered here by mistake shows with its removal (M17). As PDF, or Excel.
  async function statement(customer: number, query: { from?: string; to?: string }) {
    const errors: Errors = {};
    const from = dateField(query.from, 'from date', errors, 'from');
    const to = dateField(query.to, 'to date', errors, 'to') ?? todayIn(app);
    if (from && from > to) errors.to = 'The to date is before the from date.';
    throwIfAny(errors);
    const c = (await app.db.query<{ name: string; gstin: string | null }>('SELECT legal_name AS name, gstin FROM erp.customer WHERE id = $1', [customer])).rows[0];
    if (!c) throw notFound('customer');
    const { rows } = await app.db.query<{ d: string; what: string; ref: string; debit: string | null; credit: string | null; balance: string }>(
      `WITH mine AS (SELECT i.* FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE s.customer_id = $1 AND i.status = 'posted'), e AS (
         SELECT i.invoice_date AS d, 1 AS o, i.id, 'Invoice' AS what, i.number AS ref, (erp.invoice_totals(i.id)).grand_total AS debit, NULL::numeric AS credit FROM mine i
         UNION ALL SELECT n.note_date, 2, n.id, 'Credit note', n.number, NULL, (erp.credit_note_totals(n.id)).grand_total FROM erp.sales_credit_note n JOIN mine i ON i.id = n.invoice_id WHERE n.status = 'posted'
         UNION ALL SELECT r.receipt_date, 3, r.id, 'Receipt', r.number, NULL, r.amount FROM erp.receipt r WHERE r.customer_id = $1 AND r.status = 'posted'
         UNION ALL SELECT r.receipt_date, 4, r.id, 'TDS ' || coalesce(r.tds_section, ''), r.number, NULL, r.tds_amount FROM erp.receipt r WHERE r.customer_id = $1 AND r.status = 'posted' AND r.tds_amount > 0
         UNION ALL SELECT r.receipt_date, 5, m.id, 'Receipt', r.number, NULL, r.amount + r.tds_amount FROM erp.receipt_move m JOIN erp.receipt r ON r.id = m.receipt_id WHERE m.from_customer_id = $1
         UNION ALL SELECT m.moved_on, 6, m.id, 'Removed (not this customer’s)', r.number, r.amount + r.tds_amount, NULL FROM erp.receipt_move m JOIN erp.receipt r ON r.id = m.receipt_id WHERE m.from_customer_id = $1
         UNION ALL SELECT (w.decided_at AT TIME ZONE 'Asia/Kolkata')::date, 7, w.id, 'Written off', i.number, NULL, w.amount FROM erp.money_writeoff w JOIN mine i ON i.id = w.invoice_id WHERE w.status = 'posted'),
       b AS (SELECT to_char(d, 'YYYY-MM-DD') AS d, what, ref, debit::text AS debit, credit::text AS credit,
                    (sum(coalesce(debit, 0) - coalesce(credit, 0)) OVER (ORDER BY d, o, id))::numeric(16,2)::text AS balance, row_number() OVER (ORDER BY d, o, id) AS n FROM e WHERE d <= $2::date)
       SELECT * FROM b ORDER BY n`, [customer, to]);
    const before = from ? rows.filter((r) => r.d < from) : [];
    const lines = from ? [{ d: from, what: 'Opening balance', ref: '', debit: null, credit: null, balance: before.at(-1)?.balance ?? '0.00' }, ...rows.slice(before.length)] : rows;
    return { ...c, from: from ?? rows[0]?.d ?? to, to, lines, due: rows.at(-1)?.balance ?? '0.00' };
  }
  type StatementRequest = { Params: { id: number }; Querystring: { from?: string; to?: string } };
  app.get<StatementRequest>('/customers/:id/statement.pdf', { config: { permission: READ_RECEIPTS }, schema: { params: idParams } }, async (request, reply) => {
    const t = await statement(request.params.id, request.query);
    const pdf = await documentPdf(app.db, {
      title: 'Statement of account', number: `${pdfDay(t.from)} to ${pdfDay(t.to)}`, date: null, party: [t.name, t.gstin ? `GSTIN ${t.gstin}` : ''],
      columns: [{ label: 'Date', w: 70 }, { label: 'Document', w: 140 }, { label: 'Debit', w: 100, right: true }, { label: 'Credit', w: 100, right: true }, { label: 'Balance', w: 105, right: true }],
      rows: t.lines.map((r) => [pdfDay(r.d), `${r.what} ${r.ref}`, r.debit ? money(r.debit) : '', r.credit ? money(r.credit) : '', money(r.balance)]),
      totals: [['Balance due', money(t.due)]], sign: false,
    });
    return sendPdf(reply, `statement-${t.name}`, pdf);
  });
  app.get<StatementRequest>('/customers/:id/statement.xlsx', { config: { permission: READ_RECEIPTS }, schema: { params: idParams } }, async (request, reply) => {
    const t = await statement(request.params.id, request.query);
    return sendWorkbook(reply, `statement-${request.params.id}.xlsx`, 'Statement', [['Date', 'd'], ['Document', 'what'], ['Number', 'ref'], ['Debit (₹)', 'debit'], ['Credit (₹)', 'credit'], ['Balance (₹)', 'balance']], t.lines);
  });

  // =============================================================================================================
  // Vendor payments (W01–W15)
  // =============================================================================================================
  registerList(app, {
    path: '/payments', permission: READ_PAYMENTS, key: 'payments', order: 'p.id DESC', file: 'payments',
    from: `erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id`,
    columns: `p.id::int AS id, p.number, p.status, v.legal_name AS vendor, to_char(p.payment_date, 'YYYY-MM-DD') AS "paymentDate", p.mode, p.amount::text AS amount, p.tds_amount::text AS "tdsAmount",
              coalesce(p.utr, p.cheque_no) AS reference, v.msme_udyam IS NOT NULL AS msme`,
    search: ['p.number', 'v.legal_name', 'p.utr'],
    statuses: { draft: `p.status = 'draft'`, approved: `p.status = 'approved'`, paid: `p.status = 'paid'`, cancelled: `p.status = 'cancelled'` },
    ids: { vendorId: 'p.vendor_id' }, date: 'p.payment_date',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Vendor', 'vendor'], ['Date', 'paymentDate'], ['Amount (₹)', 'amount'], ['TDS (₹)', 'tdsAmount'], ['Reference', 'reference']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: PAYMENT_WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'money.payment.create') } }),
  });

  // W13, X03: the due list — every bill still owed, by due date, MSME marked.
  app.get<{ Querystring: { vendorId?: string } }>('/payments/due', { config: { permission: READ_PAYMENTS } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT d.kind, d.id::int AS id, d.number, d.vendor_id::int AS "vendorId", v.legal_name AS vendor, to_char(d.due_date, 'YYYY-MM-DD') AS "dueDate", d.total::text AS total, d.balance::text AS balance,
              d.msme, d.msme_late AS "msmeLate", v.payment_hold AS "onHold", d.due_date < erp.today_ist() AS overdue, ${PLANNED} AS planned, ${HELD} AS held,
              CASE WHEN NOT x.deducted AND x.tds > 0 THEN x.tds::text END AS tds, CASE WHEN NOT x.deducted AND x.tds > 0 THEN x.section END AS "tdsSection"
         FROM erp.payable_due d JOIN erp.vendor v ON v.id = d.vendor_id LEFT JOIN erp.payable_tds x ON x.kind = d.kind AND x.id = d.id
        WHERE d.balance > 0 AND ($1::bigint IS NULL OR d.vendor_id = $1) ORDER BY d.due_date, d.id`, [idOf(request.query.vendorId)]);
    // W08: advances already paid and not yet used for a bill.
    const advances = (await app.db.query(
      `SELECT p.id::int AS id, p.number, v.legal_name AS vendor, p.vendor_id::int AS "vendorId", f.free::text AS free FROM erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id
         CROSS JOIN LATERAL (SELECT erp.vendor_advance_free(p.id) AS free) f WHERE p.is_advance AND p.status = 'paid' AND f.free > 0 AND ($1::bigint IS NULL OR p.vendor_id = $1) ORDER BY p.id`, [idOf(request.query.vendorId)])).rows;
    return { bills: rows, advances, may: { plan: may(request, 'money.payment.create'), hold: may(request, 'money.payment.create') || may(request, 'purchase.bill.create'), releaseHold: may(request, 'purchase.bill.approve') } };
  });

  // W11: one bill is kept back from payment, and released again, each with its reason.
  app.post<{ Params: { kind: string; id: number }; Body: Body }>(
    '/payments/due/:kind/:id/hold', { config: { permission: 'any:money.payment.create|purchase.bill.create' }, schema: { params: dueParams, body: anyObject } }, async (request) => {
      const errors: Errors = {};
      const reason = textField(request.body.reason, 300, 'reason', errors, 'reason', true);
      throwIfAny(errors);
      const bill = request.params.kind === 'bill' ? request.params.id : null;
      await withActor(app.db, actorOf(request, reason!), (db) =>
        must(db, `INSERT INTO erp.payable_hold (bill_id, transporter_bill_id, reason, held_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [bill, bill ? null : request.params.id, reason, me(request)], 'This bill is already kept back from payment.')).catch(rethrowDb);
      return { ok: true };
    });
  app.post<{ Params: { kind: string; id: number }; Body: Body }>(
    '/payments/due/:kind/:id/release', { config: { permission: 'purchase.bill.approve' }, schema: { params: dueParams, body: anyObject } }, async (request) => {
      const errors: Errors = {};
      const reason = textField(request.body.reason, 300, 'reason', errors, 'reason', true);
      throwIfAny(errors);
      await withActor(app.db, actorOf(request, reason!), (db) =>
        must(db, `UPDATE erp.payable_hold SET released_by = $2, released_at = now(), release_reason = $3 WHERE released_at IS NULL AND ${request.params.kind === 'bill' ? 'bill_id' : 'transporter_bill_id'} = $1`,
          [request.params.id, me(request), reason], 'This bill is not kept back from payment.')).catch(rethrowDb);
      return { ok: true };
    });

  // W16: the weekly plan — the bills ticked on the due list become one draft payment per vendor (and per TDS section).
  app.post<{ Body: Body }>('/payments/plan', { config: { permission: 'money.payment.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const planDate = dateField(request.body.planDate, 'day of the plan', errors, 'planDate', true);
    const picked = (Array.isArray(request.body.bills) ? (request.body.bills as Body[]) : []).slice(0, 200).map((b) => ({ kind: idOf(b.billId) ? 'bill' : 'transporter', id: idOf(b.billId) ?? idOf(b.transporterBillId) ?? 0 }));
    if (picked.length === 0) errors.bills = 'Tick the bills to pay (W16).';
    throwIfAny(errors);
    const ids = await withActor(app.db, actorOf(request), async (db) => {
      const { rows } = await db.query<{ kind: string; id: number; number: string; vendor_id: number; vendor: string; balance: string; section: string | null; tds: string | null; account: number | null; hold: boolean; planned: boolean; held: string | null }>(
        `SELECT d.kind, d.id::int, d.number, d.vendor_id::int, v.legal_name AS vendor, d.balance::text, v.payment_hold AS hold, ${PLANNED} AS planned, ${HELD} AS held,
                CASE WHEN NOT x.deducted AND x.tds > 0 AND x.tds < d.balance THEN x.section END AS section, x.tds::text,
                (SELECT b.id::int FROM erp.vendor_bank_account b WHERE b.vendor_id = v.id AND erp.bank_account_usable_for_payment(b.id) ORDER BY b.is_default DESC, b.id LIMIT 1) AS account
           FROM jsonb_to_recordset($1::jsonb) AS k(kind text, id bigint) JOIN erp.payable_due d ON d.kind = k.kind AND d.id = k.id AND d.balance > 0 JOIN erp.vendor v ON v.id = d.vendor_id
           LEFT JOIN erp.payable_tds x ON x.kind = d.kind AND x.id = d.id ORDER BY v.legal_name, d.due_date, d.id`, [JSON.stringify(picked)]);
      if (rows.length !== picked.length) throw new FlowError(409, 'A bill you ticked is already paid or no longer owed. Open the page again and tick the bills once more.');
      const bad = [...new Set(rows.flatMap((r) => [
        ...(r.hold ? [`${r.vendor} is on payment hold (W15).`] : []), ...(r.account ? [] : [`${r.vendor} has no approved bank account (W05).`]),
        ...(r.planned ? [`Bill ${r.number} of ${r.vendor} is already on a payment that is not paid yet.`] : []),
        ...(r.held ? [`Bill ${r.number} of ${r.vendor} is kept back from payment: ${r.held} (W11).`] : [])]))];
      if (bad.length) throw new FlowError(409, `The plan is not made: ${bad.join(' ')}`);
      const groups = new Map<string, typeof rows>();
      for (const r of rows) groups.set(`${r.vendor_id}|${r.section ?? ''}`, [...(groups.get(`${r.vendor_id}|${r.section ?? ''}`) ?? []), r]);
      const made: number[] = [];
      for (const g of groups.values()) {
        const owed = g.reduce((a, r) => a + paise(r.balance), 0n);
        const tds = g.reduce((a, r) => a + (r.section ? paise(r.tds!) : 0n), 0n);
        const id = (await db.query<{ id: number }>(
          `INSERT INTO erp.vendor_payment (company_id, vendor_id, payment_date, plan_date, amount, tds_amount, tds_section, mode, bank_account_id, is_advance, note, created_by)
           VALUES ($1, $2, $3::date, $3::date, $4::numeric, $5::numeric, $6, 'neft', $7, false, 'Weekly plan', $8) RETURNING id::int AS id`,
          [await companyId(db), g[0]!.vendor_id, planDate, fromPaise(owed - tds), fromPaise(tds), g[0]!.section, g[0]!.account, me(request)])).rows[0]!.id;
        for (const r of g) await db.query(`INSERT INTO erp.vendor_payment_allocation (payment_id, bill_id, transporter_bill_id, amount) VALUES ($1, $2, $3, $4::numeric)`,
          [id, r.kind === 'bill' ? r.id : null, r.kind === 'bill' ? null : r.id, r.balance]);
        made.push(id);
      }
      return made;
    }).catch(rethrowDb);
    return reply.code(201).send({ ids });
  });
  // W16: the Owner approves the plan's drafts in one go; all or none.
  app.post<{ Body: Body }>('/payments/plan/approve', { config: { permission: 'owner' }, schema: { body: anyObject } }, async (request) => {
    const ids = (Array.isArray(request.body.ids) ? request.body.ids : []).slice(0, 200).map(idOf);
    if (!ids.length || ids.includes(null)) throw new FlowError(400, 'Tick the draft payments to approve.');
    await withActor(app.db, actorOf(request), async (db) => {
      for (const id of ids) await approvePayment(db, id!, me(request));
    }).catch(rethrowDb);
    return { ok: true, approved: ids.length };
  });
  // X02: a transporter with 10 trucks or fewer declares it once a year; from then no TDS is suggested.
  app.post<{ Body: Body }>('/payments/tds-declaration', { config: { permission: 'money.payment.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const vendorId = idField(request.body.vendorId, 'transporter', errors, 'vendorId', true);
    const on = dateField(request.body.declaredOn, 'date of the declaration', errors, 'declaredOn', true);
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => db.query('INSERT INTO erp.transporter_declaration (vendor_id, declared_on, created_by) VALUES ($1, $2::date, $3)', [vendorId, on, me(request)])).catch(rethrowDb);
    return reply.code(201).send({ ok: true });
  });

  async function paymentBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT p.id::int AS id, p.number, p.status, p.vendor_id::int AS "vendorId", v.legal_name AS vendor, v.msme_udyam IS NOT NULL AS msme, to_char(p.payment_date, 'YYYY-MM-DD') AS "paymentDate",
              p.amount::text AS amount, p.tds_amount::text AS "tdsAmount", p.tds_section AS "tdsSection", p.mode, p.utr, p.cheque_no AS "chequeNo", p.is_advance AS "isAdvance", p.note,
              p.status_reason AS "statusReason", erp.vendor_advance_free(p.id)::text AS "advanceFree", to_char(p.plan_date, 'YYYY-MM-DD') AS "planDate",
              to_char(p.advice_sent_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "adviceSentOn", p.advice_sent_to AS "adviceSentTo", b.bank_name || ' ' || right(b.account_number, 4) AS "bankAccount", p.created_by::int AS "createdById",
              cu.full_name AS "madeBy", au.full_name AS "approvedBy", pu.full_name AS "paidBy"
         FROM erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id LEFT JOIN erp.vendor_bank_account b ON b.id = p.bank_account_id JOIN erp.app_user cu ON cu.id = p.created_by
         LEFT JOIN erp.app_user au ON au.id = p.approved_by LEFT JOIN erp.app_user pu ON pu.id = p.paid_by WHERE p.id = $1`, [id])).rows[0];
    if (!head) throw notFound('payment');
    const bills = (await app.db.query(
      `SELECT a.id::int AS id, coalesce(b.number, 'Transporter bill ' || t.bill_no) AS bill, a.amount::text AS amount FROM erp.vendor_payment_allocation a
         LEFT JOIN erp.purchase_bill b ON b.id = a.bill_id LEFT JOIN erp.transporter_bill t ON t.id = a.transporter_bill_id WHERE a.payment_id = $1 ORDER BY a.id`, [id])).rows;
    const st = head.status as string;
    return { payment: { ...head, statusLabel: PAYMENT_WORDS[st], modeLabel: MODE_WORDS[head.mode] }, bills,
      may: { approve: st === 'draft' && request.user!.isOwner && head.createdById !== me(request), paid: st === 'approved' && may(request, 'money.payment.create'),
             cancel: (st === 'draft' || st === 'approved') && may(request, 'money.payment.create'),
             useAdvance: st === 'paid' && head.isAdvance && may(request, 'money.payment.create'), advice: st === 'paid', adviceSent: st === 'paid' && may(request, 'money.payment.create') } };
  }
  app.get<{ Params: { id: number } }>('/payments/:id', { config: { permission: READ_PAYMENTS }, schema: { params: idParams } }, async (request) => paymentBody(request.params.id, request));

  app.post<{ Body: Body }>('/payments', { config: { permission: 'money.payment.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const vendorId = idField(b.vendorId, 'vendor', errors, 'vendorId', true);
    const paymentDate = dateField(b.paymentDate, 'payment date', errors, 'paymentDate', true);
    const amount = rupeesField(b.amount, 'amount', errors, 'amount', true);
    const tds = rupeesField(b.tdsAmount, 'TDS', errors, 'tdsAmount') ?? '0';
    const section = oneOf(b.tdsSection, TDS_SECTIONS, 'TDS section', errors, 'tdsSection', paise(tds) > 0n);
    const mode = oneOf(b.mode, ['neft', 'rtgs', 'upi', 'imps', 'cheque', 'cash'] as const, 'mode', errors, 'mode', true);
    const bankAccountId = idField(b.bankAccountId, 'bank account', errors, 'bankAccountId', mode !== null && mode !== 'cash');
    const isAdvance = b.isAdvance === true;
    const note = textField(b.note, 300, 'note', errors, 'note');
    const bills = (Array.isArray(b.bills) ? (b.bills as Body[]) : []).slice(0, 200).map((x, i) => ({
      billId: idOf(x.billId), transporterBillId: idOf(x.transporterBillId), amount: rupeesField(x.amount, `amount for bill ${i + 1}`, errors, `bills.${i}.amount`, true),
    }));
    if (!isAdvance && bills.length === 0) errors.bills = 'Choose the bills this pays, or mark it an advance (W07).';
    throwIfAny(errors);
    const out = await withActor(app.db, actorOf(request), async (db) => {
      const id = (await db.query<{ id: number }>(
        `INSERT INTO erp.vendor_payment (company_id, vendor_id, payment_date, amount, tds_amount, tds_section, mode, bank_account_id, is_advance, note, created_by)
         VALUES ($1, $2, $3::date, $4::numeric, $5::numeric, $6, $7, $8, $9, $10, $11) RETURNING id::int AS id`,
        [await companyId(db), vendorId, paymentDate, amount, tds, paise(tds) > 0n ? section : null, mode, mode === 'cash' ? null : bankAccountId, isAdvance, note, me(request)])).rows[0]!.id;
      for (const x of bills) await db.query(`INSERT INTO erp.vendor_payment_allocation (payment_id, bill_id, transporter_bill_id, amount) VALUES ($1, $2, $3, $4::numeric)`, [id, x.billId, x.transporterBillId, x.amount]);
      // X04: cash above the limit (₹35,000 to a transporter) is a warning, not a refusal.
      const warnings: string[] = [];
      // W06: part payments are fine; the same bill, amount and day twice is worth a second look.
      const twin = (await db.query<{ number: string }>(
        `SELECT coalesce(p.number, 'a draft') AS number FROM erp.vendor_payment_allocation mine
           JOIN erp.vendor_payment_allocation a ON a.payment_id <> mine.payment_id AND a.amount = mine.amount AND (a.bill_id = mine.bill_id OR a.transporter_bill_id = mine.transporter_bill_id)
           JOIN erp.vendor_payment p ON p.id = a.payment_id AND p.payment_date = $2::date AND p.status <> 'cancelled' WHERE mine.payment_id = $1 ORDER BY p.id DESC LIMIT 1`, [id, paymentDate])).rows[0];
      if (twin) warnings.push(`The same amount was already entered for the same bill on the same day (${twin.number}). Cancel one of them if it is the same payment.`);
      if (mode === 'cash') {
        const lim = (await db.query<{ lim: string }>(`SELECT CASE WHEN erp.vendor_is_transporter($1) THEN cash_transporter_limit ELSE cash_payment_limit END::text AS lim FROM erp.money_settings ORDER BY company_id LIMIT 1`, [vendorId])).rows[0]!.lim;
        const day = (await db.query<{ sum: string }>(`SELECT sum(amount)::text FROM erp.vendor_payment WHERE vendor_id = $1 AND payment_date = $2::date AND mode = 'cash' AND status <> 'cancelled'`, [vendorId, paymentDate])).rows[0]!.sum;
        if (paise(day) > paise(lim)) warnings.push(`Cash above ₹${lim} to one vendor in a day (₹${day} on this day): income tax does not allow it as an expense (X04). Pay by bank if you can.`);
      }
      return { id, warning: warnings.join(' ') || null };
    }).catch(rethrowDb);
    return reply.code(201).send(out);
  });

  const pstep = stepsOf(app, '/payments');
  async function approvePayment(db: pg.PoolClient, id: number, userId: number): Promise<{ number: string }> {
    const number = (await nextDocumentNumber(db, 'vendor_payment', 'vendor_payment', todayIn(app), userId)).formatted;
    await must(db, `UPDATE erp.vendor_payment SET status = 'approved', number = $2 WHERE id = $1 AND status = 'draft'`, [id, number], 'Only a draft payment is approved.');
    return { number };
  }
  pstep('approve', 'owner', async (db, id, request) => approvePayment(db, id, me(request)));
  // W08: a paid advance is used for a bill that came later, or taken back off it.
  const onAdvance = async (db: pg.PoolClient, id: number, work: () => Promise<unknown>) => {
    await db.query(`SELECT set_config('erp.advance_apply', $1, true)`, [String(id)]);
    await work();
    await db.query(`SELECT set_config('erp.advance_apply', '', true)`);
  };
  pstep('apply-advance', 'money.payment.create', async (db, id, request) => {
    const b = request.body ?? {};
    const errors: Errors = {};
    const amount = rupeesField(b.amount, 'amount', errors, 'amount', true);
    const bill = idOf(b.billId);
    const transporterBill = idOf(b.transporterBillId);
    if (!bill === !transporterBill) errors.billId = 'Choose the bill the advance pays (W08).';
    throwIfAny(errors);
    await onAdvance(db, id, () => db.query('INSERT INTO erp.vendor_payment_allocation (payment_id, bill_id, transporter_bill_id, amount) VALUES ($1, $2, $3, $4::numeric)', [id, bill, transporterBill, amount]));
  });
  pstep('take-back-advance', 'money.payment.create', async (db, id, request) => {
    await onAdvance(db, id, () => must(db, `DELETE FROM erp.vendor_payment_allocation WHERE id = $1 AND payment_id = $2 AND EXISTS (SELECT 1 FROM erp.vendor_payment WHERE id = $2 AND is_advance AND status = 'paid')`,
      [idOf(request.body?.allocationId), id], 'This amount is not on the advance any more.'));
  }, 'taking the advance back');
  // W17: the advice is printed and sent from the office; here only that it went, and to whom.
  pstep('advice-sent', 'money.payment.create', async (db, id, request) => {
    const errors: Errors = {};
    const to = textField(request.body?.to, 120, 'e-mail or phone it was sent to', errors, 'to', true);
    throwIfAny(errors);
    await must(db, `UPDATE erp.vendor_payment SET advice_sent_at = now(), advice_sent_to = $2 WHERE id = $1 AND status = 'paid'`, [id, to], 'An advice goes out for a paid payment.');
  });
  pstep('paid', 'money.payment.create', async (db, id, request) => {
    const errors: Errors = {};
    const utr = textField(request.body?.utr, 30, 'UTR', errors, 'utr');
    const cheque = textField(request.body?.chequeNo, 6, 'cheque number', errors, 'chequeNo');
    throwIfAny(errors);
    await must(db, `UPDATE erp.vendor_payment SET status = 'paid', utr = coalesce($2, utr), cheque_no = coalesce($3, cheque_no) WHERE id = $1 AND status = 'approved'`, [id, utr, cheque], 'Only an approved payment is marked paid.');
  });
  pstep('cancel', 'money.payment.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.vendor_payment SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status IN ('draft', 'approved')`, [id, reason], 'A paid payment is not cancelled.');
  }, 'cancelling');

  // W17: what was paid, the TDS kept back, and the bills with their debit notes.
  app.get<{ Params: { id: number } }>('/payments/:id/advice.pdf', { config: { permission: READ_PAYMENTS }, schema: { params: idParams } }, async (request, reply) => {
    const { payment: p } = await paymentBody(request.params.id, request);
    if (p.status !== 'paid') throw new FlowError(409, 'A payment advice is printed for a paid payment (W17).');
    const bills = (await app.db.query<{ ours: string; theirs: string | null; on: string | null; total: string; dn: string; amount: string }>(
      `SELECT coalesce(b.number, '') AS ours, coalesce(b.vendor_invoice_no, t.bill_no) AS theirs, to_char(coalesce(b.invoice_date, t.bill_date), 'YYYY-MM-DD') AS on,
              coalesce((SELECT grand_total FROM erp.bill_totals(b.id)), (SELECT x.total FROM erp.payable_transporter_bill x WHERE x.transporter_bill_id = t.id))::text AS total,
              coalesce((SELECT sum((erp.debit_note_totals(n.id)).grand_total) FROM erp.purchase_debit_note n WHERE n.bill_id = b.id AND n.status = 'posted'), 0)::text AS dn, a.amount::text AS amount
         FROM erp.vendor_payment_allocation a LEFT JOIN erp.purchase_bill b ON b.id = a.bill_id LEFT JOIN erp.transporter_bill t ON t.id = a.transporter_bill_id WHERE a.payment_id = $1 ORDER BY a.id`, [request.params.id])).rows;
    const pdf = await documentPdf(app.db, {
      title: 'Payment advice', number: p.number, date: p.paymentDate, party: [p.vendor],
      facts: [['Paid by', `${p.modeLabel}${p.utr ? ` · UTR ${p.utr}` : ''}${p.chequeNo ? ` · cheque ${p.chequeNo}` : ''}`], ['To account', p.bankAccount], ['Our remark', p.isAdvance ? 'Advance' : null]],
      columns: [{ label: 'Your invoice', w: 130 }, { label: 'Date', w: 75 }, { label: 'Invoice total', w: 100, right: true }, { label: 'Debit notes', w: 95, right: true }, { label: 'Settled now', w: 115, right: true }],
      rows: bills.map((b) => [`${b.theirs ?? ''}${b.ours ? `\nOur ref. ${b.ours}` : ''}`, pdfDay(b.on), money(b.total), money(b.dn), money(b.amount)]),
      totals: [['Paid to you', money(p.amount)], [`TDS deducted${p.tdsSection ? ` (${p.tdsSection})` : ''}`, money(p.tdsAmount)], ['Settled in all', money(fromPaise(paise(p.amount) + paise(p.tdsAmount)))]], sign: false,
    });
    return sendPdf(reply, `advice-${p.number}`, pdf);
  });

  app.get<{ Params: { id: number } }>('/receipts/:id/receipt.pdf', { config: { permission: READ_RECEIPTS }, schema: { params: idParams } }, async (request, reply) => {
    const d = await receiptBody(request.params.id, request);
    const r = d.receipt;
    const pdf = await documentPdf(app.db, {
      title: 'Receipt', number: r.number, date: r.receiptDate, party: [r.customer],
      facts: [['Mode', `${r.modeLabel}${r.chequeNo ? ` ${r.chequeNo}` : ''}${r.utr ? ` · UTR ${r.utr}` : ''}`], ['Bank', r.bank]],
      columns: [{ label: 'Against', w: 330 }, { label: 'Amount', w: 185, right: true }],
      rows: (d.allocations as { invoice: string; amount: string; undone: boolean }[]).filter((a) => !a.undone).map((a) => [`Invoice ${a.invoice}`, money(a.amount)]),
      totals: [['Received', money(r.amount)], ['TDS deducted', money(r.tdsAmount)], ['On account', money(r.onAccount)]],
    });
    return sendPdf(reply, r.number, pdf);
  });

  // =============================================================================================================
  // Closing a month (A05, M03, I06): nothing is entered or changed with a date in a closed month. The database holds it.
  // =============================================================================================================
  app.get('/month-close', { config: { permission: READ_MONTHS } }, async (request) => ({
    months: (await app.db.query(
      `SELECT to_char(m.month, 'YYYY-MM') AS month, c.id::int AS id, u.full_name AS "closedBy", c.closed_at AS "closedAt",
              (SELECT count(*)::int FROM erp.sales_invoice i WHERE i.status IN ('draft', 'submitted') AND date_trunc('month', i.invoice_date) = m.month) AS invoices,
              (SELECT count(*)::int FROM erp.purchase_bill b WHERE b.status NOT IN ('posted', 'cancelled') AND date_trunc('month', b.bill_date) = m.month) AS bills,
              (SELECT x.reopen_reason || ' (' || ru.full_name || ')' FROM erp.month_close x JOIN erp.app_user ru ON ru.id = x.reopened_by WHERE x.month = m.month ORDER BY x.id DESC LIMIT 1) AS "openedAgain"
         FROM (SELECT (date_trunc('month', erp.today_ist()) - make_interval(months => n))::date AS month FROM generate_series(1, 12) n) m
         LEFT JOIN erp.month_close c ON c.month = m.month AND c.reopened_at IS NULL LEFT JOIN erp.app_user u ON u.id = c.closed_by ORDER BY m.month DESC`)).rows,
    may: { close: may(request, 'purchase.bill.approve'), reopen: request.user!.isOwner },
  }));
  app.post<{ Body: Body }>('/month-close', { config: { permission: 'purchase.bill.approve' }, schema: { body: anyObject } }, async (request, reply) => {
    const month = clean(request.body.month);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new FlowError(400, 'Choose the month to close.');
    const id = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ id: number }>(
      `INSERT INTO erp.month_close (company_id, month, closed_by) VALUES ($1, $2::date, $3) RETURNING id::int AS id`, [await companyId(db), `${month}-01`, me(request)])).rows[0]!.id)
      .catch((e: unknown) => {
        if (e instanceof Error && /month_close_once/.test(e.message)) throw new FlowError(409, 'This month is already closed.');
        return rethrowDb(e);
      });
    return reply.code(201).send({ id });
  });
  stepsOf(app, '/month-close')('reopen', 'owner', async (db, id, request, reason) => {
    await must(db, `UPDATE erp.month_close SET reopened_by = $2, reopened_at = now(), reopen_reason = $3 WHERE id = $1 AND reopened_at IS NULL`, [id, me(request), reason], 'This month is already open.');
  }, 'opening the month again');
}
