// Import grades (with their other spellings and DIN numbers) and products (all
// twelve shapes, mill lengths, HSN and Tally stock item) — Phase 2b2 (P02–P14,
// C16 pattern). The same three steps as every import:
//
//   read   → the file's columns and a proposed mapping (shown on screen)
//   check  → every row through exactly the same rules as the forms (products/rules.ts,
//            and the database's own erp.size_problem), against the ERP and against
//            earlier rows of the file; nothing saved
//   commit → the ready rows in one transaction (all or none), as one import batch
//
// Both come from our Excel templates, downloaded from the import screen.

import ExcelJS from 'exceljs';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { dbRefusalMessage } from '../parties/common.js';
import { addSheet, workbookBuffer } from '../parties/excel.js';
import { dbLower, EXAMPLE_MARK, MAX_FILE_BYTES, type FieldDef, type Mapping, type RowResult, type RowStatus, type Sheet, type SheetRow } from '../parties/importer.js';
import { clean } from '../parties/rules.js';
import { UNITS } from '../tax/rules.js';
import { cleanFieldMapping, proposeFieldMapping, readExcelWithFields, valuesOfFields } from '../tax/taxImport.js';
import { checkGrade, checkProduct, DIM_KEYS, DIM_LABELS, dimUnit, gradeKey, loadProductLookups, sizeKey, sizeProblems, TRADE_UNITS, type DimKey, type Grade, type Product } from './rules.js';
import { insertGrade, insertProduct } from './store.js';

export type ProductKind = 'grade' | 'product';
/** The import screen's address for each kind: /imports/grades, /imports/products. */
export const PRODUCT_KIND_PATHS: Record<string, ProductKind> = { grades: 'grade', products: 'product' };

export interface ProductImportCtx {
  userId: number;
}

const DIM_SYNONYMS: Record<DimKey, string[]> = {
  dia: ['d', 'dia', 'diameter', 'd mm', 'dia mm'],
  width: ['w', 'width', 'w mm', 'width mm'],
  thickness: ['t', 'thickness', 'thk', 't mm', 'thickness mm'],
  side: ['s', 'side', 's mm', 'side mm'],
  af: ['af', 'a/f', 'across flats', 'af mm'],
  od: ['od', 'outer diameter', 'od mm'],
  id: ['id', 'inner diameter', 'id mm'],
  height: ['h', 'height', 'h mm', 'height mm'],
  wall: ['wall', 'wall thickness', 'wall mm'],
  length: ['l', 'length', 'l mm', 'length mm'],
  kgm: ['kg/m', 'kg per metre', 'weight per metre', 'kg/mtr'],
};
const DIM_EXAMPLES: Partial<Record<DimKey, string>> = { dia: '50' };

