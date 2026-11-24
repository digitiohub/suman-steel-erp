// Phase 3b1 — goods receipt (GRN): N01–N06, N09, Q01, Q03–Q06, Q11, O09, O14 and N04 (a GRN against a draft order).
//
//   purchase.receive         make, change and post a GRN; add bars (each gets its bar number at once, P01); attach the
//                            weighbridge photo (Owners, Accounts head, Accounts, Sales, Purchase, Stores & dispatch)
//   grn.weight.post_with_difference  post a GRN whose weight is above a tolerance, up to the upper limit, with a reason
//                            and the photo (Stores, Owners, Accounts head) — the Owner is alerted at once (Q05, 13 Nov 2026)
//   grn.weight.review        mark a weight difference Accepted or Claim from vendor; approve one above the upper limit (Owners)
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
import { redactMoney } from '../money/redact.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { BASIS_WORDS, idOf, isoDate, needReason, notFound, RATE_BASES, refreshGst, UNIT_WORDS, type RateBasis, type Unit } from '../purchase/lines.js';
import { requireReviewed } from '../review.js';
import { activeRacks, checkPiece, loadStockProducts, LOCATION_WORDS, LOCATIONS, parseKgValue, parseRateValue, SECTION_WORDS, SPLIT_MODES, SPLIT_WORDS, type Location, type SplitMode } from '../stock/rules.js';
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
export const WEIGHT_REVIEW_WORDS: Record<string, string> = { not_needed: '', pending: 'Weight difference — waiting for the Owner', accepted: 'Weight difference accepted', claim: 'Claim from vendor' };
const LEVEL_WORDS: Record<string, string> = { ok: 'Within tolerance', difference: 'Above tolerance', limit: 'Above the upper limit' };

export const GRN_STATUS_WORDS: Record<string, string> = { draft: 'Draft', waiting: 'Waiting for approval', posted: 'Posted', cancelled: 'Cancelled', reversed: 'Reversed' };
export const GRN_APPROVAL_WORDS: Record<string, string> = { not_needed: '', pending: 'Waiting', approved: 'Approved' };

