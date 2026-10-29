// Import HSN/SAC codes with their GST rates, charges, Tally ledgers and Tally
// stock items (Phase 2b1: G04, G08, TL05, TL06) — the same three steps as the
// customer and vendor import (C16, V12):
//
//   read   → the file's columns and a proposed mapping (shown on screen)
//   check  → every row through exactly the same rules as the forms (tax/rules.ts),
//            against the ERP and against earlier rows of the file; nothing saved
//   commit → the ready rows in one transaction (all or none), as one import batch
//
// HSN codes and charges come from our Excel template; Tally ledgers and stock
// items from Tally's own export (XML, or the list exported to Excel).

import ExcelJS from 'exceljs';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { dbRefusalMessage } from '../parties/common.js';
import { addSheet, workbookBuffer } from '../parties/excel.js';
import {
  cellText,
  dbLower,
  EXAMPLE_MARK,
  findTagged,
  MAX_FILE_BYTES,
  MAX_ROWS,
  norm,
  parseTallyXml,
  xmlText,
  type FieldDef,
  type Lower,
  type Mapping,
  type RowResult,
  type RowStatus,
  type Sheet,
  type SheetRow,
} from '../parties/importer.js';
import { clean } from '../parties/rules.js';
import {
  checkCharge,
  checkCode,
  checkLedger,
  checkStockItem,
  GST_RATES,
  loadTaxLookups,
  normaliseChargeCode,
  normaliseCode,
  parseDay,
  rateLabel,
  UNITS,
  USE_LABELS,
  type Charge,
  type StockItem,
} from './rules.js';
import { insertCharge, insertCode, insertLedger, insertStockItem } from './store.js';

export type TaxKind = 'hsn' | 'charge' | 'tally_ledger' | 'tally_stock_item';
/** The import screen's address for each kind: /imports/hsn-codes, /imports/charges … */
export const TAX_KIND_PATHS: Record<string, TaxKind> = { 'hsn-codes': 'hsn', charges: 'charge', 'tally-ledgers': 'tally_ledger', 'stock-items': 'tally_stock_item' };
export const TAX_TEMPLATES: TaxKind[] = ['hsn', 'charge'];

export interface TaxCtx {
  userId: number;
  /**
   * tax.approve (Owners, Accounts head — owner, 26 Oct 2026): codes imported as verified, and rate lines that are
   * usable at once. Without it, a code comes in provisional with at most one rate line, as a proposal.
   */
  mayApprove: boolean;
  /** company.settings (Owners): the charges file may carry the CA's confirmation (owner, 26 Oct 2026). */
  mayConfirmCa: boolean;
  /** Today (YYYY-MM-DD) by the server's clock: the CA's date cannot be later. */
  today: string;
}

