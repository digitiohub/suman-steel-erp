// Writing and reading the tax and Tally masters (Phase 2b1). Used by the
// routes and by the import, always inside withActor(), so the activity log
// says who and the database repeats the permission checks.

import type { Db } from '../db.js';
import { companyId } from '../parties/common.js';
import { readable, exactChanges } from '../humanize.js';
import type { Charge, Code, StockItem } from './rules.js';

export interface WriteCtx {
  userId: number;
  batchId?: number | null;
}

/** A rate change: the open line ends the day before `from`, and the new line runs from `from` (G04, G05). */
export async function addRateLine(db: Db, hsnId: number, rate: string, from: string, ctx: WriteCtx): Promise<void> {
  await db.query(
    `UPDATE erp.hsn_rate SET effective = daterange(lower(effective), $2::date) WHERE hsn_id = $1 AND upper_inf(effective) AND lower(effective) < $2::date`,
    [hsnId, from],
  );
  await db.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, created_by, import_batch_id) VALUES ($1, $2::numeric, daterange($3::date, NULL), $4, $5)`, [
    hsnId,
    rate,
    from,
    ctx.userId,
    ctx.batchId ?? null,
  ]);
}

/** A new code (provisional unless `verified`) and its rate lines, oldest first. */
export async function insertCode(db: Db, code: Omit<Code, 'rate'>, rates: { rate: string; from: string }[], verified: boolean, ctx: WriteCtx, at: Date): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at, created_by, created_at, import_batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::int`,
    [code.code, code.kind, code.description, verified ? 'verified' : 'provisional', verified ? ctx.userId : null, verified ? at : null, ctx.userId, at, ctx.batchId ?? null],
  );
  const id = rows[0]!.id;
  for (const r of [...rates].sort((a, b) => a.from.localeCompare(b.from))) await addRateLine(db, id, r.rate, r.from, ctx);
  return id;
}

export async function insertCharge(db: Db, c: Charge, ctx: WriteCtx, at: Date): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.charge (code, name, sac_id, applies_to, add_to_landed_cost, itc_blocked, reverse_charge, purchase_ledger_id, sales_ledger_id, created_by, created_at, import_batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id::int`,
    [c.code, c.name, c.sacId, c.appliesTo, c.addToLandedCost, c.itcBlocked, c.reverseCharge, c.purchaseLedgerId, c.salesLedgerId, ctx.userId, at, ctx.batchId ?? null],
  );
  return rows[0]!.id;
}

export async function insertLedger(db: Db, l: { name: string; group: string }, ctx: WriteCtx, at: Date): Promise<number> {
  const company = await companyId(db);
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.tally_ledger (company_id, name, tally_group, created_by, created_at, import_batch_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::int`,
    [company, l.name, l.group, ctx.userId, at, ctx.batchId ?? null],
  );
  return rows[0]!.id;
}

export async function insertStockItem(db: Db, s: StockItem, ctx: WriteCtx, at: Date): Promise<number> {
  const company = await companyId(db);
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.tally_stock_item (company_id, name, hsn_id, unit, created_by, created_at, import_batch_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::int`,
    [company, s.name, s.hsnId, s.unit, ctx.userId, at, ctx.batchId ?? null],
  );
  return rows[0]!.id;
}

/** The activity log of one record (and, for a code, its rate lines), in words. */
export async function recordHistory(db: Db, table: 'hsn_code' | 'charge' | 'tally_stock_item' | 'company' | 'tax_ledger_map', id: number | null): Promise<Record<string, unknown>[]> {
  const { rows } = await db.query(
    `WITH keys AS (
       SELECT $1::text AS t, $2::text AS r WHERE $2::text IS NOT NULL
       UNION ALL SELECT 'hsn_rate', id::text FROM erp.hsn_rate WHERE $1::text = 'hsn_code' AND hsn_id = $3::bigint
       UNION ALL SELECT 'tax_ledger_map', id::text FROM erp.tax_ledger_map WHERE $1::text = 'tax_ledger_map' AND $2::text IS NULL
       UNION ALL SELECT 'company', id::text FROM erp.company WHERE $1::text = 'tax_ledger_map' AND $2::text IS NULL)
     SELECT l.id, l.at, u.full_name AS "userName", host(l.ip) AS ip, l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
       FROM erp.activity_log l JOIN keys k ON k.t = l.table_name AND k.r = l.record_id
       LEFT JOIN erp.app_user u ON u.id = l.user_id
      ORDER BY l.id DESC LIMIT 500`,
    [table, id === null ? null : String(id), id],
  );
  const exact = rows.map(exactChanges);
  const words = await readable(db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
  return exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel }));
}