interface LineInput {
  /** The saved line (an open GRN keeps its lines and their bars); null for a new line. */
  id: number | null;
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
         (SELECT CASE WHEN bool_or(l.weight_review = 'claim') THEN 'claim' WHEN bool_or(l.weight_review = 'pending') THEN 'pending' END
            FROM erp.grn_line l WHERE l.grn_id = g.id) AS "weightReview",
         u.full_name AS "createdBy"`;
  const listQuery = {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 100 },
      status: { type: 'string', enum: ['', 'draft', 'waiting', 'posted', 'cancelled', 'reversed'] },
      // Q05: weight differences waiting for the Owner's review, and the claims from vendors (for the purchase bill, 3c).
      weight: { type: 'string', enum: ['', 'pending', 'claim'] },
      // N08 (3b2): GRNs whose reversal waits for an Owner.
      reversal: { type: 'string', enum: ['', 'requested'] },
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
    app.get<{ Querystring: { q?: string; status?: string; weight?: string; reversal?: string; from?: string; to?: string; page?: number; pageSize?: number } }>(
      all ? '/grns/export.xlsx' : '/grns',
      { config: { permission: READ_GRNS }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const q = clean(request.query.q);
        const from = isoDate(request.query.from);
        const to = isoDate(request.query.to);
        const { page, pageSize } = paging(request.query);
        const where = `($1 = '' OR g.number ILIKE $2 OR g.challan_no ILIKE $2 OR v.legal_name ILIKE $2 OR v.code ILIKE $2
                        OR EXISTS (SELECT 1 FROM erp.grn_line l WHERE l.grn_id = g.id AND erp.product_label(l.product_id) ILIKE $2))
                       AND ($3 = '' OR g.status = $3) AND ($4::date IS NULL OR g.grn_date >= $4::date) AND ($5::date IS NULL OR g.grn_date <= $5::date)
                       AND ($6 = '' OR EXISTS (SELECT 1 FROM erp.grn_line l WHERE l.grn_id = g.id AND l.weight_review = $6))
                       AND ($7 = '' OR EXISTS (SELECT 1 FROM erp.grn_reversal r WHERE r.grn_id = g.id AND r.status = $7))`;
        const params = [q, likePattern(q), clean(request.query.status), from, to, clean(request.query.weight), clean(request.query.reversal)];
        const money = may(request, 'cost.view');
        const { rows } = await app.db.query(
          `SELECT ${LIST_COLUMNS} FROM erp.grn g JOIN erp.vendor v ON v.id = g.vendor_id JOIN erp.app_user u ON u.id = g.created_by
            WHERE ${where} ORDER BY g.number IS NULL DESC, g.id DESC ${all ? '' : 'LIMIT $8 OFFSET $9'}`,
          all ? params : [...params, pageSize, (page - 1) * pageSize],
        );
        const shown = redactMoney(rows.map((r) => ({ ...r, statusLabel: GRN_STATUS_WORDS[r.status as string], weightReviewLabel: r.weightReview ? WEIGHT_REVIEW_WORDS[r.weightReview as string] : '' })), money);
        if (all) {
          return sendWorkbook(reply, 'grn-register.xlsx', 'GRNs', [
            ['GRN', 'number'], ['Status', 'statusLabel'], ['Date', 'grnDate'], ['Vendor', 'vendor'], ['Challan', 'challanNo'], ['Challan date', 'challanDate'],
            ['Orders', 'orders'], ['Products', 'products'], ['Actual kg', 'actualKg'], ...(money ? ([['Value ₹', 'value']] as [string, string][]) : []), ['Weight', 'weightReviewLabel'], ['Made by', 'createdBy'],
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
                       WHERE o.vendor_id = v.id AND o.status IN ('draft', 'confirmed', 'sent', 'partially_received') AND l.received_qty + l.closed_qty < l.quantity) AS "hasOpen"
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
                greatest(l.quantity - l.received_qty - l.closed_qty, 0)::text AS balance, trim_scale(l.length_mm)::text AS "lengthMm",
                -- Q06: the nominal length of a bar: the order's length, else the product's first mill length (P09).
                coalesce(trim_scale(l.length_mm), (SELECT trim_scale(m.length_mm) FROM erp.product_mill_length m WHERE m.product_id = l.product_id ORDER BY m.seq LIMIT 1))::text AS "nominalMm", l.rate::text AS rate, l.rate_basis AS "rateBasis",
                CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind"
           FROM erp.purchase_order o JOIN erp.purchase_order_line l ON l.po_id = o.id JOIN erp.product p ON p.id = l.product_id JOIN erp.shape s ON s.code = p.shape_code
          WHERE o.vendor_id = $1 AND o.status IN ('draft', 'confirmed', 'sent', 'partially_received') AND l.received_qty + l.closed_qty < l.quantity
          ORDER BY o.id, l.line_no`,
        [request.query.vendorId],
      );
      return redactMoney({ lines: rows.map((r) => ({ ...r, ordered: qty(r.ordered), received: qty(r.received), balance: qty(r.balance), unitWord: UNIT_WORDS[r.unit as Unit], basisWord: r.rateBasis ? BASIS_WORDS[r.rateBasis as RateBasis] : null, draft: r.poStatus === 'draft' })) }, money);
    },
  );

  app.get('/grns/defaults', { config: { permission: 'purchase.receive' } }, async () => {
    const [racks, settings] = await Promise.all([
      app.db.query(`SELECT id::int AS id, code, name, area FROM erp.rack WHERE is_active ORDER BY code`),
      app.db.query<{ tolerance: string; calcTolerance: string; limit: string; staff: string; owner: string | null }>(
        `SELECT weight_tolerance_pct::text AS tolerance, calc_tolerance_pct::text AS "calcTolerance", weight_limit_pct::text AS "limit",
                over_receipt_staff_pct::text AS staff, over_receipt_owner_pct::text AS owner FROM erp.purchase_settings WHERE company_id = $1`,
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
              g.weight_approval AS "weightApproval", g.weight_level AS "weightLevel", wa.full_name AS "weightApprovedBy", g.weight_approved_at AS "weightApprovedAt", g.weight_note AS "weightNote",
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
    const [lines, pieces, docs, problems, needs, checks, over, earlier] = await Promise.all([
      app.db.query(
        `SELECT l.id::int AS id, l.line_no AS "lineNo", l.po_line_id::int AS "poLineId", l.product_id::int AS "productId", erp.product_label(l.product_id) AS product,
                pr.code AS "productCode", l.unit, l.rate_basis AS "rateBasis", l.rate::text AS rate, l.rate_reason AS "rateReason", l.location, l.split_mode AS "splitMode",
                l.bundle, l.vendor_weight_kg::text AS "vendorWeightKg", l.actual_weight_kg::text AS "actualWeightKg", l.calc_weight_kg::text AS "calcWeightKg",
                l.received_qty::text AS "receivedQty", l.value::text AS value, l.heat_no AS "heatNo", l.note,
                l.weight_review AS "weightReview", l.mtc_required AS "mtcRequired", l.weight_review_note AS "weightReviewNote", rv.full_name AS "weightReviewedBy", l.weight_reviewed_at AS "weightReviewedAt",
                coalesce(o.number, o.draft_number) AS "poNumber", o.id::int AS "poId", o.status AS "poStatus", pol.line_no AS "poLineNo",
                pol.quantity::text AS ordered, pol.received_qty::text AS "receivedBefore", pol.rate::text AS "poRate", pol.rate_basis AS "poRateBasis",
                coalesce(trim_scale(pol.length_mm), (SELECT trim_scale(m.length_mm) FROM erp.product_mill_length m WHERE m.product_id = l.product_id ORDER BY m.seq LIMIT 1))::text AS "nominalMm",
                CASE WHEN s.per = 'length' THEN 'length' WHEN pr.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind",
                (SELECT sum(w.calc_kg)::text FROM erp.grn_piece_weights(l.id) w) AS "calcPreviewKg",
                erp.grn_line_received(l.id)::text AS "receivingQty"
                , s.dims AS "sectionDims", erp.product_dims(pr) AS "orderedSize"
           FROM erp.grn_line l JOIN erp.product pr ON pr.id = l.product_id JOIN erp.shape s ON s.code = pr.shape_code
           LEFT JOIN erp.purchase_order_line pol ON pol.id = l.po_line_id LEFT JOIN erp.purchase_order o ON o.id = pol.po_id
           LEFT JOIN erp.app_user rv ON rv.id = l.weight_reviewed_by
          WHERE l.grn_id = $1 ORDER BY l.line_no`,
        [grnId],
      ),
      app.db.query(
        `SELECT p.id::int AS id, p.grn_line_id::int AS "lineId", p.seq, p.pieces, trim_scale(p.length_mm)::text AS "lengthMm", trim_scale(p.width_mm)::text AS "widthMm",
                p.bar_number AS "barNumber", p.section, CASE WHEN p.section IS NOT NULL THEN erp.size_label(pr.shape_code, erp.product_dims(pr) || p.section) END AS "actualSize",
                p.weighed_kg::text AS "weighedKg", p.rack_id::int AS "rackId", r.code AS rack, p.heat_no AS "heatNo",
                w.calc_kg::text AS "calcKg", w.weight_kg::text AS "weightKg", sp.number AS "pieceNumber", sp.value::text AS "pieceValue", sp.mtc_pending AS "mtcPending",
                sp.id::int AS "pieceId", erp.piece_location(sp.id) AS "nowLocation"
           FROM erp.grn_piece p JOIN erp.grn_line l ON l.id = p.grn_line_id JOIN erp.product pr ON pr.id = l.product_id LEFT JOIN erp.rack r ON r.id = p.rack_id
           LEFT JOIN LATERAL (SELECT * FROM erp.grn_piece_weights(l.id) x WHERE x.piece_id = p.id) w ON true
           LEFT JOIN erp.stock_piece sp ON sp.grn_piece_id = p.id
          WHERE l.grn_id = $1 ORDER BY l.line_no, p.seq`,
        [grnId],
      ),
      app.db.query(`SELECT d.id::int AS id, d.file_name AS "fileName", d.size_bytes AS size, u.full_name AS "uploadedBy", d.uploaded_at AS "uploadedAt"
                      FROM erp.grn_document d JOIN erp.app_user u ON u.id = d.uploaded_by WHERE d.grn_id = $1 ORDER BY d.id`, [grnId]),
      g.status === 'draft' || g.status === 'waiting' ? app.db.query<{ p: string[] }>('SELECT erp.grn_problems($1) AS p', [grnId]) : null,
      g.status === 'draft' || g.status === 'waiting' ? app.db.query<{ weight: string | null; over: string | null }>('SELECT * FROM erp.grn_needs($1)', [grnId]) : null,
      // Q05: three weights and two checks for every line, side by side (also on a posted GRN, as posted).
      app.db.query(
        `SELECT line_id::int AS "lineId", line_no AS "lineNo", label, actual::text AS actual, vendor::text AS vendor, calc::text AS calc,
                vendor_diff_pct::text AS "vendorDiffPct", calc_diff_pct::text AS "calcDiffPct", vendor_tolerance::text AS "vendorTolerance",
                calc_tolerance::text AS "calcTolerance", limit_pct::text AS "limitPct", level
           FROM erp.grn_weight_check($1) ORDER BY line_no`,
        [grnId],
      ),
      g.status === 'draft' || g.status === 'waiting'
        ? app.db.query(`SELECT label, ordered::text AS ordered, before::text AS before, now_::text AS now, round(over_pct, 2)::text AS "overPct", staff_pct::text AS "staffPct", owner_pct::text AS "ownerPct"
                          FROM erp.grn_over_receipt($1) WHERE over_pct > 0`, [grnId])
        : null,
      // N02: the same challan in an earlier year only warns.
      app.db.query<{ number: string | null; fy: string }>(
        `SELECT x.number, x.challan_fy AS fy FROM erp.grn x WHERE x.vendor_id = $1 AND x.challan_key = upper(regexp_replace($2, '\\s', '', 'g')) AND x.challan_fy <> $3
            AND x.status NOT IN ('cancelled', 'reversed') AND x.id <> $4 ORDER BY x.id`,
        [g.vendorId, g.challanNo, g.challanFy, grnId],
      ),
    ]);
    const money = may(request, 'cost.view');
    const status = g.status as string;
    const open = status === 'draft' || status === 'waiting';
    // N08 (3b2): a reversal asked for, done or refused — and what would stop it.
    const reversals = await app.db.query(
      `SELECT r.id::int AS id, r.status, r.number, r.reason, u.full_name AS "requestedBy", r.requested_at AS "requestedAt", d.full_name AS "decidedBy",
              r.decided_at AS "decidedAt", r.decision_note AS "decisionNote", erp.review_version('grn_reversal', r.id) AS version
         FROM erp.grn_reversal r JOIN erp.app_user u ON u.id = r.requested_by LEFT JOIN erp.app_user d ON d.id = r.decided_by WHERE r.grn_id = $1 ORDER BY r.id`,
      [grnId],
    );
    const reversalProblems = status === 'posted' ? (await app.db.query<{ p: string[] }>('SELECT erp.grn_reversal_problems($1) AS p', [grnId])).rows[0]!.p : [];
    const waitingReversal = reversals.rows.find((r) => r.status === 'requested');
    const n = needs?.rows[0] ?? { weight: null, over: null };
    const piecesByLine = new Map<number, Record<string, unknown>[]>();
    for (const p of pieces.rows) piecesByLine.set(p.lineId, [...(piecesByLine.get(p.lineId) ?? []), money ? p : { ...p, pieceValue: null }]);
    const isOwner = request.user!.isOwner;
    return {
      grn: {
        ...g,
        statusLabel: GRN_STATUS_WORDS[status],
        problems: problems?.rows[0]?.p ?? [],
        needsWeight: n.weight,
        needsWeightLabel: n.weight ? LEVEL_WORDS[n.weight] : null,
        needsOver: n.over,
        weightChecks: checks.rows.map((c) => ({ ...c, levelLabel: LEVEL_WORDS[c.level as string] })),
        overReceipt: over?.rows ?? [],
        challanWarnings: earlier.rows.map((e) => `The same challan number of this vendor is on ${e.number ?? 'a GRN'} of ${e.fy}: an earlier year, so it is allowed — check it is not the same challan (N02).`),
        ratePending: lines.rows.some((l) => l.rate === null && status === 'posted'),
        // O08 (Codex P2, 15 Nov 2026): the order requires an MTC — posting is allowed, the bars are marked "MTC pending".
        reversals: reversals.rows.map((r) => ({ ...r, statusLabel: ({ requested: 'Waiting for an Owner', posted: 'Reversed', refused: 'Refused' } as Record<string, string>)[r.status as string] })),
        reversalProblems,
        mtcWarnings: lines.rows.filter((l) => l.mtcRequired).map((l) => `Line ${l.lineNo} (${l.product}): MTC is pending — the order requires an MTC; ${status === 'posted' ? 'its bars are' : 'its bars will be'} marked “MTC pending” until it is received (O08).`),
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
        weightReviewLabel: WEIGHT_REVIEW_WORDS[l.weightReview as string] ?? '',
        sectionFields: (l.sectionDims as string[]).map((k) => ({ key: k, label: SECTION_WORDS[k] ?? k, ordered: (l.orderedSize as Record<string, unknown>)[k] === undefined ? null : String((l.orderedSize as Record<string, unknown>)[k]) })),
        mayReview: status === 'posted' && l.weightReview === 'pending' && may(request, 'grn.weight.review'),
        pieces: (piecesByLine.get(l.id) ?? []).map((p) => ({ ...p, nowLocationLabel: p.nowLocation ? LOCATION_WORDS[p.nowLocation as Location] : p.pieceNumber ? 'Out of stock' : null })),
      })),
      documents: docs.rows,
      may: {
        money,
        edit: status === 'draft' && may(request, 'purchase.receive'),
        post: status === 'draft' && may(request, 'purchase.receive'),
        attach: open && may(request, 'purchase.receive'),
        // Q05 (owner, 13 Nov 2026): above the tolerance the poster gives a reason (Stores, Owners, Accounts head);
        // above the upper limit an Owner approves.
        postWithDifference: may(request, 'grn.weight.post_with_difference') || may(request, 'grn.weight.review'),
        approveWeight: status === 'waiting' && g.weightApproval === 'pending' && n.weight === 'limit' && may(request, 'grn.weight.review'),
        addBar: status === 'draft' && may(request, 'purchase.receive'),
        approveOver: status === 'waiting' && g.overApproval === 'pending' && (n.over === 'owner' ? isOwner : may(request, 'purchase.order.create') || isOwner),
        approveNoPo: status === 'draft' && g.withoutPo && g.noPoApprovedAt === null && may(request, 'purchase.order.approve'),
        reopen: status === 'waiting' && may(request, 'purchase.receive'),
        cancel: open && may(request, 'purchase.receive'),
        openDocument: may(request, 'purchase.receive') || may(request, 'grn.weight.review'),
        openOrder: may(request, 'purchase.order.create') || may(request, 'purchase.order.approve') || may(request, 'report.view'),
        history: may(request, 'activity.log.view'),
        // N08 (3b2): Stores, Purchase, the Accounts head or an Owner asks for a reversal (owner, 17 Nov 2026); an Owner reverses or refuses it.
        askReversal: status === 'posted' && !waitingReversal && may(request, 'grn.reversal.request'),
        reverse: status === 'posted' && !!waitingReversal && may(request, 'purchase.grn.reverse'),
      },
    };
  }

  // Every rate and value in the reply is redacted on the server for someone without cost.view (one shared helper).
  app.get<{ Params: { id: number } }>('/grns/:id', { config: { permission: READ_GRNS }, schema: { params: idParams } }, async (request) =>
    redactMoney(await grnBody(request.params.id, request), may(request, 'cost.view')));

  app.get<{ Params: { id: number } }>('/grns/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT l.id, l.at, u.full_name AS "userName", l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
         FROM erp.activity_log l LEFT JOIN erp.app_user u ON u.id = l.user_id
        WHERE (l.table_name = 'grn' AND l.record_id = $1::text)
           OR (l.table_name IN ('grn_line', 'grn_document') AND coalesce(l.changes->'grn_id'->>'new', l.changes->'grn_id'->>'old') = $1::text)
           OR (l.table_name = 'grn_line' AND l.record_id IN (SELECT id::text FROM erp.grn_line WHERE grn_id = $1::bigint))
           OR (l.table_name = 'grn_piece' AND coalesce(l.changes->'grn_line_id'->>'new', l.changes->'grn_line_id'->>'old') IN (SELECT id::text FROM erp.grn_line WHERE grn_id = $1::bigint))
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
            AND g.challan_fy = erp.financial_year_label($3::date) AND g.status NOT IN ('cancelled', 'reversed') AND ($4::bigint IS NULL OR g.id <> $4) LIMIT 1`,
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
    if (!list.length) errors.lines = 'Add at least one line: what arrived. Its bars are added one by one on the open GRN.';
    if (list.length > MAX_LINES) errors.lines = `At most ${MAX_LINES} lines on one GRN.`;
    const poLineIds = list.map((l) => idOf(l?.poLineId)).filter((x): x is number => x !== null);
    const { rows: pols } = await app.db.query<{ id: number; productId: number; unit: Unit; rate: string | null; rateBasis: RateBasis | null; lengthMm: string | null; vendorId: number; status: string; closed: boolean }>(
      `SELECT l.id::int AS id, l.product_id::int AS "productId", l.unit, l.rate::text AS rate, l.rate_basis AS "rateBasis", trim_scale(l.length_mm)::text AS "lengthMm",
              o.vendor_id::int AS "vendorId", o.status, l.closed_at IS NOT NULL AS closed FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id WHERE l.id = ANY ($1)`,
      [poLineIds],
    );
    const polById = new Map(pols.map((p) => [p.id, p]));
    const products = await loadStockProducts(app.db, [...list.map((l) => idOf(l?.productId)), ...pols.map((p) => p.productId)].filter((x): x is number => x !== null));
    const out: LineInput[] = [];
    list.slice(0, MAX_LINES).forEach((l, i) => {
      const n = i + 1;
      const at = `lines.${n}`;
      const before = Object.keys(errors).length;
      const poLineId = idOf(l?.poLineId);
      const pol = poLineId ? polById.get(poLineId) : undefined;
      if (poLineId && (!pol || pol.vendorId !== header.vendorId)) errors[`${at}.poLineId`] = `Line ${n}: choose one of this vendor’s open order lines (N01).`;
      else if (pol && !['draft', 'confirmed', 'sent', 'partially_received', 'received'].includes(pol.status)) errors[`${at}.poLineId`] = `Line ${n}: that order is ${pol.status.replace('_', '-')}: nothing more is received against it.`;
      else if (pol?.closed) errors[`${at}.poLineId`] = `Line ${n}: the balance of that order line was closed (O12): nothing more is received against it.`;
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
      // The weight weighed here comes last (after the bars are measured): checked before posting (grn_problems).
      const aw = parseKgValue(l.actualWeightKg, 'actual weight', false);
      if (aw.error) errors[`${at}.actualWeightKg`] = `Line ${n}: ${aw.error} (Q03)`;
      const heatNo = clean(l.heatNo) || null;
      if (heatNo && heatNo.length > 40) errors[`${at}.heatNo`] = `Line ${n}: the heat number is longer than 40 characters.`;
      const note = clean(l.note) || null;
      if (note && note.length > 300) errors[`${at}.note`] = `Line ${n}: the note is longer than 300 characters.`;
      if (Object.keys(errors).length > before) return;
      out.push({
        id: idOf(l?.id), poLineId: pol?.id ?? null, productId: product.id, unit, rateBasis, rate, rateReason, location, splitMode, bundle,
        vendorWeightKg: vw.value ?? null, actualWeightKg: splitMode === 'weighed' ? null : (aw.value ?? null), heatNo, note,
      });
    });
    if (Object.keys(errors).length) throw new FieldsError(errors);
    return out;
  }

  /**
   * Saves the lines of an open GRN, keeping each saved line (and the bars already numbered on it): lines are matched by
   * id; a line no longer sent is removed with its bars, whose numbers stay void (P01).
   */
  async function saveLines(db: pg.PoolClient, grnId: number, lines: LineInput[]): Promise<void> {
    const kept = lines.map((l) => l.id).filter((x): x is number => x !== null);
    const gone = await db.query<{ id: number }>('SELECT id::int AS id FROM erp.grn_line WHERE grn_id = $1 AND NOT (id = ANY ($2)) ORDER BY id', [grnId, kept]);
    for (const g of gone.rows) {
      await db.query(`SELECT set_config('erp.reason', 'Removed with its line from the draft GRN', true)`);
      await db.query('DELETE FROM erp.grn_piece WHERE grn_line_id = $1', [g.id]);
      await db.query('DELETE FROM erp.grn_line WHERE id = $1', [g.id]);
    }
    for (const [i, l] of lines.entries()) {
      const values = [l.poLineId, l.productId, l.unit, l.rateBasis, l.rate, l.rateReason, l.location, l.splitMode, l.bundle, l.vendorWeightKg, l.actualWeightKg, l.heatNo, l.note, i + 1];
      if (l.id !== null) {
        const r = await db.query(
          `UPDATE erp.grn_line SET po_line_id = $3, product_id = $4, unit = $5, rate_basis = $6, rate = $7::numeric, rate_reason = $8, location = $9, split_mode = $10,
                  bundle = $11, vendor_weight_kg = $12::numeric, actual_weight_kg = $13::numeric, heat_no = $14, note = $15, line_no = $16
            WHERE id = $1 AND grn_id = $2`,
          [l.id, grnId, ...values],
        );
        if (!r.rowCount) throw new FieldsError({ lines: 'A line was removed meanwhile: open the GRN again.' });
      } else {
        await db.query(
          `INSERT INTO erp.grn_line (grn_id, po_line_id, product_id, unit, rate_basis, rate, rate_reason, location, split_mode, bundle,
                                     vendor_weight_kg, actual_weight_kg, heat_no, note, line_no)
           VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10, $11::numeric, $12::numeric, $13, $14, $15)`,
          [grnId, ...values],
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
      return withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft GRN is changed (a GRN waiting for approval is taken back to draft first).');
        if (!money) {
          // Without cost.view the rates stay as they were saved (the screen never showed them).
          // Matched by the saved line (Codex, 15 Nov 2026): a line without an order keeps the rate an Owner entered too.
          const kept = await db.query<{ id: number; poLineId: number | null; rate: string | null; rateBasis: RateBasis | null; rateReason: string | null }>(
            `SELECT id::int AS id, po_line_id::int AS "poLineId", rate::text AS rate, rate_basis AS "rateBasis", rate_reason AS "rateReason" FROM erp.grn_line WHERE grn_id = $1`, [request.params.id]);
          lines = lines.map((l) => {
            const k = kept.rows.find((x) => (l.id ? x.id === l.id : x.poLineId !== null && x.poLineId === l.poLineId));
            return k ? { ...l, rate: k.rate, rateBasis: k.rateBasis, rateReason: k.rateReason } : l;
          });
        }
        // No longer "without an order": an approval to receive without one no longer applies.
        if (!header.withoutPo) await db.query('UPDATE erp.grn SET no_po_approved_by = NULL, no_po_approved_at = NULL, no_po_approved_version = NULL WHERE id = $1 AND no_po_approved_at IS NOT NULL', [request.params.id]);
        await db.query(
          `UPDATE erp.grn SET vendor_id = $2, challan_no = $3, challan_date = $4::date, without_po = $5, no_po_reason = $6, note = $7, grn_date = $8::date WHERE id = $1`,
          [request.params.id, header.vendorId, header.challanNo, header.challanDate, header.withoutPo, header.noPoReason, header.note, today],
        );
        await saveLines(db, request.params.id, lines);
        return clearStaleNoPo(db, request.params.id);
      }).catch(rethrowDb).then((message) => ({ ok: true, ...(message ? { message } : {}) }));
    },
  );

  // ---------- bars (P01, Q01, Q03 — owner, 13 Nov 2026) ----------
  // Stores measures a bar, chooses its rack and presses "Add bar": the bar gets its number at once (YYMMDD + the day's
  // serial, across all vendors and GRNs), to be painted on the bar end. Two GRNs open at once number their bars from the
  // same counter. A bar removed from a draft keeps its number as void; numbers are never given again.
  async function loadLineForBar(db: pg.PoolClient, grnId: number, lineId: number) {
    const cur = await lockGrn(db, grnId);
    if (cur.status !== 'draft') throw new FlowError(409, 'Bars are added and changed only on an open (draft) GRN.');
    const line = (await db.query<{ productId: number; splitMode: SplitMode; bundle: boolean; seq: number }>(
      `SELECT product_id::int AS "productId", split_mode AS "splitMode", bundle, (SELECT coalesce(max(seq), 0)::int FROM erp.grn_piece WHERE grn_line_id = l.id) AS seq
         FROM erp.grn_line l WHERE l.id = $1 AND l.grn_id = $2`,
      [lineId, grnId],
    )).rows[0];
    if (!line) throw notFound('GRN line');
    const product = (await loadStockProducts(db, [line.productId])).get(line.productId)!;
    return { line, product };
  }
  const barBody = { type: 'object', properties: { pieces: {}, lengthMm: {}, widthMm: {}, section: { type: 'object', maxProperties: 9 }, weighedKg: {}, rackId: {}, heatNo: {}, reason: {} } };

  app.post<{ Params: { id: number; lineId: number }; Body: Record<string, unknown> }>(
    '/grns/:id/lines/:lineId/bars',
    { config: { permission: 'purchase.receive' }, schema: { params: { type: 'object', properties: { id, lineId: id } }, body: barBody } },
    async (request, reply) => {
      const racks = await activeRacks(app.db);
      const result = await withActor(app.db, actorOf(request), async (db) => {
        const { line, product } = await loadLineForBar(db, request.params.id, request.params.lineId);
        if (line.seq >= MAX_PIECES) throw new FlowError(409, `At most ${MAX_PIECES} bars on one line — use Bundle for small sizes (Q01).`);
        const errors: FieldErrors = {};
        const bar = checkPiece(request.body, 'bar', product, { weighed: line.splitMode === 'weighed', bundle: line.bundle, rackIds: racks.ids }, errors);
        if (!bar) throw new FieldsError(errors);
        // The number and the bar in one transaction: a number is shown only once its bar is saved, and never given twice.
        const number = (await db.query<{ n: string }>('SELECT erp.issue_bar_number($1::date, $2, $3, NULL) AS n', [todayIn(app), request.user!.id, request.params.id])).rows[0]!.n;
        const { rows } = await db.query<{ id: number; calc: string | null }>(
          `INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, width_mm, section, weighed_kg, rack_id, heat_no)
           VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7::jsonb, $8::numeric, $9, $10)
           RETURNING id::int AS id, erp.piece_calc_weight_kg($11, pieces, length_mm, width_mm, section)::text AS calc`,
          [request.params.lineId, line.seq + 1, number, bar.pieces, bar.lengthMm, bar.widthMm, bar.section ? JSON.stringify(bar.section) : null, bar.weighedKg, bar.rackId, bar.heatNo, line.productId],
        );
        const message = await clearStaleNoPo(db, request.params.id);
        return { id: rows[0]!.id, barNumber: number, seq: line.seq + 1, calcKg: rows[0]!.calc, ...(message ? { message } : {}) };
      }).catch(rethrowDb);
      return reply.code(201).send(result);
    },
  );

  app.put<{ Params: { id: number; barId: number }; Body: Record<string, unknown> }>(
    '/grns/:id/bars/:barId',
    { config: { permission: 'purchase.receive' }, schema: { params: { type: 'object', properties: { id, barId: id } }, body: barBody } },
    async (request) => {
      const racks = await activeRacks(app.db);
      return withActor(app.db, actorOf(request), async (db) => {
        const lineId = (await db.query<{ l: number }>('SELECT p.grn_line_id::int AS l FROM erp.grn_piece p JOIN erp.grn_line l ON l.id = p.grn_line_id WHERE p.id = $1 AND l.grn_id = $2', [request.params.barId, request.params.id])).rows[0]?.l;
        if (!lineId) throw notFound('bar');
        const { line, product } = await loadLineForBar(db, request.params.id, lineId);
        const errors: FieldErrors = {};
        const bar = checkPiece(request.body, 'bar', product, { weighed: line.splitMode === 'weighed', bundle: line.bundle, rackIds: racks.ids }, errors);
        if (!bar) throw new FieldsError(errors);
        await db.query(
          `UPDATE erp.grn_piece SET pieces = $2, length_mm = $3::numeric, width_mm = $4::numeric, section = $5::jsonb, weighed_kg = $6::numeric, rack_id = $7, heat_no = $8 WHERE id = $1`,
          [request.params.barId, bar.pieces, bar.lengthMm, bar.widthMm, bar.section ? JSON.stringify(bar.section) : null, bar.weighedKg, bar.rackId, bar.heatNo],
        );
        return clearStaleNoPo(db, request.params.id);
      }).catch(rethrowDb).then((message) => ({ ok: true, ...(message ? { message } : {}) }));
    },
  );

  app.post<{ Params: { id: number; barId: number }; Body: { reason?: string } }>(
    '/grns/:id/bars/:barId/remove',
    { config: { permission: 'purchase.receive' }, schema: { params: { type: 'object', properties: { id, barId: id } }, body: anyObject } },
    async (request) => {
      const reason = clean(request.body.reason) || 'Removed from the draft GRN';
      if (reason.length > 300) throw new FieldsError({ reason: 'The reason is longer than 300 characters.' });
      const number = await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'Bars are removed only from an open (draft) GRN.');
        const { rows } = await db.query<{ n: string }>(
          'DELETE FROM erp.grn_piece p USING erp.grn_line l WHERE p.id = $1 AND l.id = p.grn_line_id AND l.grn_id = $2 RETURNING p.bar_number AS n',
          [request.params.barId, request.params.id],
        );
        if (!rows[0]) throw notFound('bar');
        return { n: rows[0].n, message: await clearStaleNoPo(db, request.params.id) };
      }).catch(rethrowDb);
      return { ok: true, barNumber: number.n, status: 'void', ...(number.message ? { message: number.message } : {}) };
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
    { config: { permission: 'any:purchase.receive|grn.weight.review' }, schema: { params: { type: 'object', properties: { id, name: { type: 'string', maxLength: 300 } } } } },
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
        // Codex P1 (15 Nov 2026): the approval covers exactly this content; any later change clears it (clearStaleNoPo).
        await db.query('UPDATE erp.grn SET no_po_approved_by = $2, no_po_approved_at = now(), no_po_approved_version = erp.grn_content_version(id) WHERE id = $1', [request.params.id, request.user!.id]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- Post (N01, O09, Q05, O14, N04) ----------
  // Q05 (owner, 13 Nov 2026): within both tolerances it posts; above a tolerance up to the upper limit the poster gives a
  // reason and attaches the weighbridge photo (Stores, Owners, Accounts head) and it posts — stock can be used — with an
  // Owner alert at once; above the upper limit it waits for an Owner. O14: above the poster's over-receipt level it waits.
  app.post<{ Params: { id: number }; Body: { version?: string; weightReason?: string } }>(
    '/grns/:id/post',
    { config: { permission: 'purchase.receive' }, schema: { params: idParams, body: { type: 'object', properties: { version: { type: 'string', maxLength: 100 }, weightReason: { type: 'string', maxLength: 300 } } } } },
    async (request) =>
      withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        if (cur.status !== 'draft') throw new FlowError(409, cur.status === 'waiting' ? 'This GRN is waiting for approval.' : 'This GRN has already been posted.');
        await syncRates(db, request.params.id);
        const problems = (await db.query<{ p: string[] }>('SELECT erp.grn_problems($1) AS p', [request.params.id])).rows[0]!.p;
        if (problems.length) throw new FieldsError({ post: problems.join('\n') }, 'The GRN cannot be posted yet:');
        const needs = (await db.query<{ weight: string | null; over: string | null }>('SELECT * FROM erp.grn_needs($1)', [request.params.id])).rows[0]!;
        const me = request.user!.id;
        const reason = clean(request.body.weightReason) || null;
        let weightCovered = needs.weight === null;
        if (needs.weight !== null) {
          const mayCover = (await db.query<{ ok: boolean }>('SELECT erp.may_cover_weight($1, $2) AS ok', [me, needs.weight])).rows[0]!.ok;
          if (needs.weight === 'difference' && !mayCover) {
            throw new FlowError(403, 'The weight is above the tolerance: Stores, an Owner or the Accounts head posts it, with a reason and the weighbridge photo (Q05).');
          }
          if (mayCover) {
            const errors: FieldErrors = {};
            if (!reason) errors.weightReason = 'Give the reason for the weight difference (Q05).';
            if (!cur.documents) errors.document = 'Attach the weighbridge photo first (Q05).';
            if (Object.keys(errors).length) throw new FieldsError(errors, 'The weight is above the tolerance:');
            await db.query(`UPDATE erp.grn SET weight_approval = 'approved', weight_level = $2, weight_approved_by = $3, weight_approved_at = now(), weight_note = $4,
                                    weight_approved_version = erp.grn_content_version(id) WHERE id = $1`,
              [request.params.id, needs.weight, me, reason]);
            weightCovered = true;
          } else if (reason) {
            await db.query('UPDATE erp.grn SET weight_note = $2 WHERE id = $1', [request.params.id, reason]);
          }
        }
        const mayOver = needs.over === null || (await db.query<{ ok: boolean }>('SELECT erp.may_accept_over($1, $2) AS ok', [me, needs.over])).rows[0]!.ok;
        if (!weightCovered || !mayOver) {
          await db.query(
            `UPDATE erp.grn SET status = 'waiting', submitted_by = $2, submitted_at = now(),
                    weight_approval = CASE WHEN $3 THEN weight_approval ELSE 'pending' END,
                    over_approval = CASE WHEN $4::text IS NULL THEN 'not_needed' WHEN $5 THEN 'approved' ELSE 'pending' END,
                    over_approved_by = CASE WHEN $4::text IS NOT NULL AND $5 THEN $2::bigint END,
                    over_approved_at = CASE WHEN $4::text IS NOT NULL AND $5 THEN now() END,
                    -- Codex (15 Nov 2026): an acceptance given here stores the content it covers, like every other.
                    over_approved_version = CASE WHEN $4::text IS NOT NULL AND $5 THEN erp.grn_content_version(id) END
              WHERE id = $1`,
            [request.params.id, me, weightCovered, needs.over, mayOver],
          );
          const waitsFor = [!weightCovered ? 'the weight difference is above the upper limit' : '', !mayOver ? `more than ordered was received (${needs.over === 'owner' ? 'above the first limit' : 'within the first limit'})` : ''].filter(Boolean);
          if (!weightCovered || needs.over === 'owner') await alertOwners(db, request.params.id, `waits for an Owner: ${waitsFor.join('; ')}.`);
          return { status: 'waiting', needsWeight: weightCovered ? null : needs.weight, needsOver: mayOver ? null : needs.over };
        }
        if (needs.over !== null) await db.query(`UPDATE erp.grn SET over_approval = 'approved', over_approved_by = $2, over_approved_at = now(), over_approved_version = erp.grn_content_version(id) WHERE id = $1`, [request.params.id, me]);
        return postNow(db, request, request.params.id);
      }).catch(rethrowDb),
  );

  // ---------- Q05: above the upper limit an Owner approves, deciding Accepted or Claim from vendor ----------
  app.post<{ Params: { id: number }; Body: { version?: string; decision?: string; note?: string } }>(
    '/grns/:id/approve-weight',
    { config: { permission: 'grn.weight.review' }, schema: { params: idParams, body: { type: 'object', properties: { version: { type: 'string', maxLength: 100 }, decision: { type: 'string', enum: ['accepted', 'claim'] }, note: { type: 'string', maxLength: 300 } } } } },
    async (request) =>
      withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockGrn(db, request.params.id);
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        if (cur.status !== 'waiting' || cur.weightApproval !== 'pending') throw new FlowError(409, 'This GRN is not waiting for a weight approval.');
        const decision = request.body.decision ?? 'accepted';
        const note = clean(request.body.note) || null;
        const errors: FieldErrors = {};
        if (!cur.documents) errors.document = 'Attach the weighbridge photo before approving the weight (Q05).';
        if (decision === 'claim' && !note) errors.note = 'Say what is claimed from the vendor (for the purchase bill, D03).';
        if (Object.keys(errors).length) throw new FieldsError(errors);
        await db.query(
          `UPDATE erp.grn SET weight_approval = 'approved', weight_level = 'limit', weight_approved_by = $2, weight_approved_at = now(), weight_approved_version = erp.grn_content_version(id),
                  weight_decision = $4, weight_decision_note = $3,
                  weight_note = coalesce(weight_note, $3, 'Approved above the upper limit') WHERE id = $1`,
          [request.params.id, request.user!.id, note, decision],
        );
        // The decision (Accepted / Claim from vendor) is kept on the GRN and applied to its lines whenever it is posted —
        // also when another approval posts it later (Codex P2, 15 Nov 2026).
        return finishIfApproved(db, request, request.params.id);
      }).catch(rethrowDb),
  );

  // ---------- Q05: the Owner's review of a weight difference posted by Stores: Accepted, or Claim from vendor ----------
  app.post<{ Params: { id: number; lineId: number }; Body: { decision?: string; note?: string; version?: string } }>(
    '/grns/:id/lines/:lineId/weight-review',
    { config: { permission: 'grn.weight.review' }, schema: { params: { type: 'object', properties: { id, lineId: id } }, body: { type: 'object', properties: { decision: { type: 'string', enum: ['accepted', 'claim'] }, note: { type: 'string', maxLength: 300 }, version: { type: 'string', maxLength: 100 } } } } },
    async (request) => {
      const decision = request.body.decision;
      const note = clean(request.body.note) || null;
      if (!decision) throw new FieldsError({ decision: 'Choose Accepted or Claim from vendor.' });
      if (decision === 'claim' && !note) throw new FieldsError({ note: 'Say what is claimed from the vendor (for the purchase bill, D03).' });
      await withActor(app.db, actorOf(request, note ?? undefined), async (db) => {
        // Codex P1 sweep (15 Nov 2026): the review is given on the GRN as the Owner saw it.
        await requireReviewed(db, 'grn', request.params.id, request.body.version);
        const { rowCount } = await db.query(
          `UPDATE erp.grn_line SET weight_review = $3, weight_review_note = $4, weight_reviewed_by = $5, weight_reviewed_at = now()
            WHERE id = $1 AND grn_id = $2 AND weight_review = 'pending'`,
          [request.params.lineId, request.params.id, decision, note, request.user!.id],
        );
        if (!rowCount) throw new FlowError(409, 'This line has no weight difference waiting for review.');
      }).catch(rethrowDb);
      return { ok: true, decision };
    },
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
        await db.query(`UPDATE erp.grn SET over_approval = 'approved', over_approved_by = $2, over_approved_at = now(), over_approved_version = erp.grn_content_version(id) WHERE id = $1`, [request.params.id, request.user!.id]);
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
          `UPDATE erp.grn SET status = 'draft', weight_approval = 'not_needed', weight_level = NULL, weight_approved_by = NULL, weight_approved_at = NULL, weight_approved_version = NULL, weight_note = NULL, weight_decision = NULL, weight_decision_note = NULL,
                  over_approval = 'not_needed', over_approved_by = NULL, over_approved_at = NULL, over_approved_version = NULL WHERE id = $1`,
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

  /**
   * After an approval: posts the GRN once nothing else waits. An approval counts only for the level it was given at
   * (Codex P1): the cumulative over-receipt and the weight level are worked out again now; if either is above what the
   * recorded approver could accept, that approval is cleared and the GRN waits again — the right approver is alerted.
   */
  async function finishIfApproved(db: pg.PoolClient, request: FastifyRequest, grnId: number): Promise<{ status: string; message?: string; needsWeight?: string | null; needsOver?: string | null; number?: string; poNotes?: string[] }> {
    const g = (await db.query<{ weight_approval: string; weight_level: string | null; weight_by: number | null; over_approval: string; over_by: number | null }>(
      'SELECT weight_approval, weight_level, weight_approved_by::int AS weight_by, over_approval, over_approved_by::int AS over_by FROM erp.grn WHERE id = $1', [grnId])).rows[0]!;
    if (g.weight_approval === 'pending' || g.over_approval === 'pending') return { status: 'waiting' };
    const needs = (await db.query<{ weight: string | null; over: string | null }>('SELECT * FROM erp.grn_needs($1)', [grnId])).rows[0]!;
    const reasons: string[] = [];
    let weightAgain: string | null = null;
    let overAgain: string | null = null;
    if (needs.weight !== null) {
      const covered = g.weight_approval === 'approved' && g.weight_by !== null && rank(g.weight_level) >= rank(needs.weight)
        && (await db.query<{ ok: boolean }>('SELECT erp.may_cover_weight($1, $2) AS ok', [g.weight_by, needs.weight])).rows[0]!.ok;
      if (!covered) {
        weightAgain = needs.weight;
        reasons.push(needs.weight === 'limit' ? 'the weight difference is now above the upper limit: an Owner approves it' : 'the weight difference needs a reason and the weighbridge photo');
        await db.query(`UPDATE erp.grn SET weight_approval = 'pending', weight_level = NULL, weight_approved_by = NULL, weight_approved_at = NULL, weight_approved_version = NULL, weight_decision = NULL, weight_decision_note = NULL WHERE id = $1`, [grnId]);
      }
    }
    if (needs.over !== null) {
      const covered = g.over_by !== null && (await db.query<{ ok: boolean }>('SELECT erp.may_accept_over($1, $2) AS ok', [g.over_by, needs.over])).rows[0]!.ok;
      if (!covered) {
        overAgain = needs.over;
        reasons.push(needs.over === 'owner' ? 'another receipt has taken it above the first over-receipt limit: only an Owner accepts it now (O14)' : 'the extra quantity waits to be accepted (O14)');
        await db.query(`UPDATE erp.grn SET over_approval = 'pending', over_approved_by = NULL, over_approved_at = NULL, over_approved_version = NULL WHERE id = $1`, [grnId]);
      }
    }
    if (reasons.length) {
      if (weightAgain === 'limit' || overAgain === 'owner') await alertOwners(db, grnId, `waits for an Owner again: ${reasons.join('; ')}.`);
      return { status: 'waiting', message: `Not posted — the approval given no longer covers it: ${reasons.join('; ')}.`, needsWeight: weightAgain, needsOver: overAgain };
    }
    await syncRates(db, grnId);
    const problems = (await db.query<{ p: string[] }>('SELECT erp.grn_problems($1) AS p', [grnId])).rows[0]!.p;
    if (problems.length) throw new FieldsError({ post: problems.join('\n') }, 'The GRN cannot be posted yet:');
    return postNow(db, request, grnId);
  }

  /**
   * Codex P1 (15 Nov 2026): an Owner's approval to receive without an order covers exactly the content reviewed. After
   * any change to the GRN (vendor, lines, products, quantities, rates, basis, reason, bars) the approval is cleared, the
   * GRN waits for the Owner again and the Owners are alerted. (Posting refuses a stale approval in the database too.)
   */
  async function clearStaleNoPo(db: pg.PoolClient, grnId: number): Promise<string | undefined> {
    const { rowCount } = await db.query(
      `UPDATE erp.grn SET no_po_approved_by = NULL, no_po_approved_at = NULL, no_po_approved_version = NULL
        WHERE id = $1 AND no_po_approved_at IS NOT NULL AND no_po_approved_version IS DISTINCT FROM erp.grn_content_version(id)`,
      [grnId],
    );
    if (!rowCount) return undefined;
    await alertOwners(db, grnId, 'was changed after an Owner approved receiving it without an order: it waits for an Owner’s approval again (N03).');
    return 'Changed after the Owner approved receiving without an order: it waits for the Owner’s approval again (N03).';
  }

  /** An Owner alert about a GRN (shown on the Alerts screen with a link to the GRN). */
  async function alertOwners(db: pg.PoolClient, grnId: number, what: string): Promise<void> {
    const g = (await db.query<{ label: string }>(
      `SELECT coalesce(g.number, 'Draft GRN of ' || to_char(g.grn_date, 'DD Mon YYYY')) || ' (' || v.legal_name || ', challan ' || g.challan_no || ')' AS label
         FROM erp.grn g JOIN erp.vendor v ON v.id = g.vendor_id WHERE g.id = $1`, [grnId])).rows[0]!;
    await db.query(`INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ('grn_weight', 'grn', $1, $2)`, [grnId, `${g.label} ${what}`.slice(0, 2000)]);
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
    // Q05: posted with a weight difference — the Owner is alerted at once with the three weights and both differences.
    const diffs = await db.query<{ line_no: number; label: string; actual: string; vendor: string | null; calc: string | null; vd: string | null; cd: string | null }>(
      `SELECT line_no, label, actual::text AS actual, vendor::text AS vendor, calc::text AS calc, vendor_diff_pct::text AS vd, calc_diff_pct::text AS cd
         FROM erp.grn_weight_check($1) WHERE level <> 'ok' ORDER BY line_no`, [grnId]);
    if (diffs.rows.length) {
      const reason = (await db.query<{ n: string | null }>('SELECT weight_note AS n FROM erp.grn WHERE id = $1', [grnId])).rows[0]!.n;
      const text = diffs.rows.map((d) => `line ${d.line_no} ${d.label}: vendor ${d.vendor ?? '—'} kg, calculated ${d.calc ?? '—'} kg, weighed ${d.actual} kg (${d.vd === null ? 'no vendor weight' : `${signed(d.vd)}% vs vendor`}, ${d.cd === null ? '—' : `${signed(d.cd)}% vs calculated`})`).join('; ');
      await alertOwners(db, grnId, `posted with a weight difference by ${request.user!.fullName} — ${text}. Reason: ${reason ?? '—'}. Mark it Accepted or Claim from vendor.`);
    }
    // O08: posting is allowed without the MTC an order requires; the bars carry "MTC pending".
    const mtc = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM erp.stock_piece sp JOIN erp.grn_line l ON l.id = sp.grn_line_id WHERE l.grn_id = $1 AND sp.mtc_pending', [grnId])).rows[0]!.n;
    return { status: 'posted', number: doc.formatted, poNotes: notes, ...(mtc ? { warning: `MTC is pending: ${mtc} ${mtc === 1 ? 'bar is' : 'bars are'} marked “MTC pending” (O08).` } : {}) };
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

const rank = (level: string | null) => (level === 'limit' ? 2 : level === 'difference' ? 1 : 0);
const signed = (pct: string) => (pct.startsWith('-') ? pct : `+${pct}`);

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
  // Codex (16 Nov 2026): the orders this GRN receives against, and all their lines, are locked too — before the
  // version the person saw is checked, and until posting and any automatic confirmation are done — so an order
  // cannot change unseen in between.
  await db.query(
    `SELECT 1 FROM erp.purchase_order WHERE id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = $1)
      ORDER BY id FOR UPDATE`,
    [grnId],
  );
  await db.query(
    `SELECT 1 FROM erp.purchase_order_line WHERE po_id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = $1)
      ORDER BY id FOR UPDATE`,
    [grnId],
  );
  return rows[0];
}

