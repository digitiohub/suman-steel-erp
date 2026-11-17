// Phase 3b2 — quality check per bar (Q08, Q09, N06, N07), rejected bars and the vendor return challan (Q10), heat
// number and MTC (Q07, O08), GRN reversal (N08) and the reorder proposal switched on (Masters P13).
//
//   qc.mark            pick a bar by its number and mark it Accepted, QC hold, Rejected or Sample, with a reason
//                      (Stores, Owners — owner, 17 Nov 2026)
//   qc.release         release a bar from QC hold, Rejected or Samples to Main stock, with a reason, on the version of
//                      the bar seen (Stores, Owners); the Owners are alerted when Stores releases (owner, 17 Nov 2026)
//   vendor_return.create  make a return challan for rejected bars (Stores, Purchase, Owners — owner, 17 Nov 2026)
//   mtc.attach         attach an MTC to its heat and its bars (Stores, Purchase, Owners)
//   grn.reversal.request  ask for a GRN to be reversed (Stores, Purchase, Accounts head, Owners)
//   purchase.grn.reverse  reverse a GRN, or refuse the request (Owners)
//   purchase.requisition.create  turn proposed requisitions into a draft requisition (no automatic submit)
//   reading            bars and MTCs: stock.view; return challans and reversals: purchase.receive or report.view;
//                      proposals: whoever reads requisitions. Rates and values only with cost.view (redactMoney).
// Nothing is deleted: QC results, challans, MTCs and reversals are permanent records.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { redactMoney } from '../money/redact.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { notFound } from '../purchase/lines.js';
import { draftReorderRequisition, MAIN_STOCK, proposeReorderLines } from '../purchase/reorder.js';
import { requireReviewed } from '../review.js';
import { LOCATION_WORDS, type Location } from '../stock/rules.js';
import { may } from './customers.js';
import { READ_GRNS } from './grns.js';
import { READ_REQUISITIONS } from './requisitions.js';
import { todayIn } from './vendors.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
/** An MTC: PDF/JPG/PNG of at most 10 MB, base64, its type checked by its content (Q07). */
const MAX_MTC_BYTES = 10 * 1024 * 1024;
const MTC_BODY_LIMIT = Math.ceil((MAX_MTC_BYTES * 4) / 3) + 64 * 1024;
const MAX_BARS = 500;

export const QC_ACTIONS = ['accept', 'hold', 'reject', 'sample', 'release'] as const;
export type QcAction = (typeof QC_ACTIONS)[number];
export const QC_ACTION_WORDS: Record<QcAction, string> = {
  accept: 'Accepted',
  hold: 'Put on QC hold',
  reject: 'Rejected — return to vendor',
  sample: 'Marked a sample',
  release: 'Released to Main stock',
};
export const QC_STATUSES = ['waiting', 'accepted', 'hold', 'sample', 'rejected'] as const;
export const QC_STATUS_WORDS: Record<string, string> = {
  waiting: 'QC waiting',
  accepted: 'Accepted',
  hold: 'On QC hold',
  sample: 'Sample',
  rejected: 'Rejected — to return',
  none: '',
  gone: 'Out of stock',
};
export const SETTLEMENT_WORDS: Record<string, string> = { replacement: 'Vendor replaces the bars (fresh GRN against the same order)', debit_note: 'Debit note to the vendor (step 3c)' };
export const REVERSAL_STATUS_WORDS: Record<string, string> = { requested: 'Waiting for an Owner', posted: 'Reversed', refused: 'Refused' };

/**
 * Where a bar stands in QC (Q08, Q09, N07): its location decides hold, sample and rejected; in Main stock it is
 * Accepted once marked (or released), else "QC waiting" when it came on a GRN. Opening stock needs no QC.
 */
const QC_STATUS = `CASE erp.piece_location(sp.id) WHEN 'qc_hold' THEN 'hold' WHEN 'samples' THEN 'sample' WHEN 'rejected' THEN 'rejected'
  WHEN 'main' THEN CASE WHEN EXISTS (SELECT 1 FROM erp.qc_mark q WHERE q.piece_id = sp.id AND q.to_location = 'main') THEN 'accepted'
                        WHEN sp.source = 'grn' THEN 'waiting' ELSE 'none' END
  ELSE 'gone' END`;

const BAR_FROM = `FROM erp.stock_piece sp JOIN erp.product p ON p.id = sp.product_id
  LEFT JOIN erp.grn_line gl ON gl.id = sp.grn_line_id LEFT JOIN erp.grn g ON g.id = gl.grn_id LEFT JOIN erp.vendor v ON v.id = g.vendor_id
  LEFT JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.pieces > 0 LEFT JOIN erp.rack r ON r.id = b.rack_id`;
const BAR_COLUMNS = `sp.id::int AS id, sp.number, sp.old_marking AS "oldMarking", p.code AS "productCode", erp.product_label(p.id) AS product,
  b.location, r.code AS rack, coalesce(b.pieces, 0) AS pieces, coalesce(b.weight_kg, 0)::text AS "weightKg", trim_scale(sp.length_mm)::text AS "lengthMm",
  sp.heat_no AS "heatNo", sp.mtc_pending AS "mtcPending", sp.source, g.id::int AS "grnId", g.number AS "grnNumber", v.id::int AS "vendorId", v.legal_name AS vendor,
  to_char(sp.received_on, 'YYYY-MM-DD') AS "receivedOn", sp.value::text AS value, ${QC_STATUS} AS "qcStatus",
  (SELECT q.reason FROM erp.qc_mark q WHERE q.piece_id = sp.id ORDER BY q.id DESC LIMIT 1) AS "lastReason"`;

/** Owner, 17 Nov 2026: a bar not checked yet stays usable, but every screen that picks or shows it says so. */
export const QC_NOT_DONE = 'QC not done yet';

function barRow(r: Record<string, unknown>): Record<string, unknown> {
  return {
    ...r,
    locationLabel: r.location ? LOCATION_WORDS[r.location as Location] : 'Out of stock',
    qcStatusLabel: QC_STATUS_WORDS[r.qcStatus as string] ?? '',
    qcWarning: r.qcStatus === 'waiting' ? QC_NOT_DONE : null,
  };
}

