// P13 — auto requisition: when a product falls below its reorder level, a draft requisition line is proposed.
// The reorder level's unit is fixed by the product's shape (mm for bars, pipes and blocks; pieces for rings and
// circles; kg for plates; owner, 28 Oct 2026). Stock arrives with the GRN in step 3b, so step 3a builds the
// proposal and its test with a stock stub; step 3b passes the real stock and switches it on (a route and a button
// then). Nothing here is reachable from the screens yet: no placeholder button.

import type pg from 'pg';
import type { Db } from '../db.js';

/** Stock on hand of each product, in its reorder level's own unit (mm, pieces or kg), as exact decimal text. */
export interface StockSource {
  stockOf(db: Db, productIds: number[]): Promise<Map<number, string>>;
}

/** Step 3a: no stock is kept yet, so nothing is ever proposed. Step 3b replaces it with the bars in stock. */
export const NO_STOCK_YET: StockSource = {
  async stockOf() {
    return new Map();
  },
};

export interface ReorderProposal {
  productId: number;
  product: string;
  /** In the product's buying unit (P10), exact decimal text. */
  quantity: string;
  unit: string;
  /** How far below the level, in the level's own unit. */
  shortfall: string;
  shortfallUnit: string;
}

/** The lines a draft requisition would get: one per active product below its reorder level (erp.reorder_proposal). */
export async function proposeReorderLines(db: Db, stock: StockSource): Promise<ReorderProposal[]> {
  const { rows: products } = await db.query<{ id: number }>('SELECT id::int AS id FROM erp.product WHERE is_active AND reorder_level IS NOT NULL ORDER BY id');
  const levels = await stock.stockOf(db, products.map((p) => p.id));
  if (levels.size === 0) return [];
  const { rows } = await db.query<ReorderProposal>(
    `SELECT s.product AS "productId", erp.product_label(s.product) AS product, r.quantity::text AS quantity, r.unit, trim_scale(r.shortfall)::text AS shortfall, r.shortfall_unit AS "shortfallUnit"
       FROM jsonb_to_recordset($1::jsonb) AS s(product bigint, stock numeric)
      CROSS JOIN LATERAL erp.reorder_proposal(s.product, s.stock) r
      WHERE r.quantity IS NOT NULL
      ORDER BY s.product`,
    [JSON.stringify([...levels].map(([product, s]) => ({ product, stock: s })))],
  );
  return rows;
}

/**
 * Makes one draft requisition (source "reorder") with the proposed lines, required in `leadDays` days. Returns its
 * id, or null when nothing is below its level. Called inside the caller's transaction (withActor), as the person
 * who asked for it — the database checks purchase.requisition.create.
 */
export async function draftReorderRequisition(db: pg.PoolClient, stock: StockSource, input: { companyId: number; userId: number; today: string; leadDays: number }): Promise<number | null> {
  const lines = await proposeReorderLines(db, stock);
  if (lines.length === 0) return null;
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.purchase_requisition (company_id, created_by, source, note) VALUES ($1, $2, 'reorder', 'Proposed from the reorder levels (P13)') RETURNING id::int AS id`,
    [input.companyId, input.userId],
  );
  for (const [i, l] of lines.entries()) {
    await db.query(
      `INSERT INTO erp.purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by, note)
       VALUES ($1, $2, $3, $4::numeric, $5, $6::date + $7::int, $8)`,
      [rows[0]!.id, i + 1, l.productId, l.quantity, l.unit, input.today, input.leadDays, `Below the reorder level by ${l.shortfall} ${l.shortfallUnit}`],
    );
  }
  return rows[0]!.id;
}
