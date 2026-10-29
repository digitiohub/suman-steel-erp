// Writing and reading grades and products (Phase 2b2). Used by the routes and
// by the import, always inside withActor(), so the activity log says who and
// the database repeats the permission checks.

import type { Db } from '../db.js';
import { readable, exactChanges } from '../humanize.js';
import { companyId } from '../parties/common.js';
import { DIM_COLUMNS, DIM_KEYS, type Grade, type Product } from './rules.js';

export interface WriteCtx {
  userId: number;
  batchId?: number | null;
}

/** A new grade and its aliases (its own code becomes its first spelling in the database: grade_code_spelling). */
export async function insertGrade(db: Db, g: Grade, ctx: WriteCtx): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.grade (code, material_code, din_number, description, created_by, import_batch_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::int`,
    [g.code, g.materialCode, g.din, g.description, ctx.userId, ctx.batchId ?? null],
  );
  const id = rows[0]!.id;
  for (const a of g.aliases) await insertAlias(db, id, a, ctx);
  return id;
}

export async function insertAlias(db: Db, gradeId: number, a: { alias: string; key: string }, ctx: WriteCtx): Promise<void> {
  await db.query(`INSERT INTO erp.grade_alias (alias_key, alias, grade_id, created_by, import_batch_id) VALUES ($1, $2, $3, $4, $5)`, [a.key, a.alias, gradeId, ctx.userId, ctx.batchId ?? null]);
}

/** A new product with its mill lengths (first = PO default) and its Tally stock item, if any. The Owners are alerted (P11, in the database). */
export async function insertProduct(db: Db, p: Product, ctx: WriteCtx): Promise<{ id: number; code: string }> {
  const cols = DIM_KEYS.map((k) => DIM_COLUMNS[k]);
  const values = DIM_KEYS.map((k) => p.dims[k] ?? null);
  const { rows } = await db.query<{ id: number; code: string }>(
    `INSERT INTO erp.product (grade_id, shape_code, ${cols.join(', ')}, density, hsn_id, buy_unit, sell_unit, stock_unit, reorder_basis, reorder_level, nesting, created_by, import_batch_id)
     VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}::numeric`).join(', ')}, $13::numeric, $14, $15, $16, $17, $18, $19::numeric, $20, $21, $22)
     RETURNING id::int, code`,
    [p.gradeId, p.shapeCode, ...values, p.density, p.hsnId, p.buyUnit, p.sellUnit, p.stockUnit, p.reorderBasis, p.reorderLevel, p.nesting, ctx.userId, ctx.batchId ?? null],
  );
  const created = rows[0]!;
  await setMillLengths(db, created.id, p.millLengths);
  await setStockItem(db, created.id, p.stockItemId);
  return created;
}

/** The mill lengths as given, in order (seq 1 is the PO default, P09). Unchanged lists are left alone. */
export async function setMillLengths(db: Db, productId: number, lengths: number[]): Promise<boolean> {
  const cur = await db.query<{ l: number }>('SELECT length_mm AS l FROM erp.product_mill_length WHERE product_id = $1 ORDER BY seq', [productId]);
  if (cur.rows.map((r) => r.l).join(',') === lengths.join(',')) return false;
  await db.query('DELETE FROM erp.product_mill_length WHERE product_id = $1', [productId]);
  if (lengths.length) {
    await db.query(
      'INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT $1, n, l FROM unnest($2::int[]) WITH ORDINALITY AS x(l, n)',
      [productId, lengths],
    );
  }
  return true;
}

/** Link (or change, or remove) the product's Tally stock item for our company (P14). */
export async function setStockItem(db: Db, productId: number, stockItemId: number | null): Promise<boolean> {
  const company = await companyId(db);
  const cur = await db.query<{ id: number }>('SELECT stock_item_id::int AS id FROM erp.product_tally_item WHERE company_id = $1 AND product_id = $2', [company, productId]);
  const was = cur.rows[0]?.id ?? null;
  if (was === stockItemId) return false;
  if (stockItemId === null) await db.query('DELETE FROM erp.product_tally_item WHERE company_id = $1 AND product_id = $2', [company, productId]);
  else if (was === null) await db.query('INSERT INTO erp.product_tally_item (company_id, product_id, stock_item_id) VALUES ($1, $2, $3)', [company, productId, stockItemId]);
  else await db.query('UPDATE erp.product_tally_item SET stock_item_id = $3 WHERE company_id = $1 AND product_id = $2', [company, productId, stockItemId]);
  return true;
}

/** The activity log of a grade (with its spellings and equivalents) or a product (with its mill lengths and Tally link), in words. */
export async function productHistory(db: Db, table: 'grade' | 'product' | 'material' | 'shape', id: string): Promise<Record<string, unknown>[]> {
  const { rows } = await db.query(
    `WITH keys AS (
       SELECT $1::text AS t, $2::text AS r
       UNION ALL SELECT 'grade_alias', alias_key FROM erp.grade_alias WHERE $1::text = 'grade' AND grade_id::text = $2
       UNION ALL SELECT 'grade_alias', l.record_id FROM erp.activity_log l
                  WHERE $1::text = 'grade' AND l.table_name = 'grade_alias' AND l.action = 'delete' AND l.changes->'grade_id'->>'old' = $2
       UNION ALL SELECT 'grade_equivalent', id::text FROM erp.grade_equivalent WHERE $1::text = 'grade' AND $2 IN (grade_a::text, grade_b::text)
       -- before update 014 a pair was logged by "grade_a:grade_b"
       UNION ALL SELECT 'grade_equivalent', grade_a || ':' || grade_b FROM erp.grade_equivalent WHERE $1::text = 'grade' AND $2 IN (grade_a::text, grade_b::text)
       UNION ALL SELECT DISTINCT 'product_mill_length', l.record_id FROM erp.activity_log l
                  WHERE $1::text = 'product' AND l.table_name = 'product_mill_length' AND split_part(l.record_id, ':', 1) = $2
       UNION ALL SELECT DISTINCT 'product_tally_item', l.record_id FROM erp.activity_log l
                  WHERE $1::text = 'product' AND l.table_name = 'product_tally_item' AND split_part(l.record_id, ':', 2) = $2)
     SELECT l.id, l.at, u.full_name AS "userName", host(l.ip) AS ip, l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
       FROM erp.activity_log l JOIN (SELECT DISTINCT t, r FROM keys) k ON k.t = l.table_name AND k.r = l.record_id
       LEFT JOIN erp.app_user u ON u.id = l.user_id
      -- A spelling removed from one grade may later belong to another: each spelling event stays with the grade it
      -- names (an update names none — it belongs to the grade of the key's latest earlier add or remove).
      WHERE l.table_name <> 'grade_alias'
         OR coalesce(l.changes->'grade_id'->>'new', l.changes->'grade_id'->>'old',
                     (SELECT coalesce(p.changes->'grade_id'->>'new', p.changes->'grade_id'->>'old') FROM erp.activity_log p
                       WHERE p.table_name = 'grade_alias' AND p.record_id = l.record_id AND p.id < l.id AND p.changes ? 'grade_id'
                       ORDER BY p.id DESC LIMIT 1), $2) = $2
      ORDER BY l.id DESC LIMIT 500`,
    [table, id],
  );
  const exact = rows.map(exactChanges);
  const words = await readable(db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
  return exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel }));
}
