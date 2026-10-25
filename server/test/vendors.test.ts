// Vendors and transporters (V01–V12, T01–T06). Every test is named after the rule it proves.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { badCheckDigit, gstin, vendorBody } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let owner2: DemoUser;
let head: DemoUser;
let sales: DemoUser;
let purchase: DemoUser;
const cookies: Record<string, string> = {};

const MILLS_GJ = gstin('24', 'AAECM9101A');
const MILLS_MH = gstin('27', 'AAECM9101A');
const ROADWAYS = gstin('27', 'AAGFR9103C');
const HEAT = gstin('27', 'AAHFH9105E');

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  owner2 = await t.createUser({ fullName: 'DEMO Second Owner', email: 'owner2@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  for (const u of [owner, owner2, head, sales, purchase]) cookies[u.login] = await t.login(u);
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
const post = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
const put = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'PUT', url, cookie: as(u), payload: payload as Record<string, unknown> });
const get = (u: DemoUser, url: string) => t.request({ method: 'GET', url, cookie: as(u) });
const vendor = async (id: number, u: DemoUser = owner) => (await get(u, `/vendors/${id}`)).json().vendor;

let millsId: number;
let roadwaysId: number;

describe('Vendors — saving (V01, V03, V04, V05, V10, V11)', () => {
  it('V03 — Name, type, GSTIN (or Unregistered) and state are required, each refused in plain words', async () => {
    const res = await post(purchase, '/vendors', { legalName: '', typeIds: [], gstin: '' });
    expect(res.statusCode).toBe(400);
    const f = res.json().fields;
    expect(f.legalName).toMatch(/Enter the vendor’s name/);
    expect(f.types).toMatch(/Tick at least one vendor type/);
    expect(f.gstin).toMatch(/Enter the GSTIN, or tick Unregistered/);
    const unreg = await post(purchase, '/vendors', { ...vendorBody('DEMO Broker', null, ['broker']), stateCode: '' });
    expect(unreg.json().fields.stateCode).toBe('Choose the state.');
    const bad = await post(purchase, '/vendors', vendorBody('DEMO Mills', badCheckDigit(MILLS_GJ)));
    expect(bad.json().fields.gstin).toMatch(/check digit wrong/);
  });

  it('V01 — Vendor codes are automatic; state and PAN come from the GSTIN', async () => {
    const res = await post(purchase, '/vendors', vendorBody('DEMO Gujarat Steel Mills Pvt Ltd', MILLS_GJ));
    expect(res.statusCode).toBe(201);
    millsId = res.json().id;
    expect(res.json().code).toMatch(/^V-\d{5}$/);
    const v = await vendor(millsId);
    expect(v).toMatchObject({ stateCode: '24', stateName: 'Gujarat', pan: 'AAECM9101A', creditDays: 30 });
  });

  it('V04 — The same GSTIN is refused; the same PAN with another GSTIN is allowed and linked', async () => {
    const dup = await post(purchase, '/vendors', vendorBody('DEMO Other', MILLS_GJ));
    expect(dup.json().fields.gstin).toMatch(/already belongs to DEMO Gujarat Steel Mills Pvt Ltd/);
    const branch = await post(purchase, '/vendors', vendorBody('DEMO Gujarat Steel Mills Pvt Ltd (Mumbai)', MILLS_MH));
    expect(branch.statusCode).toBe(201);
    expect((await vendor(millsId)).linked).toEqual([expect.objectContaining({ gstin: MILLS_MH, stateName: 'Maharashtra' })]);
  });

  it('V04 — A similar name shows a warning (never a refusal)', async () => {
    const res = await get(purchase, `/vendors/check?name=${encodeURIComponent('DEMO Gujarat Steel Mill')}`);
    expect(res.json().similar.map((s: { legalName: string }) => s.legalName)).toContain('DEMO Gujarat Steel Mills Pvt Ltd');
  });

  it('V05 — A vendor may have more than one type; an unknown type is refused', async () => {
    const res = await post(purchase, '/vendors', vendorBody('DEMO Precision Machining Works', gstin('27', 'AAFFM9102B'), ['machining', 'grinding']));
    expect(res.statusCode).toBe(201);
    // Machining and grinding are one type since 25 Oct 2026: "Machining & Grinding".
    expect((await vendor(res.json().id)).types).toEqual(['Machining & Grinding']);
    const two = await post(purchase, '/vendors', vendorBody('DEMO Mill And Broker', gstin('27', 'AAFFM9111B'), ['broker', 'supplier']));
    expect((await vendor(two.json().id)).types).toEqual(['Supplier', 'Broker']);
    const bad = await post(purchase, '/vendors', { ...vendorBody('DEMO Painter', gstin('27', 'AAFFP9104D')), typeIds: [999999] });
    expect(bad.json().fields.types).toMatch(/Choose the vendor type from the list/);
  });

  it('2A2-MSME / V11 — MSME is information only (owner, 25 Oct 2026): Udyam, size and activity together; no days agreed in writing, no 15/45-day rule', async () => {
    const partial = await post(purchase, '/vendors', vendorBody('DEMO Heat Treat Industries', HEAT, ['heat_treatment'], { msmeUdyam: 'UDYAM-MH-26-0000001' }));
    expect(partial.json().fields.msmeUdyam).toMatch(/fill all three/);
    // "Days agreed in writing" is gone: a value sent anyway is neither checked nor kept.
    const micro = await post(purchase, '/vendors', vendorBody('DEMO Heat Treat Industries', HEAT, ['heat_treatment'], { msmeUdyam: 'UDYAM-MH-26-0000001', msmeSize: 'micro', msmeActivity: 'manufacturing', msmeAgreedDays: 60 }));
    expect(micro.statusCode).toBe(201);
    const v = await vendor(micro.json().id);
    expect(v).toMatchObject({ msmeUdyam: 'UDYAM-MH-26-0000001', msmeSize: 'micro', msmeActivity: 'manufacturing' });
    expect(v).not.toHaveProperty('msmeProtected');
    expect(v).not.toHaveProperty('msmeAgreedDays');
    const trader = await post(purchase, '/vendors', vendorBody('DEMO Steel Traders', gstin('27', 'AAFFT9106F'), ['supplier'], { msmeUdyam: 'UDYAM-MH-26-0000002', msmeSize: 'micro', msmeActivity: 'trading' }));
    expect(trader.statusCode).toBe(201);
  });

  it('V10 — Vendors have no credit limit', async () => {
    const v = await vendor(millsId);
    expect(v).not.toHaveProperty('creditLimit');
  });

  it('V07 — The vendor’s credit days are kept for the due date (0 to 365)', async () => {
    const bad = await post(purchase, '/vendors', vendorBody('DEMO Late Payer', gstin('27', 'AAFFL9108H'), ['supplier'], { creditDays: 400 }));
    expect(bad.json().fields.creditDays).toMatch(/0 to 365/);
  });
});

