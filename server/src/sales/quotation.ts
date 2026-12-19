// Phase 4a1 — the lines of a quotation: read from the screen as text and checked in plain words, then worked out by
// the database (erp.quotation_line_fill, db/schema/026_quotation.sql): rough size, kg, M&G per piece, amounts and GST.
// The live preview and the saved quotation use the same function, so they never differ.

import type pg from 'pg';
import type { Db } from '../db.js';
import { parseDecimal, tooManyDecimals } from '../decimal.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import { idOf, parseQuantity, parseRate, UNITS, type Unit } from '../purchase/lines.js';
import { checkAllowance, optionalDecimal, refuse } from '../routes/sales.js';

export const QUOTE_BASES = ['per_kg', 'per_piece', 'per_bar', 'per_metre'] as const;
const CUT_BASES = ['per_cut', 'per_piece', 'lump_sum'];
const DIMS = ['dia', 'width', 'thickness', 'side', 'af', 'od', 'id', 'height', 'wall', 'length'];
export const MAX_QUOTE_LINES = 200;

/** A line as erp.quotation_line takes it (jsonb_populate_record): column names, decimals as text. */
export type LineRecord = Record<string, unknown> & { grade_id: number | null; shape_code: string };
/** A worked-out line as erp.quotation_line_json gives it. */
export interface QuoteLine {
  lineNo: number; gradeId: number | null; grade: string | null; shapeCode: string; shape: string; per: string;
  dims: Record<string, string>; roughDims: Record<string, string> | null; size: string; roughSize: string | null; productId: number | null;
  make: string | null; unit: Unit; quantity: string; weightTyped: string | null; weightKg: string | null; pieceWeightKg: string | null;
  rate: string | null; rateBasis: string; materialAmount: string | null; mg: boolean; lightCut: boolean; mgProcessId: number | null; mgProcess: string | null;
  mgRate: string | null; mgOwnRate: boolean; mgPerPiece: string | null; mgAmount: string | null; cutBasis: string | null; cutRate: string | null; cutCount: number | null; cutAmount: string | null;
  gstRate: string | null; note: string | null;
  /** The 2nd and 3rd make offered for this line (E10). */
  options?: { make: string | null; rate: string | null; amount: string | null }[];
}
export interface QuoteTotals { weightKg: string; material: string; mg: string; cutting: string; subTotal: string; gst: string; cgst: string | null; sgst: string | null; igst: string | null; roundOff: string; grandTotal: string }

/**
 * The lines of the screen, checked one box at a time. A box still empty is not an error here: the database says what a
 * line still needs (erp.quotation_line_problem), and a draft may be saved without its rates. Wrong text is refused.
 */
