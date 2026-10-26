// Phase 2b1 — HSN/GST, charges and Tally ledgers, through the server (the database side is in
// db/tests/012_tax_tally_test.sql). Every test is named after the rule it proves:
//   G01 our company and GSTIN · G04–G06 HSN/SAC codes and dated GST rates · G07, G08, G10, G11, F01 charges
//   G09, G12 the GST ledger mapping · G13 round-off · C14, TL04, TL05 Tally ledgers · P14, TL06 stock items
// Demo data only; rates and dates always travel as text.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { customerBody, gstin, plant } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let owner2: DemoUser;
let head: DemoUser;
let accounts: DemoUser;
let sales: DemoUser;
let stores: DemoUser;
let viewer: DemoUser;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  owner2 = await t.createUser({ fullName: 'DEMO Second Owner', email: 'owner2@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  accounts = await t.createUser({ fullName: 'DEMO Accounts', email: 'accounts@example.test', roles: ['accounts'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  stores = await t.createUser({ fullName: 'DEMO Stores', email: 'stores@example.test', roles: ['stores_dispatch'] });
  viewer = await t.createUser({ fullName: 'DEMO Viewer', email: 'viewer@example.test', roles: ['view_only'] });
  for (const u of [owner, owner2, head, accounts, sales, stores, viewer]) cookies[u.login] = await t.login(u);
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
const send = (u: DemoUser, method: 'POST' | 'PUT', url: string, payload: unknown = {}) => t.request({ method, url, cookie: as(u), payload: payload as Record<string, unknown> });
const post = (u: DemoUser, url: string, payload: unknown = {}) => send(u, 'POST', url, payload);
const put = (u: DemoUser, url: string, payload: unknown = {}) => send(u, 'PUT', url, payload);
const get = (u: DemoUser, url: string) => t.request({ method: 'GET', url, cookie: as(u) });
const today = () => t.clock.now().toISOString().slice(0, 10);

async function codeId(code: string): Promise<number> {
  const { rows } = await t.pool.query<{ id: number }>('SELECT id::int FROM erp.hsn_code WHERE code = $1', [code]);
  return rows[0]!.id;
}
async function ledgerId(name: string): Promise<number> {
  const { rows } = await t.pool.query<{ id: number }>('SELECT id::int FROM erp.tally_ledger WHERE name = $1', [name]);
  return rows[0]!.id;
}

/** As the import screen does: Check, then Import with the check token. */
async function checkThenImport(u: DemoUser, kind: string, fileName: string, fileBase64: string) {
  const check = await post(u, `/imports/${kind}/check`, { fileName, fileBase64 });
  expect(check.statusCode, check.body).toBe(200);
  const commit = check.json().counts.ready > 0 ? await post(u, `/imports/${kind}/commit`, { fileName, fileBase64, checkToken: check.json().checkToken }) : null;
  return { checked: check.json(), commit };
}

async function xlsx(sheet: string, headers: string[], rows: Record<string, string>[], titleRows: string[] = []): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  for (const title of titleRows) ws.addRow([title]);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

const xml = (body: string) => Buffer.from(`<?xml version="1.0"?><ENVELOPE><BODY><DATA><TALLYMESSAGE>${body}</TALLYMESSAGE></DATA></BODY></ENVELOPE>`, 'utf8').toString('base64');

describe('2B1-PERM — who may do what (owner, 25 Oct 2026)', () => {
  it('2B1-PERM — Everyone signed in sees the tax and Tally masters; only tax.edit holders change them', async () => {
    for (const url of ['/company', '/hsn-codes', '/charges', '/tally-ledgers', '/gst-ledgers', '/stock-items', '/hsn-codes/choices?kind=SAC', '/tally-ledgers/choices']) {
      expect((await get(viewer, url)).statusCode, url).toBe(200);
    }
    expect((await post(stores, '/hsn-codes', { code: '7208', kind: 'HSN', description: 'DEMO Flat-rolled iron' })).statusCode).toBe(403);
    expect((await post(viewer, '/stock-items', { name: 'DEMO X', hsnId: 1, unit: 'kg' })).statusCode).toBe(403);
    expect((await put(stores, '/gst-ledgers', { head: 'CGST_INPUT', ledgerId: 1 })).statusCode).toBe(403);
  });
});

describe('G01 / G13 — Company settings', () => {
  it('G01 — Our GSTIN 27AEEFS9782F1ZH is shown read-only and our state comes from it', async () => {
    const res = (await get(sales, '/company')).json();
    expect(res.company).toMatchObject({ gstin: '27AEEFS9782F1ZH', stateCode: '27', stateName: 'Maharashtra' });
    expect(res.may.edit).toBe(false);
  });

  it('G01 — Company settings are the Owner\'s: the Accounts head is refused; the GSTIN is never sent or changed', async () => {
    expect((await put(head, '/company', { name: 'DEMO X', roundOffLedgerId: null, gstLedgersRateWise: false })).statusCode).toBe(403);
    const typed = await put(owner, '/company', { name: 'SUMAN STEELS INDIA LLP', gstin: '27AEEFS9782F1ZH', roundOffLedgerId: null, gstLedgersRateWise: false });
    expect(typed.statusCode).toBe(400);
    expect(typed.json().fields.gstin).toMatch(/never typed here \(G01\)/);
    expect((await put(owner, '/company', { name: '  ', roundOffLedgerId: null, gstLedgersRateWise: false })).json().fields.name).toBe('Enter the company name.');
  });
});

describe('TL05 — Tally ledger list imported from Tally', () => {
  it('TL05 — A Tally XML ledger list: every ledger with its group; a name twice (any case) is a problem row; Import saves exactly the green rows', async () => {
    const file = xml(
      ['<LEDGER NAME="DEMO Input CGST"><PARENT>Duties &amp; Taxes</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO Output CGST"><PARENT>Duties &amp; Taxes</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO Input SGST"><PARENT>Duties &amp; Taxes</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO Output SGST"><PARENT>Duties &amp; Taxes</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO Round Off"><PARENT>Indirect Expenses</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO Freight Inward"><PARENT>Purchase Accounts</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO Packing Charges"><PARENT>Indirect Expenses</PARENT></LEDGER>',
       '<LEDGER NAME="demo round off"><PARENT>Indirect Expenses</PARENT></LEDGER>',
       '<LEDGER NAME="DEMO No Group"></LEDGER>'].join(''),
    );
    const { checked, commit } = await checkThenImport(head, 'tally-ledgers', 'DEMO-ledgers.xml', file);
    expect(checked.counts).toMatchObject({ ready: 7, problem: 2 });
    expect(checked.rows[7].reasons).toEqual(['Same ledger name as row 5.']);
    expect(checked.rows[8].reasons[0]).toMatch(/Enter the Tally group/);
    expect(commit!.statusCode).toBe(201);
    expect(commit!.json().imported).toBe(7);
    const again = (await post(head, '/imports/tally-ledgers/check', { fileName: 'again.xml', fileBase64: file })).json();
    expect(again.counts).toMatchObject({ exists: 8, ready: 0, problem: 1 });
  });

  it('TL05 — A Tally ledger list exported to Excel (title lines, "Name" and "Under") imports the same way; Sales (no master.import) cannot import', async () => {
    const file = await xlsx('List of Ledgers', ['Name', 'Under'], [{ Name: 'DEMO Input IGST', Under: 'Duties & Taxes' }, { Name: 'DEMO Output IGST', Under: 'Duties & Taxes' }, { Name: 'DEMO Spare Ledger', Under: 'Indirect Expenses' }], ['SUMAN STEELS INDIA LLP (DEMO)', 'List of Ledgers']);
    expect((await post(sales, '/imports/tally-ledgers/check', { fileName: 'ledgers.xlsx', fileBase64: file })).statusCode).toBe(403);
    const { checked, commit } = await checkThenImport(owner, 'tally-ledgers', 'ledgers.xlsx', file);
    expect(checked.source).toBe('tally_excel');
    expect(commit!.json().imported).toBe(3);
  });

  it('TL05 — There is no template for ledgers: they come from Tally', async () => {
    expect((await get(head, '/imports/tally-ledgers/template.xlsx')).statusCode).toBe(404);
    expect((await get(head, '/imports/tally-ledgers/fields')).json().template).toBe(false);
  });
});

describe('G13 — Round-off ledger', () => {
  it('G13 — An Owner picks the round-off ledger from the Tally ledgers; a customer\'s ledger is refused (TL04)', async () => {
    const res = await post(sales, '/customers', customerBody('DEMO Ledger Party Dies', gstin('27', 'AAACT8001A'), [plant('DEMO Ledger Party Dies', { tallyLedger: 'DEMO Ledger Party Dies (Tally)' })]));
    expect(res.statusCode, res.body).toBe(201);
    const party = await put(owner, '/company', { name: 'SUMAN STEELS INDIA LLP', roundOffLedgerId: await ledgerId('DEMO Ledger Party Dies (Tally)'), gstLedgersRateWise: false });
    expect(party.json().fields.roundOffLedgerId).toMatch(/belongs to the customer DEMO Ledger Party Dies/);
    expect((await put(owner, '/company', { name: 'SUMAN STEELS INDIA LLP', roundOffLedgerId: await ledgerId('DEMO Round Off'), gstLedgersRateWise: false })).statusCode).toBe(200);
    expect((await get(head, '/company')).json().company.roundOffLedger).toBe('DEMO Round Off');
    expect((await get(head, '/gst-ledgers')).json().roundOff).toBe('DEMO Round Off');
  });
});

describe('G04 / G05 / G06 — HSN / SAC codes and dated GST rates', () => {
  type Line = { id: number; rate: string; from: string; to: string | null; status: string; withdrawReason: string | null };
  const lines = async (code: string) => (await get(sales, `/hsn-codes/${await codeId(code)}`)).json().rates as Line[];
  const proposal = async (code: string) => (await lines(code)).find((l) => l.status === 'proposed')!;

  it('G04 — Sales adds HSN 7228 with 18% from 1 Jul 2017: the code is provisional and the rate a proposal', async () => {
    const res = await post(sales, '/hsn-codes', { code: '7228', kind: 'HSN', description: 'DEMO Bars and rods of other alloy steel', rate: '18', from: '01-07-2017' });
    expect(res.statusCode, res.body).toBe(201);
    const view = (await get(sales, `/hsn-codes/${res.json().id}`)).json();
    expect(view.code).toMatchObject({ code: '7228', kind: 'HSN', status: 'provisional', createdBy: 'DEMO Sales' });
    expect(view.rates).toEqual([expect.objectContaining({ rate: '18.00', from: '2017-07-01', to: null, status: 'proposed' })]);
    expect(view.may).toMatchObject({ edit: true, approve: false, withdraw: false });
  });

  it('G04 — The format is checked (HSN 4, 6 or 8 digits; SAC 6), the same code twice is refused, and a rate outside the list is refused', async () => {
    expect((await post(sales, '/hsn-codes', { code: '72281', kind: 'HSN', description: 'DEMO' })).json().fields.code).toBe('An HSN code has 4, 6 or 8 digits; “72281” does not.');
    expect((await post(sales, '/hsn-codes', { code: '9965', kind: 'SAC', description: 'DEMO' })).json().fields.code).toBe('A SAC code has 6 digits; “9965” does not.');
    expect((await post(sales, '/hsn-codes', { code: '7228', kind: 'HSN', description: 'DEMO again' })).json().fields.code).toBe('HSN 7228 is already in the ERP.');
    expect((await post(sales, '/hsn-codes', { code: '7224', kind: 'HSN', description: 'DEMO', rate: '17', from: '01-07-2017' })).json().fields.rate).toMatch(/^17% is not a GST rate/);
    expect((await post(sales, '/hsn-codes', { code: '7224', kind: 'HSN', description: 'DEMO', rate: '18', from: '31-02-2017' })).json().fields.from).toMatch(/is not a date/);
  });

  it('G04 — A rate sent as a JSON number is refused: rates travel as text', async () => {
    expect((await post(sales, '/hsn-codes', { code: '7224', kind: 'HSN', description: 'DEMO', rate: 18, from: '2017-07-01' })).json().fields.rate).toBe('The rate must be sent as text.');
  });

  it('G04 / G05 — Only tax.approve (Owners, Accounts head — owner, 26 Oct 2026) verifies a code or makes a rate usable: Sales and Accounts are refused', async () => {
    const id = await codeId('7228');
    const p = await proposal('7228');
    expect((await post(sales, `/hsn-codes/${id}/verify`, { version: await t.version('hsn_code', id) })).statusCode).toBe(403);
    expect((await post(accounts, `/hsn-codes/${id}/rates/${p.id}/approve`, { version: await t.version('hsn_code', id) })).statusCode).toBe(403);
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-01-01`)).json()).toMatchObject({ rate: null, why: 'No usable rate line covers 1 Jan 2025. A rate change from 1 Jul 2017 is waiting for approval.' });
    expect((await post(head, `/hsn-codes/${id}/rates/${p.id}/approve`, { version: await t.version('hsn_code', id) })).statusCode).toBe(200);
    expect((await post(head, `/hsn-codes/${id}/verify`, { version: await t.version('hsn_code', id) })).statusCode).toBe(200);
    expect((await get(sales, `/hsn-codes/${id}`)).json().code).toMatchObject({ status: 'verified', verifiedBy: 'DEMO Accounts Head' });
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-01-01`)).json()).toMatchObject({ rate: '18.00', why: null });
  });

  it('G05 — A rate change proposed by Accounts (12% from 22 Sep 2025) is used only once approved; then the 18% line ends the day before; rate on both sides', async () => {
    const id = await codeId('7228');
    const res = await post(accounts, `/hsn-codes/${id}/rates`, { rate: '12', from: '2025-09-22' });
    expect(res.statusCode).toBe(201);
    expect(res.json().usable).toBe(false);
    expect((await post(sales, `/hsn-codes/${id}/rates`, { rate: '5', from: '2026-01-01' })).json().fields.from).toBe('A rate change from 22 Sep 2025 is already waiting for approval: one proposal at a time.');
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-09-22`)).json()).toMatchObject({ rate: '18.00', why: 'A rate change from 22 Sep 2025 is waiting for approval.' });
    expect((await post(head, `/hsn-codes/${id}/rates/${(await proposal('7228')).id}/approve`, { version: await t.version('hsn_code', id) })).statusCode).toBe(200);
    expect((await lines('7228')).map((r) => [r.rate, r.from, r.to, r.status])).toEqual([['12.00', '2025-09-22', null, 'usable'], ['18.00', '2017-07-01', '2025-09-21', 'usable']]);
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-09-21`)).json()).toMatchObject({ rate: '18.00', label: '18%' });
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-09-22`)).json()).toMatchObject({ rate: '12.00', label: '12%' });
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2017-06-30`)).json()).toMatchObject({ rate: null, why: 'No usable rate line covers 30 Jun 2017.' });
  });

  it('G05 — Overlapping or earlier dates are refused in plain words, and so is the same rate again', async () => {
    const id = await codeId('7228');
    expect((await post(sales, `/hsn-codes/${id}/rates`, { rate: '5', from: '2020-01-01' })).json().fields.from).toBe('A rate change starts after the last one (from 22 Sep 2025): earlier rate lines are never changed.');
    expect((await post(head, `/hsn-codes/${id}/rates`, { rate: '5', from: '2025-09-22' })).json().fields.from).toMatch(/starts after the last one/);
    expect((await post(sales, `/hsn-codes/${id}/rates`, { rate: '12', from: '2026-04-01' })).json().fields.rate).toBe('The rate is already 12% from 22 Sep 2025: a rate change needs another rate.');
    expect((await post(stores, `/hsn-codes/${id}/rates`, { rate: '5', from: '2026-04-01' })).statusCode).toBe(403);
  });

  it('G05 — An Owner withdraws a wrong rate line with a reason while no document uses it; the line before runs on again; the line is kept and logged (owner, 26 Oct 2026)', async () => {
    const id = await codeId('7228');
    const added = await post(owner, `/hsn-codes/${id}/rates`, { rate: '5', from: '2026-04-01' });
    expect(added.json().usable).toBe(true);
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2026-05-01`)).json().rate).toBe('5.00');
    const wrong = (await lines('7228')).find((l) => l.rate === '5.00')!;
    expect((await post(head, `/hsn-codes/${id}/rates/${wrong.id}/withdraw`, { reason: 'DEMO', version: await t.version('hsn_code', id) })).statusCode).toBe(403);
    expect((await post(owner, `/hsn-codes/${id}/rates/${wrong.id}/withdraw`, { reason: ' ', version: await t.version('hsn_code', id) })).json().fields.reason).toBe('Give a reason for withdrawing a rate line.');
    const old = (await lines('7228')).find((l) => l.rate === '18.00')!;
    expect((await post(owner, `/hsn-codes/${id}/rates/${old.id}/withdraw`, { reason: 'DEMO', version: await t.version('hsn_code', id) })).json().error).toBe('Only the latest rate line can be withdrawn: a later rate starts after it. Withdraw the later one first.');
    expect((await post(owner2, `/hsn-codes/${id}/rates/${wrong.id}/withdraw`, { reason: 'DEMO: typed 5 for 18, never on a bill', version: await t.version('hsn_code', id) })).statusCode).toBe(200);
    expect((await post(owner, `/hsn-codes/${id}/rates/${wrong.id}/withdraw`, { reason: 'DEMO', version: await t.version('hsn_code', id) })).json().error).toBe('This rate line is already withdrawn.');
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2026-05-01`)).json().rate).toBe('12.00');
    const after = await lines('7228');
    expect(after.find((l) => l.id === wrong.id)).toMatchObject({ status: 'withdrawn', withdrawReason: 'DEMO: typed 5 for 18, never on a bill' });
    expect(after.find((l) => l.rate === '12.00')).toMatchObject({ to: null, status: 'usable' });
    // A proposal can be withdrawn too, which frees the code for the next proposal.
    await post(sales, `/hsn-codes/${id}/rates`, { rate: '28', from: '2026-06-01' });
    expect((await post(owner, `/hsn-codes/${id}/rates/${(await proposal('7228')).id}/withdraw`, { reason: 'DEMO: no such change', version: await t.version('hsn_code', id) })).statusCode).toBe(200);
    const history = (await get(owner, `/hsn-codes/${id}/history`)).json().entries as { reason: string | null; userName: string }[];
    expect(history.some((h) => h.reason === 'DEMO: typed 5 for 18, never on a bill' && h.userName === 'DEMO Second Owner')).toBe(true);
  });

  it('G06 — A provisional code has no usable rate: "Rate on a date" says why', async () => {
    const res = await post(sales, '/hsn-codes', { code: '998540', kind: 'SAC', description: 'DEMO Packing services', rate: '18', from: '01-07-2017' });
    expect(res.statusCode).toBe(201);
    await post(head, `/hsn-codes/${res.json().id}/rates/${(await proposal('998540')).id}/approve`, { version: await t.version('hsn_code', res.json().id) });
    const on = (await get(sales, `/hsn-codes/${res.json().id}/rate-on?date=${today()}`)).json();
    expect(on.rate).toBeNull();
    expect(on.why).toMatch(/^The code is provisional: no usable rate until it is verified/);
  });

  it('G04 — Verified by the person verifying; deactivated with a reason (never deleted); a deactivated code gets no new rate; made active again', async () => {
    const res = await post(sales, '/hsn-codes', { code: '996511', kind: 'SAC', description: 'DEMO Road transport of goods', rate: '5', from: '01-07-2017' });
    const id = res.json().id;
    await post(head, `/hsn-codes/${id}/rates/${(await proposal('996511')).id}/approve`, { version: await t.version('hsn_code', id) });
    expect((await post(head, `/hsn-codes/${id}/verify`, { version: await t.version('hsn_code', id) })).statusCode).toBe(200);
    expect((await get(sales, `/hsn-codes/${id}`)).json().code).toMatchObject({ status: 'verified', verifiedBy: 'DEMO Accounts Head' });
    expect((await post(owner, `/hsn-codes/${id}/verify`, { version: await t.version('hsn_code', id) })).json().error).toBe('This code is already verified.');
    const spare = (await post(sales, '/hsn-codes', { code: '7225', kind: 'HSN', description: 'DEMO Flat-rolled alloy steel' })).json().id;
    expect((await post(sales, `/hsn-codes/${spare}/deactivate`, { reason: ' ' })).json().fields.reason).toBe('Give a reason for deactivating it.');
    expect((await post(sales, `/hsn-codes/${spare}/deactivate`, { reason: 'DEMO: entered by mistake' })).statusCode).toBe(200);
    expect((await post(sales, `/hsn-codes/${spare}/rates`, { rate: '18', from: '2017-07-01' })).json().fields.rate).toBe('This code is deactivated: it gets no new rate.');
    expect((await get(sales, '/hsn-codes?status=inactive')).json().codes.map((c: { code: string }) => c.code)).toEqual(['7225']);
    expect((await post(sales, `/hsn-codes/${spare}/activate`)).statusCode).toBe(200);
    const history = (await get(owner, `/hsn-codes/${await codeId('7228')}/history`)).json().entries as { recordLabel: string; reason: string | null }[];
    expect(history.map((h) => h.recordLabel)).toEqual(expect.arrayContaining(['HSN 7228', 'GST rate of HSN 7228']));
  });
});

