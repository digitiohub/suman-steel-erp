// Phase 6 — reports (RP01, RP02, RP04–RP09): one way to run any report for a period, see it, and export it to Excel or
// PDF (RP09). Each report is one SQL query over the posted documents; amounts come out as exact decimal text.
//
//   report.view          registers, ageing, GST cross-checks, HSN stock, the morning summary
//   report.profit.view   profit (Owners only, RP07, RP10)
// RP03 (the GSTR-2B file against our bills) has its own page: gstr2b.ts.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { FlowError } from '../auth/flows.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean } from '../parties/rules.js';
import { isoDate } from '../purchase/lines.js';
import { rupeeText } from '../purchase/pdf.js';
import { documentPdf, pdfDay, sendPdf } from '../sales/documentPdf.js';
import { may } from './customers.js';
import { todayIn } from './vendors.js';

type Col = [label: string, key: string, kind?: 'money' | 'kg' | 'text'];
interface Report {
  title: string;
  about: string;
  permission: 'report.view' | 'report.profit.view';
  columns: Col[];
  /** The query; $1 = from, $2 = to (dates), $3 = an option. */
  sql: string;
  /** Columns added up at the bottom. */
  totals?: string[];
  option?: { key: string; label: string; choices: [string, string][] };
}

const INV_LINES = `SELECT invoice_id, gst_rate, amount, cgst, sgst, igst FROM erp.sales_invoice_line_calc UNION ALL SELECT invoice_id, gst_rate, amount, cgst, sgst, igst FROM erp.sales_invoice_charge_calc`;
const POS = `coalesce((SELECT a.state_code FROM erp.address a WHERE a.id = i.delivery_address_id), cu.state_code)`;

