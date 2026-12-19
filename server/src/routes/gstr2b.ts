// RP03 — the GSTR-2B file of the GST portal against our purchase bills. [PENDING RP03-format]: the columns are found by
// their headings on the portal's "B2B" sheet, so a small change of layout still reads; the owner confirms with a real file.

import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { fromPaise, paise, roundedText } from '../decimal.js';
import { companyId, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { cellText, MAX_FILE_BYTES, MAX_ROWS } from '../parties/importer.js';
import { clean } from '../parties/rules.js';
import { isoDate } from '../purchase/lines.js';
import { anyObject, type Body } from '../sales/common.js';
import { may } from './customers.js';

const READ = 'any:purchase.bill.create|purchase.bill.approve';
export const GSTR2B_WORDS: Record<string, string> = { matched: 'Matched', differs: 'Amount differs', no_bill: 'On the portal, no bill here', not_on_portal: 'Our bill is not on the portal' };

export interface Gstr2bRow { gstin: string; supplier: string | null; invoiceNo: string; invoiceDate: string | null; taxable: string; igst: string; cgst: string; sgst: string }

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Each column we need → how its heading reads, in either of the portal's two heading rows. */
const HEADINGS: [keyof Gstr2bRow, RegExp][] = [
  ['gstin', /^gstinofsupplier/], ['supplier', /^tradelegalname/], ['invoiceNo', /^invoicenumber/], ['invoiceDate', /^invoicedate/],
  ['taxable', /^taxablevalue/], ['igst', /^integratedtax/], ['cgst', /^centraltax/], ['sgst', /^stateuttax/],
];

/** "05/11/2026", "05-11-2026", "05-Nov-2026" or a real date cell → 2026-11-05. */
function portalDate(t: string): string | null {
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t);
  if (m) return isoDate(`${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`);
  const w = /^(\d{1,2})[/-]([A-Za-z]{3})[a-z]*[/-](\d{4})$/.exec(t);
  const month = w ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(w[2]!.toLowerCase()) / 3 + 1 : 0;
  if (w && Number.isInteger(month) && month > 0) return isoDate(`${w[3]}-${String(month).padStart(2, '0')}-${w[1]!.padStart(2, '0')}`);
  return isoDate(t.slice(0, 10));
}

export async function readGstr2b(data: Buffer): Promise<Gstr2bRow[]> {
  if (data.length === 0 || data.length > MAX_FILE_BYTES) throw new FlowError(400, 'The file is empty or larger than 5 MB.');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    throw new FlowError(400, 'This file could not be read as Excel. Download the GSTR-2B from the portal as an Excel (.xlsx) file.');
  }
  const ws = wb.worksheets.find((w) => key(w.name) === 'b2b');
  if (!ws) throw new FlowError(400, 'The file has no sheet named B2B. Download the GSTR-2B details from the portal as Excel (RP03).');
  const at = new Map<keyof Gstr2bRow, number>();
  let last = 0;
  for (let r = 1; r <= Math.min(ws.rowCount, 20); r++) {
    ws.getRow(r).eachCell((cell, col) => {
      const hit = HEADINGS.find(([k, re]) => !at.has(k) && re.test(key(cellText(cell.value))));
      if (!hit) return;
      at.set(hit[0], col);
      last = r;
    });
    if (at.size === HEADINGS.length) break;
  }
  const missing = HEADINGS.filter(([k]) => !at.has(k) && k !== 'supplier');
  if (missing.length) throw new FlowError(400, `The B2B sheet has no column for: ${missing.map(([k]) => ({ gstin: 'GSTIN of supplier', supplier: '', invoiceNo: 'Invoice number', invoiceDate: 'Invoice date', taxable: 'Taxable value', igst: 'Integrated tax', cgst: 'Central tax', sgst: 'State/UT tax' })[k]).join(', ')} (RP03).`);
  const cell = (r: number, k: keyof Gstr2bRow) => (at.has(k) ? cellText(ws.getRow(r).getCell(at.get(k)!).value) : '');
  const rows = new Map<string, Gstr2bRow>();
  const bad: string[] = [];
  for (let r = last + 1; r <= ws.rowCount; r++) {
    const gstin = cell(r, 'gstin').toUpperCase().replace(/\s/g, '');
    const invoiceNo = cell(r, 'invoiceNo');
    if (!gstin && !invoiceNo) continue;
    const amounts = (['taxable', 'igst', 'cgst', 'sgst'] as const).map((k) => roundedText(cell(r, k).replace(/[,₹\s]/g, '') || '0', 2));
    const invoiceDate = portalDate(cell(r, 'invoiceDate'));
    if (!/^[0-9A-Z]{15}$/.test(gstin) || !invoiceNo || invoiceNo.length > 40 || !invoiceDate || amounts.includes(null)) {
      bad.push(`row ${r}`);
      continue;
    }
    const [taxable, igst, cgst, sgst] = amounts as [string, string, string, string];
    // An invoice with two GST rates has two rows on the portal: one here, added up.
    const k = `${gstin}|${invoiceNo.toUpperCase().replace(/\s/g, '')}|${invoiceDate}`;
    const add = (a: string, b: string) => fromPaise(paise(a) + paise(b));
    const was = rows.get(k);
    rows.set(k, was ? { ...was, taxable: add(was.taxable, taxable), igst: add(was.igst, igst), cgst: add(was.cgst, cgst), sgst: add(was.sgst, sgst) }
      : { gstin, supplier: cell(r, 'supplier').slice(0, 200) || null, invoiceNo, invoiceDate, taxable, igst, cgst, sgst });
    if (rows.size > MAX_ROWS) throw new FlowError(400, `The file has more than ${MAX_ROWS} invoices.`);
  }
  if (bad.length) throw new FlowError(422, `Nothing is imported: ${bad.slice(0, 10).join(', ')}${bad.length > 10 ? ` and ${bad.length - 10} more` : ''} of the B2B sheet has no proper GSTIN, invoice number, date or amount (RP03).`);
  if (rows.size === 0) throw new FlowError(422, 'The B2B sheet has no invoice (RP03).');
  return [...rows.values()];
}

