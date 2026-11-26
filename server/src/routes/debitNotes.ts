// Phase 3c — purchase debit notes (D01–D04). Raised from a posted bill, or from the rejected bars of a return challan;
// for returned material, a rate difference or a short weight; with any freight or other charges added (D02). Posted by a
// second person; each one reduces its bill's balance (D04).

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { parseDecimal, tooManyDecimals } from '../decimal.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, needReason, notFound } from '../purchase/lines.js';
import { may } from './customers.js';
import { documentHistory } from './requisitions.js';
import { READ_BILLS } from './purchaseBills.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const KINDS = ['return', 'rate_difference', 'short_weight'] as const;
export const NOTE_WORDS: Record<string, string> = { draft: 'Draft', posted: 'Posted', cancelled: 'Cancelled' };
export const KIND_WORDS: Record<string, string> = { return: 'Material returned', rate_difference: 'Rate difference', short_weight: 'Short weight' };

interface NoteLine {
  lineKind: 'material' | 'charge';
  billLineId: number | null;
  description: string;
  hsnId: number | null;
  weightKg: string | null;
  quantity: string;
  rate: string;
  gstRate: string | null;
}

function money(v: unknown, places: number, label: string, errors: Record<string, string>, key: string): string {
  const d = parseDecimal(v, places);
  if (d === null || !d.ok || d.units === 0n) {
    errors[key] = d && !d.ok && d.reason === 'places' ? tooManyDecimals(`The ${label}`, String(v), places) : `Enter the ${label} as text, more than zero.`;
    return '0';
  }
  return d.value;
}