describe('G07 / G08 / G10 / G11 / F01 — Charges and the CA\'s confirmation', () => {
  it('G08 — A charge\'s SAC must be a verified SAC: a provisional one is refused in plain words', async () => {
    const res = await post(sales, '/charges', { code: 'pkg', name: 'DEMO Packing', sacId: await codeId('998540'), appliesTo: 'both' });
    expect(res.json().fields.sacId).toBe('SAC 998540 is still provisional: verify it first (a charge needs a verified code).');
    expect((await post(sales, '/charges', { code: 'PKG', name: 'DEMO Packing', sacId: await codeId('7228'), appliesTo: 'both' })).json().fields.sacId).toMatch(/is an HSN \(goods\) code; a charge needs a SAC code/);
  });

  it('G08 — Sales adds FRT "DEMO Freight inward" (SAC 996511, purchase, reverse charge); the code is upper-cased; it waits for the CA', async () => {
    const res = await post(sales, '/charges', { code: 'frt', name: 'DEMO Freight inward', sacId: await codeId('996511'), appliesTo: 'purchase', reverseCharge: true, addToLandedCost: true, purchaseLedgerId: await ledgerId('DEMO Freight Inward') });
    expect(res.statusCode, res.body).toBe(201);
    const list = (await get(sales, '/charges')).json();
    expect(list.waitingForCa).toBe(1);
    expect(list.charges[0]).toMatchObject({ code: 'FRT', sacCode: '996511', rateToday: '5.00', confirmedAt: null, purchaseLedger: 'DEMO Freight Inward' });
    expect((await get(sales, '/charges?waiting=yes')).json().charges).toHaveLength(1);
    expect((await post(sales, '/charges', { code: 'FRT', name: 'DEMO Other', sacId: await codeId('996511'), appliesTo: 'purchase' })).json().fields.code).toBe('The code FRT is already used by “DEMO Freight inward”.');
    expect((await post(sales, '/charges', { code: 'FRT2', name: 'demo freight INWARD', sacId: await codeId('996511'), appliesTo: 'purchase' })).json().fields.name).toBe('“DEMO Freight inward” (FRT) already has this name.');
    expect((await post(sales, '/charges', { code: 'FRT3', name: 'DEMO Freight 3', sacId: await codeId('996511'), appliesTo: 'purchase', salesLedgerId: await ledgerId('DEMO Spare Ledger') })).json().fields.salesLedgerId).toBe('A purchase-only charge has no sales ledger.');
    expect((await post(sales, '/charges', { code: 'FRT3', name: 'DEMO Freight 3', sacId: await codeId('996511'), appliesTo: 'purchase', purchaseLedgerId: await ledgerId('DEMO Ledger Party Dies (Tally)') })).json().fields.purchaseLedgerId).toMatch(/belongs to the customer DEMO Ledger Party Dies/);
  });

  it('G08 — "Confirmed by the CA" is the Owner\'s: Sales and the Accounts head are refused; the CA\'s note and a date not in the future are required', async () => {
    const id = (await get(sales, '/charges')).json().charges[0].id;
    expect((await post(sales, `/charges/${id}/confirm`, { caNote: 'DEMO CA', caDate: today(), version: await t.version('charge', id) })).statusCode).toBe(403);
    expect((await post(head, `/charges/${id}/confirm`, { caNote: 'DEMO CA', caDate: today(), version: await t.version('charge', id) })).statusCode).toBe(403);
    const missing = (await post(owner, `/charges/${id}/confirm`, { caNote: '', caDate: '', version: await t.version('charge', id) })).json().fields;
    expect(missing).toMatchObject({ caNote: expect.stringMatching(/CA’s name or a note/), caDate: 'Enter the date the CA confirmed it.' });
    expect((await post(owner, `/charges/${id}/confirm`, { caNote: 'DEMO CA', caDate: '2099-01-01', version: await t.version('charge', id) })).json().fields.caDate).toBe('The CA’s date cannot be in the future.');
    expect((await post(owner, `/charges/${id}/confirm`, { caNote: 'DEMO CA R. Mehta, mail of 20 Oct', caDate: today(), version: await t.version('charge', id) })).statusCode).toBe(200);
    expect((await get(sales, '/charges')).json()).toMatchObject({ waitingForCa: 0, charges: [expect.objectContaining({ confirmedBy: 'DEMO Owner', caNote: 'DEMO CA R. Mehta, mail of 20 Oct', caDate: today() })] });
  });

  it('G10 / G11 — Once confirmed, the SAC, "GST not claimable", "Reverse charge" and the use are locked; F01 — the name and "add to landed cost" stay editable', async () => {
    const c = (await get(sales, '/charges')).json().charges[0];
    const base = { name: c.name, sacId: c.sacId, appliesTo: c.appliesTo, addToLandedCost: c.addToLandedCost, itcBlocked: c.itcBlocked, reverseCharge: c.reverseCharge, purchaseLedgerId: c.purchaseLedgerId };
    const rcm = await put(sales, `/charges/${c.id}`, { ...base, reverseCharge: false });
    expect(rcm.statusCode).toBe(400);
    expect(rcm.json().error).toBe('This charge is confirmed by the CA: “Reverse charge” cannot change until an Owner reopens it with a reason (G08).');
    expect((await put(owner, `/charges/${c.id}`, { ...base, itcBlocked: true, appliesTo: 'both' })).json().error).toMatch(/where it is used, “GST not claimable” cannot change/);
    expect((await put(sales, `/charges/${c.id}`, { ...base, name: 'DEMO Freight inward (road)', addToLandedCost: false })).statusCode).toBe(200);
    expect((await get(sales, `/charges/${c.id}`)).json().charge).toMatchObject({ name: 'DEMO Freight inward (road)', addToLandedCost: false, confirmedBy: 'DEMO Owner' });
  });

  it('G08 — Reopening needs an Owner and a reason; the reason is in the History; the charge can then change and waits for the CA again', async () => {
    const c = (await get(sales, '/charges')).json().charges[0];
    expect((await post(head, `/charges/${c.id}/reopen`, { reason: 'DEMO', version: await t.version('charge', c.id) })).statusCode).toBe(403);
    expect((await post(owner, `/charges/${c.id}/reopen`, { reason: '', version: await t.version('charge', c.id) })).json().fields.reason).toBe('Give a reason for reopening a charge confirmed by the CA.');
    expect((await post(owner, `/charges/${c.id}/reopen`, { reason: 'DEMO: the CA revised reverse charge on road freight', version: await t.version('charge', c.id) })).statusCode).toBe(200);
    const base = { name: c.name, sacId: c.sacId, appliesTo: c.appliesTo, addToLandedCost: c.addToLandedCost, itcBlocked: c.itcBlocked, purchaseLedgerId: c.purchaseLedgerId };
    expect((await put(sales, `/charges/${c.id}`, { ...base, reverseCharge: false })).statusCode).toBe(200);
    expect((await get(sales, '/charges')).json().waitingForCa).toBe(1);
    const history = (await get(owner, `/charges/${c.id}/history`)).json().entries as { reason: string | null; changes: Record<string, { old?: string; new?: string }> }[];
    expect(history.some((h) => h.reason === 'DEMO: the CA revised reverse charge on road freight' && h.changes['CA’s name or note']?.old === 'DEMO CA R. Mehta, mail of 20 Oct')).toBe(true);
  });

  it('G08 — A charge is deactivated with a reason and made active again; never deleted', async () => {
    const id = (await get(sales, '/charges')).json().charges[0].id;
    expect((await post(sales, `/charges/${id}/deactivate`, { reason: '' })).statusCode).toBe(400);
    expect((await post(sales, `/charges/${id}/deactivate`, { reason: 'DEMO: not used now' })).statusCode).toBe(200);
    expect((await post(sales, `/charges/${id}/activate`)).statusCode).toBe(200);
  });

  it('G08 / F01 — A CA-confirmed charge keeps its SAC after that SAC is deactivated: renamed and given another Tally ledger; another inactive SAC is refused (review, Codex)', async () => {
    // Another verified SAC, then deactivated: choosing it is refused.
    const other = await post(head, '/hsn-codes', { code: '996813', kind: 'SAC', description: 'DEMO Courier services', rate: '18', from: '01-07-2017' });
    expect(other.statusCode, other.body).toBe(201);
    const otherId = other.json().id;
    expect((await post(head, `/hsn-codes/${otherId}/verify`, { version: await t.version('hsn_code', otherId) })).statusCode).toBe(200);
    expect((await post(head, `/hsn-codes/${otherId}/deactivate`, { reason: 'DEMO: not used' })).statusCode).toBe(200);
    // FRT confirmed by the CA, then its own SAC deactivated.
    let c = (await get(sales, '/charges?q=FRT')).json().charges[0];
    expect((await post(owner, `/charges/${c.id}/confirm`, { caNote: 'DEMO CA R. Mehta', caDate: today(), version: c.version })).statusCode).toBe(200);
    c = (await get(sales, '/charges?q=FRT')).json().charges[0];
    expect(c.confirmedAt).not.toBeNull();
    expect((await post(sales, `/hsn-codes/${c.sacId}/deactivate`, { reason: 'DEMO: replaced by another SAC' })).statusCode).toBe(200);
    try {
      const base = { name: c.name, sacId: c.sacId, appliesTo: c.appliesTo, addToLandedCost: c.addToLandedCost, itcBlocked: c.itcBlocked, reverseCharge: c.reverseCharge, purchaseLedgerId: c.purchaseLedgerId };
      const changed = await put(sales, `/charges/${c.id}`, { ...base, name: `${c.name} (road)`, purchaseLedgerId: await ledgerId('DEMO Packing Charges') });
      expect(changed.statusCode, changed.body).toBe(200);
      expect((await get(sales, `/charges/${c.id}`)).json().charge).toMatchObject({ name: `${c.name} (road)`, purchaseLedger: 'DEMO Packing Charges', sacId: c.sacId });
      expect((await put(sales, `/charges/${c.id}`, { ...base, sacId: otherId })).json().fields.sacId).toMatch(/deactivated/);
      expect((await post(sales, '/charges', { code: 'FRT9', name: 'DEMO Freight 9', sacId: c.sacId, appliesTo: 'purchase' })).json().fields.sacId).toMatch(/deactivated/);
      expect((await put(sales, `/charges/${c.id}`, base)).statusCode).toBe(200);
    } finally {
      await post(sales, `/hsn-codes/${c.sacId}/activate`);
      c = (await get(owner, `/charges/${c.id}`)).json().charge;
      await post(owner, `/charges/${c.id}/reopen`, { reason: 'DEMO: back to waiting for the CA', version: c.version });
    }
  });
});

