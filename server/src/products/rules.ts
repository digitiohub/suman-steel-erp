// Shared rules for materials, grades, spellings and products (Phase 2b2). The
// forms and the import use exactly these functions, so a row the import shows
// as ready is one the form would save. The database repeats each rule
// (014_products.sql); a size's possibility is asked of the database itself
// (erp.size_problem), so the form, the import and the database never differ.
//
// Sizes, densities, reorder levels and mill lengths are exact decimals read as
// text, never JavaScript numbers (CLAUDE.md).

import type { Db } from '../db.js';
import { parseDecimal } from '../decimal.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { normaliseCode, unitOf, UNITS, type Unit } from '../tax/rules.js';

// ---------- spellings (P04) ----------

/** As erp.grade_key: upper case, only letters, digits and dots ("EN-31", "en 31" → "EN31"). */
export function gradeKey(input: unknown): string {
  return clean(input).replace(/[^A-Za-z0-9.]/g, '').toUpperCase();
}

export const DIN = /^\d\.\d{4}$/;

// ---------- the lookups ----------

export interface MaterialRow {
  code: string;
  name: string;
  /** "7.850", or null for "Other": each product then carries its own density. */
  density: string | null;
}
export interface GradeRow {
  id: number;
  code: string;
  materialCode: string;
  din: string | null;
  isActive: boolean;
}
export interface ShapeRow {
  code: string;
  name: string;
  formula: string;
  dims: string[];
  pieceDims: string[];
  per: 'length' | 'piece';
  nestingAllowed: boolean;
  minUsableMm: number | null;
  /** Plates only: the minimum usable width (RM02; owner, 28 Oct 2026). */
  minUsableWidthMm: number | null;
  /** P09: 'required' bars and pipes, 'optional' blocks, 'none' plates, rings, circles. */
  millLengths: 'required' | 'optional' | 'none';
  /** P13 (owner, 28 Oct 2026): the one unit of a product's reorder level. */
  reorderUnit: ReorderUnit;
}
export type ReorderUnit = 'mm' | 'pcs' | 'kg';
export const REORDER_WORDS: Record<ReorderUnit, string> = { mm: 'mm', pcs: 'pieces', kg: 'kg' };
export interface StockItemRow {
  id: number;
  name: string;
  hsnId: number;
  unit: string;
  isActive: boolean;
}
export interface HsnRow {
  id: number;
  code: string;
  kind: string;
  status: string;
  isActive: boolean;
}
export interface ProductLookups {
  materials: Map<string, MaterialRow>;
  /** lower(name) → material, for the import. */
  materialByName: Map<string, MaterialRow>;
  grades: Map<number, GradeRow>;
  /** Every spelling (code or alias, normalised) → grade. */
  gradeBySpelling: Map<string, GradeRow>;
  shapes: Map<string, ShapeRow>;
  hsn: Map<number, HsnRow>;
  hsnByCode: Map<string, HsnRow>;
  items: Map<number, StockItemRow>;
  /** lower(name) as the database computes it → stock item. */
  itemByName: Map<string, StockItemRow>;
}

