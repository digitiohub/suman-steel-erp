// Phase 4a2 — Vendor RFQ (owner, 28 Nov 2026): ask vendors or brokers, enter their replies, compare the landed ₹ per kg
// and choose. The landed cost, the weights and who may do it are worked out in db/schema/027_rfq_reader_reports.sql.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { redactMoney } from '../money/redact.js';
import { nextDocumentNumber } from '../numbering.js';
import { companyId, likePattern, paging, rethrowDb } from '../parties/common.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { idOf, isoDate, needReason, notFound, parseRate, SEND_VIA } from '../purchase/lines.js';
import { readLines } from '../sales/quotation.js';
import { readVendorReply } from '../sales/reader.js';
import { rfqMessage, rfqPdf, type RfqAsk } from '../sales/rfq.js';
import { may } from './customers.js';
import { optionalDecimal, refuse } from './sales.js';
import { todayIn } from './vendors.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const params = (...names: string[]) => ({ type: 'object', properties: Object.fromEntries(names.map((n) => [n, id])) });
const anyObject = { type: 'object', maxProperties: 60 };
const listQuery = { type: 'object', additionalProperties: true };
const RFQ = 'sales.rfq.create';
const VENDOR_WORDS: Record<string, string> = { waiting: 'Waiting for the reply', replied: 'Replied', not_available: 'Not available' };
const text80 = (v: unknown, errors: FieldErrors, key: string, what: string): string | null => {
  const t = clean(v as string) || null;
  if (t && t.length > 80) errors[key] = `${what} is at most 80 characters.`;
  return t;
};

