// Upgrade test for db/schema/016 (step 2r1, owner's review batch 1): a server whose database was built by the version
// before 016 and holds customer contacts without purposes and vendor bank accounts in every status, with no default
// (db/tests/upgrade/016_before.sql), after the update. The older contact is shown without ticks (and the soft
// warnings), the older approved account is the default, and the older pending account still waits for an Owner.
// Runs with `npm run test:upgrade`. Demo data only.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from '../helpers.js';

const BEFORE_016 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/016_before.sql');

let t: TestApp;
let owner: DemoUser;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(BEFORE_016, 'utf8');
  t = await makeTestApp({ upgrade: { before: '016', seed: async (db) => void (await db.query(seed)) } });
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  cookie = await t.login(owner);
});
afterAll(() => t?.close());

const get = (url: string) => t.request({ method: 'GET', url, cookie });
const id = async (sql: string) => (await t.pool.query<{ id: number }>(sql)).rows[0]!.id;

describe('Upgrade to 016 — contacts and bank accounts written by the previous version', () => {
  it('2R1-C13 — Upgrade: the older contact is shown with no purpose ticked, and the customer page gives the soft warnings', async () => {
    const c = (await get(`/customers/${await id(`SELECT id::int AS id FROM erp.customer WHERE legal_name = 'DEMO Upgrade Dies'`)}`)).json();
    const contact = c.customer.plants[0].contacts[0];
    expect(contact).toMatchObject({ name: 'DEMO Old Contact', forInvoice: false, forOutstanding: false });
    expect(c.customer.purposeWarnings).toEqual([
      'DEMO Upgrade Dies — Main: no contact is ticked for Invoice & DC.',
      'No contact of this customer is ticked for Outstanding & Ledger.',
    ]);
  });

  it('2R1-V08 — Upgrade: the older approved account is the default; the older pending one still waits for an Owner and is not the default', async () => {
    const v = (await get(`/vendors/${await id(`SELECT id::int AS id FROM erp.vendor WHERE legal_name = 'DEMO Upgrade Mills A'`)}`)).json();
    const banks = v.vendor.bankAccounts as { status: string; isDefault: boolean; ending: string }[];
    expect(banks.find((b) => b.status === 'approved')).toMatchObject({ isDefault: true });
    expect(banks.find((b) => b.status === 'pending')).toMatchObject({ isDefault: false });
  });
});
