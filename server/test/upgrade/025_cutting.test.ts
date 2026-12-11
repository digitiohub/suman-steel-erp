// Upgrade test for db/schema/025 (Phase 5a): bars received and counted before 025 (db/tests/upgrade/025_before.sql)
// show in stock as before and are offered for a cut on a new order. Runs with `npm run test:upgrade`.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../helpers.js';

let t: TestApp;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(path.resolve(import.meta.dirname, '../../../db/tests/upgrade/025_before.sql'), 'utf8');
  t = await makeTestApp({ upgrade: { before: '025', seed: async (db) => void (await db.query(seed)) } });
  cookie = await t.login(await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] }));
});
afterAll(() => t?.close());

describe('Upgrade to 025 — stock written by the previous version', () => {
  it('5A-U1 — Upgrade: the earlier bars are in the stock list, and offered for a cut on a confirmed order (CT03)', async () => {
    const stock = await t.request({ method: 'GET', url: '/stock', cookie });
    expect(stock.statusCode, stock.body).toBe(200);
    expect(stock.json().total).toBe(3);
    await t.pool.query(`WITH c AS (INSERT INTO erp.customer (legal_name, is_unregistered, state_code) VALUES ('DEMO U25 Dies', true, '27') RETURNING id),
        s AS (INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, no_limit, no_limit_approved_by) SELECT id, 1, 'Main', 'credit', 30, true, 1 FROM c RETURNING id)
      INSERT INTO erp.address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO 1', 'Pune', '27', '411001' FROM s`);
    const site = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.customer_site')).rows[0]!.id;
    const product = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.product')).rows[0]!.id;
    const o = (await t.request({ method: 'POST', url: '/sales-orders', cookie, payload: { customerSiteId: site, verbalBy: 'DEMO', lines: [{ productId: product, unit: 'pcs', quantity: '2', lengthMm: '500', rate: '180.00', rateBasis: 'per_kg' }] } })).json();
    expect((await t.request({ method: 'POST', url: `/sales-orders/${o.id}/confirm`, cookie, payload: {} })).statusCode).toBe(200);
    const line = (await t.request({ method: 'GET', url: '/cutting/to-cut', cookie })).json().lines[0];
    const bars = (await t.request({ method: 'GET', url: `/cutting/suggest?lineId=${line.orderLineId}&lengthMm=500&pieces=2`, cookie })).json().bars;
    expect(bars.length).toBe(3);
  });
});
