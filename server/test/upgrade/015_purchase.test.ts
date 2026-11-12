// Upgrade test for db/schema/015 (purchase requisitions and orders): a server whose database was built by the version
// before 015 and holds vendors, products and GST rates (db/tests/upgrade/015_before.sql), after the update. The older
// supplier and product must be usable on a requisition and an order; the older transporter is refused on an order (V05).
// Runs with `npm run test:upgrade`. Demo data only; quantities and rates always travel as text.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from '../helpers.js';

const BEFORE_015 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/015_before.sql');

let t: TestApp;
let purchase: DemoUser;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(BEFORE_015, 'utf8');
  t = await makeTestApp({ upgrade: { before: '015', seed: async (db) => void (await db.query(seed)) } });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  cookie = await t.login(purchase);
});
afterAll(() => t?.close());

const send = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) => t.request({ method, url, cookie, ...(payload ? { payload } : {}) });
const id = async (sql: string) => (await t.pool.query<{ id: number }>(sql)).rows[0]!.id;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const inDays = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('Upgrade to 015 — vendors and products written by the previous version', () => {
  it('R05 / O03 — Upgrade: the older product goes on a requisition, and the older supplier gets an order from it, confirmed with its number', async () => {
    const product = await id(`SELECT id::int AS id FROM erp.product LIMIT 1`);
    const r = await send('POST', '/requisitions', { lines: [{ productId: product, quantity: '500', requiredBy: inDays(5), purpose: 'stock' }] });
    expect(r.statusCode, r.body).toBe(201);
    expect((await send('POST', `/requisitions/${r.json().id}/submit`)).statusCode).toBe(200);
    const line = (await send('GET', `/requisitions/${r.json().id}`)).json().lines[0];
    const vendor = await id(`SELECT id::int AS id FROM erp.vendor WHERE legal_name = 'DEMO Upgrade Alloys'`);
    const po = await send('POST', '/purchase-orders', { vendorId: vendor, deliveryDate: inDays(3), freightTerms: 'paid', lines: [{ requisitionLineId: line.id, quantity: '500', rate: '95.50', rateBasis: 'per_kg' }] });
    expect(po.statusCode, po.body).toBe(201);
    const d = (await send('GET', `/purchase-orders/${po.json().id}`)).json();
    expect(d.order).toMatchObject({ paymentDays: 45, gstKind: 'CGST + SGST', grandTotal: '56345' });
    const c = await send('POST', `/purchase-orders/${po.json().id}/confirm`, { version: d.order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json().number).toMatch(/^PO\/\d\d-\d\d\/0001$/);
  });

  it('V05 — Upgrade: the older transporter is not offered for a purchase order', async () => {
    const vendors = (await send('GET', '/purchase-orders/vendor-choices')).json().vendors as { name: string }[];
    expect(vendors.map((v) => v.name)).toEqual(['DEMO Upgrade Alloys']);
  });
});
