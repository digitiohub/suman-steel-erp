// Upgrade test for db/schema/032 (Phase 6, second slice): the purchase voucher queued before 032
// (db/tests/upgrade/032_before.sql) is still in the voucher queue as it was. Runs with `npm run test:upgrade`.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../helpers.js';

let t: TestApp;
let cookie: string;

beforeAll(async () => {
  const seed = await readFile(path.resolve(import.meta.dirname, '../../../db/tests/upgrade/032_before.sql'), 'utf8');
  t = await makeTestApp({ upgrade: { before: '032', seed: async (db) => void (await db.query(seed)) } });
  cookie = await t.login(await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] }));
});
afterAll(() => t?.close());

describe('Upgrade to 032 — the voucher queue written by the previous version', () => {
  it('TL-U1 — Upgrade: the earlier purchase voucher still waits in the queue, and the new ledgers start empty', async () => {
    const q = await t.request({ method: 'GET', url: '/tally/vouchers', cookie });
    expect(q.statusCode, q.body).toBe(200);
    expect(JSON.stringify(q.json())).toContain('Purchase');
    const s = (await t.request({ method: 'GET', url: '/tally/status', cookie })).json();
    expect(s.connection).toMatchObject({ salesLedgerId: null, bankLedgerId: null });
  });
});
