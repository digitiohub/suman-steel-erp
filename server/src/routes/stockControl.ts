// Phase 5b — stock control (SK01–SK07): adjustments and corrections, physical counts, rack moves and the stock reports.
// Migration 029 holds the rules. Weights travel as text.
//
//   stock.adjust.enter     enter an adjustment or a correction (below the limit it goes through, the Owner hears)
//   stock.adjust.approve   approve or refuse one above the limit (Owner)
//   stock.rack.manage      move a bar to another rack; start, tick and submit a physical count
//   Owner                  approve a physical count: it writes the differences

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, notFound } from '../purchase/lines.js';
import { anyObject, idField, idParams, kgField, must, oneOf, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { placeWord } from '../stock/rules.js';
import { may } from './customers.js';

const READ = 'stock.view';
const KIND_WORDS: Record<string, string> = { write_off: 'Write-off', loss: 'Weight loss', gain: 'Weight gain', correction: 'Correction', convert: 'Converted to another product' };
const ADJ_WORDS: Record<string, string> = { posted: 'Done', pending: 'Waiting for the Owner', refused: 'Refused' };
const COUNT_WORDS: Record<string, string> = { open: 'Being counted', submitted: 'Waiting for the Owner', approved: 'Approved', cancelled: 'Cancelled' };

export function registerStockControlRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;

  // ---------- adjustments (SK01, SK07) ----------
  registerList(app, {
    path: '/stock-adjustments', permission: READ, key: 'adjustments', order: 'a.id DESC', file: 'stock-adjustments',
    from: `erp.stock_adjustment a JOIN erp.stock_piece sp ON sp.id = a.piece_id JOIN erp.app_user u ON u.id = a.entered_by`,
    columns: `a.id::int AS id, a.status, a.kind, sp.number AS bar, erp.product_label(sp.product_id) AS product, a.location, a.pieces, a.weight_kg::text AS "weightKg",
              trim_scale(a.new_length_mm)::text AS "newLengthMm", a.value::text AS value, a.reason, u.full_name AS "enteredBy", to_char(a.entered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "enteredOn",
              a.decision_note AS "decisionNote", a.entered_by::int AS "enteredById"`,
    search: ['sp.number', 'a.reason'],
    statuses: { pending: `a.status = 'pending'`, posted: `a.status = 'posted'`, refused: `a.status = 'refused'` },
    excel: [['Bar', 'bar'], ['Product', 'product'], ['Kind', 'kindLabel'], ['Kg', 'weightKg'], ['Value (₹)', 'value'], ['Reason', 'reason'], ['Status', 'statusLabel'], ['Entered by', 'enteredBy'], ['On', 'enteredOn']],
    finish: (rows, request) => rows.map((r) => ({ ...r, kindLabel: KIND_WORDS[r.kind as string], statusLabel: ADJ_WORDS[r.status as string], locationLabel: placeWord(r.location as string),
      value: may(request, 'cost.view') ? r.value : null, mayDecide: r.status === 'pending' && may(request, 'stock.adjust.approve') && r.enteredById !== me(request) })),
    extra: (request) => ({ may: { enter: may(request, 'stock.adjust.enter'), move: may(request, 'stock.rack.manage') || may(request, 'stock.adjust.enter') } }),
  });

  /** A bar by its number, as the adjustment, move and count screens look it up. */
  app.get<{ Querystring: { number?: string } }>('/stock-control/bar', { config: { permission: READ } }, async (request) => {
    const n = clean(request.query.number);
    const r = await app.db.query(
      `SELECT sp.id::int AS id, sp.number, erp.product_label(sp.product_id) AS product, trim_scale(erp.piece_length(sp.id))::text AS "lengthMm",
              coalesce((SELECT jsonb_agg(jsonb_build_object('location', b.location, 'pieces', b.pieces, 'weightKg', b.weight_kg::text, 'rack', r.code)) FROM erp.stock_balance b JOIN erp.rack r ON r.id = b.rack_id WHERE b.piece_id = sp.id AND b.pieces > 0), '[]') AS places,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'label', erp.product_label(o.id)) ORDER BY o.dia_mm, o.id) FROM erp.product o
                         WHERE o.grade_id = (SELECT grade_id FROM erp.product WHERE id = sp.product_id) AND o.id <> sp.product_id AND o.is_active), '[]') AS "convertTo"
         FROM erp.stock_piece sp WHERE sp.number = $1`, [n]);
    if (!r.rows[0]) throw new FlowError(404, `There is no bar numbered ${n}.`);
    return { bar: r.rows[0], racks: (await app.db.query(`SELECT id::int AS id, code, name FROM erp.rack WHERE is_active ORDER BY code`)).rows };
  });

  app.post<{ Body: Body }>('/stock-adjustments', { config: { permission: 'stock.adjust.enter' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const pieceId = idField(b.pieceId, 'bar', errors, 'pieceId', true);
    const kind = oneOf(b.kind, ['write_off', 'loss', 'gain', 'correction', 'convert'] as const, 'kind', errors, 'kind', true);
    const newProductId = idField(b.newProductId, 'product it really is', errors, 'newProductId', kind === 'convert');
    const newKg = kind === 'convert' ? kgField(b.newWeightKg, 'weight now', errors, 'newWeightKg') : null;
    const location = oneOf(b.location, ['main', 'qc_hold', 'samples', 'rejected', 'returned_qc'] as const, 'place', errors, 'location') ?? 'main';
    const whole = b.wholeBar === true && kind === 'write_off';
    const kg = kind === 'convert' ? null : kgField(b.weightKg, 'kilograms', errors, 'weightKg', kind !== 'correction' && !whole);
    const newLength = rupeesField(b.newLengthMm, 'length measured', errors, 'newLengthMm', kind === 'correction');
    const reason = textField(b.reason, 300, 'reason', errors, 'reason', true);
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request, reason), async (db) => {
      const have = (await db.query<{ pieces: number; kg: string }>(`SELECT pieces, weight_kg::text AS kg FROM erp.stock_balance WHERE piece_id = $1 AND location = $2`, [pieceId, location])).rows[0];
      if (!have && kind !== 'gain') throw new FlowError(409, `This bar is not in ${placeWord(location)}.`);
      // A write-off of the whole bar takes all of it out; otherwise only the kg (a part of it, or a correction).
      const pieces = whole ? -have!.pieces : 0;
      // SK07 case 2: a conversion records the difference between the weight now and what the bar had.
      const weight = newKg !== null ? (await db.query<{ d: string }>('SELECT ($1::numeric - $2::numeric)::text AS d', [newKg, have!.kg])).rows[0]!.d
        : whole ? `-${have!.kg}` : kg === null ? '0' : kind === 'gain' ? kg : `-${kg}`;
      return (await db.query<{ id: number }>(
        `INSERT INTO erp.stock_adjustment (company_id, piece_id, kind, location, pieces, weight_kg, new_length_mm, reason, status, entered_by, old_product_id, new_product_id)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, 'pending', $9, CASE WHEN $10::bigint IS NOT NULL THEN (SELECT product_id FROM erp.stock_piece WHERE id = $2) END, $10) RETURNING id::int AS id`,
        [await companyId(db), pieceId, kind, location, pieces, weight, newLength, reason, me(request), newProductId])).rows[0]!.id;
    }).catch(rethrowDb);
    const status = (await app.db.query<{ status: string }>('SELECT status FROM erp.stock_adjustment WHERE id = $1', [id])).rows[0]!.status;
    return reply.code(201).send({ id, status, statusLabel: ADJ_WORDS[status] });
  });

  const astep = stepsOf(app, '/stock-adjustments');
  astep('approve', 'stock.adjust.approve', async (db, id) => {
    await must(db, `UPDATE erp.stock_adjustment SET status = 'posted' WHERE id = $1 AND status = 'pending'`, [id], 'Only a waiting adjustment is approved.');
  });
  astep('refuse', 'stock.adjust.approve', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.stock_adjustment SET status = 'refused', decision_note = $2 WHERE id = $1 AND status = 'pending'`, [id, reason], 'Only a waiting adjustment is refused.');
  }, 'refusing it');

  // ---------- rack moves (SK03) ----------
  app.post<{ Body: Body }>('/rack-moves', { config: { permission: 'any:stock.rack.manage|stock.adjust.enter' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const pieceId = idField(request.body.pieceId, 'bar', errors, 'pieceId', true);
    const rackId = idField(request.body.rackId, 'rack', errors, 'rackId', true);
    const reason = textField(request.body.reason, 200, 'reason', errors, 'reason');
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request, reason), async (db) => (await db.query<{ id: number }>('SELECT erp.rack_move_do($1, $2, $3, $4)::int AS id', [pieceId, rackId, reason, me(request)])).rows[0]!.id).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  app.get('/rack-moves', { config: { permission: READ } }, async () => ({
    moves: (await app.db.query(
      `SELECT m.id::int AS id, sp.number AS bar, f.code AS "from", t.code AS "to", m.reason, u.full_name AS "movedBy", to_char(m.moved_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "movedAt"
         FROM erp.rack_move m JOIN erp.stock_piece sp ON sp.id = m.piece_id LEFT JOIN erp.rack f ON f.id = m.from_rack JOIN erp.rack t ON t.id = m.to_rack JOIN erp.app_user u ON u.id = m.moved_by
        ORDER BY m.id DESC LIMIT 200`)).rows,
  }));

  // ---------- physical count (SK02) ----------
  registerList(app, {
    path: '/stock-counts', permission: READ, key: 'counts', order: 'c.id DESC', file: 'stock-counts',
    from: `erp.stock_count c LEFT JOIN erp.rack r ON r.id = c.rack_id JOIN erp.app_user u ON u.id = c.created_by`,
    columns: `c.id::int AS id, c.status, coalesce(r.code || ' ' || r.name, 'Every rack') AS rack, u.full_name AS "startedBy", to_char(c.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "startedOn",
              (SELECT count(*)::int FROM erp.stock_count_line l WHERE l.count_id = c.id) AS bars,
              (SELECT count(*)::int FROM erp.stock_count_line l WHERE l.count_id = c.id AND (NOT l.found OR l.counted_kg <> l.expected_kg)) AS differences`,
    search: ['r.code', 'r.name'],
    statuses: { open: `c.status = 'open'`, submitted: `c.status = 'submitted'`, approved: `c.status = 'approved'` },
    excel: [['Count', 'id'], ['Rack', 'rack'], ['Status', 'statusLabel'], ['Bars', 'bars'], ['Differences', 'differences'], ['Started', 'startedOn'], ['By', 'startedBy']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: COUNT_WORDS[r.status as string] })),
    extra: (request) => ({ may: { start: may(request, 'stock.rack.manage') || may(request, 'stock.adjust.enter') } }),
  });
  app.post<{ Body: Body }>('/stock-counts', { config: { permission: 'any:stock.rack.manage|stock.adjust.enter' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const rackId = idField(request.body.rackId, 'rack', errors, 'rackId');
    const note = textField(request.body.note, 300, 'note', errors, 'note');
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ id: number }>('SELECT erp.stock_count_start($1, $2, $3)::int AS id', [rackId, note, me(request)])).rows[0]!.id).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  app.get<{ Params: { id: number } }>('/stock-counts/:id', { config: { permission: READ }, schema: { params: idParams } }, async (request) => {
    const head = (await app.db.query(
      `SELECT c.id::int AS id, c.status, coalesce(r.code || ' ' || r.name, 'Every rack') AS rack, c.note, c.status_reason AS "statusReason", u.full_name AS "startedBy", au.full_name AS "approvedBy"
         FROM erp.stock_count c LEFT JOIN erp.rack r ON r.id = c.rack_id JOIN erp.app_user u ON u.id = c.created_by LEFT JOIN erp.app_user au ON au.id = c.approved_by WHERE c.id = $1`, [request.params.id])).rows[0];
    if (!head) throw notFound('count');
    const lines = (await app.db.query(
      `SELECT l.id::int AS id, sp.number AS bar, erp.product_label(sp.product_id) AS product, l.location, l.expected_pieces AS "expectedPieces", l.expected_kg::text AS "expectedKg", l.found,
              l.counted_kg::text AS "countedKg", l.note FROM erp.stock_count_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id WHERE l.count_id = $1 ORDER BY sp.number`, [request.params.id])).rows;
    const counter = may(request, 'stock.rack.manage') || may(request, 'stock.adjust.enter');
    return { count: { ...head, statusLabel: COUNT_WORDS[head.status] }, lines: lines.map((l) => ({ ...l, locationLabel: placeWord(l.location as string) })),
      may: { tick: head.status === 'open' && counter, submit: head.status === 'open' && counter, reopen: head.status === 'submitted' && counter, approve: head.status === 'submitted' && request.user!.isOwner,
             cancel: (head.status === 'open' || head.status === 'submitted') && counter } };
  });
  app.put<{ Params: { id: number }; Body: Body }>('/stock-counts/:id/lines', { config: { permission: 'any:stock.rack.manage|stock.adjust.enter' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const errors: Errors = {};
    const rows = (Array.isArray(request.body.lines) ? (request.body.lines as Body[]) : []).slice(0, 2000).map((l, i) => ({
      id: idOf(l.id), found: l.found === true ? true : l.found === false ? false : null,
      countedKg: kgField(l.countedKg, `counted kg of row ${i + 1}`, errors, `lines.${i}.countedKg`), note: textField(l.note, 200, `note of row ${i + 1}`, errors, `lines.${i}.note`),
    }));
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      for (const r of rows) {
        await db.query(`UPDATE erp.stock_count_line SET found = $3, counted_kg = $4::numeric, note = $5 WHERE id = $1 AND count_id = $2`, [r.id, request.params.id, r.found, r.found ? r.countedKg : null, r.note]);
      }
    }).catch(rethrowDb);
    return { ok: true };
  });
  const cstep = stepsOf(app, '/stock-counts');
  cstep('submit', 'any:stock.rack.manage|stock.adjust.enter', async (db, id, request) => {
    await must(db, `UPDATE erp.stock_count SET status = 'submitted', submitted_by = $2 WHERE id = $1 AND status = 'open'`, [id, me(request)], 'Only an open count is submitted.');
  });
  cstep('reopen', 'any:stock.rack.manage|stock.adjust.enter', async (db, id) => {
    await must(db, `UPDATE erp.stock_count SET status = 'open' WHERE id = $1 AND status = 'submitted'`, [id], 'Only a submitted count is opened again.');
  });
  cstep('approve', 'owner', async (db, id, request) => ({ adjustments: (await db.query<{ n: number }>('SELECT erp.stock_count_approve($1, $2) AS n', [id, me(request)])).rows[0]!.n }));
  cstep('cancel', 'any:stock.rack.manage|stock.adjust.enter', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.stock_count SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status IN ('open', 'submitted')`, [id, reason], 'This count is already approved or cancelled.');
  }, 'cancelling the count');

  // ---------- scrap stock by family (RM05) ----------
  app.get('/scrap', { config: { permission: READ } }, async (request) => {
    const money = may(request, 'cost.view');
    const [families, moves, hsn] = await Promise.all([
      app.db.query(`SELECT s.code, s.name, CASE WHEN $1 THEN s.rate_per_kg::text END AS rate, s.kg::text AS kg, CASE WHEN $1 THEN s.value::text END AS value, f.hsn_id::int AS "hsnId", h.code AS hsn
                      FROM erp.scrap_stock s JOIN erp.scrap_family f ON f.code = s.code LEFT JOIN erp.hsn_code h ON h.id = f.hsn_id ORDER BY s.sort_order`, [money]),
      app.db.query(`SELECT m.id::int AS id, f.name AS family, m.kg::text AS kg, to_char(m.on_date, 'YYYY-MM-DD') AS "onDate", coalesce(m.note, CASE WHEN m.cutting_job_id IS NOT NULL THEN 'From cut ' || m.cutting_job_id
                             WHEN m.complaint_return_id IS NOT NULL THEN 'Scrapped after a complaint' END) AS note, u.full_name AS "by"
                      FROM erp.scrap_movement m JOIN erp.scrap_family f ON f.code = m.family LEFT JOIN erp.app_user u ON u.id = m.recorded_by ORDER BY m.id DESC LIMIT 100`),
      app.db.query(`SELECT id::int AS id, code FROM erp.hsn_code WHERE kind = 'HSN' AND status = 'verified' ORDER BY code`),
    ]);
    return { families: families.rows, movements: moves.rows, hsnCodes: hsn.rows, may: { sell: may(request, 'sales.delivery.create'), weigh: may(request, 'stock.rack.manage') || may(request, 'stock.adjust.enter'), rates: may(request, 'company.settings') } };
  });
  app.post<{ Body: Body }>('/scrap/movements', { config: { permission: 'any:stock.rack.manage|stock.adjust.enter' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const family = typeof request.body.family === 'string' && /^[A-Z_]{2,20}$/.test(request.body.family) ? request.body.family : null;
    if (!family) errors.family = 'Choose the scrap family.';
    const kg = kgField(request.body.kg, 'kilograms', errors, 'kg', true);
    const out = request.body.direction === 'out';
    const note = textField(request.body.note, 300, 'note', errors, 'note', true);
    throwIfAny(errors);
    await withActor(app.db, actorOf(request, note), (db) => db.query(`INSERT INTO erp.scrap_movement (family, kg, on_date, note, recorded_by) VALUES ($1, $2::numeric, erp.today_ist(), $3, $4)`,
      [family, out ? `-${kg}` : kg, note, me(request)])).catch(rethrowDb);
    return reply.code(201).send({ ok: true });
  });
  app.put<{ Params: { code: string }; Body: Body }>('/scrap/families/:code', { config: { permission: 'company.settings' }, schema: { body: anyObject } }, async (request) => {
    const errors: Errors = {};
    const rate = rupeesField(request.body.rate, 'rate per kg', errors, 'rate', true);
    const hsn = idField(request.body.hsnId, 'HSN code', errors, 'hsnId');   // [PENDING RM06-CA]: without it no scrap of this family is sold
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => must(db, `UPDATE erp.scrap_family SET rate_per_kg = $2::numeric, hsn_id = $3 WHERE code = $1`, [request.params.code, rate, hsn], 'No such scrap family.')).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- stock reports (SK05, SK06) ----------
  registerList(app, {
    path: '/stock-report', permission: READ, key: 'rows', order: 'r.grade, r.shape_code, r.product, r.number', file: 'stock-report',
    from: `erp.stock_report r JOIN erp.rack k ON k.id = r.rack_id`,
    columns: `r.piece_id::int AS id, r.number AS bar, r.product, r.grade, r.shape_code AS shape, r.location, k.code AS rack, r.pieces, r.weight_kg::text AS "weightKg", trim_scale(r.length_mm)::text AS "lengthMm",
              r.source, to_char(r.received_on, 'YYYY-MM-DD') AS "receivedOn", r.age_days AS "ageDays", to_char(r.last_moved, 'YYYY-MM-DD') AS "lastMoved", r.value::text AS value`,
    search: ['r.number', 'r.product', 'r.grade'],
    statuses: {
      main: `r.location = 'main'`, held: `r.location IN ('qc_hold', 'rejected')`, remnants: `r.source = 'remnant'`,
      slow: `erp.today_ist() - r.last_moved >= (SELECT slow_moving_days FROM erp.stock_settings ORDER BY company_id LIMIT 1)`,
      old: `r.age_days > 180`,
    },
    excel: [['Bar', 'bar'], ['Product', 'product'], ['Grade', 'grade'], ['Shape', 'shape'], ['Place', 'locationLabel'], ['Rack', 'rack'], ['Pieces', 'pieces'], ['Kg', 'weightKg'], ['Length (mm)', 'lengthMm'],
            ['Received', 'receivedOn'], ['Age (days)', 'ageDays'], ['Last moved', 'lastMoved'], ['Value (₹)', 'value']],
    finish: (rows, request) => rows.map((r) => ({ ...r, locationLabel: placeWord(r.location as string), value: may(request, 'cost.view') ? r.value : null })),
    extra: async (request) => ({
      totals: may(request, 'cost.view')
        ? (await app.db.query(`SELECT count(*)::int AS bars, coalesce(sum(weight_kg), 0)::text AS kg, coalesce(sum(value), 0)::text AS value FROM erp.stock_report WHERE location = 'main'`)).rows[0]
        : (await app.db.query(`SELECT count(*)::int AS bars, coalesce(sum(weight_kg), 0)::text AS kg FROM erp.stock_report WHERE location = 'main'`)).rows[0],
    }),
  });
}
