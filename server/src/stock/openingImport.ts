// Opening stock from Excel (N11), Phase 3b1. The same three steps as every import, and the same rules as the
// opening-stock form (stock/rules.ts checkOpeningRow, and the database's own erp.opening_line_problem):
//
//   read   → the file's columns and a proposed mapping
//   check  → every row checked: product, size or length, weight, a rack in use, old marking; heat number and
//            MTC are optional and listed as "missing"; nothing saved
//   commit → the ready rows become ONE draft opening-stock batch. It counts only after Stores approves it
//            (opening_stock.approve, on the version reviewed); then each row gets its bar number. Its value (rate
//            per kg of each item) is entered and approved by the Accounts head or an Owner.
//
// Importing needs opening_stock.approve (Stores, Owners — owner, 13 Nov 2026); the value comes separately.

import ExcelJS from 'exceljs';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { dbRefusalMessage } from '../parties/common.js';
import { addSheet, workbookBuffer } from '../parties/excel.js';
import { EXAMPLE_MARK, MAX_FILE_BYTES, type FieldDef, type Mapping, type RowResult, type RowStatus, type Sheet, type SheetRow } from '../parties/importer.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { cleanFieldMapping, proposeFieldMapping, readExcelWithFields, valuesOfFields } from '../tax/taxImport.js';
import { activeRacks, checkOpeningRow, loadStockProducts, LOCATION_WORDS, LOCATIONS, openingMissing, openingProblems, saveOpeningRows, type Location, type OpeningRowInput } from './rules.js';

export type OpeningKind = 'opening_stock';
export const OPENING_KIND_PATHS: Record<string, OpeningKind> = { 'opening-stock': 'opening_stock' };

export const OPENING_FIELDS: FieldDef[] = [
  { key: 'product', label: 'Product code', required: true, help: 'The product’s code in the ERP, for example P-00012 (see the Products sheet).', example: `${EXAMPLE_MARK} — P-00001`, synonyms: ['product', 'product code', 'item code', 'code'] },
  { key: 'pieces', label: 'Pieces', required: false, help: 'How many pieces under this one number. Empty = 1. More than 1 is a bundle of small pieces (Q01).', example: '1', synonyms: ['pieces', 'pcs', 'qty pieces', 'nos'] },
  { key: 'lengthMm', label: 'Length (mm)', required: false, help: 'Bars, pipes, blocks and plates: the length of each piece in mm. Empty for rings and circles (a fixed size).', example: '3000', synonyms: ['length', 'length mm', 'l mm', 'l'] },
  { key: 'widthMm', label: 'Width (mm) — plates only', required: false, help: 'Plates only: the width of each piece in mm (the thickness is the product’s).', example: '', synonyms: ['width', 'width mm', 'w mm', 'w'] },
  { key: 'weightKg', label: 'Weight (kg)', required: true, help: 'The weight of this row in kg, at most 3 decimals.', example: '46.230', synonyms: ['weight', 'weight kg', 'kg', 'qty kg'] },
  { key: 'location', label: 'Location', required: false, help: 'Main stock, QC hold, Samples or Rejected — return to vendor. Empty = Main stock. Only Main stock is ever sold.', example: 'Main stock', synonyms: ['location', 'stock location'] },
  { key: 'rack', label: 'Rack code', required: true, help: 'A rack in use, by its code, for example W-A/R12/C3 (see the Racks sheet).', example: 'W-A/R01/C1', synonyms: ['rack', 'rack code', 'bin'] },
  { key: 'heatNo', label: 'Heat number', required: false, help: 'Optional. A row without one is listed as “Heat number missing”.', example: 'H-1234', synonyms: ['heat', 'heat no', 'heat number'] },
  { key: 'oldMarking', label: 'Old marking', required: false, help: 'Optional: what is already painted on the bar (an old number or code). Kept and searchable in Stock.', example: 'A-117', synonyms: ['old marking', 'marking', 'old number', 'old code', 'painted'] },
  { key: 'mtcRequired', label: 'MTC required', required: false, help: 'Optional: Yes when this piece must have an MTC that is not on file yet — it is marked “MTC pending”. Empty = no.', example: '', synonyms: ['mtc required', 'mtc needed', 'needs mtc'] },
  { key: 'mtcRef', label: 'MTC reference', required: false, help: 'Optional: the mill test certificate number. A row without one is listed as “MTC missing”.', example: '', synonyms: ['mtc', 'mtc ref', 'mtc no', 'test certificate'] },
];