export const PRODUCT_FIELDS: Record<ProductKind, FieldDef[]> = {
  grade: [
    { key: 'code', label: 'Grade code', required: true, help: 'As you write it, for example EN31, P20, D2, SS 304. Never changes later.', example: `${EXAMPLE_MARK} — EN31`, synonyms: ['grade', 'code', 'grade code', 'grade name'] },
    { key: 'material', label: 'Material', required: true, help: 'Tool steel, Alloy steel, Carbon steel, Mild steel, Stainless steel, Aluminium, Brass, Copper or Other (or a material an Owner added). It gives the density (P07).', example: 'Alloy steel', synonyms: ['material', 'material type', 'category'] },
    { key: 'din', label: 'DIN number', required: false, help: 'Optional, written like 1.2311 (P04). Grades with the same DIN number are offered as equivalents.', example: '', synonyms: ['din', 'din number', 'w.nr', 'werkstoff'] },
    { key: 'aliases', label: 'Other spellings (aliases)', required: false, help: 'Optional: other ways the grade is written, separated by “;” — for example 535A99; SAE 52100. EN-31, EN 31 and EN31 are already the same and need no alias.', example: '535A99', synonyms: ['aliases', 'alias', 'other names', 'other spellings', 'also known as'] },
    { key: 'description', label: 'Description', required: false, help: 'Optional, at most 200 characters.', example: 'Bearing steel', synonyms: ['description', 'desc', 'remarks'] },
  ],
  product: [
    { key: 'grade', label: 'Grade', required: true, help: 'A grade already in the ERP, by its code or any of its spellings (EN-31 finds EN31).', example: `${EXAMPLE_MARK} — EN31`, synonyms: ['grade', 'grade code'] },
    { key: 'shape', label: 'Shape', required: true, help: 'Round bar, Flat bar, Square bar, Hex bar, Plate, Block, Ring, Circle (disc), Round pipe, Seamless tube, Square pipe, Rectangle pipe, Channel, Angle or Beam.', example: 'Round bar', synonyms: ['shape', 'form'] },
    ...DIM_KEYS.map((k) => ({
      key: `dim_${k}`,
      label: `${DIM_LABELS[k]} (${dimUnit(k)})`,
      required: false,
      help: k === 'kgm' ? 'Channel, Angle and Beam only: the section’s kg per metre from the supplier’s or IS 808 table, at most 3 decimals.' : `Only for the shapes that have it (see the Shapes sheet). In mm, at most 2 decimals.`,
      example: DIM_EXAMPLES[k] ?? '',
      synonyms: DIM_SYNONYMS[k],
    })),
    { key: 'density', label: 'Density g/cm³ (only if not the material’s)', required: false, help: 'Leave empty to use the material’s density (steel 7.85, stainless 7.90 …). Needed for “Other” materials, for example 8.19 for Inconel 718.', example: '', synonyms: ['density', 'density g/cm3', 'specific gravity'] },
    { key: 'hsnCode', label: 'HSN code', required: true, help: 'A verified HSN code already in the ERP, for example 7228.', example: '7228', synonyms: ['hsn', 'hsn code', 'hsn/sac'] },
    { key: 'buyUnit', label: 'Buying unit', required: false, help: `${TRADE_UNITS.join(', ')} (empty = kg). Fills purchase orders (P10).`, example: 'kg', synonyms: ['buying unit', 'purchase unit', 'buy unit'] },
    { key: 'sellUnit', label: 'Selling unit', required: false, help: `${TRADE_UNITS.join(', ')} (empty = kg). Fills sales orders (P10).`, example: 'kg', synonyms: ['selling unit', 'sales unit', 'sell unit'] },
    { key: 'stockUnit', label: 'Stock unit (as in Tally)', required: false, help: `${UNITS.join(', ')} (empty = kg). Must be the Tally stock item’s unit (P14).`, example: 'kg', synonyms: ['stock unit', 'tally unit', 'uom', 'unit'] },
    { key: 'millLengths', label: 'Mill lengths mm (first = default)', required: false, help: 'Bars and pipes: one or more, separated by “;”, for example 5500; 6000 — the first fills purchase orders (P09). Blocks: optional. Empty for plates, rings and circles.', example: '5500; 6000', synonyms: ['mill lengths', 'mill length', 'lengths'] },
    { key: 'reorderLevel', label: 'Reorder level (mm, pieces or kg — by shape)', required: false, help: 'Optional. Its unit is fixed by the shape (P13): mm for bars, pipes and blocks (a whole number); pieces for rings and circles (a whole number); kg for plates (at most 3 decimals). See the Shapes sheet.', example: '30000', synonyms: ['reorder level', 'reorder', 'minimum stock'] },
    { key: 'nesting', label: 'Nesting (Yes/No)', required: false, help: 'Yes for plates that are cut from a nest (CT12). Empty = No.', example: 'No', synonyms: ['nesting'] },
    { key: 'stockItem', label: 'Tally stock item', required: false, help: 'Optional: the Tally stock item’s name, exactly as in Tally; it must have the same HSN and unit (P14).', example: '', synonyms: ['tally stock item', 'stock item', 'tally item'] },
  ],
};
export const PRODUCT_SHEET_NAMES: Record<ProductKind, string> = { grade: 'Grades', product: 'Products' };

