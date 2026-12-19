// Phase 4c — collections (migration 034): reminders due today, promises to pay, the post-dated cheque register,
// interest claims with their working, and write-off journals for small differences. Amounts travel as text.
//
//   money.receipt.create        everything here, except:
//   Owner                       approve or refuse a write-off above the limit; approve or waive interest (U05)
//   Owner or Accounts head      a final notice (U06)
// Clearing a cheque into a receipt is in money.ts, beside the receipt it makes.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { rupeeText } from '../purchase/pdf.js';
import { anyObject, dateField, idField, idParams, must, oneOf, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/documentPdf.js';
import { may } from './customers.js';
import { READ_RECEIPTS } from './money.js';

const STAGE_WORDS: Record<string, string> = { before: 'Due in 3 days', due: 'Due today', overdue: '7 days overdue', final: 'Final notice (30+ days)' };

export function registerCollectionRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;
  const head = (r: FastifyRequest) => r.user!.isOwner || r.user!.roles.includes('accounts_head');

  app.get('/collections', { config: { permission: READ_RECEIPTS } }, async (request) => {
    const [reminders, promises, cheques, claims, writeoffs, settings] = await Promise.all([
      app.db.query(`SELECT d.invoice_id::int AS "invoiceId", d.number, c.id::int AS "customerId", c.legal_name AS customer, to_char(d.due_date, 'YYYY-MM-DD') AS "dueDate", d.balance::text AS balance, d.stage
                      FROM erp.reminder_due d JOIN erp.customer c ON c.id = d.customer_id ORDER BY d.due_date`),
      app.db.query(`SELECT p.id::int AS id, c.legal_name AS customer, to_char(p.promised_date, 'YYYY-MM-DD') AS "promisedDate", p.amount::text AS amount, p.note, p.status,
                           p.status = 'open' AND p.promised_date < erp.today_ist() AS missed
                      FROM erp.payment_promise p JOIN erp.customer c ON c.id = p.customer_id WHERE p.status = 'open' OR p.entered_at > now() - interval '30 days' ORDER BY p.status = 'open' DESC, p.promised_date`),
      app.db.query(`SELECT q.id::int AS id, c.legal_name AS customer, q.cheque_no AS "chequeNo", q.bank, to_char(q.cheque_date, 'YYYY-MM-DD') AS "chequeDate", q.amount::text AS amount, q.status,
                           q.status = 'held' AND q.cheque_date <= erp.today_ist() AS "depositToday", r.number AS receipt
                      FROM erp.pdc_cheque q JOIN erp.customer c ON c.id = q.customer_id LEFT JOIN erp.receipt r ON r.id = q.receipt_id
                     WHERE q.status IN ('held', 'deposited') OR q.entered_at > now() - interval '30 days' ORDER BY q.status IN ('held', 'deposited') DESC, q.cheque_date`),
      app.db.query(`SELECT k.id::int AS id, i.number AS invoice, c.legal_name AS customer, k.principal::text AS principal, to_char(k.from_date, 'YYYY-MM-DD') AS "fromDate", to_char(k.to_date, 'YYYY-MM-DD') AS "toDate",
                           k.days, k.rate_pct::text AS rate, k.amount::text AS amount, k.status, k.status_note AS note
                      FROM erp.interest_claim k JOIN erp.sales_invoice i ON i.id = k.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id
                     WHERE k.status IN ('claimed', 'approved') OR k.entered_at > now() - interval '30 days' ORDER BY k.id DESC`),
      app.db.query(`SELECT w.id::int AS id, i.number AS invoice, c.legal_name AS customer, w.amount::text AS amount, w.kind, w.reason, w.status, u.full_name AS "by"
                      FROM erp.money_writeoff w JOIN erp.sales_invoice i ON i.id = w.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id
                      JOIN erp.app_user u ON u.id = w.entered_by WHERE w.status = 'pending' OR w.entered_at > now() - interval '30 days' ORDER BY w.status = 'pending' DESC, w.id DESC`),
      app.db.query(`SELECT interest_rate_pct::text AS "interestRate", writeoff_limit::text AS "writeoffLimit" FROM erp.money_settings ORDER BY company_id LIMIT 1`),
    ]);
    const owner = request.user!.isOwner;
    return {
      reminders: reminders.rows.map((r) => ({ ...r, stageLabel: STAGE_WORDS[r.stage as string] })), promises: promises.rows, cheques: cheques.rows, claims: claims.rows, writeoffs: writeoffs.rows,
      settings: settings.rows[0],
      may: { work: may(request, 'money.receipt.create'), final: head(request), decide: owner, hold: may(request, 'money.receipt.create'), release: may(request, 'customer.credit.override') },
    };
  });

  // U06: a reminder sent at one step of the schedule; a final notice by the Owner or the Accounts head.
  app.post<{ Body: Body }>('/reminders', { config: { permission: 'money.receipt.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const invoiceId = idField(request.body.invoiceId, 'invoice', errors, 'invoiceId', true);
    const stage = oneOf(request.body.stage, ['before', 'due', 'overdue', 'final'] as const, 'step', errors, 'stage', true);
    const channel = oneOf(request.body.channel, ['whatsapp', 'email', 'phone'] as const, 'channel', errors, 'channel', true);
    throwIfAny(errors);
    if (stage === 'final' && !head(request)) throw new FlowError(403, 'A final notice is approved by the Owner or the Accounts head (U06).');
    await withActor(app.db, actorOf(request), (db) => db.query(`INSERT INTO erp.reminder_log (invoice_id, stage, channel, approved_by, sent_by) VALUES ($1, $2, $3, $4, $5)`,
      [invoiceId, stage, channel, stage === 'final' ? me(request) : null, me(request)])).catch(rethrowDb);
    return reply.code(201).send({ ok: true });
  });

  // U08: Accounts puts a customer on credit hold from collections; only the Owner lifts it (customers.ts).
  app.post<{ Params: { id: number }; Body: Body }>('/collections/customers/:id/hold', { config: { permission: 'money.receipt.create' }, schema: { params: idParams } }, async (request) => {
    const reason = textField(request.body?.reason, 300, 'reason', {}, 'reason', true);
    if (!reason) throw new FlowError(400, 'Type the reason for the credit hold.');
    await withActor(app.db, actorOf(request, reason), (db) => must(db, `UPDATE erp.customer SET credit_hold = true, credit_hold_reason = $2, credit_hold_by = $3, credit_hold_at = now() WHERE id = $1 AND NOT credit_hold`,
      [request.params.id, reason, me(request)], 'The customer is already on credit hold.')).catch(rethrowDb);
    return { ok: true };
  });

  // U07: promises to pay.
  app.post<{ Body: Body }>('/promises', { config: { permission: 'money.receipt.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const v = [idField(request.body.customerId, 'customer', errors, 'customerId', true), dateField(request.body.promisedDate, 'promised date', errors, 'promisedDate', true),
      rupeesField(request.body.amount, 'amount', errors, 'amount', true), textField(request.body.note, 300, 'note', errors, 'note')];
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ id: number }>(
      `INSERT INTO erp.payment_promise (customer_id, promised_date, amount, note, entered_by) VALUES ($1, $2::date, $3::numeric, $4, $5) RETURNING id::int AS id`, [...v, me(request)])).rows[0]!.id).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  stepsOf(app, '/promises')('withdraw', 'money.receipt.create', (db, id) => must(db, `UPDATE erp.payment_promise SET status = 'withdrawn' WHERE id = $1 AND status = 'open'`, [id], 'Only an open promise is withdrawn.'), 'withdrawing the promise');

  // M14: the post-dated cheque register.
  app.post<{ Body: Body }>('/pdc-cheques', { config: { permission: 'money.receipt.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const chequeNo = textField(request.body.chequeNo, 6, 'cheque number', errors, 'chequeNo', true);
    if (chequeNo && !/^\d{6}$/.test(chequeNo)) errors.chequeNo = 'A cheque number has 6 digits.';
    const v = [idField(request.body.customerId, 'customer', errors, 'customerId', true), chequeNo, textField(request.body.bank, 80, 'bank', errors, 'bank', true),
      dateField(request.body.chequeDate, 'cheque date', errors, 'chequeDate', true), rupeesField(request.body.amount, 'amount', errors, 'amount', true)];
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ id: number }>(
      `INSERT INTO erp.pdc_cheque (company_id, customer_id, cheque_no, bank, cheque_date, amount, entered_by) VALUES ($1, $2, $3, $4, $5::date, $6::numeric, $7) RETURNING id::int AS id`,
      [await companyId(db), ...v, me(request)])).rows[0]!.id).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  const pdc = stepsOf(app, '/pdc-cheques');
  pdc('deposit', 'money.receipt.create', (db, id) => must(db, `UPDATE erp.pdc_cheque SET status = 'deposited' WHERE id = $1 AND status = 'held'`, [id], 'Only a held cheque is deposited.'));
  pdc('return', 'money.receipt.create', (db, id, _r, reason) => must(db, `UPDATE erp.pdc_cheque SET status = 'returned', status_note = $2 WHERE id = $1 AND status = 'deposited'`, [id, reason], 'Only a deposited cheque comes back unpaid.'), 'the cheque coming back');
  pdc('cancel', 'money.receipt.create', (db, id, _r, reason) => must(db, `UPDATE erp.pdc_cheque SET status = 'cancelled', status_note = $2 WHERE id = $1 AND status = 'held'`, [id, reason], 'Only a held cheque is cancelled.'), 'cancelling the cheque');

  // U05: interest on a late invoice, from its due date (with the grace days) to the day it was paid, or today.
  app.post<{ Body: Body }>('/interest-claims', { config: { permission: 'money.receipt.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const invoiceId = idField(request.body.invoiceId, 'invoice', errors, 'invoiceId', true);
    const toDate = dateField(request.body.toDate, 'date', errors, 'toDate');
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query<{ id: number }>(
        `INSERT INTO erp.interest_claim (invoice_id, principal, from_date, to_date, rate_pct, entered_by)
         SELECT i.id, (erp.invoice_totals(i.id)).grand_total - coalesce((SELECT sum((erp.credit_note_totals(n.id)).grand_total) FROM erp.sales_credit_note n WHERE n.invoice_id = i.id AND n.status = 'posted'), 0),
                i.due_date + erp.customer_grace_days((SELECT customer_id FROM erp.customer_site WHERE id = i.customer_site_id)),
                coalesce($2::date, CASE WHEN erp.invoice_balance(i.id) = 0 THEN (SELECT max(r.receipt_date) FROM erp.receipt_allocation a JOIN erp.receipt r ON r.id = a.receipt_id
                                                                                 WHERE a.invoice_id = i.id AND a.undone_at IS NULL AND r.status = 'posted') END, erp.today_ist()),
                m.interest_rate_pct, $3
           FROM erp.sales_invoice i JOIN erp.money_settings m ON m.company_id = i.company_id WHERE i.id = $1 AND i.status = 'posted' RETURNING id::int AS id`, [invoiceId, toDate, me(request)]);
      if (!r.rows[0]) throw new FlowError(404, 'No such posted invoice.');
      return r.rows[0].id;
    }).catch((e: unknown) => {
      if (e instanceof Error && /interest_claim_period/.test(e.message)) throw new FlowError(409, 'The invoice was not paid late: there is no interest to claim.');
      if (e instanceof Error && /interest_claim_open_once/.test(e.message)) throw new FlowError(409, 'This invoice already has an interest claim waiting.');
      return rethrowDb(e);
    });
    return reply.code(201).send({ id });
  });
  const claim = stepsOf(app, '/interest-claims');
  claim('approve', 'owner', (db, id, request, reason) => must(db, `UPDATE erp.interest_claim SET status = 'approved', status_note = $2, decided_by = $3 WHERE id = $1 AND status = 'claimed'`, [id, reason || null, me(request)], 'Only a worked-out claim is approved.'));
  claim('waive', 'owner', (db, id, request, reason) => must(db, `UPDATE erp.interest_claim SET status = 'waived', status_note = $2, decided_by = $3 WHERE id = $1 AND status IN ('claimed', 'approved')`, [id, reason, me(request)], 'This claim is already closed.'), 'waiving the interest');
  claim('settle', 'money.receipt.create', (db, id, _r, reason) => must(db, `UPDATE erp.interest_claim SET status = 'settled', status_note = $2 WHERE id = $1 AND status = 'approved'`, [id, reason], 'An interest claim is approved before it is settled.'), 'settling the claim');
  app.get<{ Params: { id: number } }>('/interest-claims/:id/working.pdf', { config: { permission: READ_RECEIPTS }, schema: { params: idParams } }, async (request, reply) => {
    const k = (await app.db.query(
      `SELECT i.number AS invoice, to_char(i.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate", to_char(k.from_date, 'YYYY-MM-DD') AS "fromDate", to_char(k.to_date, 'YYYY-MM-DD') AS "toDate",
              k.days, k.rate_pct::text AS rate, k.principal::text AS principal, k.amount::text AS amount, c.legal_name AS customer, c.gstin, to_char(k.entered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS made
         FROM erp.interest_claim k JOIN erp.sales_invoice i ON i.id = k.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id WHERE k.id = $1`, [request.params.id])).rows[0];
    if (!k) throw new FlowError(404, 'No such interest claim.');
    const pdf = await documentPdf(app.db, {
      title: 'Interest on late payment', number: `${pdfDay(k.fromDate)} to ${pdfDay(k.toDate)}`, date: k.made, party: [k.customer, ...(k.gstin ? [`GSTIN ${k.gstin}`] : [])], sign: true,
      columns: [{ label: 'Invoice', w: 80 }, { label: 'Invoice date', w: 70 }, { label: 'Due date', w: 70 }, { label: 'Paid / to', w: 70 }, { label: 'Days late', w: 50, right: true },
                { label: 'Rate % a year', w: 55, right: true }, { label: 'Amount due', w: 60, right: true }, { label: 'Interest', w: 60, right: true }],
      rows: [[k.invoice, pdfDay(k.invoiceDate), pdfDay(k.dueDate), pdfDay(k.toDate), String(k.days), k.rate, rupeeText(k.principal), rupeeText(k.amount)]],
      totals: [['Interest', rupeeText(k.amount)]],
      notes: ['Interest = amount due × rate × days late ÷ 365. If you agree, we will raise a debit note for the interest.'],
    });
    return sendPdf(reply, `interest-${k.invoice}`, pdf);
  });

  // M12: a write-off journal; above the limit it waits for the Owner.
  app.post<{ Body: Body }>('/writeoffs', { config: { permission: 'money.receipt.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const v = [idField(request.body.invoiceId, 'invoice', errors, 'invoiceId', true), rupeesField(request.body.amount, 'amount', errors, 'amount', true),
      oneOf(request.body.kind, ['bank_charges', 'cash_discount', 'round_off', 'other'] as const, 'kind', errors, 'kind', true), textField(request.body.reason, 300, 'reason', errors, 'reason', true)];
    throwIfAny(errors);
    const out = await withActor(app.db, actorOf(request, v[3] as string), async (db) => (await db.query<{ id: number; status: string }>(
      `INSERT INTO erp.money_writeoff (company_id, invoice_id, amount, kind, reason, entered_by) VALUES ($1, $2, $3::numeric, $4, $5, $6) RETURNING id::int AS id, status`,
      [await companyId(db), ...v, me(request)])).rows[0]!).catch(rethrowDb);
    return reply.code(201).send(out);
  });
  const wo = stepsOf(app, '/writeoffs');
  wo('approve', 'owner', (db, id, request, reason) => must(db, `UPDATE erp.money_writeoff SET status = 'posted', decided_by = $2, decided_at = now(), decide_note = $3 WHERE id = $1 AND status = 'pending'`, [id, me(request), reason || null], 'Only a waiting write-off is approved.'));
  wo('refuse', 'owner', (db, id, request, reason) => must(db, `UPDATE erp.money_writeoff SET status = 'refused', decided_by = $2, decided_at = now(), decide_note = $3 WHERE id = $1 AND status = 'pending'`, [id, me(request), reason], 'Only a waiting write-off is refused.'), 'refusing the write-off');
}