const yesNoHelp = 'Yes or No (empty = No).';
export const TAX_FIELDS: Record<TaxKind, FieldDef[]> = {
  hsn: [
    { key: 'code', label: 'HSN / SAC code', required: true, help: 'HSN: 4, 6 or 8 digits. SAC: 6 digits. Spaces and dots are removed (7228 30 19 → 72283019).', example: `${EXAMPLE_MARK} — 7228`, synonyms: ['hsn', 'hsn code', 'hsn/sac', 'hsn / sac', 'sac', 'sac code', 'code'] },
    { key: 'kind', label: 'HSN or SAC', required: false, help: 'HSN for goods, SAC for services. Empty: a 6-digit code starting with 99 is a SAC, anything else an HSN.', example: 'HSN', synonyms: ['type', 'kind', 'goods or services'] },
    { key: 'description', label: 'Description', required: true, help: 'What the code covers. On every row of the code, the same.', example: 'Bars and rods of other alloy steel', synonyms: ['description', 'desc', 'details'] },
    { key: 'rate', label: 'GST rate %', required: false, help: `One of ${GST_RATES.map(rateLabel).join(', ')}. One row per rate line: a code whose rate changed has one row per rate, each with its start date.`, example: '18', synonyms: ['gst rate', 'gst %', 'rate', 'gst rate %', 'tax rate', 'igst rate'] },
    { key: 'from', label: 'Rate from (date)', required: false, help: 'The date the rate starts, for example 01-07-2017. Needed with a rate. The line runs until the next row’s date.', example: '01-07-2017', synonyms: ['from', 'rate from', 'effective from', 'applicable from', 'w.e.f.', 'wef', 'from date'] },
    { key: 'verified', label: 'Verified (Yes/No)', required: false, help: `${yesNoHelp} Yes only for codes your CA has checked: a provisional code gives no rate on any document (G06).`, example: 'No', synonyms: ['verified', 'status'] },
  ],
  charge: [
    { key: 'code', label: 'Charge code', required: true, help: '2 to 20 letters, digits or dashes, for example FRT. Never changes later.', example: `${EXAMPLE_MARK} — FRT`, synonyms: ['code', 'charge code'] },
    { key: 'name', label: 'Charge name', required: true, help: 'As it appears on bills, for example Freight inward.', example: 'Freight inward', synonyms: ['name', 'charge', 'charge name', 'particulars'] },
    { key: 'sacCode', label: 'SAC code', required: true, help: 'A SAC code already in the ERP and verified, for example 996511.', example: '996511', synonyms: ['sac', 'sac code', 'hsn/sac'] },
    { key: 'appliesTo', label: 'Used on (Purchase / Sales / Both)', required: true, help: 'Purchase, Sales or Both.', example: 'Purchase', synonyms: ['used on', 'applies to', 'use'] },
    { key: 'addToLandedCost', label: 'Add to landed cost (Yes/No)', required: false, help: 'Yes (the default): spread over the bill’s kg as stock cost. No: booked as an expense (Purchase F01).', example: 'Yes', synonyms: ['add to landed cost', 'landed cost'] },
    { key: 'itcBlocked', label: 'GST not claimable (Yes/No)', required: false, help: `${yesNoHelp} Yes when the law blocks the GST credit, for example food (G11). Your CA decides.`, example: 'No', synonyms: ['gst not claimable', 'itc blocked', 'blocked credit'] },
    { key: 'reverseCharge', label: 'Reverse charge (Yes/No)', required: false, help: `${yesNoHelp} Your CA decides which freight is under reverse charge (G10).`, example: 'No', synonyms: ['reverse charge', 'rcm'] },
    { key: 'purchaseLedger', label: 'Purchase ledger (Tally)', required: false, help: 'Optional. The Tally ledger it posts to on purchases, exactly as in Tally (import the ledger list first).', example: '', synonyms: ['purchase ledger', 'tally purchase ledger'] },
    { key: 'salesLedger', label: 'Sales ledger (Tally)', required: false, help: 'Optional. The Tally ledger it posts to on sales.', example: '', synonyms: ['sales ledger', 'tally sales ledger'] },
    { key: 'caNote', label: 'Confirmed by the CA — name or note', required: false, help: 'Optional, Owners only: the CA’s name or note when your CA has already confirmed this charge (G08). Then the SAC and GST ticks are locked. Give the date too.', example: '', synonyms: ['ca note', 'confirmed by the ca', 'ca'] },
    { key: 'caDate', label: 'Confirmed by the CA — date', required: false, help: 'Optional, Owners only: the date the CA confirmed it, for example 20-10-2026 (not in the future).', example: '', synonyms: ['ca date', 'date confirmed by the ca'] },
  ],
  tally_ledger: [
    { key: 'name', label: 'Ledger name', required: true, help: 'Exactly as in Tally.', example: 'Input CGST', synonyms: ['name', 'ledger name', 'ledger', 'particulars'] },
    { key: 'group', label: 'Group (Under)', required: true, help: 'The Tally group, for example Duties & Taxes, Sundry Debtors, Indirect Expenses.', example: 'Duties & Taxes', synonyms: ['group', 'under', 'parent', 'tally group'] },
  ],
  tally_stock_item: [
    { key: 'name', label: 'Stock item name', required: true, help: 'Exactly as in Tally, for example Alloy Steel Bars 7228.', example: 'Alloy Steel Bars 7228', synonyms: ['name', 'stock item', 'item', 'item name', 'particulars'] },
    { key: 'hsnCode', label: 'HSN code', required: true, help: 'A verified HSN code already in the ERP (P14).', example: '7228', synonyms: ['hsn', 'hsn code', 'hsn/sac', 'hsn / sac'] },
    { key: 'unit', label: 'Unit', required: true, help: `One of ${UNITS.join(', ')} (Tally's Kgs, Nos, Pcs, Mtr and Sets are understood).`, example: 'kg', synonyms: ['unit', 'units', 'base units', 'uom'] },
    { key: 'group', label: 'Stock group (Under)', required: false, help: 'In Tally files only; not kept.', example: '', synonyms: ['under', 'group', 'parent', 'stock group'], tallyOnly: true },
  ],
};

export const TAX_SHEET_NAMES: Record<TaxKind, string> = { hsn: 'HSN codes', charge: 'Charges', tally_ledger: 'Ledgers', tally_stock_item: 'Stock items' };
const NOUN: Record<TaxKind, string> = { hsn: 'code', charge: 'charge', tally_ledger: 'ledger', tally_stock_item: 'stock item' };

export function taxTemplateFields(kind: TaxKind): FieldDef[] {
  return TAX_FIELDS[kind].filter((f) => !f.tallyOnly);
}

// ---------- reading a file ----------

export async function readTaxFile(fileName: string, data: Buffer, kind: TaxKind): Promise<Sheet> {
  const lower = fileName.toLowerCase();
  if (data.length === 0) throw new FlowError(400, 'The file is empty.');
  if (data.length > MAX_FILE_BYTES) throw new FlowError(400, 'The file is larger than 5 MB. Split it into smaller files.');
  if (lower.endsWith('.xlsx')) {
    if (data[0] !== 0x50 || data[1] !== 0x4b) throw new FlowError(400, 'This is not an Excel .xlsx file. In Excel, use Save As → “Excel Workbook (.xlsx)”.');
    return readExcel(data, kind);
  }
  if (lower.endsWith('.xml')) {
    if (kind === 'tally_ledger') return readXml(data, 'LEDGER', 'ledger list', (l) => ({ 'Ledger name': name(l), 'Group (Under)': xmlText(l.PARENT) }));
    if (kind === 'tally_stock_item') {
      return readXml(data, 'STOCKITEM', 'list of stock items', (l) => ({
        'Stock item name': name(l),
        'HSN code': hsnIn(l),
        Unit: xmlText(l.BASEUNITS),
        'Stock group (Under)': xmlText(l.PARENT),
      }));
    }
    throw new FlowError(400, 'Use the Excel template for this import (download it on this screen).');
  }
  throw new FlowError(400, 'Only Excel (.xlsx) files and Tally XML (.xml) files can be imported.');
}

