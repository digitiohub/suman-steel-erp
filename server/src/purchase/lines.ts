// Phase 3a — the lines of a purchase requisition and a purchase order: read from the screen as text, checked in
// plain words, and saved. Quantities, weights, lengths and rates are exact decimals counted on the text (3 decimals
// for kg and metres, whole pieces and bars, 2 for rupees); weights, values and GST are worked out only in the
// database (erp.line_weight_kg, erp.po_line_amount, erp.gst_split — db/schema/015_purchase.sql).

import type pg from 'pg';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { parseDecimal, parseRupees, tooManyDecimals } from '../decimal.js';
import { FieldsError } from '../parties/common.js';
import { clean, type FieldErrors } from '../parties/rules.js';

export const UNITS = ['kg', 'pcs', 'bar', 'm'] as const;
export type Unit = (typeof UNITS)[number];
export const UNIT_WORDS: Record<Unit, string> = { kg: 'kg', pcs: 'pcs', bar: 'bars', m: 'm' };

/** The six rate bases of the blueprint (O02). */
export const RATE_BASES = ['per_kg', 'per_piece', 'per_bar', 'per_metre', 'per_lot', 'per_service'] as const;
export type RateBasis = (typeof RATE_BASES)[number];
export const BASIS_WORDS: Record<RateBasis, string> = {
  per_kg: '₹ per kg',
  per_piece: '₹ per piece',
  per_bar: '₹ per bar',
  per_metre: '₹ per metre',
  per_lot: '₹ per lot',
  per_service: '₹ per service',
};
/** The basis a new line starts with, from its unit; it can be changed. */
export const DEFAULT_BASIS: Record<Unit, RateBasis> = { kg: 'per_kg', pcs: 'per_piece', bar: 'per_kg', m: 'per_metre' };

export const FREIGHT_TERMS = ['paid', 'to_pay', 'ex_works'] as const;
export const FREIGHT_WORDS: Record<(typeof FREIGHT_TERMS)[number], string> = { paid: 'Paid', to_pay: 'To-Pay', ex_works: 'Ex-works' };
export const SEND_VIA = ['email', 'whatsapp', 'hand', 'other'] as const;
/** What the rate column of a draft sent before its rates are final shows (owner, 12 Nov 2026), chosen per order. */
export const DRAFT_RATE_WORDINGS = ['as_negotiated', 'through_broker'] as const;
export type DraftRateWording = (typeof DRAFT_RATE_WORDINGS)[number];
export const DRAFT_RATE_WORDS: Record<DraftRateWording, string> = { as_negotiated: 'As negotiated', through_broker: 'Through broker' };
export const VIA_WORDS: Record<(typeof SEND_VIA)[number], string> = { email: 'By email', whatsapp: 'On WhatsApp', hand: 'By hand', other: 'Other' };

export const MAX_LINES = 200;

/** What the screens need to know about a product to put it on a line. */
export interface LineProduct {
  id: number;
  label: string;
  isActive: boolean;
  buyUnit: Unit;
  hsnId: number;
  per: 'length' | 'piece';
  shape: string;
  millLength: string | null;
}

export async function loadLineProducts(db: Db, ids: number[]): Promise<Map<number, LineProduct>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<LineProduct>(
    `SELECT p.id::int AS id, erp.product_label(p.id) AS label, p.is_active AS "isActive", p.buy_unit AS "buyUnit", p.hsn_id::int AS "hsnId",
            s.per, s.code AS shape,
            (SELECT trim_scale(m.length_mm)::text FROM erp.product_mill_length m WHERE m.product_id = p.id ORDER BY m.seq LIMIT 1) AS "millLength"
       FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = ANY ($1)`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

/** A positive id from the screen, or null. */
export function idOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^\d{1,15}$/.test(v) && Number(v) > 0) return Number(v);
  return null;
}

/** A quantity in its unit: kg and metres to 3 decimals, pieces and bars whole. Text only. */
export function parseQuantity(v: unknown, unit: Unit, label: string): { value?: string; error?: string } {
  const places = unit === 'pcs' || unit === 'bar' ? 0 : 3;
  const d = parseDecimal(v, places);
  if (d === null) return { error: `Enter the ${label}.` };
  if (!d.ok) {
    if (d.reason === 'not-text') return { error: `Send the ${label} as text.` };
    if (d.reason === 'places') return { error: places === 0 ? `The ${label} in ${UNIT_WORDS[unit]} is a whole number.` : tooManyDecimals(`The ${label}`, String(v), places) };
    return { error: `The ${label} is a number, for example ${places === 0 ? '10' : '500.250'}.` };
  }
  if (d.units === 0n) return { error: `The ${label} must be more than zero.` };
  if (d.value.split('.')[0]!.length > 11) return { error: `The ${label} is too large.` };
  return { value: d.value };
}

