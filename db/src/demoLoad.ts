// Loads the demo data — and refuses to anywhere else than a demo database.
//
//   ERP_ENV=demo DATABASE_URL=postgres://…/suman_erp_demo npm run demo:load
//
// Two locks, both required: ERP_ENV must be "demo", and the database's own
// name must end in "_demo". Real servers (ERP_ENV=test or live) never get
// demo rows; the server also refuses to start there if any are found.
// See docs/ops/demo_data.md.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { migrate } from './migrate.js';

/** Loaded in this order, in one transaction: the parties, then (Phase 2b1) HSN codes, charges, Tally ledgers and stock items, then (2b2) grades and products, then (3a) requisitions and purchase orders, then (3b1) racks, GRNs, stock and opening stock, then (3b2) QC marks, a return challan, an MTC, a reversed GRN and reorder levels, then (4a1) sales settings, prospects, enquiries, follow-ups and quotations. */
export const DEMO_FIXTURES = ['demo_parties.sql', 'demo_tax.sql', 'demo_products.sql', 'demo_purchase.sql', 'demo_stock.sql', 'demo_quality.sql', 'demo_sales.sql', 'demo_rfq.sql', 'demo_dispatch.sql', 'demo_modules.sql'].map((f) => path.resolve(import.meta.dirname, '../tests/fixtures', f));

export class DemoRefused extends Error {}

export interface DemoLoadResult {
  database: string;
  customers: number;
  plants: number;
  vendors: number;
  freightContracts: number;
  hsnCodes: number;
  charges: number;
  tallyLedgers: number;
  stockItems: number;
  grades: number;
  products: number;
  requisitions: number;
  purchaseOrders: number;
}

export async function loadDemo(client: pg.Client, env: NodeJS.ProcessEnv = process.env): Promise<DemoLoadResult> {
  if (env.ERP_ENV !== 'demo') {
    throw new DemoRefused(`Refused: demo data is loaded only with ERP_ENV=demo (it is "${env.ERP_ENV ?? 'not set'}").`);
  }
  const { rows } = await client.query<{ db: string }>('SELECT current_database() AS db');
  const database = rows[0]!.db;
  if (!database.endsWith('_demo')) {
    throw new DemoRefused(`Refused: the database "${database}" does not end in _demo, so it is not a demo database.`);
  }

  await migrate(client);
  const already = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM erp.demo_rows()');
  if (already.rows[0]!.n > 0) {
    throw new DemoRefused(`Refused: "${database}" already holds demo data. Use a fresh _demo database.`);
  }

  const sqls = await Promise.all(DEMO_FIXTURES.map((f) => readFile(f, 'utf8')));
  await client.query('BEGIN');
  try {
    for (const sql of sqls) await client.query(sql);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
  const counts = await client.query<{ customers: number; plants: number; vendors: number; contracts: number; codes: number; charges: number; ledgers: number; items: number; grades: number; products: number; requisitions: number; orders: number }>(
    `SELECT (SELECT count(*)::int FROM erp.customer) AS customers, (SELECT count(*)::int FROM erp.customer_site) AS plants,
            (SELECT count(*)::int FROM erp.vendor) AS vendors, (SELECT count(*)::int FROM erp.freight_contract) AS contracts,
            (SELECT count(*)::int FROM erp.hsn_code) AS codes, (SELECT count(*)::int FROM erp.charge) AS charges,
            (SELECT count(*)::int FROM erp.tally_ledger) AS ledgers, (SELECT count(*)::int FROM erp.tally_stock_item) AS items,
            (SELECT count(*)::int FROM erp.grade) AS grades, (SELECT count(*)::int FROM erp.product) AS products,
            (SELECT count(*)::int FROM erp.purchase_requisition) AS requisitions, (SELECT count(*)::int FROM erp.purchase_order) AS orders`,
  );
  const c = counts.rows[0]!;
  return {
    database,
    customers: c.customers,
    plants: c.plants,
    vendors: c.vendors,
    freightContracts: c.contracts,
    hsnCodes: c.codes,
    charges: c.charges,
    tallyLedgers: c.ledgers,
    stockItems: c.items,
    grades: c.grades,
    products: c.products,
    requisitions: c.requisitions,
    purchaseOrders: c.orders,
  };
}
