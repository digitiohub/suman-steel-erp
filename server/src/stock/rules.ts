// Phase 3b1 — the shared rules of stock pieces: the GRN form, the opening-stock form and the opening-stock import all
// check a piece row here, the same way (Check = Import). Sizes and weights are exact decimals read as text (P08):
// mm to 2 decimals, kg to 3, rupees to 2. A JSON number is refused (CLAUDE.md).

import type { Db } from '../db.js';
import { parseDecimal, tooManyDecimals } from '../decimal.js';
import { clean, type FieldErrors } from '../parties/rules.js';

export const LOCATIONS = ['main', 'qc_hold', 'samples', 'rejected'] as const;
export type Location = (typeof LOCATIONS)[number];
/** Only Main stock is ever sellable (N06, N07, Q10). */
export const LOCATION_WORDS: Record<Location, string> = { main: 'Main stock', qc_hold: 'QC hold', samples: 'Samples', rejected: 'Rejected — return to vendor' };
/** Places a bar only passes through: material a customer sent back (K06), and bars on the way between our branches (BT05). */
export const PASSING_WORDS: Record<string, string> = { returned_qc: 'Returned — QC', in_transit: 'On the way to a branch' };
/** Every place a bar can be, in words. */
export const placeWord = (l: string): string => LOCATION_WORDS[l as Location] ?? PASSING_WORDS[l] ?? l;
export const SPLIT_MODES = ['length', 'weighed'] as const;
export type SplitMode = (typeof SPLIT_MODES)[number];
export const SPLIT_WORDS: Record<SplitMode, string> = { length: 'Split by length / size', weighed: 'Weighed piece by piece' };

/** What a piece of this product holds (shapes, 014): a length, a plate's width × length, or nothing (fixed size). */
export type SizeKind = 'length' | 'plate' | 'fixed';
export interface StockProduct {
  id: number;
  code: string;
  label: string;
  shapeCode: string;
  sizeKind: SizeKind;
  isActive: boolean;
  /** The first mill length (P09). */
  millLength: string | null;
  /** The shape's cross-section sizes (shape.dims): what an "actual size" may give. */
  sectionDims: string[];
}

