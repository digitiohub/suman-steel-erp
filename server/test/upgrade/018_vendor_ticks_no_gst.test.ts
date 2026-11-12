// Upgrade test for db/schema/018 (step 2r1, owner's answers of 13 Nov 2026): a server whose database was built by the
// version before 018 (db/tests/upgrade/018_before.sql), after the update. The older vendor contact is shown with no
// ticks and the soft warnings; the older draft to an Unregistered trader shows no GST; the older sent order stays as sent.
// Runs with `npm run test:upgrade`. Demo data only.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from '../helpers.js';

const BEFORE_018 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/018_before.sql');

let t: TestApp;
let purchase: DemoUser;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(BEFORE_018, 'utf8');
  t = await makeTestApp({ upgrade: { before: '018', seed: async (db) => void (await db.query(seed)) } });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  cookie = await t.login(purchase);
});
afterAll(() => t?.close());

const get = (url: string) => t.request({ method: 'GET', url, cookie });
const id = async (sql: string) => (await t.pool.query<{ id: number }>(sql)).rows[0]!.id;

describe('Upgrade to 018 — vendor contacts and orders written by the previous version', () => {
  it('2R1-20 — Upgrade: the older vendor contact has no ticks, and the vendor page gives the two soft warnings', async () => {
    const v = (await get(`/vendors/${await id(`SELECT id::int AS id FROM erp.vendor WHERE legal_name = 'DEMO Upgrade18 Alloys'`)}`)).json().vendor;
    expect(v.contacts[0]).toMatchObject({ name: 'DEMO Upgrade18 Desk', forPurchaseOrders: false, forPayments: false });
    expect(v.purposeWarnings).toEqual(['No contact of this vendor is ticked for Purchase orders.', 'No contact of this vendor is ticked for Payments & ledger.']);
  });

  it('2R1-23 — Upgrade: the older draft to the Unregistered trader shows no GST; the older sent order keeps the GST it was sent with', async () => {
    const draft = (await get(`/purchase-orders/${await id(`SELECT id::int AS id FROM erp.purchase_order WHERE note = 'DEMO U18 DRAFT'`)}`)).json().order;
    expect(draft).toMatchObject({ noGst: true, gstKind: 'Unregistered supplier — no GST charged', grandTotal: '20000' });
    const sent = (await get(`/purchase-orders/${await id(`SELECT id::int AS id FROM erp.purchase_order WHERE note = 'DEMO U18 SENT'`)}`)).json().order;
    expect(sent).toMatchObject({ noGst: false, grandTotal: '33807' });
  });
});