export async function loadProductLookups(db: Db): Promise<ProductLookups> {
  // One after the other: the import runs this on its own transaction's client, which takes one query at a time.
  const materials = await db.query<MaterialRow & { low: string }>(`SELECT code, name, default_density::text AS density, lower(name) AS low FROM erp.material ORDER BY name`);
  const grades = await db.query<GradeRow>(`SELECT id::int AS id, code, material_code AS "materialCode", din_number AS din, is_active AS "isActive" FROM erp.grade`);
  const spellings = await db.query<{ key: string; id: number }>(`SELECT alias_key AS key, grade_id::int AS id FROM erp.grade_alias`);
  const shapes = await db.query<ShapeRow>(
    `SELECT code, name, formula, dims, piece_dims AS "pieceDims", per, nesting_allowed AS "nestingAllowed", min_usable_mm AS "minUsableMm",
            min_usable_width_mm AS "minUsableWidthMm", mill_lengths AS "millLengths", reorder_unit AS "reorderUnit" FROM erp.shape ORDER BY sort_order`,
  );
  const hsn = await db.query<HsnRow>(`SELECT id::int AS id, code, kind, status, is_active AS "isActive" FROM erp.hsn_code`);
  const items = await db.query<StockItemRow & { low: string }>(`SELECT id::int AS id, name, hsn_id::int AS "hsnId", unit, is_active AS "isActive", lower(name) AS low FROM erp.tally_stock_item`);
  const gradeMap = new Map(grades.rows.map((g) => [g.id, g]));
  return {
    materials: new Map(materials.rows.map((m) => [m.code, m])),
    materialByName: new Map(materials.rows.map((m) => [m.low, m])),
    grades: gradeMap,
    gradeBySpelling: new Map(spellings.rows.map((s) => [s.key, gradeMap.get(s.id)!])),
    shapes: new Map(shapes.rows.map((s) => [s.code, s])),
    hsn: new Map(hsn.rows.map((h) => [h.id, h])),
    hsnByCode: new Map(hsn.rows.map((h) => [h.code, h])),
    items: new Map(items.rows.map((i) => [i.id, i])),
    itemByName: new Map(items.rows.map((i) => [i.low, i])),
  };
}

// ---------- materials (P07) ----------

/** A density in g/cm³: more than 0, below 100, at most 3 decimals ("8.19" → "8.190"). */
export function parseDensity(input: unknown, label = 'Density'): { value: string } | { error: string } | null {
  if (typeof input === 'number') return { error: `${label} must be sent as text.` };
  const d = parseDecimal(typeof input === 'string' ? input : input === null || input === undefined ? input : String(input), 3);
  if (!d) return null;
  if (!d.ok) return { error: d.reason === 'places' ? `${label}: at most 3 decimals, for example 7.85 or 8.19.` : `${label}: write a number in g/cm³, for example 8.19.` };
  if (d.units === 0n) return { error: `${label} must be more than 0.` };
  if (d.units >= 100_000n) return { error: `${label} must be below 100 g/cm³.` };
  return { value: d.value };
}

/** The same density written two ways ("7.85", "7.850") is the same. */
export function sameDecimal(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const x = parseDecimal(a, 3);
  const y = parseDecimal(b, 3);
  return Boolean(x?.ok && y?.ok && x.units === y.units);
}

export function materialCodeOf(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
}

export function checkMaterial(input: { name?: unknown; density?: unknown }): { errors: FieldErrors; value: { name: string; density: string | null } | null } {
  const errors: FieldErrors = {};
  const name = clean(input.name);
  if (!name) errors.name = 'Enter the material’s name, for example Titanium.';
  else if (name.length > 60) errors.name = 'The name is too long (60 characters at most).';
  else if (materialCodeOf(name).length < 2) errors.name = 'The name needs at least two letters or digits.';
  const d = parseDensity(input.density, 'Default density');
  if (d && 'error' in d) errors.density = d.error;
  if (Object.keys(errors).length) return { errors, value: null };
  return { errors, value: { name, density: d && 'value' in d ? d.value : null } };
}

// ---------- grades (P03, P04) ----------

export interface GradeInput {
  code?: unknown;
  materialCode?: unknown;
  /** The import gives the material's name or code. */
  material?: unknown;
  din?: unknown;
  description?: unknown;
  /** A list, or (import) one cell: "EN-31; 535A99". */
  aliases?: unknown;
}
export interface Grade {
  code: string;
  materialCode: string;
  din: string | null;
  description: string | null;
  /** Each as written, with its normalised key. */
  aliases: { alias: string; key: string }[];
}

export function splitAliases(input: unknown): string[] {
  if (Array.isArray(input)) return input.map(clean).filter(Boolean);
  return clean(input)
    .split(/[;,\n|]/)
    .map((a) => a.trim())
    .filter(Boolean);
}

