// Upgrade test for db/schema/022 (Phase 3c): a server whose database was built by the version before 022
// (db/tests/upgrade/022_before.sql), after the update. The Owner's purchase settings are kept, the transporter-bill limit
// starts at 10, an older vendor is offered on the bill form and a bill can be entered for it. Runs with `npm run test:upgrade`.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from '../helpers.js';

const BEFORE_022 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/022_before.sql');

let t: TestApp;
let purchase: DemoUser;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(BEFORE_022, 'utf8');
  t = await makeTestApp({ upgrade: { before: '022', seed: async (db) => void (await db.query(seed)) } });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  cookie = await t.login(purchase);
});
afterAll(() => t?.close());

describe('Upgrade to 022 — purchase settings and vendors written by the previous version', () => {
  it('3C-U1 — Upgrade: the Owner’s earlier purchase settings are kept and the transporter-bill limit starts at 10', async () => {
    const s = (await t.pool.query(`SELECT po_approval_limit::text AS lim, over_receipt_staff_pct::text AS staff, transporter_bill_limit_pct::text AS tb FROM erp.purchase_settings`)).rows[0]!;
    expect(s).toEqual({ lim: '250000.00', staff: '3.00', tb: '10.00' });
  });

  it('3C-U2 — Upgrade: the older vendor is offered on the bill form, and a bill is saved for it', async () => {
    const choices = await t.request({ method: 'GET', url: '/purchase-bills/choices', cookie });
    expect(choices.statusCode, choices.body).toBe(200);
    const vendor = (choices.json().vendors as { id: number; name: string }[]).find((v) => v.name === 'DEMO Upgrade22 Alloys');
    expect(vendor).toBeTruthy();
    await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('998719', 'SAC', 'DEMO Repairs', 'verified', 1, now())`);
    await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
    const sac = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code WHERE code = '998719'`)).rows[0]!.id;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
    const saved = await t.request({
      method: 'POST', url: '/purchase-bills', cookie,
      payload: { kind: 'expense', vendorId: vendor!.id, vendorInvoiceNo: 'U22-9', invoiceDate: today, dueDate: today, grnIds: [], charges: [], lines: [{ description: 'DEMO repair', hsnId: sac, quantity: '1', rate: '1000.00' }] },
    });
    expect(saved.statusCode, saved.body).toBe(201);
  });
});
