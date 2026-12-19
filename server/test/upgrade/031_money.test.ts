// Upgrade test for db/schema/031 (Phase 4c): a bill posted before 031 (db/tests/upgrade/031_before.sql) is on the
// due list with its whole total, and a payment against it is saved. Runs with `npm run test:upgrade`.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../helpers.js';

let t: TestApp;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(path.resolve(import.meta.dirname, '../../../db/tests/upgrade/031_before.sql'), 'utf8');
  t = await makeTestApp({ upgrade: { before: '031', seed: async (db) => void (await db.query(seed)) } });
  cookie = await t.login(await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] }));
});
afterAll(() => t?.close());

describe('Upgrade to 031 — bills written by the previous version', () => {
  it('4C-U1 — Upgrade: the earlier bill is due with its whole total, and a payment against it is saved (W13, W07)', async () => {
    const due = (await t.request({ method: 'GET', url: '/payments/due', cookie })).json().bills;
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ kind: 'bill', balance: '11800.00' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
    const saved = await t.request({ method: 'POST', url: '/payments', cookie, payload: { vendorId: due[0].vendorId, paymentDate: today, amount: '11800.00', mode: 'cash', bills: [{ billId: due[0].id, amount: '11800.00' }] } });
    expect(saved.statusCode, saved.body).toBe(201);
  });
});