export function checkAlias(alias: string, ownKey: string | null): string | null {
  const key = gradeKey(alias);
  if (!key) return `“${alias}” has no letter or digit.`;
  if (alias.length > 40) return `“${alias}” is too long (40 characters at most).`;
  if (ownKey !== null && key === ownKey) return `“${alias}” is the grade’s own code, written another way: it is found already.`;
  return null;
}

/**
 * A new grade. Spellings already used by another grade are checked by the caller against the ERP (and, in the
 * import, against earlier rows), because they need the whole list.
 */
export function checkGrade(input: GradeInput, l: ProductLookups): { errors: FieldErrors; value: Grade | null } {
  const errors: FieldErrors = {};
  const code = clean(input.code);
  const key = gradeKey(code);
  if (!code) errors.code = 'Enter the grade’s code, for example EN31 or P20.';
  else if (code.length > 40) errors.code = 'The code is too long (40 characters at most).';
  else if (!key) errors.code = 'The code needs at least one letter or digit.';
  const materialCode = materialOf(input, l);
  if (!materialCode) errors.materialCode = clean(input.material) ? `“${clean(input.material)}” is not a material here: choose one from the list (an Owner may add a material).` : 'Choose the material.';
  const din = clean(input.din) || null;
  if (din && !DIN.test(din)) errors.din = `A DIN number is written like 1.2311; “${din}” is not.`;
  const description = clean(input.description) || null;
  if (description && description.length > 200) errors.description = 'The description is too long (200 characters at most).';
  const aliases: Grade['aliases'] = [];
  const seen = new Set<string>();
  for (const a of splitAliases(input.aliases)) {
    const p = checkAlias(a, key || null);
    if (p) {
      errors.aliases = p;
      continue;
    }
    const k = gradeKey(a);
    if (seen.has(k)) {
      errors.aliases = `“${a}” is given twice (the same spelling).`;
      continue;
    }
    seen.add(k);
    aliases.push({ alias: a, key: k });
  }
  if (Object.keys(errors).length) return { errors, value: null };
  return { errors, value: { code, materialCode: materialCode!, din, description, aliases } };
}

function materialOf(input: GradeInput, l: ProductLookups): string | null {
  const given = clean(input.materialCode) || clean(input.material);
  if (!given) return null;
  if (l.materials.has(given.toUpperCase())) return given.toUpperCase();
  const byName = l.materialByName.get(given.toLowerCase());
  if (byName) return byName.code;
  // "Tool", "tool steel", "Alloy steel" … as written in a file.
  const short = [...l.materials.values()].find((m) => m.name.toLowerCase().startsWith(given.toLowerCase()) && given.length >= 3);
  return short?.code ?? null;
}

/** Which grade already has this spelling, as words, or null. */
export function spellingTaken(key: string, l: ProductLookups): GradeRow | null {
  return l.gradeBySpelling.get(key) ?? null;
}

// ---------- products (P02, P06–P14, CT12) ----------

export const DIM_KEYS = ['dia', 'width', 'thickness', 'side', 'af', 'od', 'id', 'height', 'wall', 'length', 'kgm'] as const;
export type DimKey = (typeof DIM_KEYS)[number];
export const DIM_LABELS: Record<DimKey, string> = {
  dia: 'Diameter D',
  width: 'Width W',
  thickness: 'Thickness T',
  side: 'Side S',
  af: 'Across flats AF',
  od: 'Outer diameter OD',
  id: 'Inner diameter ID',
  height: 'Height H',
  wall: 'Wall thickness t',
  length: 'Length L',
  kgm: 'Weight per metre',
};
export const DIM_LETTERS: Record<DimKey, string> = { dia: 'D', width: 'W', thickness: 'T', side: 'S', af: 'AF', od: 'OD', id: 'ID', height: 'H', wall: 't', length: 'L', kgm: 'kg/m' };
/** The weight per metre of a structural section is in kg; every other size box is in mm. */
export const dimUnit = (k: DimKey): string => (k === 'kgm' ? 'kg' : 'mm');
/** The columns of erp.product, in size_key order. */
export const DIM_COLUMNS: Record<DimKey, string> = {
  dia: 'dia_mm', width: 'width_mm', thickness: 'thickness_mm', side: 'side_mm', af: 'af_mm',
  od: 'od_mm', id: 'id_mm', height: 'height_mm', wall: 'wall_mm', length: 'length_mm', kgm: 'kg_per_m',
};

