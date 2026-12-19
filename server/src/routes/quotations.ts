// Phase 4a1 — the quotation (E01–E09, E11–E13, E15). Draft → Prepared (its number) → Sent → Accepted or Lost; a change
// after sending is a revision with a reason. A low margin never stops it: the Owners get an alert (owner, 12 Oct 2026).
// The steps, the figures and who may take them are in db/schema/026_quotation.sql; the routes check first, in plain words.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { companyId, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { nextDocumentNumber } from '../numbering.js';
import { idOf, isoDate, needReason, notFound, SEND_VIA, VIA_WORDS } from '../purchase/lines.js';
import { quotationPdf, quotationTitle, shareText, type QuoteDocument } from '../sales/pdf.js';
import { groupLines, MARGIN_JSON, readLines, refuseUnsavable, saveQuotationLines, visibleMargins, workOut, type LineRecord, type Margin, type QuoteLine, type Worked } from '../sales/quotation.js';
import { may } from './customers.js';
import { documentHistory } from './requisitions.js';
import { checkAllowance, checkLost, checkParty, checkSalesperson, checkTerms, refuse } from './sales.js';
import { todayIn } from './vendors.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object', maxProperties: 60 };
/** Owners, Accounts and Sales. Whether the Accounts head and Purchase may read quotations is an open question (Q-4a1-1). */
const QUOTE = 'sales.quotation.create';
export const QUOTATION_WORDS: Record<string, string> = { draft: 'Draft', prepared: 'Prepared', sent: 'Sent', accepted: 'Accepted', lost: 'Lost', cancelled: 'Cancelled', expired: 'Expired' };
/** E05: "Expired" is read from the validity date, never stored. */
const shown = (status: string, validUntil: string, today: string) => (status === 'sent' && validUntil < today ? 'expired' : status);

interface Head { id: number; number: string | null; revision: number; status: string; enquiryId: number | null; customerId: number | null; prospectId: number | null; validUntil: string }

