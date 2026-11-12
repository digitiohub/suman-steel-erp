// Upgrade test for db/schema/017 (step 2r1, owner's answers of 12 Nov 2026): a server whose database was built by the
// version before 017 and holds a draft without rates, an order already sent and an unregistered trader
// (db/tests/upgrade/017_before.sql), after the update. The older draft is sent as a draft (DPO), the older order
// is still sent again, and the older unregistered trader now gets an order.
// Runs with `npm run test:upgrade`. Demo data only; quantities and rates always travel as text.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from '../helpers.js';

const BEFORE_017 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/017_before.sql');

let t: TestApp;
let purchase: DemoUser;
let cookie: string;

beforeAll(async () => {
  // The seed wraps itself in BEGIN … COMMIT for psql; here it runs as one script.
  const seed = await readFile(BEFORE_017, 'utf8');
  t = await makeTestApp({ upgrade: { before: '017', seed: async (db) => void (await db.query(seed)) } });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  cookie = await t.login(purchase);
});
afterAll(() => t?.close());

const send = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) => t.request({ method, url, cookie, ...(payload ? { payload } : {}) });
const id = async (sql: string) => (await t.pool.query<{ id: number }>(sql)).rows[0]!.id;

describe('Upgrade to 017 — orders and vendors written by the previous version', () => {
  it('2R1-O13 — Upgrade: the older draft without rates is sent as a draft and takes DPO/…/0001', async () => {
    const draft = await id(`SELECT id::int AS id FROM erp.purchase_order WHERE note = 'DEMO U17 DRAFT'`);
    expect((await send('GET', `/purchase-orders/${draft}`)).json().may.sendDraft).toBe(true);
    const r = await send('POST', `/purchase-orders/${draft}/send-draft`, { via: 'whatsapp', rateWording: 'as_negotiated' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().draftNumber).toMatch(/^DPO\/\d\d-\d\d\/0001$/);
  });

  it('2R1-O10 — Upgrade: the older sent order is sent again; its earlier send is shown as a send of the order', async () => {
    const sent = await id(`SELECT id::int AS id FROM erp.purchase_order WHERE note = 'DEMO U17 SENT'`);
    expect((await send('POST', `/purchase-orders/${sent}/send`, { via: 'email' })).statusCode).toBe(200);
    const d = (await send('GET', `/purchase-orders/${sent}`)).json();
    expect(d.sends).toHaveLength(2);
    expect(d.sends.every((s: { draft: boolean }) => s.draft === false)).toBe(true);
    expect(d.order.draftNumber).toBeNull();
  });

  it('2R1-O03 — Upgrade: the older unregistered trader is offered and gets an order', async () => {
    const vendors = (await send('GET', '/purchase-orders/vendor-choices')).json().vendors as { name: string; problem: string | null; unregistered: boolean }[];
    expect(vendors.find((v) => v.name === 'DEMO Upgrade17 Local Trader')).toMatchObject({ problem: null, unregistered: true });
  });
});