// ---------- the parity lists (a green Check never fails at Import) ----------

/** Every table this import writes. */
export const OPENING_IMPORT_TABLES = ['opening_stock_batch', 'opening_stock_line'];

/** Every unique rule on them, and how Check keeps Import from hitting it. */
export const OPENING_IMPORT_UNIQUE_RULES: Record<string, { checkedAgainstErp: string; checkedInFile: string }> = {
  opening_stock_line_no_uq: { checkedAgainstErp: 'by construction: a new batch, rows numbered 1, 2, 3 …', checkedInFile: 'by construction: each green row gets the next number' },
};

/** Every CHECK constraint on them, and the shared rule in stock/rules.ts (the form's too) that covers it. */
export const OPENING_IMPORT_CHECK_RULES: Record<string, string> = {
  opening_stock_batch_approved: 'by construction: the import makes a draft batch, approved later by Stores (opening_stock.approve)',
  opening_stock_batch_value_status_check: 'by construction: value "pending" (the value part is approved separately)',
  opening_stock_batch_valued: 'by construction: the value is not approved by the import',
  opening_stock_batch_cancel_reason: 'by construction: the import makes a draft batch',
  opening_stock_batch_file_length: 'by construction: the file name is cut to 255 characters',
  opening_stock_batch_note_length: 'by construction: the import writes no note',
  opening_stock_batch_reason_length: 'by construction: the import writes no reason',
  opening_stock_batch_source_check: 'by construction: source "import"',
  opening_stock_batch_status_check: 'by construction: status "draft"',
  opening_stock_line_heat_length: 'checkOpeningRow: the heat number at most 40 characters',
  opening_stock_line_length_check: 'checkOpeningRow: parseMm (more than 0)',
  opening_stock_line_location_check: 'checkOpeningRow / locationOf: Main stock, QC hold, Samples or Rejected',
  opening_stock_line_mtc_length: 'checkOpeningRow: the MTC reference at most 80 characters',
  opening_stock_line_no_check: 'by construction: at most 5000 rows (MAX_ROWS)',
  opening_stock_line_pieces_check: 'checkOpeningRow: parseCount (1 to 100000)',
  opening_stock_line_old_marking_length: 'checkOpeningRow: the old marking at most 40 characters',
  opening_stock_line_weight_check: 'checkOpeningRow: parseKgValue (more than 0)',
  opening_stock_line_width_check: 'checkOpeningRow: parseMm (more than 0)',
};

/** Every trigger that can refuse a row on them (activity-log triggers aside). */
export const OPENING_IMPORT_TRIGGER_RULES: Record<string, string> = {
  opening_stock_batch_guard: 'the import needs opening_stock.approve (route); it inserts a draft batch with its value pending',
  opening_stock_batch_no_delete: 'by construction: the import never deletes',
  opening_stock_line_guard: 'checkOpeningRow (an active product, a rack in use) and openingProblems (erp.opening_line_problem, the database\'s own size check); opening_stock.approve (route)',
  zz_opening_stock_batch_review_guard: 'never refuses an insert: it guards the Owner\'s approval (reviewed version)',
  zz_opening_stock_batch_row_version: 'never refuses: it raises the record’s version on a change; the import inserts',
  zz_opening_stock_line_row_version: 'never refuses: it raises the record’s version on a change; the import inserts',
};

// ---------- reading ----------