export function parseRate(v: unknown): { value?: string | null; error?: string } {
  const d = parseRupees(v);
  if (d === null) return { value: null };
  if (!d.ok) {
    if (d.reason === 'not-text') return { error: 'Send the rate as text.' };
    if (d.reason === 'places') return { error: tooManyDecimals('The rate', String(v), 2) };
    return { error: 'The rate is an amount in rupees, for example 95.50.' };
  }
  if (d.units === 0n) return { error: 'The rate must be more than zero.' };
  if (d.value.split('.')[0]!.length > 12) return { error: 'The rate is too large.' };
  return { value: d.value };
}

function parseOptional(v: unknown, places: number, label: string, maxWhole: number): { value?: string | null; error?: string } {
  const d = parseDecimal(v, places);
  if (d === null) return { value: null };
  if (!d.ok) return { error: d.reason === 'places' ? tooManyDecimals(label, String(v), places) : d.reason === 'not-text' ? `Send the ${label.toLowerCase()} as text.` : `${label} is a number.` };
  if (d.units === 0n) return { error: `${label} must be more than zero.` };
  if (d.value.split('.')[0]!.length > maxWhole) return { error: `${label} is too large.` };
  return { value: d.value };
}

/** A calendar date "YYYY-MM-DD" that really exists, or null. */
export function isoDate(v: unknown): string | null {
  const t = clean(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
}

// ---------- requisition lines (R02) ----------

export interface RequisitionLineInput {
  productId: number;
  quantity: string;
  unit: Unit;
  requiredBy: string;
  purpose: 'stock';
  note: string | null;
}

/** Checks the requisition's lines; one message per field, keyed "lines.2.quantity". */
export async function checkRequisitionLines(db: Db, raw: unknown, today: string): Promise<RequisitionLineInput[]> {
  const list = Array.isArray(raw) ? raw : [];
  const errors: FieldErrors = {};
  if (list.length === 0) errors.lines = 'Add at least one line: a product, the quantity, the required-by date and the purpose (R02).';
  if (list.length > MAX_LINES) errors.lines = `At most ${MAX_LINES} lines on one requisition.`;
  const products = await loadLineProducts(db, list.map((l) => idOf((l as Record<string, unknown>)?.productId)).filter((x): x is number => x !== null));
  const out: RequisitionLineInput[] = [];
  list.slice(0, MAX_LINES).forEach((l: Record<string, unknown>, i) => {
    const n = i + 1;
    const p = products.get(idOf(l?.productId) ?? 0);
    if (!p) {
      errors[`lines.${n}.productId`] = `Line ${n}: choose the product.`;
      return;
    }
    if (!p.isActive) errors[`lines.${n}.productId`] = `Line ${n}: ${p.label} is deactivated — pick an active product (P12).`;
    const q = parseQuantity(l.quantity, p.buyUnit, 'quantity');
    if (q.error) errors[`lines.${n}.quantity`] = `Line ${n}: ${q.error}`;
    const requiredBy = isoDate(l.requiredBy);
    if (!requiredBy) errors[`lines.${n}.requiredBy`] = `Line ${n}: enter the required-by date.`;
    else if (requiredBy < today) errors[`lines.${n}.requiredBy`] = `Line ${n}: the required-by date has already passed.`;
    const purpose = clean(l.purpose) || 'stock';
    // [PENDING Phase 4] the purpose can be a named sales order once sales orders exist.
    if (purpose !== 'stock') errors[`lines.${n}.purpose`] = `Line ${n}: sales orders come in Phase 4 — for now a requisition is for stock (R02).`;
    const note = clean(l.note) || null;
    if (note && note.length > 300) errors[`lines.${n}.note`] = `Line ${n}: the note is longer than 300 characters.`;
    if (q.value && requiredBy) out.push({ productId: p.id, quantity: q.value, unit: p.buyUnit, requiredBy, purpose: 'stock', note });
  });
  if (Object.keys(errors).length) throw new FieldsError(errors);
  return out;
}

export async function saveRequisitionLines(db: pg.PoolClient, requisitionId: number, lines: RequisitionLineInput[]): Promise<void> {
  await db.query('DELETE FROM erp.purchase_requisition_line WHERE requisition_id = $1', [requisitionId]);
  for (const [i, l] of lines.entries()) {
    await db.query(
      `INSERT INTO erp.purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by, purpose, note)
       VALUES ($1, $2, $3, $4::numeric, $5, $6::date, $7, $8)`,
      [requisitionId, i + 1, l.productId, l.quantity, l.unit, l.requiredBy, l.purpose, l.note],
    );
  }
}

// ---------- purchase order lines (O01, O02, O05, P09, P10) ----------

export interface OrderLineInput {
  id: number | null;
  productId: number;
  requisitionLineId: number | null;
  quantity: string;
  unit: Unit;
  lengthMm: string | null;
  /** Typed by the person; otherwise worked out from the product. */
  weightKg: string | null;
  rate: string | null;
  rateBasis: RateBasis | null;
  note: string | null;
}

interface FreeLine {
  id: number;
  productId: number;
  unit: Unit;
  free: string;
  status: string;
  number: string | null;
  lineNo: number;
}

/**
 * Checks an order's lines. A line from a requisition keeps the requisition's product and unit and may take only
 * what is still free to order (R05; drafts of this order do not count against themselves).
 */
export async function checkOrderLines(db: Db, raw: unknown, orderId: number | null): Promise<OrderLineInput[]> {
  const list = Array.isArray(raw) ? raw : [];
  const errors: FieldErrors = {};
  if (list.length === 0) errors.lines = 'Add at least one line.';
  if (list.length > MAX_LINES) errors.lines = `At most ${MAX_LINES} lines on one order.`;
  const reqIds = list.map((l) => idOf((l as Record<string, unknown>)?.requisitionLineId)).filter((x): x is number => x !== null);
  const free = new Map<number, FreeLine>();
  if (reqIds.length) {
    const { rows } = await db.query<FreeLine>(
      `SELECT l.id::int AS id, l.product_id::int AS "productId", l.unit, q.status, q.number, l.line_no AS "lineNo",
              (greatest(l.quantity - l.closed_qty - coalesce((SELECT sum(ol.quantity - ol.returned_qty) FROM erp.purchase_order_line ol JOIN erp.purchase_order o ON o.id = ol.po_id
                                                            WHERE ol.requisition_line_id = l.id AND o.status <> 'cancelled' AND o.id IS DISTINCT FROM $2), 0), 0))::text AS free
         FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id WHERE l.id = ANY ($1)`,
      [reqIds, orderId],
    );
    for (const r of rows) free.set(r.id, r);
  }
  const productIds = list.map((l) => {
    const r = l as Record<string, unknown>;
    const fromReq = free.get(idOf(r?.requisitionLineId) ?? 0);
    return fromReq?.productId ?? idOf(r?.productId);
  });
  const products = await loadLineProducts(db, productIds.filter((x): x is number => x !== null));
  const takenHere = new Map<number, bigint>();
  const out: OrderLineInput[] = [];
  list.slice(0, MAX_LINES).forEach((l: Record<string, unknown>, i) => {
    const n = i + 1;
    const reqLineId = idOf(l?.requisitionLineId);
    const req = reqLineId ? free.get(reqLineId) : undefined;
    if (reqLineId && !req) {
      errors[`lines.${n}.requisitionLineId`] = `Line ${n}: that requisition line does not exist.`;
      return;
    }
    if (req && req.status !== 'submitted') errors[`lines.${n}.requisitionLineId`] = `Line ${n}: requisition ${req.number ?? ''} is ${req.status}, so nothing more is ordered from it.`;
    const p = products.get(req?.productId ?? idOf(l?.productId) ?? 0);
    if (!p) {
      errors[`lines.${n}.productId`] = `Line ${n}: choose the product.`;
      return;
    }
    if (!p.isActive) errors[`lines.${n}.productId`] = `Line ${n}: ${p.label} is deactivated — pick an active product (P12).`;
    const unitText = clean(l.unit);
    const unit: Unit = req ? req.unit : (UNITS as readonly string[]).includes(unitText) ? (unitText as Unit) : p.buyUnit;
    if (req && unitText && unitText !== req.unit) errors[`lines.${n}.unit`] = `Line ${n}: a line from requisition ${req.number} stays in ${UNIT_WORDS[req.unit]} (R05).`;
    const q = parseQuantity(l.quantity, unit, 'quantity');
    if (q.error) errors[`lines.${n}.quantity`] = `Line ${n}: ${q.error}`;
    if (req && q.value) {
      // Compared in thousandths, on the text (a whole number of pieces reads the same with 3 decimals).
      const want = parseDecimal(q.value, 3);
      const left = parseDecimal(req.free, 3);
      const sofar = takenHere.get(req.id) ?? 0n;
      const wantUnits = want && want.ok ? want.units : 0n;
      if (left && left.ok && sofar + wantUnits > left.units) {
        errors[`lines.${n}.quantity`] = `Line ${n}: requisition ${req.number} line ${req.lineNo} has only ${req.free.replace(/\.?0+$/, '') || '0'} ${UNIT_WORDS[unit]} left to order (R05).`;
      }
      takenHere.set(req.id, sofar + wantUnits);
    }
    let lengthMm: string | null = null;
    if (unit === 'pcs' || unit === 'bar') {
      const len = parseOptional(l.lengthMm, 2, 'The length (mm)', 5);
      if (len.error) errors[`lines.${n}.lengthMm`] = `Line ${n}: ${len.error}`;
      // P09: a bar's mill length starts from the product's first (default) mill length.
      lengthMm = len.value ?? (p.per === 'length' ? p.millLength : null);
    }
    const w = parseOptional(l.weightKg, 3, 'The weight (kg)', 11);
    if (w.error) errors[`lines.${n}.weightKg`] = `Line ${n}: ${w.error}`;
    const typedWeight = unit === 'kg' ? null : (w.value ?? null);
    const rate = parseRate(l.rate);
    if (rate.error) errors[`lines.${n}.rate`] = `Line ${n}: ${rate.error}`;
    const basisText = clean(l.rateBasis);
    if (basisText && !(RATE_BASES as readonly string[]).includes(basisText)) errors[`lines.${n}.rateBasis`] = `Line ${n}: choose one of the six rate bases (O02).`;
    const note = clean(l.note) || null;
    if (note && note.length > 300) errors[`lines.${n}.note`] = `Line ${n}: the note is longer than 300 characters.`;
    if (q.value) {
      out.push({
        id: idOf(l.id),
        productId: p.id,
        requisitionLineId: req?.id ?? null,
        quantity: q.value,
        unit,
        lengthMm,
        weightKg: typedWeight,
        rate: rate.value ?? null,
        rateBasis: (basisText || null) as RateBasis | null,
        note,
      });
    }
  });
  if (Object.keys(errors).length) throw new FieldsError(errors);
  return out;
}

/**
 * Saves an order's lines: lines kept by id are updated (so a revision can be compared line by line), lines no
 * longer there are removed, new ones added. The GST rate line is the one in force on `onDate` (G05).
 */
export async function saveOrderLines(db: pg.PoolClient, orderId: number, lines: OrderLineInput[], onDate: string): Promise<void> {
  const { rows: existing } = await db.query<{ id: number }>('SELECT id::int AS id FROM erp.purchase_order_line WHERE po_id = $1', [orderId]);
  const keep = new Set(lines.map((l) => l.id).filter((x): x is number => x !== null && existing.some((e) => e.id === x)));
  for (const e of existing) if (!keep.has(e.id)) await db.query('DELETE FROM erp.purchase_order_line WHERE id = $1', [e.id]);
  for (const [i, l] of lines.entries()) {
    const values = [l.productId, l.requisitionLineId, l.quantity, l.unit, l.lengthMm, l.weightKg, l.rate, l.rateBasis, onDate, i + 1, l.note];
    const computed = `coalesce($6::numeric, erp.line_weight_kg($1, $4, $3::numeric, $5::numeric))`;
    if (l.id !== null && keep.has(l.id)) {
      await db.query(
        `UPDATE erp.purchase_order_line SET product_id = $1, requisition_line_id = $2, quantity = $3::numeric, unit = $4, length_mm = $5::numeric,
                weight_kg = ${computed}, weight_typed = $6::numeric IS NOT NULL, rate = $7::numeric, rate_basis = $8,
                hsn_id = p.hsn_id, hsn_rate_id = erp.gst_rate_line_on(p.hsn_id, $9::date), gst_rate = erp.gst_rate_on(p.hsn_id, $9::date),
                line_no = $10, note = $11
           FROM erp.product p WHERE p.id = $1 AND erp.purchase_order_line.id = $12`,
        [...values, l.id],
      );
    } else {
      await db.query(
        `INSERT INTO erp.purchase_order_line (po_id, product_id, requisition_line_id, quantity, unit, length_mm, weight_kg, weight_typed, rate, rate_basis,
                                              hsn_id, hsn_rate_id, gst_rate, line_no, note)
         SELECT $12, $1, $2, $3::numeric, $4, $5::numeric, ${computed}, $6::numeric IS NOT NULL, $7::numeric, $8,
                p.hsn_id, erp.gst_rate_line_on(p.hsn_id, $9::date), erp.gst_rate_on(p.hsn_id, $9::date), $10, $11
           FROM erp.product p WHERE p.id = $1`,
        [...values, orderId],
      );
    }
  }
}

/** The GST of every line again, for the rate in force on the order date (at Confirm, G05). */
export async function refreshGst(db: pg.PoolClient, orderId: number, onDate: string): Promise<void> {
  await db.query(
    `UPDATE erp.purchase_order_line SET hsn_rate_id = erp.gst_rate_line_on(hsn_id, $2::date), gst_rate = erp.gst_rate_on(hsn_id, $2::date)
      WHERE po_id = $1 AND hsn_rate_id IS DISTINCT FROM erp.gst_rate_line_on(hsn_id, $2::date)`,
    [orderId, onDate],
  );
}

/** Lines as they would be saved, with weight, value and GST worked out by the database — nothing is saved (the live form). */
export async function previewLines(db: Db, lines: OrderLineInput[], interState: boolean, onDate: string, noGst = false) {
  const { rows } = await db.query(
    `SELECT x.n, w.weight::text AS "weightKg", a.amount::text AS amount, r.gst_rate::text AS "gstRate", t.cgst::text AS cgst, t.sgst::text AS sgst, t.igst::text AS igst,
            erp.rate_basis_fits(x.basis, x.unit, x.len) AS fits
       FROM jsonb_to_recordset($1::jsonb) AS x(n int, product bigint, unit text, qty numeric, len numeric, weight numeric, rate numeric, basis text)
       JOIN erp.product p ON p.id = x.product
      CROSS JOIN LATERAL (SELECT coalesce(x.weight, erp.line_weight_kg(x.product, x.unit, x.qty, x.len)) AS weight) w
      CROSS JOIN LATERAL (SELECT erp.gst_rate_on(p.hsn_id, $3::date) AS gst_rate) r
      CROSS JOIN LATERAL (SELECT erp.po_line_amount(x.basis, x.unit, x.qty, w.weight, x.len, x.rate) AS amount) a
      -- An Unregistered supplier charges no GST (owner, 13 Nov 2026); the rate line still shows what applies.
      CROSS JOIN LATERAL erp.gst_split(a.amount, CASE WHEN $4 THEN 0 ELSE r.gst_rate END, $2) t
      ORDER BY x.n`,
    [
      JSON.stringify(lines.map((l, i) => ({ n: i + 1, product: l.productId, unit: l.unit, qty: l.quantity, len: l.lengthMm, weight: l.weightKg, rate: l.rate, basis: l.rateBasis }))),
      interState,
      onDate,
      noGst,
    ],
  );
  const totals = await db.query(
    `SELECT coalesce(sum(a), 0.00)::text AS taxable, coalesce(sum(c), 0.00)::text AS cgst, coalesce(sum(s), 0.00)::text AS sgst, coalesce(sum(i), 0.00)::text AS igst,
            (round(coalesce(sum(a + c + s + i), 0.00), 0) - coalesce(sum(a + c + s + i), 0.00))::text AS "roundOff",
            round(coalesce(sum(a + c + s + i), 0.00), 0)::text AS "grandTotal"
       FROM jsonb_to_recordset($1::jsonb) AS x(a numeric, c numeric, s numeric, i numeric)`,
    [JSON.stringify(rows.map((r) => ({ a: r.amount, c: r.cgst, s: r.sgst, i: r.igst })))],
  );
  return { lines: rows, totals: totals.rows[0] };
}

export function needReason(v: unknown, what: string): string {
  const r = clean(v);
  if (!r) throw new FieldsError({ reason: `Give a reason for ${what}.` });
  if (r.length > 500) throw new FieldsError({ reason: 'The reason is longer than 500 characters.' });
  return r;
}

export function notFound(what: string): FlowError {
  return new FlowError(404, `No such ${what}.`);
}