export const TRADE_UNITS = ['kg', 'pcs', 'bar', 'm'] as const;
export type TradeUnit = (typeof TRADE_UNITS)[number];
const TRADE_WORDS: Record<string, TradeUnit> = {
  kg: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg',
  pcs: 'pcs', pc: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs', no: 'pcs',
  bar: 'bar', bars: 'bar',
  m: 'm', mtr: 'm', mtrs: 'm', metre: 'm', metres: 'm', meter: 'm', meters: 'm',
};
export function tradeUnitOf(v: unknown): TradeUnit | null {
  return TRADE_WORDS[clean(v).toLowerCase().replace(/\.$/, '')] ?? null;
}

/** A size in mm: more than 0, at most 2 decimals, below 1,000,000 mm (numeric(8,2)). */
export function parseMm(input: unknown, label: string): { value: string } | { error: string } | null {
  if (typeof input === 'number') return { error: `${label} must be sent as text.` };
  const d = parseDecimal(input === null || input === undefined ? input : String(input), 2);
  if (!d) return null;
  if (!d.ok) return { error: d.reason === 'places' ? `${label}: at most 2 decimals (0.01 mm).` : `${label}: write the size in mm, for example 50 or 60.3.` };
  if (d.units === 0n) return { error: `${label} must be more than 0 mm.` };
  if (d.units >= 100_000_000n) return { error: `${label} is too large.` };
  return { value: d.value };
}

/** One size box: mm to 2 decimals, or a section's weight per metre in kg to 3 decimals (below 100,000 kg). */
export function parseDim(k: DimKey, input: unknown): { value: string } | { error: string } | null {
  if (k !== 'kgm') return parseMm(input, DIM_LABELS[k]);
  const d = parseDecimal(input, 3);
  if (!d) return null;
  if (!d.ok) return { error: d.reason === 'not-text' ? 'Weight per metre must be sent as text.' : d.reason === 'places' ? 'Weight per metre: at most 3 decimals, for example 9.560.' : 'Weight per metre: write the kg, for example 9.560.' };
  if (d.units === 0n) return { error: 'Weight per metre must be more than 0 kg.' };
  if (d.units >= 100_000_000n) return { error: 'Weight per metre is too large.' };
  return { value: d.value };
}

export interface ProductInput {
  gradeId?: unknown;
  /** The grade as written (code or alias) — the form's grade box and the import. */
  grade?: unknown;
  shapeCode?: unknown;
  /** The import gives the shape's name ("Round bar") or code. */
  shape?: unknown;
  /** { dia: "50" } … as text. */
  dims?: unknown;
  density?: unknown;
  hsnId?: unknown;
  hsnCode?: unknown;
  buyUnit?: unknown;
  sellUnit?: unknown;
  stockUnit?: unknown;
  /** ["5500", "6000"] (first = PO default), or (import) "5500; 6000". */
  millLengths?: unknown;
  reorderBasis?: unknown;
  reorderLevel?: unknown;
  nesting?: unknown;
  stockItemId?: unknown;
  stockItem?: unknown;
}
export interface Product {
  gradeId: number;
  shapeCode: string;
  dims: Partial<Record<DimKey, string>>;
  density: string | null;
  hsnId: number;
  buyUnit: TradeUnit;
  sellUnit: TradeUnit;
  stockUnit: Unit;
  millLengths: number[];
  reorderBasis: ReorderUnit | null;
  reorderLevel: string | null;
  nesting: boolean;
  stockItemId: number | null;
}

