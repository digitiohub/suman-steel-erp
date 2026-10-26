// Every approval confirms exactly what the approver saw (review, Codex P1; owner, 26 Oct 2026).
// One test per approval: the approver opens the record (the screen's own endpoint gives its version), someone
// changes it, then the approval with that version is refused — "This was changed after you opened it — please
// review again." — and the same approval with the new version goes through. The database side is in
// db/tests/013_reviewed_version_test.sql. Demo data only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { customerBody, gstin, vendorBody } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let owner2: DemoUser;
let head: DemoUser;
let sales: DemoUser;
let purchase: DemoUser;
const cookies: Record<string, string> = {};
const CHANGED = 'This was changed after you opened it — please review again.';
const IMPORT_CHANGED = 'This import was changed after you opened it — please review again.';

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  owner2 = await t.createUser({ fullName: 'DEMO Second Owner', email: 'owner2@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  for (const u of [owner, owner2, head, sales, purchase]) cookies[u.login] = await t.login(u);
  // Setup (nobody acting): verified codes with a usable rate, and Tally ledgers.
  const loader = (await t.pool.query<{ id: number }>(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Owner'`)).rows[0]!.id;
  await t.pool.query(
    `INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at)
     VALUES ('7228', 'HSN', 'DEMO Bars of alloy steel', 'verified', $1, now()), ('996511', 'SAC', 'DEMO Road freight', 'verified', $1, now())`,
    [loader],
  );
  await t.pool.query(
    `INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
     SELECT id, CASE kind WHEN 'HSN' THEN 18 ELSE 5 END, daterange('2017-07-01', NULL), $1, now() FROM erp.hsn_code WHERE code IN ('7228', '996511')`,
    [loader],
  );
  await t.pool.query(
    `INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Input IGST', 'Duties & Taxes'), (1, 'DEMO Input IGST 2', 'Duties & Taxes')`,
  );
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
const post = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
const put = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'PUT', url, cookie: as(u), payload: payload as Record<string, unknown> });
const get = async (u: DemoUser, url: string) => (await t.request({ method: 'GET', url, cookie: as(u) })).json();
const idOf = async (sql: string, args: unknown[] = []) => (await t.pool.query<{ id: number }>(sql, args)).rows[0]!.id;

/** The refusal: 409, the plain sentence, and the code the screens use to offer "Show the latest". */
function expectChanged(res: { statusCode: number; json(): { error?: string; code?: string } }, error = CHANGED) {
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ error, code: 'changed_since_opened' });
}