// ---------- the parity lists (a green Check never fails at Import) ----------

/** Every table this import writes. */
export const PRODUCT_IMPORT_TABLES = ['grade', 'grade_alias', 'product', 'product_mill_length', 'product_tally_item'];

/** Every unique rule on them, and how Check keeps Import from hitting it. Compared with the database by importParity.test.ts. */
export const PRODUCT_IMPORT_UNIQUE_RULES: Record<string, { checkedAgainstErp: string; checkedInFile: string }> = {
  grade_code_uq: { checkedAgainstErp: '"already in the ERP" (the same spelling, erp.grade_key), or "the same grade as …" when it is another grade\'s alias', checkedInFile: 'problem row ("Same grade as row N")' },
  product_code_key: { checkedAgainstErp: 'by construction: the code is given by the database (P-00001 …)', checkedInFile: 'by construction: the code is given by the database' },
  product_grade_size_uq: { checkedAgainstErp: '"already in the ERP as P-…" (the same grade by any spelling, shape and size: sizeKey = size_key)', checkedInFile: 'problem row ("Same product as row N")' },
  product_mill_length_product_id_length_mm_key: { checkedAgainstErp: 'by construction: only new products get mill lengths', checkedInFile: 'checkProduct: "The mill length … is given twice"' },
};
/** The primary keys a file can break, checked the same way (grade_alias: every spelling belongs to one grade). */
export const PRODUCT_IMPORT_KEY_RULES: Record<string, string> = {
  grade_alias_pkey: 'checkGradeRows: a code or alias that is already a spelling of a grade in the ERP or of an earlier row is a problem row ("… is the same grade as …", "Same spelling as row N")',
};

/** Every CHECK constraint on them, and the shared rule in products/rules.ts (the form's too) that covers it. */
export const PRODUCT_IMPORT_CHECK_RULES: Record<string, string> = {
  grade_code_given: 'checkGrade: code required',
  grade_code_length: 'checkGrade: at most 40 characters, at least one letter or digit',
  grade_description_length: 'checkGrade: at most 200 characters',
  grade_din_format: 'checkGrade: DIN written like 1.2311',
  grade_inactive_reason: 'by construction: imported grades are active',
  grade_alias_key_given: 'checkAlias: at least one letter or digit',
  grade_alias_key_normalised: 'by construction: the key is gradeKey(), as erp.grade_key',
  grade_alias_length: 'checkAlias: at most 40 characters',
  product_af_mm_check: 'checkProduct: parseMm (more than 0)',
  product_dia_mm_check: 'checkProduct: parseMm (more than 0)',
  product_height_mm_check: 'checkProduct: parseMm (more than 0)',
  product_id_mm_check: 'checkProduct: parseMm (more than 0)',
  product_kg_per_m_check: 'checkProduct: parseDim (more than 0, 3 decimals)',
  product_kg_per_m_structural: 'checkProduct: required for a channel, angle or beam, refused on every other shape',
  product_length_mm_check: 'checkProduct: parseMm (more than 0)',
  product_od_mm_check: 'checkProduct: parseMm (more than 0)',
  product_side_mm_check: 'checkProduct: parseMm (more than 0)',
  product_thickness_mm_check: 'checkProduct: parseMm (more than 0)',
  product_wall_mm_check: 'checkProduct: parseMm (more than 0)',
  product_width_mm_check: 'checkProduct: parseMm (more than 0)',
  product_buy_unit_check: 'checkProduct: kg, pcs, bar or m (tradeUnitOf)',
  product_sell_unit_check: 'checkProduct: kg, pcs, bar or m (tradeUnitOf)',
  product_stock_unit_check: 'checkProduct: kg, pcs, nos, mtr or set (unitOf)',
  product_density_check: 'checkProduct: parseDensity (more than 0, below 100, 3 decimals)',
  product_inactive_reason: 'by construction: imported products are active',
  product_reorder_basis_check: 'checkProduct: the unit is the shape\'s own reorder unit (mm, pcs or kg)',
  product_reorder_level_check: 'checkProduct: more than 0',
  product_reorder_whole: 'checkProduct: in mm or pieces a whole number',
  product_reorder_pair: 'checkProduct: both reorder boxes or neither',
  product_mill_length_length_mm_check: 'checkProduct: a whole number of mm from 100 to 20000',
  product_mill_length_seq_check: 'by construction: 1, 2, 3 … in the order given (setMillLengths)',
};

