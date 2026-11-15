// Upgrade test for db/schema/020 (Phase 3b1): a server whose database was built by the version before 020 and holds
// an order already sent and a draft without rates (db/tests/upgrade/020_before.sql), after the update. Stores
// receives against both: the sent order is received in part, the draft is received with "rate pending" and its value
// fills in when Purchase enters the rate and confirms it.
// Runs with `npm run test:upgrade`. Demo data only; weights and rates always travel as text.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../helpers.js';

const BEFORE_020 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/020_before.sql');

let t: TestApp;
const cookies: Record<string, string> = {};
let rackId = 0;

beforeAll(async () => {
  const seed = await readFile(BEFORE_020, 'utf8');
  t = await makeTestApp({ upgrade: { before: '020', seed: async (db) => void (await db.query(seed)) } });
  for (const [name, role] of [['stores', 'stores_dispatch'], ['purchase', 'purchase'], ['owner', 'owner']] as const) {
    cookies[name] = await t.login(await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] }));
  }
  const r = await send('stores', 'POST', '/racks', { code: 'W-A/R01/C1', name: 'DEMO Rack 1', area: 'DEMO Warehouse A' });
  expect(r.statusCode, r.body).toBe(201);
  rackId = r.json().id;
});
afterAll(() => t?.close());

function send(who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) {
  return t.request({ method, url, cookie: cookies[who], ...(payload ? { payload } : {}) });
}
const id = async (sql: string) => (await t.pool.query<{ id: number }>(sql)).rows[0]!.id;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());

async function receive(note: string, challanNo: string, kg: string) {
  const vendorId = await id(`SELECT id::int AS id FROM erp.vendor WHERE legal_name = 'DEMO Upgrade20 Alloys'`);
  const lines = (await send('stores', 'GET', `/grns/open-lines?vendorId=${vendorId}`)).json().lines as { poLineId: number; poId: number }[];
  const poId = await id(`SELECT id::int AS id FROM erp.purchase_order WHERE note = '${note}'`);
  const line = lines.find((l) => l.poId === poId)!;
  expect(line, `${note} is offered for receipt`).toBeDefined();
  const g = await send('stores', 'POST', '/grns', { vendorId, challanNo, challanDate: today(), lines: [{ poLineId: line.poLineId, actualWeightKg: kg }] });
  expect(g.statusCode, g.body).toBe(201);
  // Each bar gets its number the moment Stores adds it (Masters P01, owner 13 Nov 2026).
  const lineId = (await send('stores', 'GET', `/grns/${g.json().id}`)).json().lines[0].id as number;
  for (let i = 0; i < 2; i++) {
    const b = await send('stores', 'POST', `/grns/${g.json().id}/lines/${lineId}/bars`, { lengthMm: '5500', rackId });
    expect(b.statusCode, b.body).toBe(201);
    expect(b.json().barNumber).toMatch(/^\d{9}$/);
  }
  const version = (await send('stores', 'GET', `/grns/${g.json().id}`)).json().grn.version;
  const p = await send('stores', 'POST', `/grns/${g.json().id}/post`, { version });
  expect(p.statusCode, p.body).toBe(200);
  return { poId, posted: p.json() };
}

describe('Upgrade to 020 — orders written by the previous version are received', () => {
  it('O09 — Upgrade: the order sent before the update is received in part; the settings keep the Owner’s limits and add the weight tolerances and upper limit', async () => {
    const s = (await send('owner', 'GET', '/purchase-settings')).json().settings;
    expect(s).toMatchObject({ staffPct: '3.00', ownerPct: '8.00', tolerancePct: '2.00', calcTolerancePct: '2.00', weightLimitPct: '5.00' });
    const { poId, posted } = await receive('DEMO U20 SENT', 'DEMO U20 CH1', '169.540');
    expect(posted).toMatchObject({ status: 'posted', number: expect.stringMatching(/^GRN\/\d\d-\d\d\/0001$/) });
    const po = (await send('purchase', 'GET', `/purchase-orders/${poId}`)).json();
    expect(po.order.status).toBe('partially_received');
    expect(po.lines[0].received).toBe('169.54');
    expect((await send('owner', 'GET', '/stock')).json().totals).toMatchObject({ pieces: '2', kg: '169.540', value: '16191.08' });
  });

  it('N04 — Upgrade: the draft without rates written before the update is received as “rate pending”, then valued on confirm', async () => {
    const { poId, posted } = await receive('DEMO U20 DRAFT', 'DEMO U20 CH2', '169.540');
    expect(posted.poNotes[0]).toMatch(/rate pending/);
    expect((await send('stores', 'GET', '/stock/rate-pending')).json().pieces).toHaveLength(2);
    const d = (await send('purchase', 'GET', `/purchase-orders/${poId}`)).json();
    const put = await send('purchase', 'PUT', `/purchase-orders/${poId}`, {
      vendorId: d.order.vendorId, deliveryDate: d.order.deliveryDate, deliveryLateReason: 'DEMO', paymentDays: '45', freightTerms: 'paid', mtcRequired: false, version: d.order.version,
      lines: [{ id: d.lines[0].id, productId: d.lines[0].productId, quantity: '200', unit: 'kg', rate: '96', rateBasis: 'per_kg' }],
    });
    expect(put.statusCode, put.body).toBe(200);
    const c = await send('purchase', 'POST', `/purchase-orders/${poId}/confirm`, { version: (await send('purchase', 'GET', `/purchase-orders/${poId}`)).json().order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect((await send('stores', 'GET', '/stock/rate-pending')).json().pieces).toHaveLength(0);
  });
});
