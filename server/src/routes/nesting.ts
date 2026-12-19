// Phase 5 — plate nesting (CT12): parts of confirmed orders laid out on one plate, saved, cut, and weighed together.
// Migration 044 checks the layout and writes the cuts. Lengths and weights travel as text.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, notFound } from '../purchase/lines.js';
import { alertOwner, anyObject, idField, idParams, kgField, must, oneOf, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { layOut, usedPercent, type Placed } from '../sales/nestLayout.js';
import { may } from './customers.js';

const READ = 'any:stock.cut|stock.view|sales.order.create';
const WORDS: Record<string, string> = { saved: 'Saved — to cut', weighed: 'Cut and weighed', cancelled: 'Cancelled' };
const FORMS = ['square', 'rectangle', 'circle', 'ring', 'custom'] as const;

export function registerNestingRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;
  registerList(app, {
    path: '/nests', permission: READ, key: 'nests', order: 'n.id DESC', file: 'plate-nests',
    from: `erp.plate_nest n JOIN erp.stock_piece sp ON sp.id = n.piece_id JOIN erp.machine m ON m.id = n.machine_id`,
    columns: `n.id::int AS id, n.status, sp.number AS plate, erp.product_label(sp.product_id) AS product, trim_scale(sp.length_mm)::text AS "lengthMm", trim_scale(sp.width_mm)::text AS "widthMm", m.name AS machine, n.used_pct::text AS "usedPct",
              (SELECT sum(quantity)::int FROM erp.plate_nest_part WHERE nest_id = n.id) AS pieces,
              (SELECT string_agg(DISTINCT o.number, ', ') FROM erp.plate_nest_part p JOIN erp.sales_order_line l ON l.id = p.order_line_id JOIN erp.sales_order o ON o.id = l.order_id WHERE p.nest_id = n.id) AS orders`,
    search: ['sp.number', 'm.name'], statuses: { saved: `n.status = 'saved'`, weighed: `n.status = 'weighed'`, cancelled: `n.status = 'cancelled'` },
    excel: [['Nest', 'id'], ['Status', 'statusLabel'], ['Plate', 'plate'], ['Product', 'product'], ['Length (mm)', 'lengthMm'], ['Width (mm)', 'widthMm'], ['Pieces', 'pieces'], ['Orders', 'orders'], ['Plate used %', 'usedPct'], ['Machine', 'machine']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'stock.cut') } }),
  });

  /** The free plates, and the order lines waiting for pieces out of a plate of the same product (or an approved equivalent). */
  app.get<{ Querystring: { pieceId?: string } }>('/nests/choices', { config: { permission: 'stock.cut' } }, async (request) => {
    const piece = idOf(request.query.pieceId);
    const [plates, machines, operators, lines] = await Promise.all([
      app.db.query(`SELECT sp.id::int AS id, sp.number, erp.product_label(sp.product_id) AS product, trim_scale(sp.length_mm)::text AS "lengthMm", trim_scale(sp.width_mm)::text AS "widthMm", b.weight_kg::text AS "weightKg"
                      FROM erp.stock_piece sp JOIN erp.product p ON p.id = sp.product_id AND p.shape_code = 'PLATE' JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0
                     WHERE sp.length_mm IS NOT NULL AND sp.width_mm IS NOT NULL AND erp.piece_free(sp.id) ORDER BY sp.source = 'remnant' DESC, sp.received_on, sp.id LIMIT 300`),
      app.db.query(`SELECT id::int AS id, name, trim_scale(kerf_mm)::text AS "kerfMm" FROM erp.machine WHERE is_active ORDER BY code`),
      app.db.query(`SELECT u.id::int AS id, u.full_name AS name FROM erp.app_user u WHERE u.is_active AND erp.user_may(u.id, 'stock.cut') ORDER BY u.full_name`),
      app.db.query(
        `SELECT l.id::int AS "orderLineId", o.number AS "order", l.line_no AS "lineNo", c.legal_name AS customer, erp.product_label(l.product_id) AS product, trim_scale(w.length_mm)::text AS "lengthMm", trim_scale(w.width_mm)::text AS "widthMm",
                (l.quantity - coalesce((SELECT sum(j.pieces) FROM erp.cutting_job j WHERE j.order_line_id = l.id AND j.status <> 'cancelled'), 0)
                            - coalesce((SELECT sum(p.quantity) FROM erp.plate_nest_part p JOIN erp.plate_nest n ON n.id = p.nest_id WHERE p.order_line_id = l.id AND n.status = 'saved'), 0))::int AS "left"
           FROM erp.sales_order_line l JOIN erp.sales_order_line_work w ON w.id = l.id JOIN erp.sales_order o ON o.id = l.order_id JOIN erp.customer c ON c.id = o.customer_id
          WHERE o.status = 'confirmed' AND l.unit IN ('pcs', 'bar') AND EXISTS (SELECT 1 FROM erp.stock_piece sp WHERE sp.id = $1 AND sp.product_id IN (SELECT erp.products_for(l.product_id)))
          ORDER BY o.delivery_date, o.id, l.line_no LIMIT 200`, [piece]),
    ]);
    return { plates: plates.rows, machines: machines.rows, operators: operators.rows, lines: lines.rows.filter((l) => l.left > 0) };
  });

  async function read(b: Body) {
    const errors: Errors = {};
    const pieceId = idField(b.pieceId, 'plate', errors, 'pieceId', true);
    const machineId = idField(b.machineId, 'machine', errors, 'machineId', true);
    const operatorId = idField(b.operatorId, 'operator', errors, 'operatorId');
    const gap = rupeesField(b.gapMm, 'gap between two parts', errors, 'gapMm', true) ?? '0.00';
    const margin = rupeesField(b.marginMm, 'edge left around the plate', errors, 'marginMm', true) ?? '0.00';
    const note = textField(b.note, 300, 'note', errors, 'note');
    const parts = (Array.isArray(b.parts) ? (b.parts as Body[]) : []).slice(0, 99).map((p, i) => {
      const at = (k: string) => `parts.${i}.${k}`;
      const form = oneOf(p.form, FORMS, `form of part ${i + 1}`, errors, at('form'), true);
      const round = form === 'circle' || form === 'ring';
      const length = rupeesField(p.lengthMm, round ? `outer diameter of part ${i + 1}` : `length of part ${i + 1}`, errors, at('lengthMm'), true);
      const width = form === 'rectangle' || form === 'custom' ? rupeesField(p.widthMm, `width of part ${i + 1}`, errors, at('widthMm'), true) : length;
      const inner = form === 'ring' ? rupeesField(p.innerMm, `inner diameter of part ${i + 1}`, errors, at('innerMm'), true) : null;
      const quantity = /^[1-9]\d{0,2}$/.test(clean(p.quantity)) ? Number(clean(p.quantity)) : 0;
      if (!quantity || quantity > 500) errors[at('quantity')] = `The number of pieces of part ${i + 1} is a whole number from 1 to 500.`;
      return { part_no: i + 1, order_line_id: idField(p.orderLineId, `order line of part ${i + 1}`, errors, at('orderLineId'), true), form, length_mm: length, width_mm: width, inner_mm: inner,
        template: textField(p.template, 120, `template or drawing of part ${i + 1}`, errors, at('template'), form === 'custom'), quantity };
    });
    if (!parts.length) errors.parts = 'Add at least one part (CT12).';
    if (parts.reduce((a, p) => a + p.quantity, 0) > 1000) errors.parts = 'At most 1,000 pieces on one plate.';
    throwIfAny(errors);
    const plate = (await app.db.query<{ lengthMm: string | null; widthMm: string | null; number: string }>(`SELECT number, length_mm::text AS "lengthMm", width_mm::text AS "widthMm" FROM erp.stock_piece WHERE id = $1`, [pieceId])).rows[0];
    if (!plate?.lengthMm || !plate.widthMm) throw new FlowError(409, 'This plate has no length and width, so nothing can be laid out on it (CT12).');
    const size = { lengthMm: plate.lengthMm, widthMm: plate.widthMm };
    const asked = parts.map((p) => ({ part: p.part_no, lengthMm: p.length_mm!, widthMm: p.width_mm!, quantity: p.quantity }));
    const layout = layOut(size, gap, margin, asked);
    if (!layout) throw new FlowError(409, `The parts do not fit on plate ${plate.number} (${plate.lengthMm} × ${plate.widthMm} mm): take fewer pieces or a larger plate (CT12).`);
    return { pieceId, machineId, operatorId, gap, margin, note, parts, layout, usedPct: usedPercent(size, asked), plate: size };
  }
  app.post<{ Body: Body }>('/nests/try', { config: { permission: 'stock.cut' }, schema: { body: anyObject } }, async (request) => {
    const n = await read(request.body);
    return { layout: n.layout, usedPct: n.usedPct, plate: n.plate };
  });
  app.post<{ Body: Body }>('/nests', { config: { permission: 'stock.cut' }, schema: { body: anyObject } }, async (request, reply) => {
    const n = await read(request.body);
    const id = await withActor(app.db, actorOf(request), async (db) => {
      const nid = (await db.query<{ id: number }>(
        `INSERT INTO erp.plate_nest (company_id, piece_id, machine_id, operator_id, gap_mm, margin_mm, layout, used_pct, note, created_by) VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7::jsonb, $8::numeric, $9, $10) RETURNING id::int AS id`,
        [await companyId(db), n.pieceId, n.machineId, n.operatorId, n.gap, n.margin, JSON.stringify(n.layout), n.usedPct, n.note, me(request)])).rows[0]!.id;
      await db.query('SELECT erp.nest_save($1, $2::jsonb)', [nid, JSON.stringify(n.parts)]);
      return nid;
    }).catch(rethrowDb);
    return reply.code(201).send({ id });
  });

  app.get<{ Params: { id: number } }>('/nests/:id', { config: { permission: READ }, schema: { params: idParams } }, async (request) => {
    const head = (await app.db.query(
      `SELECT n.id::int AS id, n.status, sp.number AS plate, erp.product_label(sp.product_id) AS product, trim_scale(sp.length_mm)::text AS "lengthMm", trim_scale(sp.width_mm)::text AS "widthMm", trim_scale(n.gap_mm)::text AS "gapMm", trim_scale(n.margin_mm)::text AS "marginMm",
              n.layout, n.used_pct::text AS "usedPct", m.name AS machine, n.operator_id::int AS "operatorId", ou.full_name AS operator, n.note, n.status_reason AS "statusReason", cu.full_name AS "madeBy", wu.full_name AS "weighedBy",
              coalesce((SELECT b.weight_kg / b.pieces FROM erp.stock_balance b WHERE b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0), sp.weight_kg / sp.pieces)::numeric(14,3)::text AS "plateKg"
         FROM erp.plate_nest n JOIN erp.stock_piece sp ON sp.id = n.piece_id JOIN erp.machine m ON m.id = n.machine_id JOIN erp.app_user cu ON cu.id = n.created_by LEFT JOIN erp.app_user ou ON ou.id = n.operator_id
         LEFT JOIN erp.app_user wu ON wu.id = n.weighed_by WHERE n.id = $1`, [request.params.id])).rows[0] as ({ layout: Placed[] } & Record<string, unknown>) | undefined;
    if (!head) throw notFound('nest');
    const parts = (await app.db.query(
      `SELECT p.id::int AS id, p.part_no AS "partNo", p.form, trim_scale(p.length_mm)::text AS "lengthMm", trim_scale(p.width_mm)::text AS "widthMm", trim_scale(p.inner_mm)::text AS "innerMm", p.template, p.quantity, o.number AS "order", l.line_no AS "lineNo",
              c.legal_name AS customer, erp.nest_part_kg(p.id)::text AS "calcKg", p.cutting_job_id::int AS "jobId", (SELECT array_agg(sp.number || ' · ' || sp.weight_kg || ' kg' ORDER BY sp.id) FROM erp.stock_piece sp WHERE sp.cutting_job_id = p.cutting_job_id AND sp.source = 'cut') AS made
         FROM erp.plate_nest_part p JOIN erp.sales_order_line l ON l.id = p.order_line_id JOIN erp.sales_order o ON o.id = l.order_id JOIN erp.customer c ON c.id = o.customer_id WHERE p.nest_id = $1 ORDER BY p.part_no`, [request.params.id])).rows;
    const result = (await app.db.query(`SELECT sum(cut_kg)::text AS "cutKg", sum(remnant_kg)::text AS "remnantKg", sum(scrap_kg)::text AS "scrapKg", sum(loss_kg)::text AS "lossKg" FROM erp.cutting_job WHERE nest_id = $1 HAVING count(*) > 0`, [request.params.id])).rows[0] ?? null;
    const left = (await app.db.query(`SELECT sp.number || ' · ' || trim_scale(sp.length_mm) || ' × ' || trim_scale(sp.width_mm) || ' mm · ' || sp.weight_kg || ' kg' AS t FROM erp.stock_piece sp JOIN erp.cutting_job j ON j.id = sp.cutting_job_id WHERE j.nest_id = $1 AND sp.source = 'remnant' ORDER BY sp.id`, [request.params.id])).rows.map((r) => r.t as string);
    const open = head.status === 'saved' && may(request, 'stock.cut');
    return { nest: { ...head, statusLabel: WORDS[head.status as string] }, parts, result, left, may: { weigh: open, cancel: open } };
  });
  const step = stepsOf(app, '/nests');
  step('cancel', 'stock.cut', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.plate_nest SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'saved'`, [id, reason], 'This nest is already cut or cancelled.');
  }, 'cancelling the nest');
  // CT09, CT10: every part weighed, what is left with its size, and the rest as scrap: the plate goes out once.
  step('weigh', 'stock.cut', async (db, id, request) => {
    const b = request.body ?? {};
    const errors: Errors = {};
    const weights: Record<string, string[]> = {};
    for (const [part, list] of Object.entries((b.weights ?? {}) as Record<string, unknown>)) {
      if (!/^\d{1,2}$/.test(part) || !Array.isArray(list)) continue;
      weights[part] = list.slice(0, 500).map((w, i) => kgField(w, `weight of piece ${i + 1} of part ${part}`, errors, `weights.${part}.${i}`, true) ?? '0');
    }
    const left = (Array.isArray(b.left) ? (b.left as Body[]) : []).slice(0, 20).map((l, i) => ({
      length: rupeesField(l.lengthMm, `length of leftover ${i + 1}`, errors, `left.${i}.lengthMm`, true), width: rupeesField(l.widthMm, `width of leftover ${i + 1}`, errors, `left.${i}.widthMm`, true), kg: kgField(l.kg, `weight of leftover ${i + 1}`, errors, `left.${i}.kg`, true),
    }));
    const scrap = kgField(b.scrapKg, 'weight of the scrap', errors, 'scrapKg') ?? '0';
    const operator = idField(b.operatorId, 'operator', errors, 'operatorId');
    throwIfAny(errors);
    if (operator) await db.query(`UPDATE erp.plate_nest SET operator_id = $2 WHERE id = $1 AND status = 'saved'`, [id, operator]);
    await db.query('SELECT erp.nest_weigh($1, $2::jsonb, $3::jsonb, $4::numeric, $5)', [id, JSON.stringify(weights), JSON.stringify(left), scrap, me(request)]);
    // CT10: a piece far from its worked-out weight is told to the Owner, as for a saw cut.
    const off = (await db.query<{ t: string }>(
      `SELECT string_agg(sp.number || ' ' || sp.weight_kg || ' kg against ' || sp.calc_weight_kg || ' kg', '; ' ORDER BY sp.id) AS t FROM erp.plate_nest_part p JOIN erp.stock_piece sp ON sp.cutting_job_id = p.cutting_job_id AND sp.source = 'cut'
        WHERE p.nest_id = $1 AND sp.calc_weight_kg > 0 AND 100 * abs(sp.weight_kg - sp.calc_weight_kg) > sp.calc_weight_kg * (SELECT weight_tolerance_pct FROM erp.sales_settings ORDER BY company_id LIMIT 1)`, [id])).rows[0]!.t;
    if (off) await alertOwner(db, 'cut_weight', 'plate_nest', id, `Nest ${id}: ${off}.`);
  });
}