/** Every trigger that can refuse a row on them (activity-log triggers aside), and how Check keeps a green row from tripping it. */
export const PRODUCT_IMPORT_TRIGGER_RULES: Record<string, string> = {
  grade_guard: 'the grades import needs grade.manage (route); new grades only',
  grade_code_spelling: 'adds the grade\'s own code as its first spelling: checkGradeRows refuses a code that is already any grade\'s spelling, in the ERP or the file',
  grade_no_delete: 'by construction: the import never deletes',
  zz_grade_row_version: 'never refuses: it raises the record’s version on a change (013); the import inserts',
  grade_alias_guard: 'the grades import needs grade.manage (route); spellings are only inserted',
  product_alert: 'never refuses: it alerts the Owners to each new product (P11)',
  product_code_fixed: 'by construction: the import only adds new products',
  product_density: 'checkProduct: a density for an "Other" material',
  product_guard: 'checkProduct: an active grade, a verified active HSN, Nesting only where the shape allows it, a reorder level in its shape\'s unit, a density different from the material\'s; sizeProblems (erp.size_problem, the database\'s own check); the products import needs product.create (route)',
  product_mill_lengths_given: 'checkProduct: at least one mill length for a bar or pipe (a block\'s are optional)',
  product_no_delete: 'by construction: the import never deletes',
  product_tally_link_matches: 'checkProduct: linkProblem (the stock item\'s HSN and unit); the import never changes a product afterwards',
  zz_product_row_version: 'never refuses: it raises the record’s version on a change (013); the import inserts',
  product_mill_length_guard: 'checkProduct: no mill length for a plate, ring or circle; product.create (route)',
  product_mill_length_kept: 'by construction: the import never removes a mill length',
  product_tally_item_guard: 'checkProduct: an active stock item; product.create (route)',
  product_tally_item_match: 'checkProduct: linkProblem (the stock item\'s HSN and unit)',
};

// ---------- reading ----------

export async function readProductFile(fileName: string, data: Buffer, kind: ProductKind): Promise<Sheet> {
  if (data.length === 0) throw new FlowError(400, 'The file is empty.');
  if (data.length > MAX_FILE_BYTES) throw new FlowError(400, 'The file is larger than 5 MB. Split it into smaller files.');
  if (!fileName.toLowerCase().endsWith('.xlsx')) throw new FlowError(400, 'Use the Excel template for this import (download it on this screen) and save it as .xlsx.');
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new FlowError(400, 'This is not an Excel .xlsx file. In Excel, use Save As → “Excel Workbook (.xlsx)”.');
  const sheet = await readExcelWithFields(data, PRODUCT_FIELDS[kind]);
  return { ...sheet, source: 'excel' };
}

export const proposeProductMapping = (kind: ProductKind, sheet: Sheet): Mapping => proposeFieldMapping(PRODUCT_FIELDS[kind], sheet);
export const cleanProductMapping = (kind: ProductKind, sheet: Sheet, raw: unknown): Mapping => cleanFieldMapping(PRODUCT_FIELDS[kind], sheet, raw);

