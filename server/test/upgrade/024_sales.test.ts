// Upgrade test for db/schema/024 (Phase 4a): a server whose database was built by the version before 024
// (db/tests/upgrade/024_before.sql). The earlier customer and product are offered on the order form, and an order for
// them is saved and confirmed against the plant's earlier credit limit. Runs with `npm run test:upgrade`.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../helpers.js';

let t: TestApp;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(path.resolve(import.meta.dirname, '../../../db/tests/upgrade/024_before.sql'), 'utf8');
  t = await makeTestApp({ upgrade: { before: '024', seed: async (db) => void (await db.query(seed)) } });
  cookie = await t.login(await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] }));
});
afterAll(() => t?.close());

describe('Upgrade to 024 — customers and products written by the previous version', () => {
  it('4A-U1 — Upgrade: the earlier plant and product are offered, and an order for them is confirmed (S02, H01)', async () => {
    const c = (await t.request({ method: 'GET', url: '/sales/choices', cookie })).json();
    const site = (c.sites as { id: number; customer: string }[]).find((s) => s.customer === 'DEMO Upgrade24 Dies');
    const product = (c.products as { id: number; label: string }[]).find((p) => p.label.startsWith('UP24'));
    expect(site && product).toBeTruthy();
    const made = await t.request({ method: 'POST', url: '/sales-orders', cookie, payload: { customerSiteId: site!.id, verbalBy: 'DEMO Anil', lines: [{ productId: product!.id, unit: 'kg', quantity: '100', rate: '200.00', rateBasis: 'per_kg' }] } });
    expect(made.statusCode, made.body).toBe(201);
    const done = await t.request({ method: 'POST', url: `/sales-orders/${made.json().id}/confirm`, cookie, payload: {} });
    expect(done.statusCode, done.body).toBe(200);
  });
});