/** What a changed product may keep although it is no longer offered: its own HSN and stock item. */
export interface Keep {
  hsnId: number;
  stockItemId: number | null;
  gradeId: number;
}

export function shapeOf(input: ProductInput, l: ProductLookups): ShapeRow | null {
  const given = clean(input.shapeCode) || clean(input.shape);
  if (!given) return null;
  const up = given.toUpperCase().replace(/[\s-]+/g, '_');
  if (l.shapes.has(up)) return l.shapes.get(up)!;
  const low = given.toLowerCase();
  return [...l.shapes.values()].find((s) => s.name.toLowerCase() === low || s.name.toLowerCase().replace(/\s*\(.*\)$/, '') === low || s.name.toLowerCase().replace(/ bar$/, '') === low) ?? null;
}

export function gradeOf(input: ProductInput, l: ProductLookups): GradeRow | null {
  if (Number.isSafeInteger(input.gradeId)) return l.grades.get(input.gradeId as number) ?? null;
  const key = gradeKey(input.grade);
  return key ? (l.gradeBySpelling.get(key) ?? null) : null;
}

function flagOf(v: unknown, label: string, errors: FieldErrors, field: string): boolean {
  if (typeof v === 'boolean') return v;
  const t = clean(v).toLowerCase();
  if (!t || ['no', 'n', 'false'].includes(t)) return false;
  if (['yes', 'y', 'true'].includes(t)) return true;
  errors[field] = `${label}: write Yes or No.`;
  return false;
}

function listOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => clean(x)).filter(Boolean);
  return clean(v).split(/[;|\n]/).map((x) => x.trim()).filter(Boolean);
}

/**
 * A product, new (`keep` null) or changed. The sizes are read here; whether the size is possible (ID < OD,
 * the wall …) is asked of the database by sizeProblems(), for every product of a form or a file in one go.
 */
