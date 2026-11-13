// Phase 3b1 — goods receipt (GRN): N01–N06, N09, Q01, Q03–Q06, Q11, O09, O14 and N04 (a GRN against a draft order).
//
//   purchase.receive         make, change and post a GRN; attach the weighbridge photo (Owners, Accounts head, Accounts,
//                            Sales, Purchase, Stores & dispatch)
//   purchase.weight.approve  approve a weight outside the tolerance — never the person who made or posts the GRN (Q05)
//   purchase.order.create    accept goods above the order up to the first limit (Purchase, Owners); above it an Owner (O14)
//   purchase.order.approve   approve receiving without a purchase order (Owners, N03)
//   cost.view                see and change rates and values (a changed rate needs a reason and is flagged, N09)
//   reading                  purchase.receive or report.view; History activity.log.view
// Nothing is deleted: a draft is cancelled with a reason; a posted GRN is corrected by a reversal (3b2).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { exactChanges, readable } from '../humanize.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { BASIS_WORDS, idOf, isoDate, needReason, notFound, RATE_BASES, refreshGst, UNIT_WORDS, type RateBasis, type Unit } from '../purchase/lines.js';
import { requireReviewed } from '../review.js';
import { activeRacks, checkPiece, loadStockProducts, LOCATION_WORDS, LOCATIONS, parseKgValue, parseRateValue, SPLIT_MODES, SPLIT_WORDS, type Location, type PieceInput, type SplitMode } from '../stock/rules.js';
import { may } from './customers.js';
import { qty } from './requisitions.js';
import { todayIn } from './vendors.js';

export const READ_GRNS = 'any:purchase.receive|report.view';
const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const versionBody = { type: 'object', properties: { version: { type: 'string', maxLength: 100 }, note: { type: 'string', maxLength: 300 } } };
/** One weighbridge photo, base64 (PDF/JPG/PNG at most 5 MB, checked by its content). */
const MAX_DOC_BYTES = 5 * 1024 * 1024;
const DOC_BODY_LIMIT = Math.ceil((MAX_DOC_BYTES * 4) / 3) + 64 * 1024;
const MAX_LINES = 100;
const MAX_PIECES = 500;

export const GRN_STATUS_WORDS: Record<string, string> = { draft: 'Draft', waiting: 'Waiting for approval', posted: 'Posted', cancelled: 'Cancelled' };
export const GRN_APPROVAL_WORDS: Record<string, string> = { not_needed: '', pending: 'Waiting', approved: 'Approved' };

interface LineInput {
  poLineId: number | null;
  productId: number;
  unit: Unit;
  rateBasis: RateBasis | null;
  rate: string | null;
  rateReason: string | null;
  location: Location;
  splitMode: SplitMode;
  bundle: boolean;
  vendorWeightKg: string | null;
  actualWeightKg: string | null;
  heatNo: string | null;
  note: string | null;
  pieces: PieceInput[];
}
interface Header {
  vendorId: number;
  challanNo: string;
  challanDate: string;
  withoutPo: boolean;
  noPoReason: string | null;
  note: string | null;
}

