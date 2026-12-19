// Phase 4a2 — the enquiry reader, the pipeline board, silent customers, the Ads spend and the sales reports.
// Margin columns only for margin.view (Owners); vendor rates only with cost.view (docs/security/role_permissions.md).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { parseRupees } from '../decimal.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { idOf, isoDate } from '../purchase/lines.js';
import { REPORT_FORMATS, sendReport, type Report, type ReportColumn } from '../reports/report.js';
import { contactsIn, readEnquiry, textOfDocument } from '../sales/reader.js';
import { may } from './customers.js';
import { ENQUIRY_WORDS, READ_SALES, refuse } from './sales.js';
import { todayIn } from './vendors.js';

const anyObject = { type: 'object', maxProperties: 60 };
const listQuery = { type: 'object', additionalProperties: true };
const MAX_DOC = 5 * 1024 * 1024;
interface Period { from: string; to: string }
type Maker = (p: Period, request: FastifyRequest, query: Record<string, string | undefined>) => Promise<Report>;

/** Exact decimal text: a share in %, one decimal, worked out in whole numbers. */
export function percent(part: number, whole: number): string | null {
  if (!whole) return null;
  const tenths = (2000n * BigInt(part) + BigInt(whole)) / (2n * BigInt(whole));
  return `${tenths / 10n}.${tenths % 10n}`;
}