export function checkProduct(
  input: ProductInput,
  l: ProductLookups,
  keep: Keep | null = null,
  low: (s: string) => string = (s) => s.toLowerCase(),
): { errors: FieldErrors; value: Product | null } {
  const errors: FieldErrors = {};
  // Grade: an active one; a changed product keeps its own (it never changes).
  const grade = keep ? l.grades.get(keep.gradeId) ?? null : gradeOf(input, l);
  if (!grade) {
    const written = clean(input.grade);
    errors.grade = written ? `There is no grade “${written}” in the ERP (an Owner adds grades on the Grades screen).` : 'Choose the grade.';
  } else if (!keep && !grade.isActive) errors.grade = `${grade.code} is deactivated: choose an active grade.`;
  const shape = shapeOf(input, l);
  if (!shape) errors.shapeCode = clean(input.shape) ? `“${clean(input.shape)}” is not a shape here: use one from the list.` : 'Choose the shape.';

  // Sizes: only the shape's own boxes, each in mm.
  const dims: Partial<Record<DimKey, string>> = {};
  const given = (input.dims && typeof input.dims === 'object' ? input.dims : {}) as Record<string, unknown>;
  if (shape) {
    for (const k of shape.dims as DimKey[]) {
      const d = parseDim(k, given[k]);
      if (!d) errors[`dims.${k}`] = `Enter the ${DIM_LABELS[k].replace(/^./, (c) => c.toLowerCase())} in ${dimUnit(k)}.`;
      else if ('error' in d) errors[`dims.${k}`] = d.error;
      else dims[k] = d.value;
    }
    for (const k of Object.keys(given)) {
      if (!(DIM_KEYS as readonly string[]).includes(k)) continue;
      if (!(shape.dims as string[]).includes(k) && clean(given[k])) {
        errors[`dims.${k}`] = shape.pieceDims.includes(k)
          ? `A ${shape.name.toLowerCase()} is one product whatever its ${DIM_LABELS[k as DimKey].replace(/^./, (c) => c.toLowerCase())}: that is recorded per piece in stock.`
          : `A ${shape.name.toLowerCase()} has no ${DIM_LABELS[k as DimKey].replace(/^./, (c) => c.toLowerCase())}.`;
      }
    }
  }

  // Density (P07): only when it differs from the material's; required for "Other".
  const material = grade ? l.materials.get(grade.materialCode) : undefined;
  let density: string | null = null;
  const d = parseDensity(input.density);
  if (d && 'error' in d) errors.density = d.error;
  else if (d) density = material && sameDecimal(material.density, d.value) ? null : d.value;
  if (material && material.density === null && density === null && !errors.density) errors.density = `${material.name}: enter the density in g/cm³ (for example 8.19 for Inconel 718).`;

  // HSN (G05): a verified, active HSN code; a changed product may keep its own.
  let hsnId: number | null = null;
  const hsnCode = normaliseCode(input.hsnCode);
  const h = hsnCode ? l.hsnByCode.get(hsnCode) : Number.isSafeInteger(input.hsnId) ? l.hsn.get(input.hsnId as number) : undefined;
  if (keep && h && h.id === keep.hsnId) hsnId = h.id;
  else if (!h) errors.hsnId = hsnCode ? `HSN ${hsnCode} is not in the ERP: add it on the HSN / SAC screen first.` : 'Choose the HSN code (a verified HSN).';
  else if (h.kind !== 'HSN') errors.hsnId = `${h.code} is a SAC (services) code; a product needs an HSN (goods) code.`;
  else if (!h.isActive) errors.hsnId = `HSN ${h.code} is deactivated.`;
  else if (h.status !== 'verified') errors.hsnId = `HSN ${h.code} is still provisional: it must be verified first.`;
  else hsnId = h.id;

  // Units (P10, P14).
  const buyUnit = clean(input.buyUnit) ? tradeUnitOf(input.buyUnit) : 'kg';
  if (!buyUnit) errors.buyUnit = `Buying unit: kg, pcs, bar or m; “${clean(input.buyUnit)}” is not one.`;
  const sellUnit = clean(input.sellUnit) ? tradeUnitOf(input.sellUnit) : 'kg';
  if (!sellUnit) errors.sellUnit = `Selling unit: kg, pcs, bar or m; “${clean(input.sellUnit)}” is not one.`;
  const stockUnit = clean(input.stockUnit) ? unitOf(input.stockUnit) : 'kg';
  if (!stockUnit) errors.stockUnit = `Stock unit (as in Tally): ${UNITS.join(', ')}; “${clean(input.stockUnit)}” is not one.`;

  // Mill lengths (P09): bars and pipes only, at least one, the first the PO default.
  const millLengths: number[] = [];
  const lengths = listOf(input.millLengths);
  if (shape && shape.millLengths === 'none' && lengths.length) errors.millLengths = `A ${shape.name.toLowerCase()} is kept by the piece: it has no mill length.`;
  else if (shape && shape.millLengths !== 'none') {
    for (const t of lengths) {
      const m = parseDecimal(t, 0);
      if (!m || !m.ok || m.units < 100n || m.units > 20_000n) {
        errors.millLengths = `Mill length “${t}”: a whole number of mm from 100 to 20000, for example 6000.`;
        break;
      }
      const n = Number(m.units); // a whole number of mm from 100 to 20000: an exact integer, not a weight
      if (millLengths.includes(n)) {
        errors.millLengths = `The mill length ${n} mm is given twice.`;
        break;
      }
      millLengths.push(n);
    }
    if (!lengths.length && shape.millLengths === 'required') errors.millLengths = 'Enter at least one mill length in mm (the first is the default on purchase orders), for example 6000.';
  }

  // Reorder level (P13; owner, 28 Oct 2026): its unit is fixed by the shape — mm for bars, pipes and blocks, pieces
  // for rings and circles, kg for plates. mm and pieces are whole numbers; kg has 3 decimals. Empty: no reorder level.
  const levelText = clean(input.reorderLevel);
  let reorderBasis: ReorderUnit | null = null;
  let reorderLevel: string | null = null;
  if (levelText && shape) {
    const unit = shape.reorderUnit;
    const basisText = clean(input.reorderBasis).toLowerCase();
    const said = basisText === 'mm' || basisText === 'length' ? 'mm' : basisText === 'kg' ? 'kg' : ['pcs', 'pc', 'pieces', 'nos'].includes(basisText) ? 'pcs' : basisText ? basisText : null;
    const lv = parseDecimal(levelText, unit === 'kg' ? 3 : 0);
    if (said && said !== unit) errors.reorderLevel = `The reorder level of a ${shape.name.toLowerCase()} is in ${REORDER_WORDS[unit]}.`;
    else if (typeof input.reorderLevel === 'number') errors.reorderLevel = 'The reorder level must be sent as text.';
    else if (!lv || !lv.ok) errors.reorderLevel = unit === 'kg' ? 'A reorder level in kg has at most 3 decimals, for example 500 or 500.125.' : `A reorder level in ${REORDER_WORDS[unit]} is a whole number, for example ${unit === 'mm' ? '30000' : '4'}.`;
    else if (lv.units === 0n) errors.reorderLevel = 'The reorder level must be more than 0.';
    else if (lv.units >= (unit === 'kg' ? 1_000_000_000_000n : 1_000_000_000n)) errors.reorderLevel = 'The reorder level is too large.';
    else {
      reorderBasis = unit;
      reorderLevel = lv.value;
    }
  }

  // Nesting (CT12).
  const nesting = flagOf(input.nesting, 'Nesting', errors, 'nesting');
  if (nesting && shape && !shape.nestingAllowed) {
    const allowed = [...l.shapes.values()].filter((s) => s.nestingAllowed).map((s) => `${s.name.toLowerCase()}s`);
    errors.nesting = `Nesting is only for ${allowed.join(', ')} (CT12).`;
  }

  // The Tally stock item (P14): optional now; an active one with the product's HSN and stock unit.
  let stockItemId: number | null = null;
  const itemName = clean(input.stockItem);
  const item = itemName ? l.itemByName.get(low(itemName)) : Number.isSafeInteger(input.stockItemId) ? l.items.get(input.stockItemId as number) : undefined;
  if (itemName || (input.stockItemId !== null && input.stockItemId !== undefined && input.stockItemId !== '')) {
    if (!item) errors.stockItemId = itemName ? `There is no Tally stock item “${itemName}” in the ERP (import the stock items from Tally first).` : 'Choose the Tally stock item from the list.';
    else if (!item.isActive && !(keep && keep.stockItemId === item.id)) errors.stockItemId = `The Tally stock item “${item.name}” is deactivated.`;
    else stockItemId = item.id;
  }
  if (item && hsnId !== null && stockUnit && stockItemId !== null) {
    const p = linkProblem(item, hsnId, stockUnit, l);
    if (p) {
      errors.stockItemId = p;
      stockItemId = null;
    }
  }
  if (Object.keys(errors).length) return { errors, value: null };
  return {
    errors,
    value: { gradeId: grade!.id, shapeCode: shape!.code, dims, density, hsnId: hsnId!, buyUnit: buyUnit!, sellUnit: sellUnit!, stockUnit: stockUnit!, millLengths, reorderBasis, reorderLevel, nesting, stockItemId },
  };
}

