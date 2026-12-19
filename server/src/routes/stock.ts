// Phase 3b1 — racks (Q11), the stock enquiry and register (balances from movements only), the "rate pending" report
// (N04) and opening stock (N11).
//
//   stock.rack.manage      keep the rack list (proposed: Owners, Accounts head, Stores & dispatch) [PENDING owner]
//   stock.view             see stock: pieces, lengths, kg; values only with cost.view
//   opening_stock.approve        the physical part of opening stock: enter or import it, approve it (Stores, Owners)
//   opening_stock.value.approve  the value part: the rate per kg of each item, entered and approved (Accounts head, Owners)
// Nothing is deleted: racks and batches are deactivated or cancelled with a reason; stock movements are permanent.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { exactChanges, readable } from '../humanize.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { redactMoney } from '../money/redact.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { BASIS_WORDS, idOf, needReason, notFound, type RateBasis } from '../purchase/lines.js';
import { requireReviewed } from '../review.js';
import { activeRacks, checkOpeningRow, loadStockProducts, LOCATIONS, openingMissing, openingProblems, parseRateValue, PASSING_WORDS, placeWord, saveOpeningRows, type Location, type OpeningRowInput } from '../stock/rules.js';
import { may } from './customers.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const versionBody = { type: 'object', properties: { version: { type: 'string', maxLength: 100 } } };
const MAX_OPENING_ROWS = 5000;
export const READ_RACKS = 'any:stock.view|purchase.receive|stock.rack.manage';
export const READ_OPENING = 'any:opening_stock.approve|opening_stock.value.approve';
/** How each stock movement reads on a piece's page (3b2 adds the quality check, the return to the vendor and the reversal). */
const MOVEMENT_WORDS: Record<string, string> = { receipt: 'Received', opening: 'Opening stock', qc: 'Quality check', return: 'Returned to the vendor', reversal: 'GRN reversed', cut: 'Cut', cut_piece: 'Cut from its bar', challan: 'Sent on a challan (or back from a cancelled one)' };