describe('Vendors — status and holds (V06, V09)', () => {
  it('V06 — Blocking needs a reason; a blocked vendor is greyed in the list and not offered on documents', async () => {
    expect((await post(purchase, `/vendors/${millsId}/status`, { status: 'blocked', reason: '' })).statusCode).toBe(400);
    expect((await post(purchase, `/vendors/${millsId}/status`, { status: 'blocked', reason: 'quality complaint' })).statusCode).toBe(200);
    expect((await get(purchase, '/vendors?q=Gujarat')).json().vendors.find((v: { id: number }) => v.id === millsId).status).toBe('blocked');
    expect((await get(purchase, '/vendors?q=Gujarat&forPicker=true')).json().vendors.map((v: { id: number }) => v.id)).not.toContain(millsId);
  });

  it('V06 — Making a vendor active again is a request approved by an Owner or the Accounts head, never the person who asked', async () => {
    const ask = await post(purchase, `/vendors/${millsId}/status`, { status: 'active', reason: 'complaint resolved' });
    expect(ask.statusCode).toBe(202);
    expect((await vendor(millsId)).status).toBe('blocked');
    expect((await vendor(millsId)).requests[0]).toMatchObject({ kind: 'reactivate', status: 'pending', requestedBy: 'DEMO Purchase' });
    expect((await post(purchase, `/vendors/${millsId}/status`, { status: 'active', reason: 'again' })).statusCode).toBe(409);
    expect((await post(purchase, `/vendor-requests/${ask.json().requestId}/approve`, { version: await t.version('change_request', ask.json().requestId) })).statusCode).toBe(403);
    expect((await get(head, '/approvals')).json().vendorRequests.map((r: { id: number }) => r.id)).toContain(ask.json().requestId);
    expect((await post(head, `/vendor-requests/${ask.json().requestId}/approve`, { note: 'checked', version: await t.version('change_request', ask.json().requestId) })).statusCode).toBe(200);
    expect((await vendor(millsId)).status).toBe('active');
    // The Accounts head's own request goes to someone else; an Owner's own change applies at once.
    await post(head, `/vendors/${millsId}/status`, { status: 'inactive', reason: 'pause' });
    const own = await post(head, `/vendors/${millsId}/status`, { status: 'active', reason: 'resume' });
    expect(own.statusCode).toBe(202);
    expect((await post(head, `/vendor-requests/${own.json().requestId}/approve`, { version: await t.version('change_request', own.json().requestId) })).json().error).toMatch(/cannot approve your own/);
    expect((await post(owner, `/vendor-requests/${own.json().requestId}/reject`, { note: 'keep paused', version: await t.version('change_request', own.json().requestId) })).statusCode).toBe(200);
    expect((await post(owner, `/vendors/${millsId}/status`, { status: 'active', reason: 'Owner decision' })).statusCode).toBe(200);
    expect((await vendor(millsId)).status).toBe('active');
  });

  it('V09 — Purchase hold and payment hold, each with a reason', async () => {
    expect((await post(purchase, `/vendors/${millsId}/hold`, { hold: 'purchase', on: true, reason: '' })).statusCode).toBe(400);
    expect((await post(purchase, `/vendors/${millsId}/hold`, { hold: 'purchase', on: true, reason: 'rates under review' })).statusCode).toBe(200);
    expect((await post(purchase, `/vendors/${millsId}/hold`, { hold: 'payment', on: true, reason: 'short supply dispute' })).statusCode).toBe(200);
    expect(await vendor(millsId)).toMatchObject({ purchaseHold: true, purchaseHoldReason: 'rates under review', paymentHold: true, paymentHoldReason: 'short supply dispute' });
    expect((await post(purchase, `/vendors/${millsId}/hold`, { hold: 'payment', on: false, reason: 'settled' })).statusCode).toBe(200);
    expect((await vendor(millsId)).paymentHold).toBe(false);
  });
});

