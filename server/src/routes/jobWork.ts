// Phase 5d — job work (JW01–JW09, JW11): jobs from confirmed M&G order lines, job-work orders to the vendor, job-work
// challans sending real pieces to "At vendor", receiving them back with loss or rejection. Migration 031 holds the rules.
//
//   purchase.order.create   make, send and cancel job-work orders; send pieces on a job-work challan
//   purchase.receive        receive pieces back (and send them, with Purchase)

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { idOf, notFound } from '../purchase/lines.js';
import { rupeeText } from '../purchase/pdf.js';
import { anyObject, dateField, idField, idParams, kgField, must, registerList, rupeesField, stepsOf, textField, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/pdf.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

export const READ_JOB_WORK = 'any:purchase.order.create|purchase.receive|sales.order.create|report.view';
const WORDS: Record<string, string> = { draft: 'Draft', sent: 'With the vendor', closed: 'All back', cancelled: 'Cancelled' };

export function registerJobWorkRoutes(app: FastifyInstance): void {
  const me = (r: FastifyRequest) => r.user!.id;

  registerList(app, {
    path: '/job-work', permission: READ_JOB_WORK, key: 'orders', order: 'j.id DESC', file: 'job-work-orders',
    from: `erp.job_work_order j JOIN erp.vendor v ON v.id = j.vendor_id JOIN erp.mg_process p ON p.id = j.process_id
           LEFT JOIN erp.sales_order_line l ON l.id = j.order_line_id LEFT JOIN erp.sales_order o ON o.id = l.order_id`,
    columns: `j.id::int AS id, j.number, j.status, v.legal_name AS vendor, p.name AS process, j.quantity::text AS quantity, j.rate::text AS rate, j.rate_basis AS "rateBasis",
              to_char(j.return_by, 'YYYY-MM-DD') AS "returnBy", o.number AS "salesOrder",
              (SELECT count(*)::int FROM erp.job_work_at_vendor a WHERE a.order_id = j.id) AS "atVendor"`,
    search: ['j.number', 'v.legal_name', 'o.number'],
    statuses: { draft: `j.status = 'draft'`, sent: `j.status = 'sent'`, closed: `j.status = 'closed'`, cancelled: `j.status = 'cancelled'` },
    ids: { vendorId: 'j.vendor_id' },
    excel: [['Number', 'number'], ['Status', 'statusLabel'], ['Vendor', 'vendor'], ['Process', 'process'], ['Quantity', 'quantity'], ['Rate (₹)', 'rate'], ['Return by', 'returnBy'], ['Sales order', 'salesOrder'], ['Pieces at the vendor', 'atVendor']],
    finish: (rows) => rows.map((r) => ({ ...r, statusLabel: WORDS[r.status as string] })),
    extra: (request) => ({ may: { create: may(request, 'purchase.order.create') } }),
  });

  // JW01: the jobs waiting for an order; JW06, JW07: every piece at a vendor with its days out (ITC-04 register).
  app.get('/job-work/to-order', { config: { permission: READ_JOB_WORK } }, async () => ({
    lines: (await app.db.query(
      `SELECT t.order_line_id::int AS "orderLineId", t.order_number AS "order", t.line_no AS "lineNo", erp.product_label(t.product_id) AS product, p.id::int AS "processId", p.name AS process,
              p.basis, p.rate::text AS rate, t.mg_quantity::text AS quantity, t.finish_size AS "finishSize", t.rough_size AS "roughSize", t.light_cut AS "lightCut", to_char(t.delivery_date, 'YYYY-MM-DD') AS "deliveryDate"
         FROM erp.job_work_to_order t JOIN erp.mg_process p ON p.id = t.mg_process_id ORDER BY t.delivery_date, t.order_line_id`)).rows,
  }));
  app.get('/job-work/at-vendor', { config: { permission: READ_JOB_WORK } }, async (request) => ({
    pieces: (await app.db.query(
      `SELECT a.line_id::int AS "lineId", a.challan, to_char(a.challan_date, 'YYYY-MM-DD') AS "sentOn", a.order_number AS "order", v.legal_name AS vendor, sp.number AS piece,
              erp.product_label(sp.product_id) AS product, a.pieces, a.weight_kg::text AS "weightKg", CASE WHEN $1 THEN a.value::text END AS value, a.days_out AS "daysOut", a.over_300 AS "over300",
              a.rejected, a.reject_reason AS "rejectReason", to_char(a.return_by, 'YYYY-MM-DD') AS "returnBy"
         FROM erp.job_work_at_vendor a JOIN erp.vendor v ON v.id = a.vendor_id JOIN erp.stock_piece sp ON sp.id = a.piece_id ORDER BY a.days_out DESC`, [may(request, 'cost.view')])).rows,
  }));
  app.get('/job-work/choices', { config: { permission: READ_JOB_WORK } }, async () => ({
    vendors: (await app.db.query(`SELECT id::int AS id, legal_name AS name FROM erp.vendor WHERE status = 'active' AND replaced_by_id IS NULL ORDER BY legal_name`)).rows,
    processes: (await app.db.query(`SELECT id::int AS id, name, basis, rate::text AS rate FROM erp.mg_process WHERE is_active ORDER BY id`)).rows,
  }));

  async function body(id: number, request: FastifyRequest) {
    const head = (await app.db.query(
      `SELECT j.id::int AS id, j.number, j.status, j.vendor_id::int AS "vendorId", v.legal_name AS vendor, p.name AS process, j.finish_size AS "finishSize", j.quantity::text AS quantity,
              j.rate::text AS rate, j.rate_basis AS "rateBasis", to_char(j.return_by, 'YYYY-MM-DD') AS "returnBy", j.note, j.status_reason AS "statusReason",
              j.order_line_id::int AS "orderLineId", o.id::int AS "salesOrderId", o.number AS "salesOrder", l.line_no AS "lineNo", l.product_id::int AS "productId", erp.product_label(l.product_id) AS product,
              u.full_name AS "madeBy"
         FROM erp.job_work_order j JOIN erp.vendor v ON v.id = j.vendor_id JOIN erp.mg_process p ON p.id = j.process_id JOIN erp.app_user u ON u.id = j.created_by
         LEFT JOIN erp.sales_order_line l ON l.id = j.order_line_id LEFT JOIN erp.sales_order o ON o.id = l.order_id WHERE j.id = $1`, [id])).rows[0];
    if (!head) throw notFound('job-work order');
    const [lines, free] = await Promise.all([
      app.db.query(
        `SELECT d.id::int AS id, c.id::int AS "challanId", c.number AS challan, to_char(c.challan_date, 'YYYY-MM-DD') AS "sentOn", sp.number AS piece, erp.product_label(sp.product_id) AS product,
                d.pieces, d.weight_kg::text AS "weightKg", d.back_kg::text AS "backKg", d.rejected, d.reject_reason AS "rejectReason", CASE WHEN $2 THEN d.job_cost::text END AS "jobCost",
                d.received_at IS NOT NULL AS received, erp.today_ist() - c.challan_date AS "daysOut"
           FROM erp.job_work_challan_line d JOIN erp.job_work_challan c ON c.id = d.challan_id JOIN erp.stock_piece sp ON sp.id = d.piece_id WHERE c.order_id = $1 ORDER BY c.id, d.id`,
        [id, may(request, 'cost.view')]),
      // the free pieces that can be sent: of the order line's product (or an approved equivalent), cut pieces of that line first
      head.productId
        ? app.db.query(
            `SELECT sp.id::int AS id, sp.number, erp.product_label(sp.product_id) AS product, b.weight_kg::text AS "weightKg", trim_scale(sp.length_mm)::text AS "lengthMm"
               FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0 LEFT JOIN erp.cutting_job cj ON cj.id = sp.cutting_job_id
              WHERE sp.product_id IN (SELECT erp.products_for($1)) AND erp.piece_free(sp.id) AND (sp.source <> 'cut' OR cj.order_line_id = $2)
              ORDER BY (cj.order_line_id = $2) DESC NULLS LAST, sp.id LIMIT 100`, [head.productId, head.orderLineId])
        : Promise.resolve({ rows: [] }),
    ]);
    const make = may(request, 'purchase.order.create');
    const st = head.status as string;
    return { order: { ...head, statusLabel: WORDS[st] }, lines: lines.rows, free: free.rows,
      may: { send: st === 'draft' && make, sendPieces: st === 'sent' && (make || may(request, 'purchase.receive')), receive: may(request, 'purchase.receive'),
             cancel: (st === 'draft' || st === 'sent') && make, print: st !== 'draft' } };
  }
  app.get<{ Params: { id: number } }>('/job-work/:id', { config: { permission: READ_JOB_WORK }, schema: { params: idParams } }, async (request) => body(request.params.id, request));

  // JW02: the job-work order — process, finish size, quantity, agreed rate and return date.
  app.post<{ Body: Body }>('/job-work', { config: { permission: 'purchase.order.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: Errors = {};
    const values = [
      idField(b.vendorId, 'vendor', errors, 'vendorId', true), idField(b.orderLineId, 'order line', errors, 'orderLineId'), idField(b.processId, 'process', errors, 'processId', true),
      textField(b.finishSize, 40, 'finish size', errors, 'finishSize'), kgField(b.quantity, 'quantity', errors, 'quantity', true), rupeesField(b.rate, 'agreed rate', errors, 'rate', true),
      dateField(b.returnBy, 'return date', errors, 'returnBy', true), textField(b.note, 300, 'note', errors, 'note'),
    ];
    throwIfAny(errors);
    const id = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ id: number }>(
      `INSERT INTO erp.job_work_order (company_id, vendor_id, order_line_id, process_id, finish_size, quantity, rate_basis, rate, return_by, note, created_by)
       SELECT $1, $2, $3, $4, $5, $6::numeric, p.basis, $7::numeric, $8::date, $9, $10 FROM erp.mg_process p WHERE p.id = $4 RETURNING id::int AS id`,
      [await companyId(db), ...values, me(request)])).rows[0]?.id).catch(rethrowDb);
    if (!id) throw new FlowError(400, 'Choose the process from the list.');
    return reply.code(201).send({ id });
  });

  const step = stepsOf(app, '/job-work');
  step('send', 'purchase.order.create', async (db, id, request) => {
    const number = (await nextDocumentNumber(db, 'job_work_order', 'job_work_order', todayIn(app), me(request))).formatted;
    await must(db, `UPDATE erp.job_work_order SET status = 'sent', number = $2 WHERE id = $1 AND status = 'draft'`, [id, number], 'Only a draft job-work order is sent.');
    return { number };
  });
  step('cancel', 'purchase.order.create', async (db, id, _r, reason) => {
    await must(db, `UPDATE erp.job_work_order SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status IN ('draft', 'sent')`, [id, reason], 'This order is already closed or cancelled.');
  }, 'cancelling');
  // JW05: send the pieces on a job-work challan.
  step('challan', 'any:purchase.order.create|purchase.receive', async (db, id, request) => {
    const pieces = (Array.isArray(request.body?.pieceIds) ? (request.body.pieceIds as unknown[]) : []).map(idOf).filter((x): x is number => x !== null);
    if (pieces.length === 0) throw new FlowError(400, 'Pick the pieces to send (JW05).');
    const vehicle = textField(request.body?.vehicleNo, 20, 'vehicle number', {}, 'vehicleNo');
    const cid = (await db.query<{ id: number }>('SELECT erp.job_work_send($1, $2::bigint[], $3, $4)::int AS id', [id, pieces, vehicle, me(request)])).rows[0]!.id;
    return { challanId: cid, number: (await db.query<{ n: string }>('SELECT number AS n FROM erp.job_work_challan WHERE id = $1', [cid])).rows[0]!.n };
  });
  // JW08, JW09: receive one piece back (or record its rejection).
  app.post<{ Params: { id: number }; Body: Body }>('/job-work-lines/:id/receive', { config: { permission: 'purchase.receive' }, schema: { params: idParams } }, async (request) => {
    const errors: Errors = {};
    const rejected = request.body?.rejected === true;
    const kg = rejected ? null : kgField(request.body?.backKg, 'kg back', errors, 'backKg', true);
    const reason = textField(request.body?.reason, 300, 'reason', errors, 'reason', rejected);
    throwIfAny(errors);
    await withActor(app.db, actorOf(request, reason), (db) => db.query('SELECT erp.job_work_receive($1, $2::numeric, $3, $4, $5)', [request.params.id, kg, rejected, reason, me(request)])).catch(rethrowDb);
    return { ok: true };
  });

  // JW05, JW07: the job-work challan, with the material value.
  app.get<{ Params: { id: number } }>('/job-work-challans/:id/challan.pdf', { config: { permission: READ_JOB_WORK }, schema: { params: idParams } }, async (request, reply) => {
    const c = (await app.db.query(
      `SELECT c.number, to_char(c.challan_date, 'YYYY-MM-DD') AS date, c.vehicle_no AS vehicle, j.number AS "order", v.legal_name AS vendor, v.gstin, p.name AS process, j.finish_size AS finish,
              j.return_by::text AS "returnBy" FROM erp.job_work_challan c JOIN erp.job_work_order j ON j.id = c.order_id JOIN erp.vendor v ON v.id = j.vendor_id JOIN erp.mg_process p ON p.id = j.process_id WHERE c.id = $1`,
      [request.params.id])).rows[0];
    if (!c) throw notFound('job-work challan');
    const lines = (await app.db.query<{ piece: string; product: string; pieces: number; kg: string; value: string | null }>(
      `SELECT sp.number AS piece, erp.product_label(sp.product_id) AS product, d.pieces, d.weight_kg::text AS kg, d.value::text AS value FROM erp.job_work_challan_line d
         JOIN erp.stock_piece sp ON sp.id = d.piece_id WHERE d.challan_id = $1 ORDER BY d.id`, [request.params.id])).rows;
    const pdf = await documentPdf(app.db, {
      title: 'Job-work challan', number: c.number, date: c.date, party: [c.vendor, c.gstin ? `GSTIN ${c.gstin}` : ''],
      facts: [['Job-work order', c.order], ['Process', `${c.process}${c.finish ? ` to ${c.finish}` : ''}`], ['Return by', pdfDay(c.returnBy)], ['Vehicle', c.vehicle]],
      columns: [{ label: '#', w: 22 }, { label: 'Piece', w: 100 }, { label: 'Product', w: 190 }, { label: 'Pcs', w: 40, right: true }, { label: 'Kg', w: 70, right: true }, { label: 'Value', w: 93, right: true }],
      rows: lines.map((l, i) => [String(i + 1), l.piece, l.product, String(l.pieces), l.kg, rupeeText(l.value)]),
      notes: ['Material sent for job work only, to be returned. Not a sale.'],
    });
    return sendPdf(reply, c.number, pdf);
  });

  // JW12: the Owner gives each machining process its charge (with its SAC) and usual rate, so it is invoiced.
  app.put<{ Params: { id: number }; Body: Body }>('/sales-settings/processes/:id', { config: { permission: 'company.settings' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const errors: Errors = {};
    const chargeId = idField(request.body.chargeId, 'charge', errors, 'chargeId');
    const rate = rupeesField(request.body.rate, 'usual rate', errors, 'rate');
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => must(db, `UPDATE erp.mg_process SET charge_id = $2, rate = $3::numeric WHERE id = $1`, [request.params.id, chargeId, rate], 'No such process.')).catch(rethrowDb);
    return { ok: true };
  });

  // JW10: a job-work bill (an expense bill) matched to the jobs received from its vendor, checked at the agreed rate.
  app.get<{ Params: { id: number } }>('/purchase-bills/:id/job-work', { config: { permission: 'any:purchase.bill.create|purchase.bill.approve' }, schema: { params: idParams } }, async (request) => {
    const bill = (await app.db.query<{ vendor_id: number; status: string; kind: string }>(`SELECT vendor_id::int, status, kind FROM erp.purchase_bill WHERE id = $1`, [request.params.id])).rows[0];
    if (!bill) throw notFound('bill');
    const lines = await app.db.query(
      `SELECT x.id::int AS id, o.number AS "order", c.number AS challan, sp.number AS piece, x.back_kg::text AS "backKg", x.job_cost::text AS "jobCost",
              to_char(x.received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "receivedOn", m.bill_id = $1 AS matched
         FROM erp.job_work_challan_line x JOIN erp.job_work_challan c ON c.id = x.challan_id JOIN erp.job_work_order o ON o.id = c.order_id JOIN erp.stock_piece sp ON sp.id = x.piece_id
         LEFT JOIN erp.job_work_bill_match m ON m.challan_line_id = x.id
        WHERE o.vendor_id = $2 AND x.received_at IS NOT NULL AND NOT x.rejected AND (m.id IS NULL OR m.bill_id = $1) ORDER BY x.received_at, x.id`, [request.params.id, bill.vendor_id]);
    const expected = (await app.db.query<{ e: string | null }>(`SELECT erp.job_work_bill_expected($1)::text AS e`, [request.params.id])).rows[0]!.e;
    return { lines: lines.rows, expected, may: { match: bill.status === 'draft' && bill.kind === 'expense' && may(request, 'purchase.bill.create') } };
  });
  app.put<{ Params: { id: number }; Body: Body }>('/purchase-bills/:id/job-work', { config: { permission: 'purchase.bill.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const raw = Array.isArray(request.body.lineIds) ? request.body.lineIds : null;
    const ids = raw?.map((v) => idOf(v));
    if (!ids || ids.some((v) => v === null)) throw new FlowError(400, 'Tick the jobs this bill is for.');
    await withActor(app.db, actorOf(request), async (db) => {
      await db.query(`DELETE FROM erp.job_work_bill_match WHERE bill_id = $1`, [request.params.id]);
      for (const id of ids) await db.query(`INSERT INTO erp.job_work_bill_match (bill_id, challan_line_id, matched_by) VALUES ($1, $2, $3)`, [request.params.id, id, request.user!.id]);
    }).catch((e: unknown) => {
      if (e instanceof Error && /job_work_bill_match_once/.test(e.message)) throw new FlowError(409, 'One of these jobs is already on another bill.');
      return rethrowDb(e);
    });
    return { ok: true };
  });
}
