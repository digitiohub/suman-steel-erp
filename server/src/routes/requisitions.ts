// Phase 3a — purchase requisitions (R01, R02, R05–R07). No approval while the Owners do the buying
// (owner, 12 Oct 2026): R03 and R04 are not built now; a Purchase head role comes later.
//
//   purchase.requisition.create   Owners, Accounts head, Accounts, Sales, Purchase, Stores — raise, change a draft,
//                                 submit (number PR/26-27/0001), cancel a draft, close the balance
//   reading                       anyone who raises requisitions, makes or approves orders, or sees the
//                                 operational reports (report.view) — checked on every read
//   History                       activity.log.view
// Nothing is deleted: a draft is cancelled with a reason; a submitted requisition's balance is closed with a reason.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { exactChanges, readable } from '../humanize.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean } from '../parties/rules.js';
import { checkRequisitionLines, needReason, notFound, saveRequisitionLines, UNIT_WORDS, type Unit } from '../purchase/lines.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

/** Who may read requisitions (role_permissions.md has no separate view permission for purchase documents; see docs/data-model/purchase.md). */
export const READ_REQUISITIONS = 'any:purchase.requisition.create|purchase.order.create|purchase.order.approve|report.view';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 } } };
const listQuery = {
  type: 'object',
  properties: {
    q: { type: 'string', maxLength: 100 },
    status: { type: 'string', maxLength: 20 },
    page: { type: 'integer', minimum: 1, maximum: 100000 },
    pageSize: { type: 'integer', minimum: 5, maximum: 200 },
  },
  additionalProperties: true,
};

export const PROGRESS_WORDS: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  partly_ordered: 'Partly ordered',
  ordered: 'Ordered',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

/**
 * "Still to order" (Dashboard, step 2d, Codex review): a submitted requisition with a balance left to order —
 * nothing ordered yet (submitted) or only part of it (partly ordered). Fully ordered, closed or cancelled ones are not.
 */
export const TO_ORDER = ['submitted', 'partly_ordered'];

/** "1000.500" → "1000.5": a quantity as people write it (on the text). */
export const qty = (s: string | null) => (s === null ? null : s.includes('.') ? s.replace(/\.?0+$/, '') : s);