function name(l: Record<string, unknown>): string {
  const lang = l['LANGUAGENAME.LIST'] as Record<string, unknown> | undefined;
  return xmlText(l['@_NAME']) || xmlText(l.NAME) || xmlText((lang?.['NAME.LIST'] as Record<string, unknown> | undefined)?.NAME);
}

/** The HSN code of a Tally stock item: in GSTDETAILS.LIST (older releases) or HSNDETAILS.LIST (TallyPrime), the latest entry. */
function hsnIn(item: Record<string, unknown>): string {
  const found: Record<string, unknown>[] = [];
  for (const tag of ['HSNDETAILS.LIST', 'GSTDETAILS.LIST']) findTagged(item, tag, found);
  for (let i = found.length - 1; i >= 0; i--) {
    const t = xmlText(found[i]!.HSNCODE) || xmlText(found[i]!.HSN);
    if (t) return t;
  }
  return xmlText(item.HSNCODE);
}

function readXml(data: Buffer, tag: string, what: string, cells: (l: Record<string, unknown>) => Record<string, string>): Sheet {
  const doc = parseTallyXml(data, what);
  const items: Record<string, unknown>[] = [];
  findTagged(doc, tag, items);
  if (items.length === 0) throw new FlowError(400, `Nothing was found in this XML file. In Tally, export the ${what}.`);
  if (items.length > MAX_ROWS) throw new FlowError(400, `The file has more than ${MAX_ROWS} rows. Export it in parts.`);
  const rows: SheetRow[] = items.map((l, i) => ({ rowNumber: i + 1, cells: cells(l) }));
  return { source: 'tally_xml', headers: Object.keys(rows[0]!.cells), rows };
}

async function readExcel(data: Buffer, kind: TaxKind): Promise<Sheet> {
  return readExcelWithFields(data, TAX_FIELDS[kind]);
}

/** An Excel sheet whose header names some of `fields` (the first row naming two of them; title lines above are skipped). Shared with the grades and products import. */
export async function readExcelWithFields(data: Buffer, fields: FieldDef[]): Promise<Sheet> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    throw new FlowError(400, 'This file could not be read as Excel. Open it in Excel and save it again as “Excel Workbook (.xlsx)”.');
  }
  const ws = wb.worksheets.find((w) => !/how to|lists/i.test(w.name)) ?? wb.worksheets[0];
  if (!ws) throw new FlowError(400, 'The Excel file has no sheet.');
  const known = new Set(fields.flatMap((f) => [norm(f.label), ...f.synonyms.map(norm)]));
  // Tally exports start with a few title lines; the header is the first row that names known columns.
  let headerRow = 0;
  for (let r = 1; r <= Math.min(ws.rowCount, 20) && !headerRow; r++) {
    const values = (ws.getRow(r).values as ExcelJS.CellValue[]).slice(1).map(cellText).filter(Boolean);
    if (values.filter((v) => known.has(norm(v))).length >= 2) headerRow = r;
  }
  if (!headerRow) throw new FlowError(400, 'No column headings were found in the first 20 rows. Use the template, or a Tally list with headings such as Name and Under.');
  const headers: string[] = [];
  const colOf = new Map<number, string>();
  (ws.getRow(headerRow).values as ExcelJS.CellValue[]).forEach((v, col) => {
    const h = cellText(v);
    if (!h || col === 0) return;
    let n = h;
    for (let i = 2; headers.includes(n); i++) n = `${h} (${i})`;
    headers.push(n);
    colOf.set(col, n);
  });
  const rows: SheetRow[] = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: Record<string, string> = {};
    let any = false;
    for (const [col, n] of colOf) {
      const t = cellText(row.getCell(col).value);
      cells[n] = t;
      if (t) any = true;
    }
    if (!any) continue;
    rows.push({ rowNumber: r, cells });
    if (rows.length > MAX_ROWS) throw new FlowError(400, `The file has more than ${MAX_ROWS} rows. Split it into smaller files.`);
  }
  const first = headers[0] ? norm(headers[0]) : '';
  return { source: first === norm(fields[0]!.label) ? 'excel' : 'tally_excel', headers, rows };
}

// ---------- mapping ----------

export function proposeTaxMapping(kind: TaxKind, sheet: Sheet): Mapping {
  return proposeFieldMapping(TAX_FIELDS[kind], sheet);
}

/** Which column feeds which field, by the field's label or one of its synonyms. */
export function proposeFieldMapping(fields: FieldDef[], sheet: Sheet): Mapping {
  const byNorm = new Map(sheet.headers.map((h) => [norm(h), h]));
  const used = new Set<string>();
  const mapping: Mapping = {};
  for (const f of fields) {
    const hit = [f.label, ...f.synonyms].map(norm).map((c) => byNorm.get(c)).find((h) => h && !used.has(h));
    mapping[f.key] = hit ? { column: hit } : null;
    if (hit) used.add(hit);
  }
  return mapping;
}