export function readLines(raw: unknown): { lines: LineRecord[]; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > MAX_QUOTE_LINES) errors.lines = `At most ${MAX_QUOTE_LINES} lines on one quotation.`;
  const lines = list.slice(0, MAX_QUOTE_LINES).map((x: Record<string, unknown> | null, i) => {
    const l = x ?? {};
    const n = i + 1;
    const own: FieldErrors = {};
    const unit = (UNITS as readonly string[]).includes(String(l.unit)) ? (l.unit as Unit) : 'pcs';
    const dims: Record<string, string> = {};
    for (const key of DIMS) {
      const v = (l.dims as Record<string, unknown> | undefined)?.[key];
      const d = parseDecimal(v, 2);
      if (d === null) continue;
      if (!d.ok) own[`dims.${key}`] = d.reason === 'places' ? tooManyDecimals('The size', String(v), 2) : d.reason === 'not-text' ? 'Send the size as text.' : 'The size in mm is a number, for example 98 or 98.50.';
      else if (d.units > 10_000_000n) own[`dims.${key}`] = 'The size is at most 100,000 mm.';
      else if (d.units > 0n) dims[key] = d.value;
    }
    let quantity: string | null = null;
    if (clean(l.quantity as string) !== '' || typeof l.quantity === 'number') {
      const q = parseQuantity(l.quantity, unit, 'quantity');
      if (q.error) own.quantity = q.error;
      else quantity = q.value!;
    }
    const rate = parseRate(l.rate);
    if (rate.error) own.rate = rate.error;
    const mgRate = parseRate(l.mgRate);
    if (mgRate.error) own.mgRate = mgRate.error;
    const cutRate = parseRate(l.cutRate);
    if (cutRate.error) own.cutRate = cutRate.error;
    const cuts = clean(String(l.cutCount ?? ''));
    if (cuts && !/^[1-9]\d{0,4}$/.test(cuts)) own.cutCount = 'The number of cuts is a whole number.';
    const basis = String(l.rateBasis ?? 'per_kg');
    if (!(QUOTE_BASES as readonly string[]).includes(basis)) own.rateBasis = 'Choose the rate basis: ₹ per kg, piece, bar or metre (E08).';
    const cutBasis = l.cutBasis ? String(l.cutBasis) : null;
    if (cutBasis && !CUT_BASES.includes(cutBasis)) own.cutBasis = 'Choose the cutting charge: per cut, per piece or a lump sum.';
    const make = clean(l.make as string) || null;
    if (make && make.length > 80) own.make = 'The make is at most 80 characters.';
    const options = (Array.isArray(l.options) ? l.options : []).map((o: Record<string, unknown> | null, k) => {
      const r = parseRate(o?.rate);
      if (r.error) own[`options.${k + 1}.rate`] = r.error;
      const name = clean(o?.make as string) || null;
      if (name && name.length > 80) own[`options.${k + 1}.make`] = 'The make is at most 80 characters.';
      return { make: name, rate: r.value ?? null };
    });
    if (options.length > 2) own.make = 'At most three makes on a line (E10).';
    const note = clean(l.note as string) || null;
    if (note && note.length > 300) own.note = 'The note is at most 300 characters.';
    const [aw, al, at] = checkAllowance(l, own);
    const weight = optionalDecimal(l.weightTyped, 3, 'The weight', own, 'weightTyped', 99_999_999_999n);
    for (const [k, m] of Object.entries(own)) errors[`lines.${n}.${k}`] = `Line ${n}: ${m}`;
    return {
      line_no: n, grade_id: idOf(l.gradeId), shape_code: clean(l.shapeCode as string).toUpperCase(), dims, make, unit, quantity, weight_typed: weight, rate: rate.value ?? null, rate_basis: basis,
      mg: l.mg === true, light_cut: l.lightCut === true, allow_width_mm: aw, allow_length_mm: al, allow_thick_mm: at, mg_process_id: idOf(l.mgProcessId), mg_rate: mgRate.value ?? null, mg_own_rate: l.mgOwnRate === true,
      cut_basis: cutBasis, cut_rate: cutRate.value ?? null, cut_count: cuts && !own.cutCount ? cuts : null, note, options: options.slice(0, 2),
    } as LineRecord;
  });
  return { lines, errors };
}

/** What cannot even be saved in a draft: a line without its grade, shape or quantity. */
export function refuseUnsavable(lines: LineRecord[], errors: FieldErrors, shapes: Set<string>): void {
  for (const l of lines) {
    const n = l.line_no as number;
    if (!l.grade_id) errors[`lines.${n}.grade`] ??= `Line ${n}: choose the grade.`;
    if (!shapes.has(l.shape_code)) errors[`lines.${n}.shape`] ??= `Line ${n}: choose the shape.`;
    if (!l.quantity) errors[`lines.${n}.quantity`] ??= `Line ${n}: enter the quantity.`;
  }
  refuse(errors);
}

const COLUMNS = ['line_no', 'grade_id', 'shape_code', 'dims', 'make', 'unit', 'quantity', 'weight_typed', 'rate', 'rate_basis', 'mg', 'light_cut', 'allow_width_mm', 'allow_length_mm', 'allow_thick_mm',
  'mg_process_id', 'mg_rate', 'mg_own_rate', 'cut_basis', 'cut_rate', 'cut_count', 'note', 'options'].join(', ');

export async function saveQuotationLines(db: pg.PoolClient, quotationId: number, lines: LineRecord[]): Promise<void> {
  await db.query('DELETE FROM erp.quotation_line WHERE quotation_id = $1', [quotationId]);
  await db.query(
    `INSERT INTO erp.quotation_line (quotation_id, ${COLUMNS})
     SELECT $1, ${COLUMNS} FROM jsonb_populate_recordset(NULL::erp.quotation_line, $2::jsonb) ORDER BY line_no`,
    [quotationId, JSON.stringify(lines)],
  );
}

export interface Worked { line: QuoteLine; problem: { field: string; message: string } | null }
export interface Margin { lineNo: number; costPerKg: string | null; costSource: string; costAmount: string | null; sellAmount: string | null; marginPct: string | null; low: boolean }

