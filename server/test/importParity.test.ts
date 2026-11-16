// C16 / V12 — a green Check never fails at Import. Every unique rule on the
// tables the import writes is listed in IMPORT_UNIQUE_RULES (importer.ts) and
// compared here with the database. Each rule that a file can break is then
// broken twice: only within the file, and only against what is already in the
// ERP. Check must show the row as not ready with a plain reason, and Import
// must save exactly the rows Check showed green.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSTRAINT_MESSAGES } from '../src/parties/common.js';
import { IMPORT_CHECK_RULES, IMPORT_TABLES, IMPORT_TRIGGER_RULES, IMPORT_UNIQUE_RULES } from '../src/parties/importer.js';
import { TAX_IMPORT_CHECK_RULES, TAX_IMPORT_TABLES, TAX_IMPORT_TRIGGER_RULES, TAX_IMPORT_UNIQUE_RULES } from '../src/tax/taxImport.js';
import { PRODUCT_IMPORT_CHECK_RULES, PRODUCT_IMPORT_KEY_RULES, PRODUCT_IMPORT_TABLES, PRODUCT_IMPORT_TRIGGER_RULES, PRODUCT_IMPORT_UNIQUE_RULES } from '../src/products/productImport.js';
import { OPENING_IMPORT_CHECK_RULES, OPENING_IMPORT_TABLES, OPENING_IMPORT_TRIGGER_RULES, OPENING_IMPORT_UNIQUE_RULES } from '../src/stock/openingImport.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { address, customerBody, gstin, plant as plantBody } from './partyFixtures.js';

let t: TestApp;
let head: DemoUser;
let cookie: string;

beforeAll(async () => {
  t = await makeTestApp();
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  cookie = await t.login(head);
});
afterAll(() => t.close());

type Row = Record<string, string | number>;
type Kind = 'customers' | 'vendors';

const CUSTOMER_HEADERS = ['Customer name', 'Unregistered (Yes/No)', 'GSTIN', 'State (for unregistered)', 'Plant name', 'Address line 1', 'City', 'PIN code', 'Contact person', 'Mobile', 'Credit days (or Advance)', 'Credit limit (₹)', 'Tally ledger name'];
const VENDOR_HEADERS = ['Vendor name', 'Unregistered (Yes/No)', 'State (for unregistered)', 'PAN (unregistered only)', 'GSTIN', 'Types', 'Address line 1', 'City', 'PIN code', 'Tally ledger name'];