export function cleanTaxMapping(kind: TaxKind, sheet: Sheet, raw: unknown): Mapping {
  return cleanFieldMapping(TAX_FIELDS[kind], sheet, raw);
}

/** The column choices as sent by the screen, kept only where they name a column of the file (or a short shared value). */
export function cleanFieldMapping(fields: FieldDef[], sheet: Sheet, raw: unknown): Mapping {
  const out: Mapping = {};
  const given = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  for (const f of fields) {
    const e = given[f.key] as Record<string, unknown> | null | undefined;
    if (e && typeof e.column === 'string' && sheet.headers.includes(e.column)) out[f.key] = { column: e.column };
    else if (e && typeof e.value === 'string' && e.value.trim() && e.value.length <= 200) out[f.key] = { value: e.value.trim() };
    else out[f.key] = null;
  }
  return out;
}

function valuesOf(kind: TaxKind, row: SheetRow, mapping: Mapping): Record<string, string> {
  return valuesOfFields(TAX_FIELDS[kind], row, mapping);
}

export function valuesOfFields(fields: FieldDef[], row: SheetRow, mapping: Mapping): Record<string, string> {
  const v: Record<string, string> = {};
  for (const f of fields) {
    const m = mapping[f.key];
    v[f.key] = !m ? '' : 'column' in m ? clean(row.cells[m.column]) : clean(m.value);
  }
  return v;
}

// ---------- the parity lists (a green Check never fails at Import) ----------

/** Every table this import writes. */
export const TAX_IMPORT_TABLES = ['hsn_code', 'hsn_rate', 'charge', 'tally_ledger', 'tally_stock_item'];

/** Every unique rule on them, and how Check keeps Import from hitting it. Compared with the database by importParity.test.ts. */
export const TAX_IMPORT_UNIQUE_RULES: Record<string, { checkedAgainstErp: string; checkedInFile: string }> = {
  hsn_rate_one_proposal: { checkedAgainstErp: 'by construction: only new codes are imported, so none has a proposal yet', checkedInFile: 'checkHsn: without tax.approve, a code\'s second rate row is a problem row (one proposal per code)' },
  hsn_code_code_key: { checkedAgainstErp: '"already in the ERP"', checkedInFile: 'rows of one code are one code; a different description or kind is a problem row ("Row N gives another …")' },
  charge_code_key: { checkedAgainstErp: '"already in the ERP"', checkedInFile: 'problem row ("Same code as row N")' },
  charge_name_uq: { checkedAgainstErp: 'problem row ("… already has this name")', checkedInFile: 'problem row ("Same name as row N")' },
  tally_ledger_name_uq: { checkedAgainstErp: '"already in the ERP" (compared with the database\'s lower())', checkedInFile: 'problem row ("Same ledger name as row N")' },
  tally_stock_item_name_uq: { checkedAgainstErp: '"already in the ERP" (database lower())', checkedInFile: 'problem row ("Same stock item as row N")' },
};

/** Every CHECK and exclusion constraint on them, and the shared rule in tax/rules.ts (the form's too) that covers it. */
export const TAX_IMPORT_CHECK_RULES: Record<string, string> = {
  hsn_code_format: 'checkCode: HSN 4, 6 or 8 digits; SAC 6 (codeFormatProblem)',
  hsn_code_kind_check: 'checkCode: HSN or SAC (kindOf)',
  hsn_code_status_check: 'by construction: provisional, or verified when the file says Yes',
  hsn_description_given: 'checkCode: description required, at most 300 characters',
  hsn_inactive_reason: 'by construction: imported codes are active',
  hsn_verified_by_whom: 'by construction: verified codes are recorded as verified by the person importing',
  hsn_rate_from_list: 'checkRateLine: a rate from GST_RATES (parseRate)',
  hsn_rate_has_start: 'checkRateLine: a valid start date (parseDay)',
  hsn_rate_approved_by_whom: 'by construction: approved_by and approved_at are set together, to the person importing',
  hsn_rate_withdrawn: 'by construction: the import never withdraws a line',
  hsn_rate_no_overlap: 'checkHsn: the lines of one code are sorted by date and each ends the day before the next (addRateLine); two lines with one date are a problem row',
  charge_ca_details: 'caOf(): the CA columns both or neither, the note at most 300 characters, a valid date (owner, 26 Oct 2026)',
  charge_code_format: 'checkCharge: 2 to 20 letters, digits or dashes',
  charge_confirmed_by_whom: 'by construction: confirmed_by and confirmed_at are set together, to the Owner importing',
  charge_inactive_reason: 'by construction: imported charges are active',
  charge_ledgers_match_use: 'checkCharge: no purchase ledger on a sales-only charge, no sales ledger on a purchase-only one',
  charge_name_given: 'checkCharge: name required, at most 100 characters',
  charge_applies_to_check: 'checkCharge: Purchase, Sales or Both (useOf)',
  tally_ledger_group_given: 'checkLedger: group required, at most 200 characters',
  tally_ledger_name_check: 'checkLedger: name required',
  tally_ledger_name_length: 'checkLedger: name at most 200 characters',
  tally_stock_item_inactive_reason: 'by construction: imported stock items are active',
  tally_stock_item_name_given: 'checkStockItem: name required, at most 200 characters',
  tally_stock_item_unit_check: 'checkStockItem: kg, pcs, nos, mtr or set (unitOf)',
};

