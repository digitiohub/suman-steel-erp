// Phase 3c — the transporter's bill, late freight (F04, F05, B03). Its amount (before GST) is added to the cost of the
// bars it carried, becomes payable to the transporter and goes to Tally (Phase 6). More than the estimate by over the
// Owner's limit waits for an Owner. A bill is never edited: it is cancelled with a reason and entered again.

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { parseDecimal, tooManyDecimals } from '../decimal.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, isoDate, needReason, notFound } from '../purchase/lines.js';
import { may } from './customers.js';
import { READ_BILLS } from './purchaseBills.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const GST_RATES = ['0', '0.1', '0.25', '1.5', '3', '5', '12', '18', '28', '40'];

export function registerTransporterBillRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { q?: string; page?: number; pageSize?: number } }>(
    '/transporter-bills',
    { config: { permission: READ_BILLS }, schema: { querystring: { type: 'object', additionalProperties: true } } },
    async (request) => {
      const { page, pageSize } = paging(request.query);
      const q = clean(request.query.q);
      const { rows } = await app.db.query(
        `SELECT t.id::int AS id, v.legal_name AS transporter, t.bill_no AS "billNo", to_char(t.bill_date, 'YYYY-MM-DD') AS "billDate", t.lr_no AS "lrNo",
                t.amount::text AS amount, t.gst_rate::text AS "gstRate", t.estimate::text AS estimate, t.status, t.approval,
                (SELECT string_agg(g.number, ', ' ORDER BY g.id) FROM erp.transporter_bill_grn x JOIN erp.grn g ON g.id = x.grn_id WHERE x.transporter_bill_id = t.id) AS grns
           FROM erp.transporter_bill t JOIN erp.vendor v ON v.id = t.transporter_id
          WHERE ($1 = '' OR t.bill_no ILIKE $2 OR t.lr_no ILIKE $2 OR v.legal_name ILIKE $2) ORDER BY t.id DESC LIMIT $3 OFFSET $4`,
        [q, likePattern(q), pageSize, (page - 1) * pageSize],
      );
      const total = await app.db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM erp.transporter_bill t JOIN erp.vendor v ON v.id = t.transporter_id WHERE ($1 = '' OR t.bill_no ILIKE $2 OR t.lr_no ILIKE $2 OR v.legal_name ILIKE $2)`,
        [q, likePattern(q)],
      );
      return { bills: rows, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'purchase.bill.create'), approve: request.user!.isOwner, cancel: may(request, 'purchase.bill.approve') } };
    },
  );

  // F04: the estimate from the rate contract, for the GRNs the bill carries.
  app.get<{ Querystring: { transporterId?: number; fromCity?: string; toCity?: string; date?: string; grnIds?: string } }>(
    '/transporter-bills/estimate',
    { config: { permission: 'purchase.bill.create' }, schema: { querystring: { type: 'object', additionalProperties: true } } },
    async (request) => {
      const grnIds = String(request.query.grnIds ?? '').split(',').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
      const { rows } = await app.db.query<{ kg: string; estimate: string | null }>(
        `SELECT coalesce(sum(k.gross), 0)::text AS kg, erp.freight_estimate($1, $2, $3, $4::date, coalesce(sum(k.gross), 0))::text AS estimate
           FROM unnest($5::bigint[]) g CROSS JOIN LATERAL erp.grn_kg(g) k`,
        [idOf(request.query.transporterId), clean(request.query.fromCity), clean(request.query.toCity), isoDate(request.query.date) ?? new Date().toISOString().slice(0, 10), grnIds],
      );
      return rows[0]!;
    },
  );

  app.post<{ Body: Record<string, unknown> }>('/transporter-bills', { config: { permission: 'purchase.bill.create' }, schema: { body: { type: 'object' } } }, async (request, reply) => {
    const b = request.body;
    const errors: Record<string, string> = {};
    const transporterId = idOf(b.transporterId);
    if (!transporterId) errors.transporterId = 'Choose the transporter.';
    const billNo = clean(b.billNo);
    if (!billNo || billNo.length > 40) errors.billNo = 'Enter the transporter’s bill number (up to 40 characters).';
    const billDate = isoDate(b.billDate);
    if (!billDate) errors.billDate = 'Enter the bill date.';
    const lrNo = clean(b.lrNo);
    if (!lrNo || lrNo.length > 40) errors.lrNo = 'Enter the LR number the bill is for.';
    const amount = parseDecimal(b.amount, 2);
    if (amount === null || !amount.ok || amount.units === 0n) errors.amount = amount && !amount.ok && amount.reason === 'places' ? tooManyDecimals('The amount', String(b.amount), 2) : 'Enter the amount before GST, as text, for example 4500.00.';
    const gstText = clean(b.gstRate) || '0';
    if (!GST_RATES.includes(String(Number(gstText)))) errors.gstRate = 'Not a GST rate.';
    const grns = (Array.isArray(b.grns) ? (b.grns as Record<string, unknown>[]) : []).map((g) => ({ grnId: idOf(g.grnId), keep: g.rejectedFreight === 'recover' ? 'recover' : 'keep' }));
    if (grns.length === 0 || grns.some((g) => !g.grnId)) errors.grns = 'Link the bill to the GRN or GRNs that LR carried (F05).';
    if (Object.keys(errors).length) throw new FieldsError(errors, `Some details need correcting — ${Object.values(errors).slice(0, 3).join(' ')}`);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const t = await db.query(`SELECT 1 FROM erp.vendor v WHERE v.id = $1 AND EXISTS (SELECT 1 FROM erp.list_entry e WHERE e.id = ANY (v.type_ids) AND e.name = 'Transporter')`, [transporterId]);
      if (t.rowCount === 0) throw new FlowError(400, 'That vendor is not a transporter (T01).');
      const est = await db.query<{ estimate: string | null }>(
        `SELECT erp.freight_estimate($1, $2, $3, $4::date, coalesce(sum(k.gross), 0))::text AS estimate FROM unnest($5::bigint[]) g CROSS JOIN LATERAL erp.grn_kg(g) k`,
        [transporterId, clean(b.fromCity), clean(b.toCity), billDate, grns.map((g) => g.grnId)],
      );
      const r = await db.query<{ id: number }>(
        `INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, estimate, created_by)
         VALUES ($1, $2, $3, $4::date, $5, $6::numeric, $7::numeric, $8::numeric, $9) RETURNING id::int AS id`,
        [await companyId(db), transporterId, billNo, billDate, lrNo, (amount as { value: string }).value, gstText, est.rows[0]!.estimate, request.user!.id],
      );
      for (const g of grns) await db.query('INSERT INTO erp.transporter_bill_grn (transporter_bill_id, grn_id, rejected_freight) VALUES ($1, $2, $3)', [r.rows[0]!.id, g.grnId, g.keep]);
      return r.rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.post<{ Params: { id: number } }>('/transporter-bills/:id/approve', { config: { permission: 'owner' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query(`UPDATE erp.transporter_bill SET approval = 'approved', approved_by = $2, approved_at = now() WHERE id = $1 AND approval = 'pending'`, [request.params.id, request.user!.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'This bill is not waiting for approval.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/transporter-bills/:id/cancel',
    { config: { permission: 'purchase.bill.approve' }, schema: { params: idParams, body: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 300 } } } } },
    async (request) => {
      const reason = needReason(request.body.reason, 'cancelling the transporter bill');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(`UPDATE erp.transporter_bill SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'posted'`, [request.params.id, reason]);
        if (r.rowCount === 0) throw notFound('transporter bill');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );
}