export async function loadStockProducts(db: Db, ids: number[]): Promise<Map<number, StockProduct>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query<StockProduct>(
    `SELECT p.id::int AS id, p.code, erp.product_label(p.id) AS label, p.shape_code AS "shapeCode", p.is_active AS "isActive",
            CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind",
            (SELECT trim_scale(m.length_mm)::text FROM erp.product_mill_length m WHERE m.product_id = p.id ORDER BY m.seq LIMIT 1) AS "millLength",
            s.dims AS "sectionDims"
       FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = ANY ($1)`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

type Parsed = { value?: string | null; error?: string };

/** A size in mm: more than 0, at most 2 decimals. */
export function parseMm(v: unknown, label: string, required: boolean): Parsed {
  const d = parseDecimal(v, 2);
  if (d === null) return required ? { error: `Enter the ${label} in mm.` } : { value: null };
  if (!d.ok) return { error: d.reason === 'not-text' ? `Send the ${label} as text.` : d.reason === 'places' ? tooManyDecimals(`The ${label}`, String(v), 2) : `The ${label} is a number of mm, for example 5500.` };
  if (d.units === 0n) return { error: `The ${label} must be more than 0 mm.` };
  if (d.value.split('.')[0]!.length > 8) return { error: `The ${label} is too large.` };
  return { value: d.value };
}

/** A weight in kg: more than 0, at most 3 decimals (P08). */
export function parseKgValue(v: unknown, label: string, required: boolean): Parsed {
  const d = parseDecimal(v, 3);
  if (d === null) return required ? { error: `Enter the ${label} in kg.` } : { value: null };
  if (!d.ok) return { error: d.reason === 'not-text' ? `Send the ${label} as text.` : d.reason === 'places' ? tooManyDecimals(`The ${label}`, String(v), 3) : `The ${label} is a number of kg, for example 1250.500.` };
  if (d.units === 0n) return { error: `The ${label} must be more than 0 kg.` };
  if (d.value.split('.')[0]!.length > 11) return { error: `The ${label} is too large.` };
  return { value: d.value };
}

/** A rate in rupees: more than 0, at most 2 decimals. */
export function parseRateValue(v: unknown, label: string, required: boolean): Parsed {
  const d = parseDecimal(v, 2);
  if (d === null) return required ? { error: `Enter the ${label} in rupees, above 0.` } : { value: null };
  if (!d.ok) return { error: d.reason === 'not-text' ? `Send the ${label} as text.` : d.reason === 'places' ? tooManyDecimals(`The ${label}`, String(v), 2) : `The ${label} is an amount in rupees, for example 95.50.` };
  if (d.units === 0n) return { error: `The ${label} must be above 0 (N11).` };
  if (d.value.split('.')[0]!.length > 12) return { error: `The ${label} is too large.` };
  return { value: d.value };
}

/** A whole count of pieces: 1 or more. Text or a whole number (a count is not money or weight). */
export function parseCount(v: unknown, label: string): { value?: number; error?: string } {
  const t = typeof v === 'number' ? (Number.isSafeInteger(v) ? String(v) : '') : clean(v);
  if (!t) return { error: `Enter the number of ${label}.` };
  if (!/^\d{1,6}$/.test(t)) return { error: `The number of ${label} is a whole number, for example 4.` };
  const n = Number(t);
  if (n < 1 || n > 100000) return { error: `The number of ${label} is from 1 to 100000.` };
  return { value: n };
}

export interface PieceInput {
  pieces: number;
  lengthMm: string | null;
  widthMm: string | null;
  /** The actual cross-section when it differs from the ordered size (Ø51 for an ordered Ø50), mm as text by size key. */
  section: Record<string, string> | null;
  weighedKg: string | null;
  rackId: number | null;
  heatNo: string | null;
}

/** The shape's cross-section sizes a piece may give as "actual size" (shape.dims), with their words. */
export const SECTION_WORDS: Record<string, string> = { dia: 'diameter', width: 'width', thickness: 'thickness', side: 'side', af: 'across flats', od: 'outer diameter', id: 'inner diameter', height: 'height', wall: 'wall' };

/**
 * One bar of a GRN line (or a bundle: several small pieces under one number, Q01), as Stores measures it at the
 * unloading bay (owner, 13 Nov 2026): the ACTUAL length (bars, pipes, blocks) or width × length (plates), the rack,
 * and — only when it differs from the ordered size — the actual cross-section. The product stays the ordered one.
 */
export function checkPiece(raw: Record<string, unknown> | undefined, at: string, product: StockProduct & { sectionDims?: string[] }, opts: { weighed: boolean; bundle: boolean; rackIds: Set<number> }, errors: FieldErrors): PieceInput | null {
  const before = Object.keys(errors).length;
  const c = parseCount(raw?.pieces ?? '1', 'pieces');
  if (c.error) errors[`${at}.pieces`] = c.error;
  else if (c.value! > 1 && !opts.bundle) errors[`${at}.pieces`] = 'One number per bar: tick “Bundle” to keep several small pieces under one number (Q01).';
  let lengthMm: string | null = null;
  let widthMm: string | null = null;
  if (product.sizeKind === 'length' || product.sizeKind === 'plate') {
    const l = parseMm(raw?.lengthMm, 'measured length', true);
    if (l.error) errors[`${at}.lengthMm`] = l.error;
    else lengthMm = l.value!;
  } else if (clean(raw?.lengthMm)) errors[`${at}.lengthMm`] = `A ${product.label} has a fixed size: no length per piece.`;
  if (product.sizeKind === 'plate') {
    const w = parseMm(raw?.widthMm, 'measured width', true);
    if (w.error) errors[`${at}.widthMm`] = w.error;
    else widthMm = w.value!;
  } else if (clean(raw?.widthMm)) errors[`${at}.widthMm`] = 'Only a plate has a width per piece.';
  let section: Record<string, string> | null = null;
  const rawSection = raw?.section && typeof raw.section === 'object' ? (raw.section as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(rawSection)) {
    if (!clean(v)) continue;
    if (!(product.sectionDims ?? []).includes(k)) {
      errors[`${at}.section.${k}`] = `A ${product.label} has no ${SECTION_WORDS[k] ?? k}.`;
      continue;
    }
    const d = parseMm(v, `actual ${SECTION_WORDS[k] ?? k}`, true);
    if (d.error) errors[`${at}.section.${k}`] = d.error;
    else section = { ...(section ?? {}), [k]: d.value! };
  }
  let weighedKg: string | null = null;
  if (opts.weighed && clean(raw?.weighedKg)) {
    const w = parseKgValue(raw?.weighedKg, 'weight of this bar', true);
    if (w.error) errors[`${at}.weighedKg`] = w.error;
    else weighedKg = w.value!;
  } else if (opts.weighed && raw?.weighedKg !== undefined && typeof raw.weighedKg !== 'string') errors[`${at}.weighedKg`] = 'Send the weight of this bar as text.';
  const rackId = typeof raw?.rackId === 'number' && Number.isSafeInteger(raw.rackId) ? raw.rackId : /^\d+$/.test(clean(raw?.rackId)) ? Number(clean(raw?.rackId)) : null;
  if (rackId === null) errors[`${at}.rackId`] = 'Choose the rack (Q11).';
  else if (!opts.rackIds.has(rackId)) errors[`${at}.rackId`] = 'This rack is not in use: choose one from the rack list (Q11).';
  const heatNo = clean(raw?.heatNo) || null;
  if (heatNo && heatNo.length > 40) errors[`${at}.heatNo`] = 'The heat number is longer than 40 characters.';
  if (Object.keys(errors).length > before) return null;
  return { pieces: c.value!, lengthMm, widthMm, section, weighedKg, rackId, heatNo };
}

/** The racks in use, by id and by code (the forms pick by id, the import by code). */
export async function activeRacks(db: Db): Promise<{ ids: Set<number>; byCode: Map<string, number> }> {
  const { rows } = await db.query<{ id: number; code: string }>('SELECT id::int AS id, code FROM erp.rack WHERE is_active');
  return { ids: new Set(rows.map((r) => r.id)), byCode: new Map(rows.map((r) => [r.code.toUpperCase(), r.id])) };
}

/** The database's own size check of an opening-stock row (erp.opening_line_problem), for many rows in one go. */
export async function openingProblems(db: Db, rows: { productId: number; pieces: number; lengthMm: string | null; widthMm: string | null }[]): Promise<(string | null)[]> {
  if (!rows.length) return [];
  const { rows: out } = await db.query<{ n: number; p: string | null }>(
    `SELECT x.n, erp.opening_line_problem(x.product, x.pieces, x.len, x.wid) AS p
       FROM jsonb_to_recordset($1::jsonb) AS x(n int, product bigint, pieces int, len numeric, wid numeric) ORDER BY x.n`,
    [JSON.stringify(rows.map((r, i) => ({ n: i, product: r.productId, pieces: r.pieces, len: r.lengthMm, wid: r.widthMm })))],
  );
  return out.map((r) => r.p);
}

// ---------- opening stock (N11) ----------

export interface OpeningRowInput {
  /** The saved row this is (when a draft batch is changed): it keeps its identity and its own rate. */
  id: number | null;
  productId: number;
  pieces: number;
  lengthMm: string | null;
  widthMm: string | null;
  weightKg: string;
  location: Location;
  rackId: number;
  heatNo: string | null;
  mtcRef: string | null;
  /** O08: only when ticked — its piece is "MTC pending" until the MTC is received (step 3b2). */
  mtcRequired: boolean;
  /** What is already painted on the bar (owner, 13 Nov 2026): kept and searchable. */
  oldMarking: string | null;
}

/**
 * One opening-stock row, from the form or the import (N11): the physical part only (owner, 13 Nov 2026) — product,
 * pieces, size or length, weight, rack and the old marking. Heat number and MTC are optional — listed as missing,
 * never refused. The value (rate per kg of each item) is entered separately by the Accounts head or an Owner.
 */
export function checkOpeningRow(raw: Record<string, unknown>, at: string, product: StockProduct | undefined, rackIds: Set<number>, errors: FieldErrors): OpeningRowInput | null {
  const before = Object.keys(errors).length;
  if (!product) {
    errors[`${at}.productId`] = 'Choose the product (a product code such as P-00012).';
    return null;
  }
  if (!product.isActive) errors[`${at}.productId`] = `${product.label} is deactivated: pick an active product (P12).`;
  const c = parseCount(raw.pieces ?? '1', 'pieces');
  if (c.error) errors[`${at}.pieces`] = c.error;
  let lengthMm: string | null = null;
  let widthMm: string | null = null;
  if (product.sizeKind === 'length' || product.sizeKind === 'plate') {
    const l = parseMm(raw.lengthMm, 'length', true);
    if (l.error) errors[`${at}.lengthMm`] = l.error;
    else lengthMm = l.value!;
  } else if (clean(raw.lengthMm)) errors[`${at}.lengthMm`] = `A ${product.label} has a fixed size: no length.`;
  if (product.sizeKind === 'plate') {
    const w = parseMm(raw.widthMm, 'width', true);
    if (w.error) errors[`${at}.widthMm`] = w.error;
    else widthMm = w.value!;
  } else if (clean(raw.widthMm)) errors[`${at}.widthMm`] = 'Only a plate has a width per piece.';
  const w = parseKgValue(raw.weightKg, 'weight', true);
  if (w.error) errors[`${at}.weightKg`] = w.error;
  const location = (clean(raw.location) || 'main') as Location;
  if (!(LOCATIONS as readonly string[]).includes(location)) errors[`${at}.location`] = 'Choose Main stock, QC hold, Samples or Rejected — return to vendor.';
  const rackId = typeof raw.rackId === 'number' && Number.isSafeInteger(raw.rackId) ? raw.rackId : /^\d+$/.test(clean(raw.rackId)) ? Number(clean(raw.rackId)) : null;
  if (rackId === null) errors[`${at}.rackId`] = 'Choose the rack (Q11).';
  else if (!rackIds.has(rackId)) errors[`${at}.rackId`] = 'This rack is not in use: choose one from the rack list (Q11).';
  const heatNo = clean(raw.heatNo) || null;
  if (heatNo && heatNo.length > 40) errors[`${at}.heatNo`] = 'The heat number is longer than 40 characters.';
  const mtcRef = clean(raw.mtcRef) || null;
  if (mtcRef && mtcRef.length > 80) errors[`${at}.mtcRef`] = 'The MTC reference is longer than 80 characters.';
  if (Object.keys(errors).length > before) return null;
  // O08: "MTC required" only when ticked (true, or yes in the import); anything else that is not empty or no is refused.
  const m = raw.mtcRequired;
  const mText = typeof m === 'string' ? m.trim().toLowerCase() : '';
  const mtcRequired = m === true || ['yes', 'y', 'true', '1'].includes(mText);
  if (!(m === undefined || m === null || typeof m === 'boolean' || ['', 'no', 'n', 'false', '0', 'yes', 'y', 'true', '1'].includes(mText))) {
    errors[`${at}.mtcRequired`] = 'MTC required: write Yes, or leave it empty.';
  }
  const oldMarking = clean(raw.oldMarking) || null;
  if (oldMarking && oldMarking.length > 40) errors[`${at}.oldMarking`] = 'The old marking is longer than 40 characters.';
  if (Object.keys(errors).length > before) return null;
  const savedId = typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0 ? raw.id : /^\d{1,15}$/.test(clean(raw.id)) ? Number(clean(raw.id)) : null;
  return { id: savedId, productId: product.id, pieces: c.value!, lengthMm, widthMm, weightKg: w.value!, location, rackId: rackId!, heatNo, mtcRef, mtcRequired, oldMarking };
}

/** What a row lacks that is optional (N11): listed as "missing", never refused. */
export const openingMissing = (r: { heatNo: string | null; mtcRef: string | null }): string[] => [...(r.heatNo ? [] : ['Heat number missing']), ...(r.mtcRef ? [] : ['MTC missing'])];

/**
 * Saves the rows of a draft opening-stock batch (the form saves the whole list; the import writes a new batch).
 * A row that was saved before keeps its identity — and with it the rate the Accounts head may have given that row —
 * and is updated in place; only the rows taken out of the list are deleted (Codex, 15 Nov 2026).
 */
export async function saveOpeningRows(db: Db, batchId: number, rows: OpeningRowInput[]): Promise<void> {
  const existing = new Set((await db.query<{ id: number }>('SELECT id::int AS id FROM erp.opening_stock_line WHERE batch_id = $1', [batchId])).rows.map((r) => r.id));
  const kept = new Set(rows.map((r) => r.id).filter((x): x is number => x !== null && existing.has(x)));
  const removed = [...existing].filter((x) => !kept.has(x));
  if (removed.length) await db.query('DELETE FROM erp.opening_stock_line WHERE batch_id = $1 AND id = ANY($2::bigint[])', [batchId, removed]);
  // Kept rows move out of the way first, so their new row numbers never collide while they are renumbered.
  if (kept.size) await db.query('UPDATE erp.opening_stock_line SET line_no = 100000 - line_no WHERE batch_id = $1 AND id = ANY($2::bigint[])', [batchId, [...kept]]);
  for (const [i, r] of rows.entries()) {
    const values = [batchId, i + 1, r.productId, r.pieces, r.lengthMm, r.widthMm, r.weightKg, r.location, r.rackId, r.heatNo, r.mtcRef, r.oldMarking, r.mtcRequired];
    if (r.id !== null && kept.has(r.id)) {
      await db.query(
        `UPDATE erp.opening_stock_line SET line_no = $2, product_id = $3, pieces = $4, length_mm = $5::numeric, width_mm = $6::numeric, weight_kg = $7::numeric,
                location = $8, rack_id = $9, heat_no = $10, mtc_ref = $11, old_marking = $12, mtc_required = $13 WHERE batch_id = $1 AND id = $14`,
        [...values, r.id],
      );
    } else {
      await db.query(
        `INSERT INTO erp.opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, width_mm, weight_kg, location, rack_id, heat_no, mtc_ref, old_marking, mtc_required)
         VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8, $9, $10, $11, $12, $13)`,
        values,
      );
    }
  }
}
