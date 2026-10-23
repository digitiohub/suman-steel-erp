// 2A-REPL — a changed GSTIN or name (owner, 24 Oct 2026): a GSTIN typing
// mistake is corrected only before first use, by an Owner or the Accounts
// head; otherwise the new party is added and the old one marked
// "Replaced by", which makes it inactive and never offered for a new document.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { customerBody, gstin, plant, vendorBody } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let head: DemoUser;
let sales: DemoUser;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  for (const u of [owner, head, sales]) cookies[u.login] = await t.login(u);
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
const post = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
const get = (u: DemoUser, url: string) => t.request({ method: 'GET', url, cookie: as(u) });

const OLD = gstin('27', 'AAOCR7001A');
const TYPO = gstin('27', 'AAOCT7002B');
const FIXED = gstin('27', 'AAOCT7003B');
const NEW = gstin('27', 'AANCR7004C');
let oldId: number;
let typoId: number;
let newId: number;

describe('2A-REPL — correcting a GSTIN typed wrongly', () => {
  it('2A-REPL — Sales cannot correct a GSTIN; only an Owner or the Accounts head can', async () => {
    typoId = (await post(sales, '/customers', customerBody('DEMO Typo Moulds', TYPO, [plant('DEMO Typo Moulds')]))).json().id;
    const res = await post(sales, `/customers/${typoId}/correct-gstin`, { gstin: FIXED, reason: 'typed 2 for 3' });
    expect(res.statusCode).toBe(403);
  });

  it('2A-REPL — Before the party is used, the Accounts head corrects it with a reason; state and PAN follow; it is logged', async () => {
    expect((await post(head, `/customers/${typoId}/correct-gstin`, { gstin: FIXED, reason: '' })).json().fields.reason).toBeTruthy();
    expect((await post(head, `/customers/${typoId}/correct-gstin`, { gstin: FIXED.slice(0, 14) + 'X', reason: 'x' })).json().fields.gstin).toMatch(/check digit wrong/);
    const res = await post(head, `/customers/${typoId}/correct-gstin`, { gstin: FIXED, reason: 'Typed 2 for 3 in the PAN part' });
    expect(res.statusCode).toBe(200);
    const c = (await get(head, `/customers/${typoId}`)).json().customer;
    expect(c).toMatchObject({ gstin: FIXED, pan: 'AAOCT7003B' });
    const { rows } = await t.pool.query(`SELECT reason, user_id FROM erp.activity_log WHERE table_name = 'customer' AND record_id = $1 AND action = 'update' ORDER BY id DESC LIMIT 1`, [String(typoId)]);
    expect(rows[0]).toMatchObject({ reason: 'GSTIN corrected: Typed 2 for 3 in the PAN part', user_id: head.id });
  });

  it('2A-REPL — A GSTIN that belongs to another party is refused', async () => {
    const other = (await post(sales, '/customers', customerBody('DEMO Other Moulds', OLD, [plant('DEMO Other Moulds')]))).json().id;
    oldId = other;
    const res = await post(head, `/customers/${typoId}/correct-gstin`, { gstin: OLD, reason: 'x' });
    expect(res.json().fields.gstin).toMatch(/already belongs to DEMO Other Moulds/);
  });

  it('2A-REPL — Once the party is used on a document, the GSTIN is never corrected (an Owner included)', async () => {
    await t.pool.query('CREATE TABLE erp.test_document (id int PRIMARY KEY, customer_id bigint REFERENCES erp.customer)');
    await t.pool.query('INSERT INTO erp.test_document VALUES (1, $1)', [typoId]);
    const c = (await get(owner, `/customers/${typoId}`)).json();
    expect(c.customer.inUse).toBe('it is already used on a document (test document)');
    const res = await post(owner, `/customers/${typoId}/correct-gstin`, { gstin: gstin('27', 'AAOCT7009B'), reason: 'another typo' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/cannot be corrected: it is already used on a document .* mark this one “Replaced by”/);
    await t.pool.query('DROP TABLE erp.test_document');
  });

  it('2A-REPL — A vendor GSTIN typo is corrected the same way', async () => {
    const v = (await post(sales, '/vendors', vendorBody('DEMO Typo Mills', gstin('24', 'AAOCM7005D')))).json().id;
    expect((await post(sales, `/vendors/${v}/correct-gstin`, { gstin: gstin('24', 'AAOCM7006D'), reason: 'typo' })).statusCode).toBe(403);
    expect((await post(head, `/vendors/${v}/correct-gstin`, { gstin: gstin('24', 'AAOCM7006D'), reason: 'typo' })).statusCode).toBe(200);
    expect((await get(head, `/vendors/${v}`)).json().vendor.pan).toBe('AAOCM7006D');
  });
});

describe('2A-REPL — Replaced by', () => {
  it('2A-REPL — Only an Owner or the Accounts head marks "Replaced by"; Sales is refused and told whom to ask', async () => {
    newId = (await post(sales, '/customers', customerBody('DEMO Other Moulds Pvt Ltd', NEW, [plant('DEMO Other Moulds Pvt Ltd')]))).json().id;
    const res = await post(sales, `/customers/${oldId}/replace`, { replacedById: newId, reason: 'GSTIN changed' });
    expect(res.statusCode).toBe(403);
    const view = (await get(sales, `/customers/${oldId}`)).json();
    expect(view.may.replace).toBe(false);
    expect((await get(head, `/customers/${oldId}`)).json().may.replace).toBe(true);
    expect((await get(owner, `/customers/${oldId}`)).json().may.replace).toBe(true);
    expect((await get(sales, `/customers/${oldId}`)).json().customer.status).toBe('active');
  });

  it('2A-REPL — Replace: the new party is added, the Accounts head marks the old one "Replaced by" with a reason; it becomes inactive and it is logged', async () => {
    expect((await post(head, `/customers/${oldId}/replace`, { replacedById: newId, reason: '' })).json().fields.reason).toBeTruthy();
    expect((await post(head, `/customers/${oldId}/replace`, { replacedById: oldId, reason: 'x' })).json().fields.replacedById).toMatch(/cannot replace itself/);
    const res = await post(head, `/customers/${oldId}/replace`, { replacedById: newId, reason: `GSTIN changed from ${OLD} to ${NEW}` });
    expect(res.statusCode).toBe(200);
    const old = (await get(sales, `/customers/${oldId}`)).json().customer;
    expect(old).toMatchObject({ status: 'inactive', statusReason: expect.stringMatching(/^Replaced by C-\d{5}: GSTIN changed from/), replacedBy: { id: newId, legalName: 'DEMO Other Moulds Pvt Ltd' } });
    const { rows } = await t.pool.query(`SELECT reason, user_id FROM erp.activity_log WHERE table_name = 'customer' AND record_id = $1 AND action = 'update' ORDER BY id DESC LIMIT 1`, [String(oldId)]);
    expect(rows[0]).toMatchObject({ reason: `Replaced: GSTIN changed from ${OLD} to ${NEW}`, user_id: head.id });
  });

  it('2A-REPL — Both records show the link: "Replaced by" on the old one, "Replaces" on the new one', async () => {
    const neu = (await get(sales, `/customers/${newId}`)).json().customer;
    expect(neu.replaces).toEqual([expect.objectContaining({ id: oldId, legalName: 'DEMO Other Moulds' })]);
    const list = (await get(sales, '/customers?q=Other%20Moulds')).json().customers;
    expect(list.find((c: { id: number }) => c.id === oldId).replacedBy.id).toBe(newId);
  });

  it('2A-REPL — A replaced party stays inactive: it cannot be made active again, replaced twice, or replace another', async () => {
    expect((await post(owner, `/customers/${oldId}/reactivate`, { reason: 'mistake' })).json().error).toMatch(/replaced by another one and stays inactive/);
    expect((await post(head, `/customers/${oldId}/replace`, { replacedById: typoId, reason: 'again' })).statusCode).toBe(409);
    expect((await post(head, `/customers/${typoId}/replace`, { replacedById: oldId, reason: 'x' })).json().fields.replacedById).toMatch(/is not active/);
  });

  it('2A-REPL — New document pickers never offer it; typing its old name or code shows one line pointing to the new one', async () => {
    const byName = (await get(sales, '/customers?forPicker=true&q=Other%20Moulds')).json();
    expect(byName.customers.map((c: { id: number }) => c.id)).toEqual([newId]);
    expect(byName.replaced).toEqual([expect.objectContaining({ id: oldId, status: 'inactive', replacedBy: expect.objectContaining({ id: newId, legalName: 'DEMO Other Moulds Pvt Ltd' }) })]);
    const code = (await get(sales, `/customers/${oldId}`)).json().customer.code;
    const byCode = (await get(sales, `/customers?forPicker=true&q=${code}`)).json();
    expect(byCode.customers).toEqual([]);
    expect(byCode.replaced[0].replacedBy.id).toBe(newId);
    const { rows } = await t.pool.query(`SELECT erp.party_usable_for_new_document('customer', $1) AS old, erp.party_usable_for_new_document('customer', $2) AS neu`, [oldId, newId]);
    expect(rows[0]).toEqual({ old: false, neu: true });
  });

  it('2A-REPL — The old party can still be opened, with its history: old documents keep working (Phases 3–5 add them)', async () => {
    expect((await get(head, `/customers/${oldId}`)).statusCode).toBe(200);
    const history = (await get(head, `/customers/${oldId}/history`)).json().entries;
    expect(history[0].changes['replaced by'].new).toMatch(/^C-\d{5} DEMO Other Moulds Pvt Ltd$/);
  });

  it('2A-REPL — An unregistered customer who later registers is handled with "Replaced by"; Correct GSTIN refuses an unregistered one', async () => {
    const unreg = (await post(sales, '/customers', { ...customerBody('DEMO Registers Later Tools', null, [plant('DEMO Registers Later Tools')]), unregistered: true, stateCode: '27' })).json().id;
    const res = await post(head, `/customers/${unreg}/correct-gstin`, { gstin: gstin('27', 'AAOCL7011F'), reason: 'now registered' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/unregistered/);
    const reg = (await post(sales, '/customers', customerBody('DEMO Registers Later Tools', gstin('27', 'AAOCL7011F'), [plant('DEMO Registers Later Tools')]))).json().id;
    expect((await post(head, `/customers/${unreg}/replace`, { replacedById: reg, reason: 'Registered for GST from 1 Nov' })).statusCode).toBe(200);
    expect((await get(head, `/customers/${reg}`)).json().customer.replaces[0].id).toBe(unreg);
  });

  it('2A-REPL — Vendors are replaced the same way and leave the vendor picker', async () => {
    const a = (await post(sales, '/vendors', vendorBody('DEMO Old Roadlines', gstin('27', 'AAOCR7007E'), ['transporter']))).json().id;
    const b = (await post(sales, '/vendors', vendorBody('DEMO New Roadlines', gstin('27', 'AANCR7008E'), ['transporter']))).json().id;
    expect((await post(head, `/vendors/${a}/replace`, { replacedById: b, reason: 'Firm renamed' })).statusCode).toBe(200);
    const picker = (await get(sales, '/vendors?type=transporter&forPicker=true&q=Roadlines')).json();
    expect(picker.vendors.map((v: { id: number }) => v.id)).toEqual([b]);
    expect(picker.replaced[0]).toMatchObject({ id: a, replacedBy: { id: b } });
    expect((await get(sales, `/vendors/${b}`)).json().vendor.replaces[0].id).toBe(a);
  });
});