export function registerRfqRoutes(app: FastifyInstance): void {
  const hide = <T>(request: FastifyRequest, data: T): T => redactMoney(data, may(request, 'cost.view'));
  const seesCustomer = (request: FastifyRequest) => may(request, 'sales.enquiry.create') || may(request, 'sales.quotation.create');

  app.get('/rfqs/choices', { config: { permission: RFQ } }, async (request) => {
    const [vendors, points, conditions] = await Promise.all([
      app.db.query(
        `SELECT v.id::int AS id, v.legal_name AS name, bool_or('broker' = ANY (t.uses)) AS broker, v.credit_days::int AS "creditDays", trim_scale(max(b.brokerage_pct))::text AS "brokeragePct"
           FROM erp.vendor v JOIN erp.list_entry t ON t.id = ANY (v.type_ids) LEFT JOIN erp.broker_terms b ON b.vendor_id = v.id
          WHERE v.status = 'active' GROUP BY v.id HAVING bool_or(t.uses && ARRAY['material_purchase', 'broker']) ORDER BY lower(v.legal_name)`),
      app.db.query(`SELECT id::int AS id, name, freight_per_kg::text AS "freightPerKg", is_active AS "isActive" FROM erp.delivery_point ORDER BY is_active DESC, lower(name)`),
      app.db.query(`SELECT name FROM erp.list_entry WHERE list = 'steel_condition' AND is_active ORDER BY sort_order, lower(name)`),
    ]);
    return hide(request, { vendors: vendors.rows, deliveryPoints: points.rows, conditions: conditions.rows.map((r) => r.name as string) });
  });

  app.get<{ Querystring: { q?: string; status?: string; page?: number; pageSize?: number } }>('/rfqs', { config: { permission: RFQ }, schema: { querystring: listQuery } }, async (request) => {
    const { page, pageSize } = paging(request.query);
    const q = clean(request.query.q);
    const status = ['open', 'closed', 'waiting'].includes(request.query.status ?? '') ? request.query.status! : null;
    const where = `($1 = '' OR r.number ILIKE $2 OR ($4 AND coalesce(c.legal_name, p.name) ILIKE $2) OR EXISTS (SELECT 1 FROM erp.rfq_vendor x JOIN erp.vendor v ON v.id = x.vendor_id WHERE x.rfq_id = r.id AND v.legal_name ILIKE $2)
                       OR EXISTS (SELECT 1 FROM erp.rfq_line l JOIN erp.grade g ON g.id = l.grade_id WHERE l.rfq_id = r.id AND g.code ILIKE $2))
                   AND ($3::text IS NULL OR ($3 = 'waiting' AND r.status = 'open' AND EXISTS (SELECT 1 FROM erp.rfq_vendor x WHERE x.rfq_id = r.id AND x.status = 'waiting')) OR r.status = $3)`;
    const from = 'erp.rfq r LEFT JOIN erp.enquiry e ON e.id = r.enquiry_id LEFT JOIN erp.customer c ON c.id = e.customer_id LEFT JOIN erp.prospect p ON p.id = e.prospect_id';
    const args = [q, likePattern(q), status, seesCustomer(request)];
    const [list, total] = await Promise.all([
      app.db.query(
        `SELECT r.id::int AS id, r.number, r.status, to_char(r.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS date, CASE WHEN $4 THEN coalesce(c.legal_name, p.name) END AS customer,
                (SELECT string_agg(g.code || ' ' || erp.size_label(l.shape_code, l.dims), '; ' ORDER BY l.line_no) FROM erp.rfq_line l JOIN erp.grade g ON g.id = l.grade_id WHERE l.rfq_id = r.id) AS items,
                (SELECT count(*)::int FROM erp.rfq_vendor x WHERE x.rfq_id = r.id) AS asked, (SELECT count(*)::int FROM erp.rfq_vendor x WHERE x.rfq_id = r.id AND x.status <> 'waiting') AS replied,
                (SELECT count(*)::int FROM erp.rfq_line l WHERE l.rfq_id = r.id) AS lines, (SELECT count(*)::int FROM erp.rfq_line l WHERE l.rfq_id = r.id AND l.chosen_reply_id IS NOT NULL) AS chosen
           FROM ${from} WHERE ${where} ORDER BY r.id DESC LIMIT $5 OFFSET $6`, [...args, pageSize, (page - 1) * pageSize]),
      app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${from} WHERE ${where}`, args),
    ]);
    return { rfqs: list.rows, total: total.rows[0]!.n, page, pageSize };
  });

  async function ask(rfqId: number): Promise<RfqAsk> {
    const r = await app.db.query<{ number: string }>('SELECT number FROM erp.rfq WHERE id = $1', [rfqId]);
    if (!r.rows[0]) throw notFound('RFQ');
    const { rows } = await app.db.query<RfqAsk['lines'][number]>(
      `SELECT l.line_no::int AS "lineNo", g.code AS grade, s.name AS shape, erp.size_label(l.shape_code, l.dims) AS size, CASE WHEN l.shape_code NOT IN ('PLATE', 'BLOCK', 'RING', 'CIRCLE') THEN trim_scale((l.dims->>'length')::numeric)::text END AS length, trim_scale(l.quantity)::text AS quantity, l.unit, l.make_wanted AS "makeWanted", l.condition_wanted AS "conditionWanted"
         FROM erp.rfq_line l JOIN erp.grade g ON g.id = l.grade_id JOIN erp.shape s ON s.code = l.shape_code WHERE l.rfq_id = $1 ORDER BY l.line_no`, [rfqId]);
    return { number: r.rows[0].number, lines: rows };
  }

  app.get<{ Params: { id: number } }>('/rfqs/:id', { config: { permission: RFQ }, schema: { params: params('id') } }, async (request) => {
    const rid = request.params.id;
    const [head, lines, vendors, replies, message] = await Promise.all([
      app.db.query(
        `SELECT r.id::int AS id, r.number, r.status, r.status_reason AS "statusReason", r.created_at AS "createdAt", u.full_name AS "createdBy", CASE WHEN $2 THEN r.enquiry_id::int END AS "enquiryId", CASE WHEN $2 THEN coalesce(c.legal_name, p.name) END AS customer
           FROM erp.rfq r JOIN erp.app_user u ON u.id = r.created_by LEFT JOIN erp.enquiry e ON e.id = r.enquiry_id LEFT JOIN erp.customer c ON c.id = e.customer_id LEFT JOIN erp.prospect p ON p.id = e.prospect_id WHERE r.id = $1`, [rid, seesCustomer(request)]),
      app.db.query(
        `SELECT l.id::int AS id, l.line_no::int AS "lineNo", g.code AS grade, s.name AS shape, erp.size_label(l.shape_code, l.dims) || CASE WHEN l.shape_code NOT IN ('PLATE', 'BLOCK', 'RING', 'CIRCLE') AND l.dims ? 'length' THEN ' × ' || trim_scale((l.dims->>'length')::numeric) || ' long' ELSE '' END AS size, trim_scale(l.quantity)::text AS quantity, l.unit, l.piece_weight_kg::text AS "pieceWeightKg", l.weight_kg::text AS "weightKg",
                l.make_wanted AS "makeWanted", l.condition_wanted AS "conditionWanted", l.chosen_reply_id::int AS "chosenReplyId", l.choice_reason AS "choiceReason", u.full_name AS "chosenBy"
           FROM erp.rfq_line l JOIN erp.grade g ON g.id = l.grade_id JOIN erp.shape s ON s.code = l.shape_code LEFT JOIN erp.app_user u ON u.id = l.chosen_by WHERE l.rfq_id = $1 ORDER BY l.line_no`, [rid]),
      app.db.query(
        `SELECT x.id::int AS id, x.vendor_id::int AS "vendorId", v.legal_name AS name, x.status, x.asked_at AS "askedAt", x.asked_via AS "askedVia", x.vendor_ref AS "vendorRef", x.reply_text AS "replyText", x.replied_at AS "repliedAt"
           FROM erp.rfq_vendor x JOIN erp.vendor v ON v.id = x.vendor_id WHERE x.rfq_id = $1 ORDER BY x.id`, [rid]),
      app.db.query(
        `SELECT y.id::int AS id, y.rfq_vendor_id::int AS "rfqVendorId", y.rfq_line_id::int AS "lineId", v.legal_name AS vendor, y.rate::text AS rate, y.rate_basis AS "rateBasis", y.rate_per_kg::text AS "ratePerKg", y.make, y.condition, y.payment_days::int AS "paymentDays",
                trim_scale(y.brokerage_pct)::text AS "brokeragePct", y.delivery_point_id::int AS "deliveryPointId", d.name AS delivery, y.freight_per_kg::text AS "freightPerKg", to_char(y.valid_until, 'YYYY-MM-DD') AS "validUntil", y.valid_until < $2::date AS expired,
                y.landed_per_kg::text AS "landedPerKg", y.landed_per_kg = min(y.landed_per_kg) OVER (PARTITION BY y.rfq_line_id) AS lowest
           FROM erp.rfq_reply y JOIN erp.rfq_vendor x ON x.id = y.rfq_vendor_id JOIN erp.vendor v ON v.id = x.vendor_id LEFT JOIN erp.delivery_point d ON d.id = y.delivery_point_id WHERE x.rfq_id = $1 ORDER BY y.landed_per_kg NULLS LAST, y.id`, [rid, todayIn(app)]),
      ask(rid).then(rfqMessage),
    ]);
    return hide(request, {
      rfq: head.rows[0], lines: lines.rows.map((l) => ({ ...l, replies: replies.rows.filter((r) => r.lineId === l.id) })), vendors: vendors.rows.map((v) => ({ ...v, statusLabel: VENDOR_WORDS[v.status as string] })), message,
      may: { edit: head.rows[0]!.status === 'open' },
    });
  });
  app.get<{ Params: { id: number } }>('/rfqs/:id/request.pdf', { config: { permission: RFQ }, schema: { params: params('id') } }, async (request, reply) => {
    const a = await ask(request.params.id);
    return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${a.number.replaceAll('/', '-')}.pdf"`).send(await rfqPdf(a));
  });

  app.post<{ Body: Record<string, unknown> }>('/rfqs', { config: { permission: RFQ }, schema: { body: anyObject } }, async (request, reply) => {
    const raw = Array.isArray(request.body.lines) ? (request.body.lines as Record<string, unknown>[]) : [];
    const { lines, errors } = readLines(raw);
    if (lines.length === 0) errors.lines = 'Choose at least one line to ask for.';
    const wanted = lines.map((l, i) => {
      const n = i + 1;
      if (!l.grade_id) errors[`lines.${n}.grade`] = `Line ${n}: choose the grade.`;
      if (!l.quantity) errors[`lines.${n}.quantity`] = `Line ${n}: enter the quantity.`;
      if (Object.keys(l.dims as object).length === 0) errors[`lines.${n}.size`] = `Line ${n}: enter the size.`;
      return { ...l, make_wanted: text80(raw[i]?.makeWanted, errors, `lines.${n}.makeWanted`, 'The make'), condition_wanted: text80(raw[i]?.conditionWanted, errors, `lines.${n}.conditionWanted`, 'The condition') };
    });
    const vendors = [...new Set((Array.isArray(request.body.vendorIds) ? request.body.vendorIds : []).map(idOf).filter((x): x is number => x !== null))];
    if (vendors.length === 0 || vendors.length > 10) errors.vendorIds = 'Choose 1 to 10 vendors or brokers; 3 to 5 is usual.';
    refuse(errors);
    const enquiryId = request.body.enquiryId ? idOf(request.body.enquiryId) : null;
    const made = await withActor(app.db, actorOf(request), async (db) => {
      const n = await nextDocumentNumber(db, 'vendor_rfq', 'vendor_rfq', todayIn(app), request.user!.id);
      const { rows } = await db.query<{ id: number }>('INSERT INTO erp.rfq (company_id, number, document_number_id, enquiry_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::int AS id', [await companyId(db), n.formatted, n.id, enquiryId, request.user!.id]);
      await db.query(
        `INSERT INTO erp.rfq_line (rfq_id, line_no, grade_id, shape_code, dims, unit, quantity, make_wanted, condition_wanted)
         SELECT $1, line_no, grade_id, shape_code, dims, unit, quantity, make_wanted, condition_wanted FROM jsonb_populate_recordset(NULL::erp.rfq_line, $2::jsonb) ORDER BY line_no`, [rows[0]!.id, JSON.stringify(wanted)]);
      await db.query('INSERT INTO erp.rfq_vendor (rfq_id, vendor_id) SELECT $1, v FROM unnest($2::bigint[]) WITH ORDINALITY x(v, n) ORDER BY n', [rows[0]!.id, vendors]);
      return { id: rows[0]!.id, number: n.formatted };
    }).catch(rethrowDb);
    return reply.code(201).send(made);
  });

  app.post<{ Params: { id: number; vid: number }; Body: { via?: string } }>('/rfqs/:id/vendors/:vid/asked', { config: { permission: RFQ }, schema: { params: params('id', 'vid'), body: anyObject } }, async (request) => {
    if (!(SEND_VIA as readonly string[]).includes(String(request.body.via))) refuse({ via: 'Choose how it was sent.' });
    const r = await withActor(app.db, actorOf(request), (db) => db.query('UPDATE erp.rfq_vendor SET asked_at = now(), asked_via = $3 WHERE id = $2 AND rfq_id = $1', [request.params.id, request.params.vid, request.body.via])).catch(rethrowDb);
    if (r.rowCount === 0) throw notFound('vendor on this RFQ');
    return { ok: true };
  });

  // The reply, pasted: what was understood, laid out on the lines asked for. Nothing is saved here.
  app.post<{ Params: { id: number }; Body: { text?: string } }>('/rfqs/:id/read', { config: { permission: RFQ }, schema: { params: params('id'), body: anyObject } }, async (request) => {
    const read = readVendorReply(String(request.body.text ?? '').slice(0, 10_000), todayIn(app));
    const a = await ask(request.params.id);
    const points = await app.db.query<{ id: number; name: string }>('SELECT id::int AS id, name FROM erp.delivery_point WHERE is_active');
    const key = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z0-9.]/g, '');
    const delivery = read.delivery ? (points.rows.find((p) => key(p.name) === key(read.delivery)) ?? null) : null;
    const unclear = [...read.unclear];
    if (read.delivery && !delivery) unclear.push(`The delivery point "${read.delivery}" is not in the list: choose one, or add it.`);
    const spellings = await app.db.query<{ code: string; k: string }>(`SELECT g.code, x.k FROM erp.grade g CROSS JOIN LATERAL (SELECT erp.grade_key(g.code) AS k UNION SELECT alias_key FROM erp.grade_alias a WHERE a.grade_id = g.id) x`);
    const lines = a.lines.map((l) => {
      // By its item number; else by its grade, when only one item and one line have it; a single reply is for a single line.
      const sameGrade = (g: string | null) => g !== null && spellings.rows.some((s) => s.code === l.grade && s.k.toLowerCase() === key(g));
      const byNumber = read.items.filter((x) => x.item === l.lineNo);
      const byGrade = read.items.filter((x) => x.item === null && sameGrade(x.grade));
      const it = byNumber.length === 1 ? byNumber[0]! : byGrade.length === 1 && a.lines.filter((x) => x.grade === l.grade).length === 1 ? byGrade[0]! : a.lines.length === 1 && read.items.length === 1 ? read.items[0]! : null;
      const warn = it ? [...it.unclear, ...(it.grade && !sameGrade(it.grade) ? [`The vendor writes grade ${it.grade}; we asked ${l.grade}.`] : [])] : [];
      return { lineNo: l.lineNo, rate: it?.rate ?? null, rateBasis: it?.rateBasis ?? null, make: it?.make ?? null, condition: it?.condition ?? null, unclear: warn };
    });
    if (!read.notAvailable && read.items.some((x) => x.rate) && lines.every((l) => l.rate === null)) unclear.push('The rates could not be matched to the lines: type them.');
    return hide(request, { vendorRef: read.vendorRef, broker: read.broker, notAvailable: read.notAvailable, paymentDays: read.paymentDays, brokeragePct: read.brokeragePct, deliveryPointId: delivery?.id ?? null, validUntil: read.validUntil, unclear, lines });
  });

  app.post<{ Params: { id: number; vid: number }; Body: Record<string, unknown> }>('/rfqs/:id/vendors/:vid/reply', { config: { permission: RFQ }, schema: { params: params('id', 'vid'), body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: FieldErrors = {};
    const ref = clean(b.vendorRef as string) || null;
    if (ref && ref.length > 100) errors.vendorRef = 'At most 100 characters.';
    const pasted = String(b.text ?? '').trim() || null;
    if (pasted && pasted.length > 10_000) errors.text = 'At most 10,000 characters.';
    const days = clean(String(b.paymentDays ?? ''));
    if (days && (!/^\d{1,3}$/.test(days) || Number(days) > 365)) errors.paymentDays = 'The payment days are 0 to 365.';
    const brokerage = optionalDecimal(b.brokeragePct, 2, 'The brokerage', errors, 'brokeragePct', 20n, true);
    const until = b.validUntil ? isoDate(b.validUntil) : null;
    if (b.validUntil && !until) errors.validUntil = 'Enter a date.';
    const rows = b.notAvailable === true ? [] : (Array.isArray(b.lines) ? (b.lines as Record<string, unknown>[]) : []).flatMap((l) => {
      const n = Number(l.lineNo);
      const rate = parseRate(l.rate);
      if (rate.error) errors[`lines.${n}.rate`] = rate.error;
      if (!rate.value) return [];
      if (l.rateBasis !== 'per_kg' && l.rateBasis !== 'per_piece') errors[`lines.${n}.rateBasis`] = 'Is the rate per kg or per piece?';
      return [{ n, rate: rate.value, basis: l.rateBasis, make: text80(l.make, errors, `lines.${n}.make`, 'The make'), condition: text80(l.condition, errors, `lines.${n}.condition`, 'The condition') }];
    });
    if (b.notAvailable !== true && rows.length === 0 && Object.keys(errors).length === 0) errors.lines = 'Enter at least one rate, or tick "not available".';
    refuse(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query(`UPDATE erp.rfq_vendor SET status = $3, vendor_ref = $4, reply_text = $5, replied_at = coalesce(replied_at, now()), asked_at = coalesce(asked_at, now()) WHERE id = $2 AND rfq_id = $1`, [request.params.id, request.params.vid, rows.length ? 'replied' : 'not_available', ref, pasted]);
      if (r.rowCount === 0) throw notFound('vendor on this RFQ');
      for (const l of rows) {
        const x = await db.query(
          `INSERT INTO erp.rfq_reply (rfq_vendor_id, rfq_line_id, rate, rate_basis, make, condition, payment_days, brokerage_pct, delivery_point_id, valid_until, created_by)
           SELECT $1, l.id, $4::numeric, $5, $6, $7, $8, $9::numeric, $10, $11::date, $12 FROM erp.rfq_line l WHERE l.rfq_id = $2 AND l.line_no = $3
           ON CONFLICT (rfq_vendor_id, rfq_line_id) DO UPDATE SET rate = excluded.rate, rate_basis = excluded.rate_basis, make = excluded.make, condition = excluded.condition, payment_days = excluded.payment_days, brokerage_pct = excluded.brokerage_pct,
                         delivery_point_id = excluded.delivery_point_id, valid_until = excluded.valid_until`,
          [request.params.vid, request.params.id, l.n, l.rate, l.basis, l.make, l.condition, days || null, brokerage, b.deliveryPointId ? idOf(b.deliveryPointId) : null, until, request.user!.id]);
        if (x.rowCount === 0) throw notFound(`line ${l.n}`);
      }
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { replyId?: unknown; reason?: string } }>('/rfqs/:id/choose', { config: { permission: RFQ }, schema: { params: params('id'), body: anyObject } }, async (request) => {
    const replyId = idOf(request.body.replyId);
    const reason = clean(request.body.reason) || null;
    if (reason && reason.length > 500) refuse({ reason: 'At most 500 characters.' });
    const r = await withActor(app.db, actorOf(request, reason), (db) =>
      db.query('UPDATE erp.rfq_line l SET chosen_reply_id = y.id, choice_reason = $3, chosen_by = $4, chosen_at = now() FROM erp.rfq_reply y WHERE y.id = $2 AND l.id = y.rfq_line_id AND l.rfq_id = $1', [request.params.id, replyId, reason, request.user!.id]),
    ).catch(rethrowDb);
    if (r.rowCount === 0) throw notFound('reply');
    return { ok: true };
  });
  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/rfqs/:id/close', { config: { permission: RFQ }, schema: { params: params('id'), body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'closing the RFQ');
    const r = await withActor(app.db, actorOf(request, reason), (db) => db.query(`UPDATE erp.rfq SET status = 'closed', status_reason = $2 WHERE id = $1 AND status = 'open'`, [request.params.id, reason])).catch(rethrowDb);
    if (r.rowCount === 0) throw new FlowError(409, 'Only an open RFQ is closed.');
    return { ok: true };
  });

  // ---------- delivery points and brokerage ----------
  async function point(request: FastifyRequest<{ Body: Record<string, unknown> }>): Promise<[string, string | null]> {
    const errors: FieldErrors = {};
    const name = clean(request.body.name as string);
    if (!name || name.length > 80) errors.name = 'Write the delivery point, at most 80 characters.';
    const freight = optionalDecimal(request.body.freightPerKg, 2, 'The freight per kg', errors, 'freightPerKg', 99_999n, true);
    refuse(errors);
    return [name, freight];
  }
  app.post<{ Body: Record<string, unknown> }>('/rfqs/delivery-points', { config: { permission: RFQ }, schema: { body: anyObject } }, async (request, reply) => {
    const v = await point(request);
    await withActor(app.db, actorOf(request), (db) => db.query('INSERT INTO erp.delivery_point (name, freight_per_kg) VALUES ($1, $2::numeric)', v)).catch(rethrowDb);
    return reply.code(201).send({ ok: true });
  });
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/rfqs/delivery-points/:id', { config: { permission: RFQ }, schema: { params: params('id'), body: anyObject } }, async (request) => {
    const v = await point(request);
    const r = await withActor(app.db, actorOf(request), (db) => db.query('UPDATE erp.delivery_point SET name = $2, freight_per_kg = $3::numeric, is_active = $4 WHERE id = $1', [request.params.id, ...v, request.body.isActive !== false])).catch(rethrowDb);
    if (r.rowCount === 0) throw notFound('delivery point');
    return { ok: true };
  });
  app.put<{ Params: { id: number }; Body: { brokeragePct?: unknown } }>('/rfqs/brokerage/:id', { config: { permission: RFQ }, schema: { params: params('id'), body: anyObject } }, async (request) => {
    const errors: FieldErrors = {};
    const pct = optionalDecimal(request.body.brokeragePct, 2, 'The brokerage', errors, 'brokeragePct', 20n, true);
    if (pct === null && !errors.brokeragePct) errors.brokeragePct = 'Enter the usual brokerage in %.';
    refuse(errors);
    await withActor(app.db, actorOf(request), (db) => db.query('INSERT INTO erp.broker_terms (vendor_id, brokerage_pct) VALUES ($1, $2::numeric) ON CONFLICT (vendor_id) DO UPDATE SET brokerage_pct = excluded.brokerage_pct', [request.params.id, pct])).catch(rethrowDb);
    return { ok: true };
  });
}