export async function readOpeningFile(fileName: string, data: Buffer): Promise<Sheet> {
  if (data.length === 0) throw new FlowError(400, 'The file is empty.');
  if (data.length > MAX_FILE_BYTES) throw new FlowError(400, 'The file is larger than 5 MB. Split it into smaller files.');
  if (!fileName.toLowerCase().endsWith('.xlsx')) throw new FlowError(400, 'Use the Excel template for this import (download it on this screen) and save it as .xlsx.');
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new FlowError(400, 'This is not an Excel .xlsx file. In Excel, use Save As → “Excel Workbook (.xlsx)”.');
  const sheet = await readExcelWithFields(data, OPENING_FIELDS);
  return { ...sheet, source: 'excel' };
}

export const proposeOpeningMapping = (sheet: Sheet): Mapping => proposeFieldMapping(OPENING_FIELDS, sheet);
export const cleanOpeningMapping = (sheet: Sheet, raw: unknown): Mapping => cleanFieldMapping(OPENING_FIELDS, sheet, raw);

// ---------- check ----------

/** "Main stock", "QC hold", "samples", "Rejected" … → the location key; null when not one of them. */
export function locationOf(text: string): Location | null {
  const t = text.toLowerCase().replace(/[^a-z]/g, '');
  if (!t) return 'main';
  for (const l of LOCATIONS) {
    const words = LOCATION_WORDS[l].toLowerCase().replace(/[^a-z]/g, '');
    if (t === l.replace('_', '') || t === words || words.startsWith(t)) return l;
  }
  return null;
}

export interface OpeningCheckOutcome {
  results: RowResult[];
  counts: Record<RowStatus, number>;
  plan: { row: number; line: OpeningRowInput }[];
}

/** A batch from a file of this name still waiting or approved: importing it again would count its stock twice. */
async function earlierBatch(db: Db, fileName: string): Promise<{ id: number; status: string } | null> {
  const r = await db.query<{ id: number; status: string }>(`SELECT id::int AS id, status FROM erp.opening_stock_batch WHERE file_name = $1 AND status <> 'cancelled' ORDER BY id LIMIT 1`, [fileName.slice(0, 255)]);
  return r.rows[0] ?? null;
}