export function registerStockRoutes(app: FastifyInstance): void {
  // ---------- racks (Q11) ----------
  app.get<{ Querystring: { all?: string } }>(
    '/racks',
    { config: { permission: READ_RACKS }, schema: { querystring: { type: 'object', properties: { all: { type: 'string', maxLength: 5 } } } } },
    async (request) => {
      const { rows } = await app.db.query(
        `SELECT r.id::int AS id, r.code, r.name, r.area, r.is_active AS "isActive", r.status_reason AS "statusReason", u.full_name AS "createdBy", r.branch_id::int AS "branchId", h.name AS branch,
                (SELECT count(*)::int FROM erp.stock_balance b WHERE b.rack_id = r.id) AS pieces
           FROM erp.rack r JOIN erp.branch h ON h.id = r.branch_id LEFT JOIN erp.app_user u ON u.id = r.created_by
          WHERE $1 OR r.is_active ORDER BY r.is_active DESC, r.code`,
        [request.query.all === 'yes'],
      );
      return { racks: rows, may: { manage: may(request, 'stock.rack.manage'), history: may(request, 'activity.log.view') } };
    },
  );

  function checkRack(body: Record<string, unknown>, isNew: boolean): { code: string; name: string; area: string; branchId: number | null } {
    const errors: FieldErrors = {};
    const code = clean(body.code).toUpperCase().replace(/\s+/g, '');
    if (isNew) {
      if (!code) errors.code = 'Enter the rack code, for example W-A/R12/C3.';
      else if (!/^[A-Z0-9][A-Z0-9/.-]{0,29}$/.test(code)) errors.code = 'A rack code has letters, digits, “/”, “-” and “.”, at most 30 characters, for example W-A/R12/C3.';
    }
    const name = clean(body.name);
    if (!name) errors.name = 'Enter the rack’s name, for example “Rack 12, column 3”.';
    else if (name.length > 80) errors.name = 'The name is longer than 80 characters.';
    const area = clean(body.area);
    if (!area) errors.area = 'Enter the warehouse or area, for example “Warehouse A”.';
    else if (area.length > 60) errors.area = 'The area is longer than 60 characters.';
    const branchId = idOf(body.branchId);   // BT01: left empty, the main godown
    if (Object.keys(errors).length) throw new FieldsError(errors);
    return { code, name, area, branchId };
  }

  app.post<{ Body: Record<string, unknown> }>('/racks', { config: { permission: 'stock.rack.manage' }, schema: { body: anyObject } }, async (request, reply) => {
    const r = checkRack(request.body, true);
    const company = await companyId(app.db);
    const exists = await app.db.query('SELECT 1 FROM erp.rack WHERE company_id = $1 AND code = $2', [company, r.code]);
    if (exists.rowCount) throw new FieldsError({ code: `Rack ${r.code} is already in the rack list.` });
    const newId = await withActor(app.db, actorOf(request), async (db) =>
      (await db.query<{ id: number }>('INSERT INTO erp.rack (company_id, code, name, area, created_by, branch_id) VALUES ($1, $2, $3, $4, $5, coalesce($6, erp.main_branch())) RETURNING id::int AS id', [company, r.code, r.name, r.area, request.user!.id, r.branchId])).rows[0]!.id,
    ).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/racks/:id', { config: { permission: 'stock.rack.manage' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const r = checkRack(request.body, false);
    await withActor(app.db, actorOf(request), async (db) => {
      const { rowCount } = await db.query('UPDATE erp.rack SET name = $2, area = $3, branch_id = coalesce($4, branch_id) WHERE id = $1', [request.params.id, r.name, r.area, r.branchId]);
      if (!rowCount) throw notFound('rack');
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/racks/:id/deactivate', { config: { permission: 'stock.rack.manage' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'deactivating the rack');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const { rowCount } = await db.query('UPDATE erp.rack SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
      if (!rowCount) throw new FlowError(409, 'This rack is already deactivated.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number } }>('/racks/:id/reactivate', { config: { permission: 'stock.rack.manage' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const { rowCount } = await db.query('UPDATE erp.rack SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active', [request.params.id]);
      if (!rowCount) throw new FlowError(409, 'This rack is already in use.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.get<{ Params: { id: number } }>('/racks/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await history(app, `l.table_name = 'rack' AND l.record_id = $1::text`, [request.params.id]),
  }));

  // ---------- stock enquiry (balances from the movements only) ----------
  const stockQuery = {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 100 },
      shape: { type: 'string', maxLength: 20 },
      location: { type: 'string', enum: ['', ...LOCATIONS, ...Object.keys(PASSING_WORDS)] },
      rackId: id,
      branchId: id,
      status: { type: 'string', enum: ['', 'rate_pending', 'nominal', 'measured', 'bundle', 'heat_missing', 'mtc_pending'] },
      page: { type: 'integer', minimum: 1, maximum: 100000 },
      pageSize: { type: 'integer', minimum: 1, maximum: 200 },
      // The list screen sends its sort; the register keeps its own order.
      sort: { type: 'string', maxLength: 30 },
      dir: { type: 'string', enum: ['asc', 'desc'] },
    },
  };
  type StockQ = { q?: string; shape?: string; location?: string; rackId?: number; branchId?: number; status?: string; page?: number; pageSize?: number };
  const STOCK_FROM = `FROM erp.stock_balance b JOIN erp.stock_piece sp ON sp.id = b.piece_id JOIN erp.product p ON p.id = sp.product_id
                       JOIN erp.grade g ON g.id = p.grade_id JOIN erp.shape s ON s.code = p.shape_code LEFT JOIN erp.rack r ON r.id = b.rack_id
                       LEFT JOIN erp.grn_line gl ON gl.id = sp.grn_line_id LEFT JOIN erp.grn gr ON gr.id = gl.grn_id`;
  const stockWhere = `($1 = '' OR sp.number ILIKE $2 OR p.code ILIKE $2 OR g.code ILIKE $2 OR erp.product_label(p.id) ILIKE $2 OR sp.heat_no ILIKE $2 OR gr.number ILIKE $2 OR sp.old_marking ILIKE $2)
                      AND ($3 = '' OR p.shape_code = $3) AND ($4 = '' OR b.location = $4) AND ($5::bigint IS NULL OR b.rack_id = $5) AND ($7::bigint IS NULL OR r.branch_id = $7)
                      AND ($6 = '' OR ($6 = 'rate_pending' AND sp.value IS NULL) OR ($6 = 'nominal' AND sp.length_status = 'nominal')
                           OR ($6 = 'measured' AND sp.length_status = 'measured') OR ($6 = 'bundle' AND sp.pieces > 1) OR ($6 = 'heat_missing' AND sp.heat_no IS NULL) OR ($6 = 'mtc_pending' AND sp.mtc_pending))`;
  const stockParams = (r: StockQ) => {
    const q = clean(r.q);
    return [q, likePattern(q), clean(r.shape), clean(r.location), r.rackId ?? null, clean(r.status), r.branchId ?? null];
  };
  // The value of what is left of a piece: its value × the share of its weight still in this location.
  const VALUE = `CASE WHEN sp.value IS NULL THEN NULL WHEN b.weight_kg = sp.weight_kg THEN sp.value ELSE round(sp.value * b.weight_kg / sp.weight_kg, 2) END`;

  for (const all of [false, true]) {
    app.get<{ Querystring: StockQ }>(all ? '/stock/export.xlsx' : '/stock', { config: { permission: 'stock.view' }, schema: { querystring: stockQuery } }, async (request, reply) => {
      const money = may(request, 'cost.view');
      const params = stockParams(request.query);
      const { page, pageSize } = paging(request.query);
      const { rows } = await app.db.query(
        `SELECT sp.id::int AS id, sp.number, p.code AS "productCode", erp.product_label(p.id) AS product, g.code AS grade, s.name AS shape, b.location,
                r.code AS rack, b.pieces, b.weight_kg::text AS "weightKg", trim_scale(sp.length_mm)::text AS "lengthMm", trim_scale(sp.width_mm)::text AS "widthMm",
                sp.length_status AS "lengthStatus", (CASE WHEN sp.length_mm IS NOT NULL AND s.per = 'length' THEN b.pieces * sp.length_mm END)::text AS "totalLengthMm",
                ${VALUE}::text AS value, sp.value IS NULL AS "ratePending", sp.rate::text AS rate, sp.rate_basis AS "rateBasis", sp.heat_no AS "heatNo",
                sp.source, gr.number AS "grnNumber", to_char(sp.received_on, 'YYYY-MM-DD') AS "receivedOn", sp.old_marking AS "oldMarking", sp.mtc_pending AS "mtcPending",
                -- Owner, 17 Nov 2026: a bar received on a GRN and not checked yet is usable, with the warning "QC not done yet".
                (b.location = 'main' AND sp.source = 'grn' AND NOT EXISTS (SELECT 1 FROM erp.qc_mark q WHERE q.piece_id = sp.id AND q.to_location = 'main')) AS "qcNotDone",
                CASE WHEN sp.section IS NOT NULL THEN erp.size_label(p.shape_code, erp.product_dims(p) || sp.section) END AS "actualSize"
           ${STOCK_FROM} WHERE ${stockWhere} ORDER BY p.code, sp.number, b.location ${all ? '' : 'LIMIT $8 OFFSET $9'}`,
        all ? params : [...params, pageSize, (page - 1) * pageSize],
      );
      const shown = rows.map((r) => ({
        ...r,
        locationLabel: placeWord(r.location as string),
        lengthLabel: r.lengthStatus === 'nominal' ? 'Nominal' : r.lengthStatus === 'measured' ? 'Measured' : '',
        sourceLabel: r.source === 'opening' ? 'Opening stock' : r.source === 'cut' ? 'Cut piece' : r.source === 'remnant' ? 'Remnant' : (r.grnNumber ?? 'GRN'),
        basisWord: r.rateBasis ? BASIS_WORDS[r.rateBasis as RateBasis] : null,
        mtcPendingText: r.mtcPending ? 'MTC pending' : '',
        qcWarning: r.qcNotDone ? 'QC not done yet' : null,
      }));
      // One shared helper takes every rate and value out for someone without cost.view (Codex, 18 Nov 2026).
      const shownSafe = redactMoney(shown, money);
      if (all) {
        return sendWorkbook(reply, 'stock.xlsx', 'Stock', [
          ['Piece', 'number'], ['Product', 'productCode'], ['Description', 'product'], ['Grade', 'grade'], ['Shape', 'shape'], ['Location', 'locationLabel'], ['Rack', 'rack'],
          ['Pieces', 'pieces'], ['Length mm', 'lengthMm'], ['Width mm', 'widthMm'], ['Length', 'lengthLabel'], ['kg', 'weightKg'],
          ...(money ? ([['Value ₹', 'value'], ['Rate ₹', 'rate'], ['Basis', 'basisWord']] as [string, string][]) : []),
          ['Heat no.', 'heatNo'], ['MTC pending', 'mtcPendingText'], ['QC', 'qcWarning'], ['Old marking', 'oldMarking'], ['Actual size', 'actualSize'], ['From', 'sourceLabel'], ['Received on', 'receivedOn'],
        ], shownSafe);
      }
      const totals = await app.db.query<{ rows: number; pieces: string; kg: string; length: string; value: string | null; pending: number }>(
        `SELECT count(*)::int AS rows, coalesce(sum(b.pieces), 0)::text AS pieces, coalesce(sum(b.weight_kg), 0)::text AS kg,
                coalesce(sum(CASE WHEN sp.length_mm IS NOT NULL AND s.per = 'length' THEN b.pieces * sp.length_mm END), 0)::text AS length,
                sum(${VALUE})::text AS value, count(*) FILTER (WHERE sp.value IS NULL)::int AS pending
           ${STOCK_FROM} WHERE ${stockWhere}`,
        params,
      );
      const t = totals.rows[0]!;
      // Q09, N07, Q10 (3b2): held stock, samples and rejected bars shown apart from Main stock (with the same search).
      const byLocation = await app.db.query<{ location: Location; rows: number; pieces: string; kg: string }>(
        `SELECT b.location, count(*)::int AS rows, coalesce(sum(b.pieces), 0)::text AS pieces, coalesce(sum(b.weight_kg), 0)::text AS kg
           ${STOCK_FROM} WHERE ${stockWhere.replace("AND ($4 = '' OR b.location = $4)", "AND ($4::text IS NOT NULL OR true)")} GROUP BY b.location`,
        params,
      );
      const locs = new Map(byLocation.rows.map((r) => [r.location as string, r]));
      return redactMoney({
        byLocation: [...LOCATIONS, ...Object.keys(PASSING_WORDS).filter((l) => locs.has(l))].map((l) => ({ location: l, label: placeWord(l), rows: locs.get(l)?.rows ?? 0, pieces: locs.get(l)?.pieces ?? '0', kg: locs.get(l)?.kg ?? '0.000' })),
        pieces: shownSafe,
        total: t.rows,
        totals: { pieces: t.pieces, kg: t.kg, lengthMm: t.length, value: t.value, ratePending: t.pending },
        page,
        pageSize,
        may: { money },
      }, money);
    });
  }

  // N04: stock received against a draft order whose rate is not entered yet.
  app.get('/stock/rate-pending', { config: { permission: 'stock.view' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT sp.id::int AS id, sp.number, erp.product_label(sp.product_id) AS product, b.pieces, b.weight_kg::text AS "weightKg", gr.number AS "grnNumber",
              gr.id::int AS "grnId", coalesce(o.draft_number, o.number, CASE WHEN sp.source = 'opening' THEN NULL ELSE 'draft order' END) AS "order", o.id::int AS "poId",
              v.legal_name AS vendor, ol.batch_id::int AS "openingBatchId", to_char(sp.received_on, 'YYYY-MM-DD') AS "receivedOn"
         FROM erp.stock_balance b JOIN erp.stock_piece sp ON sp.id = b.piece_id
         LEFT JOIN erp.grn_line gl ON gl.id = sp.grn_line_id LEFT JOIN erp.grn gr ON gr.id = gl.grn_id LEFT JOIN erp.vendor v ON v.id = gr.vendor_id
         LEFT JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id LEFT JOIN erp.purchase_order o ON o.id = pol.po_id
         LEFT JOIN erp.opening_stock_line ol ON ol.id = sp.opening_line_id
        WHERE sp.value IS NULL ORDER BY sp.received_on, sp.number`,
    );
    return redactMoney({ pieces: rows }, may(request, 'cost.view'));
  });

  app.get<{ Params: { id: number } }>('/stock/pieces/:id', { config: { permission: 'stock.view' }, schema: { params: idParams } }, async (request) => {
    const money = may(request, 'cost.view');
    const { rows } = await app.db.query(
      `SELECT sp.id::int AS id, sp.number, p.code AS "productCode", erp.product_label(p.id) AS product, sp.pieces, trim_scale(sp.length_mm)::text AS "lengthMm",
              trim_scale(sp.width_mm)::text AS "widthMm", sp.length_status AS "lengthStatus", sp.weight_kg::text AS "weightKg", sp.calc_weight_kg::text AS "calcWeightKg",
              sp.rate::text AS rate, sp.rate_basis AS "rateBasis", sp.value::text AS value, sp.heat_no AS "heatNo", sp.mtc_ref AS "mtcRef", sp.source,
              gr.id::int AS "grnId", gr.number AS "grnNumber", sp.opening_line_id IS NOT NULL AS opening, to_char(sp.received_on, 'YYYY-MM-DD') AS "receivedOn",
              sp.old_marking AS "oldMarking", sp.mtc_pending AS "mtcPending", CASE WHEN sp.section IS NOT NULL THEN erp.size_label(p.shape_code, erp.product_dims(p) || sp.section) END AS "actualSize"
         FROM erp.stock_piece sp JOIN erp.product p ON p.id = sp.product_id LEFT JOIN erp.grn_line gl ON gl.id = sp.grn_line_id LEFT JOIN erp.grn gr ON gr.id = gl.grn_id
        WHERE sp.id = $1`,
      [request.params.id],
    );
    if (!rows[0]) throw notFound('stock piece');
    const moves = await app.db.query(
      `SELECT m.id::int AS id, m.kind, to_char(m.on_date, 'YYYY-MM-DD') AS "onDate", m.pieces, m.weight_kg::text AS "weightKg", m.location, r.code AS rack,
              u.full_name AS "recordedBy", g.number AS "grnNumber"
         FROM erp.stock_movement m JOIN erp.rack r ON r.id = m.rack_id LEFT JOIN erp.app_user u ON u.id = m.recorded_by LEFT JOIN erp.grn g ON g.id = m.grn_id
        WHERE m.piece_id = $1 ORDER BY m.id`,
      [request.params.id],
    );
    const p = rows[0];
    return redactMoney({
      piece: { ...p, basisWord: p.rateBasis ? BASIS_WORDS[p.rateBasis as RateBasis] : null },
      movements: moves.rows.map((m) => ({ ...m, locationLabel: placeWord(m.location as string), kindLabel: MOVEMENT_WORDS[m.kind as string] ?? m.kind })),
    }, money);
  });

  // ---------- opening stock (N11) ----------
  app.get('/opening-stock', { config: { permission: READ_OPENING } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT b.id::int AS id, b.status, b.source, b.file_name AS "fileName", b.note, u.full_name AS "createdBy", b.created_at AS "createdAt",
              a.full_name AS "approvedBy", b.approved_at AS "approvedAt",
              (SELECT count(*)::int FROM erp.opening_stock_line l WHERE l.batch_id = b.id) AS rows,
              (SELECT coalesce(sum(l.weight_kg), 0)::text FROM erp.opening_stock_line l WHERE l.batch_id = b.id) AS kg
         FROM erp.opening_stock_batch b JOIN erp.app_user u ON u.id = b.created_by LEFT JOIN erp.app_user a ON a.id = b.approved_by
        ORDER BY b.id DESC`,
    );
    return { batches: rows, may: { create: may(request, 'opening_stock.approve') } };
  });

  async function openingBody(batchId: number, request: FastifyRequest) {
    const head = await app.db.query(
      `SELECT b.id::int AS id, b.status, b.source, b.file_name AS "fileName", b.note, b.status_reason AS "statusReason", u.full_name AS "createdBy",
              b.created_by::int AS "createdById", b.created_at AS "createdAt", a.full_name AS "approvedBy", b.approved_at AS "approvedAt",
              b.value_status AS "valueStatus", va.full_name AS "valueApprovedBy", b.value_approved_at AS "valueApprovedAt",
              erp.review_version('opening_stock', b.id) AS version
         FROM erp.opening_stock_batch b JOIN erp.app_user u ON u.id = b.created_by LEFT JOIN erp.app_user a ON a.id = b.approved_by
         LEFT JOIN erp.app_user va ON va.id = b.value_approved_by WHERE b.id = $1`,
      [batchId],
    );
    const b = head.rows[0];
    if (!b) throw notFound('opening-stock batch');
    const money = may(request, 'cost.view');
    const { rows } = await app.db.query(
      `SELECT l.id::int AS id, l.line_no AS "lineNo", l.product_id::int AS "productId", p.code AS "productCode", erp.product_label(l.product_id) AS product, l.pieces,
              trim_scale(l.length_mm)::text AS "lengthMm", trim_scale(l.width_mm)::text AS "widthMm", l.weight_kg::text AS "weightKg", erp.opening_line_rate(l.id)::text AS rate,
              lr.rate::text AS "rowRate", round(l.weight_kg * erp.opening_line_rate(l.id), 2)::text AS value, l.location, l.rack_id::int AS "rackId", r.code AS rack, l.heat_no AS "heatNo", l.mtc_ref AS "mtcRef", l.mtc_required AS "mtcRequired",
              l.old_marking AS "oldMarking", (SELECT sp.number FROM erp.stock_piece sp WHERE sp.opening_line_id = l.id) AS "pieceNumber"
         FROM erp.opening_stock_line l JOIN erp.product p ON p.id = l.product_id JOIN erp.rack r ON r.id = l.rack_id
         LEFT JOIN erp.opening_stock_line_rate lr ON lr.line_id = l.id
        WHERE l.batch_id = $1 ORDER BY l.line_no`,
      [batchId],
    );
    const valuer = may(request, 'opening_stock.value.approve');
    const seeValues = money || valuer;
    // Rates (the item's, the row's own) and values only for those who may see them (Codex, 15 Nov 2026).
    const lines = rows.map((r) => ({ ...r, rate: seeValues ? r.rate : null, rowRate: seeValues ? r.rowRate : null, value: seeValues ? r.value : null, locationLabel: placeWord(r.location as string), missing: openingMissing(r) }));
    // The value part, per item (product): pieces, kg and the rate per kg the Accounts head or an Owner enters.
    const items = await app.db.query<{ productId: number; productCode: string; product: string; rows: number; pieces: string; kg: string; rate: string | null; value: string | null }>(
      `SELECT l.product_id::int AS "productId", p.code AS "productCode", erp.product_label(l.product_id) AS product, count(*)::int AS rows,
              sum(l.pieces)::text AS pieces, sum(l.weight_kg)::text AS kg, rt.rate::text AS rate,
              CASE WHEN bool_and(erp.opening_line_rate(l.id) IS NOT NULL) THEN sum(round(l.weight_kg * erp.opening_line_rate(l.id), 2))::text END AS value,
              count(lr.line_id)::int AS "ownRates"
         FROM erp.opening_stock_line l JOIN erp.product p ON p.id = l.product_id
         LEFT JOIN erp.opening_stock_rate rt ON rt.batch_id = l.batch_id AND rt.product_id = l.product_id
         LEFT JOIN erp.opening_stock_line_rate lr ON lr.line_id = l.id
        WHERE l.batch_id = $1 GROUP BY l.product_id, p.code, rt.rate ORDER BY p.code`,
      [batchId],
    );
    const totals = await app.db.query<{ kg: string; value: string | null; pieces: string; rated: boolean }>(
      `SELECT coalesce(sum(l.weight_kg), 0)::text AS kg, sum(round(l.weight_kg * erp.opening_line_rate(l.id), 2))::text AS value, coalesce(sum(l.pieces), 0)::text AS pieces,
              bool_and(erp.opening_line_rate(l.id) IS NOT NULL) AS rated
         FROM erp.opening_stock_line l WHERE l.batch_id = $1`,
      [batchId],
    );
    const t = totals.rows[0]!;
    const physical = may(request, 'opening_stock.approve');
    return {
      batch: { ...b, totals: { kg: t.kg, pieces: t.pieces, value: seeValues && t.rated ? t.value : null }, missingCount: lines.filter((l) => l.missing.length).length },
      lines,
      items: seeValues ? items.rows : items.rows.map((i) => ({ ...i, rate: null, value: null })),
      may: {
        money: seeValues,
        edit: b.status === 'draft' && physical,
        approve: b.status === 'draft' && physical && lines.length > 0,
        cancel: b.status === 'draft' && physical,
        // The value part (owner, 13 Nov 2026): rates entered until approved; approved once the physical part is.
        enterRates: b.status !== 'cancelled' && b.valueStatus === 'pending' && valuer,
        approveValue: b.status === 'approved' && b.valueStatus === 'pending' && valuer && !!t.rated,
        history: may(request, 'activity.log.view'),
      },
    };
  }

  // Rates (the item's and a row's own) and values only for those who may see them: cost.view or opening_stock.value.approve.
  const mayOpeningMoney = (request: FastifyRequest) => may(request, 'cost.view') || may(request, 'opening_stock.value.approve');
  app.get<{ Params: { id: number } }>('/opening-stock/:id', { config: { permission: READ_OPENING }, schema: { params: idParams } }, async (request) =>
    redactMoney(await openingBody(request.params.id, request), mayOpeningMoney(request)));

  app.get<{ Params: { id: number } }>('/opening-stock/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await history(
      app,
      `(l.table_name = 'opening_stock_batch' AND l.record_id = $1::text)
        OR (l.table_name IN ('opening_stock_line', 'opening_stock_rate', 'opening_stock_line_rate') AND coalesce(l.changes->'batch_id'->>'new', l.changes->'batch_id'->>'old') = $1::text)`,
      [request.params.id],
    ),
  }));

  async function checkOpeningRows(raw: unknown): Promise<OpeningRowInput[]> {
    const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
    const errors: FieldErrors = {};
    if (!list.length) errors.lines = 'Add at least one row: product, pieces, size, weight and rack (N11).';
    if (list.length > MAX_OPENING_ROWS) errors.lines = `At most ${MAX_OPENING_ROWS} rows in one batch — import the rest as another batch.`;
    const products = await loadStockProducts(app.db, list.map((l) => idOf(l?.productId)).filter((x): x is number => x !== null));
    const racks = await activeRacks(app.db);
    const out: OpeningRowInput[] = [];
    list.slice(0, MAX_OPENING_ROWS).forEach((l, i) => {
      const r = checkOpeningRow(l ?? {}, `lines.${i + 1}`, products.get(idOf(l?.productId) ?? 0), racks.ids, errors);
      if (r) out.push(r);
    });
    if (Object.keys(errors).length) throw new FieldsError(errors);
    const problems = await openingProblems(app.db, out);
    problems.forEach((p, i) => {
      if (p) errors[`lines.${i + 1}.lengthMm`] = p;
    });
    if (Object.keys(errors).length) throw new FieldsError(errors);
    return out;
  }

  app.post<{ Body: Record<string, unknown> }>('/opening-stock', { config: { permission: 'opening_stock.approve' }, schema: { body: anyObject } }, async (request, reply) => {
    const rows = await checkOpeningRows(request.body.lines);
    const note = clean(request.body.note) || null;
    if (note && note.length > 500) throw new FieldsError({ note: 'The note is longer than 500 characters.' });
    const company = await companyId(app.db);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const { rows: b } = await db.query<{ id: number }>(`INSERT INTO erp.opening_stock_batch (company_id, source, note, created_by) VALUES ($1, 'screen', $2, $3) RETURNING id::int AS id`, [company, note, request.user!.id]);
      await saveOpeningRows(db, b[0]!.id, rows);
      return b[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/opening-stock/:id', { config: { permission: 'opening_stock.approve' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const rows = await checkOpeningRows(request.body.lines);
    const note = clean(request.body.note) || null;
    if (note && note.length > 500) throw new FieldsError({ note: 'The note is longer than 500 characters.' });
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await db.query<{ status: string }>('SELECT status FROM erp.opening_stock_batch WHERE id = $1 FOR UPDATE', [request.params.id]);
      if (!cur.rows[0]) throw notFound('opening-stock batch');
      if (cur.rows[0].status !== 'draft') throw new FlowError(409, 'Only a draft batch is changed.');
      await db.query('UPDATE erp.opening_stock_batch SET note = $2 WHERE id = $1', [request.params.id, note]);
      await saveOpeningRows(db, request.params.id, rows);
    }).catch(rethrowDb);
    return { ok: true };
  });

  // N11 (owner, 13 Nov 2026): Stores approves the physical part it reviewed; each row becomes a stock piece with its bar
  // number (the day the batch was entered), "Rate pending" until the value part is approved.
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/opening-stock/:id/approve',
    { config: { permission: 'opening_stock.approve' }, schema: { params: idParams, body: versionBody } },
    async (request) => {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(app.clock.now());
      const result = await withActor(app.db, actorOf(request), async (db) => {
        const cur = await db.query<{ status: string }>('SELECT status FROM erp.opening_stock_batch WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0]) throw notFound('opening-stock batch');
        await requireReviewed(db, 'opening_stock', request.params.id, request.body.version);
        if (cur.rows[0].status !== 'draft') throw new FlowError(409, 'This batch has already been approved or cancelled.');
        await db.query(`SELECT set_config('erp.opening_approve', $1, true)`, [String(request.params.id)]);
        await db.query(`UPDATE erp.opening_stock_batch SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [request.params.id, request.user!.id]);
        await db.query('SELECT erp.opening_write_stock($1, $2, $3::date)', [request.params.id, request.user!.id, today]);
        await db.query(`SELECT set_config('erp.opening_approve', '', true)`);
        return (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM erp.stock_piece WHERE opening_line_id IN (SELECT id FROM erp.opening_stock_line WHERE batch_id = $1)', [request.params.id])).rows[0]!.n;
      }).catch(rethrowDb);
      return { pieces: result };
    },
  );

  // The value part: the rate per kg of each item, entered by the Accounts head or an Owner until the value is approved.
  app.put<{ Params: { id: number }; Body: { rates?: unknown; rowRates?: unknown } }>(
    '/opening-stock/:id/rates',
    { config: { permission: 'opening_stock.value.approve' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const list = Array.isArray(request.body.rates) ? (request.body.rates as Record<string, unknown>[]) : [];
      const errors: FieldErrors = {};
      const rates: { productId: number; rate: string | null }[] = [];
      list.slice(0, 1000).forEach((r, i) => {
        const productId = idOf(r?.productId);
        if (!productId) return void (errors[`rates.${i + 1}.productId`] = 'Choose the item.');
        const v = parseRateValue(r?.rate, 'rate (₹ per kg)', false);
        if (v.error) errors[`rates.${i + 1}.rate`] = v.error;
        else rates.push({ productId, rate: v.value ?? null });
      });
      // Owner, 18 Nov 2026: an optional rate on one row overrides its item's rate. Empty = the item's rate.
      const rowList = Array.isArray(request.body.rowRates) ? (request.body.rowRates as Record<string, unknown>[]) : [];
      const rowRates: { lineId: number; rate: string | null }[] = [];
      rowList.slice(0, 100000).forEach((r, i) => {
        const lineId = idOf(r?.lineId);
        if (!lineId) return void (errors[`rowRates.${i + 1}.lineId`] = 'Choose the row.');
        const v = parseRateValue(r?.rate, 'row’s own rate (₹ per kg)', false);
        if (v.error) errors[`rowRates.${i + 1}.rate`] = v.error;
        else rowRates.push({ lineId, rate: v.value ?? null });
      });
      if (Object.keys(errors).length) throw new FieldsError(errors);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await db.query<{ status: string; value_status: string }>('SELECT status, value_status FROM erp.opening_stock_batch WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0]) throw notFound('opening-stock batch');
        if (cur.rows[0].status === 'cancelled' || cur.rows[0].value_status !== 'pending') throw new FlowError(409, 'The value of this batch is already approved (or the batch is cancelled).');
        for (const r of rates) {
          if (r.rate === null) await db.query('DELETE FROM erp.opening_stock_rate WHERE batch_id = $1 AND product_id = $2', [request.params.id, r.productId]);
          else {
            await db.query(
              `INSERT INTO erp.opening_stock_rate (batch_id, product_id, rate, entered_by) VALUES ($1, $2, $3::numeric, $4)
               ON CONFLICT (batch_id, product_id) DO UPDATE SET rate = EXCLUDED.rate, entered_by = EXCLUDED.entered_by WHERE erp.opening_stock_rate.rate IS DISTINCT FROM EXCLUDED.rate`,
              [request.params.id, r.productId, r.rate, request.user!.id],
            );
          }
        }
        for (const r of rowRates) {
          if (r.rate === null) await db.query('DELETE FROM erp.opening_stock_line_rate WHERE line_id = $1 AND batch_id = $2', [r.lineId, request.params.id]);
          else {
            await db.query(
              `INSERT INTO erp.opening_stock_line_rate (line_id, batch_id, rate, entered_by) VALUES ($1, $2, $3::numeric, $4)
               ON CONFLICT (line_id) DO UPDATE SET rate = EXCLUDED.rate, entered_by = EXCLUDED.entered_by WHERE erp.opening_stock_line_rate.rate IS DISTINCT FROM EXCLUDED.rate`,
              [r.lineId, request.params.id, r.rate, request.user!.id],
            );
          }
        }
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // The value part approved on the version reviewed: every piece of the batch gets its value (no longer "Rate pending").
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/opening-stock/:id/approve-value',
    { config: { permission: 'opening_stock.value.approve' }, schema: { params: idParams, body: versionBody } },
    async (request) => {
      const valued = await withActor(app.db, actorOf(request), async (db) => {
        const cur = await db.query<{ status: string; value_status: string }>('SELECT status, value_status FROM erp.opening_stock_batch WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0]) throw notFound('opening-stock batch');
        await requireReviewed(db, 'opening_stock', request.params.id, request.body.version);
        if (cur.rows[0].status !== 'approved') throw new FlowError(409, 'The physical stock is approved by Stores first; then its value.');
        if (cur.rows[0].value_status !== 'pending') throw new FlowError(409, 'The value of this batch is already approved.');
        const missing = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM erp.opening_stock_line l WHERE l.batch_id = $1 AND erp.opening_line_rate(l.id) IS NULL`,
          [request.params.id],
        );
        if (missing.rows[0]!.n) throw new FieldsError({ rates: `Enter the rate of every item (or of each of its rows) first: ${missing.rows[0]!.n} ${missing.rows[0]!.n === 1 ? 'row has' : 'rows have'} no rate (N11).` });
        await db.query(`SELECT set_config('erp.opening_value', $1, true)`, [String(request.params.id)]);
        await db.query(`UPDATE erp.opening_stock_batch SET value_status = 'approved', value_approved_by = $2, value_approved_at = now() WHERE id = $1`, [request.params.id, request.user!.id]);
        await db.query('SELECT erp.opening_write_value($1)', [request.params.id]);
        await db.query(`SELECT set_config('erp.opening_value', '', true)`);
        return (await db.query<{ v: string }>(`SELECT coalesce(sum(sp.value), 0)::text AS v FROM erp.stock_piece sp JOIN erp.opening_stock_line l ON l.id = sp.opening_line_id WHERE l.batch_id = $1`, [request.params.id])).rows[0]!.v;
      }).catch(rethrowDb);
      return { ok: true, value: valued };
    },
  );

  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/opening-stock/:id/cancel', { config: { permission: 'opening_stock.approve' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'cancelling the batch');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const { rowCount } = await db.query(`UPDATE erp.opening_stock_batch SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'draft'`, [request.params.id, reason]);
      if (!rowCount) throw new FlowError(409, 'Only a draft batch is cancelled.');
    }).catch(rethrowDb);
    return { ok: true };
  });
}

async function history(app: FastifyInstance, where: string, params: unknown[]): Promise<Record<string, unknown>[]> {
  const { rows } = await app.db.query(
    `SELECT l.id, l.at, u.full_name AS "userName", l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
       FROM erp.activity_log l LEFT JOIN erp.app_user u ON u.id = l.user_id WHERE ${where} ORDER BY l.id DESC LIMIT 500`,
    params,
  );
  const exact = rows.map(exactChanges);
  const words = await readable(app.db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
  return exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel }));
}