export function registerQuotationRoutes(app: FastifyInstance): void {
  const shapeCodes = async () => new Set((await app.db.query<{ code: string }>('SELECT code FROM erp.shape')).rows.map((r) => r.code));

  async function lock(db: pg.PoolClient, quotationId: number): Promise<Head> {
    const { rows } = await db.query<Head>(
      `SELECT id::int AS id, number, revision::int AS revision, status, enquiry_id::int AS "enquiryId", customer_id::int AS "customerId", prospect_id::int AS "prospectId", to_char(valid_until, 'YYYY-MM-DD') AS "validUntil"
         FROM erp.quotation WHERE id = $1 FOR UPDATE`, [quotationId]);
    if (!rows[0]) throw notFound('quotation');
    return rows[0];
  }

  /** The last rate quoted to this customer or prospect for the same grade and shape, on quotations that were sent. */
  async function lastQuoted(customerId: number | null, prospectId: number | null, lines: Pick<QuoteLine, 'lineNo' | 'gradeId' | 'shapeCode'>[], except: number): Promise<Map<number, { rate: string; basis: string; number: string; date: string }>> {
    const wanted = lines.filter((l) => l.gradeId);
    if (!wanted.length || (!customerId && !prospectId)) return new Map();
    const { rows } = await app.db.query(
      `SELECT x.n, t.* FROM unnest($1::int[], $2::bigint[], $3::text[]) x(n, grade, shape)
        CROSS JOIN LATERAL (SELECT l.rate::text AS rate, l.rate_basis AS basis, q.number, to_char(q.sent_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS date
                              FROM erp.quotation_line l JOIN erp.quotation q ON q.id = l.quotation_id
                             WHERE l.grade_id = x.grade AND l.shape_code = x.shape AND l.rate IS NOT NULL AND q.sent_at IS NOT NULL AND q.id <> $6
                               AND (q.customer_id = $4 OR q.prospect_id = $5) ORDER BY q.sent_at DESC, l.id DESC LIMIT 1) t`,
      [wanted.map((l) => l.lineNo), wanted.map((l) => l.gradeId), wanted.map((l) => l.shapeCode), customerId, prospectId, except],
    );
    return new Map(rows.map((r) => [r.n as number, { rate: r.rate, basis: r.basis, number: r.number, date: r.date }]));
  }

  /** The lines with what the screen shows beside them: the problem, the size group, the last quoted rate, cost and margin. */
  async function decorate(request: FastifyRequest, worked: Worked[], margins: Margin[], customerId: number | null, prospectId: number | null, except: number) {
    const lines = worked.map((w) => w.line);
    const groups = groupLines(lines);
    const last = await lastQuoted(customerId, prospectId, lines, except);
    const seen = new Map(visibleMargins(margins, may(request, 'margin.view'), may(request, 'cost.view'))?.map((m) => [m.lineNo, m]));
    return worked.map((w) => ({ ...w.line, problem: w.problem, ...groups.get(w.line.lineNo), lastQuoted: last.get(w.line.lineNo) ?? null, ...(seen.has(w.line.lineNo) ? { margin: seen.get(w.line.lineNo) } : {}) }));
  }

  // ---------- what the form starts with ----------
  app.get('/quotations/choices', { config: { permission: QUOTE } }, async (request) => {
    const [people, processes, settings, lost] = await Promise.all([
      app.db.query(`SELECT id::int AS id, full_name AS name FROM erp.app_user WHERE is_active AND erp.user_may(id, 'sales.enquiry.create') ORDER BY full_name`),
      app.db.query(`SELECT id::int AS id, name, rate_basis AS "rateBasis", sell_rate::text AS "sellRate", face_rule AS "faceRule" FROM erp.mg_process WHERE is_active ORDER BY lower(name)`),
      app.db.query<{ validUntil: string; mgShapes: string[] }>(`SELECT to_char($1::date + validity_days, 'YYYY-MM-DD') AS "validUntil", mg_shapes AS "mgShapes" FROM erp.sales_settings ORDER BY company_id LIMIT 1`, [todayIn(app)]),
      app.db.query(`SELECT id::int AS id, name FROM erp.list_entry WHERE list = 'lost_reason' AND is_active ORDER BY sort_order, lower(name)`),
    ]);
    return { today: todayIn(app), me: request.user!.id, salespeople: people.rows, processes: processes.rows, lostReasons: lost.rows, ...settings.rows[0]! };
  });

  // E11, QM-ALLOW: what a new quotation to this party starts with: the customer's own, else the company's. The allowance is shown, not copied.
  app.get<{ Querystring: { customerId?: string } }>('/quotations/defaults', { config: { permission: QUOTE }, schema: { querystring: { type: 'object', additionalProperties: true } } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT coalesce(c.payment_terms, s.payment_terms) AS "paymentTerms", coalesce(c.delivery_terms, s.delivery_terms) AS "deliveryTerms", coalesce(c.freight_terms, s.freight_terms) AS "freightTerms",
              coalesce(c.other_terms, s.other_terms) AS "otherTerms", trim_scale(coalesce(c.allow_width_mm, s.allow_width_mm))::text AS "allowWidthMm",
              trim_scale(coalesce(c.allow_length_mm, s.allow_length_mm))::text AS "allowLengthMm", trim_scale(coalesce(c.allow_thick_mm, s.allow_thick_mm))::text AS "allowThickMm"
         FROM erp.sales_settings s LEFT JOIN erp.customer_sales_terms c ON c.customer_id = $1 ORDER BY s.company_id LIMIT 1`,
      [idOf(request.query.customerId)],
    );
    return rows[0];
  });

  // ---------- the live preview ----------
  app.post<{ Body: Record<string, unknown> }>('/quotations/preview', { config: { permission: QUOTE }, schema: { body: anyObject } }, async (request) => {
    const { lines, errors } = readLines(request.body.lines);
    const head: FieldErrors = {};
    const [aw, al, at] = checkAllowance(request.body, head);
    const shapes = await shapeCodes();
    const ready = lines.filter((l) => shapes.has(l.shape_code));
    const customerId = request.body.customerId ? idOf(request.body.customerId) : null;
    const prospectId = request.body.prospectId ? idOf(request.body.prospectId) : null;
    const { rows } = await app.db.query<{ company: number; inter: boolean | null; export: boolean }>(
      `SELECT k.id AS company, coalesce(c.state_code, p.state_code) <> k.state_code AS inter, coalesce(c.is_overseas, false) AS export
         FROM (SELECT id, state_code FROM erp.company ORDER BY id LIMIT 1) k LEFT JOIN erp.customer c ON c.id = $1 LEFT JOIN erp.prospect p ON p.id = $2`, [customerId, prospectId]);
    const p = rows[0]!;
    const header = { company_id: p.company, enquiry_id: request.body.enquiryId ? idOf(request.body.enquiryId) : null, customer_id: customerId, prospect_id: prospectId, quote_date: isoDate(request.body.quoteDate) ?? todayIn(app), is_export: p.export, inter_state: p.inter, allow_width_mm: aw, allow_length_mm: al, allow_thick_mm: at };
    const out = await workOut(app.db, header, ready);
    return { lines: await decorate(request, out.lines, out.margins, customerId, prospectId, idOf(request.body.id) ?? 0), totals: out.totals, interState: p.inter, isExport: p.export, errors: { ...errors, ...head } };
  });

  // ---------- list ----------
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; status?: string; mine?: string; customerId?: string; prospectId?: string; from?: string; to?: string; page?: number; pageSize?: number } }>(
      all ? '/quotations/export.xlsx' : '/quotations',
      { config: { permission: QUOTE }, schema: { querystring: { type: 'object', additionalProperties: true } } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const today = todayIn(app);
        const status = QUOTATION_WORDS[request.query.status ?? ''] ? request.query.status! : null;
        const where = `($1 = '' OR q.number ILIKE $2 OR c.legal_name ILIKE $2 OR p.name ILIKE $2 OR q.customer_po_ref ILIKE $2 OR EXISTS (SELECT 1 FROM erp.quotation_line l JOIN erp.grade g ON g.id = l.grade_id WHERE l.quotation_id = q.id AND g.code ILIKE $2))
                       AND ($3::text IS NULL OR ($3 = 'expired' AND q.status = 'sent' AND q.valid_until < $4::date) OR ($3 = 'sent' AND q.status = 'sent' AND q.valid_until >= $4::date) OR ($3 NOT IN ('sent', 'expired') AND q.status = $3))
                       AND ($5::bigint IS NULL OR q.salesperson_id = $5) AND ($6::date IS NULL OR q.quote_date >= $6) AND ($7::date IS NULL OR q.quote_date <= $7) AND ($8::bigint IS NULL OR q.customer_id = $8) AND ($9::bigint IS NULL OR q.prospect_id = $9)`;
        const args = [q, likePattern(q), status, today, request.query.mine === 'yes' ? request.user!.id : null, isoDate(request.query.from), isoDate(request.query.to), idOf(request.query.customerId), idOf(request.query.prospectId)];
        const from = 'erp.quotation q LEFT JOIN erp.customer c ON c.id = q.customer_id LEFT JOIN erp.prospect p ON p.id = q.prospect_id JOIN erp.app_user u ON u.id = q.salesperson_id';
        const [list, total] = await Promise.all([
          app.db.query(
            `SELECT q.id::int AS id, q.number, q.revision::int AS revision, q.status, coalesce(c.legal_name, p.name) AS party, CASE WHEN c.id IS NULL THEN 'prospect' ELSE 'customer' END AS "partyKind", u.full_name AS salesperson,
                    to_char(q.quote_date, 'YYYY-MM-DD') AS date, to_char(q.valid_until, 'YYYY-MM-DD') AS "validUntil", t.j->>'weightKg' AS "weightKg", t.j->>'subTotal' AS "subTotal", t.j->>'grandTotal' AS "grandTotal"
               FROM ${from} CROSS JOIN LATERAL (SELECT erp.quotation_totals_json(erp.quotation_lines_of(q.id), q.inter_state) AS j) t WHERE ${where} ORDER BY q.id DESC LIMIT $10 OFFSET $11`,
            [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize],
          ),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${from} WHERE ${where}`, args),
        ]);
        const rows = list.rows.map((r) => {
          const s = shown(r.status as string, r.validUntil as string, today);
          return { ...r, title: quotationTitle(r as { number: string | null; revision: number }), shownStatus: s, statusLabel: QUOTATION_WORDS[s] };
        });
        if (all)
          return sendWorkbook(reply, 'quotations.xlsx', 'Quotations', [['Quotation', 'title'], ['Date', 'date'], ['Customer or prospect', 'party'], ['Type', 'partyKind'], ['Status', 'statusLabel'], ['Valid until', 'validUntil'], ['Salesperson', 'salesperson'], ['Kg', 'weightKg'], ['Before GST', 'subTotal'], ['Total', 'grandTotal']], rows);
        return { quotations: rows, total: total.rows[0]!.n, page, pageSize, may: { create: true } };
      },
    );
  }

  // ---------- one quotation ----------
  async function document(quotationId: number): Promise<QuoteDocument> {
    const { rows } = await app.db.query<{ d: QuoteDocument | null }>('SELECT erp.quotation_document($1) AS d', [quotationId]);
    if (!rows[0]?.d) throw notFound('quotation');
    return rows[0].d;
  }
  app.get<{ Params: { id: number } }>('/quotations/:id', { config: { permission: QUOTE }, schema: { params: idParams } }, async (request) => {
    const today = todayIn(app);
    const [doc, head, probs, margins, revisions] = await Promise.all([
      document(request.params.id),
      app.db.query(
        `SELECT q.customer_id::int AS "customerId", q.prospect_id::int AS "prospectId", q.enquiry_id::int AS "enquiryId", (SELECT o.id::int FROM erp.sales_order o WHERE o.quotation_id = q.id AND o.status <> 'cancelled') AS "orderId", q.salesperson_id::int AS "salespersonId", trim_scale(q.allow_width_mm)::text AS "allowWidthMm",
                trim_scale(q.allow_length_mm)::text AS "allowLengthMm", trim_scale(q.allow_thick_mm)::text AS "allowThickMm", q.internal_note AS "internalNote", su.full_name AS "sentBy", wu.full_name AS "wordsAllowedBy",
                q.words_allowed_reason AS "wordsAllowedReason", to_char(q.accepted_on, 'YYYY-MM-DD') AS "acceptedOn", q.accepted_by_name AS "acceptedByName", q.customer_po_ref AS "customerPoRef", lr.name AS "lostReason",
                q.competitor_rate::text AS "competitorRate", q.status_reason AS "statusReason", cu.full_name AS "createdBy"
           FROM erp.quotation q JOIN erp.app_user cu ON cu.id = q.created_by LEFT JOIN erp.app_user su ON su.id = q.sent_by LEFT JOIN erp.app_user wu ON wu.id = q.words_allowed_by LEFT JOIN erp.list_entry lr ON lr.id = q.lost_reason_id
          WHERE q.id = $1`, [request.params.id]),
      app.db.query<{ problems: string[]; words: string[]; lines: { n: number; p: Worked['problem'] }[] }>(
        `SELECT erp.quotation_problems($1) AS problems, erp.quotation_confidential($1) AS words,
                (SELECT jsonb_agg(jsonb_build_object('n', l.line_no, 'p', erp.quotation_line_problem(l, q)) ORDER BY l.line_no) FROM erp.quotation_line l JOIN erp.quotation q ON q.id = l.quotation_id WHERE q.id = $1) AS lines`, [request.params.id]),
      app.db.query<{ m: Margin[] | null }>(`SELECT jsonb_agg(${MARGIN_JSON} ORDER BY m.line_no) AS m FROM erp.quotation q CROSS JOIN LATERAL erp.quotation_margins(erp.quotation_lines_of(q.id), q.company_id) m WHERE q.id = $1`, [request.params.id]),
      app.db.query(`SELECT r.revision::int AS revision, r.reason, r.created_at AS at, u.full_name AS "by", r.snapshot->'totals'->>'grandTotal' AS "grandTotal" FROM erp.quotation_revision r LEFT JOIN erp.app_user u ON u.id = r.created_by WHERE r.quotation_id = $1 ORDER BY r.revision DESC`, [request.params.id]),
    ]);
    const h = head.rows[0]!;
    const q = doc.quotation;
    const s = shown(q.status, q.validUntil, today);
    const problemOf = new Map((probs.rows[0]!.lines ?? []).map((x) => [x.n, x.p]));
    const open = q.status === 'draft' || q.status === 'prepared';
    return {
      quotation: { ...q, ...h, title: quotationTitle(q), shownStatus: s, statusLabel: QUOTATION_WORDS[s], sentViaLabel: q.sentVia ? VIA_WORDS[q.sentVia] : null },
      party: doc.party,
      lines: await decorate(request, doc.lines.map((line) => ({ line, problem: open ? (problemOf.get(line.lineNo) ?? null) : null })), margins.rows[0]!.m ?? [], h.customerId, h.prospectId, request.params.id),
      totals: doc.totals,
      problems: open ? probs.rows[0]!.problems : [],
      confidentialWords: open ? probs.rows[0]!.words : [],
      revisions: revisions.rows,
      may: { edit: open, prepare: q.status === 'draft', send: q.status === 'prepared', revise: q.status === 'sent', accept: q.status === 'sent', lost: q.status === 'prepared' || q.status === 'sent', cancel: q.status === 'draft', allowWords: open && request.user!.isOwner, order: q.status === 'accepted' && !h.orderId && may(request, 'sales.order.create') },
    };
  });
  app.get<{ Params: { id: number } }>('/quotations/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({ entries: await documentHistory(app, 'quotation', request.params.id) }));
  app.get<{ Params: { id: number; revision: number } }>(
    '/quotations/:id/revisions/:revision',
    { config: { permission: QUOTE }, schema: { params: { type: 'object', properties: { id, revision: { type: 'integer', minimum: 0, maximum: 10000 } } } } },
    async (request) => {
      const { rows } = await app.db.query<{ snapshot: QuoteDocument; reason: string }>('SELECT snapshot, reason FROM erp.quotation_revision WHERE quotation_id = $1 AND revision = $2', [request.params.id, request.params.revision]);
      if (!rows[0]) throw notFound('earlier version');
      return { ...rows[0].snapshot, reason: rows[0].reason, title: quotationTitle(rows[0].snapshot.quotation) };
    },
  );
  async function checkWords(quotationId: number): Promise<void> {
    const { rows } = await app.db.query<{ words: string[]; allowed: boolean }>('SELECT erp.quotation_confidential(id) AS words, words_allowed_by IS NOT NULL AS allowed FROM erp.quotation WHERE id = $1', [quotationId]);
    if (rows[0]!.words.length && !rows[0]!.allowed) throw new FlowError(409, `The quotation contains confidential words (${rows[0]!.words.join(', ')}): take them out, or an Owner allows them with a reason (E13).`);
  }
  // E13: a PDF with a confidential word is not made until it is taken out, or an Owner allows it.
  app.get<{ Params: { id: number }; Querystring: { revision?: string } }>('/quotations/:id/quotation.pdf', { config: { permission: QUOTE }, schema: { params: idParams, querystring: { type: 'object', additionalProperties: true } } }, async (request, reply) => {
    let doc = await document(request.params.id);
    if (request.query.revision !== undefined && /^\d{1,4}$/.test(request.query.revision) && Number(request.query.revision) !== doc.quotation.revision) {
      const { rows } = await app.db.query<{ snapshot: QuoteDocument }>('SELECT snapshot FROM erp.quotation_revision WHERE quotation_id = $1 AND revision = $2', [request.params.id, request.query.revision]);
      if (!rows[0]) throw notFound('earlier version');
      doc = rows[0].snapshot;
    } else {
      await checkWords(request.params.id);
    }
    const name = `${quotationTitle(doc.quotation).replaceAll('/', '-')}${doc.quotation.number ? '' : `-${request.params.id}`}.pdf`;
    return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${name}"`).send(await quotationPdf(doc));
  });

  // "Share on WhatsApp" (owner, 13 Nov 2026): a short text to paste, with the same confidential-word check as the PDF (E13).
  app.get<{ Params: { id: number } }>('/quotations/:id/share-text', { config: { permission: QUOTE }, schema: { params: idParams } }, async (request) => {
    const d = await document(request.params.id);
    if (!d.quotation.number) throw new FlowError(409, 'Prepare the quotation first: it gets its number (E04).');
    await checkWords(request.params.id);
    return { text: shareText(d) };
  });
  // The makes used earlier for this grade: a suggestion, never a fixed list (E10).
  app.get<{ Querystring: { gradeId?: string } }>('/quotations/makes', { config: { permission: 'any:sales.quotation.create|sales.rfq.create' }, schema: { querystring: { type: 'object', additionalProperties: true } } }, async (request) => {
    const { rows } = await app.db.query<{ make: string }>(
      `SELECT min(make) AS make FROM (SELECT make FROM erp.quotation_line WHERE grade_id = $1 UNION ALL SELECT o->>'make' FROM erp.quotation_line l CROSS JOIN LATERAL jsonb_array_elements(l.options) o WHERE l.grade_id = $1
         UNION ALL SELECT r.make FROM erp.rfq_reply r JOIN erp.rfq_line l ON l.id = r.rfq_line_id WHERE l.grade_id = $1) x WHERE make IS NOT NULL GROUP BY lower(make) ORDER BY count(*) DESC, lower(min(make)) LIMIT 30`, [idOf(request.query.gradeId)]);
    return { makes: rows.map((r) => r.make) };
  });

  // ---------- make and change ----------
  async function checkHeader(request: FastifyRequest, b: Record<string, unknown>) {
    const errors: FieldErrors = {};
    const party = await checkParty(app, b, errors);
    const salesperson = await checkSalesperson(app, request, b.salespersonId, errors);
    const quoteDate = b.quoteDate ? isoDate(b.quoteDate) : todayIn(app);
    if (!quoteDate) errors.quoteDate = 'Enter the quotation date.';
    const validUntil = isoDate(b.validUntil);
    if (!validUntil) errors.validUntil = 'Enter the date until which the quotation is valid (E05).';
    else if (quoteDate && validUntil < quoteDate) errors.validUntil = 'The validity date is before the quotation date.';
    const allow = checkAllowance(b, errors);
    const terms = checkTerms(b, errors);
    const internal = String(b.internalNote ?? '').trim() || null;
    if (internal && internal.length > 1000) errors.internalNote = 'At most 1,000 characters.';
    const enquiryId = b.enquiryId ? idOf(b.enquiryId) : null;
    return { errors, values: [party.customerId, party.prospectId, salesperson, quoteDate, validUntil, ...allow, ...terms, b.printRoughSize === true, internal, enquiryId] };
  }
  async function readAll(request: FastifyRequest): Promise<{ values: unknown[]; lines: LineRecord[] }> {
    const head = await checkHeader(request, request.body as Record<string, unknown>);
    const { lines, errors } = readLines((request.body as Record<string, unknown>).lines);
    refuseUnsavable(lines, { ...head.errors, ...errors }, await shapeCodes());
    return { values: head.values, lines };
  }
  const HEAD_COLUMNS = ['customer_id', 'prospect_id', 'salesperson_id', 'quote_date', 'valid_until', 'allow_width_mm', 'allow_length_mm', 'allow_thick_mm', 'payment_terms', 'delivery_terms', 'freight_terms', 'other_terms', 'print_rough_size', 'internal_note', 'enquiry_id'];

  app.post<{ Body: Record<string, unknown> }>('/quotations', { config: { permission: QUOTE }, schema: { body: anyObject } }, async (request, reply) => {
    const { values, lines } = await readAll(request);
    const newId = await withActor(app.db, actorOf(request), async (db) => {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO erp.quotation (${HEAD_COLUMNS.join(', ')}, company_id, created_by) VALUES (${HEAD_COLUMNS.map((_, i) => `$${i + 1}`).join(', ')}, $${values.length + 1}, $${values.length + 2}) RETURNING id::int AS id`,
        [...values, await companyId(db), request.user!.id],
      );
      await saveQuotationLines(db, rows[0]!.id, lines);
      return rows[0]!.id;
    }).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/quotations/:id', { config: { permission: QUOTE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const { values, lines } = await readAll(request);
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status === 'sent') throw new FlowError(409, 'This quotation is sent: make a revision, with the reason (E06).');
      if (cur.status !== 'draft' && cur.status !== 'prepared') throw new FlowError(409, `This quotation is ${QUOTATION_WORDS[cur.status]!.toLowerCase()}: it never changes.`);
      if (cur.revision > 0 && (cur.customerId !== values[0] || cur.prospectId !== values[1])) throw new FlowError(409, 'A revision stays with the same customer. For another customer, make a new quotation.');
      await db.query(`UPDATE erp.quotation SET ${HEAD_COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [request.params.id, ...values]);
      await saveQuotationLines(db, request.params.id, lines);
      // A quotation that has its number stays complete: what it lacks is said now, not when it is sent.
      if (cur.status === 'prepared') {
        const p = await db.query<{ p: string[] }>('SELECT erp.quotation_problems($1) AS p', [request.params.id]);
        if (p.rows[0]!.p.length) throw new FlowError(409, p.rows[0]!.p.join(' '));
      }
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- the steps ----------
  app.post<{ Params: { id: number } }>('/quotations/:id/prepare', { config: { permission: QUOTE }, schema: { params: idParams } }, async (request) => {
    const number = await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft is prepared.');
      const p = await db.query<{ p: string[] }>('SELECT erp.quotation_problems($1) AS p', [request.params.id]);
      if (p.rows[0]!.p.length) throw new FlowError(409, p.rows[0]!.p.join(' '));
      const n = await nextDocumentNumber(db, 'quotation', 'quotation', todayIn(app), request.user!.id);
      await db.query(`UPDATE erp.quotation SET status = 'prepared', number = $2, document_number_id = $3, prepared_at = now() WHERE id = $1`, [request.params.id, n.formatted, n.id]);
      return n.formatted;
    }).catch(rethrowDb);
    return { number };
  });

  app.post<{ Params: { id: number }; Body: { via?: string; to?: string } }>('/quotations/:id/send', { config: { permission: QUOTE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const via = String(request.body.via ?? '');
    const to = clean(request.body.to);
    const errors: FieldErrors = {};
    if (!(SEND_VIA as readonly string[]).includes(via)) errors.via = 'Choose how it was sent.';
    if (!to || to.length > 200) errors.to = 'Write to whom it was sent: a name, number or email.';
    refuse(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'prepared') throw new FlowError(409, cur.status === 'draft' ? 'Prepare the quotation first: it gets its number (E04).' : 'Only a prepared quotation is sent.');
      await db.query(`UPDATE erp.quotation SET status = 'sent', sent_at = now(), sent_by = $2, sent_via = $3, sent_to = $4 WHERE id = $1`, [request.params.id, request.user!.id, via, to]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/quotations/:id/revise', { config: { permission: QUOTE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'the revision');
    const revision = await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'sent') throw new FlowError(409, 'Only a sent quotation is revised; a draft or prepared one is simply changed (E06).');
      await db.query(`INSERT INTO erp.quotation_revision (quotation_id, revision, snapshot, reason, created_by) VALUES ($1, $2, '{}', $3, $4)`, [cur.id, cur.revision, reason, request.user!.id]);
      await db.query(`UPDATE erp.quotation SET status = 'prepared', revision = revision + 1 WHERE id = $1`, [cur.id]);
      return cur.revision + 1;
    }).catch(rethrowDb);
    return { revision };
  });

  app.post<{ Params: { id: number }; Body: { on?: string; byName?: string; poRef?: string; makes?: Record<string, unknown> } }>('/quotations/:id/accept', { config: { permission: QUOTE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const errors: FieldErrors = {};
    const on = request.body.on ? isoDate(request.body.on) : todayIn(app);
    if (!on || on > todayIn(app)) errors.on = 'Enter the date it was accepted, not later than today.';
    const byName = clean(request.body.byName);
    if (!byName || byName.length > 200) errors.byName = 'Write who accepted it at the customer.';
    const ref = clean(request.body.poRef) || null;
    if (ref && ref.length > 100) errors.poRef = 'At most 100 characters.';
    // E10: the make the customer took, for each line offered in several.
    const makes: Record<string, number> = {};
    for (const [line, n] of Object.entries(request.body.makes ?? {})) {
      if (/^\d{1,3}$/.test(line) && [1, 2, 3].includes(Number(n))) makes[line] = Number(n);
      else errors.makes = 'Choose the make the customer took (E10).';
    }
    refuse(errors);
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'sent') throw new FlowError(409, 'Only a sent quotation is accepted.');
      await db.query(`UPDATE erp.quotation SET status = 'accepted', accepted_on = $2::date, accepted_by_name = $3, customer_po_ref = $4, accepted_makes = $5 WHERE id = $1`, [cur.id, on, byName, ref, JSON.stringify(makes)]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: Record<string, unknown> }>('/quotations/:id/lost', { config: { permission: QUOTE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const lost = checkLost(request.body);
    await withActor(app.db, actorOf(request, lost.note), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'prepared' && cur.status !== 'sent') throw new FlowError(409, cur.status === 'draft' ? 'A draft that is not wanted is cancelled, with a reason.' : 'Only an open quotation is marked lost.');
      await db.query(`UPDATE erp.quotation SET status = 'lost', lost_reason_id = $2, competitor_rate = $3::numeric, status_reason = $4 WHERE id = $1`, [cur.id, lost.reasonId, lost.rate, lost.note]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/quotations/:id/cancel', { config: { permission: QUOTE }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'cancelling the draft');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'draft') throw new FlowError(409, 'Only a draft is cancelled; a quotation with its number is marked lost instead.');
      await db.query(`UPDATE erp.quotation SET status = 'cancelled', status_reason = $2 WHERE id = $1`, [cur.id, reason]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  // E13: an Owner lets the confidential words of this version through, with the reason. Any later change asks again.
  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/quotations/:id/allow-words', { config: { permission: 'margin.view' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    if (!request.user!.isOwner) throw new FlowError(403, 'Only an Owner may let a confidential word through (E13).');
    const reason = needReason(request.body.reason, 'letting these words through');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const cur = await lock(db, request.params.id);
      if (cur.status !== 'draft' && cur.status !== 'prepared') throw new FlowError(409, 'The words are allowed before the quotation is sent.');
      await db.query('UPDATE erp.quotation SET words_allowed_by = $2, words_allowed_reason = $3 WHERE id = $1', [cur.id, request.user!.id, reason]);
    }).catch(rethrowDb);
    return { ok: true };
  });
}