export function registerSalesReportRoutes(app: FastifyInstance): void {
  // ---------- the reader (no AI; local rules) ----------
  app.post<{ Body: { text?: string; fileBase64?: string } }>(
    '/enquiries/read',
    { bodyLimit: 7 * 1024 * 1024, config: { permission: 'any:sales.enquiry.create|sales.quotation.create|sales.rfq.create' }, schema: { body: anyObject } },
    async (request) => {
      let text = String(request.body.text ?? '');
      let message: string | undefined;
      if (request.body.fileBase64) {
        const bytes = Buffer.from(String(request.body.fileBase64), 'base64');
        if (bytes.length === 0 || bytes.length > MAX_DOC) throw new FlowError(422, 'The file is empty or larger than 5 MB.');
        const read = await textOfDocument(bytes).catch(() => ({ text: '', message: 'This file cannot be opened: is it a real .xlsx or .pdf?' }));
        text = read.text;
        message = read.message;
      }
      if (text.length > 50_000) throw new FlowError(422, 'At most 50,000 characters at a time.');
      const [grades, makes, settings] = await Promise.all([
        app.db.query<{ id: number; code: string; spelling: string }>(
          `SELECT g.id::int AS id, g.code, s.spelling FROM erp.grade g CROSS JOIN LATERAL (SELECT g.code AS spelling UNION SELECT a.alias FROM erp.grade_alias a WHERE a.grade_id = g.id UNION SELECT g.din_number WHERE g.din_number IS NOT NULL) s WHERE g.is_active AND length(btrim(s.spelling)) > 1`),
        app.db.query<{ make: string }>(`SELECT min(make) AS make FROM erp.quotation_line WHERE make IS NOT NULL GROUP BY lower(make)`),
        app.db.query<{ shapes: string[] }>('SELECT mg_shapes AS shapes FROM erp.sales_settings ORDER BY company_id LIMIT 1'),
      ]);
      const out = readEnquiry(text, { grades: grades.rows, makes: makes.rows.map((m) => m.make), mgShapes: settings.rows[0]?.shapes ?? [] });
      const c = contactsIn(text);
      // The sender, when exactly one customer or prospect has this number or address.
      const party = may(request, 'sales.enquiry.create') || may(request, 'sales.quotation.create')
        ? (await app.db.query(
            `SELECT DISTINCT * FROM (
               SELECT 'customer' AS kind, cu.id::int AS id, cu.legal_name AS name FROM erp.contact k JOIN erp.customer_site cs ON cs.id = k.customer_site_id JOIN erp.customer cu ON cu.id = cs.customer_id
                WHERE cu.status = 'active' AND (k.mobile = ANY($1) OR k.whatsapp = ANY($1) OR lower(k.email::text) = ANY($2))
               UNION ALL SELECT 'prospect', p.id::int, p.name FROM erp.prospect p WHERE p.customer_id IS NULL AND (right(regexp_replace(p.phone, '\\D', '', 'g'), 10) = ANY($1) OR lower(p.email) = ANY($2))) x LIMIT 2`, [c.mobiles, c.emails])).rows
        : [];
      return { ...out, text, message: message ?? (out.lines.length === 0 ? 'No line was read: type the lines by hand.' : null), party: party.length === 1 ? party[0] : null };
    },
  );

  // ---------- the pipeline board ----------
  app.get<{ Querystring: { mine?: string } }>('/enquiries/pipeline', { config: { permission: READ_SALES }, schema: { querystring: listQuery } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT e.id::int AS id, e.status, coalesce(c.legal_name, p.name) AS party, left(e.items, 160) AS items, u.full_name AS salesperson, to_char(e.received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS received,
              q.id::int AS "quotationId", q.number, q.revision::int AS revision, q.status AS "quotationStatus", q.total AS value, to_char(f.on, 'YYYY-MM-DD') AS "followUpOn", f.on < $2::date AS "followUpLate", lr.name AS "lostReason"
         FROM erp.enquiry e LEFT JOIN erp.customer c ON c.id = e.customer_id LEFT JOIN erp.prospect p ON p.id = e.prospect_id JOIN erp.app_user u ON u.id = e.salesperson_id LEFT JOIN erp.list_entry lr ON lr.id = e.lost_reason_id
         LEFT JOIN LATERAL (SELECT x.id, x.number, x.revision, x.status, erp.quotation_totals_json(erp.quotation_lines_of(x.id), x.inter_state)->>'subTotal' AS total FROM erp.quotation x WHERE x.enquiry_id = e.id AND x.status <> 'cancelled' ORDER BY x.id DESC LIMIT 1) q ON true
         LEFT JOIN LATERAL (SELECT min(a.follow_up_on) AS on FROM erp.crm_activity a WHERE a.follow_up_done_at IS NULL AND (a.enquiry_id = e.id OR a.quotation_id = q.id)) f ON true
        WHERE ($1::bigint IS NULL OR e.salesperson_id = $1) AND (e.status NOT IN ('won', 'lost') OR e.closed_at > $2::date - 30) ORDER BY f.on NULLS LAST, e.id DESC LIMIT 600`,
      [request.query.mine === 'yes' ? request.user!.id : null, todayIn(app)],
    );
    return { columns: Object.entries(ENQUIRY_WORDS).map(([key, label]) => ({ key, label, cards: rows.filter((r) => r.status === key) })) };
  });

  // ---------- customers gone quiet ----------
  app.get<{ Querystring: { whose?: string } }>('/follow-ups/silent', { config: { permission: READ_SALES }, schema: { querystring: listQuery } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT s.customer_id::int AS id, c.legal_name AS name, c.code, to_char(s.last_contact, 'YYYY-MM-DD') AS "lastContact", $1::date - s.last_contact AS days, u.full_name AS salesperson
         FROM erp.silent_customers($1) s JOIN erp.customer c ON c.id = s.customer_id LEFT JOIN erp.app_user u ON u.id = s.salesperson_id WHERE ($2::bigint IS NULL OR s.salesperson_id = $2 OR s.salesperson_id IS NULL) ORDER BY s.last_contact, c.legal_name`,
      [todayIn(app), request.query.whose === 'all' ? null : request.user!.id]);
    const d = await app.db.query<{ days: number }>('SELECT min(silent_days)::int AS days FROM erp.sales_settings');
    return { customers: rows, total: rows.length, days: d.rows[0]!.days };
  });

  // ---------- the Ads spend (the Owner enters it) ----------
  app.get('/sales/ads-spend', { config: { permission: 'margin.view' } }, async () => ({
    spend: (await app.db.query(`SELECT a.source_id::int AS "sourceId", s.name AS source, to_char(a.month, 'YYYY-MM') AS month, a.amount::text AS amount FROM erp.ads_spend a JOIN erp.list_entry s ON s.id = a.source_id ORDER BY a.month DESC, s.name`)).rows,
    sources: (await app.db.query(`SELECT id::int AS id, name FROM erp.list_entry WHERE list = 'enquiry_source' AND is_active ORDER BY sort_order, lower(name)`)).rows,
  }));
  app.put<{ Body: { sourceId?: unknown; month?: string; amount?: unknown } }>('/sales/ads-spend', { config: { permission: 'sales.settings.edit' }, schema: { body: anyObject } }, async (request) => {
    const errors: Record<string, string> = {};
    const month = isoDate(`${String(request.body.month ?? '')}-01`);
    if (!month) errors.month = 'Choose the month.';
    const source = idOf(request.body.sourceId);
    if (!source) errors.sourceId = 'Choose the source, for example Google Ads.';
    const a = parseRupees(request.body.amount);
    if (!a?.ok) errors.amount = 'Enter the amount spent in rupees, for example 15000.';
    refuse(errors);
    await withActor(app.db, actorOf(request), async (db) =>
      db.query(`INSERT INTO erp.ads_spend (company_id, source_id, month, amount, updated_by) VALUES ($1, $2, $3, $4::numeric, $5) ON CONFLICT (company_id, source_id, month) DO UPDATE SET amount = excluded.amount, updated_by = excluded.updated_by`,
        [await companyId(db), source, month, a?.ok ? a.value : null, request.user!.id]),
    ).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- the reports ----------
  // Every enquiry of the period with the last quotation made from it, and quotations made without an enquiry.
  const DEALS = `deals AS MATERIALIZED (
      SELECT e.id AS enquiry, e.received_at, e.source_id, coalesce(q.customer_id, e.customer_id) AS customer, coalesce(q.prospect_id, e.prospect_id) AS prospect, coalesce(q.salesperson_id, e.salesperson_id) AS person, q.id AS quotation, q.status,
             q.sent_at, e.status AS enquiry_status, coalesce(q.lost_reason_id, e.lost_reason_id) AS lost_reason, coalesce(q.competitor_rate, e.competitor_rate) AS competitor
        FROM erp.enquiry e LEFT JOIN LATERAL (SELECT * FROM erp.quotation x WHERE x.enquiry_id = e.id AND x.status <> 'cancelled' ORDER BY x.id DESC LIMIT 1) q ON true
       WHERE (e.received_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2
      UNION ALL
      SELECT NULL, NULL, NULL, q.customer_id, q.prospect_id, q.salesperson_id, q.id, q.status, q.sent_at, NULL, q.lost_reason_id, q.competitor_rate FROM erp.quotation q WHERE q.enquiry_id IS NULL AND q.status <> 'cancelled' AND q.quote_date BETWEEN $1 AND $2),
    valued AS MATERIALIZED (SELECT d.*, d.sent_at IS NOT NULL AS quoted, coalesce(d.status = 'accepted', false) AS won, coalesce(d.status = 'lost', d.enquiry_status = 'lost', false) AS lost,
                                   CASE WHEN d.sent_at IS NOT NULL THEN (erp.quotation_totals(erp.quotation_lines_of(d.quotation), false)).sub_total END AS value FROM deals d)`;
  const COUNTS = `count(enquiry)::int AS enquiries, count(*) FILTER (WHERE quoted)::int AS quoted, count(*) FILTER (WHERE won)::int AS won, count(*) FILTER (WHERE lost)::int AS lost,
                  coalesce(sum(value) FILTER (WHERE quoted), 0)::text AS "quotedValue", coalesce(sum(value) FILTER (WHERE won), 0)::text AS "wonValue"`;
  const COUNT_COLUMNS: ReportColumn[] = [{ key: 'enquiries', label: 'Enquiries', kind: 'number' }, { key: 'quoted', label: 'Quoted', kind: 'number' }, { key: 'won', label: 'Accepted', kind: 'number' }, { key: 'lost', label: 'Lost', kind: 'number' },
    { key: 'rate', label: 'Accepted of quoted', kind: 'percent' }, { key: 'quotedValue', label: 'Quoted, before GST', kind: 'rupees' }, { key: 'wonValue', label: 'Accepted, before GST', kind: 'rupees' }];
  const BY: Record<string, [label: string, join: string, name: string]> = {
    salesperson: ['Salesperson', 'JOIN erp.app_user n ON n.id = v.person', 'n.full_name'],
    customer: ['Customer or prospect', 'LEFT JOIN erp.customer n ON n.id = v.customer LEFT JOIN erp.prospect m ON m.id = v.prospect', 'coalesce(n.legal_name, m.name)'],
    source: ['Source', 'LEFT JOIN erp.list_entry n ON n.id = v.source_id', `coalesce(n.name, 'Without an enquiry')`],
    grade: ['Grade', `JOIN LATERAL (SELECT DISTINCT g.code FROM erp.quotation_line l JOIN erp.grade g ON g.id = l.grade_id WHERE l.quotation_id = v.quotation) n ON true`, 'n.code'],
  };
  const reports: Record<string, Maker> = {
    conversion: async (p, _r, query) => {
      const by = BY[query.by ?? ''] ?? BY.salesperson!;
      const { rows } = await app.db.query(`WITH ${DEALS} SELECT ${by[2]} AS name, ${COUNTS} FROM valued v ${by[1]} GROUP BY 1 ORDER BY coalesce(sum(value) FILTER (WHERE won), 0) DESC, count(*) DESC, 1`, [p.from, p.to]);
      return {
        title: `Enquiry to order, by ${by[0].toLowerCase()}`,
        note: query.by === 'grade' ? 'A quotation with two grades counts under both, with its whole value.' : 'Accepted quotations are counted as orders until sales orders are in use.',
        columns: [{ key: 'name', label: by[0] }, ...COUNT_COLUMNS], rows: rows.map((r) => ({ ...r, rate: percent(r.won, r.quoted) })),
      };
    },
    months: async (p, request) => {
      const margin = may(request, 'margin.view');
      const { rows } = await app.db.query(
        `SELECT to_char(q.quote_date, 'YYYY-MM') AS month, count(*)::int AS n, sum(t.sub_total)::text AS value, coalesce(sum(t.sub_total) FILTER (WHERE q.status = 'accepted'), 0)::text AS "wonValue",
                sum(m.margin)::text AS margin, sum(m.unknown)::int AS unknown
           FROM erp.quotation q CROSS JOIN LATERAL erp.quotation_totals(erp.quotation_lines_of(q.id), false) t
           CROSS JOIN LATERAL (SELECT sum(sell_amount - cost_amount) FILTER (WHERE cost_amount IS NOT NULL) AS margin, count(*) FILTER (WHERE cost_amount IS NULL) AS unknown FROM erp.quotation_margins(erp.quotation_lines_of(q.id), q.company_id)) m
          WHERE q.sent_at IS NOT NULL AND q.quote_date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1 DESC`, [p.from, p.to]);
      return {
        title: 'Quotation value per month', note: margin ? 'The margin is at today’s cost, and leaves out lines whose cost is not known.' : undefined,
        columns: [{ key: 'month', label: 'Month' }, { key: 'n', label: 'Quotations sent', kind: 'number' }, { key: 'value', label: 'Value, before GST', kind: 'rupees' }, { key: 'wonValue', label: 'Of which accepted', kind: 'rupees' },
          ...(margin ? ([{ key: 'margin', label: 'Margin', kind: 'rupees' }, { key: 'unknown', label: 'Lines without a cost', kind: 'number' }] as ReportColumn[]) : [])],
        rows: rows.map(({ margin: m, unknown, ...r }) => (margin ? { ...r, margin: m, unknown } : r)),
      };
    },
    response: async (p) => {
      const { rows } = await app.db.query(
        `SELECT u.full_name AS name, count(*)::int AS n, round(avg(h), 1)::text AS average, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY h)::numeric, 1)::text AS middle, round(max(h), 1)::text AS longest, (SELECT count(*)::int FROM erp.enquiry w WHERE w.salesperson_id = u.id AND w.status = 'new') AS waiting
           FROM (SELECT e.salesperson_id, extract(epoch FROM min(coalesce(r.first, q.sent_at)) - e.received_at) / 3600 AS h FROM erp.enquiry e JOIN erp.quotation q ON q.enquiry_id = e.id AND q.sent_at IS NOT NULL
                   LEFT JOIN LATERAL (SELECT (v.snapshot->'quotation'->>'sentAt')::timestamptz AS first FROM erp.quotation_revision v WHERE v.quotation_id = q.id AND v.revision = 0) r ON true
                  WHERE (e.received_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2 GROUP BY e.id) x JOIN erp.app_user u ON u.id = x.salesperson_id GROUP BY u.id, u.full_name ORDER BY avg(h)`, [p.from, p.to]);
      return { title: 'Time from enquiry to quotation', note: 'In hours, day and night, until the first quotation was sent.', columns: [{ key: 'name', label: 'Salesperson' }, { key: 'n', label: 'Enquiries quoted', kind: 'number' }, { key: 'average', label: 'Average hours', kind: 'number' }, { key: 'middle', label: 'Middle value', kind: 'number' }, { key: 'longest', label: 'Longest', kind: 'number' }, { key: 'waiting', label: 'Still waiting today', kind: 'number' }], rows };
    },
    lost: async (p) => {
      const { rows } = await app.db.query(
        `WITH ${DEALS} SELECT coalesce(r.name, 'No reason') AS reason, coalesce(c.legal_name, pr.name) AS name, q.number, v.value::text AS value, v.competitor::text AS competitor, (SELECT min(l.rate)::text || ' to ' || max(l.rate)::text FROM erp.quotation_line l WHERE l.quotation_id = v.quotation) AS ours, u.full_name AS person
           FROM valued v LEFT JOIN erp.list_entry r ON r.id = v.lost_reason LEFT JOIN erp.customer c ON c.id = v.customer LEFT JOIN erp.prospect pr ON pr.id = v.prospect LEFT JOIN erp.quotation q ON q.id = v.quotation JOIN erp.app_user u ON u.id = v.person WHERE v.lost ORDER BY count(*) OVER (PARTITION BY r.name) DESC, 1, v.value DESC NULLS LAST`, [p.from, p.to]);
      return { title: 'Lost enquiries and quotations', columns: [{ key: 'reason', label: 'Reason' }, { key: 'name', label: 'Customer or prospect' }, { key: 'number', label: 'Quotation' }, { key: 'value', label: 'Value, before GST', kind: 'rupees' }, { key: 'ours', label: 'Our rates' }, { key: 'competitor', label: 'Competitor’s rate', kind: 'rupees' }, { key: 'person', label: 'Salesperson' }], rows };
    },
    customers: async (p) => {
      const { rows } = await app.db.query(
        `WITH ${DEALS} SELECT c.legal_name AS name, ${COUNTS}, to_char(max(s.last_contact), 'YYYY-MM-DD') AS silent FROM erp.customer c LEFT JOIN valued v ON v.customer = c.id LEFT JOIN erp.silent_customers($3) s ON s.customer_id = c.id
          WHERE c.status = 'active' GROUP BY c.id, c.legal_name HAVING count(v.person) > 0 OR max(s.last_contact) IS NOT NULL ORDER BY coalesce(sum(value) FILTER (WHERE won), 0) DESC, coalesce(sum(value), 0) DESC, 1`, [p.from, p.to, todayIn(app)]);
      return { title: 'Top and quiet customers', note: 'A date in the last column: nothing since that day, longer than the days set in Sales settings.', columns: [{ key: 'name', label: 'Customer' }, ...COUNT_COLUMNS, { key: 'silent', label: 'Quiet since', kind: 'date' }], rows: rows.map((r) => ({ ...r, rate: percent(r.won, r.quoted) })) };
    },
    ads: async (p, request) => {
      const owner = may(request, 'margin.view');
      const { rows } = await app.db.query(
        `WITH ${DEALS}, spent AS (SELECT source_id, sum(amount) AS spend FROM erp.ads_spend WHERE month BETWEEN date_trunc('month', $1::date) AND $2 GROUP BY 1)
         SELECT s.name, ${COUNTS}, max(x.spend)::text AS spend, round(max(x.spend) / nullif(count(enquiry), 0), 2)::text AS "perEnquiry", round(max(x.spend) / nullif(count(*) FILTER (WHERE won), 0), 2)::text AS "perOrder"
           FROM erp.list_entry s LEFT JOIN valued v ON v.source_id = s.id LEFT JOIN spent x ON x.source_id = s.id WHERE s.list = 'enquiry_source' GROUP BY s.id, s.name, s.sort_order HAVING count(enquiry) > 0 OR max(x.spend) IS NOT NULL ORDER BY s.sort_order, s.name`, [p.from, p.to]);
      return {
        title: 'Sources and Google Ads', note: 'The spend is that of every month the period touches.',
        columns: [{ key: 'name', label: 'Source' }, ...COUNT_COLUMNS.filter((c) => c.key !== 'lost'), ...(owner ? ([{ key: 'spend', label: 'Spent', kind: 'rupees' }, { key: 'perEnquiry', label: 'Cost per enquiry', kind: 'rupees' }, { key: 'perOrder', label: 'Cost per order', kind: 'rupees' }] as ReportColumn[]) : [])],
        rows: rows.map(({ spend, perEnquiry, perOrder, ...r }) => ({ ...r, rate: percent(r.won, r.quoted), ...(owner ? { spend, perEnquiry, perOrder } : {}) })),
      };
    },
    rfq: async (p) => {
      const { rows } = await app.db.query(
        `SELECT v.legal_name AS name, count(*)::int AS asked, count(*) FILTER (WHERE rv.status = 'replied')::int AS replied, count(*) FILTER (WHERE rv.status = 'not_available')::int AS none, round(avg(extract(epoch FROM rv.replied_at - coalesce(rv.asked_at, r.created_at)) / 3600), 1)::text AS hours,
                coalesce(sum((SELECT count(*) FROM erp.rfq_line l JOIN erp.rfq_reply y ON y.id = l.chosen_reply_id WHERE y.rfq_vendor_id = rv.id)), 0)::int AS chosen
           FROM erp.rfq_vendor rv JOIN erp.rfq r ON r.id = rv.rfq_id JOIN erp.vendor v ON v.id = rv.vendor_id WHERE (r.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2 GROUP BY v.id, v.legal_name ORDER BY chosen DESC, replied DESC, 1`, [p.from, p.to]);
      return { title: 'Vendor RFQ: who replies', columns: [{ key: 'name', label: 'Vendor or broker' }, { key: 'asked', label: 'Asked', kind: 'number' }, { key: 'replied', label: 'Replied', kind: 'number' }, { key: 'none', label: 'Not available', kind: 'number' }, { key: 'hours', label: 'Average hours', kind: 'number' }, { key: 'chosen', label: 'Lines chosen', kind: 'number' }], rows };
    },
    'rfq-rates': async (p, request) => {
      if (!may(request, 'cost.view')) throw new FlowError(403, 'You do not have permission to see purchase rates.');
      const { rows } = await app.db.query(
        `SELECT to_char(y.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS date, g.code AS grade, erp.size_label(l.shape_code, l.dims) AS size, v.legal_name AS name, y.make, y.rate_per_kg::text AS rate, y.landed_per_kg::text AS landed, r.number, l.chosen_reply_id = y.id AS chosen
           FROM erp.rfq_reply y JOIN erp.rfq_line l ON l.id = y.rfq_line_id JOIN erp.rfq r ON r.id = l.rfq_id JOIN erp.grade g ON g.id = l.grade_id JOIN erp.rfq_vendor rv ON rv.id = y.rfq_vendor_id JOIN erp.vendor v ON v.id = rv.vendor_id
          WHERE (y.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2 ORDER BY g.code, 3, y.created_at DESC`, [p.from, p.to]);
      return { title: 'Vendor RFQ: rate history', columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'grade', label: 'Grade' }, { key: 'size', label: 'Size' }, { key: 'name', label: 'Vendor or broker' }, { key: 'make', label: 'Make' }, { key: 'rate', label: 'Rate per kg', kind: 'rupees' }, { key: 'landed', label: 'Landed per kg', kind: 'rupees' }, { key: 'number', label: 'RFQ' }, { key: 'picked', label: 'Chosen' }], rows: rows.map((r) => ({ ...r, picked: r.chosen ? 'Yes' : '' })) };
    },
  };
  for (const format of REPORT_FORMATS) {
    app.get<{ Params: { name: string }; Querystring: Record<string, string | undefined> }>(
      `/sales/reports/:name${format === 'json' ? '' : `/export.${format}`}`,
      { config: { permission: READ_SALES }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const make = Object.hasOwn(reports, request.params.name) ? reports[request.params.name] : undefined;
        if (!make) throw new FlowError(404, 'This report does not exist.');
        const today = todayIn(app);
        const p: Period = { from: isoDate(request.query.from) ?? `${today.slice(0, 5)}01-01`, to: isoDate(request.query.to) ?? today };
        if (p.from > p.to) throw new FlowError(422, 'The first day is after the last day.');
        return sendReport(reply, await make(p, request, request.query), format, `${request.params.name}-${p.from}-to-${p.to}`, app.clock.now());
      },
    );
  }
}
