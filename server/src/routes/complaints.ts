// Phase 5c — customer complaints (MC01–MC03) with returned material (K06) and the shortage complaint from delivery (L20).
// Migration 030 holds the rules. Weights and amounts travel as text.
//
//   sales.order.create | sales.delivery.create | sales.invoice.create   record, follow and close a complaint
//   qc.mark (or an Owner)                                                give the inspection decision; decide returned pieces
//   The credit note and the replacement challan are made on their own screens, from the complaint.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { idOf, notFound } from '../purchase/lines.js';
import { anyObject, dateField, idField, idParams, kgField, must, oneOf, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

export const READ_COMPLAINTS = 'any:sales.order.create|sales.delivery.create|sales.invoice.create|qc.mark|report.view';
const MANAGE = 'any:sales.order.create|sales.delivery.create|sales.invoice.create';
const WORDS: Record<string, string> = { open: 'Open — waiting for inspection', inspected: 'Inspected', closed: 'Closed', cancelled: 'Cancelled' };
const KINDS = ['quality', 'short_weight', 'wrong_size', 'wrong_grade', 'damage', 'other'] as const;
const KIND_WORDS: Record<string, string> = { quality: 'Quality', short_weight: 'Short weight or quantity', wrong_size: 'Wrong size', wrong_grade: 'Wrong grade', damage: 'Damage', other: 'Other' };

export function registerComplaintRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;
  const manager = (r: FastifyRequest) => may(r, 'sales.order.create') || may(r, 'sales.delivery.create') || may(r, 'sales.invoice.create');
  const inspector = (r: FastifyRequest) => may(r, 'qc.mark') || r.user!.isOwner;

  registerList(app, {
    path: '/complaints', permission: READ_COMPLAINTS, key: 'complaints', order: 'c.id DESC', file: 'complaints',
    from: `erp.complaint c JOIN erp.customer_site s ON s.id = c.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id
           LEFT JOIN erp.sales_invoice i ON i.id = c.invoice_id LEFT JOIN erp.delivery_challan d ON d.id = c.challan_id CROSS JOIN LATERAL erp.complaint_result(c.id) r`,
    columns: `c.id::int AS id, c.status, c.kind, c.source, cu.legal_name || ' · ' || s.plant_name AS customer, coalesce(i.number, d.number) AS against, c.description,
              to_char(c.reported_on, 'YYYY-MM-DD') AS "reportedOn", c.case_code AS "caseCode", r.net::text AS net, c.decision`,
    search: ['cu.legal_name', 'c.description', 'i.number', 'd.number'],
    statuses: { open: `c.status = 'open'`, inspected: `c.status = 'inspected'`, closed: `c.status = 'closed'`, cancelled: `c.status = 'cancelled'` },
    ids: { customerId: 's.customer_id' }, date: 'c.reported_on',
    excel: [['Complaint', 'id'], ['Status', 'statusLabel'], ['Customer', 'customer'], ['Against', 'against'], ['Kind', 'kindLabel'], ['What', 'description'], ['Reported', 'reportedOn'], ['Case', 'caseCode'], ['Profit / loss (₹)', 'net']],
    finish: (rows, request) => rows.map((r) => ({ ...r, statusLabel: WORDS[r.status as string], kindLabel: KIND_WORDS[r.kind as string], net: may(request, 'cost.view') ? r.net : null })),
    extra: (request) => ({ may: { create: manager(request) } }),
  });

  /** What a new complaint may be raised against: the customer's posted invoices with their challans. */
  app.get<{ Querystring: { siteId?: string } }>('/complaints/invoices', { config: { permission: MANAGE } }, async (request) => {
    const site = idOf(request.query.siteId);
    if (!site) return { invoices: [] };
    const { rows } = await app.db.query(
      `SELECT i.id::int AS id, i.number, to_char(i.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", i.challan_id::int AS "challanId" FROM erp.sales_invoice i
        WHERE i.customer_site_id = $1 AND i.status = 'posted' ORDER BY i.id DESC LIMIT 100`, [site]);
    return { invoices: rows };
  });

  async function body(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT c.id::int AS id, c.status, c.kind, c.source, c.customer_site_id::int AS "customerSiteId", cu.legal_name AS customer, s.plant_name AS plant,
              c.invoice_id::int AS "invoiceId", i.number AS invoice, coalesce(c.challan_id, i.challan_id)::int AS "challanId", d.number AS challan, c.description,
              to_char(c.reported_on, 'YYYY-MM-DD') AS "reportedOn", c.decision, c.inspection_note AS "inspectionNote", iu.full_name AS "inspectedBy", c.case_code AS "caseCode",
              k.title AS "caseTitle", k.steps AS "caseSteps", c.extra_cost::text AS "extraCost", c.vendor_recovery::text AS "vendorRecovery", c.root_cause AS "rootCause",
              c.status_reason AS "statusReason", u.full_name AS "madeBy", cl.full_name AS "closedBy"
         FROM erp.complaint c JOIN erp.customer_site s ON s.id = c.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id LEFT JOIN erp.sales_invoice i ON i.id = c.invoice_id
         LEFT JOIN erp.delivery_challan d ON d.id = coalesce(c.challan_id, i.challan_id) LEFT JOIN erp.complaint_case k ON k.code = c.case_code
         JOIN erp.app_user u ON u.id = c.created_by LEFT JOIN erp.app_user iu ON iu.id = c.inspected_by LEFT JOIN erp.app_user cl ON cl.id = c.closed_by WHERE c.id = $1`, [id])).rows[0];
    if (!head) throw notFound('complaint');
    const [returns, sent, notes, challans, result, cases, racks] = await Promise.all([
      app.db.query(`SELECT r.id::int AS id, sp.number AS piece, erp.product_label(sp.product_id) AS product, r.pieces, r.weight_kg::text AS "weightKg", k.code AS rack, r.outcome
                      FROM erp.complaint_return r JOIN erp.stock_piece sp ON sp.id = r.piece_id JOIN erp.rack k ON k.id = r.rack_id WHERE r.complaint_id = $1 ORDER BY r.id`, [id]),
      // the pieces the complaint's challan sent, which can come back
      app.db.query(`SELECT d.piece_id::int AS "pieceId", sp.number AS piece, erp.product_label(sp.product_id) AS product, d.pieces, d.weight_kg::text AS "weightKg"
                      FROM erp.delivery_challan_line d JOIN erp.stock_piece sp ON sp.id = d.piece_id WHERE d.challan_id = $1
                       AND NOT EXISTS (SELECT 1 FROM erp.complaint_return r WHERE r.complaint_id = $2 AND r.piece_id = d.piece_id) ORDER BY d.line_no`, [head.challanId, id]),
      app.db.query(`SELECT n.id::int AS id, n.number, n.status, (erp.credit_note_totals(n.id)).grand_total::text AS total FROM erp.sales_credit_note n WHERE n.complaint_id = $1 ORDER BY n.id`, [id]),
      app.db.query(`SELECT h.id::int AS id, h.number, h.status FROM erp.delivery_challan h WHERE h.complaint_id = $1 ORDER BY h.id`, [id]),
      app.db.query(`SELECT credit::text, replacement::text, extra::text, recovery::text, net::text FROM erp.complaint_result($1)`, [id]),
      app.db.query(`SELECT code, title, steps FROM erp.complaint_case ORDER BY sort_order`),
      app.db.query(`SELECT id::int AS id, code, name FROM erp.rack WHERE is_active ORDER BY code`),
    ]);
    const st = head.status as string;
    const live = st === 'open' || st === 'inspected';
    return {
      complaint: { ...head, statusLabel: WORDS[st], kindLabel: KIND_WORDS[head.kind as string] }, returns: returns.rows, returnable: sent.rows, creditNotes: notes.rows, challans: challans.rows,
      result: may(request, 'cost.view') ? result.rows[0] : null, cases: cases.rows, racks: racks.rows,
      may: {
        receive: live && manager(request), inspect: st === 'open' && inspector(request), decideReturn: st === 'inspected' && inspector(request),
        update: live && manager(request), creditNote: st === 'inspected' && head.decision === 'accepted' && !!head.invoiceId && may(request, 'sales.invoice.create'),
        replacement: st === 'inspected' && head.decision === 'accepted' && may(request, 'sales.delivery.create'),
        close: st === 'inspected' && manager(request), cancel: st === 'open' && manager(request),
      },
    };
  }
  app.get<{ Params: { id: number } }>('/complaints/:id', { config: { permission: READ_COMPLAINTS }, schema: { params: idParams } }, async (request) => body(request.params.id, request));

  app.post<{ Body: Body }>('/complaints', { config: { permission: MANAGE }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const values = [
      idField(b.customerSiteId, 'customer and plant', errors, 'customerSiteId', true), idField(b.invoiceId, 'invoice', errors, 'invoiceId'), idField(b.challanId, 'challan', errors, 'challanId'),
      oneOf(b.kind, KINDS, 'kind of complaint', errors, 'kind', true), textField(b.description, 1000, 'what the customer reports', errors, 'description', true),
      dateField(b.reportedOn, 'date reported', errors, 'reportedOn') ?? todayIn(app),
    ];
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ id: number }>(
      `INSERT INTO erp.complaint (company_id, customer_site_id, invoice_id, challan_id, kind, description, reported_on, created_by)
       VALUES ($1, $2, $3, coalesce($4, (SELECT challan_id FROM erp.sales_invoice WHERE id = $3)), $5, $6, $7::date, $8) RETURNING id::int AS id`,
      [await companyId(db), ...values, me(request)])).rows[0]!.id).catch(rethrowDb);
    return reply.code(201).send({ id });
  });

  // MC01: the resolution case, costs, vendor recovery and the root cause, while the complaint is live.
  app.put<{ Params: { id: number }; Body: Body }>('/complaints/:id', { config: { permission: MANAGE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: Errors = {};
    const caseCode = typeof b.caseCode === 'string' && /^C\d{1,2}$/.test(b.caseCode) ? b.caseCode : null;
    // zero is a real answer here (no extra cost, nothing recovered)
    const zeroOk = (v: unknown) => (typeof v === 'string' && /^0*(\.0*)?$/.test(v.trim()) ? null : v);
    const values = [caseCode, rupeesField(zeroOk(b.extraCost), 'extra cost', errors, 'extraCost') ?? '0', rupeesField(zeroOk(b.vendorRecovery), 'vendor recovery', errors, 'vendorRecovery') ?? '0',
      textField(b.rootCause, 500, 'root cause', errors, 'rootCause')];
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => must(db, `UPDATE erp.complaint SET case_code = $2, extra_cost = $3::numeric, vendor_recovery = $4::numeric, root_cause = $5 WHERE id = $1 AND status IN ('open', 'inspected')`,
      [request.params.id, ...values], 'A closed or cancelled complaint does not change.')).catch(rethrowDb);
    return { ok: true };
  });

  const step = stepsOf(app, '/complaints');
  // K06: a piece comes back into "Returned — QC".
  step('receive', MANAGE, async (db, id, request) => {
    const errors: Errors = {};
    const pieceId = idField(request.body?.pieceId, 'piece', errors, 'pieceId', true);
    const kg = kgField(request.body?.weightKg, 'kg received', errors, 'weightKg', true);
    const rackId = idField(request.body?.rackId, 'rack', errors, 'rackId', true);
    throwIfAny(errors);
    await db.query('SELECT erp.complaint_receive($1, $2, $3::numeric, $4, $5)', [id, pieceId, kg, rackId, me(request)]);
  });
  // MC02: the inspection's decision.
  step('inspect', 'any:qc.mark|sales.order.create', async (db, id, request) => {
    if (!inspector(request)) throw new FlowError(403, 'The inspection decision is given by quality (QC) or an Owner.');
    const decision = request.body?.decision === 'accepted' ? 'accepted' : request.body?.decision === 'rejected' ? 'rejected' : null;
    if (!decision) throw new FlowError(400, 'Choose whether the complaint is accepted or rejected.');
    const note = textField(request.body?.note, 1000, 'what the inspection found', {}, 'note');
    if (!note) throw new FlowError(400, 'Say what the inspection found.');
    await must(db, `UPDATE erp.complaint SET status = 'inspected', decision = $2, inspection_note = $3 WHERE id = $1 AND status = 'open'`, [id, decision, note], 'Only an open complaint is inspected.');
  });
  app.post<{ Params: { id: number }; Body: Body }>('/complaint-returns/:id/decide', { config: { permission: 'any:qc.mark|sales.order.create' }, schema: { params: idParams } }, async (request) => {
    const outcome = request.body?.outcome === 'to_stock' ? 'to_stock' : request.body?.outcome === 'scrap' ? 'scrap' : null;
    if (!outcome) throw new FlowError(400, 'Choose back to stock or scrap.');
    await withActor(app.db, actorOf(request), (db) => db.query('SELECT erp.complaint_return_decide($1, $2, $3)', [request.params.id, outcome, me(request)])).catch(rethrowDb);
    return { ok: true };
  });
  step('close', MANAGE, async (db, id) => {
    const c = (await db.query<{ case_code: string | null; root_cause: string | null }>('SELECT case_code, root_cause FROM erp.complaint WHERE id = $1', [id])).rows[0];
    if (!c) throw notFound('complaint');
    if (!c.case_code || !c.root_cause?.trim()) throw new FlowError(409, 'Choose how the complaint was settled (the case) and write its root cause before closing (MC01).');
    await must(db, `UPDATE erp.complaint SET status = 'closed' WHERE id = $1 AND status = 'inspected'`, [id], 'Only an inspected complaint is closed.');
  });
  step('cancel', MANAGE, async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.complaint SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'open'`, [id, reason], 'Only an open complaint is cancelled.');
  }, 'cancelling');
}