/** P14: the stock item carries the product's HSN and unit, or why not. */
export function linkProblem(item: StockItemRow, hsnId: number, stockUnit: string, l: ProductLookups): string | null {
  if (item.hsnId !== hsnId) {
    const theirs = l.hsn.get(item.hsnId)?.code ?? '?';
    const ours = l.hsn.get(hsnId)?.code ?? '?';
    return `The Tally stock item “${item.name}” has HSN ${theirs}; this product has HSN ${ours}. Link a stock item with the same HSN (P14).`;
  }
  if (item.unit !== stockUnit) return `The Tally stock item “${item.name}” is kept in ${item.unit}; this product’s stock unit is ${stockUnit}. They must be the same (P14).`;
  return null;
}

/** As erp.product.size_key: the shape and every size box in order, as numeric(8,2) text ("ROUND:50.00:::…"). A section's weight per metre is not part of its size (025). */
export function sizeKey(shapeCode: string, dims: Partial<Record<DimKey, string>>): string {
  return [shapeCode, ...DIM_KEYS.filter((k) => k !== 'kgm').map((k) => dims[k] ?? '')].join(':');
}

/**
 * Whether each size is possible, asked of the database (erp.size_problem), for many products in one query.
 * With `withPiece`, the per-piece sizes (a plate's width × length) are needed too — the weight preview.
 */