export function registerGstr2bRoutes(app: FastifyInstance): void {
  const month = (v: unknown) => isoDate(`${clean(v)}-01`);
  async function check(m: string) {
    const { rows } = await app.db.query(
      `SELECT result, gstin, supplier, invoice_no AS "invoiceNo", to_char(invoice_date, 'YYYY-MM-DD') AS "invoiceDate", bill_id::int AS "billId", bill_no AS "billNo", portal_taxable::text AS "portalTaxable",
              portal_gst::text AS "portalGst", bill_taxable::text AS "billTaxable", bill_gst::text AS "billGst"
         FROM erp.gstr2b_check($1::date) ORDER BY array_position(ARRAY['differs', 'no_bill', 'not_on_portal', 'matched'], result), supplier, invoice_date, invoice_no`, [m]);
    return rows.map((r) => ({ ...r, resultLabel: GSTR2B_WORDS[r.result as string] })) as Record<string, unknown>[];
  }
  app.get<{ Querystring: { month?: string } }>('/gst-check', { config: { permission: READ } }, async (request) => {
    const files = (await app.db.query(
      `SELECT to_char(i.month, 'YYYY-MM') AS month, i.file_name AS "fileName", u.full_name AS "importedBy", to_char(i.imported_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "importedOn", (SELECT count(*)::int FROM erp.gstr2b_row WHERE import_id = i.id) AS invoices
         FROM erp.gstr2b_import i JOIN erp.app_user u ON u.id = i.imported_by ORDER BY i.id DESC LIMIT 24`)).rows;
    const m = month(request.query.month) ?? month(files[0]?.month);
    const rows = m && files.some((f) => f.month === m.slice(0, 7)) ? await check(m) : [];
    return { month: m?.slice(0, 7) ?? null, files, rows, counts: Object.entries(GSTR2B_WORDS).map(([k, label]) => ({ key: k, label, n: rows.filter((r) => r.result === k).length })), may: { import: may(request, 'purchase.bill.create') } };
  });
  app.get<{ Querystring: { month?: string } }>('/gst-check/export.xlsx', { config: { permission: READ } }, async (request, reply) => {
    const m = month(request.query.month);
    if (!m) throw new FlowError(400, 'Choose the month.');
    return sendWorkbook(reply, `gstr2b-${m.slice(0, 7)}.xlsx`, 'GSTR-2B check', [['Result', 'resultLabel'], ['GSTIN', 'gstin'], ['Supplier', 'supplier'], ['Invoice', 'invoiceNo'], ['Date', 'invoiceDate'], ['Our bill', 'billNo'],
      ['Portal value (₹)', 'portalTaxable'], ['Portal GST (₹)', 'portalGst'], ['Our value (₹)', 'billTaxable'], ['Our GST (₹)', 'billGst']], await check(m));
  });
  app.post<{ Body: Body }>('/gst-check', { bodyLimit: 7 * 1024 * 1024, config: { permission: 'purchase.bill.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const m = month(request.body.month);
    if (!m) throw new FlowError(400, 'Choose the month of the GSTR-2B file.');
    const rows = await readGstr2b(Buffer.from(String(request.body.fileBase64 ?? ''), 'base64'));
    await withActor(app.db, actorOf(request), async (db) => {
      const id = (await db.query<{ id: number }>('INSERT INTO erp.gstr2b_import (company_id, month, file_name, imported_by) VALUES ($1, $2::date, $3, $4) RETURNING id::int AS id',
        [await companyId(db), m, clean(request.body.fileName).slice(0, 200) || 'gstr2b.xlsx', request.user!.id])).rows[0]!.id;
      await db.query(`INSERT INTO erp.gstr2b_row (import_id, gstin, supplier, invoice_no, invoice_date, taxable, igst, cgst, sgst)
        SELECT $1, x.gstin, x.supplier, x."invoiceNo", x."invoiceDate", x.taxable, x.igst, x.cgst, x.sgst
          FROM jsonb_to_recordset($2::jsonb) AS x(gstin text, supplier text, "invoiceNo" text, "invoiceDate" date, taxable numeric, igst numeric, cgst numeric, sgst numeric)`, [id, JSON.stringify(rows)]);
    }).catch(rethrowDb);
    return reply.code(201).send({ invoices: rows.length, month: m.slice(0, 7) });
  });
}
