// Phase 4a1 — sales settings and M&G processes (E05, E11, E12, E15), a customer's own selling terms, prospects (E02),
// the enquiry register (E01), calls and follow-ups. The quotation itself: routes/quotations.ts.
// db/schema/024_sales_enquiry.sql repeats the checks.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { parseDecimal, parseRupees, tooManyDecimals } from '../decimal.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { idOf, isoDate, notFound } from '../purchase/lines.js';
import { may } from './customers.js';
import { documentHistory } from './requisitions.js';
import { todayIn } from './vendors.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object', maxProperties: 60 };
const listQuery = { type: 'object', additionalProperties: true };

/** Enquiries, prospects and follow-ups. Whether the Accounts head and Purchase may read them is an open question (Q-4a1-1). */
export const READ_SALES = 'any:sales.enquiry.create|sales.quotation.create';
/** The settings may also be read by the Accounts head, who corrects invoices (Phase 4 plan). */
export const READ_SETTINGS = 'any:sales.quotation.create|sales.enquiry.create|sales.settings.edit|sales.invoice.correct.approve';

export const ENQUIRY_WORDS: Record<string, string> = { new: 'New', quoted: 'Quoted', negotiation: 'Negotiation', won: 'Won', lost: 'Lost' };
const ACTIVITY_KINDS: Record<string, string> = { call: 'Call', whatsapp: 'WhatsApp', visit: 'Visit', note: 'Note', system: 'Follow-up' };
const MG_BASES = ['per_sq_inch', 'per_piece', 'per_kg'];
const FACES = ['top', 'top_bottom', 'all_six'];
const TERMS = [['paymentTerms', 'payment terms', 300], ['deliveryTerms', 'delivery terms', 300], ['freightTerms', 'freight terms', 300], ['otherTerms', 'other terms', 1000]] as const;
const MAX_DOC_BYTES = 5 * 1024 * 1024;
const DOC_BODY_LIMIT = 7 * 1024 * 1024;

/** A decimal in a box that may stay empty: its exact text, or null; the problem goes to `errors`. */
export function optionalDecimal(v: unknown, places: number, label: string, errors: FieldErrors, key: string, max: bigint, zeroOk = false): string | null {
  const d = parseDecimal(v, places);
  if (d === null) return null;
  if (!d.ok) errors[key] = d.reason === 'places' ? tooManyDecimals(label, String(v), places) : d.reason === 'not-text' ? `Send the ${label.toLowerCase()} as text.` : `${label} is a number.`;
  else if (d.units === 0n && !zeroOk) errors[key] = `${label} must be more than zero.`;
  else if (d.units > max * 10n ** BigInt(places)) errors[key] = `${label} is at most ${max}.`;
  else return d.value;
  return null;
}

/** The four terms texts, trimmed; null when empty. */
export function checkTerms(body: Record<string, unknown>, errors: FieldErrors): (string | null)[] {
  return TERMS.map(([key, label, max]) => {
    const t = String(body[key] ?? '').trim();
    if (t.length > max) errors[key] = `The ${label} are at most ${max} characters.`;
    return t || null;
  });
}
export function checkAllowance(body: Record<string, unknown>, errors: FieldErrors, prefix = ''): (string | null)[] {
  return ([['allowWidthMm', 'The allowance on the width'], ['allowLengthMm', 'The allowance on the length'], ['allowThickMm', 'The allowance on the thickness']] as const).map(([key, label]) =>
    optionalDecimal(body[key], 2, label, errors, `${prefix}${key}`, 100n, true),
  );
}
export function refuse(errors: FieldErrors): void {
  if (Object.keys(errors).length) throw new FieldsError(errors, `Some details need correcting — ${Object.values(errors).slice(0, 3).join(' ')}`);
}

/** Exactly one of a customer and a prospect. A customer must be active. */
export async function checkParty(app: FastifyInstance, body: Record<string, unknown>, errors: FieldErrors): Promise<{ customerId: number | null; prospectId: number | null }> {
  const customerId = body.customerId ? idOf(body.customerId) : null;
  const prospectId = body.prospectId ? idOf(body.prospectId) : null;
  if ((customerId === null) === (prospectId === null)) {
    errors.party = 'Choose a customer, or a prospect who is not a customer yet (E02).';
    return { customerId: null, prospectId: null };
  }
  if (customerId) {
    const { rows } = await app.db.query<{ status: string }>('SELECT status FROM erp.customer WHERE id = $1', [customerId]);
    if (!rows[0]) errors.party = 'No such customer.';
    else if (rows[0].status !== 'active') errors.party = `This customer is ${rows[0].status}: choose an active customer.`;
  } else if (!(await app.db.query('SELECT 1 FROM erp.prospect WHERE id = $1', [prospectId])).rows[0]) errors.party = 'No such prospect.';
  return { customerId, prospectId };
}

