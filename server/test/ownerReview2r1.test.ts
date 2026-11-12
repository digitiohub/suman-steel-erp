// Step 2r1 — owner review changes, batch 1: contacts, plants and addresses added on the create and edit forms in one
// save; contact purposes (Invoice & DC, Outstanding & Ledger) with soft warnings; bank accounts on the vendor form,
// still approved only by an Owner (V08); the import's new columns, with the same rules as the forms.
// Every test is named 2R1-… after the owner's note it proves. Demo data only.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { gstin, plant, typeId } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let owner2: DemoUser;
let head: DemoUser;
let sales: DemoUser;
let purchase: DemoUser;
const cookies: Record<string, string> = {};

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

const send = (u: DemoUser, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[u.login], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const count = async (sql: string, params: unknown[] = []) => (await t.pool.query<{ n: number }>(sql, params)).rows[0]!.n;

const contact = (name: string, mobile: string, extra: Record<string, unknown> = {}) => ({ name, mobile, ...extra });

function customer(name: string, g: string | null, plants: unknown[]) {
  return { legalName: name, unregistered: g === null, gstin: g, stateCode: g ? null : '27', plants };
}
function plantWith(name: string, contacts: unknown[], extra: Record<string, unknown> = {}) {
  const p = plant(name, extra) as Record<string, unknown>;
  delete p.contact;
  return { ...p, contacts };
}

describe('2R1 — Customers: plants, contacts and addresses in one save', () => {
  let customerId: number;

  it('2R1-1 — Create a customer with 2 plants, 3 contacts and an extra address in ONE save: everything is stored together', async () => {
    const res = await send(sales, 'POST', '/customers', customer('DEMO Twin Plant Dies', gstin('27', 'AAACT2001T'), [
      plantWith('DEMO Twin Plant Dies — Bhosari', [
        contact('DEMO Anil', '9000000021', { forInvoice: true }),
        contact('DEMO Meena', '9000000022', { forOutstanding: true }),
      ], { addresses: [{ kind: 'delivery', address: { line1: 'Gate 2, Plot T-21', city: 'Pune', pincode: '411026' } }] }),
      plantWith('DEMO Twin Plant Dies — Chakan', [contact('DEMO Ravi', '9000000023', { forInvoice: true, forOutstanding: true })], { billing: { line1: 'Plot 9, MIDC', line2: '', city: 'Chakan', pincode: '410501' } }),
    ]));
    expect(res.statusCode, res.body).toBe(201);
    customerId = res.json().id;
    const d = (await send(sales, 'GET', `/customers/${customerId}`)).json().customer;
    expect(d.plants).toHaveLength(2);
    expect(d.plants[0].contacts.map((c: { name: string; forInvoice: boolean; forOutstanding: boolean; isPrimary: boolean }) => [c.name, c.forInvoice, c.forOutstanding, c.isPrimary])).toEqual([
      ['DEMO Anil', true, false, true],
      ['DEMO Meena', false, true, false],
    ]);
    expect(d.plants[0].addresses.filter((a: { kind: string }) => a.kind === 'delivery')).toHaveLength(2);
    expect(d.purposeWarnings).toEqual([]);
  });

  it('2R1-2 — One wrong row stops the whole save: nothing is stored, and the message names the plant, the contact and the field', async () => {
    const before = await count('SELECT count(*)::int AS n FROM erp.customer');
    const contactsBefore = await count('SELECT count(*)::int AS n FROM erp.contact');
    const res = await send(sales, 'POST', '/customers', customer('DEMO Half Saved Moulds', gstin('27', 'AAACH2002H'), [
      plantWith('DEMO Half Saved — Main', [contact('DEMO One', '9000000031')]),
      plantWith('DEMO Half Saved — Second', [contact('DEMO Two', '9000000032'), contact('DEMO Three', '12345')], { billing: { line1: 'Plot 3', line2: '', city: 'Nashik', pincode: '422010' } }),
    ]));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields['plants.1.contacts.1.mobile']).toMatch(/10 digits/);
    expect(res.json().error).toMatch(/Plant 2 › contact 2 › mobile: A mobile number has 10 digits/);
    expect(await count('SELECT count(*)::int AS n FROM erp.customer')).toBe(before);
    expect(await count('SELECT count(*)::int AS n FROM erp.contact')).toBe(contactsBefore);
  });

  it('2R1-3 — Rollback inside the transaction: a row the database refuses undoes the rows saved before it, and names the row', async () => {
    // A second "main" contact on a plant can only come from the database (contact_primary_site_uq): forced here by
    // a trigger for this test only, so the refusal happens after the customer and its first plant were written.
    await t.pool.query(`CREATE FUNCTION erp.test_refuse_contact() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.name = 'DEMO Refused by the database' THEN RAISE EXCEPTION 'DEMO refused for the test' USING ERRCODE = 'restrict_violation'; END IF; RETURN NEW; END $$`);
    await t.pool.query('CREATE TRIGGER test_refuse_contact BEFORE INSERT ON erp.contact FOR EACH ROW EXECUTE FUNCTION erp.test_refuse_contact()');
    try {
      const before = await count('SELECT count(*)::int AS n FROM erp.customer_site');
      const res = await send(sales, 'POST', '/customers', customer('DEMO Rolled Back Tools', gstin('27', 'AAACR2003R'), [
        plantWith('DEMO Rolled Back — Main', [contact('DEMO Fine', '9000000041')]),
        plantWith('DEMO Rolled Back — Second', [contact('DEMO Fine Too', '9000000042'), contact('DEMO Refused by the database', '9000000043')], { billing: { line1: 'Plot 4', line2: '', city: 'Satara', pincode: '415001' } }),
      ]));
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('Plant 2, contact 2: DEMO refused for the test Nothing was saved.');
      expect(await count('SELECT count(*)::int AS n FROM erp.customer_site')).toBe(before);
      expect(await count(`SELECT count(*)::int AS n FROM erp.customer WHERE legal_name = 'DEMO Rolled Back Tools'`)).toBe(0);
    } finally {
      await t.pool.query('DROP TRIGGER test_refuse_contact ON erp.contact');
      await t.pool.query('DROP FUNCTION erp.test_refuse_contact()');
    }
  });

  it('2R1-4 — The edit form: change a contact’s ticks, add a contact and an address to an existing plant, and add a new plant — one save', async () => {
    const d = (await send(sales, 'GET', `/customers/${customerId}`)).json().customer;
    const [bhosari, chakan] = d.plants;
    const res = await send(sales, 'PUT', `/customers/${customerId}`, {
      legalName: d.legalName,
      plants: [
        { id: bhosari.id, contacts: [{ ...bhosari.contacts[1], forInvoice: true, whatsappSameAsMobile: true }, contact('DEMO New Buyer', '9000000024')], addresses: [{ kind: 'billing', address: { line1: 'Accounts office, Plot T-22', city: 'Pune', pincode: '411026' } }] },
        { id: chakan.id, contacts: [] },
        plantWith('DEMO Twin Plant Dies — Talegaon', [contact('DEMO Sunil', '9000000025', { forInvoice: true })], { billing: { line1: 'Plot 77', line2: '', city: 'Talegaon', pincode: '410507' } }),
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    const after = (await send(sales, 'GET', `/customers/${customerId}`)).json().customer;
    expect(after.plants).toHaveLength(3);
    expect(after.plants[0].contacts.map((c: { name: string; forInvoice: boolean }) => `${c.name}:${c.forInvoice}`)).toEqual(['DEMO Anil:true', 'DEMO Meena:true', 'DEMO New Buyer:false']);
    expect(after.plants[0].addresses.filter((a: { kind: string }) => a.kind === 'billing')).toHaveLength(2);
    expect(after.plants[2]).toMatchObject({ siteNo: 3, plantName: 'DEMO Twin Plant Dies — Talegaon' });
  });

  it('2R1-5 — Contact purposes: soft warnings (never a block) for a plant with no Invoice & DC contact and a customer with no Outstanding & Ledger contact', async () => {
    const res = await send(sales, 'POST', '/customers', customer('DEMO No Ticks Engineering', gstin('27', 'AAACN2004N'), [plantWith('DEMO No Ticks — Main', [contact('DEMO Plain', '9000000051')])]));
    expect(res.statusCode, res.body).toBe(201);
    const d = (await send(sales, 'GET', `/customers/${res.json().id}`)).json().customer;
    expect(d.purposeWarnings).toEqual(['DEMO No Ticks — Main: no contact is ticked for Invoice & DC.', 'No contact of this customer is ticked for Outstanding & Ledger.']);
  });

  it('2R1-6 — A vendor’s contact never carries the customer purposes (server and database)', async () => {
    const res = await send(purchase, 'POST', '/vendors', { legalName: 'DEMO Ticked Vendor', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27', contacts: [contact('DEMO Desk', '9000000061', { forInvoice: true })] });
    expect(res.statusCode).toBe(400);
    expect(res.json().fields['contacts.0.forInvoice']).toMatch(/Only a customer’s contact/);
  });
});

describe('2R1 — Vendors: contacts and bank accounts on the form, approval unchanged (V08)', () => {
  let vendorId: number;
  let accountId: number;

  it('2R1-7 — Create a vendor with 2 contacts and a bank account in one save: the account is “Pending Owner approval” and the vendor is usable meanwhile', async () => {
    const res = await send(purchase, 'POST', '/vendors', {
      legalName: 'DEMO Banked Steel Mills',
      typeIds: [typeId('Supplier')],
      gstin: gstin('27', 'AAACB2005B'),
      creditDays: 30,
      address: { line1: 'Plot 5, MIDC', city: 'Taloja', pincode: '410208' },
      contacts: [contact('DEMO Sales Desk', '9000000071'), contact('DEMO Accounts Desk', '9000000072', { email: 'accounts@example.test' })],
      bankAccounts: [{ bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Banked Steel Mills', accountNumber: '50100012345678', accountNumberConfirm: '50100012345678', ifsc: 'HDFC0001234' }],
    });
    expect(res.statusCode, res.body).toBe(201);
    vendorId = res.json().id;
    const v = (await send(purchase, 'GET', `/vendors/${vendorId}`)).json().vendor;
    expect(v.contacts.map((c: { name: string; isPrimary: boolean }) => `${c.name}:${c.isPrimary}`)).toEqual(['DEMO Sales Desk:true', 'DEMO Accounts Desk:false']);
    expect(v.bankAccounts).toHaveLength(1);
    // Owner, 13 Nov 2026: a pending account is never the default; it becomes the default when an Owner approves it.
    expect(v.bankAccounts[0]).toMatchObject({ status: 'pending', isDefault: false, requestedBy: 'DEMO Purchase' });
    accountId = v.bankAccounts[0].id;
    expect(v.status).toBe('active');
  });

  it('2R1-8 — The account number typed twice must match; a wrong IFSC names the bank-account row and field; nothing is saved', async () => {
    const before = await count('SELECT count(*)::int AS n FROM erp.vendor');
    const res = await send(purchase, 'POST', '/vendors', {
      legalName: 'DEMO Typo Traders', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27',
      bankAccounts: [{ bankName: 'DEMO Bank', branch: 'X', accountName: 'DEMO Typo', accountNumber: '123456789012', accountNumberConfirm: '123456789021', ifsc: 'HDFC1234' }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().fields['bankAccounts.0.ifsc']).toMatch(/11 characters/);
    expect(res.json().error).toMatch(/Bank account 1 › IFSC/);
    expect(await count('SELECT count(*)::int AS n FROM erp.vendor')).toBe(before);
    const mismatch = await send(purchase, 'POST', '/vendors', {
      legalName: 'DEMO Typo Traders', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27',
      bankAccounts: [{ bankName: 'DEMO Bank', branch: 'X', accountName: 'DEMO Typo', accountNumber: '123456789012', accountNumberConfirm: '123456789021', ifsc: 'HDFC0001234' }],
    });
    expect(mismatch.json().fields['bankAccounts.0.accountNumberConfirm']).toMatch(/does not match/);
  });

  it('2R1-9 — The bank account from the vendor form lands in Approvals as pending, for Owners only', async () => {
    const owners = (await send(owner, 'GET', '/approvals')).json();
    expect(owners.bankAccounts.map((b: { id: number }) => b.id)).toContain(accountId);
    expect((await send(head, 'GET', '/approvals')).json().bankAccounts).toBeUndefined();
  });

  it('2R1-10 — Payment use is blocked while the account is pending', async () => {
    expect((await t.pool.query('SELECT erp.bank_account_usable_for_payment($1) AS ok', [accountId])).rows[0].ok).toBe(false);
  });

  it('2R1-11 — The different-Owner rule still holds: an Owner who entered an account from the vendor form cannot approve it; another Owner can', async () => {
    const res = await send(owner, 'PUT', `/vendors/${vendorId}`, {
      legalName: 'DEMO Banked Steel Mills', typeIds: [typeId('Supplier')], creditDays: 30,
      bankAccounts: [{ id: accountId, isDefault: false }, { bankName: 'DEMO Bank Two', branch: 'DEMO Branch', accountName: 'DEMO Banked Steel Mills', accountNumber: '600011112222', accountNumberConfirm: '600011112222', ifsc: 'ICIC0001234' }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const second = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts.find((b: { ifsc: string }) => b.ifsc === 'ICIC0001234');
    expect(second).toMatchObject({ status: 'pending', isDefault: false });
    const self = await send(owner, 'POST', `/bank-accounts/${second.id}/approve`, { version: await t.version('bank_account', second.id) });
    expect(self.statusCode).toBe(403);
    expect((await send(purchase, 'POST', `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(403);
    expect((await send(owner, 'POST', `/bank-accounts/${accountId}/approve`, { version: await t.version('bank_account', accountId) })).statusCode).toBe(200);
    expect((await send(owner2, 'POST', `/bank-accounts/${second.id}/approve`, { version: await t.version('bank_account', second.id) })).statusCode).toBe(200);
    // The first account approved became the default (the vendor had none); the second is approved but not the default.
    const both = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; isDefault: boolean }[];
    expect(both.find((b) => b.id === accountId)!.isDefault).toBe(true);
    expect(both.find((b) => b.id === second.id)!.isDefault).toBe(false);
    expect((await t.pool.query('SELECT erp.bank_account_usable_for_payment($1) AS ok', [accountId])).rows[0].ok).toBe(true);
  });

  it('2R1-12 — Changing an approved account’s number from the vendor form makes a NEW pending account that replaces it; the old one stays in use until an Owner approves', async () => {
    const res = await send(purchase, 'PUT', `/vendors/${vendorId}`, {
      legalName: 'DEMO Banked Steel Mills', typeIds: [typeId('Supplier')], creditDays: 30,
      bankAccounts: [{ replacesId: accountId, bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Banked Steel Mills', accountNumber: '50100099998888', accountNumberConfirm: '50100099998888', ifsc: 'HDFC0001234' }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const accounts = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; status: string; isDefault: boolean; replacesId: number | null }[];
    const fresh = accounts.find((b) => b.replacesId === accountId)!;
    expect(fresh).toMatchObject({ status: 'pending', isDefault: false });
    expect(accounts.find((b) => b.id === accountId)).toMatchObject({ status: 'approved', isDefault: true });
    expect((await send(owner2, 'POST', `/bank-accounts/${fresh.id}/approve`, { version: await t.version('bank_account', fresh.id) })).statusCode).toBe(200);
    const after = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; status: string; isDefault: boolean; retireReason: string | null }[];
    expect(after.find((b) => b.id === accountId)).toMatchObject({ status: 'retired', isDefault: false });
    expect(after.find((b) => b.id === accountId)!.retireReason).toMatch(/Replaced by the account ending 8888/);
    expect(after.find((b) => b.id === fresh.id)).toMatchObject({ status: 'approved', isDefault: true });
    const raw = await t.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'vendor_bank_account' AND record_id = $1::text AND action = 'update'`, [String(accountId)]);
    expect(raw.rows[0]!.n).toBeGreaterThan(0);
  });
});

describe('2R1 — Import: the new columns, with the same rules as the forms (parity)', () => {
  async function file(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(sheet);
    ws.addRow(headers);
    for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  }
  const C_HEADERS = ['Customer name', 'GSTIN', 'Address line 1', 'City', 'PIN code', 'Contact person', 'Mobile', 'Invoice & DC contact (Yes/No)', 'Outstanding & Ledger contact (Yes/No)', 'Credit days (or Advance)'];
  const row = (name: string, g: string, extra: Record<string, string> = {}) => ({ 'Customer name': name, GSTIN: g, 'Address line 1': 'Plot 1', City: 'Pune', 'PIN code': '411026', 'Contact person': 'DEMO Buyer', Mobile: '9000000081', 'Credit days (or Advance)': '30', ...extra });
  const check = async (kind: string, fileBase64: string) => (await send(head, 'POST', `/imports/${kind}/check`, { fileName: 'f.xlsx', fileBase64 })).json();

  it('2R1-13 — Customer import: the two Yes/No columns are read onto the contact; anything but Yes or No, or a tick without a contact person, is a problem row', async () => {
    const f = await file('Customers', C_HEADERS, [
      row('DEMO Import Ticks One', gstin('27', 'AAACI2006I'), { 'Invoice & DC contact (Yes/No)': 'Yes', 'Outstanding & Ledger contact (Yes/No)': 'No' }),
      row('DEMO Import Ticks Two', gstin('27', 'AAACJ2007J'), { 'Invoice & DC contact (Yes/No)': 'Maybe' }),
      row('DEMO Import Ticks Three', gstin('27', 'AAACK2008K'), { 'Contact person': '', Mobile: '', 'Outstanding & Ledger contact (Yes/No)': 'Yes' }),
    ]);
    const c = await check('customers', f);
    expect(c.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'problem', 'problem']);
    expect(c.rows[1].reasons[0]).toBe('Invoice & DC contact must be Yes or No, not “Maybe”.');
    expect(c.rows[2].reasons.join(' ')).toMatch(/ticked Yes for Invoice & DC or Outstanding & Ledger needs a name/);
    const commit = await send(head, 'POST', '/imports/customers/commit', { fileName: 'f.xlsx', fileBase64: f, checkToken: c.checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    const ct = await t.pool.query(`SELECT k.for_invoice_dc, k.for_outstanding FROM erp.contact k JOIN erp.customer_site s ON s.id = k.customer_site_id JOIN erp.customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Import Ticks One'`);
    expect(ct.rows).toEqual([{ for_invoice_dc: true, for_outstanding: false }]);
  });

  it('2R1-14 — The template has the new columns, explained', async () => {
    const res = await send(head, 'GET', '/imports/customers/template.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    const headers = (wb.worksheets[0]!.getRow(1).values as string[]).filter(Boolean);
    expect(headers).toEqual(expect.arrayContaining(['Invoice & DC contact (Yes/No)', 'Outstanding & Ledger contact (Yes/No)']));
    const vres = await send(head, 'GET', '/imports/vendors/template.xlsx');
    const vwb = new ExcelJS.Workbook();
    await vwb.xlsx.load(vres.rawPayload as unknown as ArrayBuffer);
    expect((vwb.worksheets[0]!.getRow(1).values as string[]).filter(Boolean)).toEqual(expect.arrayContaining(['Bank name', 'Bank branch', 'Name on the bank account', 'Bank account number', 'IFSC']));
  });

  const V_HEADERS = ['Vendor name', 'Types', 'GSTIN', 'Bank name', 'Bank branch', 'Name on the bank account', 'Bank account number', 'IFSC'];
  it('2R1-15 — Vendor import: an imported bank account is always “Pending Owner approval”; a wrong IFSC is a problem row with the form’s words; Undo removes it while it waits', async () => {
    const f = await file('Vendors', V_HEADERS, [
      { 'Vendor name': 'DEMO Imported Bank Mills', Types: 'Supplier', GSTIN: gstin('24', 'AAACM2009M'), 'Bank name': 'DEMO Bank', 'Bank branch': 'DEMO Branch', 'Name on the bank account': 'DEMO Imported Bank Mills', 'Bank account number': '700011112222', IFSC: 'SBIN0001234' },
      { 'Vendor name': 'DEMO Imported Bad IFSC', Types: 'Supplier', GSTIN: gstin('24', 'AAACN2010N'), 'Bank name': 'DEMO Bank', 'Bank branch': 'DEMO Branch', 'Name on the bank account': 'DEMO Bad', 'Bank account number': '700011113333', IFSC: 'SBIN1234' },
    ]);
    const c = await check('vendors', f);
    expect(c.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'problem']);
    expect(c.rows[1].reasons[0]).toMatch(/^Bank account: an IFSC has 11 characters/);
    const commit = await send(head, 'POST', '/imports/vendors/commit', { fileName: 'f.xlsx', fileBase64: f, checkToken: c.checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    const batch = commit.json().batchId as number;
    const acct = await t.pool.query(`SELECT b.status, b.is_default, b.import_batch_id, b.requested_by FROM erp.vendor_bank_account b JOIN erp.vendor v ON v.id = b.vendor_id WHERE v.legal_name = 'DEMO Imported Bank Mills'`);
    expect(acct.rows).toEqual([{ status: 'pending', is_default: false, import_batch_id: batch, requested_by: head.id }]);
    const undo = await send(owner, 'POST', `/import-batches/${batch}/undo`, { reason: 'DEMO wrong file', version: await t.version('import_batch', batch) });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(await count(`SELECT count(*)::int AS n FROM erp.vendor_bank_account WHERE account_number = '700011112222'`)).toBe(0);
  });

  it('2R1-16 — Once an imported account is approved, the import counts as used and is not undone', async () => {
    const f = await file('Vendors', V_HEADERS, [
      { 'Vendor name': 'DEMO Imported Approved Mills', Types: 'Supplier', GSTIN: gstin('24', 'AAACP2011P'), 'Bank name': 'DEMO Bank', 'Bank branch': 'DEMO Branch', 'Name on the bank account': 'DEMO Approved', 'Bank account number': '700011114444', IFSC: 'SBIN0001234' },
    ]);
    const c = await check('vendors', f);
    const commit = await send(head, 'POST', '/imports/vendors/commit', { fileName: 'f.xlsx', fileBase64: f, checkToken: c.checkToken });
    const batch = commit.json().batchId as number;
    const id = (await t.pool.query<{ id: number }>(`SELECT id::int FROM erp.vendor_bank_account WHERE account_number = '700011114444'`)).rows[0]!.id;
    expect((await send(owner, 'POST', `/bank-accounts/${id}/approve`, { version: await t.version('bank_account', id) })).statusCode).toBe(200);
    const undo = await send(owner, 'POST', `/import-batches/${batch}/undo`, { reason: 'DEMO', version: await t.version('import_batch', batch) });
    expect(undo.statusCode).toBe(409);
    expect(undo.json().error).toMatch(/a bank account of DEMO Imported Approved Mills was already approved/);
  });
});

describe('2R1 — fixes before merge (owner review of 13 Nov 2026 and the Codex review)', () => {
  async function file(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(sheet);
    ws.addRow(headers);
    for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  }
  const check = async (kind: string, fileBase64: string) => (await send(head, 'POST', `/imports/${kind}/check`, { fileName: 'f.xlsx', fileBase64 })).json();

  it('2R1-18 — A saved contact keeps a designation deactivated since: the customer and vendor edit forms still save; a NEW contact cannot take it', async () => {
    const desig = (await t.pool.query<{ id: number }>(`INSERT INTO erp.list_entry (list, name) VALUES ('contact_designation', 'DEMO Old Desk Title') RETURNING id::int AS id`)).rows[0]!.id;
    const c = await send(sales, 'POST', '/customers', customer('DEMO Kept Title Dies', gstin('27', 'AAACK2018K'), [plantWith('DEMO Kept Title — Main', [contact('DEMO Titled', '9000000181', { designationId: desig, forInvoice: true, forOutstanding: true })])]));
    expect(c.statusCode, c.body).toBe(201);
    const v = await send(purchase, 'POST', '/vendors', { legalName: 'DEMO Kept Title Mills', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27', contacts: [contact('DEMO Titled Vendor', '9000000182', { designationId: desig })] });
    expect(v.statusCode, v.body).toBe(201);
    await t.pool.query(`UPDATE erp.list_entry SET is_active = false, status_reason = 'DEMO title retired' WHERE id = $1`, [desig]);

    const cd = (await send(sales, 'GET', `/customers/${c.json().id}`)).json().customer;
    const p0 = cd.plants[0];
    const saved = p0.contacts[0];
    const ok = await send(sales, 'PUT', `/customers/${c.json().id}`, { legalName: `${cd.legalName}`, plants: [{ id: p0.id, contacts: [{ ...saved, email: 'titled@example.test', whatsappSameAsMobile: true }] }] });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await send(sales, 'GET', `/customers/${c.json().id}`)).json().customer.plants[0].contacts[0]).toMatchObject({ designationId: desig, email: 'titled@example.test' });
    const fresh = await send(sales, 'PUT', `/customers/${c.json().id}`, { legalName: cd.legalName, plants: [{ id: p0.id, contacts: [{ ...saved, whatsappSameAsMobile: true }, contact('DEMO Newcomer', '9000000183', { designationId: desig })] }] });
    expect(fresh.statusCode).toBe(400);
    expect(fresh.json().fields['plants.0.contacts.1.designationId']).toMatch(/no longer in use/);

    const vd = (await send(purchase, 'GET', `/vendors/${v.json().id}`)).json().vendor;
    const vok = await send(purchase, 'PUT', `/vendors/${v.json().id}`, { legalName: vd.legalName, typeIds: vd.typeIds, creditDays: 15, contacts: [{ ...vd.contacts[0], whatsappSameAsMobile: true }] });
    expect(vok.statusCode, vok.body).toBe(200);
  });

  it('2R1-19 — A saved contact with a mobile and NO WhatsApp number stays without one after an unrelated edit (the form sends the tick off)', async () => {
    const v = await send(purchase, 'POST', '/vendors', { legalName: 'DEMO No WhatsApp Mills', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27', contacts: [contact('DEMO Landline Only', '9000000191', { whatsappSameAsMobile: false, whatsapp: '' })] });
    expect(v.statusCode, v.body).toBe(201);
    const vd = (await send(purchase, 'GET', `/vendors/${v.json().id}`)).json().vendor;
    expect(vd.contacts[0]).toMatchObject({ mobile: '9000000191', whatsapp: null });
    // What the edit form now sends for that contact: "Same as mobile" off, because the saved numbers differ.
    const r = await send(purchase, 'PUT', `/vendors/${v.json().id}`, { legalName: vd.legalName, typeIds: vd.typeIds, creditDays: 20, contacts: [{ ...vd.contacts[0], whatsappSameAsMobile: false, whatsapp: null }] });
    expect(r.statusCode, r.body).toBe(200);
    expect((await send(purchase, 'GET', `/vendors/${v.json().id}`)).json().vendor.contacts[0]).toMatchObject({ mobile: '9000000191', whatsapp: null });
  });

  it('2R1-20 — Vendor contact ticks: "Purchase orders" and "Payments & ledger" are stored; one person may have both; soft warnings when nobody is ticked', async () => {
    const v = await send(purchase, 'POST', '/vendors', {
      legalName: 'DEMO Ticked Supply Co', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27',
      contacts: [contact('DEMO Orders Desk', '9000000201', { forPurchaseOrders: true }), contact('DEMO Accounts Desk', '9000000202')],
    });
    expect(v.statusCode, v.body).toBe(201);
    const vd = (await send(purchase, 'GET', `/vendors/${v.json().id}`)).json().vendor;
    expect(vd.contacts.map((c: { name: string; forPurchaseOrders: boolean; forPayments: boolean }) => [c.name, c.forPurchaseOrders, c.forPayments])).toEqual([
      ['DEMO Orders Desk', true, false],
      ['DEMO Accounts Desk', false, false],
    ]);
    expect(vd.purposeWarnings).toEqual(['No contact of this vendor is ticked for Payments & ledger.']);
    const r = await send(purchase, 'PUT', `/vendors/${v.json().id}`, { legalName: vd.legalName, typeIds: vd.typeIds, creditDays: 30, contacts: [{ ...vd.contacts[0], forPayments: true, whatsappSameAsMobile: true }, { ...vd.contacts[1], whatsappSameAsMobile: true }] });
    expect(r.statusCode, r.body).toBe(200);
    const after = (await send(purchase, 'GET', `/vendors/${v.json().id}`)).json().vendor;
    expect(after.contacts[0]).toMatchObject({ forPurchaseOrders: true, forPayments: true });
    expect(after.purposeWarnings).toEqual([]);
    const plain = await send(purchase, 'POST', '/vendors', { legalName: 'DEMO Unticked Supply Co', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27', contacts: [contact('DEMO Someone', '9000000203')] });
    expect((await send(purchase, 'GET', `/vendors/${plain.json().id}`)).json().vendor.purposeWarnings).toEqual([
      'No contact of this vendor is ticked for Purchase orders.',
      'No contact of this vendor is ticked for Payments & ledger.',
    ]);
  });

  it('2R1-21 — A customer’s contact never carries the vendor ticks (server and database); the vendor page’s "Add a contact" takes them', async () => {
    const res = await send(sales, 'POST', '/customers', customer('DEMO Wrong Ticks Dies', gstin('27', 'AAACW2021W'), [plantWith('DEMO Wrong Ticks — Main', [contact('DEMO Buyer', '9000000211', { forPurchaseOrders: true })])]));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields['plants.0.contacts.0.forPurchaseOrders']).toMatch(/Only a vendor’s contact/);
    const site = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.customer_site LIMIT 1')).rows[0]!.id;
    await expect(t.pool.query(`INSERT INTO erp.contact (customer_site_id, name, mobile, for_payments) VALUES ($1, 'DEMO X', '9000000212', true)`, [site])).rejects.toThrow(/contact_purposes_vendor_only/);
    const v = await send(purchase, 'POST', '/vendors', { legalName: 'DEMO Page Ticks Mills', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27' });
    const added = await send(purchase, 'POST', `/vendors/${v.json().id}/contacts`, { contact: contact('DEMO Payments Clerk', '9000000213', { forPayments: true }) });
    expect(added.statusCode, added.body).toBe(201);
    expect((await send(purchase, 'GET', `/vendors/${v.json().id}`)).json().vendor.contacts[0]).toMatchObject({ forPayments: true, forPurchaseOrders: false });
  });

  it('2R1-22 — Vendor import: the two Yes/No columns go onto the contact; anything but Yes or No, or a tick without a contact person, is a problem row (parity with the form)', async () => {
    const H = ['Vendor name', 'Types', 'GSTIN', 'Contact person', 'Mobile', 'Purchase orders contact (Yes/No)', 'Payments & ledger contact (Yes/No)'];
    const f = await file('Vendors', H, [
      { 'Vendor name': 'DEMO Import PO Desk Mills', Types: 'Supplier', GSTIN: gstin('24', 'AAACP2022P'), 'Contact person': 'DEMO Desk', Mobile: '9000000221', 'Purchase orders contact (Yes/No)': 'Yes', 'Payments & ledger contact (Yes/No)': 'Yes' },
      { 'Vendor name': 'DEMO Import Bad Tick Mills', Types: 'Supplier', GSTIN: gstin('24', 'AAACQ2023Q'), 'Contact person': 'DEMO Desk', Mobile: '9000000222', 'Purchase orders contact (Yes/No)': 'Sometimes' },
      { 'Vendor name': 'DEMO Import No Person Mills', Types: 'Supplier', GSTIN: gstin('24', 'AAACR2024R'), 'Payments & ledger contact (Yes/No)': 'Yes' },
    ]);
    const c = await check('vendors', f);
    expect(c.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'problem', 'problem']);
    expect(c.rows[1].reasons[0]).toBe('Purchase orders contact must be Yes or No, not “Sometimes”.');
    expect(c.rows[2].reasons.join(' ')).toMatch(/ticked Yes for Purchase orders or Payments & ledger needs a name/);
    const commit = await send(head, 'POST', '/imports/vendors/commit', { fileName: 'f.xlsx', fileBase64: f, checkToken: c.checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    const ct = await t.pool.query(`SELECT k.for_purchase_orders, k.for_payments FROM erp.contact k JOIN erp.vendor v ON v.id = k.vendor_id WHERE v.legal_name = 'DEMO Import PO Desk Mills'`);
    expect(ct.rows).toEqual([{ for_purchase_orders: true, for_payments: true }]);
    const vres = await send(head, 'GET', '/imports/vendors/template.xlsx');
    const vwb = new ExcelJS.Workbook();
    await vwb.xlsx.load(vres.rawPayload as unknown as ArrayBuffer);
    expect((vwb.worksheets[0]!.getRow(1).values as string[]).filter(Boolean)).toEqual(expect.arrayContaining(['Purchase orders contact (Yes/No)', 'Payments & ledger contact (Yes/No)']));
  });

  it('2R1-24 — A replacement bank account waiting for approval never becomes the default before an Owner approves it (form, server and database; Codex review)', async () => {
    const v = await send(sales, 'POST', '/vendors', {
      legalName: 'DEMO Replacement Default Mills', typeIds: [typeId('Supplier')], unregistered: true, stateCode: '27',
      bankAccounts: [{ bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Replacement Default Mills', accountNumber: '800011112222', accountNumberConfirm: '800011112222', ifsc: 'HDFC0001234' }],
    });
    expect(v.statusCode, v.body).toBe(201);
    const vendorId = v.json().id as number;
    const first = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts[0];
    expect((await send(owner, 'POST', `/bank-accounts/${first.id}/approve`, { version: await t.version('bank_account', first.id) })).statusCode).toBe(200);
    const r = await send(sales, 'PUT', `/vendors/${vendorId}`, {
      legalName: 'DEMO Replacement Default Mills', typeIds: [typeId('Supplier')], creditDays: 30,
      bankAccounts: [{ id: first.id, isDefault: true }, { replacesId: first.id, bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Replacement Default Mills', accountNumber: '800099998888', accountNumberConfirm: '800099998888', ifsc: 'HDFC0001234' }],
    });
    expect(r.statusCode, r.body).toBe(200);
    const accounts = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; status: string; isDefault: boolean; replacesId: number | null }[];
    const replacement = accounts.find((b) => b.replacesId === first.id)!;
    expect(replacement).toMatchObject({ status: 'pending', isDefault: false });
    // The edit form reopened and the replacement chosen as default: refused, and nothing changes.
    const refused = await send(sales, 'PUT', `/vendors/${vendorId}`, {
      legalName: 'DEMO Replacement Default Mills', typeIds: [typeId('Supplier')], creditDays: 30,
      bankAccounts: [{ id: first.id, isDefault: false }, { id: replacement.id, isDefault: true }],
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().fields['bankAccounts.1.isDefault']).toBe('An account waiting for an Owner’s approval cannot be the default for payments; it can become the default after approval (V08).');
    const after = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; isDefault: boolean }[];
    expect(after.find((b) => b.id === first.id)!.isDefault).toBe(true);
    // A brand-new account marked default in the same save: refused too; the approved default is never cleared for it.
    const fresh = await send(sales, 'PUT', `/vendors/${vendorId}`, {
      legalName: 'DEMO Replacement Default Mills', typeIds: [typeId('Supplier')], creditDays: 30,
      bankAccounts: [{ id: first.id, isDefault: false }, { bankName: 'DEMO Bank', branch: 'DEMO Branch', accountName: 'DEMO Replacement Default Mills', accountNumber: '800055556666', accountNumberConfirm: '800055556666', ifsc: 'SBIN0001234', isDefault: true }],
    });
    expect(fresh.statusCode).toBe(400);
    expect(fresh.json().fields['bankAccounts.1.isDefault']).toMatch(/can become the default after approval/);
    expect(fresh.json().error).toMatch(/Bank account 2 › default account/);
    expect(((await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; isDefault: boolean }[]).find((b) => b.id === first.id)!.isDefault).toBe(true);
    // The database refuses it as well (second line of defence).
    const c = await t.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE erp.vendor_bank_account SET is_default = false WHERE id = $1', [first.id]);
      await expect(c.query('UPDATE erp.vendor_bank_account SET is_default = true WHERE id = $1', [replacement.id])).rejects.toThrow(/can become the default after approval/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
    // Once approved by an Owner, the replacement becomes the default and the old account is retired.
    expect((await send(owner, 'POST', `/bank-accounts/${replacement.id}/approve`, { version: await t.version('bank_account', replacement.id) })).statusCode).toBe(200);
    const done = (await send(owner, 'GET', `/vendors/${vendorId}`)).json().vendor.bankAccounts as { id: number; status: string; isDefault: boolean }[];
    expect(done.find((b) => b.id === replacement.id)).toMatchObject({ status: 'approved', isDefault: true });
    expect(done.find((b) => b.id === first.id)).toMatchObject({ status: 'retired', isDefault: false });
  });
});