describe('Vendors — bank accounts (V08)', () => {
  let accountId: number;
  it('V08 — A new account is pending; lists show only the last 4 digits', async () => {
    const res = await post(purchase, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujarat Steel Mills', accountNumber: '000123456789', ifsc: 'hdfc0001234' });
    expect(res.statusCode).toBe(201);
    accountId = res.json().id;
    const v = await vendor(millsId, purchase);
    expect(v.bankAccounts[0]).toMatchObject({ status: 'pending', accountNumber: '•••• 6789', ifsc: 'HDFC0001234' });
    expect(v.bankPending).toBe(1);
    const bad = await post(purchase, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'x', accountNumber: '12', ifsc: 'HDFC1234' });
    expect(bad.json().fields).toMatchObject({ accountNumber: expect.stringMatching(/9 to 18 digits/), ifsc: expect.stringMatching(/11 characters/) });
  });

  it('V08 — Sales and Purchase cannot approve a bank account', async () => {
    expect((await post(sales, `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(403);
    expect((await post(purchase, `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(403);
  });

  it('V08 — Only Owners approve bank accounts (24 Oct 2026); the Accounts head cannot and does not see them waiting', async () => {
    expect((await post(head, `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(403);
    expect((await get(head, '/approvals')).json().bankAccounts).toBeUndefined();
  });

  it('V08 — The approving Owner sees the full number to check it; an Owner who entered an account cannot approve it — another Owner does', async () => {
    const approvals = (await get(owner, '/approvals')).json().bankAccounts;
    expect(approvals.find((b: { id: number }) => b.id === accountId).accountNumber).toBe('000123456789');
    const own = await post(owner, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujarat Steel Mills', accountNumber: '000987654321', ifsc: 'ICIC0000999' });
    const refused = await post(owner, `/bank-accounts/${own.json().id}/approve`, { version: await t.version('bank_account', own.json().id) });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatch(/cannot approve your own/);
    expect((await post(owner2, `/bank-accounts/${own.json().id}/reject`, { note: '', version: await t.version('bank_account', own.json().id) })).statusCode).toBe(400);
    expect((await post(owner2, `/bank-accounts/${own.json().id}/reject`, { note: 'cheque does not match', version: await t.version('bank_account', own.json().id) })).statusCode).toBe(200);
  });

  it('V08 — A rejected account is entered again with the holder’s name corrected: a new record, pending a fresh Owner approval; the rejected one stays in the history', async () => {
    const again = await post(purchase, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujarat Steel Mills Pvt Ltd', accountNumber: '000987654321', ifsc: 'ICIC0000999' });
    expect(again.statusCode).toBe(201);
    expect(again.json().status).toBe('pending');
    const twice = await post(purchase, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujarat Steel Mills Pvt Ltd', accountNumber: '000987654321', ifsc: 'ICIC0000999' });
    expect(twice.json().fields.accountNumber).toMatch(/already recorded for this vendor \(waiting for approval\)/);
    const same = (await vendor(millsId)).bankAccounts.filter((b: { accountNumber: string }) => b.accountNumber.endsWith('4321'));
    expect(same.map((b: { status: string }) => b.status).sort()).toEqual(['pending', 'rejected']);
    // …approved by an Owner under the usual V08 rules; then it cannot be entered a third time while approved.
    expect((await post(head, `/bank-accounts/${again.json().id}/approve`, { version: await t.version('bank_account', again.json().id) })).statusCode).toBe(403);
    expect((await post(owner, `/bank-accounts/${again.json().id}/approve`, { version: await t.version('bank_account', again.json().id) })).statusCode).toBe(200);
    const third = await post(purchase, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujarat Steel Mills Pvt Ltd', accountNumber: '000987654321', ifsc: 'ICIC0000999' });
    expect(third.json().fields.accountNumber).toMatch(/already recorded for this vendor \(approved\)/);
    const after = (await vendor(millsId)).bankAccounts.filter((b: { accountNumber: string }) => b.accountNumber.endsWith('4321'));
    expect(after.map((b: { status: string; accountName: string }) => `${b.status}:${b.accountName}`).sort()).toEqual(['approved:DEMO Gujarat Steel Mills Pvt Ltd', 'rejected:DEMO Gujarat Steel Mills']);
    // The history shows both entries: the rejected one unchanged, and the new one.
    const history = (await get(head, `/vendors/${millsId}/history`)).json().entries as { tableName: string; recordId: string; action: string; changes: Record<string, { new?: string }> }[];
    const ids = new Set(after.map((b: { id: number }) => String(b.id)));
    const bankEntries = history.filter((e) => e.tableName === 'vendor_bank_account' && ids.has(e.recordId));
    expect(new Set(bankEntries.map((e) => e.recordId)).size).toBe(2);
    expect(bankEntries.filter((e) => e.action === 'insert')).toHaveLength(2);
    expect(JSON.stringify(bankEntries)).not.toContain('000987654321');
    expect((await post(purchase, `/bank-accounts/${again.json().id}/retire`, { reason: 'DEMO: test account no longer used' })).statusCode).toBe(200);
  });

  it('V08 — A resubmitted account an Owner entered is approved by another Owner, never by that Owner', async () => {
    const first = await post(owner2, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujrat Steel Mills', accountNumber: '000444555666', ifsc: 'SBIN0000444' });
    expect((await post(owner, `/bank-accounts/${first.json().id}/reject`, { note: 'name misspelt', version: await t.version('bank_account', first.json().id) })).statusCode).toBe(200);
    const again = await post(owner2, `/vendors/${millsId}/bank-accounts`, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Gujarat Steel Mills', accountNumber: '000444555666', ifsc: 'SBIN0000444' });
    expect(again.statusCode).toBe(201);
    expect((await post(owner2, `/bank-accounts/${again.json().id}/approve`, { version: await t.version('bank_account', again.json().id) })).statusCode).toBe(403);
    expect((await post(owner, `/bank-accounts/${again.json().id}/approve`, { version: await t.version('bank_account', again.json().id) })).statusCode).toBe(200);
    expect((await post(purchase, `/bank-accounts/${again.json().id}/retire`, { reason: 'DEMO: test account no longer used' })).statusCode).toBe(200);
  });

  it('V08 — An Owner approves; the list shows the approved account’s last 4 digits; it can be retired with a reason', async () => {
    expect((await post(owner, `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(200);
    expect((await post(owner, `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(409);
    const row = (await get(sales, '/vendors?q=Gujarat')).json().vendors.find((v: { id: number }) => v.id === millsId);
    expect(row.bankAccount).toBe('•••• 6789');
    expect(JSON.stringify((await get(sales, '/vendors?q=Gujarat')).json())).not.toContain('000123456789');
    expect((await post(purchase, `/bank-accounts/${accountId}/retire`, { reason: '' })).statusCode).toBe(400);
    expect((await post(purchase, `/bank-accounts/${accountId}/retire`, { reason: 'vendor closed this account' })).statusCode).toBe(200);
    expect((await vendor(millsId)).bankAccounts.find((b: { id: number }) => b.id === accountId).status).toBe('retired');
  });

  it('V08 — The history, the activity log and its Excel export never show a full account number', async () => {
    const hres = await get(head, `/vendors/${millsId}/history`);
    expect(hres.statusCode).toBe(200);
    const entries = hres.json().entries;
    expect(entries.some((e: { tableName: string }) => e.tableName === 'vendor_bank_account')).toBe(true);
    expect(JSON.stringify(entries)).not.toContain('000123456789');
    // …nor the activity log screen and its exports.
    const log = await get(head, '/activity-log?table=vendor_bank_account');
    expect(log.statusCode).toBe(200);
    expect(log.body).toContain('•••• 6789');
    expect(log.body).not.toContain('000123456789');
    const exp = await get(head, '/activity-log/export.xlsx?table=vendor_bank_account');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exp.rawPayload as unknown as ArrayBuffer);
    const cells: string[] = [];
    wb.worksheets[0]!.eachRow((r) => r.eachCell((c) => void cells.push(String(c.value))));
    expect(cells.join(' ')).toContain('•••• 6789');
    expect(cells.join(' ')).not.toContain('000123456789');
  });
});

describe('Transporters and freight contracts (T01–T06)', () => {
  it('T01 — Transporters are vendors with the transporter type, shown as one list', async () => {
    const res = await post(purchase, '/vendors', vendorBody('DEMO Roadways', ROADWAYS, ['transporter']));
    expect(res.statusCode).toBe(201);
    roadwaysId = res.json().id;
    const list = (await get(purchase, '/vendors?type=transporter')).json().vendors;
    expect(list.map((v: { id: number }) => v.id)).toEqual([roadwaysId]);
  });

  it('T02 — A transporter’s code is automatic and its GSTIN is checked; duplicates refused', async () => {
    expect((await vendor(roadwaysId)).code).toMatch(/^V-\d{5}$/);
    const dup = await post(purchase, '/vendors', vendorBody('DEMO Roadways Again', ROADWAYS, ['transporter']));
    expect(dup.json().fields.gstin).toMatch(/already belongs to DEMO Roadways/);
  });

  it('2A2-T03 — Insurance and permit dates are removed (owner, 25 Oct 2026): no paper warnings; a transporter is always offered', async () => {
    const row = (await get(purchase, '/vendors?type=transporter')).json().vendors[0];
    expect(row).not.toHaveProperty('paperWarnings');
    expect(row).not.toHaveProperty('insuranceValidTo');
    expect((await get(purchase, '/vendors?type=transporter&forPicker=true')).json().vendors.map((v: { id: number }) => v.id)).toContain(roadwaysId);
  });

  let contractId: number;
  it('T05 — A freight rate contract has a route, a rate basis and dates; only for transporters', async () => {
    const notTransporter = await post(purchase, `/vendors/${millsId}/freight-contracts`, { fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.5', effectiveFrom: '2026-04-01' });
    expect(notTransporter.statusCode).toBe(409);
    const bad = await post(purchase, `/vendors/${roadwaysId}/freight-contracts`, { fromCity: '', toCity: 'Pune', rateBasis: 'per_box', rate: '0', effectiveFrom: '2026-04-01', effectiveTo: '2026-03-01' });
    expect(Object.keys(bad.json().fields).sort()).toEqual(['effectiveTo', 'fromCity', 'rate', 'rateBasis']);
    const ok = await post(purchase, `/vendors/${roadwaysId}/freight-contracts`, { fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.5', minimumCharge: '1500', effectiveFrom: '2026-04-01', effectiveTo: '2027-03-31' });
    expect(ok.statusCode).toBe(201);
    contractId = ok.json().id;
    // T05: rupees are exact decimals — 3 decimals or a rate above the column's size is refused at the form, never by the database.
    for (const rate of ['2.555', '0', '10000000000.00']) {
      const refused = await post(purchase, `/vendors/${roadwaysId}/freight-contracts`, { fromCity: 'Thane', toCity: 'Nashik', rateBasis: 'per_kg', rate, effectiveFrom: '2026-04-01' });
      expect(refused.json().fields.rate).toMatch(rate === '2.555' ? /^Rate 2\.555 has more than 2 decimals — round it to 2\.56\.$/ : /rupees, above 0, with at most 2 decimals/);
    }
    expect((await vendor(roadwaysId)).freightContracts[0]).toMatchObject({ fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.50', minimumCharge: '1500.00', effectiveFrom: '2026-04-01', effectiveTo: '2027-03-31', status: 'draft' });
  });

  it('T06 — Overlapping dates for the same route are refused; the next period may start the day after', async () => {
    const overlap = await post(purchase, `/vendors/${roadwaysId}/freight-contracts`, { fromCity: 'mumbai', toCity: 'PUNE', rateBasis: 'per_kg', rate: '2.8', effectiveFrom: '2027-03-01' });
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json().error).toMatch(/covers some of the same dates/);
    const next = await post(purchase, `/vendors/${roadwaysId}/freight-contracts`, { fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.8', effectiveFrom: '2027-04-01' });
    expect(next.statusCode).toBe(201);
  });

  it('T06 — Only an Owner finalizes; a finalized contract can be changed only after an Owner reopens it', async () => {
    expect((await post(head, `/freight-contracts/${contractId}/finalize`, { version: await t.version('freight_contract', contractId) })).statusCode).toBe(403);
    expect((await post(owner, `/freight-contracts/${contractId}/finalize`, { version: await t.version('freight_contract', contractId) })).statusCode).toBe(200);
    const change = { fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.6', effectiveFrom: '2026-04-01', effectiveTo: '2027-03-31' };
    const refused = await put(purchase, `/freight-contracts/${contractId}`, change);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/finalized/);
    expect((await post(purchase, `/freight-contracts/${contractId}/reopen`, { reason: 'diesel price', version: await t.version('freight_contract', contractId) })).statusCode).toBe(403);
    expect((await post(owner, `/freight-contracts/${contractId}/reopen`, { reason: 'diesel price', version: await t.version('freight_contract', contractId) })).statusCode).toBe(200);
    expect((await put(purchase, `/freight-contracts/${contractId}`, change)).statusCode).toBe(200);
    expect((await vendor(roadwaysId)).freightContracts.find((c: { id: number }) => c.id === contractId).rate).toBe('2.60');
  });
});

describe('Vendors — editing and permissions', () => {
  it('V04 — Editing keeps the GSTIN: it cannot be changed', async () => {
    const res = await put(purchase, `/vendors/${millsId}`, { ...vendorBody('DEMO Gujarat Steel Mills Pvt Ltd', MILLS_MH), creditDays: 45 });
    expect(res.statusCode).toBe(200);
    expect(await vendor(millsId)).toMatchObject({ gstin: MILLS_GJ, creditDays: 45 });
  });

  it('Permissions — Sales may add a vendor (owner’s table) but Stores cannot; nobody without vendor.view sees vendors', async () => {
    const stores = await t.createUser({ fullName: 'DEMO Stores', email: null, username: 'stores1', roles: ['stores_dispatch'] });
    const cutting = await t.createUser({ fullName: 'DEMO Cutting', email: null, username: 'cutting1', roles: ['cutting_operator'] });
    const sc = await t.login(stores);
    const cc = await t.login(cutting);
    expect((await t.request({ method: 'POST', url: '/vendors', cookie: sc, payload: vendorBody('DEMO S', gstin('27', 'AAFFS9109J')) })).statusCode).toBe(403);
    expect((await t.request({ method: 'GET', url: '/vendors', cookie: cc })).statusCode).toBe(403);
    expect((await post(sales, '/vendors', vendorBody('DEMO Sales Added', gstin('27', 'AAFFS9110K')))).statusCode).toBe(201);
  });
});