export function registerRequisitionRoutes(app: FastifyInstance): void {
  const LIST_COLUMNS = `q.id::int AS id, q.number, q.status, erp.requisition_progress(q.id) AS progress, to_char(q.requisition_date, 'YYYY-MM-DD') AS "requisitionDate",
         to_char(q.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "createdOn", u.full_name AS "raisedBy", q.note, q.source,
         (SELECT count(*)::int FROM erp.purchase_requisition_line l WHERE l.requisition_id = q.id) AS lines,
         (SELECT string_agg(erp.product_label(l.product_id), ', ' ORDER BY l.line_no) FROM erp.purchase_requisition_line l WHERE l.requisition_id = q.id) AS products,
         (SELECT to_char(min(l.required_by), 'YYYY-MM-DD') FROM erp.purchase_requisition_line l WHERE l.requisition_id = q.id) AS "requiredBy"`;

  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; status?: string; page?: number; pageSize?: number } }>(
      all ? '/requisitions/export.xlsx' : '/requisitions',
      { config: { permission: READ_REQUISITIONS }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const wanted = request.query.status ?? '';
        const status = wanted === 'to_order' ? TO_ORDER : Object.keys(PROGRESS_WORDS).includes(wanted) ? [wanted] : null;
        const where = `($1 = '' OR q.number ILIKE $2 OR q.note ILIKE $2 OR u.full_name ILIKE $2
                         OR EXISTS (SELECT 1 FROM erp.purchase_requisition_line l WHERE l.requisition_id = q.id AND erp.product_label(l.product_id) ILIKE $2))
                       AND ($3::text[] IS NULL OR erp.requisition_progress(q.id) = ANY($3::text[]))`;
        const args = [q, likePattern(q), status];
        const [list, total] = await Promise.all([
          app.db.query(`SELECT ${LIST_COLUMNS} FROM erp.purchase_requisition q JOIN erp.app_user u ON u.id = q.created_by WHERE ${where}
                         ORDER BY q.number IS NULL DESC, q.id DESC LIMIT $4 OFFSET $5`, [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.purchase_requisition q JOIN erp.app_user u ON u.id = q.created_by WHERE ${where}`, args),
        ]);
        const rows = list.rows.map((r) => ({ ...r, progressLabel: PROGRESS_WORDS[r.progress] ?? r.progress }));
        if (all) {
          return sendWorkbook(reply, 'requisitions.xlsx', 'Requisitions', [['Number', 'number'], ['Date', 'requisitionDate'], ['Raised by', 'raisedBy'], ['Status', 'progressLabel'],
            ['Products', 'products'], ['Earliest required by', 'requiredBy'], ['Note', 'note']], rows);
        }
        return { requisitions: rows, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'purchase.requisition.create') } };
      },
    );
  }

  // Lines still free to order, for a purchase order (R05): from submitted requisitions, any vendor.
  app.get<{ Querystring: { q?: string } }>(
    '/requisitions/open-lines',
    { config: { permission: 'purchase.order.create' }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 } } } } },
    async (request) => {
      const q = clean(request.query.q);
      const { rows } = await app.db.query(
        `SELECT l.id::int AS id, q.id::int AS "requisitionId", q.number, l.line_no AS "lineNo", l.product_id::int AS "productId", erp.product_label(l.product_id) AS product,
                l.unit, l.quantity::text AS quantity, to_char(l.required_by, 'YYYY-MM-DD') AS "requiredBy", p.free::text AS free, p.being_ordered::text AS "beingOrdered"
           FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id
          CROSS JOIN LATERAL erp.requisition_line_progress(l.id) p
          WHERE q.status = 'submitted' AND p.free > 0
            AND ($1 = '' OR q.number ILIKE $2 OR erp.product_label(l.product_id) ILIKE $2)
          ORDER BY l.required_by, q.id, l.line_no LIMIT 200`,
        [q, likePattern(q)],
      );
      return { lines: rows.map((r) => ({ ...r, quantity: qty(r.quantity), free: qty(r.free), beingOrdered: qty(r.beingOrdered), unitWord: UNIT_WORDS[r.unit as Unit] })) };
    },
  );

  async function requisitionBody(reqId: number, request: FastifyRequest) {
    const head = await app.db.query(
      `SELECT ${LIST_COLUMNS}, q.status_reason AS "statusReason", su.full_name AS "submittedBy", cu.full_name AS "closedBy",
              to_char(q.closed_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "closedOn"
         FROM erp.purchase_requisition q JOIN erp.app_user u ON u.id = q.created_by
         LEFT JOIN erp.app_user su ON su.id = q.submitted_by LEFT JOIN erp.app_user cu ON cu.id = q.closed_by WHERE q.id = $1`,
      [reqId],
    );
    const r = head.rows[0];
    if (!r) throw notFound('requisition');
    const lines = await app.db.query(
      `SELECT l.id::int AS id, l.line_no AS "lineNo", l.product_id::int AS "productId", erp.product_label(l.product_id) AS product, l.unit,
              l.quantity::text AS quantity, to_char(l.required_by, 'YYYY-MM-DD') AS "requiredBy", l.purpose, l.note,
              p.ordered::text AS ordered, p.being_ordered::text AS "beingOrdered", p.received::text AS received, p.closed::text AS closed,
              p.balance::text AS balance, p.free::text AS free,
              coalesce((SELECT jsonb_agg(jsonb_build_object('poId', o.id, 'number', coalesce(o.number, 'Draft'), 'vendor', v.legal_name, 'status', o.status,
                                                            'quantity', trim_scale(ol.quantity)::text, 'returned', trim_scale(ol.returned_qty)::text) ORDER BY o.id)
                          FROM erp.purchase_order_line ol JOIN erp.purchase_order o ON o.id = ol.po_id JOIN erp.vendor v ON v.id = o.vendor_id
                         WHERE ol.requisition_line_id = l.id), '[]'::jsonb) AS orders
         FROM erp.purchase_requisition_line l CROSS JOIN LATERAL erp.requisition_line_progress(l.id) p
        WHERE l.requisition_id = $1 ORDER BY l.line_no`,
      [reqId],
    );
    const status = r.status as string;
    return {
      requisition: { ...r, progressLabel: PROGRESS_WORDS[r.progress] ?? r.progress },
      lines: lines.rows.map((l) => ({
        ...l,
        unitWord: UNIT_WORDS[l.unit as Unit],
        quantity: qty(l.quantity),
        ordered: qty(l.ordered),
        beingOrdered: qty(l.beingOrdered),
        received: qty(l.received),
        closed: qty(l.closed),
        balance: qty(l.balance),
        free: qty(l.free),
      })),
      may: {
        edit: status === 'draft' && may(request, 'purchase.requisition.create'),
        submit: status === 'draft' && may(request, 'purchase.requisition.create'),
        cancel: status === 'draft' && may(request, 'purchase.requisition.create'),
        close: status === 'submitted' && may(request, 'purchase.requisition.create'),
        order: status === 'submitted' && may(request, 'purchase.order.create') && lines.rows.some((l) => l.free !== '0.000'),
        history: may(request, 'activity.log.view'),
      },
    };
  }

  app.get<{ Params: { id: number } }>('/requisitions/:id', { config: { permission: READ_REQUISITIONS }, schema: { params: idParams } }, async (request) =>
    requisitionBody(request.params.id, request),
  );

  app.get<{ Params: { id: number } }>('/requisitions/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await documentHistory(app, 'purchase_requisition', request.params.id),
  }));

  app.post<{ Body: { note?: unknown; lines?: unknown } }>('/requisitions', { config: { permission: 'purchase.requisition.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const lines = await checkRequisitionLines(app.db, request.body.lines, todayIn(app));
    const note = noteOf(request.body.note);
    const company = await companyId(app.db);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const { rows } = await db.query<{ id: number }>('INSERT INTO erp.purchase_requisition (company_id, created_by, note) VALUES ($1, $2, $3) RETURNING id::int AS id', [company, request.user!.id, note]);
      await saveRequisitionLines(db, rows[0]!.id, lines);
      return rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: { note?: unknown; lines?: unknown } }>(
    '/requisitions/:id',
    { config: { permission: 'purchase.requisition.create' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const lines = await checkRequisitionLines(app.db, request.body.lines, todayIn(app));
      const note = noteOf(request.body.note);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await lockRequisition(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft requisition can be changed.');
        await db.query('UPDATE erp.purchase_requisition SET note = $2 WHERE id = $1', [request.params.id, note]);
        await saveRequisitionLines(db, request.params.id, lines);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // R07: the number is taken here, inside this transaction — a refused submit leaves no gap.
  app.post<{ Params: { id: number } }>('/requisitions/:id/submit', { config: { permission: 'purchase.requisition.create' }, schema: { params: idParams } }, async (request) => {
    const today = todayIn(app);
    const number = await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lockRequisition(db, request.params.id);
      if (cur.status !== 'draft') throw new FlowError(409, 'This requisition has already been submitted.');
      const n = await db.query<{ n: number; past: number }>(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE required_by < $2::date)::int AS past FROM erp.purchase_requisition_line WHERE requisition_id = $1`,
        [request.params.id, today],
      );
      if (n.rows[0]!.n === 0) throw new FlowError(400, 'Add at least one line before submitting (R02).');
      if (n.rows[0]!.past > 0) throw new FlowError(400, 'A required-by date has already passed: change it before submitting (R02).');
      const doc = await nextDocumentNumber(db, 'purchase_requisition', 'purchase_requisition', today, request.user!.id);
      await db.query(
        `UPDATE erp.purchase_requisition SET status = 'submitted', number = $2, document_number_id = $3, requisition_date = $4::date, submitted_by = $5, submitted_at = now() WHERE id = $1`,
        [request.params.id, doc.formatted, doc.id, today, request.user!.id],
      );
      return doc.formatted;
    }).catch(rethrowDb);
    return { number };
  });

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/requisitions/:id/cancel',
    { config: { permission: 'purchase.requisition.create' }, schema: { params: idParams, body: reasonBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'cancelling the draft');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockRequisition(db, request.params.id);
        if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft is cancelled; a submitted requisition’s balance is closed instead.');
        await db.query(`UPDATE erp.purchase_requisition SET status = 'cancelled', status_reason = $2, closed_by = $3, closed_at = now() WHERE id = $1`, [request.params.id, reason, request.user!.id]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // R06: closing a requisition closes what is still to be ordered; orders already made (drafts included) stay.
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/requisitions/:id/close',
    { config: { permission: 'purchase.requisition.create' }, schema: { params: idParams, body: reasonBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'closing the requisition');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockRequisition(db, request.params.id);
        if (cur.status !== 'submitted') throw new FlowError(409, 'Only a submitted requisition is closed.');
        await db.query(
          `UPDATE erp.purchase_requisition_line l SET closed_qty = l.quantity - (SELECT p.ordered + p.being_ordered FROM erp.requisition_line_progress(l.id) p)
            WHERE l.requisition_id = $1`,
          [request.params.id],
        );
        await db.query(`UPDATE erp.purchase_requisition SET status = 'closed', status_reason = $2, closed_by = $3, closed_at = now() WHERE id = $1`, [request.params.id, reason, request.user!.id]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );
}

function noteOf(v: unknown): string | null {
  const n = clean(v) || null;
  if (n && n.length > 500) throw new FlowError(400, 'The note is longer than 500 characters.');
  return n;
}

async function lockRequisition(db: import('pg').PoolClient, reqId: number): Promise<{ status: string }> {
  const { rows } = await db.query<{ status: string }>('SELECT status FROM erp.purchase_requisition WHERE id = $1 FOR UPDATE', [reqId]);
  if (!rows[0]) throw notFound('requisition');
  return rows[0];
}

/** Each document's lines: their table and the column that says whose they are. */
const CHILD_TABLES = {
  purchase_requisition: ['purchase_requisition_line', 'requisition_id'],
  purchase_order: ['purchase_order_line', 'po_id'],
  purchase_bill: ['purchase_bill_line', 'bill_id'],
  purchase_debit_note: ['purchase_debit_note_line', 'note_id'],
  quotation: ['quotation_line', 'quotation_id'],
  enquiry: ['enquiry_document', 'enquiry_id'],
  sales_order: ['sales_order_line', 'order_id'],
} as const;

/** The History of a requisition (with its lines) or a purchase order (with its lines, revisions and sends), in words. */
export async function documentHistory(app: FastifyInstance, table: keyof typeof CHILD_TABLES, docId: number): Promise<Record<string, unknown>[]> {
  const child = CHILD_TABLES[table];
  const { rows } = await app.db.query(
    `SELECT l.id, l.at, u.full_name AS "userName", l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
       FROM erp.activity_log l LEFT JOIN erp.app_user u ON u.id = l.user_id
      WHERE (l.table_name = $1 AND l.record_id = $2::text)
         OR (l.table_name = $3 AND coalesce(l.changes->$4->>'new', l.changes->$4->>'old',
                                             (SELECT p.changes->$4->>'new' FROM erp.activity_log p WHERE p.table_name = $3 AND p.record_id = l.record_id AND p.action = 'insert' LIMIT 1)) = $2::text)
         OR ($1::text = 'purchase_order' AND l.table_name IN ('purchase_order_send', 'purchase_order_revision') AND l.changes->'po_id'->>'new' = $2::text)
      ORDER BY l.id DESC LIMIT 500`,
    [table, docId, child[0], child[1]],
  );
  const exact = rows.map(exactChanges);
  const words = await readable(app.db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
  return exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel }));
}