/** Every trigger that can refuse a row on them (activity-log triggers aside), and how Check keeps a green row from tripping it. */
export const TAX_IMPORT_TRIGGER_RULES: Record<string, string> = {
  hsn_code_guard: 'checkHsn: verified only when the person importing may approve (tax.approve); new codes only (never changes a code or its kind)',
  hsn_code_no_delete: 'by construction: the import never deletes',
  hsn_rate_guard: 'checkHsn: lines of a new code, oldest first, each open until the next (addRateLine); usable only with tax.approve, otherwise one proposal; never edits a line',
  hsn_rate_contiguous: 'by construction: addRateLine ends a usable line only when the next usable one starts the same day',
  hsn_rate_no_delete: 'by construction: the import never deletes',
  charge_guard: 'checkCharge: the SAC is a verified, active SAC code; ledgers are not a customer\'s or vendor\'s (TL04); inserted unconfirmed; caOf(): the CA date not in the future',
  charge_lock: 'caOf(): the CA columns only when the person importing has company.settings; the confirmation is recorded after the insert, changing nothing else',
  charge_code_fixed: 'by construction: the import only adds new charges',
  charge_no_delete: 'by construction: the import never deletes',
  tally_ledger_no_delete: 'by construction: the import never deletes',
  tally_stock_item_guard: 'checkStockItem: a verified, active HSN code',
  tally_stock_item_no_delete: 'by construction: the import never deletes',
  zz_charge_review_guard: 'refuses only an approval that does not say which version was reviewed (013); the import inserts, and records the CA’s confirmation of a charge it has just created with require_reviewed',
  zz_charge_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_hsn_code_review_guard: 'refuses only an approval that does not say which version was reviewed (013); the import inserts, and records the CA’s confirmation of a charge it has just created with require_reviewed',
  zz_hsn_code_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_hsn_rate_review_guard: 'refuses only an approval that does not say which version was reviewed (013); the import inserts, and records the CA’s confirmation of a charge it has just created with require_reviewed',
  zz_hsn_rate_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_tally_ledger_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_tally_stock_item_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
};

// ---------- check ----------

interface Plan {
  hsn: { code: { code: string; kind: 'HSN' | 'SAC'; description: string }; rates: { rate: string; from: string }[]; verified: boolean; approve: boolean; rows: number[] }[];
  charges: { row: number; charge: Charge; ca: { note: string; date: string } | null }[];
  ledgers: { row: number; name: string; group: string }[];
  items: { row: number; item: StockItem }[];
}
export interface TaxCheckOutcome {
  results: RowResult[];
  counts: Record<RowStatus, number>;
  plan: Plan;
}