// ---------- check ----------

interface Plan {
  grades: { row: number; grade: Grade }[];
  products: { row: number; product: Product }[];
}
export interface ProductCheckOutcome {
  results: RowResult[];
  counts: Record<RowStatus, number>;
  plan: Plan;
}

function skipReason(v: Record<string, string>, row: SheetRow, first: string): string | null {
  if (Object.values(row.cells).some((c) => c.includes(EXAMPLE_MARK))) return 'The template’s example row.';
  if (!v[first] && Object.values(v).every((x) => !x)) return 'An empty row.';
  return null;
}

export async function checkProductSheet(db: Db, kind: ProductKind, sheet: Sheet, mapping: Mapping): Promise<ProductCheckOutcome> {
  const l = await loadProductLookups(db);
  const fields = PRODUCT_FIELDS[kind];
  const results: RowResult[] = [];
  const plan: Plan = { grades: [], products: [] };
  const rows = sheet.rows.map((r) => ({ row: r, v: valuesOfFields(fields, r, mapping) }));
  const result = (row: SheetRow, v: Record<string, string>, label: string): RowResult => {
    const r: RowResult = { rowNumber: row.rowNumber, status: 'ready', label, gstin: '', reasons: [], note: null, values: v };
    results.push(r);
    return r;
  };

  if (kind === 'grade') {
    // Every spelling (code or alias) belongs to one grade: in the ERP and in the file.
    const seen = new Map<string, { row: number; code: string }>();
    for (const { row, v } of rows) {
      const r = result(row, v, `${v.code} ${v.material}`.trim());
      const skip = skipReason(v, row, 'code');
      if (skip) {
        r.status = 'skipped';
        r.reasons.push(skip);
        continue;
      }
      const { errors, value } = checkGrade(v, l);
      if (!value) {
        r.status = 'problem';
        r.reasons.push(...Object.values(errors));
        continue;
      }
      const key = gradeKey(value.code);
      const there = l.gradeBySpelling.get(key);
      if (there && gradeKey(there.code) === key) {
        r.status = 'exists';
        r.note = `${there.code} is already in the ERP — its spellings and DIN number are changed on the Grades screen.`;
        continue;
      }
      if (there) r.reasons.push(`“${value.code}” is the same grade as ${there.code} (one of its spellings; P03).`);
      for (const a of value.aliases) {
        const g = l.gradeBySpelling.get(a.key);
        if (g) r.reasons.push(`The spelling “${a.alias}” already belongs to ${g.code}.`);
      }
      for (const k of [key, ...value.aliases.map((a) => a.key)]) {
        const earlier = seen.get(k);
        if (earlier) r.reasons.push(k === key ? `Same grade as row ${earlier.row} (${earlier.code}).` : `Same spelling as row ${earlier.row} (${earlier.code}).`);
      }
      for (const k of [key, ...value.aliases.map((a) => a.key)]) if (!seen.has(k)) seen.set(k, { row: row.rowNumber, code: value.code });
      if (r.reasons.length) {
        r.status = 'problem';
        continue;
      }
      plan.grades.push({ row: row.rowNumber, grade: value });
    }
  }

  if (kind === 'product') {
    const low = await dbLower(db, rows.map(({ v }) => clean(v.stockItem)).filter(Boolean));
    const erp = await db.query<{ grade_id: number; size_key: string; code: string; label: string }>('SELECT grade_id::int, size_key, code, erp.product_label(id) AS label FROM erp.product');
    const erpKeys = new Map(erp.rows.map((p) => [`${p.grade_id}|${p.size_key}`, p]));
    const checked: { r: RowResult; value: Product }[] = [];
    for (const { row, v } of rows) {
      const r = result(row, v, `${v.grade} ${v.shape}`.trim());
      const skip = skipReason(v, row, 'grade');
      if (skip) {
        r.status = 'skipped';
        r.reasons.push(skip);
        continue;
      }
      const dims = Object.fromEntries(DIM_KEYS.map((k) => [k, v[`dim_${k}`] ?? '']));
      const { errors, value } = checkProduct({ ...v, dims, grade: v.grade, shape: v.shape, stockItem: v.stockItem }, l, null, low);
      if (!value) {
        r.status = 'problem';
        r.reasons.push(...Object.values(errors));
        continue;
      }
      checked.push({ r, value });
    }
    // Whether each size is possible: the database's own erp.size_problem, for all rows in one go.
    const problems = await sizeProblems(db, checked.map((c) => ({ shapeCode: c.value.shapeCode, dims: c.value.dims as Record<string, string> })));
    const seen = new Map<string, number>();
    checked.forEach(({ r, value }, i) => {
      const p = problems[i];
      if (p) {
        r.status = 'problem';
        r.reasons.push(p.message);
        return;
      }
      const key = `${value.gradeId}|${sizeKey(value.shapeCode, value.dims)}`;
      const there = erpKeys.get(key);
      if (there) {
        r.status = 'exists';
        r.note = `Already in the ERP as ${there.code} ${there.label} (the same grade, shape and size — P02).`;
        return;
      }
      if (seen.has(key)) {
        r.status = 'problem';
        r.reasons.push(`Same product as row ${seen.get(key)} (the same grade, shape and size — P02).`);
        return;
      }
      seen.set(key, r.rowNumber);
      plan.products.push({ row: r.rowNumber, product: value });
    });
  }

  const counts: Record<RowStatus, number> = { ready: 0, problem: 0, exists: 0, skipped: 0 };
  for (const r of results) counts[r.status]++;
  return { results, counts, plan };
}