/** The lines worked out without saving them, the totals, and each line's margin. `header`: the columns of erp.quotation that matter. */
export async function workOut(db: Db, header: Record<string, unknown>, lines: LineRecord[]): Promise<{ lines: Worked[]; totals: QuoteTotals; margins: Margin[] }> {
  const { rows } = await db.query<{ lines: { n: number; line: QuoteLine; problem: Worked['problem'] }[] | null; totals: QuoteTotals; margins: Margin[] | null }>(
    `WITH q AS MATERIALIZED (SELECT jsonb_populate_record(NULL::erp.quotation, $1::jsonb) AS q),
          l AS MATERIALIZED (SELECT erp.quotation_line_fill(jsonb_populate_record(NULL::erp.quotation_line, x.j), q.q) AS l FROM jsonb_array_elements($2::jsonb) x(j), q),
          a AS MATERIALIZED (SELECT coalesce(array_agg(l.l ORDER BY (l.l).line_no), '{}') AS ls FROM l)
     SELECT (SELECT jsonb_agg(jsonb_build_object('line', erp.quotation_line_json(l.l), 'problem', erp.quotation_line_problem(l.l, q.q)) ORDER BY (l.l).line_no) FROM l) AS lines,
            erp.quotation_totals_json(a.ls, (q.q).inter_state) AS totals,
            (SELECT jsonb_agg(${MARGIN_JSON} ORDER BY m.line_no) FROM erp.quotation_margins(a.ls, (q.q).company_id) m) AS margins
       FROM q, a`,
    [JSON.stringify(header), JSON.stringify(lines)],
  );
  const r = rows[0]!;
  return { lines: r.lines ?? [], totals: r.totals, margins: r.margins ?? [] };
}
export const MARGIN_JSON = `jsonb_build_object('lineNo', m.line_no, 'costPerKg', m.cost_per_kg::text, 'costSource', m.cost_source, 'costAmount', m.cost_amount::text, 'sellAmount', m.sell_amount::text, 'marginPct', m.margin_pct::text, 'low', m.low)`;

/** Margin and margin % only for margin.view (Owners); the cost beside it only with cost.view (Role_Permissions). */
export function visibleMargins(margins: Margin[], mayMargin: boolean, mayCost: boolean): Partial<Margin>[] | undefined {
  if (!mayMargin && !mayCost) return undefined;
  return margins.map((m) => ({
    lineNo: m.lineNo,
    ...(mayCost ? { costPerKg: m.costPerKg, costSource: m.costSource } : {}),
    ...(mayMargin ? { costAmount: m.costAmount, sellAmount: m.sellAmount, marginPct: m.marginPct, low: m.low } : {}),
  }));
}

/**
 * QM-GROUP: lines of the same grade, shape and W × L in two or more thicknesses share a letter, so a person does not
 * mix them up. A line that is exactly the same as an earlier one is flagged: "duplicate line?".
 */
export function groupLines(lines: Pick<QuoteLine, 'lineNo' | 'gradeId' | 'shapeCode' | 'dims' | 'make' | 'mg'>[]): Map<number, { group?: string; thicknesses?: number; duplicateOf?: number }> {
  const out = new Map<number, { group?: string; thicknesses?: number; duplicateOf?: number }>();
  const groups = new Map<string, { lines: number[]; thick: Set<string> }>();
  const seen = new Map<string, number>();
  for (const l of lines) {
    const info: { group?: string; duplicateOf?: number } = {};
    out.set(l.lineNo, info);
    if (!l.gradeId) continue;
    const dims = Object.entries(l.dims ?? {}).sort(([a], [b]) => a.localeCompare(b));
    if (dims.length === 0) continue;
    const exact = JSON.stringify([l.gradeId, l.shapeCode, dims, l.make?.toLowerCase() ?? '', l.mg]);
    if (seen.has(exact)) info.duplicateOf = seen.get(exact)!;
    else seen.set(exact, l.lineNo);
    if (!l.dims.thickness || !l.dims.width) continue;
    const key = JSON.stringify([l.gradeId, l.shapeCode, dims.filter(([k]) => k !== 'thickness')]);
    const g = groups.get(key) ?? { lines: [], thick: new Set<string>() };
    g.lines.push(l.lineNo);
    g.thick.add(l.dims.thickness);
    groups.set(key, g);
  }
  let n = 0;
  for (const g of groups.values()) {
    if (g.thick.size < 2) continue;
    const letter = n < 26 ? String.fromCharCode(65 + n) : `A${n - 25}`;
    n += 1;
    for (const line of g.lines) Object.assign(out.get(line)!, { group: letter, thicknesses: g.thick.size });
  }
  return out;
}