export async function checkOpeningSheet(db: Db, sheet: Sheet, mapping: Mapping, fileName: string): Promise<OpeningCheckOutcome> {
  const results: RowResult[] = [];
  const rows = sheet.rows.map((r) => ({ row: r, v: valuesOfFields(OPENING_FIELDS, r, mapping) }));
  const codes = [...new Set(rows.map(({ v }) => clean(v.product).toUpperCase()).filter(Boolean))];
  const ids = codes.length ? (await db.query<{ id: number; code: string }>('SELECT id::int AS id, upper(code) AS code FROM erp.product WHERE upper(code) = ANY ($1)', [codes])).rows : [];
  const idByCode = new Map(ids.map((r) => [r.code, r.id]));
  const products = await loadStockProducts(db, ids.map((r) => r.id));
  const racks = await activeRacks(db);
  const checked: { r: RowResult; line: OpeningRowInput }[] = [];
  for (const { row, v } of rows) {
    const r: RowResult = { rowNumber: row.rowNumber, status: 'ready', label: `${v.product} ${v.rack}`.trim(), gstin: '', reasons: [], note: null, values: v };
    results.push(r);
    const skip = skipReason(v, row);
    if (skip) {
      r.status = 'skipped';
      r.reasons.push(skip);
      continue;
    }
    const errors: FieldErrors = {};
    const productId = idByCode.get(clean(v.product).toUpperCase());
    if (!productId && clean(v.product)) errors.product = `No product ${clean(v.product)} in the ERP: use a code from the Products sheet.`;
    const location = locationOf(clean(v.location));
    if (!location) errors.location = `“${clean(v.location)}” is not a location: write Main stock, QC hold, Samples or Rejected.`;
    const rackCode = clean(v.rack).toUpperCase().replace(/\s+/g, '');
    const rackId = rackCode ? racks.byCode.get(rackCode) : undefined;
    // The row is named by its product (code and description) and rack, so a problem row is easy to find in the file.
    const known = productId ? products.get(productId) : undefined;
    if (known) r.label = `${known.code} ${known.label} — ${rackCode || 'no rack'}`;
    if (!rackCode) errors.rack = 'Enter the rack code (Q11).';
    else if (rackId === undefined) errors.rack = `No rack ${rackCode} in use: use a code from the Racks sheet (Q11).`;
    const raw = { pieces: clean(v.pieces) || '1', lengthMm: v.lengthMm, widthMm: v.widthMm, weightKg: v.weightKg, location: location ?? 'main', rackId: rackId ?? '', heatNo: v.heatNo, mtcRef: v.mtcRef, mtcRequired: v.mtcRequired, oldMarking: v.oldMarking };
    const line = errors.product || !clean(v.product) ? null : checkOpeningRow(raw, 'row', products.get(productId!), racks.ids, errors);
    if (!clean(v.product)) errors.product = 'Enter the product code, for example P-00012.';
    // The rack messages above say it better than the form's “choose the rack”.
    if (errors.rack) delete errors['row.rackId'];
    if (!line || Object.keys(errors).length) {
      r.status = 'problem';
      r.reasons.push(...new Set(Object.values(errors)));
      continue;
    }
    r.label = `${products.get(line.productId)!.code} ${products.get(line.productId)!.label} — ${rackCode}`;
    const missing = openingMissing(line);
    if (missing.length) r.note = missing.join(', ');
    checked.push({ r, line });
  }
  // The database's own size check (erp.opening_line_problem), for all rows in one go.
  const problems = await openingProblems(db, checked.map((c) => c.line));
  const plan: OpeningCheckOutcome['plan'] = [];
  checked.forEach(({ r, line }, i) => {
    if (problems[i]) {
      r.status = 'problem';
      r.reasons.push(problems[i]!);
      return;
    }
    plan.push({ row: r.rowNumber, line });
  });
  // Check shows what Import would refuse: the same file already imported (N11, Check = Import).
  const earlier = await earlierBatch(db, fileName);
  if (earlier) {
    for (const p of plan) {
      const r = results.find((x) => x.rowNumber === p.row)!;
      r.status = 'exists';
      r.note = `Already imported from ${fileName} as opening-stock batch #${earlier.id} (${earlier.status === 'approved' ? 'approved' : 'waiting for an Owner'}); importing it again would count the stock twice. Cancel that batch first if it was wrong.`;
    }
    plan.length = 0;
  }
  const counts: Record<RowStatus, number> = { ready: 0, problem: 0, exists: 0, skipped: 0 };
  for (const r of results) counts[r.status]++;
  return { results, counts, plan };
}

function skipReason(v: Record<string, string>, row: SheetRow): string | null {
  if (Object.values(row.cells).some((c) => c.includes(EXAMPLE_MARK))) return 'The template’s example row.';
  if (Object.values(v).every((x) => !x)) return 'An empty row.';
  return null;
}

// ---------- commit: one draft batch for the Owner to approve ----------