async function file(kind: Kind, rows: Row[]): Promise<string> {
  const headers = kind === 'customers' ? CUSTOMER_HEADERS : VENDOR_HEADERS;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(kind === 'customers' ? 'Customers' : 'Vendors');
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

const customer = (name: string, g: string, extra: Row = {}): Row => ({
  'Customer name': name, GSTIN: g, 'Plant name': name, 'Address line 1': 'Plot 7, MIDC', City: 'Pune', 'PIN code': '411026',
  'Contact person': 'DEMO Buyer', Mobile: '9000000001', 'Credit days (or Advance)': 30, 'Credit limit (₹)': '200000.10', ...extra,
});
const vendor = (name: string, extra: Row = {}): Row => ({ 'Vendor name': name, Types: 'supplier', 'Address line 1': 'Shed 2', City: 'Pune', 'PIN code': '411026', ...extra });
const unregVendor = (name: string, pan: string, city: string, pin: string, extra: Row = {}): Row =>
  vendor(name, { 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Maharashtra', 'PAN (unregistered only)': pan, City: city, 'PIN code': pin, ...extra });

const send = (url: string, payload: unknown) => t.request({ method: 'POST', url, cookie, payload: payload as Record<string, unknown> });
/** As the screen does: Import brings the token of a Check of the very same file and choices. */
async function post(url: string, payload: unknown) {
  const body = payload as Record<string, unknown>;
  if (url.endsWith('/commit') && body.checkToken === undefined) {
    const check = await send(url.replace(/\/commit$/, '/check'), body);
    if (check.statusCode === 200) return send(url, { ...body, checkToken: check.json().checkToken });
  }
  return send(url, payload);
}

/** Check, then Import: the row at `badRow` (1-based in the sheet, with the header as row 1) is never ready; Import saves exactly the green rows. */
async function checkThenImport(kind: Kind, rows: Row[], badRow: number, reason: RegExp, fileName: string): Promise<void> {
  const fileBase64 = await file(kind, rows);
  const check = (await post(`/imports/${kind}/check`, { fileName, fileBase64 })).json();
  const bad = check.rows.find((r: { rowNumber: number }) => r.rowNumber === badRow);
  expect(bad.status, `row ${badRow} should not be ready: ${JSON.stringify(bad)}`).not.toBe('ready');
  expect(bad.reasons.join(' ')).toMatch(reason);
  const green = check.counts.ready as number;
  expect(green).toBeGreaterThan(0);
  const commit = await post(`/imports/${kind}/commit`, { fileName, fileBase64 });
  expect(commit.statusCode, JSON.stringify(commit.json())).toBe(201);
  expect(commit.json().imported).toBe(green);
}

describe('C16 / V12 — A green Check never fails at Import', () => {
  it('C16 / V12 — Every unique rule on the tables the import writes is checked by Check (the list matches the database)', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT i.relname AS name FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'erp' AND x.indisunique AND NOT x.indisprimary AND c.relname = ANY ($1) ORDER BY 1`,
      [IMPORT_TABLES],
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(IMPORT_UNIQUE_RULES).sort());
  });

  it('C16 / V12 — Every CHECK constraint on the tables the import writes is covered by a shared rule (the list matches the database)', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT o.conname AS name FROM pg_constraint o JOIN pg_class c ON c.oid = o.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'erp' AND o.contype = 'c' AND c.relname = ANY ($1) ORDER BY 1`,
      [IMPORT_TABLES],
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(IMPORT_CHECK_RULES).sort());
  });

  it('2A2-IMPORT — Every trigger that can refuse a row on the tables the import writes is covered by Check (the list matches the database)', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'erp' AND NOT t.tgisinternal AND c.relname = ANY ($1) AND t.tgname NOT LIKE '%\\_audit' ORDER BY 1`,
      [IMPORT_TABLES],
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(IMPORT_TRIGGER_RULES).sort());
  });

  // ---------- broken only within the file ----------

  it('C16 — customer_gstin_uq within the file: the same GSTIN under another name is a problem row naming the earlier row', async () => {
    const g = gstin('27', 'AAACF2001A');
    await checkThenImport('customers', [customer('DEMO File Gstin Dies', g), customer('DEMO File Gstin Other', g, { 'Plant name': 'DEMO Other plant' }), customer('DEMO File Good One', gstin('27', 'AAACF2002A'))], 3, /Same GSTIN as row 2/, 'f-gstin.xlsx');
  });

  it('C16 — customer_site_name_uq within the file: the same customer and plant name twice is a problem row naming the earlier row', async () => {
    const g = gstin('27', 'AAACF2003A');
    await checkThenImport('customers', [customer('DEMO File Plant Dies', g), customer('DEMO File Plant Dies', g)], 3, /Same GSTIN and plant name as row 2/, 'f-plant.xlsx');
  });

  it('C16 — customer_ledger_one_party within the file: one ledger on two customers (any case) is a problem row naming the earlier row', async () => {
    await checkThenImport(
      'customers',
      [customer('DEMO File Ledger One', gstin('27', 'AAACF2004A'), { 'Tally ledger name': 'DEMO Shared Ledger' }), customer('DEMO File Ledger Two', gstin('27', 'AAACF2005A'), { 'Tally ledger name': 'demo shared ledger' })],
      3,
      /Same Tally ledger as row 2/,
      'f-ledger.xlsx',
    );
  });

  it('C14 / C16 — customer_ledger_one_party within the file: one ledger on two of three plants is a problem row', async () => {
    const g = gstin('27', 'AAACF2006A');
    const plant = (n: number, ledger: string) => customer('DEMO File Split Dies', g, { 'Plant name': `DEMO File Split — Plant ${n}`, 'Tally ledger name': ledger });
    await checkThenImport('customers', [plant(1, 'DEMO Split L'), plant(2, 'DEMO Split L'), plant(3, '')], 3, /named on two plants of this customer/, 'f-split.xlsx');
  });

  it('V12 — vendor_gstin_uq within the file: the same GSTIN twice is a problem row naming the earlier row', async () => {
    const g = gstin('27', 'AAACF2007A');
    await checkThenImport('vendors', [vendor('DEMO File Gstin Mills', { GSTIN: g }), vendor('DEMO File Gstin Copy', { GSTIN: g }), vendor('DEMO File Good Mills', { GSTIN: gstin('27', 'AAACF2008A') })], 3, /Same GSTIN as row 2/, 'v-gstin.xlsx');
  });

  it('V12 — vendor_pan_unregistered_uq within the file: the same PAN on two unregistered vendors is a problem row ("Same PAN as row 2")', async () => {
    await checkThenImport('vendors', [unregVendor('DEMO File Pan One', 'AAAPF2009A', 'Satara', '415004'), unregVendor('DEMO File Pan Two', 'AAAPF2009A', 'Sangli', '416416')], 3, /Same PAN as row 2/, 'v-pan.xlsx');
  });

  it('V12 — vendor_ledger_ledger_id_key within the file: one ledger on two vendors is a problem row naming the earlier row', async () => {
    await checkThenImport(
      'vendors',
      [vendor('DEMO File Ledger Mills', { GSTIN: gstin('27', 'AAACF2010A'), 'Tally ledger name': 'DEMO Vendor Shared' }), vendor('DEMO File Ledger Works', { GSTIN: gstin('27', 'AAACF2011A'), 'Tally ledger name': 'DEMO VENDOR SHARED' })],
      3,
      /Same Tally ledger as row 2/,
      'v-ledger.xlsx',
    );
  });

  it('C06 / C16 — customer_site_site_no_check: a customer has at most 99 plants — the 100th row of a file is a problem row, and so is one more plant for a customer already at 99', async () => {
    const g = gstin('27', 'AAACF2022A');
    const rows = Array.from({ length: 100 }, (_, i) => customer('DEMO Many Plants Dies', g, { 'Plant name': `DEMO Many Plants — Plant ${i + 1}` }));
    await checkThenImport('customers', rows, 101, /at most 99 plants: this would be plant 100/, 'f-100-plants.xlsx');
    await checkThenImport('customers', [customer('DEMO Many Plants Dies', g, { 'Plant name': 'DEMO Many Plants — One more' }), customer('DEMO Erp Good Five', gstin('27', 'AAACF2023A'))], 2, /at most 99 plants: this would be plant 100/, 'e-plant-100.xlsx');
  });

  it('C16 — customer_site_name_uq: rows for an unregistered customer already in the ERP (plants in Pune and Mumbai) are never attached to it: each is a problem row, the other rows import', async () => {
    const res = await post('/customers', customerBody('DEMO Two City Traders', null, [
      plantBody('DEMO Two City Traders — Pune', { billing: address('Pune', '411026') }),
      plantBody('DEMO Two City Traders — Mumbai', { billing: address('Mumbai', '400002') }),
    ]));
    expect(res.statusCode).toBe(201);
    const unreg = (city: string, pin: string, name: string) =>
      customer('DEMO Two City Traders', '', { 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Maharashtra', City: city, 'PIN code': pin, 'Plant name': name });
    await checkThenImport(
      'customers',
      [customer('DEMO Two City Neighbour', gstin('27', 'AAACF2106A')), unreg('Pune', '411026', 'DEMO Two City Traders — Thane'), unreg('Mumbai', '400002', 'DEMO Two City Traders — Thane')],
      3,
      /^A similar unregistered customer already exists \(C-\d{5} DEMO Two City Traders\) and is in row 4 — add this plant or customer on the screen instead\.$/,
      'e-two-city.xlsx',
    );
    const { rows } = await t.pool.query(`SELECT count(*)::int AS n FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Two City Traders'`);
    expect(rows[0].n).toBe(2);
  });

  // ---------- broken only against the ERP ----------

  it('C16 — customer_gstin_uq against the ERP: a GSTIN already in the ERP under another name is a problem row', async () => {
    await checkThenImport('customers', [customer('DEMO Erp Gstin Renamed', gstin('27', 'AAACF2001A')), customer('DEMO Erp Good Two', gstin('27', 'AAACF2012A'))], 2, /belongs to DEMO File Gstin Dies/, 'e-gstin.xlsx');
  });

  it('C16 — customer_site_name_uq against the ERP: a plant already in the ERP is "already in the ERP"', async () => {
    await checkThenImport('customers', [customer('DEMO File Plant Dies', gstin('27', 'AAACF2003A')), customer('DEMO Erp Good Three', gstin('27', 'AAACF2013A'))], 2, /Already in the ERP/, 'e-plant.xlsx');
  });

  it('C16 — customer_ledger_one_party against the ERP: a ledger linked to a customer or a vendor is a problem row', async () => {
    await checkThenImport(
      'customers',
      [customer('DEMO Erp Ledger A', gstin('27', 'AAACF2014A'), { 'Tally ledger name': 'DEMO Shared Ledger' }), customer('DEMO Erp Ledger B', gstin('27', 'AAACF2015A'), { 'Tally ledger name': 'DEMO Vendor Shared' }), customer('DEMO Erp Good Four', gstin('27', 'AAACF2016A'))],
      2,
      /already linked to DEMO File Ledger One/,
      'e-ledger.xlsx',
    );
  });

  it('V12 — vendor_gstin_uq against the ERP: a GSTIN already in the ERP is "already in the ERP"', async () => {
    await checkThenImport('vendors', [vendor('DEMO File Gstin Mills', { GSTIN: gstin('27', 'AAACF2007A') }), vendor('DEMO Erp Good Mills', { GSTIN: gstin('27', 'AAACF2017A') })], 2, /Already in the ERP/, 'ev-gstin.xlsx');
  });

  it('V12 — vendor_pan_unregistered_uq against the ERP: an unregistered PAN already in the ERP is "already in the ERP"', async () => {
    await checkThenImport('vendors', [unregVendor('DEMO Erp Pan Elsewhere', 'AAAPF2009A', 'Karad', '415110'), unregVendor('DEMO Erp Pan Good', 'AAAPF2018A', 'Karad', '415110')], 2, /Already in the ERP/, 'ev-pan.xlsx');
  });

  it('V12 — vendor_ledger_ledger_id_key against the ERP: a ledger linked to a vendor or a customer is a problem row', async () => {
    await checkThenImport(
      'vendors',
      [vendor('DEMO Erp Ledger Mills', { GSTIN: gstin('27', 'AAACF2019A'), 'Tally ledger name': 'DEMO Vendor Shared' }), vendor('DEMO Erp Ledger Works', { GSTIN: gstin('27', 'AAACF2020A'), 'Tally ledger name': 'DEMO Shared Ledger' }), vendor('DEMO Erp Good Works', { GSTIN: gstin('27', 'AAACF2021A') })],
      2,
      /already linked to DEMO File Ledger Mills/,
      'ev-ledger.xlsx',
    );
  });
  it('C16 — Plant names and Tally ledgers are compared as the database compares them: “İ” and “I” are the same name to Check as to the unique indexes', async () => {
    // JavaScript lower-cases “İ” to “i̇”; the database's lower() gives “i”, as do customer_site_name_uq and tally_ledger_name_uq.
    const g1 = gstin('27', 'AAACF2101A');
    await checkThenImport('customers', [
      customer('DEMO Dotted Dies', g1, { 'Plant name': 'DEMO PLANT İ' }),
      customer('DEMO Dotted Dies', g1, { 'Plant name': 'DEMO PLANT I' }),
    ], 3, /Same GSTIN and plant name as row 2/, 'dotted-plants.xlsx');
    // The same file again: the plant is already in the ERP, not a new one.
    const again = (await post('/imports/customers/check', { fileName: 'dotted-again.xlsx', fileBase64: await file('customers', [customer('DEMO Dotted Dies', g1, { 'Plant name': 'DEMO PLANT I' })]) })).json();
    expect(again.rows[0]).toMatchObject({ status: 'exists' });
    await checkThenImport('customers', [
      customer('DEMO Dotted Ledger One', gstin('27', 'AAACF2102A'), { 'Tally ledger name': 'DEMO LEDGER İ' }),
      customer('DEMO Dotted Ledger Two', gstin('27', 'AAACF2103A'), { 'Tally ledger name': 'DEMO LEDGER I' }),
    ], 3, /Same Tally ledger as row 2/, 'dotted-ledgers.xlsx');
    await checkThenImport('vendors', [
      vendor('DEMO Dotted Mills', { GSTIN: gstin('27', 'AAACF2104A'), 'Tally ledger name': 'DEMO VENDOR LEDGER İ' }),
      vendor('DEMO Dotted Works', { GSTIN: gstin('27', 'AAACF2105A'), 'Tally ledger name': 'DEMO VENDOR LEDGER I' }),
    ], 3, /Same Tally ledger as row 2/, 'dotted-vendor-ledgers.xlsx');
  });
});