describe('G09 / G12 — GST ledger mapping', () => {
  it('G12 — Every head is listed, waiting until it is confirmed; Sales picks a ledger (tax.edit) but cannot confirm (tax.approve)', async () => {
    const before = (await get(sales, '/gst-ledgers')).json();
    expect(before.heads.map((h: { head: string }) => h.head)).toEqual(['CGST_INPUT', 'SGST_INPUT', 'IGST_INPUT', 'CGST_OUTPUT', 'SGST_OUTPUT', 'IGST_OUTPUT', 'RCM_CGST', 'RCM_SGST', 'RCM_IGST', 'TDS_PAYABLE', 'TCS_PAYABLE', 'FREIGHT_INWARD']);
    expect(before.waiting).toBe(12);
    expect(before.may).toMatchObject({ pick: true, confirm: false });
    expect((await put(sales, '/gst-ledgers', { head: 'CGST_INPUT', ledgerId: await ledgerId('DEMO Input CGST') })).statusCode).toBe(200);
    expect((await post(sales, '/gst-ledgers/confirm', { head: 'CGST_INPUT', ledgerId: await ledgerId('DEMO Input CGST'), version: await t.version('gst_ledger', 'CGST_INPUT') })).statusCode).toBe(403);
  });

  it('G12 — Input, output and reverse-charge GST never share a ledger (owner, 26 Oct 2026); a customer\'s ledger is refused (TL04)', async () => {
    const share = await put(sales, '/gst-ledgers', { head: 'SGST_OUTPUT', ledgerId: await ledgerId('DEMO Input CGST') });
    expect(share.json().fields.ledgerId).toBe('Input, output and reverse-charge GST never share a ledger: “DEMO Input CGST” is already picked for CGST input (G12).');
    expect((await put(sales, '/gst-ledgers', { head: 'RCM_CGST', ledgerId: await ledgerId('DEMO Input CGST') })).json().fields.ledgerId).toBe('Input, output and reverse-charge GST never share a ledger: “DEMO Input CGST” is already picked for CGST input (G12).');
    expect((await put(sales, '/gst-ledgers', { head: 'IGST_INPUT', ledgerId: await ledgerId('DEMO Ledger Party Dies (Tally)') })).json().fields.ledgerId).toMatch(/belongs to the customer DEMO Ledger Party Dies/);
    expect((await put(sales, '/gst-ledgers', { head: 'ROUND_OFF', ledgerId: await ledgerId('DEMO Spare Ledger') })).json().fields.head).toBe('Choose a head from the list.');
  });

  it('G12 — The Accounts head confirms; a new ledger picked later waits for confirmation again; G09 — freight inward is mapped and confirmed', async () => {
    const cgst = await ledgerId('DEMO Input CGST');
    expect((await post(head, '/gst-ledgers/confirm', { head: 'CGST_INPUT', version: await t.version('gst_ledger', 'CGST_INPUT') })).json().fields.ledgerId).toBe('Say which ledger you are confirming.');
    expect((await post(head, '/gst-ledgers/confirm', { head: 'CGST_INPUT', ledgerId: cgst, version: await t.version('gst_ledger', 'CGST_INPUT') })).statusCode).toBe(200);
    expect((await post(head, '/gst-ledgers/confirm', { head: 'CGST_INPUT', ledgerId: cgst, version: await t.version('gst_ledger', 'CGST_INPUT') })).json().error).toMatch(/already confirmed/);
    let row = (await get(sales, '/gst-ledgers')).json().heads.find((h: { head: string }) => h.head === 'CGST_INPUT');
    expect(row).toMatchObject({ ledger: 'DEMO Input CGST', mappedBy: 'DEMO Sales', confirmedBy: 'DEMO Accounts Head' });
    await put(sales, '/gst-ledgers', { head: 'CGST_INPUT', ledgerId: await ledgerId('DEMO Input SGST') });
    row = (await get(sales, '/gst-ledgers')).json().heads.find((h: { head: string }) => h.head === 'CGST_INPUT');
    expect(row).toMatchObject({ ledger: 'DEMO Input SGST', confirmedBy: null });
    // The Owner opened the screen while it showed DEMO Input SGST; Sales then picks DEMO Input CGST again.
    // Confirming what the Owner saw is refused: a ledger is never confirmed unseen (review, Codex).
    await put(sales, '/gst-ledgers', { head: 'CGST_INPUT', ledgerId: cgst });
    expect((await post(owner, '/gst-ledgers/confirm', { head: 'CGST_INPUT', ledgerId: await ledgerId('DEMO Input SGST'), version: await t.version('gst_ledger', 'CGST_INPUT') })).json().error).toBe('This was changed after you opened it — please review again.');
    expect((await post(owner, '/gst-ledgers/confirm', { head: 'CGST_INPUT', ledgerId: cgst, version: await t.version('gst_ledger', 'CGST_INPUT') })).statusCode).toBe(200);
    await put(head, '/gst-ledgers', { head: 'FREIGHT_INWARD', ledgerId: await ledgerId('DEMO Freight Inward') });
    await post(head, '/gst-ledgers/confirm', { head: 'FREIGHT_INWARD', ledgerId: await ledgerId('DEMO Freight Inward'), version: await t.version('gst_ledger', 'FREIGHT_INWARD') });
    const after = (await get(sales, '/gst-ledgers')).json();
    expect(after.waiting).toBe(10);
    const { rows } = await t.pool.query(`SELECT erp.tax_ledger_for(1::smallint, 'FREIGHT_INWARD')::int AS id`);
    expect(rows[0].id).toBe(await ledgerId('DEMO Freight Inward'));
    await expect(t.pool.query(`SELECT erp.tax_ledger_for(1::smallint, 'SGST_INPUT')`)).rejects.toThrow(/SGST input is not confirmed yet: posting is refused/);
  });

  it('G12 — Rate-wise GST ledgers (Owner\'s company setting): each GST head has a line per rate in force; a pick without a rate is refused', async () => {
    expect((await put(owner, '/company', { name: 'SUMAN STEELS INDIA LLP', roundOffLedgerId: await ledgerId('DEMO Round Off'), gstLedgersRateWise: true })).statusCode).toBe(200);
    const heads = (await get(sales, '/gst-ledgers')).json().heads as { head: string; rate: string | null; label: string }[];
    expect(heads.filter((h) => h.head === 'CGST_OUTPUT').map((h) => h.label)).toEqual(['CGST output at 5%', 'CGST output at 12%', 'CGST output at 18%']);
    expect((await put(sales, '/gst-ledgers', { head: 'CGST_OUTPUT', ledgerId: await ledgerId('DEMO Output CGST') })).json().fields.rate).toMatch(/rate-wise: say which rate/);
    expect((await put(sales, '/gst-ledgers', { head: 'CGST_OUTPUT', rate: '12', ledgerId: await ledgerId('DEMO Output CGST') })).statusCode).toBe(200);
    expect((await put(owner, '/company', { name: 'SUMAN STEELS INDIA LLP', roundOffLedgerId: await ledgerId('DEMO Round Off'), gstLedgersRateWise: false })).statusCode).toBe(200);
  });
});

