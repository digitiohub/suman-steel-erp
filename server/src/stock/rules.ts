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
  /** The first mill length (P09), the nominal length of a bar received against an order without one. */
  millLength: string | null;
}

export async function loadStockProducts(db: Db, ids: number[]): Promise<Map<number, StockProduct>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query<StockProduct>(
    `SELECT p.id::int AS id, p.code, erp.product_label(p.id) AS label, p.shape_code AS "shapeCode", p.is_active AS "isActive",
            CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind",
            (SELECT trim_scale(m.length_mm)::text FROM erp.product_mill_length m WHERE m.product_id = p.id ORDER BY m.seq LIMIT 1) AS "millLength"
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
  /** Q06: true when someone entered or confirmed the length; a length left at the order's mill length is Nominal. */
  lengthMeasured: boolean;
  weighedKg: string | null;
  rackId: number | null;
  heatNo: string | null;
}

/**
 * One piece row of a GRN line (or a bundle: several pieces under one number, Q01). `nominal` is the order's mill
 * length (P09, Q06): a length equal to it stays Nominal unless confirmed; any other length was entered: Measured.
 */
export function checkPiece(raw: Record<string, unknown> | undefined, at: string, product: StockProduct, opts: { weighed: boolean; bundle: boolean; nominal: string | null; rackIds: Set<number> }, errors: FieldErrors): PieceInput | null {
  const before = Object.keys(errors).length;
  const c = parseCount(raw?.pieces ?? '1', 'pieces');
  if (c.error) errors[`${at}.pieces`] = c.error;
  else if (c.value! > 1 && !opts.bundle) errors[`${at}.pieces`] = 'One number per piece: tick “Bundle” to keep several small pieces under one number (Q01).';
  let lengthMm: string | null = null;
  let widthMm: string | null = null;
  if (product.sizeKind === 'length' || product.sizeKind === 'plate') {
    const l = parseMm(raw?.lengthMm, 'length', true);
    if (l.error) errors[`${at}.lengthMm`] = l.error;
    else lengthMm = l.value!;
  } else if (clean(raw?.lengthMm)) errors[`${at}.lengthMm`] = `A ${product.label} has a fixed size: no length per piece.`;
  if (product.sizeKind === 'plate') {
    const w = parseMm(raw?.widthMm, 'width', true);
    if (w.error) errors[`${at}.widthMm`] = w.error;
    else widthMm = w.value!;
  } else if (clean(raw?.widthMm)) errors[`${at}.widthMm`] = 'Only a plate has a width per piece.';
  let weighedKg: string | null = null;
  if (opts.weighed) {
    const w = parseKgValue(raw?.weighedKg, 'weight of this piece', true);
    if (w.error) errors[`${at}.weighedKg`] = w.error;
    else weighedKg = w.value!;
  }
  const rackId = typeof raw?.rackId === 'number' && Number.isSafeInteger(raw.rackId) ? raw.rackId : /^\d+$/.test(clean(raw?.rackId)) ? Number(clean(raw?.rackId)) : null;
  if (rackId === null) errors[`${at}.rackId`] = 'Choose the rack (Q11).';
  else if (!opts.rackIds.has(rackId)) errors[`${at}.rackId`] = 'This rack is not in use: choose one from the rack list (Q11).';
  const heatNo = clean(raw?.heatNo) || null;
  if (heatNo && heatNo.length > 40) errors[`${at}.heatNo`] = 'The heat number is longer than 40 characters.';
  if (Object.keys(errors).length > before) return null;
  const nominal = opts.nominal === null ? null : parseDecimal(opts.nominal, 2);
  const sameAsNominal = nominal !== null && nominal.ok && lengthMm !== null && nominal.value === lengthMm;
  const lengthMeasured = lengthMm === null ? false : raw?.lengthMeasured === true || !sameAsNominal;
  return { pieces: c.value!, lengthMm, widthMm, lengthMeasured, weighedKg, rackId, heatNo };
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
  productId: number;
  pieces: number;
  lengthMm: string | null;
  widthMm: string | null;
  weightKg: string;
  rate: string;
  location: Location;
  rackId: number;
  heatNo: string | null;
  mtcRef: string | null;
}

/**
 * One opening-stock row, from the form or the import (N11): product, pieces, size or length, weight, a rate above 0
 * (₹ per kg) and the rack. Heat number and MTC are optional — listed as missing, never refused.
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
  const r = parseRateValue(raw.rate, 'rate (₹ per kg)', true);
  if (r.error) errors[`${at}.rate`] = r.error;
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
  return { productId: product.id, pieces: c.value!, lengthMm, widthMm, weightKg: w.value!, rate: r.value!, location, rackId: rackId!, heatNo, mtcRef };
}

/** What a row lacks that is optional (N11): listed as "missing", never refused. */
export const openingMissing = (r: { heatNo: string | null; mtcRef: string | null }): string[] => [...(r.heatNo ? [] : ['Heat number missing']), ...(r.mtcRef ? [] : ['MTC missing'])];

/** Replaces the rows of a draft opening-stock batch (the form saves the whole list; the import writes a new batch). */
export async function saveOpeningRows(db: Db, batchId: number, rows: OpeningRowInput[]): Promise<void> {
  await db.query('DELETE FROM erp.opening_stock_line WHERE batch_id = $1', [batchId]);
  for (const [i, r] of rows.entries()) {
    await db.query(
      `INSERT INTO erp.opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, width_mm, weight_kg, rate, location, rack_id, heat_no, mtc_ref)
       VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9, $10, $11, $12)`,
      [batchId, i + 1, r.productId, r.pieces, r.lengthMm, r.widthMm, r.weightKg, r.rate, r.location, r.rackId, r.heatNo, r.mtcRef],
    );
  }
}
