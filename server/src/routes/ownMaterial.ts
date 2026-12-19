// Phases 4c and 5 — selling scrap (RM06) and cutting the customer's own material (CT13, CT11). Both go out on the one
// delivery challan (dispatch.ts): made here, then posted, printed and invoiced there. Migration 042 holds the rules.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, notFound } from '../purchase/lines.js';
import { anyObject, dateField, idField, kgField, must, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { may } from './customers.js';

const READ = 'any:sales.delivery.create|stock.cut|sales.invoice.create|report.view';
const STATE = `CASE WHEN erp.own_material_challan(l.id) IS NOT NULL THEN 'returned' WHEN l.cut_at IS NOT NULL THEN 'cut' ELSE 'received' END`;
const WORDS: Record<string, string> = { received: 'Received — to cut', cut: 'Cut — to send back', returned: 'On a challan back' };

export function registerOwnMaterialRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;
  registerList(app, {
    path: '/customer-material', permission: READ, key: 'materials', order: 'l.id DESC', file: 'customer-material',
    from: `erp.customer_material_line l JOIN erp.customer_material m ON m.id = l.receipt_id JOIN erp.customer_site s ON s.id = m.customer_site_id JOIN erp.customer c ON c.id = s.customer_id LEFT JOIN erp.rack r ON r.id = l.rack_id LEFT JOIN erp.delivery_challan d ON d.id = erp.own_material_challan(l.id)`,
    columns: `l.id::int AS id, m.id::int AS "receiptId", s.id::int AS "siteId", c.legal_name || ' · ' || s.plant_name AS customer, m.their_challan_no AS "theirChallanNo", to_char(m.received_on, 'YYYY-MM-DD') AS "receivedOn", l.grade, l.size, l.pieces, l.weight_kg::text AS "weightKg",
              r.code AS rack, l.cut_size AS "cutSize", l.cut_pieces AS "cutPieces", l.cut_kg::text AS "cutKg", l.left_kg::text AS "leftKg", l.charge::text AS charge, ${STATE} AS status, d.id::int AS "challanId", d.number AS challan`,
    search: ['c.legal_name', 's.plant_name', 'm.their_challan_no', 'l.grade', 'l.size'],
    statuses: { received: `${STATE} = 'received'`, cut: `${STATE} = 'cut'`, returned: `${STATE} = 'returned'` }, ids: { siteId: 's.id' }, date: 'm.received_on',
    excel: [['Customer', 'customer'], ['Their challan', 'theirChallanNo'], ['Received', 'receivedOn'], ['Grade', 'grade'], ['Size', 'size'], ['Pieces', 'pieces'], ['Kg', 'weightKg'], ['Cut to', 'cutSize'], ['Cut pieces', 'cutPieces'], ['Cut kg', 'cutKg'], ['Left kg', 'leftKg'], ['Cutting (₹)', 'charge'], ['Status', 'statusLabel'], ['Our challan', 'challan']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: WORDS[r.status as string] })),
    extra: (request) => ({ may: { receive: may(request, 'purchase.receive'), cut: may(request, 'stock.cut'), sendBack: may(request, 'sales.delivery.create') } }),
  });
  app.post<{ Body: Body }>('/customer-material', { config: { permission: 'purchase.receive' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const head = [idField(b.customerSiteId, 'customer and plant', errors, 'customerSiteId', true), textField(b.theirChallanNo, 40, 'number of their challan', errors, 'theirChallanNo', true), dateField(b.theirChallanDate, 'date of their challan', errors, 'theirChallanDate'),
      dateField(b.receivedOn, 'day received', errors, 'receivedOn', true), textField(b.note, 300, 'note', errors, 'note')];
    const lines = (Array.isArray(b.lines) ? (b.lines as Body[]) : []).slice(0, 50).map((l, i) => {
      if (!/^[1-9]\d{0,3}$/.test(clean(l.pieces))) errors[`lines.${i}.pieces`] = `The number of pieces of line ${i + 1} is a whole number, at least 1.`;
      return [i + 1, textField(l.grade, 60, `grade of line ${i + 1}`, errors, `lines.${i}.grade`, true), textField(l.size, 80, `size of line ${i + 1}`, errors, `lines.${i}.size`, true), clean(l.pieces), kgField(l.weightKg, `weight of line ${i + 1}`, errors, `lines.${i}.weightKg`, true), idField(l.rackId, `rack of line ${i + 1}`, errors, `lines.${i}.rackId`)];
    });
    if (!lines.length) errors.lines = 'Enter what came in: grade, size, pieces and kg (CT13).';
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => {
      const rid = (await db.query<{ id: number }>(`INSERT INTO erp.customer_material (company_id, customer_site_id, their_challan_no, their_challan_date, received_on, note, created_by) VALUES ($1, $2, $3, $4::date, $5::date, $6, $7) RETURNING id::int AS id`, [await companyId(db), ...head, me(request)])).rows[0]!.id;
      for (const l of lines) await db.query(`INSERT INTO erp.customer_material_line (receipt_id, line_no, grade, size, pieces, weight_kg, rack_id) VALUES ($1, $2, $3, $4, $5::int, $6::numeric, $7)`, [rid, ...l]);
      return rid;
    }).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  // CT11, CT13: what was cut, what is left (both from the scale) and the ₹ for the cutting.
  stepsOf(app, '/customer-material')('cut', 'stock.cut', async (db, id, request) => {
    const b = request.body ?? {};
    const errors: Errors = {};
    const pieces = clean(b.cutPieces);
    if (!/^[1-9]\d{0,3}$/.test(pieces)) errors.cutPieces = 'The number of pieces cut is a whole number, at least 1.';
    const values = [textField(b.cutSize, 80, 'size cut to', errors, 'cutSize', true), pieces, kgField(b.cutKg, 'weight of the cut pieces', errors, 'cutKg', true), kgField(b.leftKg, 'weight of what is left (0 when nothing)', errors, 'leftKg', true), rupeesField(b.charge, 'charge for the cutting (0 when free)', errors, 'charge', true)];
    throwIfAny(errors);
    await must(db, `UPDATE erp.customer_material_line SET cut_size = $2, cut_pieces = $3::int, cut_kg = $4::numeric, left_kg = $5::numeric, charge = $6::numeric, cut_by = $7, cut_at = now() WHERE id = $1`, [id, ...values, me(request)], 'There is no such material.');
  });
  // CT13: back to the customer on a delivery challan of its own; its invoice carries the cutting charge only.
  app.post<{ Body: Body }>('/challans/own-material', { config: { permission: 'sales.delivery.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const errors: Errors = {};
    const ids = [...new Set((Array.isArray(request.body.materialIds) ? request.body.materialIds : []).slice(0, 50).map(idOf))];
    if (!ids.length || ids.includes(null)) errors.materialIds = 'Tick the material that goes back (CT13).';
    const vehicle = textField(request.body.vehicleNo, 20, 'vehicle number', errors, 'vehicleNo');
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => {
      const site = (await db.query<{ site: number }>(`SELECT DISTINCT m.customer_site_id::int AS site FROM erp.customer_material_line l JOIN erp.customer_material m ON m.id = l.receipt_id WHERE l.id = ANY($1)`, [ids])).rows;
      if (site.length === 0) throw notFound('material');
      const cid = await newChallan(db, 'labour', site[0]!.site, vehicle, me(request));
      for (const m of ids) await db.query('INSERT INTO erp.challan_own_line (challan_id, material_id) VALUES ($1, $2)', [cid, m]);   // refuses another customer's
      return cid;
    }).catch(rethrowDb);
    return reply.code(201).send({ id });
  });

  // ---------- scrap (RM06) ----------
  app.post<{ Body: Body }>('/challans/scrap', { config: { permission: 'sales.delivery.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const site = idField(b.customerSiteId, 'buyer', errors, 'customerSiteId', true);
    const vehicle = textField(b.vehicleNo, 20, 'vehicle number', errors, 'vehicleNo');
    const lines = (Array.isArray(b.lines) ? (b.lines as Body[]) : []).slice(0, 10).map((l, i) => [textField(l.family, 20, 'scrap family', errors, `lines.${i}.family`, true), kgField(l.kg, `kg of line ${i + 1}`, errors, `lines.${i}.kg`, true), rupeesField(l.rate, `₹/kg of line ${i + 1}`, errors, `lines.${i}.rate`, true)]);
    if (!lines.length) errors.lines = 'Enter the kg and ₹/kg of at least one kind of scrap (RM06).';
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => {
      const cid = await newChallan(db, 'scrap', site!, vehicle, me(request));
      for (const l of lines) await db.query('INSERT INTO erp.challan_scrap_line (challan_id, family, kg, rate) VALUES ($1, $2, $3::numeric, $4::numeric)', [cid, ...l]);
      return cid;
    }).catch(rethrowDb);
    return reply.code(201).send({ id });
  });
  async function newChallan(db: Parameters<typeof companyId>[0], kind: 'labour' | 'scrap', site: number, vehicle: string | null, userId: number): Promise<number> {
    return (await db.query<{ id: number }>(
      `INSERT INTO erp.delivery_challan (company_id, kind, customer_site_id, delivery_address_id, challan_date, freight_terms, vehicle_no, created_by)
       VALUES ($1, $2, $3, (SELECT id FROM erp.address WHERE customer_site_id = $3 AND kind = 'delivery' AND is_active ORDER BY is_default DESC, id LIMIT 1), erp.today_ist(), 'ex_works', $4, $5) RETURNING id::int AS id`,
      [await companyId(db), kind, site, vehicle, userId])).rows[0]!.id;
  }
}
