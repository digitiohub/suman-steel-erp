// Phase 5 — branches and branch transfers (BT01–BT08). Migration 043 holds the rules. [PENDING BT06] a missing bar is marked
// and the Owner hears at once; the complaint register is for customers, so it has no complaint number of its own.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { clean, gstinProblem, normaliseGstin } from '../parties/rules.js';
import { stateCodes } from '../parties/common.js';
import { idOf, notFound } from '../purchase/lines.js';
import { rupeeText } from '../purchase/pdf.js';
import { alertOwner, anyObject, dateField, idField, idParams, must, registerList, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/documentPdf.js';
import { may } from './customers.js';

export const READ_BRANCHES = 'any:stock.view|sales.delivery.create|purchase.receive|stock.rack.manage|company.settings';
export const READ_TRANSFERS = 'any:sales.delivery.create|stock.view|report.view';
const WORDS: Record<string, string> = { draft: 'Draft — bars reserved', in_transit: 'On the way', received: 'Received', cancelled: 'Cancelled' };
const SHORT = `EXISTS (SELECT 1 FROM erp.branch_transfer_line l WHERE l.transfer_id = t.id AND l.missing AND l.received_at IS NULL)`;

export function registerBranchRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;

  // ---------- branches (BT01) ----------
  app.get('/branches', { config: { permission: READ_BRANCHES } }, async (request) => ({
    branches: (await app.db.query(
      `SELECT b.id::int AS id, b.name, b.address, b.gstin, b.state_code AS "stateCode", s.name AS state, b.is_main AS "isMain", b.is_active AS "isActive", b.status_reason AS "statusReason",
              (SELECT count(*)::int FROM erp.rack r WHERE r.branch_id = b.id AND r.is_active) AS racks
         FROM erp.branch b JOIN erp.gst_state s ON s.code = b.state_code ORDER BY b.is_main DESC, b.is_active DESC, b.name`)).rows,
    may: { manage: may(request, 'company.settings') },
  }));
  async function checkBranch(b: Body): Promise<[string, string, string]> {
    const errors: Errors = {};
    const name = textField(b.name, 80, 'name of the branch', errors, 'name', true);
    const address = textField(b.address, 300, 'address', errors, 'address', true);
    const gstin = normaliseGstin(clean(b.gstin));
    const wrong = gstin ? gstinProblem(gstin, await stateCodes(app.db)) : 'Enter the GSTIN the branch works under; it is the company’s own when it has none of its own.';
    if (wrong) errors.gstin = wrong;
    throwIfAny(errors);
    return [name!, address!, gstin];
  }
  app.post<{ Body: Body }>('/branches', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request, reply) => {
    const v = await checkBranch(request.body);
    const id = await withActor(app.db, actorOf(request), async (db) =>
      (await db.query<{ id: number }>(`INSERT INTO erp.branch (company_id, name, address, gstin, state_code) VALUES ($1, $2, $3, $4, left($4, 2)) RETURNING id::int AS id`, [await companyId(db), ...v])).rows[0]!.id).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  app.put<{ Params: { id: number }; Body: Body }>('/branches/:id', { config: { permission: 'company.settings' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const v = await checkBranch(request.body);
    await withActor(app.db, actorOf(request), (db) => must(db, `UPDATE erp.branch SET name = $2, address = $3, gstin = $4, state_code = left($4, 2) WHERE id = $1`, [request.params.id, ...v], 'There is no such branch.')).catch(rethrowDb);
    return { ok: true };
  });
  const bstep = stepsOf(app, '/branches');
  bstep('deactivate', 'company.settings', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.branch SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active AND NOT is_main AND NOT EXISTS (SELECT 1 FROM erp.stock_balance s JOIN erp.rack r ON r.id = s.rack_id WHERE r.branch_id = $1)`,
      [id, reason], 'The main godown stays active, and a branch with stock on its racks is not closed: transfer the stock first.');
  }, 'closing the branch');
  bstep('reactivate', 'company.settings', async (db, id) => {
    await must(db, `UPDATE erp.branch SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active`, [id], 'This branch is already active.');
  });

  // ---------- transfers ----------
  registerList(app, {
    path: '/branch-transfers', permission: READ_TRANSFERS, key: 'transfers', order: 't.id DESC', file: 'branch-transfers',
    from: `erp.branch_transfer t JOIN erp.branch f ON f.id = t.from_branch JOIN erp.branch b ON b.id = t.to_branch`,
    columns: `t.id::int AS id, t.number, t.status, f.name AS "fromBranch", b.name AS "toBranch", to_char(t.dispatched_on, 'YYYY-MM-DD') AS "dispatchedOn", to_char(t.expected_on, 'YYYY-MM-DD') AS "expectedOn", t.vehicle_no AS "vehicleNo",
              t.eway_bill_no AS "ewayBillNo", to_char(t.eway_valid_to, 'YYYY-MM-DD') AS "ewayValidTo", (SELECT count(*)::int FROM erp.branch_transfer_line WHERE transfer_id = t.id) AS bars,
              (SELECT count(*)::int FROM erp.branch_transfer_line WHERE transfer_id = t.id AND received_at IS NULL AND t.status = 'in_transit') AS "toReceive", (SELECT sum(weight_kg)::text FROM erp.branch_transfer_line WHERE transfer_id = t.id) AS "weightKg",
              t.status = 'in_transit' AND t.expected_on < erp.today_ist() AS late, ${SHORT} AS short, t.status = 'in_transit' AND t.eway_valid_to <= erp.today_ist() + 1 AS "ewayExpiring"`,
    search: ['t.number', 'f.name', 'b.name', 't.vehicle_no'],
    // BT08: on the way, delayed, shortages, e-way bill running out.
    statuses: { draft: `t.status = 'draft'`, in_transit: `t.status = 'in_transit'`, received: `t.status = 'received'`, cancelled: `t.status = 'cancelled'`,
      delayed: `t.status = 'in_transit' AND t.expected_on < erp.today_ist()`, short: SHORT, eway: `t.status = 'in_transit' AND t.eway_valid_to <= erp.today_ist() + 1` },
    date: 't.dispatched_on',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['From', 'fromBranch'], ['To', 'toBranch'], ['Sent on', 'dispatchedOn'], ['Expected', 'expectedOn'], ['Bars', 'bars'], ['Still to receive', 'toReceive'], ['Kg', 'weightKg'], ['Late', 'late'], ['Short', 'short'], ['Vehicle', 'vehicleNo'], ['e-Way bill', 'ewayBillNo'], ['Valid to', 'ewayValidTo']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'sales.delivery.create') } }),
  });
  /** BT05: the bars that may go: free in Main stock of the sending branch. */
  app.get<{ Querystring: { branchId?: string; q?: string; transferId?: string } }>('/branch-transfers/bars', { config: { permission: 'sales.delivery.create' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT sp.id::int AS id, sp.number, erp.product_label(sp.product_id) AS product, trim_scale(sp.length_mm)::text AS "lengthMm", b.weight_kg::text AS "weightKg", r.code AS rack
         FROM erp.stock_balance b JOIN erp.stock_piece sp ON sp.id = b.piece_id JOIN erp.rack r ON r.id = b.rack_id
        WHERE b.location = 'main' AND b.pieces > 0 AND r.branch_id = $1 AND ($2 = '' OR sp.number ILIKE '%' || $2 || '%' OR erp.product_label(sp.product_id) ILIKE '%' || $2 || '%') AND NOT erp.piece_kept_elsewhere(sp.id, NULL)
          AND (erp.piece_free(sp.id) OR EXISTS (SELECT 1 FROM erp.branch_transfer_line l WHERE l.piece_id = sp.id AND l.transfer_id = $3)) ORDER BY sp.number LIMIT 200`,
      [idOf(request.query.branchId), clean(request.query.q).slice(0, 60), idOf(request.query.transferId)]);
    return { bars: rows };
  });

  async function body(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT t.id::int AS id, t.number, t.status, t.from_branch::int AS "fromBranchId", f.name AS "fromBranch", f.address AS "fromAddress", f.gstin, t.to_branch::int AS "toBranchId", b.name AS "toBranch", b.address AS "toAddress",
              to_char(t.expected_on, 'YYYY-MM-DD') AS "expectedOn", to_char(t.dispatched_on, 'YYYY-MM-DD') AS "dispatchedOn", t.transporter_id::int AS "transporterId", v.legal_name AS transporter, t.vehicle_no AS "vehicleNo",
              t.eway_bill_no AS "ewayBillNo", to_char(t.eway_valid_to, 'YYYY-MM-DD') AS "ewayValidTo", t.note, t.status_reason AS "statusReason", cu.full_name AS "madeBy", du.full_name AS "dispatchedBy",
              erp.branch_transfer_value(t.id)::text AS value, erp.branch_transfer_problems(t.id) AS problems, t.status = 'in_transit' AND t.expected_on < erp.today_ist() AS late
         FROM erp.branch_transfer t JOIN erp.branch f ON f.id = t.from_branch JOIN erp.branch b ON b.id = t.to_branch LEFT JOIN erp.vendor v ON v.id = t.transporter_id JOIN erp.app_user cu ON cu.id = t.created_by
         LEFT JOIN erp.app_user du ON du.id = t.dispatched_by WHERE t.id = $1`, [id])).rows[0];
    if (!head) throw notFound('transfer');
    const lines = (await app.db.query(
      `SELECT l.id::int AS id, l.piece_id::int AS "pieceId", sp.number, erp.product_label(sp.product_id) AS product, sp.heat_no AS "heatNo", trim_scale(sp.length_mm)::text AS "lengthMm", coalesce(l.pieces, sb.pieces)::int AS pieces,
              coalesce(l.weight_kg, sb.weight_kg)::text AS "weightKg", l.value::text AS value, fr.code AS "fromRack", tr.code AS "toRack", ru.full_name AS "receivedBy", l.missing, l.missing_note AS "missingNote"
         FROM erp.branch_transfer_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id LEFT JOIN erp.stock_balance sb ON sb.piece_id = sp.id AND sb.location = 'main' LEFT JOIN erp.rack fr ON fr.id = l.from_rack
         LEFT JOIN erp.rack tr ON tr.id = l.to_rack LEFT JOIN erp.app_user ru ON ru.id = l.received_by WHERE l.transfer_id = $1 ORDER BY l.id`, [id])).rows;
    const racks = head.status === 'in_transit' ? (await app.db.query(`SELECT id::int AS id, code FROM erp.rack WHERE branch_id = $1 AND is_active ORDER BY code`, [head.toBranchId])).rows : [];
    const go = may(request, 'sales.delivery.create');
    // RP10: the material value is a cost. Bars with no rate yet have no value to show.
    const money = may(request, 'cost.view');
    return { transfer: { ...head, value: money && head.value !== '0.00' ? head.value : null, statusLabel: WORDS[head.status] }, lines: lines.map((l) => ({ ...l, value: money ? l.value : null })), racks,
      may: { edit: head.status === 'draft' && go, dispatch: head.status === 'draft' && go, cancel: head.status === 'draft' && go, receive: head.status === 'in_transit' && may(request, 'purchase.receive'), transport: head.status === 'in_transit' && go, print: head.status === 'in_transit' || head.status === 'received' } };
  }
  app.get<{ Params: { id: number } }>('/branch-transfers/:id', { config: { permission: READ_TRANSFERS }, schema: { params: idParams } }, async (request) => body(request.params.id, request));

  function transport(b: Body, errors: Errors): unknown[] {
    const eway = textField(b.ewayBillNo, 12, 'e-way bill number', errors, 'ewayBillNo');
    if (eway && !/^\d{12}$/.test(eway)) errors.ewayBillNo = 'The e-way bill number has 12 digits.';
    return [dateField(b.expectedOn, 'day it should arrive', errors, 'expectedOn'), idField(b.transporterId, 'transporter', errors, 'transporterId'), textField(b.vehicleNo, 20, 'vehicle number', errors, 'vehicleNo'), eway,
      dateField(b.ewayValidTo, 'last day of the e-way bill', errors, 'ewayValidTo'), textField(b.note, 300, 'note', errors, 'note')];
  }
  for (const isNew of [true, false]) {
    app.route<{ Params: { id: number }; Body: Body }>({
      method: isNew ? 'POST' : 'PUT', url: isNew ? '/branch-transfers' : '/branch-transfers/:id', config: { permission: 'sales.delivery.create' }, schema: isNew ? { body: anyObject } : { params: idParams, body: anyObject },
      handler: async (request, reply) => {
        const b = request.body;
        const errors: Errors = {};
        const from = idField(b.fromBranchId, 'sending branch', errors, 'fromBranchId', true);
        const to = idField(b.toBranchId, 'receiving branch', errors, 'toBranchId', true);
        if (from && from === to) errors.toBranchId = 'Choose another branch than the sending one.';
        const values = transport(b, errors);
        const pieces = [...new Set((Array.isArray(b.pieceIds) ? b.pieceIds : []).slice(0, 300).map(idOf))];
        if (!pieces.length || pieces.includes(null)) errors.pieceIds = 'Tick at least one bar to send (BT05).';
        throwIfAny(errors);
        const id = await withActor(app.db, actorOf(request), async (db) => {
          let tid = isNew ? 0 : request.params.id;
          if (isNew) tid = (await db.query<{ id: number }>(
            `INSERT INTO erp.branch_transfer (company_id, from_branch, to_branch, expected_on, transporter_id, vehicle_no, eway_bill_no, eway_valid_to, note, created_by) VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8::date, $9, $10) RETURNING id::int AS id`,
            [await companyId(db), from, to, ...values, me(request)])).rows[0]!.id;
          else {
            await must(db, `UPDATE erp.branch_transfer SET from_branch = $2, to_branch = $3, expected_on = $4::date, transporter_id = $5, vehicle_no = $6, eway_bill_no = $7, eway_valid_to = $8::date, note = $9 WHERE id = $1 AND status = 'draft'`, [tid, from, to, ...values], 'Only a draft transfer changes its bars (BT06).');
            await db.query('DELETE FROM erp.branch_transfer_line WHERE transfer_id = $1', [tid]);
          }
          for (const p of pieces) await db.query('INSERT INTO erp.branch_transfer_line (transfer_id, piece_id) VALUES ($1, $2)', [tid, p]);
          return tid;
        }).catch(rethrowDb);
        return reply.code(isNew ? 201 : 200).send({ id });
      },
    });
  }
  const step = stepsOf(app, '/branch-transfers');
  // BT04: nobody approves; the Owner hears of each transfer.
  step('dispatch', 'sales.delivery.create', async (db, id, request) => {
    const t = (await db.query<{ number: string }>('SELECT number FROM erp.branch_transfer_dispatch($1, $2)', [id, me(request)])).rows[0]!;
    const s = (await db.query<{ f: string; b: string; n: number; kg: string }>(
      `SELECT f.name AS f, b.name AS b, count(l.id)::int AS n, sum(l.weight_kg)::text AS kg FROM erp.branch_transfer t JOIN erp.branch f ON f.id = t.from_branch JOIN erp.branch b ON b.id = t.to_branch JOIN erp.branch_transfer_line l ON l.transfer_id = t.id WHERE t.id = $1 GROUP BY 1, 2`, [id])).rows[0]!;
    await alertOwner(db, 'branch_transfer', 'branch_transfer', id, `Transfer ${t.number}: ${s.n} bar(s), ${s.kg} kg, left ${s.f} for ${s.b}.`);
    return { number: t.number };
  });
  step('cancel', 'sales.delivery.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.branch_transfer SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status IN ('draft', 'in_transit')`, [id, reason], 'This transfer is already received or cancelled.');
  }, 'cancelling the transfer');
  step('transport', 'sales.delivery.create', async (db, id, request) => {
    const errors: Errors = {};
    const values = transport(request.body ?? {}, errors);
    throwIfAny(errors);
    await must(db, `UPDATE erp.branch_transfer SET expected_on = $2::date, transporter_id = $3, vehicle_no = $4, eway_bill_no = $5, eway_valid_to = $6::date, note = $7 WHERE id = $1 AND status = 'in_transit'`, [id, ...values], 'Only a transfer on the way changes its transport details here.');
  });
  // BT06: bar by bar.
  step('receive', 'purchase.receive', async (db, id, request) => {
    const line = idOf(request.body?.lineId);
    const errors: Errors = {};
    const rack = idField(request.body?.rackId, 'rack the bar is put on', errors, 'rackId', true);
    throwIfAny(errors);
    await must(db, 'SELECT 1 FROM erp.branch_transfer_line WHERE id = $1 AND transfer_id = $2', [line, id], 'That bar is not on this transfer.');
    await db.query('SELECT erp.branch_transfer_receive($1, $2, $3)', [line, rack, me(request)]);
  });
  step('missing', 'purchase.receive', async (db, id, request) => {
    const errors: Errors = {};
    const note = textField(request.body?.note, 300, 'what is known about the missing bar', errors, 'note', true);
    throwIfAny(errors);
    const r = await must(db, `UPDATE erp.branch_transfer_line l SET missing = true, missing_note = $3 FROM erp.stock_piece sp, erp.branch_transfer t WHERE l.id = $1 AND l.transfer_id = $2 AND sp.id = l.piece_id AND t.id = l.transfer_id AND t.status = 'in_transit' AND l.received_at IS NULL RETURNING sp.number, t.number AS transfer`,
      [idOf(request.body?.lineId), id, note], 'This bar is not on the way any more.');
    await alertOwner(db, 'transfer_short', 'branch_transfer', id, `Transfer ${r.rows[0].transfer}: bar ${r.rows[0].number} did not arrive — ${note}. It stays “in transit” until it is found (BT06).`);
  });
  app.get<{ Params: { id: number } }>('/branch-transfers/:id/transfer.pdf', { config: { permission: READ_TRANSFERS }, schema: { params: idParams } }, async (request, reply) => {
    const { transfer: t, lines, may: can } = await body(request.params.id, request);
    if (!can.print) throw notFound('dispatched transfer');
    const pdf = await documentPdf(app.db, {
      title: 'Branch transfer challan', number: t.number, date: t.dispatchedOn, party: [t.toBranch, t.toAddress, `GSTIN ${t.gstin}`],
      facts: [['From', `${t.fromBranch}, ${t.fromAddress}`], ['Transporter', t.transporter], ['Vehicle', t.vehicleNo], ['e-Way bill', t.ewayBillNo ? `${t.ewayBillNo}${t.ewayValidTo ? ` (to ${pdfDay(t.ewayValidTo)})` : ''}` : null]],
      columns: [{ label: '#', w: 22 }, { label: 'Item', w: 220 }, { label: 'Bar no.', w: 100 }, { label: 'Heat', w: 70 }, { label: 'Pcs', w: 33, right: true }, { label: 'Kg', w: 70, right: true }],
      rows: lines.map((l, i) => [String(i + 1), `${l.product}${l.lengthMm ? ` × ${l.lengthMm} mm` : ''}`, l.number, l.heatNo ?? '', String(l.pieces), l.weightKg]),
      totals: t.value ? [['Value of the material', rupeeText(t.value)]] : [], notes: ['Not a sale: our own stock moved between our own godowns under the same GSTIN.'],
    });
    return sendPdf(reply, t.number, pdf);
  });
}