/** The bars a list of ids names, as numbers (a JSON number for an id is fine; money never travels here). */
function pieceIds(x: unknown, field = 'bars'): number[] {
  if (!Array.isArray(x) || x.length === 0) throw new FieldsError({ [field]: 'Choose at least one bar.' });
  if (x.length > MAX_BARS) throw new FieldsError({ [field]: `At most ${MAX_BARS} bars at a time.` });
  const ids = x.map((v) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : NaN));
  if (ids.some((v) => Number.isNaN(v))) throw new FieldsError({ [field]: 'A bar was not recognised. Open the page again.' });
  return [...new Set(ids)];
}

export function registerQualityRoutes(app: FastifyInstance): void {
  // =====================================================================================================
  // Quality check per bar (Q08, Q09, N06, N07)
  // =====================================================================================================
  const barsQuery = {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 100 },
      status: { type: 'string', enum: ['', ...QC_STATUSES] },
      page: { type: 'integer', minimum: 1, maximum: 100000 },
      pageSize: { type: 'integer', minimum: 1, maximum: 200 },
      sort: { type: 'string', maxLength: 30 },
      dir: { type: 'string', enum: ['asc', 'desc'] },
    },
  };
  // The QC lists: QC waiting, on hold, samples, rejected (to return), accepted. Only bars still in stock.
  for (const all of [false, true]) app.get<{ Querystring: { q?: string; status?: string; page?: number; pageSize?: number } }>(
    all ? '/qc/bars/export.xlsx' : '/qc/bars',
    { config: { permission: 'stock.view' }, schema: { querystring: barsQuery } },
    async (request, reply) => {
      const q = clean(request.query.q);
      const { page, pageSize } = paging(request.query);
      const where = `b.piece_id IS NOT NULL AND ($1 = '' OR sp.number ILIKE $2 OR sp.old_marking ILIKE $2 OR p.code ILIKE $2 OR erp.product_label(p.id) ILIKE $2
                      OR sp.heat_no ILIKE $2 OR g.number ILIKE $2 OR v.legal_name ILIKE $2) AND ($3 = '' OR (${QC_STATUS}) = $3)`;
      const params = [q, likePattern(q), clean(request.query.status)];
      const { rows } = await app.db.query(`SELECT ${BAR_COLUMNS} ${BAR_FROM} WHERE ${where} ORDER BY sp.received_on DESC, sp.number ${all ? '' : 'LIMIT $4 OFFSET $5'}`,
        all ? params : [...params, pageSize, (page - 1) * pageSize]);
      if (all) {
        return sendWorkbook(reply, 'quality-check.xlsx', 'Quality check', [
          ['Bar number', 'number'], ['Old marking', 'oldMarking'], ['Product', 'product'], ['QC', 'qcStatusLabel'], ['Location', 'locationLabel'], ['Rack', 'rack'],
          ['Pieces', 'pieces'], ['kg', 'weightKg'], ['Heat no.', 'heatNo'], ['GRN', 'grnNumber'], ['Vendor', 'vendor'], ['Received on', 'receivedOn'], ['Last reason', 'lastReason'],
        ], rows.map(barRow));
      }
      const total = await app.db.query<{ n: number; kg: string }>(`SELECT count(*)::int AS n, coalesce(sum(b.weight_kg), 0)::text AS kg ${BAR_FROM} WHERE ${where}`, params);
      const money = may(request, 'cost.view');
      return redactMoney({
        bars: rows.map(barRow),
        total: total.rows[0]!.n,
        totalKg: total.rows[0]!.kg,
        page,
        pageSize,
        may: { mark: may(request, 'qc.mark'), release: may(request, 'qc.release'), money },
      }, money);
    },
  );

  // Q08: the bar is found by its own number (typed from the paint on the bar end, or scanned later) — or its old
  // marking — never by its position in a list.
  app.get<{ Querystring: { number?: string } }>(
    '/qc/find',
    { config: { permission: 'stock.view' }, schema: { querystring: { type: 'object', properties: { number: { type: 'string', maxLength: 40 } } } } },
    async (request) => {
      const n = clean(request.query.number).replace(/\s/g, '');
      if (!n) throw new FieldsError({ number: 'Type the bar number painted on the bar end.' });
      // The ERP's own bar number is unique: it always wins.
      const exact = await app.db.query<{ id: number }>('SELECT id::int AS id FROM erp.stock_piece WHERE number = $1', [n]);
      if (exact.rows[0]) return { id: exact.rows[0].id };
      // An old marking is not unique (Codex P1, 17 Nov 2026): one match opens it; several are never guessed.
      const { rows } = await app.db.query<{ id: number; number: string }>(
        `SELECT id::int AS id, number FROM erp.stock_piece WHERE upper(replace(old_marking, ' ', '')) = upper($1) ORDER BY number`,
        [n],
      );
      if (!rows[0]) throw new FlowError(404, `No bar with the number ${n}. Check the number painted on the bar end.`);
      if (rows.length > 1) {
        throw new FlowError(409, `The old marking ${n} is on ${rows.length} bars (${rows.map((r) => r.number).join(', ')}). Type the ERP bar number painted on the bar instead (Q08).`);
      }
      return { id: rows[0].id };
    },
  );

  async function barBody(pieceId: number, request: FastifyRequest) {
    const { rows } = await app.db.query(
      `SELECT ${BAR_COLUMNS}, erp.review_version('stock_piece', sp.id) AS version, gl.po_line_id IS NOT NULL AS "fromOrder",
              coalesce(o.number, o.draft_number) AS "poNumber", o.id::int AS "poId"
         ${BAR_FROM} LEFT JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id LEFT JOIN erp.purchase_order o ON o.id = pol.po_id
        WHERE sp.id = $1`,
      [pieceId],
    );
    if (!rows[0]) throw notFound('bar');
    const [marks, mtc, returned] = await Promise.all([
      app.db.query(
        `SELECT q.id::int AS id, q.action, q.from_location AS "from", q.to_location AS "to", q.reason, u.full_name AS "markedBy", q.marked_at AS "markedAt"
           FROM erp.qc_mark q JOIN erp.app_user u ON u.id = q.marked_by WHERE q.piece_id = $1 ORDER BY q.id`,
        [pieceId],
      ),
      app.db.query(`SELECT d.id::int AS id, d.heat_no AS "heatNo", d.file_name AS "fileName" FROM erp.mtc_link k JOIN erp.mtc_document d ON d.id = k.mtc_id WHERE k.piece_id = $1 ORDER BY d.id`, [pieceId]),
      app.db.query(`SELECT vr.id::int AS id, vr.number FROM erp.vendor_return_line l JOIN erp.vendor_return vr ON vr.id = l.return_id WHERE l.piece_id = $1`, [pieceId]),
    ]);
    const bar = barRow(rows[0]);
    const st = bar.qcStatus as string;
    const mark = may(request, 'qc.mark');
    const release = may(request, 'qc.release');
    return {
      bar: { ...bar, returnedOn: returned.rows[0] ?? null },
      marks: marks.rows.map((m) => ({ ...m, actionLabel: QC_ACTION_WORDS[m.action as QcAction], fromLabel: LOCATION_WORDS[m.from as Location], toLabel: LOCATION_WORDS[m.to as Location] })),
      mtc: mtc.rows,
      // What this person may do with the bar now (the server checks again on every action).
      may: {
        accept: mark && st === 'waiting',
        hold: mark && (st === 'waiting' || st === 'accepted' || st === 'none'),
        reject: mark && (st === 'waiting' || st === 'accepted' || st === 'none' || st === 'hold'),
        sample: mark && (st === 'waiting' || st === 'accepted' || st === 'none'),
        release: release && (st === 'hold' || st === 'sample' || st === 'rejected'),
        money: may(request, 'cost.view'),
      },
    };
  }

  app.get<{ Params: { id: number } }>('/qc/bars/:id', { config: { permission: 'stock.view' }, schema: { params: idParams } }, async (request) =>
    redactMoney(await barBody(request.params.id, request), may(request, 'cost.view')));

  // One QC decision on one bar, on the version of the bar the person saw (Q08, Q09, N07).
  app.post<{ Params: { id: number }; Body: { action?: string; reason?: string; version?: string } }>(
    '/qc/bars/:id/mark',
    {
      config: { permission: 'any:qc.mark|qc.release' },
      schema: { params: idParams, body: { type: 'object', properties: { action: { type: 'string', enum: [...QC_ACTIONS] }, reason: { type: 'string', maxLength: 300 }, version: { type: 'string', maxLength: 100 } } } },
    },
    async (request) => {
      const action = request.body.action as QcAction | undefined;
      if (!action) throw new FieldsError({ action: 'Choose Accepted, Hold, Rejected, Sample or Release.' });
      if (action === 'release' ? !may(request, 'qc.release') : !may(request, 'qc.mark')) {
        throw new FlowError(403, action === 'release' ? 'Only Stores or an Owner releases a bar to Main stock (Q09).' : 'Only Stores or an Owner marks the quality of a bar (Q08).');
      }
      const reason = clean(request.body.reason);
      if (action !== 'accept' && !reason) {
        throw new FieldsError({ reason: action === 'release' ? 'Give the reason for releasing the bar (Q09).' : action === 'sample' ? 'Say what the sample is for (N07).' : 'Give the reason — what is wrong with the bar (Q08).' });
      }
      const result = await withActor(app.db, actorOf(request, reason || undefined), async (db) => {
        await db.query('SELECT 1 FROM erp.stock_piece WHERE id = $1 FOR UPDATE', [request.params.id]);
        await requireReviewed(db, 'stock_piece', request.params.id, request.body.version);
        await db.query('SELECT erp.qc_apply($1, $2, $3, $4, $5::date)', [request.params.id, action, reason || null, request.user!.id, todayIn(app)]);
        const { rows } = await db.query<{ number: string; location: string | null }>('SELECT number, erp.piece_location(id) AS location FROM erp.stock_piece WHERE id = $1', [request.params.id]);
        return rows[0]!;
      }).catch(rethrowDb);
      const where = result.location ? LOCATION_WORDS[result.location as Location] : 'out of stock';
      return {
        ok: true,
        location: result.location,
        message: `Bar ${result.number}: ${QC_ACTION_WORDS[action]}. Now in: ${where}.${action === 'release' && !request.user!.isOwner ? ' The Owners have been told.' : ''}`,
      };
    },
  );

  // =====================================================================================================
  // Rejected bars go back to the vendor (Q10)
  // =====================================================================================================
  // The rejected bars still in stock, with their vendor: what a return challan can take.
  app.get('/vendor-returns/to-return', { config: { permission: 'vendor_return.create' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT ${BAR_COLUMNS} ${BAR_FROM} WHERE b.location = 'rejected' AND sp.source = 'grn' ORDER BY v.legal_name, sp.number`,
    );
    return redactMoney({ bars: rows.map(barRow) }, may(request, 'cost.view'));
  });

  const returnList = `SELECT vr.id::int AS id, vr.number, to_char(vr.return_date, 'YYYY-MM-DD') AS "returnDate", v.legal_name AS vendor, vr.vehicle_no AS "vehicleNo",
         vr.lr_no AS "lrNo", vr.eway_bill_no AS "ewayBillNo", vr.settlement, u.full_name AS "createdBy",
         (SELECT count(*)::int FROM erp.vendor_return_line l WHERE l.return_id = vr.id) AS bars,
         (SELECT coalesce(sum(l.weight_kg), 0)::text FROM erp.vendor_return_line l WHERE l.return_id = vr.id) AS "weightKg"
    FROM erp.vendor_return vr JOIN erp.vendor v ON v.id = vr.vendor_id JOIN erp.app_user u ON u.id = vr.created_by`;
  for (const all of [false, true]) app.get<{ Querystring: { q?: string; page?: number; pageSize?: number } }>(
    all ? '/vendor-returns/export.xlsx' : '/vendor-returns',
    { config: { permission: READ_GRNS }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 }, page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 200 }, sort: { type: 'string', maxLength: 30 }, dir: { type: 'string', enum: ['asc', 'desc'] } } } } },
    async (request, reply) => {
      const q = clean(request.query.q);
      const { page, pageSize } = paging(request.query);
      const where = `($1 = '' OR vr.number ILIKE $2 OR v.legal_name ILIKE $2 OR vr.vehicle_no ILIKE $2
                      OR EXISTS (SELECT 1 FROM erp.vendor_return_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id WHERE l.return_id = vr.id AND sp.number ILIKE $2))`;
      const { rows } = await app.db.query(`${returnList} WHERE ${where} ORDER BY vr.id DESC ${all ? '' : 'LIMIT $3 OFFSET $4'}`, all ? [q, likePattern(q)] : [q, likePattern(q), pageSize, (page - 1) * pageSize]);
      if (all) {
        return sendWorkbook(reply, 'return-challans.xlsx', 'Return challans', [
          ['Challan', 'number'], ['Date', 'returnDate'], ['Vendor', 'vendor'], ['Vehicle', 'vehicleNo'], ['LR', 'lrNo'], ['E-way bill', 'ewayBillNo'], ['Bars', 'bars'], ['kg', 'weightKg'], ['Settlement', 'settlementLabel'], ['Made by', 'createdBy'],
        ], rows.map((r) => ({ ...r, settlementLabel: SETTLEMENT_WORDS[r.settlement as string] })));
      }
      const total = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.vendor_return vr JOIN erp.vendor v ON v.id = vr.vendor_id WHERE ${where}`, [q, likePattern(q)]);
      return { returns: rows.map((r) => ({ ...r, settlementLabel: SETTLEMENT_WORDS[r.settlement as string] })), total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'vendor_return.create') } };
    },
  );

  // Q10 / D01 (step 3c): the rejected bars sent back for a debit note — the list the purchase bill will use.
  app.get('/vendor-returns/debit-note-pending', { config: { permission: READ_GRNS } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT sp.id::int AS id, sp.number, erp.product_label(sp.product_id) AS product, l.pieces, l.weight_kg::text AS "weightKg", vr.number AS "returnNumber",
              vr.id::int AS "returnId", to_char(vr.return_date, 'YYYY-MM-DD') AS "returnDate", v.legal_name AS vendor, g.number AS "grnNumber", g.id::int AS "grnId",
              sp.rate::text AS rate, sp.rate_basis AS "rateBasis", sp.value::text AS value
         FROM erp.vendor_return_line l JOIN erp.vendor_return vr ON vr.id = l.return_id JOIN erp.vendor v ON v.id = vr.vendor_id
         JOIN erp.stock_piece sp ON sp.id = l.piece_id JOIN erp.grn g ON g.id = l.grn_id
        WHERE vr.settlement = 'debit_note' ORDER BY vr.id, l.line_no`,
    );
    return redactMoney({ bars: rows, may: { money: may(request, 'cost.view') } }, may(request, 'cost.view'));
  });

  app.get<{ Params: { id: number } }>('/vendor-returns/:id', { config: { permission: READ_GRNS }, schema: { params: idParams } }, async (request) => {
    const head = await app.db.query(`${returnList.replace('SELECT vr.id::int AS id,', `SELECT vr.note, vr.vendor_id::int AS "vendorId", v.gstin AS "vendorGstin", vr.created_at AS "createdAt", vr.id::int AS id,`)} WHERE vr.id = $1`, [request.params.id]);
    if (!head.rows[0]) throw notFound('return challan');
    const lines = await app.db.query(
      `SELECT l.line_no AS "lineNo", sp.id::int AS "pieceId", sp.number, erp.product_label(sp.product_id) AS product, p.code AS "productCode", l.pieces, l.weight_kg::text AS "weightKg",
              trim_scale(sp.length_mm)::text AS "lengthMm", sp.heat_no AS "heatNo", g.number AS "grnNumber", g.id::int AS "grnId", g.challan_no AS "challanNo",
              coalesce(o.number, o.draft_number) AS "poNumber",
              (SELECT q.reason FROM erp.qc_mark q WHERE q.piece_id = sp.id AND q.action = 'reject' ORDER BY q.id DESC LIMIT 1) AS "rejectReason"
         FROM erp.vendor_return_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id JOIN erp.product p ON p.id = sp.product_id JOIN erp.grn g ON g.id = l.grn_id
         LEFT JOIN erp.grn_line gl ON gl.id = sp.grn_line_id LEFT JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id LEFT JOIN erp.purchase_order o ON o.id = pol.po_id
        WHERE l.return_id = $1 ORDER BY l.line_no`,
      [request.params.id],
    );
    const r = head.rows[0];
    return { challan: { ...r, settlementLabel: SETTLEMENT_WORDS[r.settlement as string] }, lines: lines.rows };
  });

  // Q10: a simple return challan — vehicle, LR, e-way bill number; no customer data. Takes the bars out of stock.
  app.post<{ Body: Record<string, unknown> }>('/vendor-returns', { config: { permission: 'vendor_return.create' }, schema: { body: { type: 'object' } } }, async (request, reply) => {
    const b = request.body;
    const errors: FieldErrors = {};
    const vendorId = typeof b.vendorId === 'number' && Number.isSafeInteger(b.vendorId) && b.vendorId > 0 ? b.vendorId : null;
    if (!vendorId) errors.vendorId = 'Choose the vendor.';
    const vehicleNo = clean(b.vehicleNo).toUpperCase();
    if (!vehicleNo) errors.vehicleNo = 'Enter the vehicle number.';
    else if (vehicleNo.length > 20) errors.vehicleNo = 'The vehicle number is longer than 20 characters.';
    const lrNo = clean(b.lrNo) || null;
    if (lrNo && lrNo.length > 40) errors.lrNo = 'The LR number is longer than 40 characters.';
    const ewayBillNo = clean(b.ewayBillNo).replace(/\s/g, '') || null;
    if (ewayBillNo && !/^\d{12}$/.test(ewayBillNo)) errors.ewayBillNo = 'An e-way bill number has 12 digits.';
    const settlement = clean(b.settlement);
    if (!['replacement', 'debit_note'].includes(settlement)) errors.settlement = 'Choose what the vendor does: replace the bars, or a debit note.';
    const note = clean(b.note) || null;
    if (note && note.length > 500) errors.note = 'The note is longer than 500 characters.';
    let ids: number[] = [];
    try {
      ids = pieceIds(b.pieceIds);
    } catch (e) {
      if (e instanceof FieldsError) Object.assign(errors, e.fields);
      else throw e;
    }
    if (Object.keys(errors).length) throw new FieldsError(errors);
    const today = todayIn(app);
    const created = await withActor(app.db, actorOf(request), async (db) => {
      for (const p of [...ids].sort((x, y) => x - y)) await db.query('SELECT 1 FROM erp.stock_piece WHERE id = $1 FOR UPDATE', [p]);
      const problems = await db.query<{ number: string; location: string | null; vendor: number | null; source: string }>(
        `SELECT sp.number, erp.piece_location(sp.id) AS location, g.vendor_id::int AS vendor, sp.source FROM erp.stock_piece sp
           LEFT JOIN erp.grn_line gl ON gl.id = sp.grn_line_id LEFT JOIN erp.grn g ON g.id = gl.grn_id WHERE sp.id = ANY($1::bigint[]) ORDER BY sp.number`,
        [ids],
      );
      if (problems.rows.length !== ids.length) throw notFound('bar');
      const wrong = problems.rows.flatMap((p) =>
        p.location !== 'rejected' ? [`Bar ${p.number} is ${p.location ? LOCATION_WORDS[p.location as Location] : 'no longer in stock'}: only rejected bars go back (Q10).`]
          : p.vendor !== vendorId ? [`Bar ${p.number} did not come from this vendor (Q10).`] : []);
      if (wrong.length) throw new FieldsError({ bars: wrong.join('\n') }, 'These bars cannot go on this challan:');
      const doc = await nextDocumentNumber(db, 'vendor_return', 'vendor_return', today, request.user!.id);
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO erp.vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, lr_no, eway_bill_no, settlement, note, created_by)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11) RETURNING id::int AS id`,
        [await companyId(db), doc.formatted, doc.id, today, vendorId, vehicleNo, lrNo, ewayBillNo, settlement, note, request.user!.id],
      );
      await db.query('SELECT erp.vendor_return_write($1, $2::bigint[], $3)', [rows[0]!.id, ids, request.user!.id]);
      return { id: rows[0]!.id, number: doc.formatted };
    }).catch(rethrowDb);
    return reply.code(201).send(created);
  });

  // =====================================================================================================
  // Heat number and MTC (Q07, O08)
  // =====================================================================================================
  for (const all of [false, true]) app.get<{ Querystring: { q?: string; page?: number; pageSize?: number } }>(
    all ? '/mtc/export.xlsx' : '/mtc',
    { config: { permission: 'stock.view' }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 }, page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 200 }, sort: { type: 'string', maxLength: 30 }, dir: { type: 'string', enum: ['asc', 'desc'] } } } } },
    async (request, reply) => {
      const q = clean(request.query.q);
      const { page, pageSize } = paging(request.query);
      const where = `($1 = '' OR d.heat_no ILIKE $2 OR d.heat_key = erp.heat_key($1) OR d.file_name ILIKE $2
                      OR EXISTS (SELECT 1 FROM erp.mtc_link k JOIN erp.stock_piece sp ON sp.id = k.piece_id WHERE k.mtc_id = d.id AND sp.number ILIKE $2))`;
      const { rows } = await app.db.query(
        `SELECT d.id::int AS id, d.heat_no AS "heatNo", d.file_name AS "fileName", d.size_bytes AS size, d.note, u.full_name AS "uploadedBy", d.uploaded_at AS "uploadedAt",
                (SELECT count(*)::int FROM erp.mtc_link k WHERE k.mtc_id = d.id) AS bars,
                (SELECT string_agg(DISTINCT erp.product_label(sp.product_id), ', ') FROM erp.mtc_link k JOIN erp.stock_piece sp ON sp.id = k.piece_id WHERE k.mtc_id = d.id) AS products
           FROM erp.mtc_document d JOIN erp.app_user u ON u.id = d.uploaded_by WHERE ${where} ORDER BY d.id DESC ${all ? '' : 'LIMIT $3 OFFSET $4'}`,
        all ? [q, likePattern(q)] : [q, likePattern(q), pageSize, (page - 1) * pageSize],
      );
      if (all) {
        return sendWorkbook(reply, 'mtc.xlsx', 'MTC', [['Heat no.', 'heatNo'], ['File', 'fileName'], ['Bars', 'bars'], ['Products', 'products'], ['Attached by', 'uploadedBy'], ['Note', 'note']], rows);
      }
      const total = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.mtc_document d WHERE ${where}`, [q, likePattern(q)]);
      return { mtcs: rows, total: total.rows[0]!.n, page, pageSize, may: { attach: may(request, 'mtc.attach') } };
    },
  );

  app.get<{ Params: { id: number } }>('/mtc/:id', { config: { permission: 'stock.view' }, schema: { params: idParams } }, async (request) => {
    const head = await app.db.query(
      `SELECT d.id::int AS id, d.heat_no AS "heatNo", d.file_name AS "fileName", d.size_bytes AS size, d.note, u.full_name AS "uploadedBy", d.uploaded_at AS "uploadedAt"
         FROM erp.mtc_document d JOIN erp.app_user u ON u.id = d.uploaded_by WHERE d.id = $1`,
      [request.params.id],
    );
    if (!head.rows[0]) throw notFound('MTC');
    const bars = await app.db.query(`SELECT ${BAR_COLUMNS} ${BAR_FROM} JOIN erp.mtc_link k ON k.piece_id = sp.id WHERE k.mtc_id = $1 ORDER BY sp.number`, [request.params.id]);
    return redactMoney({ mtc: head.rows[0], bars: bars.rows.map(barRow), may: { attach: may(request, 'mtc.attach') } }, may(request, 'cost.view'));
  });

  // The bars an MTC of this heat can be linked to: bars of the same heat (spaces and capitals ignored) and bars with
  // no heat number yet, still in stock; those "MTC pending" first.
  app.get<{ Querystring: { heat?: string } }>(
    '/mtc/candidates',
    { config: { permission: 'mtc.attach' }, schema: { querystring: { type: 'object', properties: { heat: { type: 'string', maxLength: 40 } } } } },
    async (request) => {
      const heat = clean(request.query.heat);
      if (!heat) return { bars: [] };
      const { rows } = await app.db.query(
        `SELECT ${BAR_COLUMNS}, (sp.heat_no IS NULL) AS "noHeat" ${BAR_FROM}
          WHERE b.piece_id IS NOT NULL AND (erp.heat_key(sp.heat_no) = erp.heat_key($1) OR sp.heat_no IS NULL)
            AND NOT EXISTS (SELECT 1 FROM erp.mtc_link k JOIN erp.mtc_document d ON d.id = k.mtc_id WHERE k.piece_id = sp.id AND d.heat_key = erp.heat_key($1))
          ORDER BY sp.heat_no IS NULL, sp.mtc_pending DESC, sp.number LIMIT 500`,
        [heat],
      );
      return redactMoney({ bars: rows.map(barRow) }, may(request, 'cost.view'));
    },
  );

  function readMtcFile(fileName: unknown, fileBase64: unknown): { name: string; type: string; data: Buffer } {
    const name = clean(fileName).replace(/[\\/]/g, '_');
    if (!name) throw new FieldsError({ document: 'Choose the MTC file.' });
    if (typeof fileBase64 !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(fileBase64)) throw new FieldsError({ document: 'The file did not arrive in one piece. Choose it again.' });
    const data = Buffer.from(fileBase64, 'base64');
    if (data.length === 0) throw new FieldsError({ document: 'The file is empty.' });
    if (data.length > MAX_MTC_BYTES) throw new FieldsError({ document: 'The file is larger than 10 MB. Scan it again at a lower resolution.' });
    const type = data.subarray(0, 5).toString('hex') === '255044462d' ? 'application/pdf' : data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' : data.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : null;
    if (!type) throw new FieldsError({ document: 'Only a PDF, JPG or PNG file is accepted (checked by its content, not its name).' });
    return { name: name.slice(0, 255), type, data };
  }

  async function linkBars(db: pg.PoolClient, mtcId: number, ids: number[], userId: number): Promise<number> {
    for (const p of [...ids].sort((x, y) => x - y)) await db.query('SELECT 1 FROM erp.stock_piece WHERE id = $1 FOR UPDATE', [p]);
    const { rows } = await db.query<{ n: number }>('SELECT erp.mtc_attach($1, $2::bigint[], $3) AS n', [mtcId, ids, userId]);
    return rows[0]!.n;
  }

  // Q07, O08: the MTC file of one heat, linked to the bars of that heat; their "MTC pending" is cleared.
  app.post<{ Body: Record<string, unknown> }>(
    '/mtc',
    { config: { permission: 'mtc.attach' }, bodyLimit: MTC_BODY_LIMIT, schema: { body: { type: 'object', properties: { fileBase64: { type: 'string', maxLength: MTC_BODY_LIMIT } } } } },
    async (request, reply) => {
      const b = request.body;
      const heatNo = clean(b.heatNo);
      const errors: FieldErrors = {};
      if (!heatNo) errors.heatNo = 'Enter the heat number printed on the MTC.';
      else if (heatNo.length > 40) errors.heatNo = 'The heat number is longer than 40 characters.';
      const note = clean(b.note) || null;
      if (note && note.length > 300) errors.note = 'The note is longer than 300 characters.';
      let file: ReturnType<typeof readMtcFile> | null = null;
      let ids: number[] = [];
      try {
        file = readMtcFile(b.fileName, b.fileBase64);
      } catch (e) {
        if (e instanceof FieldsError) Object.assign(errors, e.fields);
        else throw e;
      }
      try {
        ids = pieceIds(b.pieceIds);
      } catch (e) {
        if (e instanceof FieldsError) Object.assign(errors, e.fields);
        else throw e;
      }
      if (Object.keys(errors).length) throw new FieldsError(errors);
      const out = await withActor(app.db, actorOf(request), async (db) => {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO erp.mtc_document (company_id, heat_no, file_name, content_type, content, note, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::int AS id`,
          [await companyId(db), heatNo, file!.name, file!.type, file!.data, note, request.user!.id],
        );
        const n = await linkBars(db, rows[0]!.id, ids, request.user!.id);
        return { id: rows[0]!.id, linked: n };
      }).catch(rethrowDb);
      return reply.code(201).send({ ...out, message: `MTC of heat ${heatNo} attached to ${out.linked} ${out.linked === 1 ? 'bar' : 'bars'}; “MTC pending” is cleared on them.` });
    },
  );

  // More bars of the same heat arrive later (another GRN): link them to the MTC already on file.
  app.post<{ Params: { id: number }; Body: { pieceIds?: unknown } }>(
    '/mtc/:id/link',
    { config: { permission: 'mtc.attach' }, schema: { params: idParams, body: { type: 'object' } } },
    async (request) => {
      const ids = pieceIds(request.body.pieceIds);
      const n = await withActor(app.db, actorOf(request), async (db) => {
        const { rows } = await db.query('SELECT 1 FROM erp.mtc_document WHERE id = $1', [request.params.id]);
        if (!rows[0]) throw notFound('MTC');
        return linkBars(db, request.params.id, ids, request.user!.id);
      }).catch(rethrowDb);
      return { ok: true, linked: n };
    },
  );

  // Opening an MTC is in the activity log (as a weighbridge photo or cheque copy).
  app.get<{ Params: { id: number; name: string } }>(
    '/mtc-files/:id/:name',
    { config: { permission: 'stock.view' }, schema: { params: { type: 'object', properties: { id, name: { type: 'string', maxLength: 300 } } } } },
    async (request, reply) => {
      const user = request.user!;
      const { rows } = await app.db.query<{ file_name: string; content_type: string; content: Buffer; heat_no: string }>(
        'SELECT file_name, content_type, content, heat_no FROM erp.mtc_document WHERE id = $1',
        [request.params.id],
      );
      const d = rows[0];
      if (!d) throw new FlowError(404, 'No such file.');
      await withActor(app.db, actorOf(request, 'MTC opened'), (db) =>
        db.query(
          `INSERT INTO erp.activity_log (user_id, ip, user_agent, table_name, record_id, action, changes, reason)
           VALUES ($1, $2, $3, 'mtc_document', $4, 'view', $5, 'MTC opened')`,
          [user.id, request.ip, request.headers['user-agent'] ?? null, String(request.params.id), JSON.stringify({ file_name: { old: d.file_name }, heat_no: { old: d.heat_no } })],
        ),
      );
      const safeName = d.file_name.replace(/[^A-Za-z0-9._ -]/g, '_');
      return reply.header('content-type', d.content_type).header('content-disposition', `inline; filename="${safeName}"`).send(d.content);
    },
  );

  // =====================================================================================================
  // GRN reversal (N08)
  // =====================================================================================================
  app.get<{ Querystring: { status?: string; page?: number; pageSize?: number } }>(
    '/grn-reversals',
    { config: { permission: READ_GRNS }, schema: { querystring: { type: 'object', properties: { status: { type: 'string', enum: ['', 'requested', 'posted', 'refused'] }, page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 200 }, sort: { type: 'string', maxLength: 30 }, dir: { type: 'string', enum: ['asc', 'desc'] } } } } },
    async (request) => {
      const { page, pageSize } = paging(request.query);
      const status = clean(request.query.status);
      const { rows } = await app.db.query(
        `SELECT r.id::int AS id, r.status, r.number, r.reason, g.id::int AS "grnId", g.number AS "grnNumber", v.legal_name AS vendor, g.challan_no AS "challanNo",
                u.full_name AS "requestedBy", r.requested_at AS "requestedAt", d.full_name AS "decidedBy", r.decided_at AS "decidedAt", r.decision_note AS "decisionNote"
           FROM erp.grn_reversal r JOIN erp.grn g ON g.id = r.grn_id JOIN erp.vendor v ON v.id = g.vendor_id JOIN erp.app_user u ON u.id = r.requested_by
           LEFT JOIN erp.app_user d ON d.id = r.decided_by WHERE ($1 = '' OR r.status = $1) ORDER BY r.id DESC LIMIT $2 OFFSET $3`,
        [status, pageSize, (page - 1) * pageSize],
      );
      const total = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.grn_reversal r WHERE ($1 = '' OR r.status = $1)`, [status]);
      return { reversals: rows.map((r) => ({ ...r, statusLabel: REVERSAL_STATUS_WORDS[r.status as string] })), total: total.rows[0]!.n, page, pageSize };
    },
  );

  // Anyone who records GRNs asks, with the reason; the Owners are alerted.
  app.post<{ Params: { id: number }; Body: { reason?: string } }>(
    '/grns/:id/reversal',
    { config: { permission: 'grn.reversal.request' }, schema: { params: idParams, body: { type: 'object', properties: { reason: { type: 'string', maxLength: 300 } } } } },
    async (request, reply) => {
      const reason = clean(request.body.reason);
      if (!reason) throw new FieldsError({ reason: 'Say what is wrong with the GRN (N08).' });
      const out = await withActor(app.db, actorOf(request, reason), async (db) => {
        const g = (await db.query<{ status: string; label: string }>(
          `SELECT g.status, g.number || ' (' || v.legal_name || ', challan ' || g.challan_no || ')' AS label FROM erp.grn g JOIN erp.vendor v ON v.id = g.vendor_id WHERE g.id = $1 FOR UPDATE OF g`,
          [request.params.id],
        )).rows[0];
        if (!g) throw notFound('GRN');
        if (g.status !== 'posted') throw new FlowError(409, 'Only a posted GRN is reversed; a draft is cancelled instead (N08).');
        const open = await db.query('SELECT 1 FROM erp.grn_reversal WHERE grn_id = $1 AND status = $2', [request.params.id, 'requested']);
        if (open.rows[0]) throw new FlowError(409, 'A reversal of this GRN is already waiting for an Owner.');
        const { rows } = await db.query<{ id: number }>(
          'INSERT INTO erp.grn_reversal (company_id, grn_id, reason, requested_by) VALUES ($1, $2, $3, $4) RETURNING id::int AS id',
          [await companyId(db), request.params.id, reason, request.user!.id],
        );
        await db.query(`INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ('grn_reversal', 'grn', $1, $2)`,
          [request.params.id, `${request.user!.fullName} asks to reverse ${g.label}. Reason: ${reason}`.slice(0, 2000)]);
        return { id: rows[0]!.id };
      }).catch(rethrowDb);
      return reply.code(201).send(out);
    },
  );

  // The Owner reverses, on the version seen (N08): its own number, the bars out of stock, the order quantities back.
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/grn-reversals/:id/reverse',
    { config: { permission: 'purchase.grn.reverse' }, schema: { params: idParams, body: { type: 'object', properties: { version: { type: 'string', maxLength: 100 } } } } },
    async (request) =>
      withActor(app.db, actorOf(request), async (db) => {
        const r = await lockReversal(db, request.params.id);
        await requireReviewed(db, 'grn_reversal', request.params.id, request.body.version);
        if (r.status !== 'requested') throw new FlowError(409, 'This reversal has already been decided.');
        const problems = (await db.query<{ p: string[] }>('SELECT erp.grn_reversal_problems($1) AS p', [r.grnId])).rows[0]!.p;
        if (problems.length) throw new FieldsError({ reverse: problems.join('\n') }, 'The GRN cannot be reversed:');
        const today = todayIn(app);
        const doc = await nextDocumentNumber(db, 'grn_reversal', 'grn_reversal', today, request.user!.id);
        await db.query(`SELECT set_config('erp.grn_reverse', $1, true)`, [String(request.params.id)]);
        await db.query(
          `UPDATE erp.grn_reversal SET status = 'posted', number = $2, document_number_id = $3, reversal_date = $4::date, decided_by = $5, decided_at = now(), approved_version = $6 WHERE id = $1`,
          [request.params.id, doc.formatted, doc.id, today, request.user!.id, request.body.version],
        );
        await db.query('SELECT erp.grn_reverse_write($1, $2)', [request.params.id, request.user!.id]);
        await db.query(`SELECT set_config('erp.grn_reverse', '', true)`);
        return { status: 'posted', number: doc.formatted, message: `${r.grnNumber} is reversed by ${doc.formatted}: its bars are out of stock and the order quantities are back. Enter the goods again on a new GRN (N08).` };
      }).catch(rethrowDb),
  );

  app.post<{ Params: { id: number }; Body: { version?: string; note?: string } }>(
    '/grn-reversals/:id/refuse',
    { config: { permission: 'purchase.grn.reverse' }, schema: { params: idParams, body: { type: 'object', properties: { version: { type: 'string', maxLength: 100 }, note: { type: 'string', maxLength: 300 } } } } },
    async (request) => {
      const note = clean(request.body.note);
      if (!note) throw new FieldsError({ note: 'Say why the GRN is not reversed.' });
      await withActor(app.db, actorOf(request, note), async (db) => {
        const r = await lockReversal(db, request.params.id);
        await requireReviewed(db, 'grn_reversal', request.params.id, request.body.version);
        if (r.status !== 'requested') throw new FlowError(409, 'This reversal has already been decided.');
        await db.query(`UPDATE erp.grn_reversal SET status = 'refused', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [request.params.id, request.user!.id, note]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // =====================================================================================================
  // P13: proposed requisitions from the reorder levels, now that stock exists
  // =====================================================================================================
  app.get('/requisitions/proposals', { config: { permission: READ_REQUISITIONS } }, async (request) => {
    const lines = await proposeReorderLines(app.db, MAIN_STOCK);
    // What is already asked for (open requisitions and orders), so nobody asks twice without seeing it.
    const asked = lines.length
      ? await app.db.query<{ product: number; reqs: string | null; docs: string | null }>(
        `SELECT p.id::int AS product,
                (SELECT string_agg(DISTINCT coalesce(q.number, 'draft requisition'), ', ') FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id
                  WHERE l.product_id = p.id AND q.status IN ('draft', 'submitted')) AS reqs,
                (SELECT string_agg(DISTINCT coalesce(o.number, o.draft_number, 'draft order'), ', ') FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id
                  WHERE l.product_id = p.id AND o.status IN ('draft', 'confirmed', 'sent', 'partially_received') AND l.closed_at IS NULL AND l.received_qty < l.quantity) AS docs
           FROM erp.product p WHERE p.id = ANY($1::bigint[])`,
        [lines.map((l) => Number(l.productId))],
      )
      : { rows: [] as { product: number; reqs: string | null; docs: string | null }[] };
    const byProduct = new Map(asked.rows.map((r) => [r.product, r]));
    // Owner, 17 Nov 2026: bars on QC hold count as stock; their quantity is shown as its own column.
    const held = lines.length
      ? new Map((await app.db.query<{ id: number; held: string }>(`SELECT id::int AS id, trim_scale(erp.reorder_held(id))::text AS held FROM erp.product WHERE id = ANY($1::bigint[])`, [lines.map((l) => Number(l.productId))])).rows.map((r) => [r.id, r.held]))
      : new Map<number, string>();
    const proposals = lines.map((l) => ({ ...l, productId: Number(l.productId), held: held.get(Number(l.productId)) ?? '0', openRequisitions: byProduct.get(Number(l.productId))?.reqs ?? null, openOrders: byProduct.get(Number(l.productId))?.docs ?? null }));
    return { proposals, total: proposals.length, may: { create: may(request, 'purchase.requisition.create') } };
  });

  // One click: the ticked proposals become one DRAFT requisition (never submitted automatically).
  app.post<{ Body: { productIds?: unknown; leadDays?: unknown } }>(
    '/requisitions/from-proposals',
    { config: { permission: 'purchase.requisition.create' }, schema: { body: { type: 'object' } } },
    async (request, reply) => {
      const ids = pieceIds(request.body.productIds, 'products');
      const id_ = await withActor(app.db, actorOf(request), async (db) =>
        draftReorderRequisition(db, MAIN_STOCK, { companyId: await companyId(db), userId: request.user!.id, today: todayIn(app), leadDays: 7, only: ids })).catch(rethrowDb);
      if (id_ === null) throw new FlowError(409, 'None of the chosen products is below its reorder level any more. Open the list again.');
      return reply.code(201).send({ id: id_ });
    },
  );
}