// ---------- commit ----------

export async function commitProductImport(
  db: Db,
  kind: ProductKind,
  sheet: Sheet,
  mapping: Mapping,
  ctx: ProductImportCtx,
  fileName: string,
): Promise<{ batchId: number; imported: number; exists: number; problems: number; skipped: number }> {
  const outcome = await checkProductSheet(db, kind, sheet, mapping);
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
    for (const g of outcome.plan.grades) {
      current = g.row;
      await insertGrade(db, g.grade, w);
    }
    for (const p of outcome.plan.products) {
      current = p.row;
      await insertProduct(db, p.product, w);
    }
    // The deferred checks (mill lengths, Tally link) now, so a refusal names its row.
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
  } catch (err) {
    const why = dbRefusalMessage(err) ?? 'the database refused it';
    throw new FlowError(409, `Nothing was imported: row ${current} was refused (${why.replace(/\.$/, '')}). Check the file again.`);
  }
  return { batchId, imported: ready, exists: outcome.counts.exists, problems: outcome.counts.problem, skipped: outcome.counts.skipped };
}

// ---------- the template and the problem rows ----------

export async function productTemplateWorkbook(kind: ProductKind, db: Db): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const fields = PRODUCT_FIELDS[kind];
  const example = Object.fromEntries(fields.map((f) => [f.key, f.example]));
  const ws = addSheet(wb, PRODUCT_SHEET_NAMES[kind], fields.map((f) => [f.label, f.key]), [example]);
  fields.forEach((f, i) => {
    if (f.required) ws.getRow(1).getCell(i + 1).font = { bold: true, color: { argb: 'FF0B2A5B' } };
  });
  ws.getRow(2).font = { italic: true, color: { argb: 'FFB42318' } };
  const help = wb.addWorksheet('How to fill');
  help.columns = [
    { header: 'Column', key: 'label', width: 42 },
    { header: 'Required?', key: 'required', width: 12 },
    { header: 'What to write', key: 'help', width: 90 },
    { header: 'Example', key: 'example', width: 24 },
  ];
  help.getRow(1).font = { bold: true };
  help.addRow({ label: 'Row 2 of the first sheet', required: '', help: `An example. Delete it, or leave it: a row containing “${EXAMPLE_MARK}” is never imported.`, example: '' });
  if (kind === 'product') help.addRow({ label: 'One row = one product', required: '', help: 'A product is a grade + shape + size (P02). Fill only the size columns of its shape (see the Shapes sheet); a product already in the ERP is shown as “already in the ERP” and not changed.', example: '' });
  for (const f of fields) help.addRow({ label: f.label, required: f.required ? 'Yes' : '', help: f.help, example: f.example.replace(`${EXAMPLE_MARK} — `, '') });
  help.getColumn('help').alignment = { wrapText: true, vertical: 'top' };
  if (kind === 'grade') {
    const lists = wb.addWorksheet('Materials');
    lists.columns = [{ header: 'Material', key: 'name', width: 40 }, { header: 'Density g/cm³', key: 'density', width: 18 }];
    lists.getRow(1).font = { bold: true };
    for (const m of (await db.query<{ name: string; density: string | null }>(`SELECT name, trim_scale(default_density)::text AS density FROM erp.material ORDER BY name`)).rows) {
      lists.addRow({ name: m.name, density: m.density ?? 'entered on each product' });
    }
  } else {
    const shapes = wb.addWorksheet('Shapes');
    shapes.columns = [
      { header: 'Shape', key: 'name', width: 20 },
      { header: 'Size columns to fill', key: 'dims', width: 50 },
      { header: 'Weight formula (mm, kg = mm³ × density ÷ 1,000,000)', key: 'formula', width: 50 },
      { header: 'Mill lengths?', key: 'mill', width: 18 },
      { header: 'Reorder level in', key: 'reorder', width: 16 },
    ];
    shapes.getRow(1).font = { bold: true };
    const l = await loadProductLookups(db);
    for (const s of l.shapes.values()) {
      shapes.addRow({ name: s.name, dims: (s.dims as DimKey[]).map((k) => `${DIM_LABELS[k]} (${dimUnit(k)})`).join(', '), formula: s.formula, mill: s.millLengths === 'required' ? 'Yes' : s.millLengths === 'optional' ? 'Optional' : 'No (by the piece)', reorder: s.reorderUnit === 'pcs' ? 'pieces' : s.reorderUnit });
    }
    const lists = wb.addWorksheet('Lists');
    const columns: [string, string[]][] = [
      ['Grades (any spelling)', [...l.grades.values()].filter((g) => g.isActive).map((g) => g.code).sort()],
      ['HSN codes (verified)', [...l.hsn.values()].filter((h) => h.kind === 'HSN' && h.status === 'verified' && h.isActive).map((h) => h.code).sort()],
      ['Tally stock items', [...l.items.values()].filter((i) => i.isActive).map((i) => `${i.name}`).sort()],
      ['Units (buying / selling)', [...TRADE_UNITS]],
      ['Stock units (Tally)', [...UNITS]],
    ];
    lists.columns = columns.map(([header], i) => ({ header, key: String(i), width: 32 }));
    lists.getRow(1).font = { bold: true };
    const longest = Math.max(...columns.map(([, values]) => values.length));
    for (let r = 0; r < longest; r++) lists.addRow(Object.fromEntries(columns.map(([, values], i) => [String(i), values[r] ?? null])));
  }
  return workbookBuffer(wb);
}

export async function productProblemsWorkbook(kind: ProductKind, results: RowResult[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const fields = PRODUCT_FIELDS[kind];
  const rows = results.filter((r) => r.status === 'problem').map((r) => ({ ...r.values, __row: r.rowNumber, __reason: r.reasons.join(' ') }));
  addSheet(wb, PRODUCT_SHEET_NAMES[kind], [...fields.map((f) => [f.label, f.key] as [string, string]), ['Row in your file', '__row'], ['Reason', '__reason']], rows);
  return workbookBuffer(wb);
}