describe('C14 / TL04 — Ledger links', () => {
  it('TL04 — The ledger list shows what each ledger is linked to, and "not linked"; filters by group', async () => {
    const all = (await get(viewer, '/tally-ledgers?pageSize=100')).json();
    const byName = new Map(all.ledgers.map((l: { name: string; links: string[] }) => [l.name, l.links]));
    expect(byName.get('DEMO Input CGST')).toEqual(['GST head: CGST input']);
    expect(byName.get('DEMO Round Off')).toEqual(['Round-off']);
    expect(byName.get('DEMO Freight Inward')).toEqual(expect.arrayContaining(['GST head: freight inward', 'Charge FRT (purchase)']));
    expect((byName.get('DEMO Ledger Party Dies (Tally)') as string[])[0]).toMatch(/^Customer C-\d{5} DEMO Ledger Party Dies/);
    const notLinked = (await get(viewer, '/tally-ledgers?linked=no&pageSize=100')).json().ledgers.map((l: { name: string }) => l.name);
    expect(notLinked).toContain('DEMO Packing Charges');
    expect(notLinked).not.toContain('DEMO Input CGST');
    const duties = (await get(viewer, `/tally-ledgers?group=${encodeURIComponent('Duties & Taxes')}&pageSize=100`)).json();
    expect(duties.ledgers.every((l: { group: string }) => l.group === 'Duties & Taxes')).toBe(true);
    expect(duties.groups.map((g: { name: string }) => g.name)).toEqual(expect.arrayContaining(['Duties & Taxes', 'Indirect Expenses', 'Sundry Debtors']));
  });

  it('C14 / TL04 — A customer cannot be linked to a GST head\'s ledger, on the form or in the import', async () => {
    const form = await post(sales, '/customers', customerBody('DEMO Wrong Ledger Dies', gstin('27', 'AAACT8002A'), [plant('DEMO Wrong Ledger Dies', { tallyLedger: 'DEMO Input CGST' })]));
    expect(form.statusCode).toBe(400);
    expect(JSON.stringify(form.json().fields)).toMatch(/already linked to the GST head CGST input/);
    const headers = ['Customer name', 'GSTIN', 'Address line 1', 'City', 'PIN code', 'Credit days (or Advance)', 'Tally ledger name'];
    const file = await xlsx('Customers', headers, [{ 'Customer name': 'DEMO Import Wrong Ledger', GSTIN: gstin('27', 'AAACT8003A'), 'Address line 1': 'Plot 1', City: 'Pune', 'PIN code': '411026', 'Credit days (or Advance)': 'Advance', 'Tally ledger name': 'DEMO Round Off' }]);
    const checked = (await post(head, '/imports/customers/check', { fileName: 'c.xlsx', fileBase64: file })).json();
    expect(checked.rows[0].status).toBe('problem');
    expect(checked.rows[0].reasons.join(' ')).toMatch(/already linked to round-off/);
  });
});