export function registerDebitNoteRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { q?: string; status?: string; page?: number; pageSize?: number } }>(
    '/debit-notes',
    { config: { permission: READ_BILLS }, schema: { querystring: { type: 'object', additionalProperties: true } } },
    async (request) => {
      const { page, pageSize } = paging(request.query);
      const q = clean(request.query.q);
      const status = Object.keys(NOTE_WORDS).includes(request.query.status ?? '') ? request.query.status : null;
      const { rows } = await app.db.query(
        `SELECT n.id::int AS id, n.number, n.status, n.kind, v.legal_name AS vendor, b.number AS bill, r.number AS "returnChallan", n.reason,
                to_char(n.dn_date, 'YYYY-MM-DD') AS "date", t.grand_total::text AS "grandTotal"
           FROM erp.purchase_debit_note n JOIN erp.vendor v ON v.id = n.vendor_id LEFT JOIN erp.purchase_bill b ON b.id = n.bill_id LEFT JOIN erp.vendor_return r ON r.id = n.vendor_return_id
          CROSS JOIN LATERAL erp.debit_note_totals(n.id) t
          WHERE ($1 = '' OR n.number ILIKE $2 OR v.legal_name ILIKE $2 OR n.reason ILIKE $2) AND ($3::text IS NULL OR n.status = $3) ORDER BY n.id DESC LIMIT $4 OFFSET $5`,
        [q, likePattern(q), status, pageSize, (page - 1) * pageSize],
      );
      const total = await app.db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM erp.purchase_debit_note n JOIN erp.vendor v ON v.id = n.vendor_id
          WHERE ($1 = '' OR n.number ILIKE $2 OR v.legal_name ILIKE $2 OR n.reason ILIKE $2) AND ($3::text IS NULL OR n.status = $3)`,
        [q, likePattern(q), status],
      );
      return { notes: rows.map((r) => ({ ...r, statusLabel: NOTE_WORDS[r.status as string], kindLabel: KIND_WORDS[r.kind as string] })), total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'purchase.bill.create') } };
    },
  );

  // Q10 → D01: return challans whose settlement is a debit note and that have none yet.
  app.get('/debit-notes/pending-returns', { config: { permission: READ_BILLS } }, async () => {
    const { rows } = await app.db.query(
      `SELECT p.return_id::int AS "returnId", p.number, to_char(p.return_date, 'YYYY-MM-DD') AS "returnDate", p.vendor_id::int AS "vendorId", v.legal_name AS vendor, p.weight_kg::text AS "weightKg"
         FROM erp.debit_note_pending p JOIN erp.vendor v ON v.id = p.vendor_id ORDER BY p.return_id DESC`,
    );
    return { returns: rows };
  });

  app.get<{ Params: { id: number } }>('/debit-notes/:id', { config: { permission: READ_BILLS }, schema: { params: idParams } }, async (request) => {
    const h = await app.db.query(
      `SELECT n.id::int AS id, n.number, n.status, n.kind, n.vendor_id::int AS "vendorId", v.legal_name AS vendor, n.bill_id::int AS "billId", b.number AS bill, n.vendor_return_id::int AS "returnId", r.number AS "returnChallan",
              to_char(n.dn_date, 'YYYY-MM-DD') AS "date", n.inter_state AS "interState", n.reason, n.status_reason AS "statusReason", n.created_by::int AS "createdById", cu.full_name AS "raisedBy", pu.full_name AS "postedBy"
         FROM erp.purchase_debit_note n JOIN erp.vendor v ON v.id = n.vendor_id JOIN erp.app_user cu ON cu.id = n.created_by LEFT JOIN erp.app_user pu ON pu.id = n.posted_by
         LEFT JOIN erp.purchase_bill b ON b.id = n.bill_id LEFT JOIN erp.vendor_return r ON r.id = n.vendor_return_id WHERE n.id = $1`,
      [request.params.id],
    );
    const n = h.rows[0];
    if (!n) throw notFound('debit note');
    const [lines, totals] = await Promise.all([
      app.db.query(
        `SELECT l.id::int AS id, l.line_no AS "lineNo", l.line_kind AS "lineKind", l.bill_line_id::int AS "billLineId", l.description, l.hsn_id::int AS "hsnId", l.unit, l.quantity::text AS quantity,
                l.weight_kg::text AS "weightKg", l.rate_basis AS "rateBasis", l.rate::text AS rate, l.gst_rate::text AS "gstRate", l.amount::text AS amount, l.cgst::text AS cgst, l.sgst::text AS sgst, l.igst::text AS igst
           FROM erp.purchase_debit_note_line_calc l WHERE l.note_id = $1 ORDER BY l.line_no`,
        [request.params.id],
      ),
      app.db.query(`SELECT taxable::text, cgst::text, sgst::text, igst::text, round_off::text AS "roundOff", grand_total::text AS "grandTotal" FROM erp.debit_note_totals($1)`, [request.params.id]),
    ]);
    return {
      note: { ...n, statusLabel: NOTE_WORDS[n.status as string], kindLabel: KIND_WORDS[n.kind as string] },
      lines: lines.rows,
      totals: totals.rows[0],
      may: {
        edit: n.status === 'draft' && may(request, 'purchase.bill.create'),
        post: n.status === 'draft' && may(request, 'purchase.bill.approve') && request.user!.id !== n.createdById,
        cancel: n.status === 'draft' && may(request, 'purchase.bill.create'),
      },
    };
  });

  app.get<{ Params: { id: number } }>('/debit-notes/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await documentHistory(app, 'purchase_debit_note', request.params.id),
  }));

  function checkNote(body: Record<string, unknown>) {
    const errors: Record<string, string> = {};
    const kind = clean(body.kind) as (typeof KINDS)[number];
    if (!KINDS.includes(kind)) errors.kind = 'Choose what the debit note is for (D01–D03).';
    const vendorId = idOf(body.vendorId);
    if (!vendorId) errors.vendorId = 'Choose the vendor.';
    const billId = body.billId ? idOf(body.billId) : null;
    const returnId = body.vendorReturnId ? idOf(body.vendorReturnId) : null;
    if (!billId && !returnId) errors.billId = 'A debit note is raised from a posted bill or from a return challan (D01).';
    if (kind === 'return' && !returnId) errors.vendorReturnId = 'Choose the return challan the rejected bars went back on (D02).';
    const reason = clean(body.reason);
    if (!reason || reason.length > 300) errors.reason = 'Say what the debit note is for (up to 300 characters).';
    const lines: NoteLine[] = [];
    (Array.isArray(body.lines) ? (body.lines as Record<string, unknown>[]) : []).slice(0, 200).forEach((l, i) => {
      const n = i + 1;
      const lineKind = l.lineKind === 'charge' ? 'charge' : 'material';
      const billLineId = l.billLineId ? idOf(l.billLineId) : null;
      const description = clean(l.description);
      const weightKg = lineKind === 'material' && l.weightKg != null && l.weightKg !== '' ? money(l.weightKg, 3, `kg of line ${n}`, errors, `lines.${i}.weightKg`) : null;
      const quantity = lineKind === 'charge' ? '1' : money(l.quantity ?? l.weightKg, 3, `quantity of line ${n}`, errors, `lines.${i}.quantity`);
      const rate = money(l.rate, 2, `rate of line ${n}`, errors, `lines.${i}.rate`);
      const hsnId = l.hsnId ? idOf(l.hsnId) : null;
      if (!billLineId && !hsnId) errors[`lines.${i}.hsnId`] = `Line ${n}: choose the HSN or SAC.`;
      if (!billLineId && !description) errors[`lines.${i}.description`] = `Line ${n}: say what the line is.`;
      lines.push({ lineKind, billLineId, description, hsnId, weightKg, quantity, rate, gstRate: clean(l.gstRate) || null });
    });
    if (lines.length === 0) errors.lines = 'Add at least one line.';
    if (Object.keys(errors).length) throw new FieldsError(errors, `Some details need correcting — ${Object.values(errors).slice(0, 3).join(' ')}`);
    return { kind, vendorId: vendorId!, billId, returnId, reason, lines };
  }

  async function saveLines(db: pg.PoolClient, noteId: number, lines: NoteLine[], billId: number | null): Promise<void> {
    await db.query('DELETE FROM erp.purchase_debit_note_line WHERE note_id = $1', [noteId]);
    let n = 0;
    for (const l of lines) {
      n += 1;
      if (l.lineKind === 'charge') {
        const h = await db.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code WHERE id = $1 AND kind = 'SAC'`, [l.hsnId]);
        if (!h.rows[0]) throw new FlowError(400, `Line ${n}: a charge uses a SAC.`);
        await db.query(
          `INSERT INTO erp.purchase_debit_note_line (note_id, line_no, line_kind, description, hsn_id, unit, quantity, rate_basis, rate, gst_rate)
           VALUES ($1, $2, 'charge', $3, $4, 'nos', 1, 'per_service', $5::numeric, coalesce($6::numeric, erp.gst_rate_on($4, erp.today_ist())))`,
          [noteId, n, l.description, l.hsnId, l.rate, l.gstRate],
        );
        continue;
      }
      // From a line of the bill: its product, unit, basis, length and GST come with it (D01).
      const src = l.billLineId
        ? (await db.query(`SELECT c.description, c.hsn_id, c.unit, c.length_mm::text AS length_mm, c.rate_basis, c.gst_rate::text AS gst_rate FROM erp.purchase_bill_line_calc c WHERE c.id = $1 AND c.bill_id = $2`, [l.billLineId, billId])).rows[0]
        : null;
      if (l.billLineId && !src) throw new FlowError(400, `Line ${n}: that line is not on the bill (D01).`);
      await db.query(
        `INSERT INTO erp.purchase_debit_note_line (note_id, line_no, line_kind, bill_line_id, description, hsn_id, unit, quantity, length_mm, weight_kg, rate_basis, rate, gst_rate)
         VALUES ($1, $2, 'material', $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10, $11::numeric, coalesce($12::numeric, $13::numeric, erp.gst_rate_on($5, erp.today_ist())))`,
        [noteId, n, l.billLineId, src?.description ?? l.description, src?.hsn_id ?? l.hsnId, src?.unit ?? 'kg', l.quantity, src?.length_mm ?? null, l.weightKg, src?.rate_basis ?? 'per_kg', l.rate, l.gstRate, src?.gst_rate ?? null],
      );
    }
  }

  app.post<{ Body: Record<string, unknown> }>('/debit-notes', { config: { permission: 'purchase.bill.create' }, schema: { body: { type: 'object' } } }, async (request, reply) => {
    const input = checkNote(request.body);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query<{ id: number }>(
        `INSERT INTO erp.purchase_debit_note (company_id, dn_date, vendor_id, kind, bill_id, vendor_return_id, reason, created_by, inter_state)
         VALUES ($1, erp.today_ist(), $2, $3, $4, $5, $6, $7, false) RETURNING id::int AS id`,
        [await companyId(db), input.vendorId, input.kind, input.billId, input.returnId, input.reason, request.user!.id],
      );
      await saveLines(db, r.rows[0]!.id, input.lines, input.billId);
      return r.rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/debit-notes/:id', { config: { permission: 'purchase.bill.create' }, schema: { params: idParams, body: { type: 'object' } } }, async (request) => {
    const input = checkNote(request.body);
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await db.query<{ status: string }>('SELECT status FROM erp.purchase_debit_note WHERE id = $1 FOR UPDATE', [request.params.id]);
      if (!cur.rows[0]) throw notFound('debit note');
      if (cur.rows[0].status !== 'draft') throw new FlowError(409, 'Only a draft debit note is changed.');
      await db.query('UPDATE erp.purchase_debit_note SET reason = $2, vendor_id = $3, kind = $4, bill_id = $5, vendor_return_id = $6 WHERE id = $1', [request.params.id, input.reason, input.vendorId, input.kind, input.billId, input.returnId]);
      await saveLines(db, request.params.id, input.lines, input.billId);
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number } }>('/debit-notes/:id/post', { config: { permission: 'purchase.bill.approve' }, schema: { params: idParams } }, async (request) => {
    const number = await withActor(app.db, actorOf(request), async (db) => (await db.query<{ number: string }>('SELECT number FROM erp.debit_note_post($1)', [request.params.id])).rows[0]!.number).catch(rethrowDb);
    return { number };
  });

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/debit-notes/:id/cancel',
    { config: { permission: 'purchase.bill.create' }, schema: { params: idParams, body: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 300 } } } } },
    async (request) => {
      const reason = needReason(request.body.reason, 'cancelling the draft');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(`UPDATE erp.purchase_debit_note SET status = 'cancelled', status_reason = $2 WHERE id = $1 AND status = 'draft'`, [request.params.id, reason]);
        if (r.rowCount === 0) throw new FlowError(409, 'Only a draft debit note is cancelled.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );
}
