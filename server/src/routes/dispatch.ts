// Phase 5a + 4b — cutting (CT01–CT10), delivery challans (L01–L20), sales invoices (I01–I24) and credit notes (K01–K07).
// Migrations 025 and 026 hold the rules; this file reads the screen's words, checks amounts as text, sends the Owner
// the alerts the rules ask for, and lets the database refuse what it must.
//
//   stock.cut                       plan, release, weigh and cancel cuts
//   sales.delivery.create           make, post, dispatch and cancel challans
//   sales.invoice.create            change and submit invoices, raise credit notes
//   sales.invoice.correct.approve   approve and post invoices and credit notes (never the maker), correct wording
//   sales.invoice.cancel            cancel a posted invoice (Owner, Accounts head)

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, isoDate, notFound } from '../purchase/lines.js';
import { rupeeText } from '../purchase/pdf.js';
import { alertOwner, anyObject, dateField, FREIGHT, FREIGHT_LABELS, idField, idParams, kgField, must, oneOf, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/documentPdf.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

export const READ_CUTTING = 'any:stock.cut|stock.view|sales.order.create';
export const READ_CHALLANS = 'any:sales.delivery.create|sales.invoice.create|sales.order.create|report.view';
export const READ_INVOICES = 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view';

const JOB_WORDS: Record<string, string> = { planned: 'Planned', released: 'Released to the floor', weighed: 'Cut and weighed', cancelled: 'Cancelled' };
const CHALLAN_WORDS: Record<string, string> = { draft: 'Draft', ready: 'Ready', dispatched: 'Dispatched', delivered: 'Delivered', invoiced: 'Invoiced', cancelled: 'Cancelled' };
const INVOICE_WORDS: Record<string, string> = { draft: 'Draft', submitted: 'Waiting for approval', posted: 'Posted', cancelled: 'Cancelled' };
const CN_WORDS: Record<string, string> = { draft: 'Draft', posted: 'Posted', cancelled: 'Cancelled' };
const ADDRESS = (a: string) => `(SELECT x.line1 || coalesce(', ' || x.line2, '') || ', ' || x.city || coalesce(' ' || x.pincode, '') FROM erp.address x WHERE x.id = ${a})`;
const money = (v?: string | null) => rupeeText(v ?? null);
const trimQty = (s?: string | null) => (!s ? '' : s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/** Whole units of a decimal text with `places` decimals ("12.5", 3 → 12500n): exact, never a float. */
const units = (v: string, places: number) => {
  const [w = '0', f = ''] = v.replace('-', '').split('.');
  return BigInt(w + (f + '000').slice(0, places));
};
/** Is the weight `a` (kg) further than `pct` % from `b` (kg)? */
export function outside(a: string, b: string, pct: string): boolean {
  const x = units(a, 3);
  const y = units(b, 3);
  return (x > y ? x - y : y - x) * 10000n > y * units(pct, 2);
}

/** Who may read the customers and plants to send to, or to record a complaint for. */
const READ_SITES = 'any:sales.order.create|sales.delivery.create|sales.invoice.create|purchase.receive';

export function registerDispatchRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;

  // =============================================================================================================
  // Cutting
  // =============================================================================================================
  registerList(app, {
    path: '/cutting', permission: READ_CUTTING, key: 'jobs', order: 'j.id DESC', file: 'cutting-jobs',
    from: `erp.cutting_job j JOIN erp.sales_order_line l ON l.id = j.order_line_id JOIN erp.sales_order o ON o.id = l.order_id JOIN erp.customer_site s ON s.id = o.site_id
           JOIN erp.customer c ON c.id = s.customer_id JOIN erp.stock_piece sp ON sp.id = j.piece_id JOIN erp.machine m ON m.id = j.machine_id LEFT JOIN erp.app_user op ON op.id = j.operator_id`,
    columns: `j.id::int AS id, j.status, o.number AS "order", l.line_no AS "lineNo", c.legal_name AS customer, erp.product_label(l.product_id) AS product, sp.number AS bar,
              j.pieces, trim_scale(j.cut_length_mm)::text AS "lengthMm", m.name AS machine, op.full_name AS operator, j.cut_kg::text AS "cutKg", j.loss_kg::text AS "lossKg",
              to_char(o.delivery_date, 'YYYY-MM-DD') AS "deliveryDate"`,
    search: ['o.number', 'c.legal_name', 'sp.number'],
    statuses: { planned: `j.status = 'planned'`, released: `j.status = 'released'`, weighed: `j.status = 'weighed'`, cancelled: `j.status = 'cancelled'`, open: `j.status IN ('planned', 'released')` },
    excel: [['Job', 'id'], ['Status', 'statusLabel'], ['Order', 'order'], ['Customer', 'customer'], ['Product', 'product'], ['Bar', 'bar'], ['Pieces', 'pieces'], ['Length (mm)', 'lengthMm'], ['Machine', 'machine'], ['Operator', 'operator'], ['Cut kg', 'cutKg'], ['Loss kg', 'lossKg']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: JOB_WORDS[r.status as string] })),
    extra: (request) => ({ may: { plan: may(request, 'stock.cut') } }),
  });

  // CT01: confirmed order lines that need cutting (a length is ordered), not on hold, with what is cut and planned so far.
  app.get('/cutting/to-cut', { config: { permission: READ_CUTTING } }, async () => {
    const { rows } = await app.db.query(
      `SELECT l.id::int AS "orderLineId", o.id::int AS "orderId", o.number AS "order", l.line_no AS "lineNo", c.legal_name || ' · ' || s.plant_name AS customer,
              erp.product_label(l.product_id) AS product, l.unit, l.quantity::text AS quantity, trim_scale(w.length_mm)::text AS "lengthMm", trim_scale(w.width_mm)::text AS "widthMm",
              w.finish_size AS "finishSize", w.rough_size AS "roughSize", l.light_cut AS "lightCut", coalesce((SELECT nesting FROM erp.product WHERE id = l.product_id), false) AS nesting, to_char(coalesce(l.delivery_date, o.delivery_date), 'YYYY-MM-DD') AS "deliveryDate",
              coalesce((SELECT sum(j.pieces) FROM erp.cutting_job j WHERE j.order_line_id = l.id AND j.status = 'weighed'), 0)::int AS cut,
              coalesce((SELECT sum(j.pieces) FROM erp.cutting_job j WHERE j.order_line_id = l.id AND j.status IN ('planned', 'released')), 0)::int AS planned
         FROM erp.sales_order_line l JOIN erp.sales_order_line_work w ON w.id = l.id JOIN erp.sales_order o ON o.id = l.order_id JOIN erp.customer_site s ON s.id = o.site_id JOIN erp.customer c ON c.id = s.customer_id
        WHERE o.status = 'confirmed' AND l.unit IN ('pcs', 'bar') AND w.length_mm IS NOT NULL
          AND coalesce((SELECT sum(j.pieces) FROM erp.cutting_job j WHERE j.order_line_id = l.id AND j.status IN ('planned', 'released', 'weighed')), 0) < l.quantity
        ORDER BY o.delivery_date, o.id, l.line_no LIMIT 300`,
    );
    return { lines: rows };
  });

  app.get('/cutting/choices', { config: { permission: READ_CUTTING } }, async () => ({
    machines: (await app.db.query(`SELECT id::int AS id, code, name, trim_scale(kerf_mm)::text AS "kerfMm" FROM erp.machine WHERE is_active ORDER BY code`)).rows,
    operators: (await app.db.query(`SELECT u.id::int AS id, u.full_name AS name FROM erp.app_user u WHERE u.is_active AND erp.user_may(u.id, 'stock.cut') ORDER BY u.full_name`)).rows,
  }));

  // CT03, CT04: the bars that fit — remnants first, then the oldest; never held or planned.
  app.get<{ Querystring: { lineId?: string; lengthMm?: string; pieces?: string; machineId?: string } }>('/cutting/suggest', { config: { permission: READ_CUTTING } }, async (request) => {
    const line = idOf(request.query.lineId);
    if (!line) return { bars: [] };
    const errors: Errors = {};
    const length = rupeesField(request.query.lengthMm, 'length', errors, 'lengthMm') ?? '0.01';
    const pieces = /^\d{1,4}$/.test(clean(request.query.pieces)) ? clean(request.query.pieces) : '1';
    const { rows } = await app.db.query(
      `SELECT piece_id::int AS "pieceId", number, product, trim_scale(length_mm)::text AS "lengthMm", weight_kg::text AS "weightKg", remnant, to_char(received_on, 'YYYY-MM-DD') AS "receivedOn"
         FROM erp.cutting_suggestions($1, $2::numeric, $3::int, coalesce((SELECT kerf_mm FROM erp.machine WHERE id = $4), 0))`,
      [line, length, pieces, idOf(request.query.machineId)],
    );
    return { bars: rows };
  });

  async function jobBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT j.id::int AS id, j.status, j.order_line_id::int AS "orderLineId", o.id::int AS "orderId", o.number AS "order", l.line_no AS "lineNo", erp.product_label(l.product_id) AS product,
              c.legal_name || ' · ' || s.plant_name AS customer, sp.number AS bar, sp.id::int AS "pieceId", trim_scale(sp.length_mm)::text AS "barLengthMm",
              j.machine_id::int AS "machineId", m.name AS machine, trim_scale(j.kerf_mm)::text AS "kerfMm", j.operator_id::int AS "operatorId", op.full_name AS operator,
              trim_scale(j.cut_length_mm)::text AS "lengthMm", trim_scale(j.cut_width_mm)::text AS "widthMm", j.pieces, j.bar_kg::text AS "barKg", j.cut_kg::text AS "cutKg",
              j.remnant_kg::text AS "remnantKg", j.scrap_kg::text AS "scrapKg", j.loss_kg::text AS "lossKg", j.note, j.status_reason AS "statusReason",
              w.finish_size AS "finishSize", w.rough_size AS "roughSize", l.light_cut AS "lightCut", pu.full_name AS "plannedBy", wu.full_name AS "weighedBy",
              erp.piece_calc_weight_kg(sp.product_id, 1, j.cut_length_mm, j.cut_width_mm)::text AS "calcKg"
         FROM erp.cutting_job j JOIN erp.sales_order_line l ON l.id = j.order_line_id JOIN erp.sales_order_line_work w ON w.id = l.id JOIN erp.sales_order o ON o.id = l.order_id JOIN erp.customer_site s ON s.id = o.site_id
         JOIN erp.customer c ON c.id = s.customer_id JOIN erp.stock_piece sp ON sp.id = j.piece_id JOIN erp.machine m ON m.id = j.machine_id
         LEFT JOIN erp.app_user op ON op.id = j.operator_id JOIN erp.app_user pu ON pu.id = j.planned_by LEFT JOIN erp.app_user wu ON wu.id = j.weighed_by WHERE j.id = $1`,
      [id],
    )).rows[0];
    if (!head) throw notFound('cutting job');
    const made = (await app.db.query(
      `SELECT sp.id::int AS id, sp.number, sp.source, trim_scale(sp.length_mm)::text AS "lengthMm", sp.weight_kg::text AS "weightKg", erp.piece_location(sp.id) AS location
         FROM erp.stock_piece sp WHERE sp.cutting_job_id = $1 ORDER BY sp.id`, [id])).rows;
    const cut = may(request, 'stock.cut');
    return {
      job: { ...head, statusLabel: JOB_WORDS[head.status] }, made,
      may: { release: head.status === 'planned' && cut, weigh: head.status === 'released' && cut, cancel: (head.status === 'planned' || head.status === 'released') && cut },
    };
  }
  app.get<{ Params: { id: number } }>('/cutting/:id', { config: { permission: READ_CUTTING }, schema: { params: idParams } }, async (request) => jobBody(request.params.id, request));

  app.post<{ Body: Body }>('/cutting', { config: { permission: 'stock.cut' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const orderLineId = idField(b.orderLineId, 'order line', errors, 'orderLineId', true);
    const machineId = idField(b.machineId, 'machine', errors, 'machineId', true);
    const operatorId = idField(b.operatorId, 'operator', errors, 'operatorId');
    const cutLength = rupeesField(b.cutLengthMm, 'length to cut', errors, 'cutLengthMm', true);
    const cutWidth = rupeesField(b.cutWidthMm, 'width to cut', errors, 'cutWidthMm');
    const pieces = clean(b.pieces);
    if (!/^\d{1,4}$/.test(pieces) || pieces === '0') errors.pieces = 'The number of pieces is a whole number, at least 1.';
    const pieceId = idOf(b.pieceId);
    const typed = clean(b.barNumber);
    if (!pieceId && !typed) errors.pieceId = 'Choose the bar to cut, or type its number (CT03).';
    const note = textField(b.note, 300, 'note', errors, 'note');
    const skipNest = textField(b.skipNestReason, 300, 'reason for cutting without a nest', errors, 'skipNestReason');
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => {
      // CT03: a typed or scanned number goes through the same checks as a chosen bar.
      const piece = pieceId ?? (await db.query<{ id: number }>('SELECT id::int AS id FROM erp.stock_piece WHERE number = $1', [typed])).rows[0]?.id;
      if (!piece) throw new FlowError(409, `There is no bar numbered ${typed} (CT10).`);
      return (await db.query<{ id: number }>(
        `INSERT INTO erp.cutting_job (company_id, order_line_id, piece_id, machine_id, operator_id, cut_length_mm, cut_width_mm, pieces, kerf_mm, note, planned_by, nest_skip_reason, nest_skipped_by)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8::int, 0, $9, $10, $11, CASE WHEN $11::text IS NOT NULL THEN $10::bigint END) RETURNING id::int AS id`,
        [await companyId(db), orderLineId, piece, machineId, operatorId, cutLength, cutWidth, pieces, note, me(request), skipNest],
      )).rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id });
  });

  const cstep = stepsOf(app, '/cutting');
  cstep('release', 'stock.cut', async (db, id, request) => {
    const operator = idOf(request.body?.operatorId);
    await must(db, `UPDATE erp.cutting_job SET status = 'released', released_by = $2, operator_id = coalesce($3, operator_id) WHERE id = $1 AND status = 'planned'`,
      [id, me(request), operator], 'Only a planned cut is released.');
  });
  cstep('cancel', 'stock.cut', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.cutting_job SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status IN ('planned', 'released')`, [id, reason], 'This cut is already weighed or cancelled.');
  }, 'cancelling the cut');
  // CT09, CT10: every piece weighed; the bar goes out, the pieces and the remnant come in; outside the tolerance the Owner hears.
  cstep('weigh', 'stock.cut', async (db, id, request) => {
    const errors: Errors = {};
    const raw = Array.isArray(request.body?.weights) ? (request.body.weights as unknown[]) : [];
    const weights = raw.map((w, i) => kgField(w, `weight of piece ${i + 1}`, errors, `weights.${i}`, true) ?? '0');
    if (weights.length === 0) errors.weights = 'Weigh every piece (CT09).';
    const remnantLength = rupeesField(request.body?.remnantLengthMm, 'length of what is left', errors, 'remnantLengthMm');
    const remnantKg = kgField(request.body?.remnantKg, 'weight of what is left', errors, 'remnantKg');
    if (remnantKg && !remnantLength) errors.remnantLengthMm = 'Give the length of what is left, so it is a remnant or scrap (RM02).';
    throwIfAny(errors);
    const j = (await db.query<{ calc: string | null; tol: string; order: string }>(
      `SELECT erp.piece_calc_weight_kg(sp.product_id, 1, j.cut_length_mm, j.cut_width_mm)::text AS calc, (SELECT weight_tolerance_pct::text FROM erp.sales_settings ORDER BY company_id LIMIT 1) AS tol, o.number AS order
         FROM erp.cutting_job j JOIN erp.stock_piece sp ON sp.id = j.piece_id JOIN erp.sales_order_line l ON l.id = j.order_line_id JOIN erp.sales_order o ON o.id = l.order_id WHERE j.id = $1`, [id])).rows[0];
    if (!j) throw notFound('cutting job');
    await db.query(`SELECT erp.cutting_weigh($1, $2::numeric[], $3::numeric, $4::numeric, $5)`, [id, weights, remnantLength, remnantKg, me(request)]);
    const off = j.calc ? weights.filter((w) => outside(w, j.calc!, j.tol)) : [];
    if (off.length) await alertOwner(db, 'cut_weight', 'cutting_job', id, `Cut for order ${j.order}: ${off.length} piece(s) weigh more than ${j.tol}% away from the worked-out ${j.calc} kg (${off.join(', ')} kg).`);
    return { ok: true };
  });

  // =============================================================================================================
  // Delivery challans
  // =============================================================================================================
  registerList(app, {
    path: '/challans', permission: READ_CHALLANS, key: 'challans', order: 'd.id DESC', file: 'challans',
    from: `erp.delivery_challan d JOIN erp.customer_site s ON s.id = d.customer_site_id JOIN erp.customer c ON c.id = s.customer_id LEFT JOIN erp.sales_invoice i ON i.challan_id = d.id`,
    columns: `d.id::int AS id, d.number, d.kind, d.status, c.legal_name || ' · ' || s.plant_name AS customer, to_char(d.challan_date, 'YYYY-MM-DD') AS "challanDate",
              d.vehicle_no AS "vehicleNo", d.lr_no AS "lrNo", (SELECT count(*)::int FROM erp.delivery_challan_line WHERE challan_id = d.id) AS pieces,
              coalesce((SELECT sum(weight_kg) FROM erp.delivery_challan_line WHERE challan_id = d.id), (SELECT sum(kg) FROM erp.challan_scrap_line WHERE challan_id = d.id), (SELECT sum(coalesce(m.cut_kg + m.left_kg, m.weight_kg)) FROM erp.challan_own_line x JOIN erp.customer_material_line m ON m.id = x.material_id WHERE x.challan_id = d.id))::text AS "weightKg", erp.challan_value(d.id)::text AS value, i.id::int AS "invoiceId", i.status AS "invoiceStatus"`,
    search: ['d.number', 'c.legal_name', 's.plant_name', 'd.vehicle_no', 'd.lr_no'],
    statuses: { draft: `d.status = 'draft'`, ready: `d.status = 'ready'`, dispatched: `d.status = 'dispatched'`, delivered: `d.status = 'delivered'`, invoiced: `d.status = 'invoiced'`, cancelled: `d.status = 'cancelled'`, open: `d.status IN ('ready', 'dispatched', 'delivered')` },
    ids: { siteId: 'd.customer_site_id' }, date: 'd.challan_date',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Customer', 'customer'], ['Date', 'challanDate'], ['Pieces', 'pieces'], ['Kg', 'weightKg'], ['Value with GST (₹)', 'value'], ['Vehicle', 'vehicleNo'], ['LR', 'lrNo']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: CHALLAN_WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'sales.delivery.create') } }),
  });

  app.get('/sales/sites', { config: { permission: READ_SITES } }, async () => ({
    sites: (await app.db.query(
      `SELECT s.id::int AS id, c.legal_name AS customer, s.plant_name AS plant,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'isDefault', a.is_default, 'text', erp.address_text(a.id)) ORDER BY a.kind, a.is_default DESC, a.id)
                          FROM erp.address a WHERE a.customer_site_id = s.id AND a.is_active), '[]') AS addresses
         FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id
        WHERE s.is_active AND erp.party_usable_for_new_document('customer', c.id) ORDER BY c.legal_name, s.site_no`)).rows,
  }));

  // L02, L12: what a plant can be sent — each open order line with the free pieces that fit it (its own cut pieces first).
  app.get<{ Querystring: { siteId?: string; challanId?: string; complaintId?: string } }>('/challans/ready', { config: { permission: 'sales.delivery.create' } }, async (request) => {
    const site = idOf(request.query.siteId);
    if (!site) return { lines: [] };
    const complaint = idOf(request.query.complaintId);
    if (complaint) {
      // MC03: a replacement may be any free piece of a product the complaint's challan sent (or an approved equivalent).
      const { rows } = await app.db.query(
        `SELECT NULL::int AS "orderLineId", 'Replacement' AS "order", false AS "onHold", row_number() OVER (ORDER BY x.product_id)::int AS "lineNo", erp.product_label(x.product_id) AS product,
                NULL::text AS "customerGrade", 'pcs' AS unit, '0' AS quantity, NULL::text AS "orderedKg", '0.000' AS "sentKg",
                coalesce((SELECT jsonb_agg(jsonb_build_object('pieceId', sp.id, 'number', sp.number, 'weightKg', b.weight_kg::text, 'pieces', b.pieces, 'lengthMm', trim_scale(sp.length_mm)::text,
                                                              'cutForLine', false, 'product', erp.product_label(sp.product_id)) ORDER BY sp.source = 'remnant' DESC, sp.received_on, sp.id)
                            FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0
                           WHERE sp.product_id IN (SELECT erp.products_for(x.product_id)) AND erp.piece_free(sp.id) AND sp.cutting_job_id IS NULL), '[]') AS pieces
           FROM (SELECT DISTINCT sp.product_id FROM erp.complaint c LEFT JOIN erp.sales_invoice i ON i.id = c.invoice_id
                   JOIN erp.delivery_challan_line d ON d.challan_id = coalesce(c.challan_id, i.challan_id) JOIN erp.stock_piece sp ON sp.id = d.piece_id WHERE c.id = $1) x`,
        [complaint],
      );
      return { lines: rows };
    }
    const { rows } = await app.db.query(
      `SELECT l.id::int AS "orderLineId", o.number AS "order", o.status = 'held' AS "onHold", l.line_no AS "lineNo", erp.product_label(l.product_id) AS product, (SELECT g.code FROM erp.grade g WHERE g.id = l.grade_id) AS "customerGrade",
              l.unit, l.quantity::text AS quantity, l.weight_kg::text AS "orderedKg", erp.order_line_sent_kg(l.id)::text AS "sentKg",
              coalesce((SELECT jsonb_agg(jsonb_build_object('pieceId', sp.id, 'number', sp.number, 'weightKg', b.weight_kg::text, 'pieces', b.pieces, 'lengthMm', trim_scale(sp.length_mm)::text,
                                                            'cutForLine', sp.source = 'cut' AND j.order_line_id = l.id, 'product', erp.product_label(sp.product_id))
                                        ORDER BY (sp.source = 'cut' AND j.order_line_id = l.id) DESC NULLS LAST, sp.source = 'remnant' DESC, sp.received_on, sp.id)
                          FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0 LEFT JOIN erp.cutting_job j ON j.id = sp.cutting_job_id
                         WHERE sp.product_id IN (SELECT erp.products_for(l.product_id)) AND erp.piece_free(sp.id) AND NOT erp.piece_kept_elsewhere(sp.id, l.id)
                           AND (sp.source <> 'cut' OR j.order_line_id = l.id)
                           AND NOT EXISTS (SELECT 1 FROM erp.delivery_challan_line x JOIN erp.delivery_challan y ON y.id = x.challan_id
                                            WHERE x.piece_id = sp.id AND y.status = 'draft' AND y.id IS DISTINCT FROM $2::bigint)), '[]') AS pieces
         FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id
        WHERE o.site_id = $1 AND o.status IN ('confirmed', 'held') ORDER BY o.delivery_date, o.id, l.line_no`,
      [site, idOf(request.query.challanId)],
    );
    return { lines: rows };
  });

  interface ChallanInput { complaintId: number | null; customerSiteId: number; deliveryAddressId: number | null; kind: 'sale' | 'replacement' | 'scrap'; freightTerms: string | null; transporterId: number | null; vehicleNo: string | null; lines: { orderLineId: number | null; pieceId: number; printGrade: string | null }[] }
  function checkChallan(b: Body): ChallanInput {
    const errors: Errors = {};
    const lines = (Array.isArray(b.lines) ? (b.lines as Body[]) : []).slice(0, 200).map((l, i) => ({
      orderLineId: idField(l.orderLineId, `order line of line ${i + 1}`, errors, `lines.${i}.orderLineId`),
      pieceId: idField(l.pieceId, `piece of line ${i + 1}`, errors, `lines.${i}.pieceId`, true) ?? 0,
      printGrade: textField(l.printGrade, 60, `grade name printed on line ${i + 1}`, errors, `lines.${i}.printGrade`),
    }));
    if (lines.length === 0) errors.lines = 'Choose at least one piece to send (L12).';
    const input = {
      complaintId: idField(b.complaintId, 'complaint', errors, 'complaintId'),
      customerSiteId: idField(b.customerSiteId, 'customer and plant', errors, 'customerSiteId', true) ?? 0,
      deliveryAddressId: idField(b.deliveryAddressId, 'delivery address', errors, 'deliveryAddressId'),
      kind: oneOf(b.kind, ['sale', 'replacement', 'scrap'] as const, 'kind of challan', errors, 'kind') ?? 'sale',
      freightTerms: oneOf(b.freightTerms, FREIGHT, 'freight terms', errors, 'freightTerms'),
      transporterId: idField(b.transporterId, 'transporter', errors, 'transporterId'),
      vehicleNo: textField(b.vehicleNo, 20, 'vehicle number', errors, 'vehicleNo'),
      lines,
    };
    throwIfAny(errors);
    return input;
  }
  async function saveChallan(db: pg.PoolClient, id: number | null, c: ChallanInput, userId: number): Promise<number> {
    const delivery = c.deliveryAddressId ?? (await db.query<{ id: number }>(`SELECT id::int AS id FROM erp.address WHERE customer_site_id = $1 AND kind = 'delivery' AND is_active ORDER BY is_default DESC, id LIMIT 1`, [c.customerSiteId])).rows[0]?.id ?? null;
    if (c.deliveryAddressId && (await db.query('SELECT 1 FROM erp.address WHERE id = $1 AND customer_site_id = $2 AND is_active', [c.deliveryAddressId, c.customerSiteId])).rowCount === 0) {
      throw new FlowError(400, 'That delivery address is not one of this plant’s (L06).');
    }
    // L08: freight terms come from the order when not chosen.
    const freight = c.freightTerms ?? (await db.query<{ f: string | null }>(`SELECT o.freight_terms AS f FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id WHERE l.id = $1`, [c.lines.find((l) => l.orderLineId)?.orderLineId ?? 0])).rows[0]?.f ?? null;
    if (id === null) {
      id = (await db.query<{ id: number }>(
        `INSERT INTO erp.delivery_challan (company_id, kind, customer_site_id, delivery_address_id, challan_date, freight_terms, transporter_id, vehicle_no, created_by, complaint_id)
         VALUES ($1, $2, $3, $4, erp.today_ist(), $5, $6, $7, $8, $9) RETURNING id::int AS id`,
        [await companyId(db), c.kind, c.customerSiteId, delivery, freight, c.transporterId, c.vehicleNo, userId, c.complaintId],
      )).rows[0]!.id;
    } else {
      await must(db, `UPDATE erp.delivery_challan SET delivery_address_id = $2, freight_terms = $3, transporter_id = $4, vehicle_no = $5, credit_approved_by = NULL, over_send_approved_by = NULL WHERE id = $1 AND status = 'draft'`,
        [id, delivery, freight, c.transporterId, c.vehicleNo], 'Only a draft challan changes its pieces; a posted one is cancelled (L18).');
      await db.query('DELETE FROM erp.delivery_challan_line WHERE challan_id = $1', [id]);
    }
    let n = 0;
    for (const l of c.lines) {
      n += 1;
      // L12, L13: the whole piece goes, at its scale weight in stock.
      const r = await db.query(
        `INSERT INTO erp.delivery_challan_line (challan_id, line_no, order_line_id, piece_id, print_grade, pieces, weight_kg, length_mm)
         SELECT $1, $2, $3, sp.id, $5, b.pieces, b.weight_kg, sp.length_mm FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0 WHERE sp.id = $4`,
        [id, n, l.orderLineId, l.pieceId, l.printGrade],
      );
      if (r.rowCount === 0) throw new FlowError(409, `Line ${n}: that piece is not in Main stock (L12).`);
    }
    return id;
  }
  app.post<{ Body: Body }>('/challans', { config: { permission: 'sales.delivery.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const c = checkChallan(request.body);
    const id = await withActor(app.db, actorOf(request), (db) => saveChallan(db, null, c, me(request))).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  app.put<{ Params: { id: number }; Body: Body }>('/challans/:id', { config: { permission: 'sales.delivery.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const c = checkChallan(request.body);
    await withActor(app.db, actorOf(request), (db) => saveChallan(db, request.params.id, c, me(request))).catch(rethrowDb);
    return { ok: true };
  });

  async function challanBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT d.id::int AS id, d.number, d.kind, d.status, d.customer_site_id::int AS "customerSiteId", c.legal_name AS customer, s.plant_name AS plant, c.gstin,
              d.delivery_address_id::int AS "deliveryAddressId", ${ADDRESS('d.delivery_address_id')} AS "deliveryAddress", to_char(d.challan_date, 'YYYY-MM-DD') AS "challanDate",
              d.freight_terms AS "freightTerms", d.transporter_id::int AS "transporterId", t.legal_name AS transporter, d.vehicle_no AS "vehicleNo", d.lr_no AS "lrNo",
              to_char(d.lr_date, 'YYYY-MM-DD') AS "lrDate", d.eway_bill_no AS "ewayBillNo", d.eway_consolidated_no AS "ewayConsolidatedNo", d.received_note AS "receivedNote", d.status_reason AS "statusReason",
              cu.full_name AS "madeBy", pu.full_name AS "postedBy", ca.full_name AS "creditApprovedBy", oa.full_name AS "overSendApprovedBy", ow.full_name AS "ownerApprovedBy",
              erp.challan_value(d.id)::text AS value, erp.sales_inter_state(d.customer_site_id, d.delivery_address_id) AS "interState",
              CASE WHEN d.status = 'draft' THEN erp.challan_problems(d.id) ELSE '{}' END AS problems,
              i.id::int AS "invoiceId", i.status AS "invoiceStatus",
              (SELECT CASE WHEN erp.sales_inter_state(d.customer_site_id, d.delivery_address_id) THEN eway_inter_limit ELSE eway_intra_limit END FROM erp.sales_settings WHERE company_id = d.company_id) < erp.challan_value(d.id) AS "ewayNeeded"
         FROM erp.delivery_challan d JOIN erp.customer_site s ON s.id = d.customer_site_id JOIN erp.customer c ON c.id = s.customer_id JOIN erp.app_user cu ON cu.id = d.created_by
         LEFT JOIN erp.vendor t ON t.id = d.transporter_id LEFT JOIN erp.app_user pu ON pu.id = d.posted_by LEFT JOIN erp.app_user ca ON ca.id = d.credit_approved_by
         LEFT JOIN erp.app_user oa ON oa.id = d.over_send_approved_by LEFT JOIN erp.app_user ow ON ow.id = d.owner_approved_by LEFT JOIN erp.sales_invoice i ON i.challan_id = d.id WHERE d.id = $1`,
      [id],
    )).rows[0];
    if (!head) throw notFound('challan');
    const lines = (await app.db.query(
      `SELECT k.id::int AS id, k.line_no AS "lineNo", k.order_line_id::int AS "orderLineId", o.number AS "order", sp.number AS piece, k.piece_id::int AS "pieceId", erp.product_label(sp.product_id) AS product,
              k.print_grade AS "printGrade", k.pieces, k.weight_kg::text AS "weightKg", trim_scale(k.length_mm)::text AS "lengthMm", sp.heat_no AS "heatNo", k.amount::text AS amount,
              ol.rate::text AS rate, ol.rate_basis AS "rateBasis"
         FROM erp.delivery_challan_line_calc k JOIN erp.stock_piece sp ON sp.id = k.piece_id LEFT JOIN erp.sales_order_line ol ON ol.id = k.order_line_id
         LEFT JOIN erp.sales_order o ON o.id = ol.order_id WHERE k.challan_id = $1 ORDER BY k.line_no`, [id])).rows;
    // RM06 and CT13: scrap by the kilogram, or the customer's own material going back.
    const scrapLines = (await app.db.query(`SELECT s.id::int AS id, f.name AS family, h.code AS hsn, s.kg::text AS kg, s.rate::text AS rate, round(s.kg * s.rate, 2)::text AS amount
       FROM erp.challan_scrap_line s JOIN erp.scrap_family f ON f.code = s.family LEFT JOIN erp.hsn_code h ON h.id = f.hsn_id WHERE s.challan_id = $1 ORDER BY f.sort_order`, [id])).rows;
    const ownLines = (await app.db.query(`SELECT l.id::int AS id, m.their_challan_no AS "theirChallanNo", l.grade, l.size, l.pieces, l.cut_size AS "cutSize", l.cut_pieces AS "cutPieces", l.cut_kg::text AS "cutKg", l.left_kg::text AS "leftKg", l.weight_kg::text AS "weightKg", l.charge::text AS charge
       FROM erp.challan_own_line x JOIN erp.customer_material_line l ON l.id = x.material_id JOIN erp.customer_material m ON m.id = l.receipt_id WHERE x.challan_id = $1 ORDER BY l.id`, [id])).rows;
    const make = may(request, 'sales.delivery.create');
    const owner = request.user!.isOwner;
    const st = head.status as string;
    const live = ['ready', 'dispatched', 'delivered'].includes(st);
    const problems = (head.problems as string[]) ?? [];
    return {
      challan: { ...head, statusLabel: CHALLAN_WORDS[st] }, lines, scrapLines, ownLines,
      may: {
        edit: st === 'draft' && make && !scrapLines.length && !ownLines.length, post: st === 'draft' && make,
        approveCredit: st === 'draft' && problems.some((p) => p.includes('(H01)') || p.includes('(C09)')) && may(request, 'customer.credit.override'),
        approveOverSend: st === 'draft' && problems.some((p) => p.includes('(L04)')) && owner,
        approveKind: st === 'draft' && ['replacement', 'scrap'].includes(head.kind) && !head.ownerApprovedBy && owner,
        transport: (st === 'draft' || live) && make, dispatch: st === 'ready' && make, deliver: (st === 'ready' || st === 'dispatched') && make,
        cancel: (st === 'draft' || live) && make && head.invoiceStatus !== 'submitted',
        print: st !== 'draft' && st !== 'cancelled' && (!head.ewayNeeded || !!head.ewayBillNo),
      },
    };
  }
  app.get<{ Params: { id: number } }>('/challans/:id', { config: { permission: READ_CHALLANS }, schema: { params: idParams } }, async (request) => challanBody(request.params.id, request));

  const dstep = stepsOf(app, '/challans');
  // L04 (up to the limit, an alert), L13 (outside the tolerance, an alert), then L05/L12/I01 in the database.
  dstep('post', 'sales.delivery.create', async (db, id, request) => {
    await db.query(`SELECT set_config('erp.challan_post_by', $1, true)`, [String(me(request))]);
    const c = (await db.query<{ number: string }>(`SELECT number FROM erp.challan_post($1, $2)`, [id, me(request)])).rows[0]!;
    const over = (await db.query<{ order: string; line: number; sent: string; ordered: string }>(
      `SELECT o.number AS order, ol.line_no AS line, erp.order_line_sent_kg(ol.id)::text AS sent, ol.weight_kg::text AS ordered
         FROM erp.delivery_challan_line d JOIN erp.sales_order_line ol ON ol.id = d.order_line_id JOIN erp.sales_order o ON o.id = ol.order_id
        WHERE d.challan_id = $1 AND ol.weight_kg IS NOT NULL GROUP BY o.number, ol.id, ol.line_no, ol.weight_kg HAVING erp.order_line_sent_kg(ol.id) > ol.weight_kg`, [id])).rows;
    for (const o of over) await alertOwner(db, 'challan_over_send', 'delivery_challan', id, `Challan ${c.number}: order ${o.order} line ${o.line} sent ${o.sent} kg against ${o.ordered} kg ordered.`);
    const tol = (await db.query<{ t: string }>('SELECT weight_tolerance_pct::text AS t FROM erp.sales_settings ORDER BY company_id LIMIT 1')).rows[0]!.t;
    const weights = (await db.query<{ number: string; w: string; calc: string | null }>(
      `SELECT sp.number, d.weight_kg::text AS w, sp.calc_weight_kg::text AS calc FROM erp.delivery_challan_line d JOIN erp.stock_piece sp ON sp.id = d.piece_id WHERE d.challan_id = $1`, [id])).rows;
    const off = weights.filter((x) => x.calc && outside(x.w, x.calc, tol));
    if (off.length) await alertOwner(db, 'challan_weight', 'delivery_challan', id, `Challan ${c.number}: ${off.map((x) => `${x.number} weighs ${x.w} kg against ${x.calc} kg worked out`).join('; ')} (more than ${tol}%).`);
    return { number: c.number };
  });
  dstep('approve-credit', 'customer.credit.override', async (db, id, request) => {
    await must(db, `UPDATE erp.delivery_challan SET credit_approved_by = $2 WHERE id = $1 AND status = 'draft'`, [id, me(request)], 'Only a draft challan’s credit is approved.');
  }, 'approving the credit');
  dstep('approve-over-send', 'owner', async (db, id, request) => {
    await must(db, `UPDATE erp.delivery_challan SET over_send_approved_by = $2 WHERE id = $1 AND status = 'draft'`, [id, me(request)], 'Only a draft challan is approved.');
  }, 'approving more than ordered');
  dstep('approve', 'owner', async (db, id, request) => {
    await must(db, `UPDATE erp.delivery_challan SET owner_approved_by = $2 WHERE id = $1 AND status = 'draft' AND kind IN ('replacement', 'scrap')`, [id, me(request)], 'Only a draft replacement or scrap challan is approved here.');
  }, 'the approval');
  // L07, L19: transport details and the e-way bill, until invoiced.
  dstep('transport', 'sales.delivery.create', async (db, id, request) => {
    const b = request.body ?? {};
    const errors: Errors = {};
    const values = [idField(b.transporterId, 'transporter', errors, 'transporterId'), textField(b.vehicleNo, 20, 'vehicle number', errors, 'vehicleNo'), textField(b.lrNo, 40, 'LR number', errors, 'lrNo'),
      dateField(b.lrDate, 'LR date', errors, 'lrDate'), textField(b.ewayBillNo, 12, 'e-way bill number', errors, 'ewayBillNo'),
      textField(b.ewayConsolidatedNo, 10, 'consolidated e-way bill number', errors, 'ewayConsolidatedNo')];
    if (values[5] && !/^\d{10}$/.test(values[5] as string)) errors.ewayConsolidatedNo = 'The consolidated e-way bill number has 10 digits (L19).';
    if (values[4] && !/^\d{12}$/.test(values[4] as string)) errors.ewayBillNo = 'The e-way bill number has 12 digits.';
    throwIfAny(errors);
    await must(db, `UPDATE erp.delivery_challan SET transporter_id = $2, vehicle_no = $3, lr_no = $4, lr_date = $5::date, eway_bill_no = $6, eway_consolidated_no = $7 WHERE id = $1 AND status NOT IN ('invoiced', 'cancelled')`,
      [id, ...values], 'An invoiced or cancelled challan does not change (L18).');
  });
  dstep('dispatched', 'sales.delivery.create', async (db, id) => {
    await must(db, `UPDATE erp.delivery_challan SET status = 'dispatched' WHERE id = $1 AND status = 'ready'`, [id], 'Only a ready challan is dispatched.');
  });
  // L20: a shortage or damage at the customer's end is noted, and the Owner hears at once.
  dstep('delivered', 'sales.delivery.create', async (db, id, request) => {
    const note = clean(request.body?.note) || null;
    if (note && note.length > 300) throw new FlowError(400, 'The note is longer than 300 characters.');
    const r = await must(db, `UPDATE erp.delivery_challan SET status = CASE WHEN status = 'invoiced' THEN status ELSE 'delivered' END, received_note = $2 WHERE id = $1 AND status IN ('ready', 'dispatched', 'invoiced') RETURNING number`,
      [id, note], 'Only a challan on its way is marked delivered.');
    if (request.body?.shortage === true) {
      // L20: a shortage or damage at the customer starts a complaint at once, and the Owner hears.
      await db.query(`SELECT set_config('erp.challan_shortage', $1, true)`, [String(id)]);
      const c = await db.query<{ id: number }>(
        `INSERT INTO erp.complaint (company_id, customer_site_id, challan_id, invoice_id, source, kind, description, reported_on, created_by)
         SELECT d.company_id, d.customer_site_id, d.id, (SELECT i.id FROM erp.sales_invoice i WHERE i.challan_id = d.id AND i.status = 'posted'), 'delivery_shortage', 'short_weight',
                $2, erp.today_ist(), $3 FROM erp.delivery_challan d WHERE d.id = $1 RETURNING id::int AS id`,
        [id, `Shortage or damage reported on delivery of challan ${r.rows[0].number}: ${note ?? 'no details'}`, request.user!.id]);
      await alertOwner(db, 'challan_shortage', 'complaint', c.rows[0]!.id, `Challan ${r.rows[0].number}: the customer reports a shortage or damage — ${note ?? 'no details'}. A complaint is open.`);
      return { complaintId: c.rows[0]!.id };
    }
  });
  dstep('cancel', 'sales.delivery.create', async (db, id, request, reason) => {
    await db.query('SELECT erp.challan_cancel($1, $2, $3)', [id, reason, me(request)]);
  }, 'cancelling the challan');

  app.get<{ Params: { id: number } }>('/challans/:id/challan.pdf', { config: { permission: READ_CHALLANS }, schema: { params: idParams } }, async (request, reply) => {
    const d = await challanBody(request.params.id, request);
    const c = d.challan;
    if (c.ewayNeeded && !c.ewayBillNo) throw new FlowError(409, 'This challan is above the e-way bill limit: enter the e-way bill number before printing (L19).');
    if (!d.may.print) throw new FlowError(409, 'Only a posted challan is printed.');
    const pdf = await documentPdf(app.db, {
      title: ({ sale: 'Delivery challan', scrap: 'Scrap challan', replacement: 'Replacement challan', labour: 'Return challan — your own material, cut' } as Record<string, string>)[c.kind]!, number: c.number, date: c.challanDate,
      party: [`${c.customer} · ${c.plant}`, c.gstin ? `GSTIN ${c.gstin}` : ''], deliverTo: c.deliveryAddress ? [c.deliveryAddress] : [],
      facts: [['Freight', c.freightTerms ? FREIGHT_LABELS[c.freightTerms] ?? null : null], ['Transporter', c.transporter], ['Vehicle', c.vehicleNo], ['LR', c.lrNo ? `${c.lrNo}${c.lrDate ? ` of ${pdfDay(c.lrDate)}` : ''}` : null], ['e-Way bill', c.ewayBillNo], ['Consolidated e-way bill', c.ewayConsolidatedNo]],
      columns: [{ label: '#', w: 22 }, { label: 'Item', w: 215 }, { label: 'Piece no.', w: 95 }, { label: 'Heat', w: 60 }, { label: 'Pcs', w: 40, right: true }, { label: 'Kg', w: 83, right: true }],
      rows: [
        ...(d.lines as Record<string, string | null>[]).map((l) => [String(l.lineNo), `${l.printGrade ?? l.product}${l.lengthMm ? ` × ${l.lengthMm} mm` : ''}${l.order ? `\nOrder ${l.order}` : ''}`, l.piece ?? '', l.heatNo ?? '', String(l.pieces), l.weightKg ?? '']),
        ...(d.scrapLines as Record<string, string>[]).map((l, i) => [String(i + 1), `${l.family} scrap`, '', '', '', l.kg!]),
        ...(d.ownLines as Record<string, string | null>[]).flatMap((l, i) => [
          [String(i + 1), `Your ${l.grade} ${l.size}${l.cutSize ? ` cut to ${l.cutSize}` : ', not cut'}\nYour challan ${l.theirChallanNo}`, '', '', String(l.cutPieces ?? l.pieces), l.cutKg ?? l.weightKg ?? ''],
          ...(l.leftKg && units(l.leftKg, 3) > 0n ? [['', 'What was left of it', '', '', '', l.leftKg]] : [])]),
      ],
      totals: [['Total kg', sumKg([...(d.lines as { weightKg: string }[]), ...(d.scrapLines as { kg: string }[]).map((l) => ({ weightKg: l.kg })), ...(d.ownLines as { cutKg: string | null; leftKg: string | null; weightKg: string }[]).flatMap((l) => (l.cutKg ? [{ weightKg: l.cutKg }, { weightKg: l.leftKg ?? '0.000' }] : [{ weightKg: l.weightKg }]))])]],
      notes: ['Received the above material in good condition.', '', 'Receiver’s signature and stamp'],
    });
    return sendPdf(reply, c.number, pdf);
  });

  // =============================================================================================================
  // Sales invoices
  // =============================================================================================================
  registerList(app, {
    path: '/invoices', permission: READ_INVOICES, key: 'invoices', order: 'i.id DESC', file: 'invoices',
    from: `erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL erp.invoice_totals(i.id) t`,
    columns: `i.id::int AS id, i.number, i.status, c.legal_name || ' · ' || s.plant_name AS customer, to_char(i.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate",
              t.taxable::text AS taxable, t.grand_total::text AS "grandTotal", CASE WHEN i.status = 'posted' THEN erp.invoice_balance(i.id)::text END AS balance`,
    search: ['i.number', 'c.legal_name', 's.plant_name'],
    statuses: { draft: `i.status = 'draft'`, submitted: `i.status = 'submitted'`, posted: `i.status = 'posted'`, cancelled: `i.status = 'cancelled'`, unpaid: `i.status = 'posted' AND erp.invoice_balance(i.id) > 0` },
    ids: { siteId: 'i.customer_site_id', customerId: 's.customer_id' }, date: 'i.invoice_date',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Customer', 'customer'], ['Date', 'invoiceDate'], ['Due', 'dueDate'], ['Value (₹)', 'taxable'], ['Total (₹)', 'grandTotal'], ['Still owed (₹)', 'balance']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: INVOICE_WORDS[r.status as string] })),
  });

  async function invoiceBody(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT i.id::int AS id, i.number, i.status, i.challan_id::int AS "challanId", d.status AS "challanStatus", c.legal_name AS customer, s.plant_name AS plant, c.gstin, c.state_code AS "stateCode",
              ${ADDRESS('i.billing_address_id')} AS "billingAddress", ${ADDRESS('i.delivery_address_id')} AS "deliveryAddress", i.inter_state AS "interState",
              to_char(i.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate", to_char(d.challan_date, 'YYYY-MM-DD') AS "challanDate",
              d.vehicle_no AS "vehicleNo", d.lr_no AS "lrNo", d.eway_bill_no AS "ewayBillNo", d.freight_terms AS "freightTerms", s.credit_days AS "creditDays", s.credit_basis AS "creditBasis",
              i.note, i.return_note AS "returnNote", i.status_reason AS "statusReason", i.created_by::int AS "createdById", i.submitted_by::int AS "submittedById",
              su.full_name AS "submittedBy", pu.full_name AS "postedBy", CASE WHEN i.status IN ('draft', 'submitted') THEN erp.invoice_problems(i.id) ELSE '{}' END AS problems,
              CASE WHEN i.status = 'posted' THEN erp.invoice_balance(i.id)::text END AS balance,
              i.irn, i.irn_ack_no AS "irnAckNo", to_char(i.irn_ack_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "irnAckAt",
              (SELECT einvoice_on FROM erp.sales_settings WHERE company_id = i.company_id) AND c.gstin IS NOT NULL AND i.status = 'posted' AND i.irn IS NULL AS "irnNeeded"
         FROM erp.sales_invoice i JOIN erp.delivery_challan d ON d.id = i.challan_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id
         LEFT JOIN erp.app_user su ON su.id = i.submitted_by LEFT JOIN erp.app_user pu ON pu.id = i.posted_by WHERE i.id = $1`,
      [id],
    )).rows[0];
    if (!head) throw notFound('invoice');
    const [lines, charges, totals, notes, sent] = await Promise.all([
      app.db.query(
        `SELECT c.id::int AS id, c.line_no AS "lineNo", c.description, h.code AS hsn, c.unit, c.quantity::text AS quantity, trim_scale(c.length_mm)::text AS "lengthMm", c.challan_kg::text AS "challanKg",
                c.weight_kg::text AS "weightKg", c.weight_reason AS "weightReason", c.rate_basis AS "rateBasis", c.order_rate::text AS "orderRate", c.rate::text AS rate, c.rate_reason AS "rateReason",
                trim_scale(c.gst_rate)::text AS "gstRate", c.amount::text AS amount, c.cgst::text AS cgst, c.sgst::text AS sgst, c.igst::text AS igst
           FROM erp.sales_invoice_line_calc c JOIN erp.hsn_code h ON h.id = c.hsn_id WHERE c.invoice_id = $1 ORDER BY c.line_no`, [id]),
      app.db.query(`SELECT c.id::int AS id, c.charge_id::int AS "chargeId", c.charge_name AS name, c.amount::text AS amount, trim_scale(c.gst_rate)::text AS "gstRate" FROM erp.sales_invoice_charge_calc c WHERE c.invoice_id = $1 ORDER BY c.id`, [id]),
      app.db.query(`SELECT taxable::text, cgst::text, sgst::text, igst::text, round_off::text AS "roundOff", grand_total::text AS "grandTotal" FROM erp.invoice_totals($1)`, [id]),
      app.db.query(`SELECT n.id::int AS id, n.number, n.status, (erp.credit_note_totals(n.id)).grand_total::text AS total FROM erp.sales_credit_note n WHERE n.invoice_id = $1 ORDER BY n.id`, [id]),
      app.db.query(`SELECT x.id::int AS id, x.via, x.sent_to AS "sentTo", u.full_name AS "sentBy", x.sent_at AS "sentAt" FROM erp.invoice_sent x JOIN erp.app_user u ON u.id = x.sent_by WHERE x.invoice_id = $1 ORDER BY x.id DESC`, [id]),
    ]);
    const meId = me(request);
    const st = head.status as string;
    return {
      invoice: { ...head, statusLabel: INVOICE_WORDS[st] }, lines: lines.rows, charges: charges.rows, totals: totals.rows[0], creditNotes: notes.rows, sent: sent.rows,
      may: {
        sent: st === 'posted' && may(request, 'sales.invoice.create'),
        edit: st === 'draft' && may(request, 'sales.invoice.create'), submit: st === 'draft' && may(request, 'sales.invoice.create'),
        return: st === 'submitted' && (may(request, 'sales.invoice.create') || may(request, 'sales.invoice.correct.approve')),
        post: st === 'submitted' && may(request, 'sales.invoice.correct.approve') && meId !== head.createdById && meId !== head.submittedById,
        cancel: st === 'posted' && may(request, 'sales.invoice.cancel'), correct: st === 'posted' && may(request, 'sales.invoice.correct.approve'),
        creditNote: st === 'posted' && may(request, 'sales.invoice.create'), print: st !== 'cancelled' && !head.irnNeeded,
        irn: st === 'posted' && !head.irn && !!head.gstin && may(request, 'sales.invoice.create'),
        approveDiscount: st === 'draft' && request.user!.isOwner && (head.problems as string[]).some((p) => p.includes('(I10)')),
      },
    };
  }
  app.get<{ Params: { id: number } }>('/invoices/:id', { config: { permission: READ_INVOICES }, schema: { params: idParams } }, async (request) => invoiceBody(request.params.id, request));
  app.get('/invoices/charges', { config: { permission: READ_INVOICES } }, async () => ({
    charges: (await app.db.query(`SELECT c.id::int AS id, c.name FROM erp.charge c WHERE c.is_active AND c.confirmed_at IS NOT NULL AND c.applies_to IN ('sales', 'both') ORDER BY c.name`)).rows,
  }));

  // I06, I07, I08, I09: a draft's date, billed weights, rates and charges — each change with its reason.
  app.put<{ Params: { id: number }; Body: Body }>('/invoices/:id', { config: { permission: 'sales.invoice.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: Errors = {};
    const invoiceDate = dateField(b.invoiceDate, 'invoice date', errors, 'invoiceDate', true);
    const note = textField(b.note, 300, 'note', errors, 'note');
    const lines = (Array.isArray(b.lines) ? (b.lines as Body[]) : []).map((l, i) => ({
      id: idField(l.id, `line ${i + 1}`, errors, `lines.${i}.id`, true) ?? 0,
      weightKg: kgField(l.weightKg, `billed kg of line ${i + 1}`, errors, `lines.${i}.weightKg`),
      weightReason: textField(l.weightReason, 200, `reason for the weight of line ${i + 1}`, errors, `lines.${i}.weightReason`),
      rate: rupeesField(l.rate, `rate of line ${i + 1}`, errors, `lines.${i}.rate`, true),
      rateReason: textField(l.rateReason, 200, `reason for the rate of line ${i + 1}`, errors, `lines.${i}.rateReason`),
    }));
    const charges = (Array.isArray(b.charges) ? (b.charges as Body[]) : []).slice(0, 20).map((c, i) => ({
      chargeId: idField(c.chargeId, `charge ${i + 1}`, errors, `charges.${i}.chargeId`, true) ?? 0,
      amount: rupeesField(c.amount, `amount of charge ${i + 1}`, errors, `charges.${i}.amount`, true),
    }));
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      await must(db, `UPDATE erp.sales_invoice SET invoice_date = $2::date, note = $3 WHERE id = $1 AND status = 'draft'`, [request.params.id, invoiceDate, note], 'Only a draft invoice changes (I20).');
      for (const l of lines) {
        const r = await db.query(
          `UPDATE erp.sales_invoice_line SET weight_kg = coalesce($3::numeric, weight_kg), weight_reason = $4, rate = $5::numeric, rate_reason = $6,
                  quantity = CASE WHEN unit = 'kg' THEN coalesce($3::numeric, quantity) ELSE quantity END WHERE id = $1 AND invoice_id = $2`,
          [l.id, request.params.id, l.weightKg, l.weightReason, l.rate, l.rateReason],
        );
        if (r.rowCount === 0) throw new FlowError(400, 'A line is not on this invoice.');
      }
      await db.query('DELETE FROM erp.sales_invoice_charge WHERE invoice_id = $1', [request.params.id]);
      for (const c of charges) await db.query('INSERT INTO erp.sales_invoice_charge (invoice_id, charge_id, amount) VALUES ($1, $2, $3::numeric)', [request.params.id, c.chargeId, c.amount]);
    }).catch((err) => {
      if (err instanceof Error && 'constraint' in err && (err as { constraint?: string }).constraint === 'sales_invoice_line_rate_reason') throw new FlowError(409, 'A rate different from the order’s needs its reason (I07).');
      if (err instanceof Error && 'constraint' in err && (err as { constraint?: string }).constraint === 'sales_invoice_line_weight_reason') throw new FlowError(409, 'A billed weight different from the challan’s needs its reason (I08).');
      rethrowDb(err);
    });
    return { ok: true };
  });

  const istep = stepsOf(app, '/invoices');
  istep('submit', 'sales.invoice.create', async (db, id, request) => {
    await must(db, `UPDATE erp.sales_invoice SET status = 'submitted', submitted_by = $2 WHERE id = $1 AND status = 'draft'`, [id, me(request)], 'Only a draft invoice is submitted.');
  });
  istep('return', 'any:sales.invoice.create|sales.invoice.correct.approve', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.sales_invoice SET status = 'draft', return_note = $2 WHERE id = $1 AND status = 'submitted'`, [id, reason], 'Only a submitted invoice is returned.');
  }, 'sending it back');
  // I20: maker ≠ approver, the checks again; I07, I08, I11: the Owner hears of rate, weight and margin changes.
  istep('post', 'sales.invoice.correct.approve', async (db, id) => {
    const r = await must(db, `UPDATE erp.sales_invoice SET status = 'posted' WHERE id = $1 AND status = 'submitted' RETURNING number`, [id], 'Only a submitted invoice is posted.');
    const number = r.rows[0].number as string;
    const changed = (await db.query<{ line_no: number; what: string }>(
      `SELECT line_no, CASE WHEN rate <> order_rate THEN format('rate ₹%s instead of ₹%s (%s)', rate, order_rate, rate_reason) ELSE format('billed %s kg instead of %s kg (%s)', weight_kg, challan_kg, weight_reason) END AS what
         FROM erp.sales_invoice_line WHERE invoice_id = $1 AND ((order_rate IS NOT NULL AND rate <> order_rate) OR (challan_kg IS NOT NULL AND weight_kg > challan_kg))`, [id])).rows;
    if (changed.length) await alertOwner(db, 'invoice_changed', 'sales_invoice', id, `Invoice ${number}: ${changed.map((c) => `line ${c.line_no} ${c.what}`).join('; ')}.`);
    const low = (await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM erp.sales_invoice_line_calc c JOIN erp.delivery_challan_line d ON d.id = c.challan_line_id JOIN erp.stock_piece sp ON sp.id = d.piece_id, erp.sales_settings s
        WHERE c.invoice_id = $1 AND coalesce(CASE WHEN c.amount > 0 AND c.weight_kg > 0 AND sp.value IS NOT NULL THEN erp.percent_of(c.amount - c.weight_kg * sp.value / sp.weight_kg, c.amount, 2) END, -1) < s.margin_limit_pct`, [id])).rows[0]!.n;
    if (low > 0) await alertOwner(db, 'invoice_low_margin', 'sales_invoice', id, `Invoice ${number} was posted with ${low} line(s) below your margin limit or without a known cost.`);
    return { number };
  });
  // I10: the Owner approves a discount above the limit (on a draft).
  istep('approve-discount', 'owner', async (db, id, request) => {
    await must(db, `UPDATE erp.sales_invoice SET discount_approved_by = $2, discount_approved_at = now() WHERE id = $1 AND status = 'draft'`, [id, me(request)], 'A discount is approved while the invoice is a draft.');
  }, 'approving the discount');
  istep('cancel', 'sales.invoice.cancel', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.sales_invoice SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'posted'`, [id, reason], 'Only a posted invoice is cancelled here; a draft goes with its challan.');
  }, 'cancelling the invoice');
  // I21: wording only, with a reason, by the Owner or the Accounts head.
  istep('correct', 'sales.invoice.correct.approve', async (db, id, request) => {
    await db.query(`SELECT set_config('erp.invoice_correct', $1, true)`, [String(id)]);
    const note = textField(request.body?.note, 300, 'note', {}, 'note');
    await must(db, `UPDATE erp.sales_invoice SET note = $2 WHERE id = $1 AND status = 'posted'`, [id, note], 'Only a posted invoice is corrected this way.');
    for (const l of Array.isArray(request.body?.lines) ? (request.body.lines as Body[]) : []) {
      const d = clean(l.description);
      if (d) await db.query(`UPDATE erp.sales_invoice_line SET description = $3 WHERE id = $1 AND invoice_id = $2`, [idOf(l.id), id, d.slice(0, 200)]);
    }
    await db.query(`SELECT set_config('erp.invoice_correct', '', true)`);
  }, 'the correction');

  // I16: the e-invoice number, its acknowledgement number and time, as the government portal gave them; once.
  istep('irn', 'sales.invoice.create', async (db, id, request) => {
    const b = request.body ?? {};
    const errors: Errors = {};
    const irn = clean(b.irn).toLowerCase();
    const ack = clean(b.ackNo);
    const at = clean(b.ackAt).replace('T', ' ');
    if (!/^[0-9a-f]{64}$/.test(irn)) errors.irn = 'The e-invoice number (IRN) has 64 letters and digits: copy it from the portal (I16).';
    if (!/^\d{10,20}$/.test(ack)) errors.ackNo = 'The acknowledgement number has only digits, usually 15 (I16).';
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(at) || !isoDate(at.slice(0, 10)) || Number(at.slice(11, 13)) > 23 || Number(at.slice(14, 16)) > 59) errors.ackAt = 'Enter the day and time the portal shows (I16).';
    throwIfAny(errors);
    await db.query(`SELECT set_config('erp.invoice_irn', $1, true)`, [String(id)]);
    await must(db, `UPDATE erp.sales_invoice SET irn = $2, irn_ack_no = $3, irn_ack_at = $4::timestamp AT TIME ZONE 'Asia/Kolkata' WHERE id = $1 AND status = 'posted'`, [id, irn, ack, at], 'The e-invoice number is entered on a posted invoice (I16).');
    await db.query(`SELECT set_config('erp.invoice_irn', '', true)`);
  });

  // I23: the PDF is sent from the person's own email or WhatsApp; the ERP keeps who, how, to whom and when.
  istep('sent', 'sales.invoice.create', async (db, id, request) => {
    const errors: Errors = {};
    const via = oneOf(request.body?.via, ['whatsapp', 'email', 'hand', 'other'] as const, 'way it was sent', errors, 'via', true);
    const to = textField(request.body?.to, 200, 'name, email or mobile it was sent to', errors, 'to', true);
    throwIfAny(errors);
    await db.query(`INSERT INTO erp.invoice_sent (invoice_id, via, sent_to, sent_by) VALUES ($1, $2, $3, $4)`, [id, via, to, me(request)]);
  });

  // I23: three copies, a draft printed as DRAFT.
  app.get<{ Params: { id: number } }>('/invoices/:id/invoice.pdf', { config: { permission: READ_INVOICES }, schema: { params: idParams } }, async (request, reply) => {
    const d = await invoiceBody(request.params.id, request);
    const v = d.invoice;
    const t = d.totals!;
    if (v.irnNeeded) throw new FlowError(409, 'Enter the e-invoice number first: this customer’s invoice is an e-invoice (I16).');
    const draft = v.status !== 'posted';
    const pdf = await documentPdf(app.db, {
      title: 'Tax invoice', number: v.number, date: v.invoiceDate, watermark: draft ? 'DRAFT' : null,
      party: [`${v.customer} · ${v.plant}`, v.billingAddress ?? '', v.gstin ? `GSTIN ${v.gstin}` : 'Unregistered'], deliverTo: v.deliveryAddress ? [v.deliveryAddress] : [],
      facts: [['Challan', `${v.number} of ${pdfDay(v.challanDate)}`], ['Due date', v.dueDate ? pdfDay(v.dueDate) : null], ['Vehicle', v.vehicleNo], ['LR', v.lrNo], ['e-Way bill', v.ewayBillNo], ['IRN', v.irn], ['Ack. no.', v.irn ? `${v.irnAckNo} of ${v.irnAckAt}` : null],
        ['Place of supply', v.interState ? 'Outside Maharashtra (IGST)' : 'Maharashtra (CGST + SGST)']],
      columns: [{ label: '#', w: 20 }, { label: 'Item', w: 185 }, { label: 'HSN', w: 45 }, { label: 'Quantity', w: 70, right: true }, { label: 'Rate', w: 70, right: true }, { label: 'GST', w: 35, right: true }, { label: 'Value', w: 90, right: true }],
      rows: [
        ...(d.lines as Record<string, string | null>[]).map((l) => [String(l.lineNo), l.description ?? '', l.hsn ?? '', `${l.rateBasis === 'per_kg' ? `${l.weightKg} kg` : `${trimQty(l.quantity)} ${l.unit}`}`, money(l.rate), `${l.gstRate ?? '—'}%`, money(l.amount)]),
        ...(d.charges as Record<string, string | null>[]).map((c) => ['', c.name ?? '', '', '', '', `${c.gstRate ?? '—'}%`, money(c.amount)]),
      ],
      totals: [['Value before GST', money(t.taxable)], ...((v.interState ? [['IGST', money(t.igst)]] : [['CGST', money(t.cgst)], ['SGST', money(t.sgst)]]) as [string, string][]), ['Round-off', money(t.roundOff)], ['Total', money(t.grandTotal)]],
      notes: ['Goods once sold are taken back only against a credit note.'],
      copies: draft ? ['DRAFT'] : ['Original for Recipient', 'Duplicate for Transporter', 'Triplicate for Supplier'],
    });
    return sendPdf(reply, v.number, pdf);
  });

  // =============================================================================================================
  // Credit notes (K01–K07)
  // =============================================================================================================
  registerList(app, {
    path: '/credit-notes', permission: READ_INVOICES, key: 'notes', order: 'n.id DESC', file: 'credit-notes',
    from: `erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL erp.credit_note_totals(n.id) t`,
    columns: `n.id::int AS id, n.number, n.status, n.kind, i.number AS invoice, i.id::int AS "invoiceId", c.legal_name AS customer, n.reason, to_char(n.note_date, 'YYYY-MM-DD') AS "noteDate", t.grand_total::text AS "grandTotal"`,
    search: ['n.number', 'i.number', 'c.legal_name', 'n.reason'],
    statuses: { draft: `n.status = 'draft'`, posted: `n.status = 'posted'`, cancelled: `n.status = 'cancelled'` }, date: 'n.note_date',
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Invoice', 'invoice'], ['Customer', 'customer'], ['Reason', 'reason'], ['Date', 'noteDate'], ['Total (₹)', 'grandTotal']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: CN_WORDS[r.status as string] })),
  });
  app.get<{ Params: { id: number } }>('/credit-notes/:id', { config: { permission: READ_INVOICES }, schema: { params: idParams } }, async (request) => {
    const head = (await app.db.query(
      `SELECT n.id::int AS id, n.number, n.status, n.kind, n.reason, n.status_reason AS "statusReason", to_char(n.note_date, 'YYYY-MM-DD') AS "noteDate", n.invoice_id::int AS "invoiceId", i.number AS invoice,
              c.legal_name AS customer, i.inter_state AS "interState", n.created_by::int AS "createdById", cu.full_name AS "madeBy", pu.full_name AS "postedBy", erp.invoice_balance(i.id)::text AS "invoiceBalance"
         FROM erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id
         JOIN erp.app_user cu ON cu.id = n.created_by LEFT JOIN erp.app_user pu ON pu.id = n.posted_by WHERE n.id = $1`, [request.params.id])).rows[0];
    if (!head) throw notFound('credit note');
    const lines = (await app.db.query(`SELECT id::int AS id, invoice_line_id::int AS "invoiceLineId", description, quantity::text AS quantity, rate::text AS rate, trim_scale(gst_rate)::text AS "gstRate", amount::text AS amount FROM erp.sales_credit_note_line_calc WHERE note_id = $1 ORDER BY id`, [request.params.id])).rows;
    const totals = (await app.db.query(`SELECT taxable::text, cgst::text, sgst::text, igst::text, round_off::text AS "roundOff", grand_total::text AS "grandTotal" FROM erp.credit_note_totals($1)`, [request.params.id])).rows[0];
    return { note: { ...head, statusLabel: CN_WORDS[head.status] }, lines, totals,
      may: { post: head.status === 'draft' && may(request, 'sales.invoice.correct.approve') && head.createdById !== me(request), cancel: head.status === 'draft' && may(request, 'sales.invoice.create') } };
  });
  app.post<{ Body: Body }>('/credit-notes', { config: { permission: 'sales.invoice.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const invoiceId = idField(b.invoiceId, 'invoice', errors, 'invoiceId', true);
    const kind = oneOf(b.kind, ['rate_difference', 'short_supply', 'return', 'other'] as const, 'kind', errors, 'kind', true);
    const reason = textField(b.reason, 300, 'reason', errors, 'reason', true);
    const complaintId = idField(b.complaintId, 'complaint', errors, 'complaintId');
    const lines = (Array.isArray(b.lines) ? (b.lines as Body[]) : []).slice(0, 100).map((l, i) => ({
      invoiceLineId: idField(l.invoiceLineId, `invoice line of line ${i + 1}`, errors, `lines.${i}.invoiceLineId`, true),
      quantity: kgField(l.quantity, `quantity of line ${i + 1}`, errors, `lines.${i}.quantity`, true),
      rate: rupeesField(l.rate, `rate of line ${i + 1}`, errors, `lines.${i}.rate`, true),
    }));
    if (lines.length === 0) errors.lines = 'Add at least one line.';
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request, reason), async (db) => {
      const nid = (await db.query<{ id: number }>(`INSERT INTO erp.sales_credit_note (company_id, invoice_id, kind, note_date, reason, created_by, complaint_id) VALUES ($1, $2, $3, erp.today_ist(), $4, $5, $6) RETURNING id::int AS id`,
        [await companyId(db), invoiceId, kind, reason, me(request), complaintId])).rows[0]!.id;
      for (const l of lines) await db.query(`INSERT INTO erp.sales_credit_note_line (note_id, invoice_line_id, quantity, rate) VALUES ($1, $2, $3::numeric, $4::numeric)`, [nid, l.invoiceLineId, l.quantity, l.rate]);
      return nid;
    }).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  const nstep = stepsOf(app, '/credit-notes');
  nstep('post', 'sales.invoice.correct.approve', async (db, id, request) => {
    const number = (await nextDocumentNumber(db, 'credit_note', 'credit_note', todayIn(app), me(request))).formatted;
    await must(db, `UPDATE erp.sales_credit_note SET status = 'posted', number = $2, note_date = erp.today_ist() WHERE id = $1 AND status = 'draft'`, [id, number], 'Only a draft credit note is posted.');
    return { number };
  });
  nstep('cancel', 'sales.invoice.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.sales_credit_note SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'draft'`, [id, reason], 'Only a draft credit note is cancelled.');
  }, 'cancelling the draft');

}

/** The kg of the lines, added exactly in grams. */
function sumKg(lines: { weightKg: string }[]): string {
  const t = lines.reduce((s, l) => s + units(l.weightKg, 3), 0n).toString().padStart(4, '0');
  return `${t.slice(0, -3)}.${t.slice(-3)}`;
}