function counts(results: RowResult[]): Record<RowStatus, number> {
  const c: Record<RowStatus, number> = { ready: 0, problem: 0, exists: 0, skipped: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

const reasonsOf = (errors: Record<string, string>) => Object.values(errors);

function skipReason(v: Record<string, string>, row: SheetRow, kind: TaxKind): string | null {
  if (Object.values(row.cells).some((c) => c.includes(EXAMPLE_MARK))) return 'The template’s example row.';
  const n = kind === 'hsn' || kind === 'charge' ? v.code : v.name;
  if (!n && Object.values(v).every((x) => !x)) return 'An empty row.';
  if (/^(grand\s+)?total$/i.test(v.name ?? '')) return 'A total line of the Tally list.';
  return null;
}

/** The CA's confirmation columns of a charges row (owner, 26 Oct 2026): both or neither; Owners only; a real date, not in the future. */
function caOf(v: Record<string, string>, ctx: TaxCtx): { value: { note: string; date: string } | null } | { error: string } {
  const note = clean(v.caNote);
  const dateText = clean(v.caDate);
  if (!note && !dateText) return { value: null };
  if (!ctx.mayConfirmCa) return { error: 'Only an Owner records the CA’s confirmation: clear the “Confirmed by the CA” columns, and an Owner confirms the charge on screen.' };
  if (!note) return { error: 'Confirmed by the CA: write the CA’s name or note with the date.' };
  if (note.length > 300) return { error: 'Confirmed by the CA: the note is too long (300 characters at most).' };
  const date = parseDay(dateText);
  if (!dateText) return { error: 'Confirmed by the CA: give the date the CA confirmed it.' };
  if (!date) return { error: `Confirmed by the CA: “${dateText}” is not a date. Write it as 20-10-2026.` };
  if (date > ctx.today) return { error: 'Confirmed by the CA: the date cannot be in the future.' };
  return { value: { note, date } };
}

export async function checkTaxSheet(db: Db, kind: TaxKind, sheet: Sheet, mapping: Mapping, ctx: TaxCtx): Promise<TaxCheckOutcome> {
  const lookups = await loadTaxLookups(db);
  const results: RowResult[] = [];
  const plan: Plan = { hsn: [], charges: [], ledgers: [], items: [] };
  const rows = sheet.rows.map((r) => ({ row: r, v: valuesOf(kind, r, mapping) }));
  const names = rows.flatMap(({ v }) => [v.name, v.purchaseLedger, v.salesLedger].filter((x): x is string => Boolean(x)));
  const low: Lower = await dbLower(db, names);
  const result = (row: SheetRow, v: Record<string, string>, label: string): RowResult => {
    const r: RowResult = { rowNumber: row.rowNumber, status: 'ready', label, gstin: '', reasons: [], note: null, values: v };
    results.push(r);
    return r;
  };

  if (kind === 'hsn') {
    // One code may have several rows: one per rate line. They are imported together, or not at all.
    const byCode = new Map<string, { r: RowResult; line: { rate: string; from: string } | null; kind: string; description: string; verified: boolean }[]>();
    // A row that fails its own checks still belongs to its code: the code's other rows are then not imported either.
    const failedRow = new Map<string, number>();
    for (const { row, v } of rows) {
      const code = normaliseCode(v.code);
      const r = result(row, v, `${code || '—'} ${v.description}`.trim());
      const skip = skipReason(v, row, kind);
      if (skip) {
        r.status = 'skipped';
        r.reasons.push(skip);
        continue;
      }
      const { errors, value } = checkCode(v);
      const verifiedText = (v.verified ?? '').toLowerCase();
      const verified = ['yes', 'y', 'verified', 'true'].includes(verifiedText);
      if (verifiedText && !verified && !['no', 'n', 'provisional', 'false'].includes(verifiedText)) errors.verified = 'Verified: write Yes or No.';
      if (verified && !ctx.mayApprove) errors.verified = 'Only an Owner or the Accounts head can import codes as verified: write No; they verify them on screen.';
      if (!value || Object.keys(errors).length) {
        r.status = 'problem';
        r.reasons.push(...reasonsOf(errors));
        if (code && !failedRow.has(code)) failedRow.set(code, row.rowNumber);
        continue;
      }
      if (lookups.codes.has(value.code)) {
        r.status = 'exists';
        r.note = `${lookups.codes.get(value.code)!.kind} ${value.code} is already in the ERP — a rate change is added on the HSN / SAC screen.`;
        continue;
      }
      const list = byCode.get(value.code) ?? [];
      const first = list[0];
      if (first && first.kind !== value.kind) r.reasons.push(`Row ${first.r.rowNumber} gives ${value.code} as ${first.kind}; this row says ${value.kind}.`);
      if (first && first.description !== value.description) r.reasons.push(`Row ${first.r.rowNumber} gives another description for ${value.code}: write the same on every row of the code.`);
      if (first && first.verified !== verified) r.reasons.push(`Row ${first.r.rowNumber} gives another “Verified” for ${value.code}.`);
      const sameDate = value.rate ? list.find((x) => x.line?.from === value.rate!.from) : undefined;
      if (sameDate) r.reasons.push(`Same code and rate date as row ${sameDate.r.rowNumber}.`);
      if (r.reasons.length) r.status = 'problem';
      list.push({ r, line: value.rate, kind: value.kind, description: value.description, verified });
      byCode.set(value.code, list);
    }
    for (const [code, list] of byCode) {
      // In date order, a line with the same rate as the line before is no rate change (the form refuses it too).
      const lines = list.filter((x) => x.line && x.r.status === 'ready').sort((a, b) => a.line!.from.localeCompare(b.line!.from));
      for (let i = 1; i < lines.length; i++) {
        if (lines[i]!.line!.rate === lines[i - 1]!.line!.rate) {
          lines[i]!.r.status = 'problem';
          lines[i]!.r.reasons.push(`Same rate (${rateLabel(lines[i]!.line!.rate)}) as the line before it (row ${lines[i - 1]!.r.rowNumber}): a rate change needs another rate.`);
        }
      }
      // Without tax.approve, a code's single rate line comes in as a proposal (one waits per code).
      const withRate = list.filter((x) => x.line);
      if (!ctx.mayApprove && withRate.length > 1) {
        for (const x of withRate.slice(1)) {
          x.r.status = 'problem';
          x.r.reasons.push(`Only an Owner or the Accounts head can import more than one rate line for a code: import ${code} with its first rate, then propose the change on screen.`);
        }
      }
      const bads = [list.find((x) => x.r.status === 'problem')?.r.rowNumber, failedRow.get(code)].filter((n): n is number => n !== undefined);
      if (bads.length) {
        const badRow = Math.min(...bads);
        for (const x of list) {
          if (x.r.status !== 'ready') continue;
          x.r.status = 'problem';
          x.r.reasons.push(`Row ${badRow} of ${code} has a problem: the rows of a code are imported together.`);
        }
        continue;
      }
      plan.hsn.push({
        code: { code, kind: list[0]!.kind as 'HSN' | 'SAC', description: list[0]!.description },
        rates: list.filter((x) => x.line).map((x) => x.line!),
        verified: list[0]!.verified,
        approve: ctx.mayApprove,
        rows: list.map((x) => x.r.rowNumber),
      });
    }
  }

  if (kind === 'charge') {
    const erp = await db.query<{ code: string; name: string; low: string }>('SELECT code, name, lower(name) AS low FROM erp.charge');
    const erpCodes = new Set(erp.rows.map((c) => c.code));
    const erpNames = new Map(erp.rows.map((c) => [c.low, c]));
    const chargeNames = rows.map(({ v }) => clean(v.name)).filter(Boolean);
    const lowName = await dbLower(db, chargeNames);
    const seenCode = new Map<string, number>();
    const seenName = new Map<string, number>();
    for (const { row, v } of rows) {
      const code = normaliseChargeCode(v.code);
      const r = result(row, v, `${code} ${v.name}`.trim());
      const skip = skipReason(v, row, kind);
      if (skip) {
        r.status = 'skipped';
        r.reasons.push(skip);
        continue;
      }
      const { errors, value } = checkCharge(v, lookups, low);
      if (!value) {
        r.status = 'problem';
        r.reasons.push(...reasonsOf(errors));
        continue;
      }
      if (erpCodes.has(value.code)) {
        r.status = 'exists';
        r.note = `The charge ${value.code} is already in the ERP.`;
        continue;
      }
      const nameKey = lowName(value.name);
      const sameName = erpNames.get(nameKey);
      if (sameName) r.reasons.push(`“${sameName.name}” (${sameName.code}) in the ERP already has this name.`);
      if (seenCode.has(value.code)) r.reasons.push(`Same code as row ${seenCode.get(value.code)}.`);
      if (seenName.has(nameKey)) r.reasons.push(`Same name as row ${seenName.get(nameKey)}.`);
      seenCode.set(value.code, seenCode.get(value.code) ?? row.rowNumber);
      seenName.set(nameKey, seenName.get(nameKey) ?? row.rowNumber);
      if (r.reasons.length) {
        r.status = 'problem';
        continue;
      }
      const ca = caOf(v, ctx);
      if ('error' in ca) {
        r.status = 'problem';
        r.reasons.push(ca.error);
        continue;
      }
      plan.charges.push({ row: row.rowNumber, charge: value, ca: ca.value });
    }
  }

  if (kind === 'tally_ledger') {
    const seen = new Map<string, number>();
    for (const { row, v } of rows) {
      const r = result(row, v, v.name ?? '');
      const skip = skipReason(v, row, kind);
      if (skip) {
        r.status = 'skipped';
        r.reasons.push(skip);
        continue;
      }
      const { errors, value } = checkLedger(v);
      if (!value) {
        r.status = 'problem';
        r.reasons.push(...reasonsOf(errors));
        continue;
      }
      const key = low(value.name);
      const there = lookups.ledgerByName.get(key);
      if (there) {
        r.status = 'exists';
        r.note = there.group === value.group ? null : `In the ERP under “${there.group}”.`;
        continue;
      }
      if (seen.has(key)) {
        r.status = 'problem';
        r.reasons.push(`Same ledger name as row ${seen.get(key)}.`);
        continue;
      }
      seen.set(key, row.rowNumber);
      plan.ledgers.push({ row: row.rowNumber, ...value });
    }
  }

  if (kind === 'tally_stock_item') {
    const erp = await db.query<{ low: string; name: string }>('SELECT lower(name) AS low, name FROM erp.tally_stock_item');
    const erpNames = new Map(erp.rows.map((x) => [x.low, x.name]));
    const seen = new Map<string, number>();
    for (const { row, v } of rows) {
      const r = result(row, v, v.name ?? '');
      const skip = skipReason(v, row, kind);
      if (skip) {
        r.status = 'skipped';
        r.reasons.push(skip);
        continue;
      }
      const { errors, value } = checkStockItem(v, lookups);
      if (!value) {
        r.status = 'problem';
        r.reasons.push(...reasonsOf(errors));
        continue;
      }
      const key = low(value.name);
      if (erpNames.has(key)) {
        r.status = 'exists';
        r.note = `The stock item “${erpNames.get(key)}” is already in the ERP.`;
        continue;
      }
      if (seen.has(key)) {
        r.status = 'problem';
        r.reasons.push(`Same stock item as row ${seen.get(key)}.`);
        continue;
      }
      seen.set(key, row.rowNumber);
      plan.items.push({ row: row.rowNumber, item: value });
    }
  }

  return { results, counts: counts(results), plan };
}

// ---------- commit ----------

export async function commitTaxImport(
  db: Db,
  kind: TaxKind,
  sheet: Sheet,
  mapping: Mapping,
  ctx: TaxCtx,
  fileName: string,
  at: Date,
): Promise<{ batchId: number; imported: number; exists: number; problems: number; skipped: number }> {
  const outcome = await checkTaxSheet(db, kind, sheet, mapping, ctx);
  const ready = outcome.counts.ready;
  if (ready === 0) throw new FlowError(409, 'There are no rows ready to import.');
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::int`,
    [kind, sheet.source, fileName.slice(0, 255), outcome.results.length, ready, outcome.counts.exists, outcome.counts.problem, ctx.userId],
  );
  const batchId = rows[0]!.id;
  await db.query(`SELECT set_config('erp.reason', $1, true)`, [`Import #${batchId}: ${fileName.slice(0, 200)}`]);
  const w = { userId: ctx.userId, batchId };
  let current = 0;
  try {
    for (const c of outcome.plan.hsn) {
      current = c.rows[0]!;
      await insertCode(db, c.code, c.rates, c.verified, c.approve, w, at);
    }
    for (const c of outcome.plan.charges) {
      current = c.row;
      const id = await insertCharge(db, c.charge, w, at);
      // The CA's confirmation, as on the screen: recorded after the charge is saved, by the Owner importing it.
      if (c.ca) {
        // What the Owner reviewed is the file row that was checked; the charge was created from it just now (013).
        await db.query(`SELECT erp.require_reviewed('charge', $1, erp.review_version('charge', $1))`, [id]);
        await db.query('UPDATE erp.charge SET confirmed_by = $2, confirmed_at = $3, ca_note = $4, ca_date = $5 WHERE id = $1', [id, ctx.userId, at, c.ca.note, c.ca.date]);
      }
    }
    for (const l of outcome.plan.ledgers) {
      current = l.row;
      await insertLedger(db, l, w, at);
    }
    for (const s of outcome.plan.items) {
      current = s.row;
      await insertStockItem(db, s.item, w, at);
    }
  } catch (err) {
    const why = dbRefusalMessage(err) ?? 'the database refused it';
    throw new FlowError(409, `Nothing was imported: row ${current} was refused (${why.replace(/\.$/, '')}). Check the file again.`);
  }
  return { batchId, imported: ready, exists: outcome.counts.exists, problems: outcome.counts.problem, skipped: outcome.counts.skipped };
}

// ---------- the template and the problem rows ----------

export async function taxTemplateWorkbook(kind: TaxKind, db: Db): Promise<Buffer> {
  if (!TAX_TEMPLATES.includes(kind)) throw new FlowError(404, 'This list comes from Tally: export it from Tally as XML or Excel.');
  const wb = new ExcelJS.Workbook();
  const fields = taxTemplateFields(kind);
  const example = Object.fromEntries(fields.map((f) => [f.key, f.example]));
  const ws = addSheet(wb, TAX_SHEET_NAMES[kind], fields.map((f) => [f.label, f.key]), [example]);
  fields.forEach((f, i) => {
    if (f.required) ws.getRow(1).getCell(i + 1).font = { bold: true, color: { argb: 'FF0B2A5B' } };
  });
  ws.getRow(2).font = { italic: true, color: { argb: 'FFB42318' } };
  const help = wb.addWorksheet('How to fill');
  help.columns = [
    { header: 'Column', key: 'label', width: 40 },
    { header: 'Required?', key: 'required', width: 12 },
    { header: 'What to write', key: 'help', width: 90 },
    { header: 'Example', key: 'example', width: 30 },
  ];
  help.getRow(1).font = { bold: true };
  help.addRow({ label: 'Row 2 of the first sheet', required: '', help: `An example. Delete it, or leave it: a row containing “${EXAMPLE_MARK}” is never imported.`, example: '' });
  if (kind === 'hsn') help.addRow({ label: 'One row = one rate line', required: '', help: 'A code whose rate changed has one row per rate, each with the date it starts; the description is the same on every row. A code already in the ERP is not changed: add a rate change on the HSN / SAC screen.', example: '' });
  for (const f of fields) help.addRow({ label: f.label, required: f.required ? 'Yes' : '', help: f.help, example: f.example.replace(`${EXAMPLE_MARK} — `, '') });
  help.getColumn('help').alignment = { wrapText: true, vertical: 'top' };
  const lists = wb.addWorksheet('Lists');
  const columns: [string, string[]][] =
    kind === 'hsn'
      ? [['GST rate %', GST_RATES.map(rateLabel)], ['HSN or SAC', ['HSN', 'SAC']]]
      : [
          ['SAC code (verified)', (await db.query<{ t: string }>(`SELECT code || ' — ' || description AS t FROM erp.hsn_code WHERE kind = 'SAC' AND status = 'verified' AND is_active ORDER BY code`)).rows.map((r) => r.t)],
          ['Used on', Object.values(USE_LABELS)],
          ['Tally ledgers (not a party\'s)', (await db.query<{ t: string }>(`SELECT name AS t FROM erp.tally_ledger t WHERE erp.ledger_party(t.id) IS NULL ORDER BY lower(name)`)).rows.map((r) => r.t)],
        ];
  lists.columns = columns.map(([header], i) => ({ header, key: String(i), width: 45 }));
  lists.getRow(1).font = { bold: true };
  const longest = Math.max(...columns.map(([, values]) => values.length));
  for (let r = 0; r < longest; r++) lists.addRow(Object.fromEntries(columns.map(([, values], i) => [String(i), values[r] ?? null])));
  return workbookBuffer(wb);
}

export async function taxProblemsWorkbook(kind: TaxKind, results: RowResult[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const fields = TAX_FIELDS[kind];
  const rows = results.filter((r) => r.status === 'problem').map((r) => ({ ...r.values, __row: r.rowNumber, __reason: r.reasons.join(' ') }));
  addSheet(wb, TAX_SHEET_NAMES[kind], [...fields.map((f) => [f.label, f.key] as [string, string]), ['Row in your file', '__row'], ['Reason', '__reason']], rows);
  return workbookBuffer(wb);
}

export function taxNoun(kind: TaxKind): string {
  return NOUN[kind];
}
