// Upgrade test for db/schema/021 (Phase 3b2): a server whose database was built by the version before 021 and holds a
// GRN posted against an order that required an MTC, a cancelled draft and approved opening stock
// (db/tests/upgrade/021_before.sql), after the update. The old bars are found by their numbers and checked, the order
// shows arrived − rejected, the MTC of the old heat clears "MTC pending", and the old GRN can be reversed.
// Runs with `npm run test:upgrade`. Demo data only.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '../../../db/src/migrate.js';
import { previousMigrations } from '../../../db/src/previousVersion.js';
import { makeTestApp, type TestApp } from '../helpers.js';

const BEFORE_021 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/021_before.sql');

let t: TestApp;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  const seed = await readFile(BEFORE_021, 'utf8');
  t = await makeTestApp({ upgrade: { before: '021', seed: async (db) => void (await db.query(seed)) } });
  for (const [name, role] of [['stores', 'stores_dispatch'], ['purchase', 'purchase'], ['owner', 'owner']] as const) {
    cookies[name] = await t.login(await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] }));
  }
});
afterAll(() => t?.close());

function send(who: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
  return t.request({ method, url, cookie: cookies[who], ...(payload ? { payload } : {}) });
}
const oldBars = async () => (await t.pool.query<{ id: number; number: string }>(`SELECT id::int AS id, number FROM erp.stock_piece WHERE source = 'grn' ORDER BY number`)).rows;
const poLine = async () => (await t.pool.query<{ s: string }>(`SELECT o.status || ' ' || l.received_qty AS s FROM erp.purchase_order o JOIN erp.purchase_order_line l ON l.po_id = o.id WHERE o.note = 'DEMO U21 SENT'`)).rows[0]!.s;

describe('Upgrade to 021 — bars received by the previous version are checked, linked to their MTC and reversed', () => {
  it('Upgrade — the previous version is main’s committed migrations with their recorded checksums (020 unchanged); 021 is applied on top', async () => {
    const main = previousMigrations('021');
    expect(main.has('020_grn_stock.sql')).toBe(true);
    const { rows } = await t.pool.query<{ file_name: string; sha256: string }>(`SELECT file_name, sha256 FROM erp.schema_migration ORDER BY file_name`);
    const recorded = new Map(rows.map((r) => [r.file_name, r.sha256]));
    for (const [file, text] of main) expect(recorded.get(file), file).toBe(sha256(text));
    expect(recorded.has('021_qc_mtc_reversal.sql')).toBe(true);
  });

  it('Q08 / N06 — Upgrade: an old bar is found by its number, put on hold and rejected; the old order shows arrived − rejected', async () => {
    const [a] = await oldBars();
    expect((await send('stores', 'GET', `/qc/find?number=${a!.number}`)).json().id).toBe(a!.id);
    expect((await send('stores', 'GET', '/qc/bars?status=waiting')).json().total).toBe(2);
    for (const [action, reason] of [['hold', 'DEMO crack seen after the update'], ['reject', 'DEMO crack confirmed']]) {
      const version = (await send('stores', 'GET', `/qc/bars/${a!.id}`)).json().bar.version;
      const r = await send('stores', 'POST', `/qc/bars/${a!.id}/mark`, { action, reason, version });
      expect(r.statusCode, r.body).toBe(200);
    }
    expect(await poLine()).toBe('partially_received 1.000');
  });

  it('O08 — Upgrade: the MTC of the old heat clears "MTC pending" on the old bar still in stock', async () => {
    const [, b] = await oldBars();
    const pdf = Buffer.from('%PDF-1.4\n% DEMO MTC\n').toString('base64');
    const r = await send('stores', 'POST', '/mtc', { heatNo: 'H7720', fileName: 'DEMO-mtc-H7720.pdf', fileBase64: pdf, pieceIds: [b!.id] });
    expect(r.statusCode, r.body).toBe(201);
    expect((await send('stores', 'GET', `/qc/bars/${b!.id}`)).json().bar.mtcPending).toBe(false);
  });

  it('N08 — Upgrade: the GRN posted by the previous version is reversed by an Owner; the order is back to Sent with nothing received', async () => {
    const grnId = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.grn WHERE note = 'DEMO U21 GRN'`)).rows[0]!.id;
    expect((await send('stores', 'POST', `/grns/${grnId}/reversal`, { reason: 'DEMO entered against the wrong order' })).statusCode).toBe(201);
    const rev = (await send('owner', 'GET', `/grns/${grnId}`)).json().grn.reversals[0];
    const done = await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version });
    expect(done.statusCode, done.body).toBe(200);
    expect(await poLine()).toBe('sent 0.000');
  });
});
