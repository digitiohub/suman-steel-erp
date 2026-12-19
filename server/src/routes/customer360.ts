// The customer on one page (CRM): what they buy and at what rates, this year's quotations, orders and turnover, what they owe,
// complaints, contacts and the next expected order. Read only. Each part shows only to those who may read it elsewhere.
// Also L03: whether this customer needs one challan per purchase order, and U03: its own grace days.

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { rethrowDb } from '../parties/common.js';
import { notFound } from '../purchase/lines.js';
import { clean } from '../parties/rules.js';
import { anyObject, idParams, throwIfAny, type Body, type Errors } from '../sales/common.js';
import { READ_COMPLAINTS } from './complaints.js';
import { may } from './customers.js';
import { READ_RECEIPTS } from './money.js';
import { READ_SALES } from './sales.js';
import { whole } from './settings.js';

export function registerCustomer360Routes(app: FastifyInstance): void {
  app.get<{ Params: { id: number } }>('/customers/:id/360', { config: { permission: 'customer.view' }, schema: { params: idParams } }, async (request) => {
    const id = request.params.id;
    const any = (p: string) => p.replace('any:', '').split('|').some((x) => may(request, x));
    const one = async <T>(allowed: boolean, sql: string): Promise<T[] | null> => (allowed ? (await app.db.query(sql, [id])).rows as T[] : null);
    const c = (await app.db.query(
      `SELECT c.id::int AS id, c.code, c.legal_name AS name, c.gstin, c.status, c.credit_hold AS "creditHold", coalesce(r.one_challan_per_po, false) AS "oneChallanPerPo", r.grace_days::text AS "graceDays", (SELECT grace_days FROM erp.money_settings ORDER BY company_id LIMIT 1)::text AS "usualGraceDays", erp.financial_year_label(erp.today_ist()) AS year
         FROM erp.customer c LEFT JOIN erp.customer_dispatch_rule r ON r.customer_id = c.id WHERE c.id = $1`, [id])).rows[0];
    if (!c) throw notFound('customer');
    const sales = any(READ_SALES) || may(request, 'sales.order.create') || may(request, 'report.view');
    const YEAR = `erp.financial_year_label(%) = erp.financial_year_label(erp.today_ist())`;
    const [buys, year, money, complaints, contacts, next] = await Promise.all([
      // What they buy: every confirmed or closed order line, by product, with the last rate.
      one(sales, `SELECT x.product, count(*)::int AS times, sum(x.weight_kg)::text AS kg, bool_or(x.mg) AS mg, to_char(max(x.order_date), 'YYYY-MM-DD') AS "lastOn",
                         (array_agg(x.rate::text ORDER BY x.order_date DESC, x.id DESC))[1] AS "lastRate", (array_agg(x.rate_basis ORDER BY x.order_date DESC, x.id DESC))[1] AS basis
                    FROM (SELECT l.id, coalesce(erp.product_label(l.product_id), g.code || ' ' || erp.size_label(l.shape_code, l.dims)) AS product, l.weight_kg, l.rate, l.rate_basis, l.mg_process_id IS NOT NULL AS mg, o.order_date
                            FROM erp.sales_order o JOIN erp.sales_order_line l ON l.order_id = o.id JOIN erp.grade g ON g.id = l.grade_id WHERE o.customer_id = $1 AND o.status IN ('confirmed', 'held', 'closed')) x
                   GROUP BY x.product ORDER BY max(x.order_date) DESC, count(*) DESC LIMIT 30`),
      one<Record<string, unknown>>(sales, `SELECT (SELECT count(*)::int FROM erp.quotation q WHERE q.customer_id = $1 AND q.status <> 'cancelled' AND ${YEAR.replace('%', 'q.quote_date')}) AS quotations,
                         (SELECT count(*)::int FROM erp.quotation q WHERE q.customer_id = $1 AND q.status = 'accepted' AND ${YEAR.replace('%', 'q.quote_date')}) AS accepted,
                         (SELECT count(*)::int FROM erp.sales_order o WHERE o.customer_id = $1 AND o.status IN ('confirmed', 'held', 'closed') AND ${YEAR.replace('%', 'o.order_date')}) AS orders,
                         coalesce((SELECT sum((erp.invoice_totals(i.id)).taxable) FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE s.customer_id = $1 AND i.status = 'posted' AND ${YEAR.replace('%', 'i.invoice_date')}), 0)
                       - coalesce((SELECT sum((erp.credit_note_totals(n.id)).taxable) FROM erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE s.customer_id = $1 AND n.status = 'posted' AND ${YEAR.replace('%', 'n.note_date')}), 0.00) AS turnover`),
      one<Record<string, unknown>>(any(READ_RECEIPTS) || may(request, 'sales.order.create'), `SELECT coalesce(sum(balance), 0)::numeric(16,2)::text AS outstanding, coalesce(sum(balance) FILTER (WHERE days_overdue > 0), 0)::numeric(16,2)::text AS overdue, coalesce(max(days_overdue) FILTER (WHERE balance > 0), 0)::int AS "oldestDays" FROM erp.receivable WHERE customer_id = $1`),
      one(any(READ_COMPLAINTS), `SELECT c.id::int AS id, c.status, to_char(c.reported_on, 'YYYY-MM-DD') AS "reportedOn", left(c.description, 160) AS description FROM erp.complaint c JOIN erp.customer_site s ON s.id = c.customer_site_id WHERE s.customer_id = $1 ORDER BY c.id DESC LIMIT 10`),
      one(true, `SELECT k.name, (SELECT name FROM erp.list_entry WHERE id = k.designation_id) AS designation, k.mobile, k.email, s.plant_name AS plant FROM erp.contact k JOIN erp.customer_site s ON s.id = k.customer_site_id WHERE s.customer_id = $1 AND k.is_active ORDER BY k.is_primary DESC, s.site_no, k.name`),
      // The usual gap: first to last order day of the last two years, over the orders in between; from three order days on.
      one<Record<string, unknown>>(sales, `SELECT n::int AS orders, to_char(last, 'YYYY-MM-DD') AS "lastOn", CASE WHEN n >= 3 THEN round((last - first)::numeric / (n - 1))::int END AS "everyDays",
                         CASE WHEN n >= 3 THEN to_char(last + round((last - first)::numeric / (n - 1))::int, 'YYYY-MM-DD') END AS "nextOn", n >= 3 AND last + round((last - first)::numeric / (n - 1))::int < erp.today_ist() AS late
                    FROM (SELECT count(DISTINCT order_date) AS n, min(order_date) AS first, max(order_date) AS last FROM erp.sales_order WHERE customer_id = $1 AND status IN ('confirmed', 'held', 'closed') AND order_date > erp.today_ist() - 730) d WHERE n > 0`),
    ]);
    return { customer: c, buys, year: year?.[0] ?? null, money: money?.[0] ?? null, complaints, contacts, next: next?.[0] ?? null, may: { dispatchRule: may(request, 'customer.edit'), graceDays: may(request, 'customer.credit.override') } };
  });

  app.put<{ Params: { id: number }; Body: Body }>('/customers/:id/dispatch-rule', { config: { permission: 'customer.edit' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    await withActor(app.db, actorOf(request), (db) => db.query(
      `INSERT INTO erp.customer_dispatch_rule (customer_id, one_challan_per_po, updated_by) VALUES ($1, $2, $3) ON CONFLICT (customer_id) DO UPDATE SET one_challan_per_po = excluded.one_challan_per_po, updated_by = excluded.updated_by, updated_at = now()`,
      [request.params.id, request.body.oneChallanPerPo === true, request.user!.id])).catch(rethrowDb);
    return { ok: true };
  });

  // U03: empty takes the default of the money settings again.
  app.put<{ Params: { id: number }; Body: Body }>('/customers/:id/grace-days', { config: { permission: 'customer.credit.override' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const errors: Errors = {};
    const days = clean(request.body.graceDays) === '' ? null : whole(request.body.graceDays, 'grace days', 0, 60, errors, 'graceDays');
    throwIfAny(errors);
    await withActor(app.db, actorOf(request), (db) => db.query(
      `INSERT INTO erp.customer_dispatch_rule (customer_id, grace_days, updated_by) VALUES ($1, $2::smallint, $3) ON CONFLICT (customer_id) DO UPDATE SET grace_days = excluded.grace_days, updated_by = excluded.updated_by, updated_at = now()`,
      [request.params.id, days, request.user!.id])).catch(rethrowDb);
    return { ok: true };
  });
}