/** The salesperson: an active user who may record enquiries; the person themselves when the box is empty. */
export async function checkSalesperson(app: FastifyInstance, request: FastifyRequest, v: unknown, errors: FieldErrors): Promise<number> {
  const who = v ? idOf(v) : request.user!.id;
  const ok = who && (await app.db.query<{ ok: boolean }>(`SELECT u.is_active AND erp.user_may(u.id, 'sales.enquiry.create') AS ok FROM erp.app_user u WHERE u.id = $1`, [who])).rows[0]?.ok;
  if (!ok) errors.salespersonId = 'Choose a salesperson who may record enquiries.';
  return who ?? 0;
}

const PARTY = `coalesce(c.legal_name, p.name) AS party, CASE WHEN c.id IS NULL THEN 'prospect' ELSE 'customer' END AS "partyKind"`;

export function registerSalesRoutes(app: FastifyInstance): void {
  // ---------- settings (E05, E11, E12, E15) ----------
  app.get('/sales/settings', { config: { permission: READ_SETTINGS } }, async (request) => {
    const [s, p, c] = await Promise.all([
      app.db.query(
        `SELECT validity_days AS "validityDays", trim_scale(margin_limit_pct)::text AS "marginLimitPct", trim_scale(allow_width_mm)::text AS "allowWidthMm", trim_scale(allow_length_mm)::text AS "allowLengthMm",
                trim_scale(allow_thick_mm)::text AS "allowThickMm", payment_terms AS "paymentTerms", delivery_terms AS "deliveryTerms", freight_terms AS "freightTerms", other_terms AS "otherTerms",
                trim_scale(gst_rate)::text AS "gstRate", mg_shapes AS "mgShapes", confidential_words AS "confidentialWords", silent_days::int AS "silentDays", row_version::text AS version
           FROM erp.sales_settings ORDER BY company_id LIMIT 1`,
      ),
      app.db.query(
        `SELECT id::int AS id, name, rate_basis AS "rateBasis", sell_rate::text AS "sellRate", cost_rate::text AS "costRate", face_rule AS "faceRule", is_active AS "isActive", status_reason AS "statusReason", charge_id::int AS "chargeId"
           FROM erp.mg_process ORDER BY is_active DESC, lower(name)`,
      ),
      app.db.query(`SELECT id::int AS id, name FROM erp.charge WHERE is_active ORDER BY name`),
    ]);
    const cost = may(request, 'cost.view');
    return { settings: s.rows[0], processes: p.rows.map((r) => (cost ? r : { ...r, costRate: null })), charges: c.rows, may: { edit: may(request, 'sales.settings.edit'), cost } };
  });

  app.put<{ Body: Record<string, unknown> }>('/sales/settings', { config: { permission: 'sales.settings.edit' }, schema: { body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: FieldErrors = {};
    const days = clean(String(b.validityDays ?? ''));
    if (!/^\d{1,3}$/.test(days) || Number(days) < 1 || Number(days) > 365) errors.validityDays = 'The validity is 1 to 365 days (E05).';
    const silent = b.silentDays === undefined ? null : clean(String(b.silentDays));
    if (silent !== null && (!/^\d{1,4}$/.test(silent) || Number(silent) < 7 || Number(silent) > 1000)) errors.silentDays = 'A customer is quiet after 7 to 1,000 days.';
    const margin = optionalDecimal(b.marginLimitPct, 2, 'The margin limit', errors, 'marginLimitPct', 100n, true);
    if (margin === null && !errors.marginLimitPct) errors.marginLimitPct = 'Enter the margin limit in %, for example 10.';
    const allow = checkAllowance(b, errors).map((x) => x ?? '0');
    const terms = checkTerms(b, errors);
    const gst = optionalDecimal(b.gstRate, 2, 'The GST rate', errors, 'gstRate', 40n, true);
    if (gst === null && !errors.gstRate) errors.gstRate = 'Enter the GST rate in %, for example 18.';
    const words = [...new Set((Array.isArray(b.confidentialWords) ? b.confidentialWords : []).map((w) => clean(w).toLowerCase()).filter(Boolean))];
    if (words.length > 100 || words.some((w) => w.length > 60)) errors.confidentialWords = 'At most 100 words, each up to 60 characters.';
    const shapes = (Array.isArray(b.mgShapes) ? b.mgShapes : []).map(String);
    if (shapes.some((s) => !['FLAT', 'SQUARE', 'PLATE', 'BLOCK'].includes(s))) errors.mgShapes = 'Only flats, squares, plates and blocks may be machined or ground.';
    refuse(errors);
    await withActor(app.db, actorOf(request), (db) =>
      db.query(
        `UPDATE erp.sales_settings SET validity_days = $1, margin_limit_pct = $2::numeric, allow_width_mm = $3::numeric, allow_length_mm = $4::numeric, allow_thick_mm = $5::numeric,
                payment_terms = $6, delivery_terms = $7, freight_terms = $8, other_terms = $9, gst_rate = $10::numeric, confidential_words = $11, mg_shapes = $12, updated_by = $13, silent_days = coalesce($14::smallint, silent_days), updated_at = now()`,
        [days, margin, ...allow, ...terms, gst, words, shapes, request.user!.id, silent],
      ),
    ).catch(rethrowDb);
    return { ok: true };
  });

  function checkProcess(b: Record<string, unknown>) {
    const errors: FieldErrors = {};
    const name = clean(b.name);
    if (!name || name.length > 80) errors.name = 'Enter the process, for example Surface grinding (up to 80 characters).';
    const basis = String(b.rateBasis ?? '');
    if (!MG_BASES.includes(basis)) errors.rateBasis = 'Choose the rate basis: ₹ per square inch, per piece or per kg.';
    const sell = optionalDecimal(b.sellRate, 2, 'The selling rate', errors, 'sellRate', 999_999_999n);
    const cost = optionalDecimal(b.costRate, 2, 'Our cost rate', errors, 'costRate', 999_999_999n);
    const face = b.faceRule ? String(b.faceRule) : null;
    if (face && !FACES.includes(face)) errors.faceRule = 'Choose which faces count: top only, top and bottom, or all six.';
    const active = b.isActive !== false;
    const reason = clean(b.statusReason);
    if (!active && !reason) errors.statusReason = 'Say why the process is switched off.';
    const charge = b.chargeId ? idOf(b.chargeId) : null;
    if (b.chargeId && !charge) errors.chargeId = 'Choose the charge from the list.';
    refuse(errors);
    return [name, basis, sell, cost, face, active, active ? null : reason, charge];
  }
  app.post<{ Body: Record<string, unknown> }>('/sales/processes', { config: { permission: 'sales.settings.edit' }, schema: { body: anyObject } }, async (request, reply) => {
    const v = checkProcess(request.body);
    const r = await withActor(app.db, actorOf(request), (db) =>
      db.query<{ id: number }>('INSERT INTO erp.mg_process (name, rate_basis, sell_rate, cost_rate, face_rule, is_active, status_reason, charge_id, created_by) VALUES ($1, $2, $3::numeric, $4::numeric, $5, $6, $7, $8, $9) RETURNING id::int AS id', [...v, request.user!.id]),
    ).catch(rethrowDb);
    return reply.code(201).send({ id: r.rows[0]!.id });
  });
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/sales/processes/:id', { config: { permission: 'sales.settings.edit' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const v = checkProcess(request.body);
    const r = await withActor(app.db, actorOf(request, v[6] as string | null), (db) =>
      db.query('UPDATE erp.mg_process SET name = $1, rate_basis = $2, sell_rate = $3::numeric, cost_rate = $4::numeric, face_rule = $5, is_active = $6, status_reason = $7, charge_id = $8 WHERE id = $9', [...v, request.params.id]),
    ).catch(rethrowDb);
    if (r.rowCount === 0) throw notFound('process');
    return { ok: true };
  });

  // ---------- one customer's own allowance, terms and M&G rates (QM-ALLOW, E11, E15) ----------
  app.get<{ Params: { id: number } }>('/customers/:id/selling-terms', { config: { permission: 'customer.view' }, schema: { params: idParams } }, async (request) => {
    const [t, r] = await Promise.all([
      app.db.query(
        `SELECT trim_scale(allow_width_mm)::text AS "allowWidthMm", trim_scale(allow_length_mm)::text AS "allowLengthMm", trim_scale(allow_thick_mm)::text AS "allowThickMm",
                payment_terms AS "paymentTerms", delivery_terms AS "deliveryTerms", freight_terms AS "freightTerms", other_terms AS "otherTerms" FROM erp.customer_sales_terms WHERE customer_id = $1`,
        [request.params.id],
      ),
      app.db.query(
        `SELECT p.id::int AS "processId", p.name, p.rate_basis AS "rateBasis", p.sell_rate::text AS "companyRate", r.rate::text AS "ownRate"
           FROM erp.mg_process p LEFT JOIN erp.customer_mg_rate r ON r.process_id = p.id AND r.customer_id = $1 WHERE p.is_active OR r.id IS NOT NULL ORDER BY lower(p.name)`,
        [request.params.id],
      ),
    ]);
    return { terms: t.rows[0] ?? {}, mgRates: r.rows, may: { edit: may(request, 'customer.edit') } };
  });
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/customers/:id/selling-terms', { config: { permission: 'customer.edit' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const b = request.body;
    const errors: FieldErrors = {};
    const allow = checkAllowance(b, errors);
    const terms = checkTerms(b, errors);
    const rates = (Array.isArray(b.mgRates) ? (b.mgRates as Record<string, unknown>[]) : []).slice(0, 200).map((x) => {
      const processId = idOf(x?.processId);
      return { processId, rate: optionalDecimal(x?.ownRate, 2, 'The special rate', errors, `mgRates.${processId}`, 999_999_999n) };
    });
    refuse(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      if (!(await db.query('SELECT 1 FROM erp.customer WHERE id = $1 FOR UPDATE', [request.params.id])).rows[0]) throw notFound('customer');
      await db.query(
        `INSERT INTO erp.customer_sales_terms (customer_id, allow_width_mm, allow_length_mm, allow_thick_mm, payment_terms, delivery_terms, freight_terms, other_terms)
         VALUES ($1, $2::numeric, $3::numeric, $4::numeric, $5, $6, $7, $8)
         ON CONFLICT (customer_id) DO UPDATE SET allow_width_mm = excluded.allow_width_mm, allow_length_mm = excluded.allow_length_mm, allow_thick_mm = excluded.allow_thick_mm,
           payment_terms = excluded.payment_terms, delivery_terms = excluded.delivery_terms, freight_terms = excluded.freight_terms, other_terms = excluded.other_terms`,
        [request.params.id, ...allow, ...terms],
      );
      for (const r of rates) {
        if (!r.processId) throw new FlowError(400, 'No such M&G process.');
        if (r.rate === null) await db.query('DELETE FROM erp.customer_mg_rate WHERE customer_id = $1 AND process_id = $2', [request.params.id, r.processId]);
        else
          await db.query(
            `INSERT INTO erp.customer_mg_rate (customer_id, process_id, rate) VALUES ($1, $2, $3::numeric)
             ON CONFLICT ON CONSTRAINT customer_mg_rate_uq DO UPDATE SET rate = excluded.rate WHERE customer_mg_rate.rate <> excluded.rate`,
            [request.params.id, r.processId, r.rate],
          );
      }
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- prospects (E02) ----------
  const PROSPECT = `p.id::int AS id, p.name, p.contact_name AS "contactName", p.phone, p.email, p.city, p.state_code AS "stateCode", s.name AS state, p.customer_id::int AS "customerId", c.legal_name AS customer`;
  const PROSPECT_FROM = 'erp.prospect p LEFT JOIN erp.gst_state s ON s.code = p.state_code LEFT JOIN erp.customer c ON c.id = p.customer_id';
  app.get<{ Querystring: { q?: string; page?: number; pageSize?: number } }>('/prospects', { config: { permission: READ_SALES }, schema: { querystring: listQuery } }, async (request) => {
    const { page, pageSize } = paging(request.query);
    const q = clean(request.query.q);
    const where = `($1 = '' OR p.name ILIKE $2 OR p.contact_name ILIKE $2 OR p.phone ILIKE $2 OR p.city ILIKE $2)`;
    const [list, total] = await Promise.all([
      app.db.query(`SELECT ${PROSPECT} FROM ${PROSPECT_FROM} WHERE ${where} ORDER BY lower(p.name), p.id LIMIT $3 OFFSET $4`, [q, likePattern(q), pageSize, (page - 1) * pageSize]),
      app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.prospect p WHERE ${where}`, [q, likePattern(q)]),
    ]);
    return { prospects: list.rows, total: total.rows[0]!.n, page, pageSize };
  });

  async function checkProspect(b: Record<string, unknown>) {
    const errors: FieldErrors = {};
    const text = (key: string, label: string, max: number) => {
      const t = clean(b[key]);
      if (t.length > max) errors[key] = `The ${label} is at most ${max} characters.`;
      return t || null;
    };
    const name = text('name', 'name', 200);
    if (!name) errors.name = 'Enter the name (E02).';
    const contact = text('contactName', 'contact person', 120);
    const phone = text('phone', 'phone number', 30);
    const email = text('email', 'email', 200);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'This is not an email address.';
    const city = text('city', 'city', 100);
    const state = clean(b.stateCode) || null;
    if (state && !(await app.db.query('SELECT 1 FROM erp.gst_state WHERE code = $1', [state])).rows[0]) errors.stateCode = 'Choose the state from the list.';
    const customerId = b.customerId ? idOf(b.customerId) : null;
    if (customerId && !(await app.db.query('SELECT 1 FROM erp.customer WHERE id = $1', [customerId])).rows[0]) errors.customerId = 'No such customer.';
    refuse(errors);
    return [name, contact, phone, email, city, state, customerId];
  }
  app.post<{ Body: Record<string, unknown> }>('/prospects', { config: { permission: READ_SALES }, schema: { body: anyObject } }, async (request, reply) => {
    const v = await checkProspect(request.body);
    const r = await withActor(app.db, actorOf(request), (db) =>
      db.query<{ id: number }>('INSERT INTO erp.prospect (name, contact_name, phone, email, city, state_code, customer_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::int AS id', [...v, request.user!.id]),
    ).catch(rethrowDb);
    return reply.code(201).send({ id: r.rows[0]!.id });
  });
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/prospects/:id', { config: { permission: READ_SALES }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const v = await checkProspect(request.body);
    const r = await withActor(app.db, actorOf(request), (db) =>
      db.query('UPDATE erp.prospect SET name = $1, contact_name = $2, phone = $3, email = $4, city = $5, state_code = $6, customer_id = $7 WHERE id = $8', [...v, request.params.id]),
    ).catch(rethrowDb);
    if (r.rowCount === 0) throw notFound('prospect');
    return { ok: true };
  });
  app.get<{ Params: { id: number } }>('/prospects/:id', { config: { permission: READ_SALES }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(`SELECT ${PROSPECT} FROM ${PROSPECT_FROM} WHERE p.id = $1`, [request.params.id]);
    if (!rows[0]) throw notFound('prospect');
    return { prospect: rows[0] };
  });

  // ---------- the enquiry register (E01) ----------
  app.get('/enquiries/choices', { config: { permission: READ_SALES } }, async () => {
    const [entries, people] = await Promise.all([
      app.db.query<{ id: number; list: string; name: string }>(`SELECT id::int AS id, list, name FROM erp.list_entry WHERE list IN ('enquiry_source', 'lost_reason') AND is_active ORDER BY sort_order, lower(name)`),
      app.db.query(`SELECT id::int AS id, full_name AS name FROM erp.app_user WHERE is_active AND erp.user_may(id, 'sales.enquiry.create') ORDER BY full_name`),
    ]);
    const of = (list: string) => entries.rows.filter((e) => e.list === list).map((e) => ({ id: e.id, name: e.name }));
    return { sources: of('enquiry_source'), lostReasons: of('lost_reason'), salespeople: people.rows };
  });

  const ENQUIRY_FROM = `erp.enquiry e LEFT JOIN erp.customer c ON c.id = e.customer_id LEFT JOIN erp.prospect p ON p.id = e.prospect_id
       JOIN erp.list_entry s ON s.id = e.source_id JOIN erp.app_user u ON u.id = e.salesperson_id LEFT JOIN erp.list_entry lr ON lr.id = e.lost_reason_id`;
  const ENQUIRY = `e.id::int AS id, ${PARTY}, e.customer_id::int AS "customerId", e.prospect_id::int AS "prospectId", e.source_id::int AS "sourceId", s.name AS source, e.received_at AS "receivedAt",
       e.salesperson_id::int AS "salespersonId", u.full_name AS salesperson, e.items, e.status, lr.name AS "lostReason", e.lost_note AS "lostNote", e.competitor_rate::text AS "competitorRate", e.closed_at AS "closedAt"`;
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; status?: string; source?: string; mine?: string; from?: string; to?: string; page?: number; pageSize?: number } }>(
      all ? '/enquiries/export.xlsx' : '/enquiries',
      { config: { permission: READ_SALES }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const status = request.query.status === 'open' || ENQUIRY_WORDS[request.query.status ?? ''] ? request.query.status! : null;
        const where = `($1 = '' OR c.legal_name ILIKE $2 OR p.name ILIKE $2 OR e.items ILIKE $2 OR e.id::text = $1)
                       AND ($3::text IS NULL OR e.status = $3 OR ($3 = 'open' AND e.status IN ('new', 'quoted', 'negotiation'))) AND ($4::bigint IS NULL OR e.source_id = $4) AND ($5::bigint IS NULL OR e.salesperson_id = $5)
                       AND ($6::date IS NULL OR (e.received_at AT TIME ZONE 'Asia/Kolkata')::date >= $6) AND ($7::date IS NULL OR (e.received_at AT TIME ZONE 'Asia/Kolkata')::date <= $7)`;
        const args = [q, likePattern(q), status, idOf(request.query.source), request.query.mine === 'yes' ? request.user!.id : null, isoDate(request.query.from), isoDate(request.query.to)];
        const [list, total] = await Promise.all([
          app.db.query(`SELECT ${ENQUIRY} FROM ${ENQUIRY_FROM} WHERE ${where} ORDER BY e.received_at DESC, e.id DESC LIMIT $8 OFFSET $9`, [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${ENQUIRY_FROM} WHERE ${where}`, args),
        ]);
        const rows = list.rows.map((r) => ({ ...r, statusLabel: ENQUIRY_WORDS[r.status as string] }));
        if (all)
          return sendWorkbook(reply, 'enquiries.xlsx', 'Enquiries', [['No.', 'id'], ['Received', 'receivedAt'], ['Customer or prospect', 'party'], ['Type', 'partyKind'], ['Source', 'source'], ['Salesperson', 'salesperson'], ['Status', 'statusLabel'], ['Items', 'items'], ['Lost reason', 'lostReason'], ['Competitor rate', 'competitorRate']], rows);
        return { enquiries: rows, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'sales.enquiry.create') } };
      },
    );
  }

  app.get<{ Params: { id: number } }>('/enquiries/:id', { config: { permission: READ_SALES }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(`SELECT ${ENQUIRY} FROM ${ENQUIRY_FROM} WHERE e.id = $1`, [request.params.id]);
    const e = rows[0];
    if (!e) throw notFound('enquiry');
    const [docs, acts, quotes, rfqs] = await Promise.all([
      app.db.query(`SELECT d.id::int AS id, d.file_name AS "fileName", d.uploaded_at AS "uploadedAt", u.full_name AS "uploadedBy" FROM erp.enquiry_document d JOIN erp.app_user u ON u.id = d.uploaded_by WHERE d.enquiry_id = $1 ORDER BY d.id`, [request.params.id]),
      activities('a.enquiry_id = $1', [request.params.id]),
      app.db.query(
        `SELECT q.id::int AS id, q.number, q.revision, q.status, q.status = 'sent' AND q.valid_until < $2::date AS expired, to_char(q.quote_date, 'YYYY-MM-DD') AS date, erp.quotation_totals_json(erp.quotation_lines_of(q.id), q.inter_state)->>'grandTotal' AS "grandTotal"
           FROM erp.quotation q WHERE q.enquiry_id = $1 ORDER BY q.id DESC`,
        [request.params.id, todayIn(app)],
      ),
      app.db.query(`SELECT r.id::int AS id, r.number, r.status, count(*)::int AS asked, count(*) FILTER (WHERE v.status <> 'waiting')::int AS replied FROM erp.rfq r JOIN erp.rfq_vendor v ON v.rfq_id = r.id WHERE r.enquiry_id = $1 AND $2 GROUP BY r.id ORDER BY r.id DESC`, [request.params.id, may(request, 'sales.rfq.create')]),
    ]);
    const open = !['won', 'lost'].includes(e.status as string);
    return {
      enquiry: { ...e, statusLabel: ENQUIRY_WORDS[e.status as string] },
      documents: docs.rows,
      activities: acts,
      quotations: quotes.rows,
      rfqs: rfqs.rows,
      may: { ask: open && may(request, 'sales.rfq.create'), edit: open && may(request, 'sales.enquiry.create'), quote: open && may(request, 'sales.quotation.create') },
    };
  });
  app.get<{ Params: { id: number } }>('/enquiries/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({ entries: await documentHistory(app, 'enquiry', request.params.id) }));

  async function checkEnquiry(request: FastifyRequest, b: Record<string, unknown>) {
    const errors: FieldErrors = {};
    const party = await checkParty(app, b, errors);
    const sourceId = idOf(b.sourceId);
    if (!sourceId) errors.sourceId = 'Choose where the enquiry came from.';
    const items = String(b.items ?? '').trim();
    if (!items) errors.items = 'Write what the customer asked for.';
    else if (items.length > 10_000) errors.items = 'At most 10,000 characters; attach the file instead.';
    let receivedAt: string | null = null;
    if (clean(b.receivedAt)) {
      // The screen sends India time without a zone: "2026-12-19T10:30".
      const t = clean(b.receivedAt);
      const d = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) ? new Date(`${t}:00+05:30`) : new Date(NaN);
      if (Number.isNaN(d.getTime())) errors.receivedAt = 'Enter the date and time the enquiry came in.';
      else if (d.getTime() > app.clock.now().getTime() + 60_000) errors.receivedAt = 'The enquiry cannot be received in the future.';
      else receivedAt = d.toISOString();
    }
    const salesperson = await checkSalesperson(app, request, b.salespersonId, errors);
    refuse(errors);
    return [party.customerId, party.prospectId, sourceId, receivedAt, salesperson, items];
  }
  app.post<{ Body: Record<string, unknown> }>('/enquiries', { config: { permission: 'sales.enquiry.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const v = await checkEnquiry(request, request.body);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query<{ id: number }>(
        'INSERT INTO erp.enquiry (customer_id, prospect_id, source_id, received_at, salesperson_id, items, company_id, created_by) VALUES ($1, $2, $3, coalesce($4::timestamptz, now()), $5, $6, $7, $8) RETURNING id::int AS id',
        [...v, await companyId(db), request.user!.id],
      );
      return r.rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/enquiries/:id', { config: { permission: 'sales.enquiry.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const v = await checkEnquiry(request, request.body);
    const r = await withActor(app.db, actorOf(request), async (db) => {
      const quoted = await db.query<{ same: boolean }>(
        'SELECT bool_and(customer_id IS NOT DISTINCT FROM $2 AND prospect_id IS NOT DISTINCT FROM $3) AS same FROM erp.quotation WHERE enquiry_id = $1', [request.params.id, v[0], v[1]]);
      if (quoted.rows[0]!.same === false) throw new FlowError(409, 'This enquiry already has a quotation: its customer stays as it is (E01).');
      return db.query('UPDATE erp.enquiry SET customer_id = $1, prospect_id = $2, source_id = $3, received_at = coalesce($4::timestamptz, received_at), salesperson_id = $5, items = $6 WHERE id = $7', [...v, request.params.id]);
    }).catch(rethrowDb);
    if (r.rowCount === 0) throw notFound('enquiry');
    return { ok: true };
  });

  // Lost needs a reason; with an open quotation, the quotation is marked lost and takes the enquiry with it.
  app.post<{ Params: { id: number }; Body: Record<string, unknown> }>('/enquiries/:id/lost', { config: { permission: 'sales.enquiry.create' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const lost = checkLost(request.body);
    await withActor(app.db, actorOf(request, lost.note), async (db) => {
      if ((await db.query(`SELECT 1 FROM erp.quotation WHERE enquiry_id = $1 AND status IN ('draft', 'prepared', 'sent')`, [request.params.id])).rows[0]) {
        throw new FlowError(409, 'This enquiry has an open quotation: mark that quotation as lost (or cancel its draft), and the enquiry follows.');
      }
      const r = await db.query(`UPDATE erp.enquiry SET status = 'lost', lost_reason_id = $2, lost_note = $3, competitor_rate = $4::numeric, closed_at = now() WHERE id = $1`, [request.params.id, lost.reasonId, lost.note, lost.rate]);
      if (r.rowCount === 0) throw notFound('enquiry');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // The customer's own file. Opening one is in the activity log (as a weighbridge photo).
  app.post<{ Params: { id: number }; Body: { fileName?: string; fileBase64?: string } }>(
    '/enquiries/:id/documents',
    { config: { permission: 'sales.enquiry.create' }, bodyLimit: DOC_BODY_LIMIT, schema: { params: idParams, body: { type: 'object', required: ['fileName', 'fileBase64'], properties: { fileName: { type: 'string', maxLength: 255 }, fileBase64: { type: 'string', maxLength: DOC_BODY_LIMIT } } } } },
    async (request, reply) => {
      const fileName = clean(request.body.fileName).replace(/[\\/]/g, '_').slice(-200);
      const data = Buffer.from(request.body.fileBase64 ?? '', 'base64');
      if (!fileName || data.length === 0) throw new FieldsError({ document: 'Choose the file.' });
      if (data.length > MAX_DOC_BYTES) throw new FieldsError({ document: 'The file is larger than 5 MB.' });
      const head = data.subarray(0, 4).toString('hex');
      const type = head === '25504446' ? 'application/pdf' : head === '89504e47' ? 'image/png' : head.startsWith('ffd8ff') ? 'image/jpeg'
        : head === '504b0304' && /\.xlsx$/i.test(fileName) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : null;
      if (!type) throw new FieldsError({ document: 'Only a PDF, JPG, PNG or Excel (.xlsx) file is accepted (checked by its content, not its name).' });
      const docId = await withActor(app.db, actorOf(request), async (db) => {
        if (!(await db.query('SELECT 1 FROM erp.enquiry WHERE id = $1', [request.params.id])).rows[0]) throw notFound('enquiry');
        const { rows } = await db.query<{ id: number }>('INSERT INTO erp.enquiry_document (enquiry_id, file_name, content_type, content, uploaded_by) VALUES ($1, $2, $3, $4, $5) RETURNING id::int AS id', [request.params.id, fileName, type, data, request.user!.id]);
        return rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: docId });
    },
  );
  app.get<{ Params: { id: number; name: string } }>(
    '/enquiry-documents/:id/:name',
    { config: { permission: READ_SALES }, schema: { params: { type: 'object', properties: { id, name: { type: 'string', maxLength: 300 } } } } },
    async (request, reply) => {
      const { rows } = await app.db.query<{ file_name: string; content_type: string; content: Buffer; enquiry_id: number }>('SELECT file_name, content_type, content, enquiry_id::int AS enquiry_id FROM erp.enquiry_document WHERE id = $1', [request.params.id]);
      const d = rows[0];
      if (!d) throw new FlowError(404, 'No such file.');
      await withActor(app.db, actorOf(request, 'Enquiry file opened'), (db) =>
        db.query(
          `INSERT INTO erp.activity_log (user_id, ip, user_agent, table_name, record_id, action, changes, reason) VALUES ($1, $2, $3, 'enquiry_document', $4, 'view', $5, 'Enquiry file opened')`,
          [request.user!.id, request.ip, request.headers['user-agent'] ?? null, String(request.params.id), JSON.stringify({ file_name: { old: d.file_name }, enquiry_id: { old: d.enquiry_id } })],
        ),
      );
      const safeName = d.file_name.replace(/[^A-Za-z0-9._ -]/g, '_');
      const how = d.content_type.includes('spreadsheet') ? 'attachment' : 'inline';
      return reply.header('content-type', d.content_type).header('content-disposition', `${how}; filename="${safeName}"`).send(d.content);
    },
  );

  // ---------- calls, notes and follow-ups (CRM) ----------
  async function activities(where: string, args: unknown[], limit = 100, order = 'a.id DESC') {
    const { rows } = await app.db.query(
      `SELECT a.id::int AS id, a.kind, a.note, a.happened_at AS "happenedAt", to_char(a.follow_up_on, 'YYYY-MM-DD') AS "followUpOn", fu.full_name AS "followUpBy", a.follow_up_by::int AS "followUpById", a.follow_up_done_at AS "doneAt",
              a.enquiry_id::int AS "enquiryId", a.quotation_id::int AS "quotationId", q.number AS quotation, a.customer_id::int AS "customerId", a.prospect_id::int AS "prospectId", ${PARTY}, cu.full_name AS "by",
              coalesce(p.phone, (SELECT ct.mobile FROM erp.contact ct JOIN erp.customer_site cs ON cs.id = ct.customer_site_id WHERE cs.customer_id = c.id AND ct.is_active ORDER BY ct.id LIMIT 1)) AS phone
         FROM erp.crm_activity a LEFT JOIN erp.customer c ON c.id = a.customer_id LEFT JOIN erp.prospect p ON p.id = a.prospect_id JOIN erp.app_user cu ON cu.id = a.created_by
         LEFT JOIN erp.app_user fu ON fu.id = a.follow_up_by LEFT JOIN erp.quotation q ON q.id = a.quotation_id WHERE ${where} ORDER BY ${order} LIMIT ${limit}`,
      args,
    );
    return rows.map((r) => ({ ...r, kindLabel: ACTIVITY_KINDS[r.kind as string] }));
  }
  // "My follow-ups": due today or earlier first, then what is coming. Opening the list raises the Owners' alert on those 2 days late.
  app.get<{ Querystring: { whose?: string; when?: string; pageSize?: number } }>('/follow-ups', { config: { permission: READ_SALES }, schema: { querystring: listQuery } }, async (request) => {
    const today = todayIn(app);
    await app.db.query('SELECT erp.raise_overdue_follow_ups($1::date)', [today]);
    const where = `a.follow_up_on IS NOT NULL AND a.follow_up_done_at IS NULL AND ($1::bigint IS NULL OR a.follow_up_by = $1) AND ($2::date IS NULL OR a.follow_up_on <= $2)`;
    const args = [request.query.whose === 'all' ? null : request.user!.id, request.query.when === 'all' ? null : today];
    const [list, total] = await Promise.all([activities(where, args, 200, 'a.follow_up_on, a.id'), app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.crm_activity a WHERE ${where}`, args)]);
    return { followUps: list, total: total.rows[0]!.n, today };
  });
  app.get<{ Querystring: { customerId?: string; prospectId?: string } }>('/follow-ups/activities', { config: { permission: READ_SALES }, schema: { querystring: listQuery } }, async (request) => {
    const c = idOf(request.query.customerId);
    const p = idOf(request.query.prospectId);
    if ((c === null) === (p === null)) throw new FlowError(400, 'Choose the customer or the prospect.');
    return { activities: await activities(c ? 'a.customer_id = $1' : 'a.prospect_id = $1', [c ?? p]) };
  });
  app.post<{ Body: Record<string, unknown> }>('/follow-ups/activities', { config: { permission: READ_SALES }, schema: { body: anyObject } }, async (request, reply) => {
    const b = request.body;
    const errors: FieldErrors = {};
    const enquiryId = b.enquiryId ? idOf(b.enquiryId) : null;
    const quotationId = b.quotationId ? idOf(b.quotationId) : null;
    let party: { customerId: number | null; prospectId: number | null };
    if (enquiryId || quotationId) {
      const { rows } = await app.db.query<{ customerId: number | null; prospectId: number | null }>(
        quotationId ? 'SELECT customer_id::int AS "customerId", prospect_id::int AS "prospectId" FROM erp.quotation WHERE id = $1' : 'SELECT customer_id::int AS "customerId", prospect_id::int AS "prospectId" FROM erp.enquiry WHERE id = $1', [quotationId ?? enquiryId]);
      if (!rows[0]) throw notFound('enquiry');
      party = rows[0];
    } else party = await checkParty(app, b, errors);
    const kind = String(b.kind ?? 'call');
    if (!['call', 'whatsapp', 'visit', 'note'].includes(kind)) errors.kind = 'Choose call, WhatsApp, visit or note.';
    const note = String(b.note ?? '').trim();
    if (!note || note.length > 2000) errors.note = 'Write what was said (up to 2,000 characters).';
    const on = clean(b.followUpOn) ? isoDate(b.followUpOn) : null;
    if (clean(b.followUpOn) && !on) errors.followUpOn = 'Enter the follow-up date.';
    else if (on && on < todayIn(app)) errors.followUpOn = 'The follow-up date has already passed.';
    const by = on ? await checkSalesperson(app, request, b.followUpById, errors) : null;
    refuse(errors);
    const r = await withActor(app.db, actorOf(request), (db) =>
      db.query<{ id: number }>(
        `INSERT INTO erp.crm_activity (customer_id, prospect_id, enquiry_id, quotation_id, kind, note, follow_up_on, follow_up_by, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9) RETURNING id::int AS id`,
        [party.customerId, party.prospectId, enquiryId, quotationId, kind, note, on, by, request.user!.id],
      ),
    ).catch(rethrowDb);
    return reply.code(201).send({ id: r.rows[0]!.id });
  });
  app.post<{ Params: { id: number } }>('/follow-ups/:id/done', { config: { permission: READ_SALES }, schema: { params: idParams } }, async (request) => {
    const r = await withActor(app.db, actorOf(request), (db) =>
      db.query('UPDATE erp.crm_activity SET follow_up_done_at = now(), follow_up_done_by = $2 WHERE id = $1 AND follow_up_on IS NOT NULL AND follow_up_done_at IS NULL', [request.params.id, request.user!.id]),
    ).catch(rethrowDb);
    if (r.rowCount === 0) throw new FlowError(409, 'This follow-up is already closed.');
    return { ok: true };
  });
}

/** Why it was lost: the reason from the list, a note, and the competitor's rate when known. */
export function checkLost(b: Record<string, unknown>): { reasonId: number; note: string | null; rate: string | null } {
  const errors: FieldErrors = {};
  const reasonId = idOf(b.lostReasonId);
  if (!reasonId) errors.lostReasonId = 'Choose why it was lost.';
  const note = clean(b.note) || null;
  if (note && note.length > 500) errors.note = 'At most 500 characters.';
  const r = parseRupees(b.competitorRate);
  if (r && (!r.ok || r.units === 0n)) errors.competitorRate = !r.ok && r.reason === 'places' ? tooManyDecimals('The competitor’s rate', String(b.competitorRate), 2) : 'The competitor’s rate is an amount in rupees, for example 95.50.';
  refuse(errors);
  return { reasonId: reasonId!, note, rate: r && r.ok ? r.value : null };
}