export async function commitOpeningImport(db: Db, sheet: Sheet, mapping: Mapping, ctx: { userId: number }, fileName: string): Promise<{ openingBatchId: number; imported: number; exists: number; problems: number; skipped: number }> {
  // The same check as Check (the same file already imported leaves no row ready).
  const outcome = await checkOpeningSheet(db, sheet, mapping, fileName);
  if (outcome.plan.length === 0) throw new FlowError(409, 'There are no rows ready to import.');
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.opening_stock_batch (company_id, source, file_name, created_by) VALUES ((SELECT id FROM erp.company ORDER BY id LIMIT 1), 'import', $1, $2) RETURNING id::int AS id`,
    [fileName.slice(0, 255), ctx.userId],
  );
  const batchId = rows[0]!.id;
  await db.query(`SELECT set_config('erp.reason', $1, true)`, [`Opening stock import: ${fileName.slice(0, 200)}`]);
  try {
    await saveOpeningRows(db, batchId, outcome.plan.map((p) => p.line));
  } catch (err) {
    const why = dbRefusalMessage(err) ?? 'the database refused it';
    throw new FlowError(409, `Nothing was imported: ${why.replace(/\.$/, '')}. Check the file again.`);
  }
  return { openingBatchId: batchId, imported: outcome.plan.length, exists: 0, problems: outcome.counts.problem, skipped: outcome.counts.skipped };
}

// ---------- the template and the problem rows ----------

export async function openingTemplateWorkbook(db: Db): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const example = Object.fromEntries(OPENING_FIELDS.map((f) => [f.key, f.example]));
  const ws = addSheet(wb, 'Opening stock', OPENING_FIELDS.map((f) => [f.label, f.key]), [example]);
  OPENING_FIELDS.forEach((f, i) => {
    if (f.required) ws.getRow(1).getCell(i + 1).font = { bold: true, color: { argb: 'FF0B2A5B' } };
  });
  ws.getRow(2).font = { italic: true, color: { argb: 'FFB42318' } };
  const help = wb.addWorksheet('How to fill');
  help.columns = [
    { header: 'Column', key: 'label', width: 32 },
    { header: 'Required?', key: 'required', width: 12 },
    { header: 'What to write', key: 'help', width: 90 },
  ];
  help.getRow(1).font = { bold: true };
  help.addRow({ label: 'Row 2 of the first sheet', required: '', help: `An example. Delete it, or leave it: a row containing “${EXAMPLE_MARK}” is never imported.` });
  help.addRow({ label: 'One row = one piece', required: '', help: 'Each row becomes one stock piece with its own bar number (YYMMDD + serial, like 261113001) once Stores approves the batch (N11). Several small pieces may share one number: a bundle. The rate per kg of each item is entered afterwards by the Accounts head or an Owner.' });
  for (const f of OPENING_FIELDS) help.addRow({ label: f.label, required: f.required ? 'Yes' : '', help: f.help });
  help.getColumn('help').alignment = { wrapText: true, vertical: 'top' };
  const products = wb.addWorksheet('Products');
  products.columns = [{ header: 'Product code', key: 'code', width: 16 }, { header: 'Product', key: 'label', width: 40 }, { header: 'Size to give', key: 'size', width: 40 }];
  products.getRow(1).font = { bold: true };
  const { rows } = await db.query<{ code: string; label: string; kind: string }>(
    `SELECT p.code, erp.product_label(p.id) AS label, CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS kind
       FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.is_active ORDER BY p.code`,
  );
  for (const p of rows) products.addRow({ code: p.code, label: p.label, size: p.kind === 'length' ? 'Length (mm)' : p.kind === 'plate' ? 'Width and length (mm)' : 'None — a fixed size, counted in pieces' });
  const racks = wb.addWorksheet('Racks');
  racks.columns = [{ header: 'Rack code', key: 'code', width: 18 }, { header: 'Name', key: 'name', width: 30 }, { header: 'Area', key: 'area', width: 24 }];
  racks.getRow(1).font = { bold: true };
  for (const r of (await db.query<{ code: string; name: string; area: string }>('SELECT code, name, area FROM erp.rack WHERE is_active ORDER BY code')).rows) racks.addRow(r);
  return workbookBuffer(wb);
}

export async function openingProblemsWorkbook(results: RowResult[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const rows = results.filter((r) => r.status === 'problem').map((r) => ({ ...r.values, __row: r.rowNumber, __reason: r.reasons.join(' ') }));
  addSheet(wb, 'Opening stock', [...OPENING_FIELDS.map((f) => [f.label, f.key] as [string, string]), ['Row in your file', '__row'], ['Reason', '__reason']], rows);
  return workbookBuffer(wb);
}