describe('2B1-REVIEW — Every approval carries the version that was reviewed (owner, 26 Oct 2026)', () => {
  it('2B1-REVIEW / G12 — GST ledger: another ledger picked after the screen was opened, then Confirm → refused', async () => {
    const a = await idOf(`SELECT id FROM erp.tally_ledger WHERE name = 'DEMO Input IGST'`);
    const b = await idOf(`SELECT id FROM erp.tally_ledger WHERE name = 'DEMO Input IGST 2'`);
    expect((await put(sales, '/gst-ledgers', { head: 'IGST_INPUT', ledgerId: a })).statusCode).toBe(200);
    const seen = (await get(head, '/gst-ledgers')).heads.find((h: { head: string }) => h.head === 'IGST_INPUT');
    await put(sales, '/gst-ledgers', { head: 'IGST_INPUT', ledgerId: b });
    expectChanged(await post(head, '/gst-ledgers/confirm', { head: 'IGST_INPUT', ledgerId: seen.ledgerId, version: seen.version }));
    // Picked back to the first ledger: still not what was reviewed (the mapping's version moved on).
    await put(sales, '/gst-ledgers', { head: 'IGST_INPUT', ledgerId: a });
    expectChanged(await post(head, '/gst-ledgers/confirm', { head: 'IGST_INPUT', ledgerId: seen.ledgerId, version: seen.version }));
    expectChanged(await post(head, '/gst-ledgers/confirm', { head: 'IGST_INPUT', ledgerId: a }));
    const fresh = (await get(head, '/gst-ledgers')).heads.find((h: { head: string }) => h.head === 'IGST_INPUT');
    expect((await post(head, '/gst-ledgers/confirm', { head: 'IGST_INPUT', ledgerId: fresh.ledgerId, version: fresh.version })).statusCode).toBe(200);
  });

  let vendorId: number;
  it('2B1-REVIEW / V08 — Bank account: a copy of the cheque attached after it was opened, then Approve or Reject → refused', async () => {
    const v = await post(purchase, '/vendors', vendorBody('DEMO Review Steels', gstin('27', 'AAFCR7001K')));
    expect(v.statusCode, v.body).toBe(201);
    vendorId = v.json().id;
    const acct = await post(purchase, `/vendors/${vendorId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Review Steels', accountNumber: '000987654321', ifsc: 'HDFC0000987' });
    expect(acct.statusCode, acct.body).toBe(201);
    const seen = (await get(owner, '/approvals')).bankAccounts.find((b: { id: number }) => b.id === acct.json().id);
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 0x20), Buffer.from('%%EOF\n')]).toString('base64');
    expect((await post(purchase, `/bank-accounts/${seen.id}/documents`, { fileName: 'cheque.pdf', fileBase64: pdf })).statusCode).toBe(201);
    expectChanged(await post(owner, `/bank-accounts/${seen.id}/approve`, { version: seen.version }));
    expectChanged(await post(owner, `/bank-accounts/${seen.id}/reject`, { note: 'DEMO: name differs', version: seen.version }));
    const fresh = (await get(owner, '/approvals')).bankAccounts.find((b: { id: number }) => b.id === seen.id);
    expect((await post(owner, `/bank-accounts/${seen.id}/approve`, { version: fresh.version })).statusCode).toBe(200);
  });

  let customerId: number;
  let siteId: number;
  it('2B1-REVIEW / C11 — Credit terms: the plant’s terms changed by an Owner after the request was opened, then Approve or Reject → refused', async () => {
    const c = await post(sales, '/customers', customerBody('DEMO Review Dies', gstin('27', 'AAFCD7002K')));
    expect(c.statusCode, c.body).toBe(201);
    customerId = c.json().id;
    siteId = await idOf('SELECT id FROM erp.customer_site WHERE customer_id = $1', [customerId]);
    const ask = await post(sales, `/customers/${customerId}/plants/${siteId}/credit-terms`, { creditBasis: 'credit', creditDays: 60, creditLimit: '400000', reason: 'DEMO customer asked' });
    expect(ask.statusCode, ask.body).toBe(202);
    const seen = (await get(head, '/approvals')).customerRequests.find((r: { id: number }) => r.id === ask.json().requestId);
    expect((await post(owner, `/customers/${customerId}/plants/${siteId}/credit-terms`, { creditBasis: 'credit', creditDays: 45, creditLimit: '350000', reason: 'DEMO Owner decision' })).statusCode).toBe(200);
    expectChanged(await post(head, `/change-requests/${seen.id}/approve`, { version: seen.version }));
    expectChanged(await post(head, `/change-requests/${seen.id}/reject`, { note: 'DEMO', version: seen.version }));
    const fresh = (await get(head, '/approvals')).customerRequests.find((r: { id: number }) => r.id === seen.id);
    expect((await post(head, `/change-requests/${seen.id}/approve`, { version: fresh.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / C07 — Making a customer active again: the customer put on credit hold after the request was opened, then Approve → refused', async () => {
    expect((await post(sales, `/customers/${customerId}/status`, { status: 'blocked', reason: 'DEMO cheque bounced' })).statusCode).toBe(200);
    const ask = await post(sales, `/customers/${customerId}/reactivate`, { reason: 'DEMO paid' });
    expect(ask.statusCode, ask.body).toBe(202);
    const seen = (await get(head, `/customers/${customerId}`)).customer.requests.find((r: { id: number }) => r.id === ask.json().requestId);
    expect((await post(sales, `/customers/${customerId}/hold`, { reason: 'DEMO over 90 days' })).statusCode).toBe(200);
    expectChanged(await post(head, `/change-requests/${seen.id}/approve`, { version: seen.version }));
    const fresh = (await get(head, `/customers/${customerId}`)).customer.requests.find((r: { id: number }) => r.id === seen.id);
    expect((await post(head, `/change-requests/${seen.id}/approve`, { version: fresh.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / V06 — Making a vendor active again: a purchase hold put on after the request was opened, then Approve or Reject → refused', async () => {
    expect((await post(purchase, `/vendors/${vendorId}/status`, { status: 'blocked', reason: 'DEMO quality' })).statusCode).toBe(200);
    const ask = await post(purchase, `/vendors/${vendorId}/status`, { status: 'active', reason: 'DEMO resolved' });
    expect(ask.statusCode, ask.body).toBe(202);
    const seen = (await get(head, '/approvals')).vendorRequests.find((r: { id: number }) => r.id === ask.json().requestId);
    expect((await post(purchase, `/vendors/${vendorId}/hold`, { hold: 'purchase', on: true, reason: 'DEMO rates under review' })).statusCode).toBe(200);
    expectChanged(await post(head, `/vendor-requests/${seen.id}/approve`, { version: seen.version }));
    expectChanged(await post(head, `/vendor-requests/${seen.id}/reject`, { note: 'DEMO', version: seen.version }));
    const fresh = (await get(head, '/approvals')).vendorRequests.find((r: { id: number }) => r.id === seen.id);
    expect((await post(head, `/vendor-requests/${seen.id}/approve`, { version: fresh.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / G08 — "Confirmed by the CA": the charge changed after it was opened, then Confirm, or Reopen → refused', async () => {
    const sac = await idOf(`SELECT id FROM erp.hsn_code WHERE code = '996511'`);
    const ch = await post(sales, '/charges', { code: 'RVF', name: 'DEMO Review freight', sacId: sac, appliesTo: 'purchase' });
    expect(ch.statusCode, ch.body).toBe(201);
    const id = ch.json().id;
    const body = (name: string, c: Record<string, unknown>) => ({ name, sacId: c.sacId, appliesTo: c.appliesTo, addToLandedCost: c.addToLandedCost, itcBlocked: c.itcBlocked, reverseCharge: true });
    let seen = (await get(owner, `/charges/${id}`)).charge;
    expect((await put(sales, `/charges/${id}`, body('DEMO Review freight', seen))).statusCode).toBe(200); // reverse charge ticked meanwhile
    expectChanged(await post(owner, `/charges/${id}/confirm`, { caNote: 'DEMO CA', caDate: '2026-10-20', version: seen.version }));
    seen = (await get(owner, `/charges/${id}`)).charge;
    expect((await post(owner, `/charges/${id}/confirm`, { caNote: 'DEMO CA', caDate: '2026-10-20', version: seen.version })).statusCode).toBe(200);
    seen = (await get(owner, `/charges/${id}`)).charge;
    expect((await put(sales, `/charges/${id}`, body('DEMO Review freight (road)', seen))).statusCode).toBe(200); // the name stays editable
    expectChanged(await post(owner, `/charges/${id}/reopen`, { reason: 'DEMO: the CA asked again', version: seen.version }));
    seen = (await get(owner, `/charges/${id}`)).charge;
    expect((await post(owner, `/charges/${id}/reopen`, { reason: 'DEMO: the CA asked again', version: seen.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / G04 / G05 — HSN code: changed after it was opened, then Verify, Approve a rate or Withdraw a rate → refused', async () => {
    const res = await post(sales, '/hsn-codes', { code: '7224', kind: 'HSN', description: 'DEMO Other alloy steel', rate: '18', from: '2017-07-01' });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    const view = () => get(head, `/hsn-codes/${id}`);
    let seen = await view();
    expect((await put(sales, `/hsn-codes/${id}`, { description: 'DEMO Other alloy steel, semi-finished' })).statusCode).toBe(200);
    expectChanged(await post(head, `/hsn-codes/${id}/verify`, { version: seen.code.version }));
    const line = seen.rates[0].id;
    expectChanged(await post(head, `/hsn-codes/${id}/rates/${line}/approve`, { version: seen.code.version }));
    // A rate line proposed after the code was opened changes it too.
    seen = await view();
    expect((await post(head, `/hsn-codes/${id}/verify`, { version: seen.code.version })).statusCode).toBe(200);
    seen = await view();
    expect((await post(head, `/hsn-codes/${id}/rates/${line}/approve`, { version: seen.code.version })).statusCode).toBe(200);
    seen = await view();
    expect((await post(sales, `/hsn-codes/${id}/rates`, { rate: '12', from: '2025-09-22' })).statusCode).toBe(201);
    const proposal = (await view()).rates.find((r: { status: string }) => r.status === 'proposed').id;
    expectChanged(await post(owner, `/hsn-codes/${id}/rates/${proposal}/withdraw`, { reason: 'DEMO: wrong date', version: seen.code.version }));
    seen = await view();
    expect((await post(owner, `/hsn-codes/${id}/rates/${proposal}/withdraw`, { reason: 'DEMO: wrong date', version: seen.code.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / T06 — Freight contract: its rate changed after it was opened, then Finalize → refused', async () => {
    const v = await post(purchase, '/vendors', vendorBody('DEMO Review Roadways', gstin('27', 'AAFCR7003K'), ['transporter']));
    expect(v.statusCode, v.body).toBe(201);
    const fc = await post(purchase, `/vendors/${v.json().id}/freight-contracts`, { fromCity: 'Bhiwandi', toCity: 'Nashik', rateBasis: 'per_kg', rate: '2.5', effectiveFrom: '2026-04-01' });
    expect(fc.statusCode, fc.body).toBe(201);
    const seen = (await get(owner, `/vendors/${v.json().id}`)).vendor.freightContracts[0];
    expect((await put(purchase, `/freight-contracts/${seen.id}`, { fromCity: 'Bhiwandi', toCity: 'Nashik', rateBasis: 'per_kg', rate: '2.75', effectiveFrom: '2026-04-01' })).statusCode).toBe(200);
    expectChanged(await post(owner, `/freight-contracts/${seen.id}/finalize`, { version: seen.version }));
    const fresh = (await get(owner, `/vendors/${v.json().id}`)).vendor.freightContracts[0];
    expect(fresh.rate).toBe('2.75');
    expect((await post(owner, `/freight-contracts/${seen.id}/finalize`, { version: fresh.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / T06 — Freight contract Reopen (Codex P1): another Owner reopened, changed and finalized it again after it was opened, then Reopen → refused', async () => {
    const vendorId2 = await idOf(`SELECT id FROM erp.vendor WHERE legal_name = 'DEMO Review Roadways'`);
    const seen = (await get(owner, `/vendors/${vendorId2}`)).vendor.freightContracts[0];
    expect(seen.status).toBe('finalized');
    expect((await post(owner2, `/freight-contracts/${seen.id}/reopen`, { reason: 'DEMO: diesel price', version: seen.version })).statusCode).toBe(200);
    expect((await put(purchase, `/freight-contracts/${seen.id}`, { fromCity: 'Bhiwandi', toCity: 'Nashik', rateBasis: 'per_kg', rate: '3', effectiveFrom: '2026-04-01' })).statusCode).toBe(200);
    const mid = (await get(owner2, `/vendors/${vendorId2}`)).vendor.freightContracts[0];
    expect((await post(owner2, `/freight-contracts/${seen.id}/finalize`, { version: mid.version })).statusCode).toBe(200);
    // The first Owner's screen still shows the 2.75 contract: reopening what it shows is refused.
    expectChanged(await post(owner, `/freight-contracts/${seen.id}/reopen`, { reason: 'DEMO: diesel price', version: seen.version }));
    expectChanged(await post(owner, `/freight-contracts/${seen.id}/reopen`, { reason: 'DEMO: diesel price' }));
    const fresh = (await get(owner, `/vendors/${vendorId2}`)).vendor.freightContracts[0];
    expect(fresh.rate).toBe('3.00');
    expect((await post(owner, `/freight-contracts/${seen.id}/reopen`, { reason: 'DEMO: diesel price', version: fresh.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / C16 — Import undo: one of its records changed after the list was opened, then Undo → refused', async () => {
    const hsn = await idOf(`SELECT id FROM erp.hsn_code WHERE code = '7228'`);
    const file = Buffer.from(
      `<?xml version="1.0"?><ENVELOPE><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="DEMO Review Bars 7228"><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7228</HSNCODE></HSNDETAILS.LIST></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>`,
      'utf8',
    ).toString('base64');
    const check = await post(head, '/imports/stock-items/check', { fileName: 'DEMO-review-items.xml', fileBase64: file });
    expect(check.json().counts.ready).toBe(1);
    const commit = await post(head, '/imports/stock-items/commit', { fileName: 'DEMO-review-items.xml', fileBase64: file, checkToken: check.json().checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    const seen = (await get(owner, '/import-batches')).batches.find((b: { fileName: string }) => b.fileName === 'DEMO-review-items.xml');
    const item = await idOf(`SELECT id FROM erp.tally_stock_item WHERE name = 'DEMO Review Bars 7228'`);
    expect((await put(sales, `/stock-items/${item}`, { name: 'DEMO Review Bars 7228', hsnId: hsn, unit: 'pcs' })).statusCode).toBe(200);
    expectChanged(await post(owner2, `/import-batches/${seen.id}/undo`, { reason: 'DEMO: wrong file', version: seen.version }), IMPORT_CHANGED);
    const fresh = (await get(owner, '/import-batches')).batches.find((b: { id: number }) => b.id === seen.id);
    expect((await post(owner2, `/import-batches/${seen.id}/undo`, { reason: 'DEMO: wrong file', version: fresh.version })).statusCode).toBe(200);
  });

  it('2B1-REVIEW / C16 — Import undo while one of its records is being changed at that moment (Codex P1): Undo waits for the change, then is refused', async () => {
    const file = Buffer.from(
      `<?xml version="1.0"?><ENVELOPE><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="DEMO Race Bars 7228"><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7228</HSNCODE></HSNDETAILS.LIST></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>`,
      'utf8',
    ).toString('base64');
    const check = await post(head, '/imports/stock-items/check', { fileName: 'DEMO-race-items.xml', fileBase64: file });
    expect((await post(head, '/imports/stock-items/commit', { fileName: 'DEMO-race-items.xml', fileBase64: file, checkToken: check.json().checkToken })).statusCode).toBe(201);
    const seen = (await get(owner, '/import-batches')).batches.find((b: { fileName: string }) => b.fileName === 'DEMO-race-items.xml');
    const editor = await t.pool.connect();
    try {
      // Someone is saving a change to the imported item, not committed yet, when the Owner presses Undo.
      await editor.query('BEGIN');
      await editor.query(`UPDATE erp.tally_stock_item SET unit = 'set' WHERE name = 'DEMO Race Bars 7228'`);
      const undo = post(owner, `/import-batches/${seen.id}/undo`, { reason: 'DEMO: wrong file', version: seen.version });
      await new Promise((r) => setTimeout(r, 300));
      await editor.query('COMMIT');
      expectChanged(await undo, IMPORT_CHANGED);
    } finally {
      editor.release();
    }
    expect((await t.pool.query(`SELECT unit FROM erp.tally_stock_item WHERE name = 'DEMO Race Bars 7228'`)).rows[0]?.unit).toBe('set');
  });

  it('2B1-REVIEW / C16 — Import undo first, an edit of one of its records at that moment (Codex P1): the edit waits, then finds nothing to change — never both', async () => {
    const file = Buffer.from(
      `<?xml version="1.0"?><ENVELOPE><BODY><DATA><TALLYMESSAGE><STOCKITEM NAME="DEMO Race Rounds 7228"><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7228</HSNCODE></HSNDETAILS.LIST></STOCKITEM></TALLYMESSAGE></DATA></BODY></ENVELOPE>`,
      'utf8',
    ).toString('base64');
    const check = await post(head, '/imports/stock-items/check', { fileName: 'DEMO-race-rounds.xml', fileBase64: file });
    expect((await post(head, '/imports/stock-items/commit', { fileName: 'DEMO-race-rounds.xml', fileBase64: file, checkToken: check.json().checkToken })).statusCode).toBe(201);
    const batch = (await get(owner, '/import-batches')).batches.find((b: { fileName: string }) => b.fileName === 'DEMO-race-rounds.xml');
    const ownerId = await idOf(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Owner'`);
    const undoer = await t.pool.connect();
    const editor = await t.pool.connect();
    try {
      // The Undo, as the server runs it: lock, check the version, remove — held open while an edit arrives.
      await undoer.query('BEGIN');
      await undoer.query(`SELECT set_config('erp.user_id', $1, true), set_config('erp.reason', 'DEMO: wrong file', true)`, [String(ownerId)]);
      await undoer.query('SELECT erp.lock_import_batch($1)', [batch.id]);
      await undoer.query('SELECT erp.require_reviewed($1, $2, $3)', ['import_batch', batch.id, batch.version]);
      await editor.query('BEGIN');
      const edit = editor.query(`UPDATE erp.tally_stock_item SET unit = 'set' WHERE name = 'DEMO Race Rounds 7228'`).then((r) => r.rowCount);
      await new Promise((r) => setTimeout(r, 300));
      await undoer.query('SELECT erp.undo_import_batch($1, $2, $3)', [batch.id, ownerId, 'DEMO: wrong file']);
      await undoer.query('COMMIT');
      expect(await edit).toBe(0); // it waited for the Undo; the item is gone, nothing was changed
      await editor.query('COMMIT');
    } finally {
      undoer.release();
      editor.release();
    }
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.tally_stock_item WHERE name = 'DEMO Race Rounds 7228'`)).rows[0].n).toBe(0);
  });

  it('2B1-REVIEW — An approval without any version is refused the same way (nothing is approved unseen)', async () => {
    const acct = await post(purchase, `/vendors/${vendorId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Review Steels', accountNumber: '000987650000', ifsc: 'HDFC0000987' });
    expectChanged(await post(owner, `/bank-accounts/${acct.json().id}/approve`, {}));
    expectChanged(await post(owner, `/bank-accounts/${acct.json().id}/approve`, { version: 'made-up' }));
  });
});