describe('P14 / TL06 — Tally stock items', () => {
  it('P14 — A stock item needs a verified HSN: a provisional one is refused; Accounts adds one with a verified HSN; the unit "Kgs" is kg', async () => {
    await post(sales, '/hsn-codes', { code: '7208', kind: 'HSN', description: 'DEMO Flat-rolled iron', rate: '18', from: '01-07-2017' });
    expect((await post(accounts, '/stock-items', { name: 'DEMO Flat 7208', hsnId: await codeId('7208'), unit: 'kg' })).json().fields.hsnId).toBe('HSN 7208 is still provisional: verify it first (a stock item needs a verified code).');
    expect((await post(accounts, '/stock-items', { name: 'DEMO Freight', hsnId: await codeId('996511'), unit: 'kg' })).json().fields.hsnId).toMatch(/needs an HSN code/);
    const res = await post(accounts, '/stock-items', { name: 'DEMO Alloy Steel Bars 7228', hsnId: await codeId('7228'), unit: 'Kgs' });
    expect(res.statusCode, res.body).toBe(201);
    expect((await get(viewer, '/stock-items')).json().items[0]).toMatchObject({ name: 'DEMO Alloy Steel Bars 7228', hsnCode: '7228', unit: 'kg', rateToday: '12.00', products: 0 });
    expect((await post(accounts, '/stock-items', { name: 'demo alloy steel bars 7228', hsnId: await codeId('7228'), unit: 'kg' })).json().fields.name).toBe('The stock item “DEMO Alloy Steel Bars 7228” already exists.');
    expect((await post(accounts, '/stock-items', { name: 'DEMO Tonne item', hsnId: await codeId('7228'), unit: 'ton' })).json().fields.unit).toBe('“ton” is not a unit here: use kg, pcs, nos, mtr or set.');
  });

  it('TL06 — Stock items from a Tally XML export: name, HSN and unit; a provisional HSN or an unknown unit is a problem row', async () => {
    const file = xml(
      ['<STOCKITEM NAME="DEMO Tool Steel 7224"><PARENT>Steel</PARENT><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7228</HSNCODE></HSNDETAILS.LIST></STOCKITEM>',
       '<STOCKITEM NAME="DEMO Plates 7208"><BASEUNITS>Kgs</BASEUNITS><GSTDETAILS.LIST><HSNCODE>7208</HSNCODE></GSTDETAILS.LIST></STOCKITEM>',
       '<STOCKITEM NAME="DEMO Rings"><BASEUNITS>Dozen</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7228</HSNCODE></HSNDETAILS.LIST></STOCKITEM>',
       '<STOCKITEM NAME="DEMO Alloy Steel Bars 7228"><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7228</HSNCODE></HSNDETAILS.LIST></STOCKITEM>'].join(''),
    );
    const { checked, commit } = await checkThenImport(head, 'stock-items', 'DEMO-stock.xml', file);
    expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'problem', 'problem', 'exists']);
    expect(checked.rows[1].reasons).toEqual(['HSN 7208 is still provisional: verify it first (a stock item needs a verified code).']);
    expect(checked.rows[2].reasons).toEqual(['“Dozen” is not a unit here: use kg, pcs, nos, mtr or set.']);
    expect(commit!.json().imported).toBe(1);
  });

  it('P14 — A stock item\'s HSN and unit can change while no product is linked; deactivated with a reason', async () => {
    const item = (await get(viewer, '/stock-items?q=Tool')).json().items[0];
    expect((await put(accounts, `/stock-items/${item.id}`, { name: item.name, hsnId: item.hsnId, unit: 'pcs' })).statusCode).toBe(200);
    expect((await post(accounts, `/stock-items/${item.id}/deactivate`, { reason: 'DEMO: merged' })).statusCode).toBe(200);
    expect((await get(viewer, '/stock-items?q=Tool')).json().items[0]).toMatchObject({ unit: 'pcs', isActive: false, statusReason: 'DEMO: merged' });
  });
});