describe('Database refusals in plain words', () => {
  it('Messages — every constraint or index named in CONSTRAINT_MESSAGES exists in the database, so none is a dead message', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT conname AS name FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'erp'
       UNION SELECT i.relname FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_namespace n ON n.oid = i.relnamespace WHERE n.nspname = 'erp'`,
    );
    const names = new Set(rows.map((r) => r.name));
    expect(Object.keys(CONSTRAINT_MESSAGES).filter((k) => !names.has(k))).toEqual([]);
  });

  it('Messages — every unique index on the party tables has a plain message, so a duplicate saved by two people at once is explained', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT i.relname AS name FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'erp' AND x.indisunique AND NOT x.indisprimary AND c.relname IN ('customer', 'customer_site', 'vendor', 'vendor_bank_account', 'tally_ledger', 'customer_ledger', 'vendor_ledger')`,
    );
    expect(rows.map((r) => r.name).filter((n) => !CONSTRAINT_MESSAGES[n]).sort()).toEqual([]);
  });
});

describe('TL05 / G04 / G08 — A green Check never fails at Import (HSN codes, charges, Tally ledgers, stock items)', () => {
  it('TL05 — Every unique rule on the tables the tax import writes is checked by Check (the list matches the database)', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT i.relname AS name FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'erp' AND x.indisunique AND NOT x.indisprimary AND c.relname = ANY ($1) ORDER BY 1`,
      [TAX_IMPORT_TABLES],
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(TAX_IMPORT_UNIQUE_RULES).sort());
  });

  it('TL05 — Every CHECK and exclusion constraint on those tables is covered by a shared rule (the list matches the database)', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT o.conname AS name FROM pg_constraint o JOIN pg_class c ON c.oid = o.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'erp' AND o.contype IN ('c', 'x') AND c.relname = ANY ($1) ORDER BY 1`,
      [TAX_IMPORT_TABLES],
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(TAX_IMPORT_CHECK_RULES).sort());
  });

  it('TL05 — Every trigger that can refuse a row on those tables is covered by Check (the list matches the database)', async () => {
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'erp' AND NOT t.tgisinternal AND c.relname = ANY ($1) AND t.tgname NOT LIKE '%\\_audit' ORDER BY 1`,
      [TAX_IMPORT_TABLES],
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(TAX_IMPORT_TRIGGER_RULES).sort());
  });

  async function taxFile(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(sheet);
    ws.addRow(headers);
    for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  }
  async function taxCheckThenImport(kind: string, fileBase64: string, badRow: number, reason: RegExp, fileName: string, expectGreen = true): Promise<void> {
    const check = (await post(`/imports/${kind}/check`, { fileName, fileBase64 })).json();
    const bad = check.rows.find((r: { rowNumber: number }) => r.rowNumber === badRow);
    expect(bad.status, JSON.stringify(bad)).not.toBe('ready');
    expect([...bad.reasons, bad.note ?? ''].join(' ')).toMatch(reason);
    if (!expectGreen) return;
    const commit = await post(`/imports/${kind}/commit`, { fileName, fileBase64 });
    expect(commit.statusCode, JSON.stringify(commit.json())).toBe(201);
    expect(commit.json().imported).toBe(check.counts.ready);
  }
  const LEDGER = ['Ledger name', 'Group (Under)'];
  const HSN = ['HSN / SAC code', 'HSN or SAC', 'Description', 'GST rate %', 'Rate from (date)', 'Verified (Yes/No)'];
  const ITEM = ['Stock item name', 'HSN code', 'Unit'];

  it('TL05 — tally_ledger_name_uq within the file and against the ERP (the database\'s lower(): “İ” and “I”)', async () => {
    await taxCheckThenImport('tally-ledgers', await taxFile('Ledgers', LEDGER, [{ 'Ledger name': 'DEMO PARITY LEDGER İ', 'Group (Under)': 'Duties & Taxes' }, { 'Ledger name': 'DEMO PARITY LEDGER I', 'Group (Under)': 'Duties & Taxes' }]), 3, /Same ledger name as row 2/, 'p-ledgers.xlsx');
    await taxCheckThenImport('tally-ledgers', await taxFile('Ledgers', LEDGER, [{ 'Ledger name': 'demo parity ledger i', 'Group (Under)': 'Indirect Expenses' }, { 'Ledger name': 'DEMO Parity Other', 'Group (Under)': 'Indirect Expenses' }]), 2, /In the ERP under “Duties & Taxes”/, 'e-ledgers.xlsx');
  });

  it('G04 — hsn_code_code_key within the file and against the ERP; hsn_rate_no_overlap: two lines with one date', async () => {
    await taxCheckThenImport('hsn-codes', await taxFile('HSN codes', HSN, [
      { 'HSN / SAC code': '7301', Description: 'DEMO Sheet piling', 'GST rate %': '18', 'Rate from (date)': '01-07-2017', 'Verified (Yes/No)': 'Yes' },
      { 'HSN / SAC code': '7302', Description: 'DEMO Rails', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
      { 'HSN / SAC code': '7302', Description: 'DEMO Rails', 'GST rate %': '12', 'Rate from (date)': '01-07-2017' },
    ]), 4, /Same code and rate date as row 3/, 'p-hsn.xlsx');
    await taxCheckThenImport('hsn-codes', await taxFile('HSN codes', HSN, [{ 'HSN / SAC code': '7301', Description: 'DEMO Sheet piling', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' }, { 'HSN / SAC code': '7303', Description: 'DEMO Tubes', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' }]), 2, /already in the ERP/, 'e-hsn.xlsx');
  });

  it('P14 — tally_stock_item_name_uq within the file and against the ERP', async () => {
    await taxCheckThenImport('stock-items', await taxFile('Stock items', ITEM, [{ 'Stock item name': 'DEMO Parity Item', 'HSN code': '7301', Unit: 'kg' }, { 'Stock item name': 'demo parity ITEM', 'HSN code': '7301', Unit: 'kg' }]), 3, /Same stock item as row 2/, 'p-items.xlsx');
    await taxCheckThenImport('stock-items', await taxFile('Stock items', ITEM, [{ 'Stock item name': 'DEMO PARITY ITEM', 'HSN code': '7301', Unit: 'kg' }]), 2, /already in the ERP/, 'e-items.xlsx', false);
  });
});

describe('P02 / P03 / C16 — A green Check never fails at Import (grades and products)', () => {
  let ownerCookie: string;
  beforeAll(async () => {
    const o = await t.createUser({ fullName: 'DEMO Parity Owner', email: 'parity-owner@example.test', roles: ['owner'] });
    ownerCookie = await t.login(o);
    await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Alloy bars', 'verified', $1, now())`, [o.id]);
  });
  const ownerPost = async (url: string, body: Record<string, unknown>) => {
    const send2 = (u: string, p: Record<string, unknown>) => t.request({ method: 'POST', url: u, cookie: ownerCookie, payload: p });
    if (url.endsWith('/commit')) {
      const check = await send2(url.replace(/\/commit$/, '/check'), body);
      return send2(url, { ...body, checkToken: check.json().checkToken });
    }
    return send2(url, body);
  };

  const list = async (kind: 'u' | 'c' | 't') => {
    const sql = {
      u: `SELECT i.relname AS name FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'erp' AND x.indisunique AND NOT x.indisprimary AND c.relname = ANY ($1) ORDER BY 1`,
      c: `SELECT o.conname AS name FROM pg_constraint o JOIN pg_class c ON c.oid = o.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'erp' AND o.contype IN ('c', 'x') AND c.relname = ANY ($1) ORDER BY 1`,
      t: `SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'erp' AND NOT t.tgisinternal AND c.relname = ANY ($1) AND t.tgname NOT LIKE '%\\_audit' ORDER BY 1`,
    }[kind];
    return (await t.pool.query<{ name: string }>(sql, [PRODUCT_IMPORT_TABLES])).rows.map((r) => r.name);
  };

  it('P02 / P03 — Every unique rule on the tables the grades and products import writes is checked by Check (the list matches the database)', async () => {
    expect(await list('u')).toEqual(Object.keys(PRODUCT_IMPORT_UNIQUE_RULES).sort());
    const { rows } = await t.pool.query<{ name: string }>(
      `SELECT i.relname AS name FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
        WHERE x.indisprimary AND c.relname = 'grade_alias' AND c.relnamespace = 'erp'::regnamespace`,
    );
    expect(rows.map((r) => r.name)).toEqual(Object.keys(PRODUCT_IMPORT_KEY_RULES));
  });

  it('P02 / P03 — Every CHECK constraint on those tables is covered by a shared rule (the list matches the database)', async () => {
    expect(await list('c')).toEqual(Object.keys(PRODUCT_IMPORT_CHECK_RULES).sort());
  });

  it('P02 / P03 — Every trigger that can refuse a row on those tables is covered by Check (the list matches the database)', async () => {
    expect(await list('t')).toEqual(Object.keys(PRODUCT_IMPORT_TRIGGER_RULES).sort());
  });

  async function sheet(name: string, headers: string[], rows: Record<string, string>[]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(name);
    ws.addRow(headers);
    for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  }
  async function checkThenImportAs(kind: string, fileBase64: string, badRow: number, reason: RegExp, fileName: string) {
    const check = (await ownerPost(`/imports/${kind}/check`, { fileName, fileBase64 })).json();
    const bad = check.rows.find((r: { rowNumber: number }) => r.rowNumber === badRow);
    expect(bad.status, JSON.stringify(bad)).not.toBe('ready');
    expect([...bad.reasons, bad.note ?? ''].join(' ')).toMatch(reason);
    expect(check.counts.ready).toBeGreaterThan(0);
    const commit = await ownerPost(`/imports/${kind}/commit`, { fileName, fileBase64 });
    expect(commit.statusCode, JSON.stringify(commit.json())).toBe(201);
    expect(commit.json().imported).toBe(check.counts.ready);
  }
  const GRADE = ['Grade code', 'Material', 'Other spellings (aliases)'];
  const PRODUCT = ['Grade', 'Shape', 'Diameter D (mm)', 'HSN code', 'Mill lengths mm (first = default)'];

  it('P03 — grade_code_uq and grade_alias_pkey within the file: the same grade or spelling twice is a problem row naming the earlier row', async () => {
    await checkThenImportAs('grades', await sheet('Grades', GRADE, [
      { 'Grade code': 'DEMO PAR 1', Material: 'Tool steel', 'Other spellings (aliases)': 'DEMO PAR ONE' },
      { 'Grade code': 'demo-par-1', Material: 'Tool steel' },
      { 'Grade code': 'DEMO PAR 2', Material: 'Tool steel', 'Other spellings (aliases)': 'DEMO-PAR-ONE' },
      { 'Grade code': 'DEMO PAR 3', Material: 'Alloy steel' },
    ]), 3, /Same grade as row 2/, 'p-grades.xlsx');
    const again = (await ownerPost('/imports/grades/check', { fileName: 'p-grades-2.xlsx', fileBase64: await sheet('Grades', GRADE, [{ 'Grade code': 'DEMO PAR 2', Material: 'Tool steel', 'Other spellings (aliases)': 'DEMO-PAR-ONE' }]) })).json();
    expect(again.rows[0].reasons.join(' ')).toMatch(/already belongs to DEMO PAR 1/);
  });

  it('P03 — grade_code_uq against the ERP: a code that is another grade’s alias is a problem row; the same code is "already in the ERP"', async () => {
    await checkThenImportAs('grades', await sheet('Grades', GRADE, [
      { 'Grade code': 'DEMO PAR ONE', Material: 'Tool steel' },
      { 'Grade code': 'Demo Par 3', Material: 'Alloy steel' },
      { 'Grade code': 'DEMO PAR 4', Material: 'Alloy steel' },
    ]), 2, /the same grade as DEMO PAR 1/, 'e-grades.xlsx');
  });

  it('P02 — product_grade_size_uq within the file and against the ERP (by any spelling of the grade, Ø50 = Ø50.00)', async () => {
    await checkThenImportAs('products', await sheet('Products', PRODUCT, [
      { Grade: 'DEMO PAR 1', Shape: 'Round bar', 'Diameter D (mm)': '50', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
      { Grade: 'DEMO PAR ONE', Shape: 'Round', 'Diameter D (mm)': '50.00', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
      { Grade: 'DEMO PAR 3', Shape: 'Round', 'Diameter D (mm)': '50', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
    ]), 3, /Same product as row 2/, 'p-products.xlsx');
    await checkThenImportAs('products', await sheet('Products', PRODUCT, [
      { Grade: 'demo par one', Shape: 'Round bar', 'Diameter D (mm)': '50.0', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
      { Grade: 'DEMO PAR 4', Shape: 'Round', 'Diameter D (mm)': '50', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
    ]), 2, /Already in the ERP as P-\d{5} DEMO PAR 1 Round Ø50/, 'e-products.xlsx');
  });

  it('P09 — product_mill_length_product_id_length_mm_key: the same mill length twice is a problem row', async () => {
    await checkThenImportAs('products', await sheet('Products', PRODUCT, [
      { Grade: 'DEMO PAR 1', Shape: 'Round bar', 'Diameter D (mm)': '60', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000; 6000' },
      { Grade: 'DEMO PAR 1', Shape: 'Round bar', 'Diameter D (mm)': '70', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000; 3000' },
    ]), 2, /given twice/, 'p-mill.xlsx');
  });
});

describe('N11 — Opening stock from Excel: a green Check never fails at Import', () => {
  const list = async (kind: 'u' | 'c' | 't') => {
    const sql = {
      u: `SELECT i.relname AS name FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'erp' AND x.indisunique AND NOT x.indisprimary AND c.relname = ANY ($1) ORDER BY 1`,
      c: `SELECT o.conname AS name FROM pg_constraint o JOIN pg_class c ON c.oid = o.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'erp' AND o.contype IN ('c', 'x') AND c.relname = ANY ($1) ORDER BY 1`,
      t: `SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'erp' AND NOT t.tgisinternal AND c.relname = ANY ($1) AND t.tgname NOT LIKE '%\\_audit' ORDER BY 1`,
    }[kind];
    return (await t.pool.query<{ name: string }>(sql, [OPENING_IMPORT_TABLES])).rows.map((r) => r.name);
  };

  it('N11 — Every unique rule on the tables the opening-stock import writes is listed with how Check covers it (the list matches the database)', async () => {
    expect(await list('u')).toEqual(Object.keys(OPENING_IMPORT_UNIQUE_RULES).sort());
  });
  it('N11 — Every CHECK constraint on those tables is covered by the shared row rule (the list matches the database)', async () => {
    expect(await list('c')).toEqual(Object.keys(OPENING_IMPORT_CHECK_RULES).sort());
  });
  it('N11 — Every trigger that can refuse a row on those tables is covered by Check (the list matches the database)', async () => {
    expect(await list('t')).toEqual(Object.keys(OPENING_IMPORT_TRIGGER_RULES).sort());
  });
});