export function registerGrnRoutes(app: FastifyInstance): void {
  // ---------- the register (N01) ----------
  const LIST_COLUMNS = `g.id::int AS id, g.number, g.status, to_char(g.grn_date, 'YYYY-MM-DD') AS "grnDate", g.challan_no AS "challanNo",
         to_char(g.challan_date, 'YYYY-MM-DD') AS "challanDate", v.code AS "vendorCode", v.legal_name AS vendor, g.without_po AS "withoutPo",
         g.weight_approval AS "weightApproval", g.over_approval AS "overApproval",
         (SELECT count(*)::int FROM erp.grn_line l WHERE l.grn_id = g.id) AS lines,
         (SELECT string_agg(DISTINCT erp.product_label(l.product_id), ', ') FROM erp.grn_line l WHERE l.grn_id = g.id) AS products,
         (SELECT string_agg(DISTINCT coalesce(o.number, o.draft_number, 'draft order'), ', ') FROM erp.grn_line l JOIN erp.purchase_order_line pl ON pl.id = l.po_line_id
            JOIN erp.purchase_order o ON o.id = pl.po_id WHERE l.grn_id = g.id) AS orders,
         (SELECT coalesce(sum(l.actual_weight_kg), 0)::text FROM erp.grn_line l WHERE l.grn_id = g.id) AS "actualKg",
         (SELECT sum(l.value)::text FROM erp.grn_line l WHERE l.grn_id = g.id) AS value,
         EXISTS (SELECT 1 FROM erp.grn_line l WHERE l.grn_id = g.id AND l.rate IS NULL) AS "ratePending",
         u.full_name AS "createdBy"`;
  const listQuery = {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 100 },
      status: { type: 'string', enum: ['', 'draft', 'waiting', 'posted', 'cancelled'] },
      from: { type: 'string', maxLength: 10 },
      to: { type: 'string', maxLength: 10 },
      page: { type: 'integer', minimum: 1, maximum: 100000 },
      pageSize: { type: 'integer', minimum: 1, maximum: 200 },
      // The list screen sends its sort; the register keeps its own order.
      sort: { type: 'string', maxLength: 30 },
      dir: { type: 'string', enum: ['asc', 'desc'] },
    },
  };
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; status?: string; from?: string; to?: string; page?: number; pageSize?: number } }>(
      all ? '/grns/export.xlsx' : '/grns',
      { config: { permission: READ_GRNS }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const q = clean(request.query.q);
        const from = isoDate(request.query.from);
        const to = isoDate(request.query.to);
        const { page, pageSize } = paging(request.query);
        const where = `($1 = '' OR g.number ILIKE $2 OR g.challan_no ILIKE $2 OR v.legal_name ILIKE $2 OR v.code ILIKE $2
                        OR EXISTS (SELECT 1 FROM erp.grn_line l WHERE l.grn_id = g.id AND erp.product_label(l.product_id) ILIKE $2))
                       AND ($3 = '' OR g.status = $3) AND ($4::date IS NULL OR g.grn_date >= $4::date) AND ($5::date IS NULL OR g.grn_date <= $5::date)`;
        const params = [q, likePattern(q), clean(request.query.status), from, to];
        const money = may(request, 'cost.view');
        const { rows } = await app.db.query(
          `SELECT ${LIST_COLUMNS} FROM erp.grn g JOIN erp.vendor v ON v.id = g.vendor_id JOIN erp.app_user u ON u.id = g.created_by
            WHERE ${where} ORDER BY g.number IS NULL DESC, g.id DESC ${all ? '' : 'LIMIT $6 OFFSET $7'}`,
          all ? params : [...params, pageSize, (page - 1) * pageSize],
        );
        const shown = rows.map((r) => ({ ...r, statusLabel: GRN_STATUS_WORDS[r.status as string], value: money ? r.value : null }));
        if (all) {
          return sendWorkbook(reply, 'grn-register.xlsx', 'GRNs', [
            ['GRN', 'number'], ['Status', 'statusLabel'], ['Date', 'grnDate'], ['Vendor', 'vendor'], ['Challan', 'challanNo'], ['Challan date', 'challanDate'],
            ['Orders', 'orders'], ['Products', 'products'], ['Actual kg', 'actualKg'], ...(money ? ([['Value ₹', 'value']] as [string, string][]) : []), ['Made by', 'createdBy'],
          ], shown);
        }
        const total = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.grn g JOIN erp.vendor v ON v.id = g.vendor_id WHERE ${where}`, params);
        return { grns: shown, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'purchase.receive'), money } };
      },
    );
  }

  // ---------- pickers ----------
  // The vendors with something still to receive (N01), and every active supplier for receiving without an order (N03).
  app.get('/grns/vendor-choices', { config: { permission: 'purchase.receive' } }, async () => {
    const { rows } = await app.db.query(
      `SELECT v.id::int AS id, v.code, v.legal_name AS name, v.is_unregistered AS unregistered,
              EXISTS (SELECT 1 FROM erp.purchase_order o JOIN erp.purchase_order_line l ON l.po_id = o.id
                       WHERE o.vendor_id = v.id AND o.status IN ('draft', 'confirmed', 'sent', 'partially_received') AND l.received_qty < l.quantity) AS "hasOpen"
         FROM erp.vendor v WHERE v.status = 'active'
          AND EXISTS (SELECT 1 FROM unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t WHERE 'material_purchase' = ANY (e.uses))
        ORDER BY 5 DESC, v.legal_name`,
    );
    return { vendors: rows };
  });

  // The vendor's open order lines (draft orders too, N04): ordered, received so far, balance, rate and basis (O02).
  app.get<{ Querystring: { vendorId?: number } }>(
    '/grns/open-lines',
    { config: { permission: 'purchase.receive' }, schema: { querystring: { type: 'object', required: ['vendorId'], properties: { vendorId: id } } } },
    async (request) => {
      const money = may(request, 'cost.view');
      const { rows } = await app.db.query(
        `SELECT l.id::int AS "poLineId", o.id::int AS "poId", coalesce(o.number, o.draft_number) AS "poNumber", o.status AS "poStatus", l.line_no AS "lineNo",
                l.product_id::int AS "productId", erp.product_label(l.product_id) AS product, l.unit, l.quantity::text AS ordered, l.received_qty::text AS received,
                greatest(l.quantity - l.received_qty, 0)::text AS balance, trim_scale(l.length_mm)::text AS "lengthMm",
                -- Q06: the nominal length of a bar: the order's length, else the product's first mill length (P09).
                coalesce(trim_scale(l.length_mm), (SELECT trim_scale(m.length_mm) FROM erp.product_mill_length m WHERE m.product_id = l.product_id ORDER BY m.seq LIMIT 1))::text AS "nominalMm", l.rate::text AS rate, l.rate_basis AS "rateBasis",
                CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind"
           FROM erp.purchase_order o JOIN erp.purchase_order_line l ON l.po_id = o.id JOIN erp.product p ON p.id = l.product_id JOIN erp.shape s ON s.code = p.shape_code
          WHERE o.vendor_id = $1 AND o.status IN ('draft', 'confirmed', 'sent', 'partially_received') AND l.received_qty < l.quantity
          ORDER BY o.id, l.line_no`,
        [request.query.vendorId],
      );
      return { lines: rows.map((r) => ({ ...r, ordered: qty(r.ordered), received: qty(r.received), balance: qty(r.balance), unitWord: UNIT_WORDS[r.unit as Unit], basisWord: r.rateBasis ? BASIS_WORDS[r.rateBasis as RateBasis] : null, rate: money ? r.rate : null, draft: r.poStatus === 'draft' })) };
    },
  );

  app.get('/grns/defaults', { config: { permission: 'purchase.receive' } }, async () => {
    const [racks, settings] = await Promise.all([
      app.db.query(`SELECT id::int AS id, code, name, area FROM erp.rack WHERE is_active ORDER BY code`),
      app.db.query<{ tolerance: string; staff: string; owner: string | null }>(
        `SELECT weight_tolerance_pct::text AS tolerance, over_receipt_staff_pct::text AS staff, over_receipt_owner_pct::text AS owner FROM erp.purchase_settings WHERE company_id = $1`,
        [await companyId(app.db)],
      ),
    ]);
    return {
      today: todayIn(app),
      racks: racks.rows,
      locations: LOCATIONS.map((l) => ({ value: l, label: LOCATION_WORDS[l] })),
      splitModes: SPLIT_MODES.map((m) => ({ value: m, label: SPLIT_WORDS[m] })),
      bases: RATE_BASES.map((b) => ({ value: b, label: BASIS_WORDS[b] })),
      settings: settings.rows[0],
    };
  });

  // ---------- one GRN ----------
  async function grnBody(grnId: number, request: FastifyRequest) {
    const head = await app.db.query(
      `SELECT g.id::int AS id, g.number, g.status, to_char(g.grn_date, 'YYYY-MM-DD') AS "grnDate", g.vendor_id::int AS "vendorId", v.code AS "vendorCode",
              v.legal_name AS vendor, g.challan_no AS "challanNo", to_char(g.challan_date, 'YYYY-MM-DD') AS "challanDate", g.challan_fy AS "challanFy",
              g.without_po AS "withoutPo", g.no_po_reason AS "noPoReason", na.full_name AS "noPoApprovedBy", g.no_po_approved_at AS "noPoApprovedAt",
              g.weight_approval AS "weightApproval", wa.full_name AS "weightApprovedBy", g.weight_approved_at AS "weightApprovedAt", g.weight_note AS "weightNote",
              g.over_approval AS "overApproval", oa.full_name AS "overApprovedBy", g.over_approved_at AS "overApprovedAt",
              su.full_name AS "submittedBy", g.submitted_by::int AS "submittedById", g.submitted_at AS "submittedAt",
              pu.full_name AS "postedBy", g.posted_at AS "postedAt", g.po_note AS "poNote", g.note, g.status_reason AS "statusReason",
              u.full_name AS "createdBy", g.created_by::int AS "createdById", g.created_at AS "createdAt", erp.review_version('grn', g.id) AS version
         FROM erp.grn g JOIN erp.vendor v ON v.id = g.vendor_id JOIN erp.app_user u ON u.id = g.created_by
         LEFT JOIN erp.app_user na ON na.id = g.no_po_approved_by LEFT JOIN erp.app_user wa ON wa.id = g.weight_approved_by
         LEFT JOIN erp.app_user oa ON oa.id = g.over_approved_by LEFT JOIN erp.app_user su ON su.id = g.submitted_by
         LEFT JOIN erp.app_user pu ON pu.id = g.posted_by WHERE g.id = $1`,
      [grnId],
    );
    const g = head.rows[0];
    if (!g) throw notFound('GRN');
    const [lines, pieces, docs, problems, needs, outside, over, earlier] = await Promise.all([
      app.db.query(
        `SELECT l.id::int AS id, l.line_no AS "lineNo", l.po_line_id::int AS "poLineId", l.product_id::int AS "productId", erp.product_label(l.product_id) AS product,
                pr.code AS "productCode", l.unit, l.rate_basis AS "rateBasis", l.rate::text AS rate, l.rate_reason AS "rateReason", l.location, l.split_mode AS "splitMode",
                l.bundle, l.vendor_weight_kg::text AS "vendorWeightKg", l.actual_weight_kg::text AS "actualWeightKg", l.calc_weight_kg::text AS "calcWeightKg",
                l.received_qty::text AS "receivedQty", l.value::text AS value, l.heat_no AS "heatNo", l.note,
                coalesce(o.number, o.draft_number) AS "poNumber", o.id::int AS "poId", o.status AS "poStatus", pol.line_no AS "poLineNo",
                pol.quantity::text AS ordered, pol.received_qty::text AS "receivedBefore", pol.rate::text AS "poRate", pol.rate_basis AS "poRateBasis",
                coalesce(trim_scale(pol.length_mm), (SELECT trim_scale(m.length_mm) FROM erp.product_mill_length m WHERE m.product_id = l.product_id ORDER BY m.seq LIMIT 1))::text AS "nominalMm",
                CASE WHEN s.per = 'length' THEN 'length' WHEN pr.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind",
                (SELECT sum(w.calc_kg)::text FROM erp.grn_piece_weights(l.id) w) AS "calcPreviewKg",
                erp.grn_line_received(l.id)::text AS "receivingQty"
           FROM erp.grn_line l JOIN erp.product pr ON pr.id = l.product_id JOIN erp.shape s ON s.code = pr.shape_code
           LEFT JOIN erp.purchase_order_line pol ON pol.id = l.po_line_id LEFT JOIN erp.purchase_order o ON o.id = pol.po_id
          WHERE l.grn_id = $1 ORDER BY l.line_no`,
        [grnId],
      ),
      app.db.query(
        `SELECT p.id::int AS id, p.grn_line_id::int AS "lineId", p.seq, p.pieces, trim_scale(p.length_mm)::text AS "lengthMm", trim_scale(p.width_mm)::text AS "widthMm",
                p.length_measured AS "lengthMeasured", p.weighed_kg::text AS "weighedKg", p.rack_id::int AS "rackId", r.code AS rack, p.heat_no AS "heatNo",
                w.calc_kg::text AS "calcKg", w.weight_kg::text AS "weightKg", sp.number AS "pieceNumber", sp.length_status AS "lengthStatus", sp.value::text AS "pieceValue"
           FROM erp.grn_piece p JOIN erp.grn_line l ON l.id = p.grn_line_id LEFT JOIN erp.rack r ON r.id = p.rack_id
           LEFT JOIN LATERAL (SELECT * FROM erp.grn_piece_weights(l.id) x WHERE x.piece_id = p.id) w ON true
           LEFT JOIN erp.stock_piece sp ON sp.grn_piece_id = p.id
          WHERE l.grn_id = $1 ORDER BY l.line_no, p.seq`,
        [grnId],
      ),
      app.db.query(`SELECT d.id::int AS id, d.file_name AS "fileName", d.size_bytes AS size, u.full_name AS "uploadedBy", d.uploaded_at AS "uploadedAt"
                      FROM erp.grn_document d JOIN erp.app_user u ON u.id = d.uploaded_by WHERE d.grn_id = $1 ORDER BY d.id`, [grnId]),
      g.status === 'draft' || g.status === 'waiting' ? app.db.query<{ p: string[] }>('SELECT erp.grn_problems($1) AS p', [grnId]) : null,
      g.status === 'draft' || g.status === 'waiting' ? app.db.query<{ weight: boolean; over: string | null }>('SELECT * FROM erp.grn_needs($1)', [grnId]) : null,
      g.status === 'draft' || g.status === 'waiting'
        ? app.db.query(`SELECT line_no AS "lineNo", label, actual::text AS actual, reference::text AS reference, kind, diff_pct::text AS "diffPct", tolerance::text AS tolerance FROM erp.grn_weight_outside($1)`, [grnId])
        : null,
      g.status === 'draft' || g.status === 'waiting'
        ? app.db.query(`SELECT label, ordered::text AS ordered, before::text AS before, now_::text AS now, round(over_pct, 2)::text AS "overPct", staff_pct::text AS "staffPct", owner_pct::text AS "ownerPct"
                          FROM erp.grn_over_receipt($1) WHERE over_pct > 0`, [grnId])
        : null,
      // N02: the same challan in an earlier year only warns.
      app.db.query<{ number: string | null; fy: string }>(
        `SELECT x.number, x.challan_fy AS fy FROM erp.grn x WHERE x.vendor_id = $1 AND x.challan_key = upper(regexp_replace($2, '\\s', '', 'g')) AND x.challan_fy <> $3
            AND x.status <> 'cancelled' AND x.id <> $4 ORDER BY x.id`,
        [g.vendorId, g.challanNo, g.challanFy, grnId],
      ),
    ]);
    const money = may(request, 'cost.view');
    const me = request.user!.id;
    const status = g.status as string;
    const open = status === 'draft' || status === 'waiting';
    const n = needs?.rows[0] ?? { weight: false, over: null };
    const piecesByLine = new Map<number, Record<string, unknown>[]>();
    for (const p of pieces.rows) piecesByLine.set(p.lineId, [...(piecesByLine.get(p.lineId) ?? []), money ? p : { ...p, pieceValue: null }]);
    const isOwner = request.user!.isOwner;
    return {
      grn: {
        ...g,
        statusLabel: GRN_STATUS_WORDS[status],
        problems: problems?.rows[0]?.p ?? [],
        needsWeight: n.weight,
        needsOver: n.over,
        weightOutside: outside?.rows ?? [],
        overReceipt: over?.rows ?? [],
        challanWarnings: earlier.rows.map((e) => `The same challan number of this vendor is on ${e.number ?? 'a GRN'} of ${e.fy}: an earlier year, so it is allowed — check it is not the same challan (N02).`),
        ratePending: lines.rows.some((l) => l.rate === null && status === 'posted'),
      },
      lines: lines.rows.map((l) => ({
        ...l,
        rate: money ? l.rate : null,
        poRate: money ? l.poRate : null,
        value: money ? l.value : null,
        rateChanged: l.poLineId !== null && l.rate !== null && l.poRate !== null && l.rate !== l.poRate,
        unitWord: UNIT_WORDS[l.unit as Unit],
        basisWord: l.rateBasis ? BASIS_WORDS[l.rateBasis as RateBasis] : null,
        locationLabel: LOCATION_WORDS[l.location as Location],
        received: qty(l.receivedQty ?? l.receivingQty ?? '0'),
        pieces: piecesByLine.get(l.id) ?? [],
      })),
      documents: docs.rows,
      may: {
        money,
        edit: status === 'draft' && may(request, 'purchase.receive'),
        post: status === 'draft' && may(request, 'purchase.receive'),
        attach: open && may(request, 'purchase.receive'),
        approveWeight: status === 'waiting' && g.weightApproval === 'pending' && may(request, 'purchase.weight.approve') && me !== g.createdById && me !== g.submittedById,
        approveOver: status === 'waiting' && g.overApproval === 'pending' && (n.over === 'owner' ? isOwner : may(request, 'purchase.order.create') || isOwner),
        approveNoPo: status === 'draft' && g.withoutPo && g.noPoApprovedAt === null && may(request, 'purchase.order.approve'),
        reopen: status === 'waiting' && may(request, 'purchase.receive'),
        cancel: open && may(request, 'purchase.receive'),
        openDocument: may(request, 'purchase.receive') || may(request, 'purchase.weight.approve'),
        openOrder: may(request, 'purchase.order.create') || may(request, 'purchase.order.approve') || may(request, 'report.view'),
        history: may(request, 'activity.log.view'),
      },
    };
  }

  app.get<{ Params: { id: number } }>('/grns/:id', { config: { permission: READ_GRNS }, schema: { params: idParams } }, async (request) => grnBody(request.params.id, request));

  app.get<{ Params: { id: number } }>('/grns/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT l.id, l.at, u.full_name AS "userName", l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
         FROM erp.activity_log l LEFT JOIN erp.app_user u ON u.id = l.user_id
        WHERE (l.table_name = 'grn' AND l.record_id = $1::text)
           OR (l.table_name IN ('grn_line', 'grn_document') AND coalesce(l.changes->'grn_id'->>'new', l.changes->'grn_id'->>'old') = $1::text)
           OR (l.table_name = 'grn_line' AND l.record_id IN (SELECT id::text FROM erp.grn_line WHERE grn_id = $1))
           OR (l.table_name = 'grn_piece' AND coalesce(l.changes->'grn_line_id'->>'new', l.changes->'grn_line_id'->>'old') IN (SELECT id::text FROM erp.grn_line WHERE grn_id = $1))
        ORDER BY l.id DESC LIMIT 500`,
      [request.params.id],
    );
    const exact = rows.map(exactChanges);
    const words = await readable(app.db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
    return { entries: exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel })) };
  });

  // ---------- make, change ----------
  async function checkHeader(body: Record<string, unknown>, today: string, grnId: number | null = null): Promise<Header> {
    const errors: FieldErrors = {};
    const vendorId = idOf(body.vendorId);
    if (!vendorId) errors.vendorId = 'Choose the vendor (N01).';
    else {
      const v = await app.db.query<{ status: string }>('SELECT status FROM erp.vendor WHERE id = $1', [vendorId]);
      if (!v.rows[0]) errors.vendorId = 'Choose the vendor (N01).';
    }
    const challanNo = clean(body.challanNo);
    if (!challanNo) errors.challanNo = 'Enter the vendor’s challan number (N01).';
    else if (challanNo.length > 40) errors.challanNo = 'The challan number is longer than 40 characters.';
    const challanDate = isoDate(body.challanDate);
    if (!challanDate) errors.challanDate = 'Enter the challan date (N01).';
    else if (challanDate > today) errors.challanDate = 'The challan date cannot be after today.';
    // N02: the same vendor + challan number (spaces and capitals ignored) once per financial year; a cancelled GRN frees it.
    if (vendorId && challanNo && challanDate && !errors.challanDate) {
      const dup = await app.db.query<{ number: string | null }>(
        `SELECT g.number FROM erp.grn g WHERE g.vendor_id = $1 AND g.challan_key = upper(regexp_replace($2, '\\s', '', 'g'))
            AND g.challan_fy = erp.financial_year_label($3::date) AND g.status <> 'cancelled' AND ($4::bigint IS NULL OR g.id <> $4) LIMIT 1`,
        [vendorId, challanNo, challanDate, grnId],
      );
      if (dup.rows[0]) errors.challanNo = `This vendor’s challan ${challanNo} is already on ${dup.rows[0].number ?? 'a draft GRN'} of the same financial year (N02).`;
    }
    const withoutPo = body.withoutPo === true;
    const noPoReason = clean(body.noPoReason) || null;
    if (withoutPo && !noPoReason) errors.noPoReason = 'Say why the goods come without a purchase order (N03).';
    if (noPoReason && noPoReason.length > 300) errors.noPoReason = 'The reason is longer than 300 characters.';
    const note = clean(body.note) || null;
    if (note && note.length > 500) errors.note = 'The note is longer than 500 characters.';
    if (Object.keys(errors).length) throw new FieldsError(errors);
    return { vendorId: vendorId!, challanNo, challanDate: challanDate!, withoutPo, noPoReason: withoutPo ? noPoReason : null, note };
  }

  async function checkLines(raw: unknown, header: Header, money: boolean): Promise<LineInput[]> {
    const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
    const errors: FieldErrors = {};
    if (!list.length) errors.lines = 'Add at least one line: what arrived, with its pieces.';
    if (list.length > MAX_LINES) errors.lines = `At most ${MAX_LINES} lines on one GRN.`;
    const poLineIds = list.map((l) => idOf(l?.poLineId)).filter((x): x is number => x !== null);
    const { rows: pols } = await app.db.query<{ id: number; productId: number; unit: Unit; rate: string | null; rateBasis: RateBasis | null; lengthMm: string | null; vendorId: number; status: string }>(
      `SELECT l.id::int AS id, l.product_id::int AS "productId", l.unit, l.rate::text AS rate, l.rate_basis AS "rateBasis", trim_scale(l.length_mm)::text AS "lengthMm",
              o.vendor_id::int AS "vendorId", o.status FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id WHERE l.id = ANY ($1)`,
      [poLineIds],
    );
    const polById = new Map(pols.map((p) => [p.id, p]));
    const products = await loadStockProducts(app.db, [...list.map((l) => idOf(l?.productId)), ...pols.map((p) => p.productId)].filter((x): x is number => x !== null));
    const racks = await activeRacks(app.db);
    const out: LineInput[] = [];
    list.slice(0, MAX_LINES).forEach((l, i) => {
      const n = i + 1;
      const at = `lines.${n}`;
      const before = Object.keys(errors).length;
      const poLineId = idOf(l?.poLineId);
      const pol = poLineId ? polById.get(poLineId) : undefined;
      if (poLineId && (!pol || pol.vendorId !== header.vendorId)) errors[`${at}.poLineId`] = `Line ${n}: choose one of this vendor’s open order lines (N01).`;
      else if (pol && !['draft', 'confirmed', 'sent', 'partially_received', 'received'].includes(pol.status)) errors[`${at}.poLineId`] = `Line ${n}: that order is ${pol.status.replace('_', '-')}: nothing more is received against it.`;
      if (!poLineId && !header.withoutPo) errors[`${at}.poLineId`] = `Line ${n}: choose the order line it comes from — or receive without an order, with an Owner’s approval (N03).`;
      const product = products.get(pol?.productId ?? idOf(l?.productId) ?? 0);
      if (!product) {
        errors[`${at}.productId`] = `Line ${n}: choose the product.`;
        return;
      }
      if (!product.isActive) errors[`${at}.productId`] = `Line ${n}: ${product.label} is deactivated (P12).`;
      const unit = (pol?.unit ?? (clean(l.unit) || 'kg')) as Unit;
      if (!['kg', 'pcs', 'bar', 'm'].includes(unit)) errors[`${at}.unit`] = `Line ${n}: the unit is kg, pcs, bar or m.`;
      // N09: the order's rate on the order's basis; a different rate needs a reason. Without cost.view the order's rate stays.
      let rate: string | null = pol?.rate ?? null;
      let rateBasis: RateBasis | null = pol?.rateBasis ?? null;
      let rateReason: string | null = null;
      if (money) {
        const r = parseRateValue(l.rate, 'rate', header.withoutPo);
        if (r.error) errors[`${at}.rate`] = `Line ${n}: ${r.error}`;
        else if (r.value !== null || header.withoutPo) rate = r.value!;
        if (header.withoutPo) {
          const b = clean(l.rateBasis);
          if (!(RATE_BASES as readonly string[]).includes(b)) errors[`${at}.rateBasis`] = `Line ${n}: choose the rate basis (O02).`;
          else rateBasis = b as RateBasis;
        }
        rateReason = clean(l.rateReason) || null;
        if (rateReason && rateReason.length > 300) errors[`${at}.rateReason`] = `Line ${n}: the reason is longer than 300 characters.`;
        if (pol && rate !== null && pol.rate !== null && rate !== pol.rate && !rateReason) errors[`${at}.rateReason`] = `Line ${n}: the rate differs from the order’s ₹${pol.rate} — give the reason (N09).`;
        if (pol && rate !== null && pol.rate === null) errors[`${at}.rate`] = `Line ${n}: the order has no rate yet — enter it on the order (N04); the stock value fills in when the order is confirmed.`;
        if (pol && (rate === pol.rate)) rateReason = null;
      }
      const location = (clean(l.location) || 'main') as Location;
      if (!(LOCATIONS as readonly string[]).includes(location)) errors[`${at}.location`] = `Line ${n}: choose where the pieces go.`;
      const splitMode = (clean(l.splitMode) || 'length') as SplitMode;
      if (!(SPLIT_MODES as readonly string[]).includes(splitMode)) errors[`${at}.splitMode`] = `Line ${n}: choose how the weight is split (Q04).`;
      const bundle = l.bundle === true;
      const vw = parseKgValue(l.vendorWeightKg, 'vendor’s weight', false);
      if (vw.error) errors[`${at}.vendorWeightKg`] = `Line ${n}: ${vw.error}`;
      const aw = parseKgValue(l.actualWeightKg, 'actual weight', splitMode === 'length');
      if (aw.error) errors[`${at}.actualWeightKg`] = `Line ${n}: ${aw.error} (Q03)`;
      const heatNo = clean(l.heatNo) || null;
      if (heatNo && heatNo.length > 40) errors[`${at}.heatNo`] = `Line ${n}: the heat number is longer than 40 characters.`;
      const note = clean(l.note) || null;
      if (note && note.length > 300) errors[`${at}.note`] = `Line ${n}: the note is longer than 300 characters.`;
      const rawPieces = Array.isArray(l.pieces) ? (l.pieces as Record<string, unknown>[]) : [];
      if (!rawPieces.length) errors[`${at}.pieces`] = `Line ${n}: add the pieces received (Q01).`;
      if (rawPieces.length > MAX_PIECES) errors[`${at}.pieces`] = `Line ${n}: at most ${MAX_PIECES} piece rows — use Bundle for small sizes (Q01).`;
      const nominal = pol?.lengthMm ?? product.millLength;
      const pcs: PieceInput[] = [];
      rawPieces.slice(0, MAX_PIECES).forEach((p, j) => {
        const piece = checkPiece(p, `${at}.pieces.${j + 1}`, product, { weighed: splitMode === 'weighed', bundle, nominal, rackIds: racks.ids }, errors);
        if (piece) pcs.push(piece);
      });
      if (Object.keys(errors).length > before) return;
      out.push({
        poLineId: pol?.id ?? null, productId: product.id, unit, rateBasis, rate, rateReason, location, splitMode, bundle,
        vendorWeightKg: vw.value ?? null, actualWeightKg: splitMode === 'weighed' ? null : (aw.value ?? null), heatNo, note, pieces: pcs,
      });
    });
    if (Object.keys(errors).length) throw new FieldsError(errors);
    return out;
  }

  async function saveLines(db: pg.PoolClient, grnId: number, lines: LineInput[]): Promise<void> {
    await db.query('DELETE FROM erp.grn_piece WHERE grn_line_id IN (SELECT id FROM erp.grn_line WHERE grn_id = $1)', [grnId]);
    await db.query('DELETE FROM erp.grn_line WHERE grn_id = $1', [grnId]);
    for (const [i, l] of lines.entries()) {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO erp.grn_line (grn_id, line_no, po_line_id, product_id, unit, rate_basis, rate, rate_reason, location, split_mode, bundle,
                                   vendor_weight_kg, actual_weight_kg, heat_no, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8, $9, $10, $11, $12::numeric, $13::numeric, $14, $15) RETURNING id::int AS id`,
        [grnId, i + 1, l.poLineId, l.productId, l.unit, l.rateBasis, l.rate, l.rateReason, l.location, l.splitMode, l.bundle, l.vendorWeightKg, l.actualWeightKg, l.heatNo, l.note],
      );
      for (const [j, p] of l.pieces.entries()) {
        await db.query(
          `INSERT INTO erp.grn_piece (grn_line_id, seq, pieces, length_mm, width_mm, length_measured, weighed_kg, rack_id, heat_no)
           VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6, $7::numeric, $8, $9)`,
          [rows[0]!.id, j + 1, p.pieces, p.lengthMm, p.widthMm, p.lengthMeasured, p.weighedKg, p.rackId, p.heatNo],
        );
      }
    }
  }

  app.post<{ Body: Record<string, unknown> }>('/grns', { config: { permission: 'purchase.receive' }, schema: { body: anyObject } }, async (request, reply) => {
    const today = todayIn(app);
    const header = await checkHeader(request.body, today);
    const lines = await checkLines(request.body.lines, header, may(request, 'cost.view'));
    const company = await companyId(app.db);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
         VALUES ($1, $2::date, $3, $4, $5::date, $6, $7, $8, $9) RETURNING id::int AS id`,
        [company, today, header.vendorId, header.challanNo, header.challanDate, header.withoutPo, header.noPoReason, header.note, request.user!.id],
      );
      await saveLines(db, rows[0]!.id, lines);
      return rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/grns/:id',
    { config: { permission: 'purchase.receive' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const today = todayIn(app);
      const header = await checkHeader(request.body, today, request.params.id);
      const money = may(request, 'cost.view');
      let lines = await checkLines(request.body.lines, header, money);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft GRN is changed (a GRN waiting for approval is taken back to draft first).');
        if (!money) {
          // Without cost.view the rates stay as they were saved (the screen never showed them).
          const kept = await db.query<{ poLineId: number | null; rate: string | null; rateBasis: RateBasis | null; rateReason: string | null }>(
            `SELECT po_line_id::int AS "poLineId", rate::text AS rate, rate_basis AS "rateBasis", rate_reason AS "rateReason" FROM erp.grn_line WHERE grn_id = $1`, [request.params.id]);
          lines = lines.map((l) => {
            const k = kept.rows.find((x) => x.poLineId !== null && x.poLineId === l.poLineId);
            return k ? { ...l, rate: k.rate, rateBasis: k.rateBasis, rateReason: k.rateReason } : l;
          });
        }
        await db.query(
          `UPDATE erp.grn SET vendor_id = $2, challan_no = $3, challan_date = $4::date, without_po = $5, no_po_reason = $6, note = $7, grn_date = $8::date WHERE id = $1`,
          [request.params.id, header.vendorId, header.challanNo, header.challanDate, header.withoutPo, header.noPoReason, header.note, today],
        );
        await saveLines(db, request.params.id, lines);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- the weighbridge photo (Q05) ----------
  app.post<{ Params: { id: number }; Body: { fileName?: string; fileBase64?: string } }>(
    '/grns/:id/documents',
    { config: { permission: 'purchase.receive' }, bodyLimit: DOC_BODY_LIMIT, schema: { params: idParams, body: { type: 'object', required: ['fileName', 'fileBase64'], properties: { fileName: { type: 'string', maxLength: 255 }, fileBase64: { type: 'string', maxLength: DOC_BODY_LIMIT } } } } },
    async (request, reply) => {
      const fileName = clean(request.body.fileName).replace(/[\\/]/g, '_');
      if (!fileName) throw new FieldsError({ document: 'Choose the weighbridge photo.' });
      if (!/^[A-Za-z0-9+/=\s]*$/.test(request.body.fileBase64 ?? '')) throw new FieldsError({ document: 'The file did not arrive in one piece. Choose it again.' });
      const data = Buffer.from(request.body.fileBase64 ?? '', 'base64');
      if (data.length === 0) throw new FieldsError({ document: 'The file is empty.' });
      if (data.length > MAX_DOC_BYTES) throw new FieldsError({ document: 'The file is larger than 5 MB. Take the photo again at a lower resolution.' });
      const type = data.subarray(0, 5).toString('hex') === '255044462d' ? 'application/pdf' : data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' : data.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : null;
      if (!type) throw new FieldsError({ document: 'Only a PDF, JPG or PNG file is accepted (checked by its content, not its name).' });
      const docId = await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        if (!['draft', 'waiting'].includes(cur.status)) throw new FlowError(409, 'A weighbridge photo is attached before the GRN is posted.');
        const { rows } = await db.query<{ id: number }>(
          'INSERT INTO erp.grn_document (grn_id, file_name, content_type, content, uploaded_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::int AS id',
          [request.params.id, fileName.slice(0, 255), type, data, request.user!.id],
        );
        return rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: docId });
    },
  );

  // Opening a weighbridge photo is in the activity log (as a cheque copy, 010).
  app.get<{ Params: { id: number; name: string } }>(
    '/grn-documents/:id/:name',
    { config: { permission: 'any:purchase.receive|purchase.weight.approve' }, schema: { params: { type: 'object', properties: { id, name: { type: 'string', maxLength: 300 } } } } },
    async (request, reply) => {
      const user = request.user!;
      const { rows } = await app.db.query<{ file_name: string; content_type: string; content: Buffer; grn_id: number }>(
        'SELECT file_name, content_type, content, grn_id::int AS grn_id FROM erp.grn_document WHERE id = $1',
        [request.params.id],
      );
      const d = rows[0];
      if (!d) throw new FlowError(404, 'No such file.');
      await withActor(app.db, actorOf(request, 'Weighbridge photo opened'), (db) =>
        db.query(
          `INSERT INTO erp.activity_log (user_id, ip, user_agent, table_name, record_id, action, changes, reason)
           VALUES ($1, $2, $3, 'grn_document', $4, 'view', $5, 'Weighbridge photo opened')`,
          [user.id, request.ip, request.headers['user-agent'] ?? null, String(request.params.id), JSON.stringify({ file_name: { old: d.file_name }, grn_id: { old: d.grn_id } })],
        ),
      );
      const safeName = d.file_name.replace(/[^A-Za-z0-9._ -]/g, '_');
      return reply.header('content-type', d.content_type).header('content-disposition', `inline; filename="${safeName}"`).send(d.content);
    },
  );

  // ---------- N03: an Owner approves receiving without an order ----------
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/grns/:id/approve-without-po',
    { config: { permission: 'purchase.order.approve' }, schema: { params: idParams, body: versionBody } },
    async (request) => {
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        if (cur.status !== 'draft' || !cur.withoutPo) throw new FlowError(409, 'This GRN is not waiting for approval to receive without an order.');
        if (cur.noPoApproved) throw new FlowError(409, 'Receiving without an order is already approved.');
        await db.query('UPDATE erp.grn SET no_po_approved_by = $2, no_po_approved_at = now() WHERE id = $1', [request.params.id, request.user!.id]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Post (N01, O09, Q05, O14, N04) ----------
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/grns/:id/post',
    { config: { permission: 'purchase.receive' }, schema: { params: idParams, body: versionBody } },
    async (request) =>
      withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        if (cur.status !== 'draft') throw new FlowError(409, cur.status === 'waiting' ? 'This GRN is waiting for approval.' : 'This GRN has already been posted.');
        await syncRates(db, request.params.id);
        const problems = (await db.query<{ p: string[] }>('SELECT erp.grn_problems($1) AS p', [request.params.id])).rows[0]!.p;
        if (problems.length) throw new FieldsError({ post: problems.join('\n') }, 'The GRN cannot be posted yet:');
        const needs = (await db.query<{ weight: boolean; over: string | null }>('SELECT * FROM erp.grn_needs($1)', [request.params.id])).rows[0]!;
        const me = request.user!.id;
        const mayOver = needs.over === null || (await db.query<{ ok: boolean }>('SELECT erp.may_accept_over($1, $2) AS ok', [me, needs.over])).rows[0]!.ok;
        if (needs.weight || !mayOver) {
          // Q05: the weight is never approved by the person posting; O14: above the poster's level, someone allowed accepts.
          await db.query(
            `UPDATE erp.grn SET status = 'waiting', submitted_by = $2, submitted_at = now(),
                    weight_approval = CASE WHEN $3 THEN 'pending' ELSE 'not_needed' END,
                    over_approval = CASE WHEN $4::text IS NULL THEN 'not_needed' WHEN $5 THEN 'approved' ELSE 'pending' END,
                    over_approved_by = CASE WHEN $4::text IS NOT NULL AND $5 THEN $2::bigint END,
                    over_approved_at = CASE WHEN $4::text IS NOT NULL AND $5 THEN now() END
              WHERE id = $1`,
            [request.params.id, me, needs.weight, needs.over, mayOver],
          );
          return { status: 'waiting', needsWeight: needs.weight, needsOver: mayOver ? null : needs.over };
        }
        if (needs.over !== null) await db.query(`UPDATE erp.grn SET over_approval = 'approved', over_approved_by = $2, over_approved_at = now() WHERE id = $1`, [request.params.id, me]);
        return postNow(db, request, request.params.id);
      }).catch(rethrowDb),
  );

  // ---------- Q05: the weight approval (a different person, with the weighbridge photo) ----------
  app.post<{ Params: { id: number }; Body: { version?: string; note?: string } }>(
    '/grns/:id/approve-weight',
    { config: { permission: 'purchase.weight.approve' }, schema: { params: idParams, body: versionBody } },
    async (request) =>
      withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        if (cur.status !== 'waiting' || cur.weightApproval !== 'pending') throw new FlowError(409, 'This GRN is not waiting for a weight approval.');
        const me = request.user!.id;
        if (me === cur.createdBy || me === cur.submittedBy) throw new FlowError(403, 'A weight outside the tolerance is approved by a different person from the one who made or posts the GRN (Q05).');
        if (!cur.documents) throw new FieldsError({ document: 'Attach the weighbridge photo before approving the weight (Q05).' });
        const note = clean(request.body.note) || null;
        await db.query(`UPDATE erp.grn SET weight_approval = 'approved', weight_approved_by = $2, weight_approved_at = now(), weight_note = $3 WHERE id = $1`, [request.params.id, me, note]);
        return finishIfApproved(db, request, request.params.id);
      }).catch(rethrowDb),
  );

  // ---------- O14, N05: accepting goods above the order ----------
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/grns/:id/approve-over',
    { config: { permission: 'purchase.receive' }, schema: { params: idParams, body: versionBody } },
    async (request) =>
      withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        if (cur.status !== 'waiting' || cur.overApproval !== 'pending') throw new FlowError(409, 'This GRN is not waiting for an over-receipt to be accepted.');
        const needs = (await db.query<{ over: string | null }>('SELECT over FROM erp.grn_needs($1)', [request.params.id])).rows[0]!;
        const ok = (await db.query<{ ok: boolean }>('SELECT erp.may_accept_over($1, $2) AS ok', [request.user!.id, needs.over])).rows[0]!.ok;
        if (!ok) throw new FlowError(403, needs.over === 'owner' ? 'More than the first over-receipt limit is accepted only by an Owner (O14).' : 'An over-receipt is accepted by Purchase or an Owner (O14).');
        await db.query(`UPDATE erp.grn SET over_approval = 'approved', over_approved_by = $2, over_approved_at = now() WHERE id = $1`, [request.params.id, request.user!.id]);
        return finishIfApproved(db, request, request.params.id);
      }).catch(rethrowDb),
  );

  // ---------- back to draft, cancel ----------
  app.post<{ Params: { id: number }; Body: { reason?: string; version?: string } }>(
    '/grns/:id/reopen',
    { config: { permission: 'purchase.receive' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'taking the GRN back to draft');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        // It clears the approvals given: only on the version this person saw (an approval given since is never undone unseen).
        await requireReviewed(db, 'grn', request.params.id, typeof request.body.version === 'string' ? request.body.version : undefined);
        if (cur.status !== 'waiting') throw new FlowError(409, 'Only a GRN waiting for approval is taken back to draft.');
        await db.query(
          `UPDATE erp.grn SET status = 'draft', weight_approval = 'not_needed', weight_approved_by = NULL, weight_approved_at = NULL, weight_note = NULL,
                  over_approval = 'not_needed', over_approved_by = NULL, over_approved_at = NULL WHERE id = $1`,
          [request.params.id],
        );
      }).catch(rethrowDb);
      return { ok: true };
    },
  );
  app.post<{ Params: { id: number }; Body: { reason?: string } }>(
    '/grns/:id/cancel',
    { config: { permission: 'purchase.receive' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const reason = needReason(request.body.reason, 'cancelling the GRN');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        if (!['draft', 'waiting'].includes(cur.status)) throw new FlowError(409, 'A posted GRN is corrected by a reversal (N08), never cancelled.');
        await db.query(`UPDATE erp.grn SET status = 'cancelled', status_reason = $2 WHERE id = $1`, [request.params.id, reason]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- helpers ----------

  /** N09, N04: lines that take the order's rate (no reason given) follow the order's latest rate and basis. */
  async function syncRates(db: pg.PoolClient, grnId: number): Promise<void> {
    await db.query(
      `UPDATE erp.grn_line l SET rate = pol.rate, rate_basis = pol.rate_basis
         FROM erp.purchase_order_line pol WHERE pol.id = l.po_line_id AND l.grn_id = $1 AND l.rate_reason IS NULL
          AND (l.rate IS DISTINCT FROM pol.rate OR l.rate_basis IS DISTINCT FROM pol.rate_basis)`,
      [grnId],
    );
  }

  /** After an approval: posts the GRN once nothing else waits. */
  async function finishIfApproved(db: pg.PoolClient, request: FastifyRequest, grnId: number) {
    const g = (await db.query<{ weight_approval: string; over_approval: string; over_by: number | null }>(
      'SELECT weight_approval, over_approval, over_approved_by::int AS over_by FROM erp.grn WHERE id = $1', [grnId])).rows[0]!;
    if (g.weight_approval === 'pending' || g.over_approval === 'pending') return { status: 'waiting' };
    // O14: another receipt may have raised the over-receipt since it was accepted; above the acceptor's level it waits again.
    const needs = (await db.query<{ over: string | null }>('SELECT over FROM erp.grn_needs($1)', [grnId])).rows[0]!;
    if (needs.over !== null) {
      const covered = g.over_by !== null && (await db.query<{ ok: boolean }>('SELECT erp.may_accept_over($1, $2) AS ok', [g.over_by, needs.over])).rows[0]!.ok;
      if (!covered) {
        await db.query(`UPDATE erp.grn SET over_approval = 'pending', over_approved_by = NULL, over_approved_at = NULL WHERE id = $1`, [grnId]);
        return { status: 'waiting', needsWeight: false, needsOver: needs.over };
      }
    }
    await syncRates(db, grnId);
    const problems = (await db.query<{ p: string[] }>('SELECT erp.grn_problems($1) AS p', [grnId])).rows[0]!.p;
    if (problems.length) throw new FieldsError({ post: problems.join('\n') }, 'The GRN cannot be posted yet:');
    return postNow(db, request, grnId);
  }

  /**
   * Posts: the GRN number (gap-free, in this transaction), the stock pieces with their numbers and movements, the
   * received quantities and receipt status of the orders (O09); then each draft order it received against is
   * confirmed when all its lines have a rate (N04), or left as a draft with "rate pending".
   */
  async function postNow(db: pg.PoolClient, request: FastifyRequest, grnId: number) {
    const today = todayIn(app);
    const me = request.user!.id;
    await db.query(`SELECT set_config('erp.grn_post', $1, true)`, [String(grnId)]);
    const doc = await nextDocumentNumber(db, 'grn', 'grn', today, me);
    await db.query(
      `UPDATE erp.grn SET status = 'posted', number = $2, document_number_id = $3, grn_date = $4::date, posted_by = $5, posted_at = now(),
              submitted_by = coalesce(submitted_by, $5), submitted_at = coalesce(submitted_at, now()) WHERE id = $1`,
      [grnId, doc.formatted, doc.id, today, me],
    );
    await db.query('SELECT erp.grn_write_stock($1, $2, $3::date)', [grnId, me, today]);
    const notes: string[] = [];
    const drafts = await db.query<{ id: number; label: string; missing: number }>(
      `SELECT o.id::int AS id, coalesce(o.draft_number, 'the draft order') AS label,
              (SELECT count(*)::int FROM erp.purchase_order_line x WHERE x.po_id = o.id AND (x.rate IS NULL OR x.rate_basis IS NULL)) AS missing
         FROM erp.purchase_order o WHERE o.status = 'draft' AND o.id IN (SELECT pol.po_id FROM erp.grn_line l JOIN erp.purchase_order_line pol ON pol.id = l.po_line_id WHERE l.grn_id = $1)
        ORDER BY o.id`,
      [grnId],
    );
    for (const o of drafts.rows) {
      if (o.missing > 0) {
        notes.push(`${o.label}: received — rate pending. The stock value fills in when the rates are entered and the order is confirmed (N04).`);
        continue;
      }
      const r = await confirmDraftByGrn(db, request, o.id, doc.formatted, today);
      notes.push(r);
    }
    if (notes.length) await db.query(`UPDATE erp.grn SET po_note = $2 WHERE id = $1`, [grnId, notes.join('\n').slice(0, 1000)]);
    await db.query(`SELECT set_config('erp.grn_post', '', true)`);
    return { status: 'posted', number: doc.formatted, poNotes: notes };
  }

  /** N04: posting a GRN confirms a fully rated draft order — the same checks as Confirm (O03) and the O04 approval rule. */
  async function confirmDraftByGrn(db: pg.PoolClient, request: FastifyRequest, poId: number, grnNumber: string, today: string): Promise<string> {
    await db.query(`SELECT set_config('erp.grn_confirm', $1, true)`, [String(poId)]);
    try {
      await db.query('SELECT 1 FROM erp.purchase_order WHERE id = $1 FOR UPDATE', [poId]);
      await db.query('UPDATE erp.purchase_order SET po_date = $2::date WHERE id = $1', [poId, today]);
      await refreshGst(db, poId, today);
      const label = (await db.query<{ l: string }>(`SELECT coalesce(draft_number, 'the draft order') AS l FROM erp.purchase_order WHERE id = $1`, [poId])).rows[0]!.l;
      const problems = (await db.query<{ p: string[] }>('SELECT erp.po_confirm_problems($1) AS p', [poId])).rows[0]!.p;
      if (problems.length) return `${label}: not confirmed automatically — ${problems.join(' ')} Confirm it on the order once fixed (N04).`;
      const above = (await db.query<{ above: boolean }>('SELECT t.grand_total > s.po_approval_limit AS above FROM erp.po_totals($1) t, erp.purchase_order o, erp.purchase_settings s WHERE o.id = $1 AND s.company_id = o.company_id', [poId])).rows[0]!.above;
      const ownerApproves = above && request.user!.isOwner;
      const approval = !above ? 'not_needed' : ownerApproves ? 'approved' : 'pending';
      // The GRN's reviewed version, checked when this request began, covers the whole of each linked order (header and
      // every line, review_version 'grn'); the order is confirmed under it.
      await db.query(`SELECT erp.require_reviewed('purchase_order', $1, erp.review_version('purchase_order', $1))`, [poId]);
      const doc = await nextDocumentNumber(db, 'purchase_order', 'purchase_order', today, request.user!.id);
      await db.query(
        `UPDATE erp.purchase_order SET status = 'confirmed', number = $2, document_number_id = $3, confirmed_by = $4, confirmed_at = now(), approval = $5,
                approved_by = CASE WHEN $5 = 'approved' THEN $4::bigint END, approved_at = CASE WHEN $5 = 'approved' THEN now() END,
                approval_note = CASE WHEN $5 = 'approved' THEN 'Confirmed by an Owner: no separate approval needed (O04).' END,
                note = concat_ws(E'\\n', note, $6::text)
          WHERE id = $1`,
        [poId, doc.formatted, doc.id, request.user!.id, approval, `Confirmed by ${grnNumber} — ${request.user!.fullName}, ${today}`],
      );
      return `${label} confirmed as ${doc.formatted} by ${grnNumber} — ${request.user!.fullName}, ${today}${approval === 'pending' ? ' (above the limit: it waits for an Owner’s approval, O04)' : ''}.`;
    } finally {
      await db.query(`SELECT set_config('erp.grn_confirm', '', true)`);
    }
  }
}

interface Locked {
  status: string;
  withoutPo: boolean;
  noPoApproved: boolean;
  weightApproval: string;
  overApproval: string;
  createdBy: number;
  submittedBy: number | null;
  documents: number;
}

async function lockGrn(db: pg.PoolClient, grnId: number): Promise<Locked> {
  const { rows } = await db.query<Locked>(
    `SELECT status, without_po AS "withoutPo", no_po_approved_at IS NOT NULL AS "noPoApproved", weight_approval AS "weightApproval", over_approval AS "overApproval",
            created_by::int AS "createdBy", submitted_by::int AS "submittedBy", (SELECT count(*)::int FROM erp.grn_document d WHERE d.grn_id = g.id) AS documents
       FROM erp.grn g WHERE id = $1 FOR UPDATE`,
    [grnId],
  );
  if (!rows[0]) throw notFound('GRN');
  await db.query('SELECT 1 FROM erp.grn_line WHERE grn_id = $1 ORDER BY id FOR UPDATE', [grnId]);
  return rows[0];
}