export const REPORTS: Record<string, Report> = {
  'sales-register': {
    title: 'Sales register', about: 'Every invoice and credit note in the period, with its status.', permission: 'report.view',
    columns: [['Date', 'date', 'text'], ['Document', 'kind', 'text'], ['Number', 'number', 'text'], ['Customer', 'customer', 'text'], ['GSTIN', 'gstin', 'text'], ['Value', 'taxable', 'money'],
              ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money'], ['IGST', 'igst', 'money'], ['Total', 'total', 'money'], ['Status', 'status', 'text']],
    totals: ['taxable', 'cgst', 'sgst', 'igst', 'total'],
    sql: `SELECT to_char(i.invoice_date, 'YYYY-MM-DD') AS date, 'Invoice' AS kind, i.number, cu.legal_name AS customer, cu.gstin, t.taxable::text, t.cgst::text, t.sgst::text, t.igst::text, t.grand_total::text AS total, i.status
            FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id CROSS JOIN LATERAL erp.invoice_totals(i.id) t
           WHERE i.status IN ('posted', 'cancelled') AND i.invoice_date BETWEEN $1 AND $2
          UNION ALL
          SELECT to_char(n.note_date, 'YYYY-MM-DD'), 'Credit note', n.number, cu.legal_name, cu.gstin, (-t.taxable)::text, (-t.cgst)::text, (-t.sgst)::text, (-t.igst)::text, (-t.grand_total)::text, n.status
            FROM erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id
           CROSS JOIN LATERAL erp.credit_note_totals(n.id) t WHERE n.status = 'posted' AND n.note_date BETWEEN $1 AND $2
          ORDER BY 1, 3`,
  },
  'purchase-register': {
    title: 'Purchase register', about: 'Every posted purchase bill and debit note in the period.', permission: 'report.view',
    columns: [['Date', 'date', 'text'], ['Document', 'kind', 'text'], ['Number', 'number', 'text'], ['Vendor', 'vendor', 'text'], ['Vendor’s invoice', 'invoice', 'text'], ['Value', 'taxable', 'money'],
              ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money'], ['IGST', 'igst', 'money'], ['Total', 'total', 'money']],
    totals: ['taxable', 'cgst', 'sgst', 'igst', 'total'],
    sql: `SELECT to_char(b.bill_date, 'YYYY-MM-DD') AS date, 'Bill' AS kind, b.number, v.legal_name AS vendor, b.vendor_invoice_no AS invoice, t.taxable::text, t.cgst::text, t.sgst::text, t.igst::text, t.grand_total::text AS total
            FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id CROSS JOIN LATERAL erp.bill_totals(b.id) t WHERE b.status = 'posted' AND b.bill_date BETWEEN $1 AND $2
          UNION ALL
          SELECT to_char(n.dn_date, 'YYYY-MM-DD'), 'Debit note', n.number, v.legal_name, NULL, (-t.taxable)::text, (-t.cgst)::text, (-t.sgst)::text, (-t.igst)::text, (-t.grand_total)::text
            FROM erp.purchase_debit_note n JOIN erp.vendor v ON v.id = n.vendor_id CROSS JOIN LATERAL erp.debit_note_totals(n.id) t WHERE n.status = 'posted' AND n.dn_date BETWEEN $1 AND $2
          ORDER BY 1, 3`,
  },
  'gstr1-b2b': {
    title: 'GSTR-1 check — B2B', about: 'Invoices to registered customers, by GST rate, to compare with Tally before filing (RP01).', permission: 'report.view',
    columns: [['GSTIN', 'gstin', 'text'], ['Customer', 'customer', 'text'], ['Invoice', 'number', 'text'], ['Date', 'date', 'text'], ['Invoice value', 'total', 'money'], ['Place of supply', 'pos', 'text'],
              ['Rate %', 'rate', 'text'], ['Taxable', 'taxable', 'money'], ['IGST', 'igst', 'money'], ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money']],
    totals: ['taxable', 'igst', 'cgst', 'sgst'],
    sql: `SELECT cu.gstin, cu.legal_name AS customer, i.number, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, (erp.invoice_totals(i.id)).grand_total::text AS total, ${POS} AS pos,
                 trim_scale(x.gst_rate)::text AS rate, sum(x.amount)::text AS taxable, sum(x.igst)::text AS igst, sum(x.cgst)::text AS cgst, sum(x.sgst)::text AS sgst
            FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id JOIN (${INV_LINES}) x ON x.invoice_id = i.id
           WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 AND cu.gstin IS NOT NULL
           GROUP BY cu.gstin, cu.legal_name, i.id, i.number, i.invoice_date, i.delivery_address_id, cu.state_code, x.gst_rate ORDER BY i.invoice_date, i.number`,
  },
  'gstr1-b2c': {
    title: 'GSTR-1 check — B2C', about: 'Invoices to unregistered customers in India, by place of supply and rate (RP01).', permission: 'report.view',
    columns: [['Place of supply', 'pos', 'text'], ['Rate %', 'rate', 'text'], ['Taxable', 'taxable', 'money'], ['IGST', 'igst', 'money'], ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money']],
    totals: ['taxable', 'igst', 'cgst', 'sgst'],
    sql: `SELECT ${POS} AS pos, trim_scale(x.gst_rate)::text AS rate, sum(x.amount)::text AS taxable, sum(x.igst)::text AS igst, sum(x.cgst)::text AS cgst, sum(x.sgst)::text AS sgst
            FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id JOIN (${INV_LINES}) x ON x.invoice_id = i.id
           WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 AND cu.gstin IS NULL AND NOT cu.is_overseas
           GROUP BY 1, x.gst_rate ORDER BY 1, 2`,
  },
  'gstr1-cdn': {
    title: 'GSTR-1 check — credit notes', about: 'Credit notes in the period, with the invoice each is against (RP01).', permission: 'report.view',
    columns: [['GSTIN', 'gstin', 'text'], ['Customer', 'customer', 'text'], ['Credit note', 'number', 'text'], ['Date', 'date', 'text'], ['Against invoice', 'invoice', 'text'], ['Rate %', 'rate', 'text'],
              ['Taxable', 'taxable', 'money'], ['IGST', 'igst', 'money'], ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money']],
    totals: ['taxable', 'igst', 'cgst', 'sgst'],
    sql: `SELECT cu.gstin, cu.legal_name AS customer, n.number, to_char(n.note_date, 'YYYY-MM-DD') AS date, i.number AS invoice, trim_scale(l.gst_rate)::text AS rate,
                 sum(l.amount)::text AS taxable, sum(l.igst)::text AS igst, sum(l.cgst)::text AS cgst, sum(l.sgst)::text AS sgst
            FROM erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id
            JOIN erp.sales_credit_note_line_calc l ON l.note_id = n.id WHERE n.status = 'posted' AND n.note_date BETWEEN $1 AND $2
           GROUP BY cu.gstin, cu.legal_name, n.id, n.number, n.note_date, i.number, l.gst_rate ORDER BY n.note_date, n.number`,
  },
  'gstr1-exp': {
    title: 'GSTR-1 check — exports', about: 'Invoices to overseas customers (RP01). Your CA confirms LUT and shipping bills.', permission: 'report.view',
    columns: [['Customer', 'customer', 'text'], ['Country', 'country', 'text'], ['Invoice', 'number', 'text'], ['Date', 'date', 'text'], ['Taxable', 'taxable', 'money'], ['IGST', 'igst', 'money']],
    totals: ['taxable', 'igst'],
    sql: `SELECT cu.legal_name AS customer, cu.country_code AS country, i.number, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, t.taxable::text, t.igst::text
            FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id CROSS JOIN LATERAL erp.invoice_totals(i.id) t
           WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 AND cu.is_overseas ORDER BY i.invoice_date, i.number`,
  },
  'gstr1-hsn': {
    title: 'GSTR-1 check — HSN summary', about: 'What was invoiced, by HSN/SAC code: quantity in kg and value (RP01).', permission: 'report.view',
    columns: [['HSN/SAC', 'hsn', 'text'], ['Description', 'description', 'text'], ['Kg', 'kg', 'kg'], ['Rate %', 'rate', 'text'], ['Taxable', 'taxable', 'money'], ['IGST', 'igst', 'money'], ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money']],
    totals: ['kg', 'taxable', 'igst', 'cgst', 'sgst'],
    sql: `SELECT h.code AS hsn, h.description, coalesce(sum(x.kg), 0)::text AS kg, trim_scale(x.gst_rate)::text AS rate, sum(x.amount)::text AS taxable, sum(x.igst)::text AS igst, sum(x.cgst)::text AS cgst, sum(x.sgst)::text AS sgst
            FROM (SELECT l.invoice_id, l.hsn_id, l.weight_kg AS kg, l.gst_rate, l.amount, l.igst, l.cgst, l.sgst FROM erp.sales_invoice_line_calc l
                  UNION ALL SELECT c.invoice_id, ch.sac_id, NULL, c.gst_rate, c.amount, c.igst, c.cgst, c.sgst FROM erp.sales_invoice_charge_calc c JOIN erp.charge ch ON ch.id = c.charge_id) x
            JOIN erp.sales_invoice i ON i.id = x.invoice_id JOIN erp.hsn_code h ON h.id = x.hsn_id
           WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 GROUP BY h.code, h.description, x.gst_rate ORDER BY h.code`,
  },
  'gstr3b': {
    title: 'GSTR-3B summary', about: 'Output GST on sales less credit notes, and input credit on purchase bills less debit notes, for the period (RP02).', permission: 'report.view',
    columns: [['Heading', 'head', 'text'], ['Taxable', 'taxable', 'money'], ['IGST', 'igst', 'money'], ['CGST', 'cgst', 'money'], ['SGST', 'sgst', 'money']],
    sql: `WITH o AS (SELECT sum(t.taxable) AS taxable, sum(t.igst) AS igst, sum(t.cgst) AS cgst, sum(t.sgst) AS sgst FROM erp.sales_invoice i CROSS JOIN LATERAL erp.invoice_totals(i.id) t
                      WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2),
               c AS (SELECT sum(t.taxable) AS taxable, sum(t.igst) AS igst, sum(t.cgst) AS cgst, sum(t.sgst) AS sgst FROM erp.sales_credit_note n CROSS JOIN LATERAL erp.credit_note_totals(n.id) t
                      WHERE n.status = 'posted' AND n.note_date BETWEEN $1 AND $2),
               p AS (SELECT sum(t.taxable) AS taxable, sum(t.igst) AS igst, sum(t.cgst) AS cgst, sum(t.sgst) AS sgst FROM erp.purchase_bill b CROSS JOIN LATERAL erp.bill_totals(b.id) t
                      WHERE b.status = 'posted' AND b.bill_date BETWEEN $1 AND $2),
               d AS (SELECT sum(t.taxable) AS taxable, sum(t.igst) AS igst, sum(t.cgst) AS cgst, sum(t.sgst) AS sgst FROM erp.purchase_debit_note n CROSS JOIN LATERAL erp.debit_note_totals(n.id) t
                      WHERE n.status = 'posted' AND n.dn_date BETWEEN $1 AND $2)
          SELECT '3.1(a) Outward supplies (net of credit notes)' AS head, (coalesce(o.taxable, 0) - coalesce(c.taxable, 0))::text AS taxable, (coalesce(o.igst, 0) - coalesce(c.igst, 0))::text AS igst,
                 (coalesce(o.cgst, 0) - coalesce(c.cgst, 0))::text AS cgst, (coalesce(o.sgst, 0) - coalesce(c.sgst, 0))::text AS sgst FROM o, c
          UNION ALL
          SELECT '4(A)(5) Input credit on purchase bills (net of debit notes)', (coalesce(p.taxable, 0) - coalesce(d.taxable, 0))::text, (coalesce(p.igst, 0) - coalesce(d.igst, 0))::text,
                 (coalesce(p.cgst, 0) - coalesce(d.cgst, 0))::text, (coalesce(p.sgst, 0) - coalesce(d.sgst, 0))::text FROM p, d`,
  },
  'hsn-stock': {
    title: 'Stock by HSN', about: 'Stock in kg by HSN code — the total of every bar of products with that code (RP04).', permission: 'report.view',
    columns: [['HSN', 'hsn', 'text'], ['Description', 'description', 'text'], ['Bars', 'bars', 'text'], ['Kg in Main stock', 'mainKg', 'kg'], ['Kg elsewhere', 'otherKg', 'kg']],
    totals: ['mainKg', 'otherKg'],
    sql: `SELECT h.code AS hsn, h.description, count(DISTINCT r.piece_id)::text AS bars, coalesce(sum(r.weight_kg) FILTER (WHERE r.location = 'main'), 0)::text AS "mainKg",
                 coalesce(sum(r.weight_kg) FILTER (WHERE r.location <> 'main'), 0)::text AS "otherKg"
            FROM erp.stock_report r JOIN erp.product p ON p.id = r.product_id JOIN erp.hsn_code h ON h.id = p.hsn_id WHERE $1::date IS NOT NULL AND $2::date IS NOT NULL GROUP BY h.code, h.description ORDER BY h.code`,
  },
  ageing: {
    title: 'Ageing of what customers owe', about: 'Each unpaid invoice: date, credit days, due date, not due or overdue, and its age (RP06, U02).', permission: 'report.view',
    option: { key: 'basis', label: 'Count the age from', choices: [['due', 'the due date'], ['bill', 'the invoice date']] },
    columns: [['Customer', 'customer', 'text'], ['Invoice', 'number', 'text'], ['Invoice date', 'date', 'text'], ['Credit days', 'creditDays', 'text'], ['Due date', 'due', 'text'], ['Status', 'status', 'text'],
              ['Days', 'days', 'text'], ['Age', 'bucket', 'text'], ['Still owed', 'balance', 'money']],
    totals: ['balance'],
    sql: `SELECT cu.legal_name AS customer, r.number, to_char(r.invoice_date, 'YYYY-MM-DD') AS date, coalesce(s.credit_days, 0)::text AS "creditDays", to_char(r.due_date, 'YYYY-MM-DD') AS due,
                 CASE WHEN r.days_overdue > 0 THEN 'Overdue' ELSE 'Not due' END AS status,
                 (CASE WHEN $3 = 'bill' THEN erp.today_ist() - r.invoice_date ELSE r.days_overdue END)::text AS days,
                 erp.ageing_bucket(CASE WHEN $3 = 'bill' THEN erp.today_ist() - r.invoice_date ELSE r.days_overdue END) AS bucket, r.balance::text AS balance
            FROM erp.receivable r JOIN erp.customer cu ON cu.id = r.customer_id JOIN erp.customer_site s ON s.id = r.customer_site_id
           WHERE r.balance > 0 AND r.invoice_date <= $2 AND $1::date IS NOT NULL ORDER BY cu.legal_name, r.due_date`,
  },
  'tds-payable': {
    title: 'TDS on vendor bills', about: 'Each bill on which TDS is due: the section, the year’s total of that PAN, and what was deducted when it was paid (X01). Your CA confirms the rates in Settings.', permission: 'report.view',
    columns: [['Section', 'section', 'text'], ['Vendor', 'vendor', 'text'], ['PAN', 'pan', 'text'], ['Document', 'number', 'text'], ['Date', 'date', 'text'], ['Value', 'base', 'money'], ['Year so far', 'running', 'money'],
              ['TDS on', 'onAmount', 'money'], ['Rate %', 'rate', 'text'], ['TDS due', 'tds', 'money'], ['Deducted', 'deducted', 'text']],
    totals: ['base', 'onAmount', 'tds'],
    sql: `SELECT x.section, x.vendor, x.pan, x.number, to_char(x.bill_date, 'YYYY-MM-DD') AS date, x.base::text, x.running::text, x.on_amount::text AS "onAmount", trim_scale(x.rate)::text AS rate, x.tds::text, CASE WHEN x.deducted THEN 'Yes' ELSE 'Not yet' END AS deducted
            FROM erp.payable_tds x WHERE x.tds > 0 AND x.bill_date BETWEEN $1 AND $2
          UNION ALL
          SELECT p.tds_section, v.legal_name, v.pan, 'Payment ' || p.number, to_char(p.payment_date, 'YYYY-MM-DD'), (p.amount + p.tds_amount)::text, NULL, NULL, NULL, p.tds_amount::text, 'Yes'
            FROM erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id WHERE p.status IN ('approved', 'paid') AND p.tds_section IN ('194J', '194H') AND p.payment_date BETWEEN $1 AND $2
          ORDER BY 1, 2, 5`,
  },
  'msme-dues': {
    title: 'MSME dues', about: 'Unpaid bills of MSME vendors with the last day to pay: 15 days from the bill, or the days agreed (X03). A bill still unpaid after it on 31 March is added to the income of the year.', permission: 'report.view',
    columns: [['Vendor', 'vendor', 'text'], ['Udyam no.', 'udyam', 'text'], ['Bill', 'number', 'text'], ['Bill date', 'date', 'text'], ['Pay by', 'payBy', 'text'], ['Status', 'status', 'text'], ['Still owed', 'balance', 'money']],
    totals: ['balance'],
    sql: `SELECT v.legal_name AS vendor, v.msme_udyam AS udyam, d.number, to_char(d.bill_date, 'YYYY-MM-DD') AS date, to_char(d.bill_date + coalesce(nullif(v.credit_days, 0), 15), 'YYYY-MM-DD') AS "payBy", CASE WHEN d.msme_late THEN 'Late' ELSE 'In time' END AS status, d.balance::text
            FROM erp.payable_due d JOIN erp.vendor v ON v.id = d.vendor_id WHERE d.msme AND d.balance > 0 AND d.bill_date <= $2 AND $1::date IS NOT NULL ORDER BY 5, 1`,
  },
  profit: {
    title: 'Profit by invoice line', about: 'Sales value less the cost of the bars sent (₹/kg of each bar) and its job-work cost (RP07, JW11). Owners only.', permission: 'report.profit.view',
    columns: [['Invoice', 'number', 'text'], ['Date', 'date', 'text'], ['Customer', 'customer', 'text'], ['Item', 'item', 'text'], ['Kg', 'kg', 'kg'], ['Sales value', 'sales', 'money'], ['Cost', 'cost', 'money'],
              ['Profit', 'profit', 'money'], ['Margin %', 'margin', 'text']],
    totals: ['kg', 'sales', 'cost', 'profit'],
    sql: `SELECT i.number, to_char(i.invoice_date, 'YYYY-MM-DD') AS date, cu.legal_name AS customer, l.description AS item, l.weight_kg::text AS kg, l.amount::text AS sales,
                 x.cost::text AS cost, (l.amount - x.cost)::text AS profit, CASE WHEN l.amount > 0 AND x.cost IS NOT NULL THEN erp.percent_of(l.amount - x.cost, l.amount, 2)::text END AS margin
            FROM erp.sales_invoice_line_calc l JOIN erp.sales_invoice i ON i.id = l.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer cu ON cu.id = s.customer_id
            LEFT JOIN erp.delivery_challan_line d ON d.id = l.challan_line_id LEFT JOIN erp.stock_piece sp ON sp.id = d.piece_id
           CROSS JOIN LATERAL (SELECT CASE WHEN sp.value IS NOT NULL AND sp.weight_kg > 0 THEN round(d.weight_kg * sp.value / sp.weight_kg, 2) + erp.piece_job_cost(sp.id) END AS cost) x
           WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 ORDER BY i.invoice_date, i.number, l.line_no`,
  },
};

/** Adds a column of decimal texts exactly, on their digits. */
function sum(values: (string | null)[], places: number): string {
  let total = 0n;
  for (const v of values) {
    if (!v) continue;
    const neg = v.startsWith('-');
    const [w = '0', f = ''] = v.replace('-', '').split('.');
    const n = BigInt(w + (f + '000').slice(0, places));
    total += neg ? -n : n;
  }
  const neg = total < 0n;
  const t = (neg ? -total : total).toString().padStart(places + 1, '0');
  return `${neg ? '-' : ''}${t.slice(0, -places)}.${t.slice(-places)}`;
}

export function registerReportRoutes(app: FastifyInstance): void {
  async function run(name: string, request: FastifyRequest<{ Querystring: Record<string, string> }>) {
    const r = REPORTS[name];
    if (!r) throw new FlowError(404, 'No such report.');
    if (!may(request, r.permission)) throw new FlowError(403, r.permission === 'report.profit.view' ? 'Profit reports are for Owners only (RP07).' : 'You do not have permission to see reports.');
    const today = todayIn(app);
    const to = isoDate(request.query.to) ?? today;
    const from = isoDate(request.query.from) ?? `${to.slice(0, 7)}-01`;
    if (from > to) throw new FlowError(400, 'The “from” date is after the “to” date.');
    const option = clean(request.query[r.option?.key ?? '']) || r.option?.choices[0]?.[0] || '';
    const params: unknown[] = [from, to];
    if (r.sql.includes('$3')) params.push(option);
    const { rows } = await app.db.query(r.sql, params);
    for (const row of rows) for (const [, k, kind] of r.columns) if ((kind === 'money' || kind === 'kg') && row[k] != null) row[k] = sum([row[k] as string], kind === 'kg' ? 3 : 2);
    const totals = r.totals ? Object.fromEntries(r.totals.map((k) => [k, sum(rows.map((x) => x[k] as string | null), r.columns.find((c) => c[1] === k)?.[2] === 'kg' ? 3 : 2)])) : null;
    return { name, title: r.title, about: r.about, from, to, option, columns: r.columns, rows, totals };
  }

  app.get('/reports', { config: { permission: 'any:report.view|report.profit.view' } }, async (request) => ({
    reports: Object.entries(REPORTS).filter(([, r]) => may(request, r.permission)).map(([name, r]) => ({ name, title: r.title, about: r.about, option: r.option ?? null })),
  }));
  app.get<{ Params: { name: string }; Querystring: Record<string, string> }>('/reports/:name', { config: { permission: 'any:report.view|report.profit.view' } }, async (request) => run(request.params.name, request));
  app.get<{ Params: { name: string }; Querystring: Record<string, string> }>('/reports/:name/export.xlsx', { config: { permission: 'any:report.view|report.profit.view' } }, async (request, reply) => {
    const d = await run(request.params.name, request);
    const rows = d.totals ? [...d.rows, { [d.columns[0]![1]]: 'Total', ...d.totals }] : d.rows;
    return sendWorkbook(reply, `${d.name}-${d.from}-to-${d.to}.xlsx`, d.title.slice(0, 30), d.columns.map(([l, k]) => [l, k]), rows);
  });
  app.get<{ Params: { name: string }; Querystring: Record<string, string> }>('/reports/:name/report.pdf', { config: { permission: 'any:report.view|report.profit.view' } }, async (request, reply) => {
    const d = await run(request.params.name, request);
    const width = 515;
    const each = Math.floor(width / d.columns.length);
    const pdf = await documentPdf(app.db, {
      title: d.title, number: `${pdfDay(d.from)} to ${pdfDay(d.to)}`, date: null, party: [d.about], sign: false,
      columns: d.columns.map(([label, , kind]) => ({ label, w: each, right: kind === 'money' || kind === 'kg' })),
      rows: d.rows.map((row) => d.columns.map(([, k, kind]) => (kind === 'money' ? rupeeText((row[k] as string | null) ?? null) : String(row[k] ?? '')))),
      totals: d.totals ? Object.entries(d.totals).map(([k, v]) => [`Total ${d.columns.find((c) => c[1] === k)?.[0] ?? k}`, d.columns.find((c) => c[1] === k)?.[2] === 'money' ? rupeeText(v) : v] as [string, string]) : [],
    });
    return sendPdf(reply, `${d.name}-${d.from}-to-${d.to}`, pdf);
  });

  // RP08: the morning summary — yesterday's sales, receipts and payments, today's dispatches, what is overdue, stock alerts
  // and approvals waiting. On the Dashboard; sending it by WhatsApp or email comes with the messaging set-up.
  app.get('/reports/morning-summary', { config: { permission: 'report.view' } }, async () => {
    const r = (await app.db.query(
      `SELECT coalesce((SELECT sum((erp.invoice_totals(i.id)).grand_total) FROM erp.sales_invoice i WHERE i.status = 'posted' AND i.invoice_date = erp.today_ist() - 1), 0)::text AS sales,
              coalesce((SELECT sum(amount) FROM erp.receipt WHERE status = 'posted' AND receipt_date = erp.today_ist() - 1), 0)::text AS receipts,
              coalesce((SELECT sum(amount) FROM erp.vendor_payment WHERE status = 'paid' AND payment_date = erp.today_ist() - 1), 0)::text AS payments,
              (SELECT count(*)::int FROM erp.delivery_challan WHERE status = 'ready') AS "toDispatch",
              (SELECT count(*)::int FROM erp.sales_order WHERE status = 'confirmed' AND delivery_date <= erp.today_ist()) AS "ordersDue",
              coalesce((SELECT sum(balance) FROM erp.receivable WHERE days_overdue > 0), 0)::text AS overdue,
              (SELECT count(*)::int FROM erp.stock_balance WHERE location IN ('qc_hold', 'returned_qc') AND pieces > 0) AS "heldBars",
              (SELECT count(*)::int FROM erp.job_work_at_vendor WHERE over_300) AS "jobWorkOver300",
              (SELECT count(*)::int FROM erp.sales_invoice WHERE status = 'submitted') + (SELECT count(*)::int FROM erp.vendor_payment WHERE status = 'draft')
                + (SELECT count(*)::int FROM erp.stock_adjustment WHERE status = 'pending') AS "approvalsWaiting",
              (SELECT count(*)::int FROM erp.payable_due WHERE msme_late AND balance > 0) AS "msmeLate", extract(month FROM erp.today_ist()) = 3 AS "march"`)).rows[0];
    return { summary: r };
  });
}