describe('G04 / G08 — Import HSN codes with their rates, and charges (our templates)', () => {
  const HSN_HEADERS = ['HSN / SAC code', 'HSN or SAC', 'Description', 'GST rate %', 'Rate from (date)', 'Verified (Yes/No)'];
  const CHARGE_HEADERS = ['Charge code', 'Charge name', 'SAC code', 'Used on (Purchase / Sales / Both)', 'Add to landed cost (Yes/No)', 'GST not claimable (Yes/No)', 'Reverse charge (Yes/No)', 'Purchase ledger (Tally)', 'Sales ledger (Tally)'];

  it('G04 — The HSN template has the columns, an example row, how to fill it, and the rate list', async () => {
    const res = await get(head, '/imports/hsn-codes/template.xlsx');
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    expect((wb.getWorksheet('HSN codes')!.getRow(1).values as string[]).slice(1)).toEqual(HSN_HEADERS);
    expect(wb.getWorksheet('Lists')!.getColumn(1).values.slice(2)).toEqual(['0%', '0.1%', '0.25%', '1.5%', '3%', '5%', '12%', '18%', '28%', '40%']);
  });

  it('G04 — Import: one row per rate line; rows of a code import together; a code in the ERP "already exists"; a bad row stops its whole code', async () => {
    const file = await xlsx('HSN codes', HSN_HEADERS, [
      { 'HSN / SAC code': 'DELETE THIS ROW — 7228', Description: 'x' },
      { 'HSN / SAC code': '7219', Description: 'DEMO Flat-rolled stainless steel', 'GST rate %': '18', 'Rate from (date)': '01-07-2017', 'Verified (Yes/No)': 'Yes' },
      { 'HSN / SAC code': '7219', Description: 'DEMO Flat-rolled stainless steel', 'GST rate %': '12', 'Rate from (date)': '22-09-2025', 'Verified (Yes/No)': 'Yes' },
      { 'HSN / SAC code': '7228', Description: 'DEMO again', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
      { 'HSN / SAC code': '7222 11', Description: 'DEMO Stainless bars', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
      { 'HSN / SAC code': '7222 11', Description: 'DEMO Stainless bars', 'GST rate %': '18', 'Rate from (date)': '01-01-2020' },
      { 'HSN / SAC code': '998898', Description: 'DEMO Job work', 'GST rate %': '17', 'Rate from (date)': '01-07-2017' },
    ]);
    const { checked, commit } = await checkThenImport(head, 'hsn-codes', 'DEMO-hsn.xlsx', file);
    expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['skipped', 'ready', 'ready', 'exists', 'problem', 'problem', 'problem']);
    // 722211's first row is right in itself, but its code has a problem row: nothing of 722211 is imported.
    expect(checked.rows[4].reasons).toEqual(['Row 7 of 722211 has a problem: the rows of a code are imported together.']);
    expect(checked.rows[5].reasons).toEqual(['Same rate (18%) as the line before it (row 6): a rate change needs another rate.']);
    expect(checked.rows[6].reasons[0]).toMatch(/^17% is not a GST rate/);
    expect(checked.counts.ready).toBe(2);
    expect(commit!.json()).toMatchObject({ imported: 2, exists: 1, problems: 3, skipped: 1 });
    const id = await codeId('7219');
    expect((await get(sales, `/hsn-codes/${id}`)).json().code).toMatchObject({ status: 'verified', verifiedBy: 'DEMO Accounts Head' });
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-09-21`)).json().rate).toBe('18.00');
    expect((await get(sales, `/hsn-codes/${id}/rate-on?date=2025-09-22`)).json().rate).toBe('12.00');
  });

  it('G04 — A rate row that fails its own checks stops every other row of its code (review, Codex P1): no partial rate history is imported', async () => {
    const file = await xlsx('HSN codes', HSN_HEADERS, [
      { 'HSN / SAC code': '7218', Description: 'DEMO Stainless semi-finished', 'GST rate %': '18', 'Rate from (date)': '01-07-2017', 'Verified (Yes/No)': 'Yes' },
      { 'HSN / SAC code': '7218', Description: 'DEMO Stainless semi-finished', 'GST rate %': '17', 'Rate from (date)': '22-09-2025', 'Verified (Yes/No)': 'Yes' },
      { 'HSN / SAC code': '7217', Description: 'DEMO Wire of iron', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
    ]);
    const checked = (await post(head, '/imports/hsn-codes/check', { fileName: 'partial.xlsx', fileBase64: file })).json();
    expect(checked.rows[0].reasons).toEqual(['Row 3 of 7218 has a problem: the rows of a code are imported together.']);
    expect(checked.rows[1].reasons[0]).toMatch(/^17% is not a GST rate/);
    expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['problem', 'problem', 'ready']);
  });

  it('G04 — Rows of one code must agree: another description or two rows with one date are problem rows naming the first row', async () => {
    const file = await xlsx('HSN codes', HSN_HEADERS, [
      { 'HSN / SAC code': '7227', Description: 'DEMO Wire rod', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
      { 'HSN / SAC code': '7227', Description: 'DEMO Wire rods of alloy steel', 'GST rate %': '12', 'Rate from (date)': '01-07-2025' },
      { 'HSN / SAC code': '7226', Description: 'DEMO Narrow strip', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
      { 'HSN / SAC code': '7226', Description: 'DEMO Narrow strip', 'GST rate %': '12', 'Rate from (date)': '2017-07-01' },
    ]);
    const checked = (await post(head, '/imports/hsn-codes/check', { fileName: 'agree.xlsx', fileBase64: file })).json();
    expect(checked.rows[1].reasons).toEqual(['Row 2 gives another description for 7227: write the same on every row of the code.']);
    expect(checked.rows[0].reasons).toEqual(['Row 3 of 7227 has a problem: the rows of a code are imported together.']);
    expect(checked.rows[3].reasons).toEqual(['Same code and rate date as row 4.']);
    expect(checked.counts.ready).toBe(0);
  });

  it('G08 — Import charges: the SAC must be verified; ledgers by name; a code in the ERP "already exists"; same code or name twice is a problem row; imported charges wait for the CA', async () => {
    await post(owner, `/hsn-codes/${await codeId('998540')}/verify`, { version: await t.version('hsn_code', await codeId('998540')) });
    const file = await xlsx('Charges', CHARGE_HEADERS, [
      { 'Charge code': 'pkg', 'Charge name': 'DEMO Packing', 'SAC code': '998540', 'Used on (Purchase / Sales / Both)': 'Both', 'Purchase ledger (Tally)': 'demo packing charges' },
      { 'Charge code': 'FRT', 'Charge name': 'DEMO Freight again', 'SAC code': '996511', 'Used on (Purchase / Sales / Both)': 'Purchase' },
      { 'Charge code': 'LDG', 'Charge name': 'DEMO Loading', 'SAC code': '996719', 'Used on (Purchase / Sales / Both)': 'Sales' },
      { 'Charge code': 'PKG', 'Charge name': 'DEMO Packing 2', 'SAC code': '998540', 'Used on (Purchase / Sales / Both)': 'Sales' },
      { 'Charge code': 'INS', 'Charge name': 'demo packing', 'SAC code': '998540', 'Used on (Purchase / Sales / Both)': 'Sales', 'GST not claimable (Yes/No)': 'maybe' },
    ]);
    const { checked, commit } = await checkThenImport(head, 'charges', 'DEMO-charges.xlsx', file);
    expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'exists', 'problem', 'problem', 'problem']);
    expect(checked.rows[2].reasons).toEqual(['SAC 996719 is not in the ERP: add it on the HSN / SAC screen first.']);
    expect(checked.rows[3].reasons).toEqual(['Same code as row 2.']);
    expect(checked.rows[4].reasons).toEqual(['GST not claimable: write Yes or No.']);
    expect(commit!.json().imported).toBe(1);
    const pkg = (await get(viewer, '/charges?q=PKG')).json().charges[0];
    expect(pkg).toMatchObject({ code: 'PKG', purchaseLedger: 'DEMO Packing Charges', confirmedAt: null, appliesTo: 'both' });
    const again = (await post(head, '/imports/charges/check', { fileName: 'again.xlsx', fileBase64: await xlsx('Charges', CHARGE_HEADERS, [{ 'Charge code': 'PK2', 'Charge name': 'Demo Packing', 'SAC code': '998540', 'Used on (Purchase / Sales / Both)': 'Both' }]) })).json();
    expect(again.rows[0].reasons).toEqual(['“DEMO Packing” (PKG) in the ERP already has this name.']);
  });

  it('G08 — Import charges with "Confirmed by the CA" (owner, 26 Oct 2026): only an Owner\'s file may carry it; the note and a real date not in the future are needed; the charge is then confirmed and locked', async () => {
    const headers = [...CHARGE_HEADERS, 'Confirmed by the CA — name or note', 'Confirmed by the CA — date'];
    const ca = { 'Confirmed by the CA — name or note': 'DEMO CA Mehta, letter of 20 Oct', 'Confirmed by the CA — date': '20-10-2026' };
    const row = (code: string, name: string, extra: Record<string, string> = {}) => ({ 'Charge code': code, 'Charge name': name, 'SAC code': '998540', 'Used on (Purchase / Sales / Both)': 'Sales', ...extra });
    const byHead = (await post(head, '/imports/charges/check', { fileName: 'ca-head.xlsx', fileBase64: await xlsx('Charges', headers, [row('CA1', 'DEMO CA Charge One', ca)]) })).json();
    expect(byHead.rows[0].status).toBe('problem');
    expect(byHead.rows[0].reasons).toEqual(['Only an Owner records the CA’s confirmation: clear the “Confirmed by the CA” columns, and an Owner confirms the charge on screen.']);
    const file = await xlsx('Charges', headers, [
      row('CA1', 'DEMO CA Charge One', ca),
      row('CA2', 'DEMO CA Charge Two', { 'Confirmed by the CA — name or note': 'DEMO CA Mehta' }),
      row('CA3', 'DEMO CA Charge Three', { ...ca, 'Confirmed by the CA — date': '01-01-2099' }),
      row('CA4', 'DEMO CA Charge Four', { 'Confirmed by the CA — date': '20-10-2026' }),
      row('CA5', 'DEMO CA Charge Five'),
    ]);
    const { checked, commit } = await checkThenImport(owner, 'charges', 'DEMO-charges-ca.xlsx', file);
    expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'problem', 'problem', 'problem', 'ready']);
    expect(checked.rows[1].reasons).toEqual(['Confirmed by the CA: give the date the CA confirmed it.']);
    expect(checked.rows[2].reasons).toEqual(['Confirmed by the CA: the date cannot be in the future.']);
    expect(checked.rows[3].reasons).toEqual(['Confirmed by the CA: write the CA’s name or note with the date.']);
    expect(commit!.json().imported).toBe(2);
    const { rows } = await t.pool.query(`SELECT code, confirmed_by::int AS by, ca_note, to_char(ca_date, 'YYYY-MM-DD') AS ca_date FROM erp.charge WHERE code IN ('CA1', 'CA5') ORDER BY code`);
    expect(rows).toEqual([
      { code: 'CA1', by: owner.id, ca_note: 'DEMO CA Mehta, letter of 20 Oct', ca_date: '2026-10-20' },
      { code: 'CA5', by: null, ca_note: null, ca_date: null },
    ]);
    const c = (await get(viewer, '/charges?q=CA1')).json().charges[0];
    const locked = await put(head, `/charges/${c.id}`, { name: c.name, sacId: c.sacId, appliesTo: c.appliesTo, addToLandedCost: c.addToLandedCost, itcBlocked: c.itcBlocked, reverseCharge: true });
    expect(locked.json().error).toMatch(/confirmed by the CA: “Reverse charge” cannot change/);
  });

  it('G04 — Without tax.approve (owner, 26 Oct 2026), an import brings a code in provisional with one proposed rate: Verified = Yes and a second rate line are problem rows', async () => {
    const grid = (await get(owner, '/roles/permissions')).json().roles.find((r: { key: string }) => r.key === 'accounts').permissions as string[];
    expect((await put(owner, '/roles/accounts/permissions', { permissions: [...grid, 'master.import'] })).statusCode).toBe(200);
    try {
      const file = await xlsx('HSN codes', HSN_HEADERS, [
        { 'HSN / SAC code': '7210', Description: 'DEMO Coated flat-rolled', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
        { 'HSN / SAC code': '7210', Description: 'DEMO Coated flat-rolled', 'GST rate %': '12', 'Rate from (date)': '22-09-2025' },
        { 'HSN / SAC code': '7211', Description: 'DEMO Flat-rolled, not clad', 'GST rate %': '18', 'Rate from (date)': '01-07-2017', 'Verified (Yes/No)': 'Yes' },
        { 'HSN / SAC code': '7212', Description: 'DEMO Clad flat-rolled', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
      ]);
      const { checked, commit } = await checkThenImport(accounts, 'hsn-codes', 'DEMO-hsn-accounts.xlsx', file);
      expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['problem', 'problem', 'problem', 'ready']);
      expect(checked.rows[1].reasons).toEqual(['Only an Owner or the Accounts head can import more than one rate line for a code: import 7210 with its first rate, then propose the change on screen.']);
      expect(checked.rows[0].reasons).toEqual(['Row 3 of 7210 has a problem: the rows of a code are imported together.']);
      expect(checked.rows[2].reasons).toEqual(['Only an Owner or the Accounts head can import codes as verified: write No; they verify them on screen.']);
      expect(commit!.json().imported).toBe(1);
      const { rows } = await t.pool.query(`SELECT c.verified_at IS NULL AS provisional, r.approved_at IS NULL AS proposed FROM erp.hsn_code c JOIN erp.hsn_rate r ON r.hsn_id = c.id WHERE c.code = '7212'`);
      expect(rows).toEqual([{ provisional: true, proposed: true }]);
    } finally {
      await put(owner, '/roles/accounts/permissions', { permissions: grid });
    }
  });

  it('TL05 — Undo an import of codes (Owner, with a reason) while nothing uses them; refused once a rate was added by hand', async () => {
    const batches = (await get(owner, '/import-batches')).json().batches as { id: number; kind: string; fileName: string }[];
    const hsn = batches.find((b) => b.fileName === 'DEMO-hsn.xlsx')!;
    expect(hsn.kind).toBe('hsn');
    await post(sales, `/hsn-codes/${await codeId('7219')}/rates`, { rate: '5', from: '2026-04-01' });
    expect((await post(owner, `/import-batches/${hsn.id}/undo`, { reason: 'DEMO: wrong file', version: await t.version('import_batch', hsn.id) })).json().error).toMatch(/a GST rate was added to 7219 after the import/);
    const ledgers = batches.find((b) => b.fileName === 'ledgers.xlsx')!;
    const undo = await post(owner2, `/import-batches/${ledgers.id}/undo`, { reason: 'DEMO: wrong company', version: await t.version('import_batch', ledgers.id) });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json().removed.ledgers).toBe(3);
  });
});

describe('G12 — Two people at the same moment (review, Codex P1)', () => {
  it('G12 — One ledger picked for an input head and an output head at the same moment: the second waits for the first and is refused', async () => {
    await t.pool.query(`INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Race Ledger', 'Duties & Taxes')`);
    const id = await ledgerId('DEMO Race Ledger');
    const a = await t.pool.connect();
    const b = await t.pool.connect();
    try {
      await a.query('BEGIN');
      await b.query('BEGIN');
      await a.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'IGST_INPUT', $1)`, [id]);
      // B checks the same ledger while A has not committed: it must wait for A, not pass on what it saw before.
      const second = b.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'IGST_OUTPUT', $1)`, [id]).then(
        () => 'saved',
        (err: Error) => err.message,
      );
      await new Promise((r) => setTimeout(r, 200));
      await a.query('COMMIT');
      expect(await second).toMatch(/Input, output and reverse-charge GST never share a ledger: this ledger is already picked for IGST input/);
      await b.query('ROLLBACK');
    } finally {
      a.release();
      b.release();
    }
  });
});