async function lockReversal(db: pg.PoolClient, id: number): Promise<{ status: string; grnId: number; grnNumber: string }> {
  const { rows } = await db.query<{ status: string; grnId: number; grnNumber: string }>(
    `SELECT r.status, r.grn_id::int AS "grnId", g.number AS "grnNumber" FROM erp.grn_reversal r JOIN erp.grn g ON g.id = r.grn_id WHERE r.id = $1 FOR UPDATE OF r`,
    [id],
  );
  if (!rows[0]) throw notFound('reversal');
  // The GRN, its lines, its bars and the orders it received against: nothing changes between the check and the reversal.
  await db.query('SELECT 1 FROM erp.grn WHERE id = $1 FOR UPDATE', [rows[0].grnId]);
  await db.query('SELECT 1 FROM erp.grn_line WHERE grn_id = $1 ORDER BY id FOR UPDATE', [rows[0].grnId]);
  await db.query('SELECT 1 FROM erp.stock_piece WHERE grn_line_id IN (SELECT id FROM erp.grn_line WHERE grn_id = $1) ORDER BY id FOR UPDATE', [rows[0].grnId]);
  await db.query(
    `SELECT 1 FROM erp.purchase_order WHERE id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = $1) ORDER BY id FOR UPDATE`,
    [rows[0].grnId],
  );
  await db.query(
    `SELECT 1 FROM erp.purchase_order_line WHERE po_id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = $1) ORDER BY id FOR UPDATE`,
    [rows[0].grnId],
  );
  return rows[0];
}