export async function sizeProblems(db: Db, items: { shapeCode: string; dims: Record<string, string> }[], withPiece = false): Promise<({ dim: string; message: string } | null)[]> {
  if (!items.length) return [];
  const { rows } = await db.query<{ n: number; p: { dim: string; message: string } | null }>(
    `SELECT n::int, erp.size_problem(s, d, $3) AS p FROM unnest($1::text[], $2::jsonb[]) WITH ORDINALITY AS x(s, d, n) ORDER BY n`,
    [items.map((i) => i.shapeCode), items.map((i) => JSON.stringify(i.dims)), withPiece],
  );
  return rows.map((r) => r.p);
}

// ---------- the weight, in words (the number itself comes from the database) ----------

const groupThousands = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const trimZeros = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/**
 * How the weight is worked out, with the numbers put into the shape's formula — for the owner to check
 * ("π/4 × 50² × 1000 × 7.85 ÷ 1,000,000"). Text substitution only; nothing is calculated here.
 */
export function workingText(shape: ShapeRow, dims: Record<string, string>, lengthMm: string | null, density: string): string {
  const v = (k: DimKey) => trimZeros(dims[k] ?? '?');
  const L = shape.per === 'length' ? trimZeros(lengthMm ?? '1000') : v('length');  // a block's length is per piece, like a bar's
  if (shape.dims.includes('kgm')) return `${v('kgm')} kg per metre × ${L} mm ÷ ${groupThousands('1000')}`;
  const volume: Record<string, string> = {
    ROUND: `π/4 × ${v('dia')}² × ${L}`,
    FLAT: `${v('width')} × ${v('thickness')} × ${L}`,
    SQUARE: `${v('side')}² × ${L}`,
    HEX: `0.866 × ${v('af')}² × ${L}`,
    PLATE: `${v('thickness')} × ${v('width')} × ${v('length')}`,
    BLOCK: `${v('width')} × ${v('thickness')} × ${L}`,
    RING: `π/4 × (${v('od')}² − ${v('id')}²) × ${v('height')}`,
    CIRCLE: `π/4 × ${v('dia')}² × ${v('thickness')}`,
    ROUND_PIPE: `π × (${v('od')} − ${v('wall')}) × ${v('wall')} × ${L}`,
    SEAMLESS_TUBE: `π × (${v('od')} − ${v('wall')}) × ${v('wall')} × ${L}`,
    SQUARE_PIPE: `(${v('side')}² − (${v('side')} − 2 × ${v('wall')})²) × ${L}`,
    RECT_PIPE: `(${v('width')} × ${v('height')} − (${v('width')} − 2 × ${v('wall')}) × (${v('height')} − 2 × ${v('wall')})) × ${L}`,
  };
  return `${volume[shape.code] ?? shape.formula} × ${trimZeros(density)} ÷ ${groupThousands('1000000')}`;
}
