// Phase 6, first slice — the Tally link through the server: connection, Owner-issued connector keys, the voucher queue,
// the connector's own routes, ledgers and balances, and the ERP-against-Tally check. Every test names its rule
// (docs/blueprint/Tally_Reports.md TL01–TL03, TL07, TL10, TL11; Purchase B14, D04). Demo data only; money travels as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { voucherXml, type VoucherData } from '../src/tally/voucherXml.js';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
let vendorId = 0;
let sacId = 0;
let key = '';
let keyId = 0;
const COMPANY = 'DEMO Suman Test Copy';

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['maker', 'purchase'], ['head', 'accounts_head'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('998719', 'SAC', 'DEMO Repairs', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  sacId = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code`)).rows[0]!.id;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Workshop', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $1, 'AAKCM9106F', '27', 30)`, [gstin('27', 'AAKCM9106F')]);
  vendorId = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.vendor`)).rows[0]!.id;
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
/** The connector: a key, no cookie and no browser Origin. */
const connector = (url: string, payload: unknown = {}, bearer: string | null = key) =>
  t.request({ method: 'POST', url, origin: null, payload: payload as Record<string, unknown>, ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());

describe('The voucher XML — TL02, TL10', () => {
  const data: VoucherData = {
    type: 'Purchase', number: 'PV/26-27/0001', date: '2026-11-26', party: 'DEMO Workshop & Sons', reference: 'INV<1>', referenceDate: '2026-11-20', narration: 'Purchase bill',
    entries: [
      { ledger: 'DEMO Workshop & Sons', side: 'Cr', paise: 1180000n, bills: [{ name: 'PV/26-27/0001', type: 'New Ref', paise: 1180000n }] },
      { ledger: 'DEMO Purchase', side: 'Dr', paise: 1000000n },
      { ledger: 'DEMO Input CGST', side: 'Dr', paise: 90000n },
      { ledger: 'DEMO Input SGST', side: 'Dr', paise: 90000n },
    ],
  };
  it('TL02 — A balanced voucher: debits carry a negative amount, credits a positive one, the vendor entry is bill-wise, names are escaped', () => {
    const xml = voucherXml('DEMO Co', data);
    expect(xml).toContain('<VOUCHERNUMBER>PV/26-27/0001</VOUCHERNUMBER>');
    expect(xml).toContain('<DATE>20261126</DATE>');
    expect(xml).toContain('<LEDGERNAME>DEMO Purchase</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-10000.00</AMOUNT>');
    expect(xml).toContain('<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>11800.00</AMOUNT><BILLALLOCATIONS.LIST><NAME>PV/26-27/0001</NAME><BILLTYPE>New Ref</BILLTYPE>');
    expect(xml).toContain('DEMO Workshop &amp; Sons');
    expect(xml).toContain('<REFERENCE>INV&lt;1&gt;</REFERENCE>');
  });
  it('TL02 — A voucher whose debits and credits differ by even one paisa is never made', () => {
    expect(() => voucherXml('DEMO Co', { ...data, entries: [...data.entries.slice(0, 3), { ledger: 'DEMO Input SGST', side: 'Dr', paise: 89999n }] })).toThrow(/does not balance/);
  });
});

describe('Tally link — Phase 6, first slice', () => {
  async function postedExpenseBill(): Promise<{ id: number; number: string }> {
    const created = await send('maker', 'POST', '/purchase-bills', {
      kind: 'expense', vendorId, vendorInvoiceNo: 'TL-REP-1', invoiceDate: today(), dueDate: today(), grnIds: [], charges: [],
      lines: [{ description: 'DEMO machine repair', hsnId: sacId, quantity: '1', rate: '10000.00' }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as number;
    expect((await send('maker', 'POST', `/purchase-bills/${id}/submit`)).statusCode).toBe(200);
    const posted = await send('head', 'POST', `/purchase-bills/${id}/post`, {});
    expect(posted.statusCode, posted.body).toBe(200);
    return { id, number: posted.json().number as string };
  }
  let bill: { id: number; number: string };
  const queue = async () => (await send('head', 'GET', '/tally/vouchers')).json().vouchers as { id: number; status: string; voucherNumber: string; amount: string; lastError: string | null; sentMode: string | null }[];

  it('TL02 / B14 — Posting a bill puts its Purchase voucher in the queue, waiting for the connector, with the bill’s number and total', async () => {
    bill = await postedExpenseBill();
    const v = (await queue())[0]!;
    expect(v).toMatchObject({ voucherNumber: bill.number, amount: '11800.00', status: 'pending' });
  });

  it('TL01 — Only an Owner issues a key; it is shown once and only its hash is kept; others cannot see or use the settings', async () => {
    expect((await send('maker', 'POST', '/tally/keys', { label: 'Office PC' })).statusCode).toBe(403);
    expect((await send('viewer', 'GET', '/tally/status')).statusCode).toBe(403);
    const made = await send('owner', 'POST', '/tally/keys', { label: 'Office PC' });
    expect(made.statusCode, made.body).toBe(201);
    key = made.json().key as string;
    expect(key).toMatch(/^tck_[A-Za-z0-9_-]{40,}$/);
    const stored = (await t.pool.query<{ key_hash: string; key_prefix: string; id: number }>(`SELECT key_hash, key_prefix, id::int AS id FROM erp.tally_connector_key`)).rows[0]!;
    keyId = stored.id;
    expect(stored.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(key);
    const status = (await send('owner', 'GET', '/tally/status')).json();
    expect(JSON.stringify(status)).not.toContain(key);
    expect(status.keys[0]).toMatchObject({ label: 'Office PC', prefix: key.slice(0, 8), revoked: false });
  });

  it('TL01 — The connector’s routes want a key: a logged-in Owner’s cookie is not enough, and a wrong key is refused', async () => {
    const withCookie = await t.request({ method: 'POST', url: '/tally/connector/heartbeat', origin: null, cookie: cookies.owner, payload: {} });
    expect(withCookie.statusCode).toBe(401);
    expect((await connector('/tally/connector/heartbeat', {}, 'tck_wrongwrongwrongwrongwrongwrongwrong')).statusCode).toBe(401);
    expect((await connector('/tally/connector/heartbeat', {}, null)).statusCode).toBe(401);
  });

  it('TL01 — The connector says it is there: the screen shows it online with Tally’s version and company', async () => {
    const hb = await connector('/tally/connector/heartbeat', { connectorVersion: '1.0.0', tallyVersion: 'TallyPrime 5.0', tallyCompany: COMPANY });
    expect(hb.statusCode, hb.body).toBe(200);
    expect(hb.json()).toMatchObject({ enabled: false, mode: 'test' });
    const s = (await send('head', 'GET', '/tally/status')).json();
    expect(s.connector).toMatchObject({ online: true, version: '1.0.0', tallyVersion: 'TallyPrime 5.0', tallyCompany: COMPANY });
  });

  it('TL03 — While the link is switched off the connector is handed nothing; once on, a different Tally company gets nothing and is told why', async () => {
    expect((await connector('/tally/connector/claim', { tallyCompany: COMPANY })).json().vouchers).toEqual([]);
    expect((await send('head', 'PUT', '/tally/connection', { tallyCompany: COMPANY, enabled: true })).statusCode).toBe(403);
    expect((await send('owner', 'PUT', '/tally/connection', { tallyCompany: COMPANY, enabled: true })).statusCode).toBe(200);
    const wrong = await connector('/tally/connector/claim', { tallyCompany: 'Some Other Company' });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error).toContain('Nothing was handed over');
    expect((await queue())[0]!.status).toBe('pending');
  });

  it('TL02, TL12 — A voucher that cannot be built yet is refused with the plain words of what to map, and can be retried after', async () => {
    const claim = await connector('/tally/connector/claim', { tallyCompany: COMPANY });
    expect(claim.json().vouchers).toEqual([]);
    const v = (await queue())[0]!;
    expect(v.status).toBe('failed');
    expect(v.lastError).toContain('Link DEMO Workshop to its Tally ledger');
    expect(v.lastError).toContain('Choose the Purchase ledger');
    expect(v.lastError).toContain('cgst input ledger');
  });

  it('TL07 — After the mappings are made the retried voucher is handed over once, as balanced XML naming the right ledgers', async () => {
    const ledgers = (await t.pool.query<{ id: number; name: string }>(
      `INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Workshop A/c', 'Sundry Creditors'), (1, 'DEMO Purchase', 'Purchase Accounts'), (1, 'DEMO Input CGST', 'Duties & Taxes'), (1, 'DEMO Input SGST', 'Duties & Taxes') RETURNING id::int AS id, name`,
    )).rows;
    const id = (n: string) => ledgers.find((l) => l.name === n)!.id;
    await t.pool.query(`INSERT INTO erp.vendor_ledger (company_id, vendor_id, ledger_id) VALUES (1, $1, $2)`, [vendorId, id('DEMO Workshop A/c')]);
    await t.pool.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id, confirmed_by, confirmed_at) VALUES (1, 'CGST_INPUT', $1, 1, now()), (1, 'SGST_INPUT', $2, 1, now())`, [id('DEMO Input CGST'), id('DEMO Input SGST')]);
    expect((await send('owner', 'PUT', '/tally/connection', { tallyCompany: COMPANY, enabled: true, purchaseLedgerId: id('DEMO Purchase') })).statusCode).toBe(200);
    expect((await send('viewer', 'POST', `/tally/vouchers/${(await queue())[0]!.id}/retry`)).statusCode).toBe(403);
    expect((await send('maker', 'POST', `/tally/vouchers/${(await queue())[0]!.id}/retry`)).statusCode).toBe(200);
    const claim = (await connector('/tally/connector/claim', { tallyCompany: COMPANY })).json();
    expect(claim.vouchers).toHaveLength(1);
    const xml = claim.vouchers[0].xml as string;
    expect(xml).toContain(`<SVCURRENTCOMPANY>${COMPANY}</SVCURRENTCOMPANY>`);
    expect(xml).toContain(`<VOUCHERNUMBER>${bill.number}</VOUCHERNUMBER>`);
    expect(xml).toContain('<LEDGERNAME>DEMO Workshop A/c</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>11800.00</AMOUNT>');
    expect(xml).toContain('<LEDGERNAME>DEMO Purchase</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-10000.00</AMOUNT>');
    expect(xml).toContain('<LEDGERNAME>DEMO Input CGST</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-900.00</AMOUNT>');
    // Handed over once: the next ask finds nothing while it is with the connector.
    expect((await connector('/tally/connector/claim', { tallyCompany: COMPANY })).json().vouchers).toEqual([]);
    expect((await queue())[0]).toMatchObject({ status: 'claimed' });
  });

  it('TL07 — The connector reports Tally took it: it is “In Tally” on the TEST company, never changes again, and is never handed over twice', async () => {
    const v = (await queue())[0]!;
    expect((await connector('/tally/connector/result', { id: 999999, ok: true })).statusCode).toBe(409);
    expect((await connector('/tally/connector/result', { id: v.id, ok: true, tallyRef: 'DEMO-7' })).statusCode).toBe(200);
    expect((await queue())[0]).toMatchObject({ status: 'sent', sentMode: 'test' });
    expect((await connector('/tally/connector/result', { id: v.id, ok: false, error: 'late' })).statusCode).toBe(409);
    expect((await send('maker', 'POST', `/tally/vouchers/${v.id}/retry`)).statusCode).toBe(409);
    expect((await connector('/tally/connector/claim', { tallyCompany: COMPANY })).json().vouchers).toEqual([]);
  });

  it('TL03 — It cannot go Live until an Owner records that the TEST copy matched; a different Tally company starts again on TEST', async () => {
    const early = await send('owner', 'POST', '/tally/mode', { mode: 'live' });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toContain('TEST copy');
    expect((await send('head', 'POST', '/tally/prove', { note: 'x' })).statusCode).toBe(403);
    expect((await send('owner', 'POST', '/tally/prove', { note: 'DEMO a week of vouchers matched the TEST copy' })).statusCode).toBe(200);
    expect((await send('owner', 'POST', '/tally/mode', { mode: 'live' })).statusCode).toBe(200);
    expect((await send('owner', 'GET', '/tally/status')).json().connection).toMatchObject({ mode: 'live', proven: true });
    expect((await send('owner', 'PUT', '/tally/connection', { tallyCompany: 'DEMO Another Company', enabled: false })).statusCode).toBe(200);
    expect((await send('owner', 'GET', '/tally/status')).json().connection).toMatchObject({ mode: 'test', proven: false, enabled: false });
  });

  it('TL11 — Tally’s balances come in as text; the check shows each vendor’s ERP balance against Tally’s and the difference', async () => {
    const number = await connector('/tally/connector/masters', { ledgers: [{ name: 'DEMO Workshop A/c', parent: 'Sundry Creditors', balance: 11800 }] });
    expect(number.statusCode).toBe(400);
    const ok = await connector('/tally/connector/masters', { ledgers: [{ name: 'DEMO Workshop A/c', parent: 'Sundry Creditors', balance: '11800.00' }, { name: 'DEMO New Ledger', parent: 'Sundry Debtors' }] });
    expect(ok.json()).toEqual({ received: 2, ledgersAdded: 1 });
    let rec = (await send('head', 'GET', '/tally/reconciliation')).json();
    expect(rec.rows[0]).toMatchObject({ vendor: 'DEMO Workshop', erpBalance: '11800.00', tallyBalance: '11800.00', difference: '0.00', matches: true });
    await connector('/tally/connector/masters', { ledgers: [{ name: 'DEMO Workshop A/c', parent: 'Sundry Creditors', balance: '10620.00' }] });
    rec = (await send('head', 'GET', '/tally/reconciliation')).json();
    expect(rec.rows[0]).toMatchObject({ difference: '1180.00', matches: false });
    expect(rec).toMatchObject({ matched: 0, different: 1 });
  });

  it('TL01 — A revoked key stops working at once, and the revoking is on record with its reason', async () => {
    expect((await send('owner', 'POST', `/tally/keys/${keyId}/revoke`, { reason: '' })).statusCode).toBe(400);
    expect((await send('owner', 'POST', `/tally/keys/${keyId}/revoke`, { reason: 'DEMO computer replaced' })).statusCode).toBe(200);
    expect((await connector('/tally/connector/heartbeat', {})).statusCode).toBe(401);
    expect((await send('owner', 'GET', '/tally/status')).json().keys[0]).toMatchObject({ revoked: true, revokeReason: 'DEMO computer replaced' });
  });
});
