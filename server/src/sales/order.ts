// Phase 4b — the lines of a sales order: those of a quotation (sales/quotation.ts) with what an order adds: the product
// a size is cut from (S02), a delivery date of its own (S05). A line keeps its id through an amendment, so the bars
// kept for it and its challans stay with it.

import type pg from 'pg';
import type { Db } from '../db.js';
import type { FieldErrors } from '../parties/rules.js';
import { idOf, isoDate } from '../purchase/lines.js';
import { MARGIN_JSON, readLines, type LineRecord, type Margin, type QuoteTotals, type Worked } from './quotation.js';

export function readOrderLines(raw: unknown): { lines: LineRecord[]; errors: FieldErrors } {
  const out = readLines(Array.isArray(raw) ? raw.map((l: Record<string, unknown> | null) => ({ ...l, options: [] })) : raw);
  const list = (Array.isArray(raw) ? raw : []) as (Record<string, unknown> | null)[];
  for (const [i, l] of out.lines.entries()) {
    const own = list[i] ?? {};
    const date = own.deliveryDate ? isoDate(own.deliveryDate) : null;
    if (own.deliveryDate && !date) out.errors[`lines.${i + 1}.deliveryDate`] = `Line ${i + 1}: enter the delivery date as a date.`;
    Object.assign(l, { id: own.id ? idOf(own.id) : null, picked_product_id: own.pickedProductId ? idOf(own.pickedProductId) : null, delivery_date: date });
  }
  return out;
}

const COLUMNS = ['line_no', 'grade_id', 'shape_code', 'dims', 'make', 'unit', 'quantity', 'weight_typed', 'rate', 'rate_basis', 'mg', 'light_cut', 'allow_width_mm', 'allow_length_mm', 'allow_thick_mm',
  'mg_process_id', 'mg_rate', 'mg_own_rate', 'cut_basis', 'cut_rate', 'cut_count', 'note', 'picked_product_id', 'delivery_date'];

export async function saveSalesOrderLines(db: pg.PoolClient, orderId: number, lines: LineRecord[]): Promise<void> {
  const had = new Set((await db.query<{ id: number }>('SELECT id::int AS id FROM erp.sales_order_line WHERE order_id = $1', [orderId])).rows.map((r) => r.id));
  const kept = lines.filter((l) => had.has(l.id as number));
  await db.query('DELETE FROM erp.sales_order_line WHERE order_id = $1 AND id <> ALL ($2::bigint[])', [orderId, kept.map((l) => l.id)]);
  const x = `jsonb_populate_recordset(NULL::erp.sales_order_line, $2::jsonb) x`;
  await db.query(`UPDATE erp.sales_order_line l SET ${COLUMNS.map((c) => `${c} = x.${c}`).join(', ')} FROM ${x} WHERE l.id = x.id AND l.order_id = $1`, [orderId, JSON.stringify(kept)]);
  await db.query(`INSERT INTO erp.sales_order_line (order_id, ${COLUMNS.join(', ')}) SELECT $1, ${COLUMNS.map((c) => `x.${c}`).join(', ')} FROM ${x} ORDER BY x.line_no`, [orderId, JSON.stringify(lines.filter((l) => !had.has(l.id as number)))]);
}

/** The lines worked out without saving them. `header`: the columns of erp.sales_order that matter. */
export async function workOutOrder(db: Db, header: Record<string, unknown>, lines: LineRecord[]): Promise<{ lines: Worked[]; totals: QuoteTotals; margins: Margin[] }> {
  const { rows } = await db.query<{ lines: Worked[] | null; totals: QuoteTotals; margins: Margin[] | null }>(
    `WITH q AS MATERIALIZED (SELECT erp.sales_order_as_quotation(jsonb_populate_record(NULL::erp.sales_order, $1::jsonb)) AS q),
          l AS MATERIALIZED (SELECT erp.sales_order_line_fill(jsonb_populate_record(NULL::erp.quotation_line, x.j || '{"options": []}'), q.q, (x.j->>'picked_product_id')::bigint) AS l, x.j FROM jsonb_array_elements($2::jsonb) x(j), q),
          a AS MATERIALIZED (SELECT coalesce(array_agg(l.l ORDER BY (l.l).line_no), '{}') AS ls FROM l)
     SELECT (SELECT jsonb_agg(jsonb_build_object('line', erp.quotation_line_json(l.l) || jsonb_build_object('pickedProductId', (l.j->>'picked_product_id')::bigint, 'deliveryDate', l.j->>'delivery_date'), 'problem', erp.sales_order_line_problem(l.l, q.q)) ORDER BY (l.l).line_no) FROM l) AS lines,
            erp.quotation_totals_json(a.ls, (q.q).inter_state) AS totals,
            (SELECT jsonb_agg(${MARGIN_JSON} ORDER BY m.line_no) FROM erp.quotation_margins(a.ls, (q.q).company_id) m) AS margins
       FROM q, a`, [JSON.stringify(header), JSON.stringify(lines)]);
  const r = rows[0]!;
  return { lines: r.lines ?? [], totals: r.totals, margins: r.margins ?? [] };
}
