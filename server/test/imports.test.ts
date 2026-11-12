// Import customers and vendors (C16, V12). Every test is named after the rule it proves.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { badCheckDigit, gstin, typeId } from './partyFixtures.js';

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
const send = (u: DemoUser, url: string, payload: unknown) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
/** As the screen does: Import goes after a Check of the very same file and choices, and brings its token. */
async function post(u: DemoUser, url: string, payload: unknown) {
  const body = payload as Record<string, unknown>;
  if (url.endsWith('/commit') && body.checkToken === undefined) {
    const check = await send(u, url.replace(/\/commit$/, '/check'), body);
    if (check.statusCode === 200) return send(u, url, { ...body, checkToken: check.json().checkToken });
  }
  return send(u, url, payload);
}

const CUSTOMER_HEADERS = ['Customer name', 'Unregistered (Yes/No)', 'GSTIN', 'State (for unregistered)', 'Overseas / export (Yes/No)', 'Country (overseas only)', 'Customer category', 'Sales person',
  'Plant name', 'Address line 1', 'Address line 2', 'City', 'PIN code', 'Delivery address line 1', 'Delivery address line 2', 'Delivery city', 'Delivery PIN code', 'Delivery state', 'Delivery country (overseas only)',
  'Contact person', 'Contact designation', 'Mobile', 'WhatsApp (if not the mobile)', 'Email', 'Invoice & DC contact (Yes/No)', 'Outstanding & Ledger contact (Yes/No)', 'Credit days (or Advance)', 'Credit limit (₹)', 'Tally ledger name'];

type Row = Partial<Record<(typeof CUSTOMER_HEADERS)[number], string | number | ExcelJS.CellFormulaValue>>;

async function xlsx(headers: string[], rows: Row[] | Record<string, unknown>[], titleRows: string[] = [], sheetName = 'Customers'): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const title of titleRows) ws.addRow([title]);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => (r as Record<string, unknown>)[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

function customerRow(name: string, g: string | null, extra: Row = {}): Row {
  return { 'Customer name': name, GSTIN: g ?? '', 'Address line 1': 'Plot 7, MIDC', City: 'Pune', 'PIN code': '411026', 'Contact person': 'DEMO Buyer', Mobile: '9000000001', 'Credit days (or Advance)': 30, 'Credit limit (₹)': 200000, ...extra };
}

const A = gstin('27', 'AAACA1001A');
const B = gstin('27', 'AAACB1002B');
const C = gstin('24', 'AAACC1003C');
const GOOD = [
  customerRow('DEMO Alpha Dies Pvt Ltd', A, { 'Plant name': 'DEMO Alpha Dies — Bhosari Plant', 'Tally ledger name': 'DEMO Alpha Dies' }),
  customerRow('DEMO Alpha Dies Pvt Ltd', A, { 'Plant name': 'DEMO Alpha Dies — Chakan Plant', City: 'Chakan', 'PIN code': '410501', 'Tally ledger name': 'DEMO Alpha Dies' }),
  customerRow('DEMO Beta Moulds', B, { 'Credit days (or Advance)': 'Advance', 'Credit limit (₹)': '' }),
  customerRow('DEMO Gamma Tools', C, { City: 'Ahmedabad', 'PIN code': '382110', 'Credit days (or Advance)': 45 }),
  customerRow('DEMO Unregistered Traders', null, { 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Maharashtra' }),
];

describe('C16 — Import customers: the template', () => {
  it('C16 — The blank template comes from the server, with plain column names, one example row marked DELETE THIS ROW and a sheet explaining every column', async () => {
    const res = await t.request({ method: 'GET', url: '/imports/customers/template.xlsx', cookie: as(head) });
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Customers')!;
    expect((ws.getRow(1).values as string[]).slice(1)).toEqual(CUSTOMER_HEADERS);
    expect(String(ws.getRow(2).getCell(1).value)).toMatch(/^DELETE THIS ROW/);
    const help = wb.getWorksheet('How to fill')!;
    const explained = new Set<string>();
    help.eachRow((r) => explained.add(String(r.getCell(1).value)));
    for (const h of CUSTOMER_HEADERS) expect(explained.has(h), h).toBe(true);
  });

  it('C16 — The template’s own example row is never imported', async () => {
    const tpl = await t.request({ method: 'GET', url: '/imports/customers/template.xlsx', cookie: as(head) });
    const res = await post(head, '/imports/customers/check', { fileName: 'blank.xlsx', fileBase64: Buffer.from(tpl.rawPayload).toString('base64') });
    expect(res.json().counts).toMatchObject({ ready: 0, skipped: 1 });
    expect(res.json().rows[0].reasons[0]).toMatch(/example row/);
  });
});

describe('C16 — Import customers: check, import, re-import, undo', () => {
  let file: string;
  let batchId: number;

  it('C16 — A good file: every row is checked with the form’s rules and shown green; nothing is saved yet', async () => {
    file = await xlsx(CUSTOMER_HEADERS, GOOD);
    const read = await post(head, '/imports/customers/read', { fileName: 'customers.xlsx', fileBase64: file });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ source: 'excel', rowCount: 5 });
    expect(read.json().mapping.gstin).toEqual({ column: 'GSTIN' });
    const res = await post(head, '/imports/customers/check', { fileName: 'customers.xlsx', fileBase64: file });
    expect(res.json().counts).toEqual({ ready: 5, problem: 0, exists: 0, skipped: 0 });
    expect(res.json().rows[1].note).toMatch(/further plant of the customer in row 2/);
    const { rows } = await t.pool.query('SELECT count(*)::int AS n FROM erp.customer');
    expect(rows[0].n).toBe(0);
  });

  it('C16 — Import saves the good rows as one batch: 4 customers, the 2-plant one with both plants, linked to its Tally ledger', async () => {
    const res = await post(head, '/imports/customers/commit', { fileName: 'customers.xlsx', fileBase64: file });
    expect(res.statusCode).toBe(201);
    batchId = res.json().batchId;
    expect(res.json()).toMatchObject({ imported: 5, exists: 0, problems: 0 });
    const { rows } = await t.pool.query(
      `SELECT c.legal_name, count(s.*)::int AS plants, bool_and(s.import_batch_id = $1) AS batch, c.import_batch_id = $1 AS cbatch,
              (SELECT t.name FROM erp.customer_ledger cl JOIN erp.tally_ledger t ON t.id = cl.ledger_id WHERE cl.customer_id = c.id AND cl.customer_site_id IS NULL) AS ledger
         FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id GROUP BY c.id ORDER BY c.legal_name`,
      [batchId],
    );
    expect(rows.map((r) => `${r.legal_name}:${r.plants}:${r.batch && r.cbatch}`)).toEqual([
      'DEMO Alpha Dies Pvt Ltd:2:true',
      'DEMO Beta Moulds:1:true',
      'DEMO Gamma Tools:1:true',
      'DEMO Unregistered Traders:1:true',
    ]);
    expect(rows[0].ledger).toBe('DEMO Alpha Dies');
    const beta = await t.pool.query(`SELECT s.credit_basis, s.credit_days FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Beta Moulds'`);
    expect(beta.rows[0]).toEqual({ credit_basis: 'advance', credit_days: null });
    const batch = await t.request({ method: 'GET', url: '/import-batches', cookie: as(head) });
    expect(batch.json().batches[0]).toMatchObject({ id: batchId, kind: 'customer', fileName: 'customers.xlsx', rowsInFile: 5, imported: 5, createdBy: 'DEMO Accounts Head', inUse: null });
    const log = await t.pool.query(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'customer' AND action = 'insert' AND reason = $1`, [`Import #${batchId}: customers.xlsx`]);
    expect(log.rows[0].n).toBe(4);
  });

  it('C16 — Re-uploading the same file does not make duplicates: every registered row is "already exists", the unregistered one a problem row (added on the screen instead)', async () => {
    const res = await post(head, '/imports/customers/check', { fileName: 'customers.xlsx', fileBase64: file });
    expect(res.json().counts).toEqual({ ready: 0, problem: 1, exists: 4, skipped: 0 });
    expect(res.json().rows[4].reasons[0]).toMatch(/^A similar unregistered customer already exists \(C-\d{5} DEMO Unregistered Traders\) — add this plant or customer on the screen instead\.$/);
    expect(res.json().rows[0].reasons[0]).toMatch(/^Already in the ERP: DEMO Alpha Dies Pvt Ltd \(C-\d{5}\) — DEMO Alpha Dies — Bhosari Plant\.$/);
    const again = await post(head, '/imports/customers/commit', { fileName: 'customers.xlsx', fileBase64: file });
    expect(again.statusCode).toBe(409);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM erp.customer')).rows[0].n).toBe(4);
  });

  it('C16 — A file with mixed errors: red rows give the reason in plain words; the good rows can be imported; the problem rows download as Excel with a Reason column', async () => {
    const D = gstin('27', 'AAACD1004D');
    const mixed = await xlsx(CUSTOMER_HEADERS, [
      customerRow('DEMO Delta Dies', D),
      customerRow('DEMO Wrong Digit Dies', badCheckDigit(gstin('27', 'AAACW1005E'))),
      customerRow('DEMO Delta Dies', D),
      customerRow('DEMO No City Dies', gstin('27', 'AAACN1006F'), { City: '' }),
      customerRow('DEMO Alpha Dies Pvt Ltd', A, { 'Plant name': 'DEMO Alpha Dies — Talegaon Plant' }),
      customerRow('DEMO Bad Phone', gstin('27', 'AAACP1007G'), { Mobile: '12345' }),
      customerRow('DEMO Bad State', null, { 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Atlantis' }),
    ]);
    const res = await post(head, '/imports/customers/check', { fileName: 'mixed.xlsx', fileBase64: mixed });
    const rows = res.json().rows as { rowNumber: number; status: string; reasons: string[]; note: string | null }[];
    const by = (n: number) => rows.find((r) => r.rowNumber === n)!;
    expect(res.json().counts).toEqual({ ready: 2, problem: 5, exists: 0, skipped: 0 });
    expect(by(3).reasons).toEqual(['GSTIN check digit wrong — please look for a typing mistake.']);
    expect(by(4).reasons).toEqual(['Same GSTIN and plant name as row 2.']);
    expect(by(5).reasons).toEqual(['Enter the city.']);
    expect(by(6)).toMatchObject({ status: 'ready', note: expect.stringMatching(/Adds a plant to DEMO Alpha Dies Pvt Ltd/) });
    expect(by(7).reasons[0]).toMatch(/10 digits and starts with 6, 7, 8 or 9/);
    expect(by(8).reasons).toEqual(['State “Atlantis” is not an Indian state name.']);

    const problems = await post(head, '/imports/customers/problems.xlsx', { fileName: 'mixed.xlsx', fileBase64: mixed });
    expect(problems.headers['content-disposition']).toMatch(/mixed-problem-rows\.xlsx/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(problems.rawPayload as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    const header = (ws.getRow(1).values as string[]).slice(1);
    expect(header.slice(-2)).toEqual(['Row in your file', 'Reason']);
    expect(ws.rowCount).toBe(6);
    expect(ws.getRow(2).getCell(header.length).value).toBe('GSTIN check digit wrong — please look for a typing mistake.');

    const commit = await post(head, '/imports/customers/commit', { fileName: 'mixed.xlsx', fileBase64: mixed });
    expect(commit.json()).toMatchObject({ imported: 2, problems: 5 });
    const alpha = await t.pool.query(`SELECT count(*)::int AS n FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.gstin = $1`, [A]);
    expect(alpha.rows[0].n).toBe(3);

    // Fixed and re-uploaded: the problem-rows file goes straight back in.
    const fixedWb = new ExcelJS.Workbook();
    await fixedWb.xlsx.load(problems.rawPayload as unknown as ArrayBuffer);
    const fws = fixedWb.worksheets[0]!;
    const col = (name: string) => header.indexOf(name) + 1;
    fws.getRow(2).getCell(col('GSTIN')).value = gstin('27', 'AAACW1005E');
    fws.getRow(4).getCell(col('City')).value = 'Nashik';
    const fixed = Buffer.from(await fixedWb.xlsx.writeBuffer()).toString('base64');
    const recheck = await post(head, '/imports/customers/check', { fileName: 'mixed-problem-rows.xlsx', fileBase64: fixed });
    expect(recheck.json().counts).toMatchObject({ ready: 2, exists: 1 }); // the duplicate row of Delta now already exists
  });

  it('C16 — A GSTIN already in the ERP under another name is refused, never attached to that customer', async () => {
    const file2 = await xlsx(CUSTOMER_HEADERS, [customerRow('DEMO Someone Else Pvt Ltd', A, { 'Plant name': 'DEMO Someone Else — Plant' })]);
    const res = await post(head, '/imports/customers/check', { fileName: 'wrong-name.xlsx', fileBase64: file2 });
    expect(res.json().counts).toMatchObject({ ready: 0, problem: 1 });
    expect(res.json().rows[0].reasons[0]).toMatch(/^This GSTIN belongs to DEMO Alpha Dies Pvt Ltd \(C-\d{5}\) in the ERP, but the file says “DEMO Someone Else Pvt Ltd”/);
  });

  it('C16 — Undo: Owners only; refused while a later import added a plant to one of its customers', async () => {
    expect((await post(head, `/import-batches/${batchId}/undo`, { reason: 'wrong file', version: await t.version('import_batch', batchId) })).statusCode).toBe(403);
    const second = (await t.request({ method: 'GET', url: '/import-batches', cookie: as(owner) })).json().batches[0];
    expect(second.fileName).toBe('mixed.xlsx');
    const refused = await post(owner, `/import-batches/${batchId}/undo`, { reason: 'wrong file', version: await t.version('import_batch', batchId) });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/DEMO Alpha Dies Pvt Ltd has a plant that was added after the import/);
    expect((await post(owner, `/import-batches/${second.id}/undo`, { reason: '', version: await t.version('import_batch', second.id) })).statusCode).toBe(400);
    const undo2 = await post(owner, `/import-batches/${second.id}/undo`, { reason: 'loaded by mistake', version: await t.version('import_batch', second.id) });
    expect(undo2.statusCode).toBe(200);
    expect(undo2.json().removed).toEqual({ customers: 1, plants: 2, vendors: 0, codes: 0, charges: 0, ledgers: 0, stockItems: 0, grades: 0, products: 0 });
  });

  it('C16 — Undo is refused once a record of the import is used on a document', async () => {
    await t.pool.query('CREATE TABLE erp.test_document (id int PRIMARY KEY, customer_id bigint REFERENCES erp.customer)');
    await t.pool.query(`INSERT INTO erp.test_document SELECT 1, id FROM erp.customer WHERE legal_name = 'DEMO Beta Moulds'`);
    const list = await t.request({ method: 'GET', url: '/import-batches', cookie: as(owner) });
    expect(list.json().batches.find((b: { id: number }) => b.id === batchId).inUse).toMatch(/already used \(test document\)/);
    const res = await post(owner, `/import-batches/${batchId}/undo`, { reason: 'wrong file', version: await t.version('import_batch', batchId) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('This import cannot be undone: one of its records is already used (test document)');
    await t.pool.query('DROP TABLE erp.test_document');
  });

  it('C16 — Undo of an unused import removes only that batch’s rows, and the undo is logged', async () => {
    const before = (await t.pool.query('SELECT count(*)::int AS n FROM erp.customer')).rows[0].n;
    const undo1 = await post(owner, `/import-batches/${batchId}/undo`, { reason: 'wrong file', version: await t.version('import_batch', batchId) });
    expect(undo1.statusCode).toBe(200);
    expect(undo1.json().removed).toMatchObject({ customers: 4, plants: 5, vendors: 0, codes: 0, charges: 0, stockItems: 0 });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM erp.customer')).rows[0].n).toBe(before - 4);
    const b = (await t.request({ method: 'GET', url: '/import-batches', cookie: as(owner) })).json().batches.find((x: { id: number }) => x.id === batchId);
    expect(b).toMatchObject({ undoneBy: 'DEMO Owner', undoReason: 'wrong file' });
    const log = await t.pool.query(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'customer' AND action = 'delete' AND reason = $1`, [`Import #${batchId} undone: wrong file`]);
    expect(log.rows[0].n).toBe(4);
    expect((await post(owner, `/import-batches/${batchId}/undo`, { reason: 'again', version: await t.version('import_batch', batchId) })).json().error).toMatch(/already undone/);
  });

  it('C16 — Undo is refused when a contact was added by hand after the import (it would be lost)', async () => {
    const small = await xlsx(CUSTOMER_HEADERS, [customerRow('DEMO Hand Contact Dies', gstin('27', 'AAACH1013N'))]);
    const commit = await post(head, '/imports/customers/commit', { fileName: 'small.xlsx', fileBase64: small });
    expect(commit.statusCode).toBe(201);
    const { rows } = await t.pool.query(`SELECT c.id, s.id AS site FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE c.legal_name = 'DEMO Hand Contact Dies'`);
    const added = await post(head, `/customers/${rows[0].id}/plants/${rows[0].site}/contacts`, { contact: { name: 'DEMO New Buyer', mobile: '9000000009' } });
    expect(added.statusCode).toBe(201);
    const res = await post(owner, `/import-batches/${commit.json().batchId}/undo`, { reason: 'wrong file', version: await t.version('import_batch', commit.json().batchId) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('This import cannot be undone: an address or contact was added to one of its records after the import');
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.contact WHERE name = 'DEMO New Buyer'`)).rows[0].n).toBe(1);
  });
});

describe('C16 / V12 — Tally files', () => {
  it('C16 — Tally’s ledger list exported to XML: Sundry Debtors are read, other groups skipped, the column mapping is shown and can be changed', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDATA>
 <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="DEMO Tally Dies &amp; Moulds" RESERVEDNAME="">
  <ADDRESS.LIST TYPE="String"><ADDRESS>Shed 4, Bhosari MIDC</ADDRESS><ADDRESS>Near Telco Road</ADDRESS></ADDRESS.LIST>
  <PARENT>Sundry Debtors</PARENT><PARTYGSTIN>${gstin('27', 'AAACT1008H')}</PARTYGSTIN><LEDSTATENAME>Maharashtra</LEDSTATENAME>
  <PINCODE>411026</PINCODE><LEDGERMOBILE>9000000003</LEDGERMOBILE><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD><CREDITLIMIT>-250000.00</CREDITLIMIT>
 </LEDGER></TALLYMESSAGE>
 <TALLYMESSAGE><LEDGER NAME="DEMO Sales Account"><PARENT>Sales Accounts</PARENT></LEDGER></TALLYMESSAGE>
</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const fileBase64 = Buffer.from(`\uFEFF${xml}`, 'utf16le').toString('base64');
    const read = await post(head, '/imports/customers/read', { fileName: 'Master.xml', fileBase64 });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ source: 'tally_xml', rowCount: 2 });
    const mapping = read.json().mapping;
    expect(mapping).toMatchObject({ name: { column: 'Name' }, gstin: { column: 'GSTIN' }, group: { column: 'Group' }, tallyLedger: { column: 'Name' }, city: null });
    const check1 = await post(head, '/imports/customers/check', { fileName: 'Master.xml', fileBase64, mapping });
    expect(check1.json().rows[0].reasons).toEqual(['Enter the city.']);
    expect(check1.json().rows[1]).toMatchObject({ status: 'skipped', reasons: ['Tally group is “Sales Accounts”, not Sundry Debtors.'] });
    // The owner fills the missing city for every row on the mapping screen.
    const fixedMapping = { ...mapping, city: { value: 'Pune' } };
    const check2 = await post(head, '/imports/customers/check', { fileName: 'Master.xml', fileBase64, mapping: fixedMapping });
    expect(check2.json().counts).toEqual({ ready: 1, problem: 0, exists: 0, skipped: 1 });
    const commit = await post(head, '/imports/customers/commit', { fileName: 'Master.xml', fileBase64, mapping: fixedMapping });
    expect(commit.statusCode).toBe(201);
    const { rows } = await t.pool.query(
      `SELECT c.legal_name, s.credit_days, s.credit_limit::float8 AS lim, a.line1, a.line2, a.city,
              (SELECT t.name FROM erp.customer_ledger cl JOIN erp.tally_ledger t ON t.id = cl.ledger_id WHERE cl.customer_id = c.id) AS ledger, b.source
         FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id JOIN erp.address a ON a.customer_site_id = s.id AND a.kind = 'billing'
         JOIN erp.import_batch b ON b.id = c.import_batch_id WHERE c.legal_name LIKE 'DEMO Tally%'`,
    );
    expect(rows[0]).toEqual({ legal_name: 'DEMO Tally Dies & Moulds', credit_days: 30, lim: 250000, line1: 'Shed 4, Bhosari MIDC', line2: 'Near Telco Road', city: 'Pune', ledger: 'DEMO Tally Dies & Moulds', source: 'tally_xml' });
  });

  it('C16 — Tally’s ledger list exported to Excel, with its title lines: the header row is found and mapped', async () => {
    const headers = ['Particulars', 'Under', 'Address', 'PIN Code', 'State', 'GSTIN/UIN', 'Mobile No', 'Credit Period'];
    const file = await xlsx(headers, [
      { Particulars: 'DEMO Excel Tally Dies', Under: 'Sundry Debtors', Address: 'Plot 2', 'PIN Code': '411019', State: 'Maharashtra', 'GSTIN/UIN': gstin('27', 'AAACE1009J'), 'Mobile No': '9000000004', 'Credit Period': '15 Days' },
    ], ['DEMO SUMAN STEELS (company name line)', 'List of Ledgers', '1-Apr-26 to 31-Mar-27'], 'Ledgers');
    const read = await post(head, '/imports/customers/read', { fileName: 'ledgers.xlsx', fileBase64: file });
    expect(read.json()).toMatchObject({ source: 'tally_excel', rowCount: 1 });
    expect(read.json().mapping).toMatchObject({ name: { column: 'Particulars' }, group: { column: 'Under' }, gstin: { column: 'GSTIN/UIN' }, pincode: { column: 'PIN Code' }, mobile: { column: 'Mobile No' }, creditDays: { column: 'Credit Period' } });
    const check = await post(head, '/imports/customers/check', { fileName: 'ledgers.xlsx', fileBase64: file, mapping: { ...read.json().mapping, city: { value: 'Pune' } } });
    expect(check.json().counts.ready).toBe(1);
  });
});

describe('C16 / V12 — Only a Tally file has its values turned round; our template goes to the form’s rules as written', () => {
  it('C09 / C16 — Our template: a credit limit of -1000 is a problem row ("Credit limit cannot be negative"), never turned into 1000', async () => {
    const fileBase64 = await xlsx(CUSTOMER_HEADERS, [
      customerRow('DEMO Minus Dies', gstin('27', 'AAACM5001M'), { 'Credit limit (₹)': -1000 }),
      customerRow('DEMO Minus Text Dies', gstin('27', 'AAACM5002M'), { 'Credit limit (₹)': '-500000.00 Dr' }),
      customerRow('DEMO Days Text Dies', gstin('27', 'AAACM5003M'), { 'Credit days (or Advance)': '45 days' }),
      customerRow('DEMO No Contact Dies', gstin('27', 'AAACM5004M'), { 'Contact person': '' }),
      customerRow('DEMO Maybe Dies', gstin('27', 'AAACM5005M'), { 'Unregistered (Yes/No)': 'Regular' }),
      customerRow('DEMO Plain Dies', gstin('27', 'AAACM5006M')),
    ]);
    const check = (await post(head, '/imports/customers/check', { fileName: 'template-signs.xlsx', fileBase64 })).json();
    expect(check.counts).toEqual({ ready: 1, problem: 5, exists: 0, skipped: 0 });
    expect(check.rows[0].reasons).toEqual(['Credit limit cannot be negative.']);
    expect(check.rows[1].reasons).toEqual(['Credit limit cannot be negative.']);
    expect(check.rows[2].reasons).toEqual(['Credit days must be a whole number from 1 to 365.']);
    expect(check.rows[3].reasons).toEqual(['Contact person missing for the mobile or email given.']);
    expect(check.rows[4].reasons).toEqual(['Unregistered must be Yes or No, not “Regular”.']);
  });

  it('C09 / C16 — Tally XML: a credit limit written "-500000.00 Dr" is ₹500000.00; "45 Days" is 45 days', async () => {
    const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
 <TALLYMESSAGE><LEDGER NAME="DEMO Tally Sign Dies"><PARENT>Sundry Debtors</PARENT><PARTYGSTIN>${gstin('27', 'AAACM5007M')}</PARTYGSTIN>
  <ADDRESS.LIST><ADDRESS>Shed 9</ADDRESS></ADDRESS.LIST><PINCODE>411026</PINCODE><BILLCREDITPERIOD>45 Days</BILLCREDITPERIOD><CREDITLIMIT>-500000.00 Dr</CREDITLIMIT>
 </LEDGER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const fileBase64 = Buffer.from(xml).toString('base64');
    const mapping = { ...(await post(head, '/imports/customers/read', { fileName: 'sign.xml', fileBase64 })).json().mapping, city: { value: 'Pune' } };
    const check = (await post(head, '/imports/customers/check', { fileName: 'sign.xml', fileBase64, mapping })).json();
    expect(check.counts.ready, JSON.stringify(check.rows)).toBe(1);
    expect((await post(head, '/imports/customers/commit', { fileName: 'sign.xml', fileBase64, mapping })).statusCode).toBe(201);
    const { rows } = await t.pool.query(`SELECT s.credit_limit::text AS l, s.credit_days AS d FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE c.legal_name = 'DEMO Tally Sign Dies'`);
    expect(rows[0]).toEqual({ l: '500000.00', d: 45 });
  });

  it('C09 / C16 — Tally’s ledger list in Excel: a credit limit written "-500000.00 Dr" is ₹500000.00 too', async () => {
    const headers = ['Particulars', 'Under', 'Address', 'PIN Code', 'State', 'GSTIN/UIN', 'Mobile No', 'Credit Period', 'Credit Limit'];
    const file = await xlsx(headers, [
      { Particulars: 'DEMO Excel Sign Dies', Under: 'Sundry Debtors', Address: 'Plot 3', 'PIN Code': '411019', State: 'Maharashtra', 'GSTIN/UIN': gstin('27', 'AAACM5008M'), 'Mobile No': '9000000004', 'Credit Period': '15 Days', 'Credit Limit': '-500000.00 Dr' },
    ], ['DEMO SUMAN STEELS (company name line)', 'List of Ledgers'], 'Ledgers');
    const read = (await post(head, '/imports/customers/read', { fileName: 'ledgers-sign.xlsx', fileBase64: file })).json();
    expect(read.source).toBe('tally_excel');
    const mapping = { ...read.mapping, city: { value: 'Pune' } };
    expect((await post(head, '/imports/customers/check', { fileName: 'ledgers-sign.xlsx', fileBase64: file, mapping })).json().counts.ready).toBe(1);
    expect((await post(head, '/imports/customers/commit', { fileName: 'ledgers-sign.xlsx', fileBase64: file, mapping })).statusCode).toBe(201);
    const { rows } = await t.pool.query(`SELECT s.credit_limit::text AS l, s.credit_days AS d FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE c.legal_name = 'DEMO Excel Sign Dies'`);
    expect(rows[0]).toEqual({ l: '500000.00', d: 15 });
  });

  it('V12 — Import vendors from Tally XML: types are set for every row on the mapping screen; same GSTIN in the file is refused; a similar name warns', async () => {
    const base = await post(owner, '/vendors', { legalName: 'DEMO Konkan Steel Mills', typeIds: [typeId('Supplier')], gstin: gstin('27', 'AAACK1010K') });
    expect(base.statusCode).toBe(201);
    const g = gstin('24', 'AAACM1011L');
    const ledger = (name: string, gst: string) => `<TALLYMESSAGE><LEDGER NAME="${name}"><PARENT>Sundry Creditors</PARENT><PARTYGSTIN>${gst}</PARTYGSTIN><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD></LEDGER></TALLYMESSAGE>`;
    const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>${ledger('DEMO Konkan Steel Mill', g)}${ledger('DEMO Konkan Copy', g)}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const fileBase64 = Buffer.from(xml).toString('base64');
    const read = await post(head, '/imports/vendors/read', { fileName: 'creditors.xml', fileBase64 });
    const noTypes = await post(head, '/imports/vendors/check', { fileName: 'creditors.xml', fileBase64, mapping: read.json().mapping });
    expect(noTypes.json().rows[0].reasons[0]).toMatch(/^Types missing: write one or more of Supplier, Machining & Grinding, Transporter/);
    const mapping = { ...read.json().mapping, types: { value: 'Supplier' } };
    const res = await post(head, '/imports/vendors/check', { fileName: 'creditors.xml', fileBase64, mapping });
    expect(res.json().counts).toEqual({ ready: 1, problem: 1, exists: 0, skipped: 0 });
    expect(res.json().rows[0].note).toMatch(/Similar name already in the ERP: DEMO Konkan Steel Mills/);
    expect(res.json().rows[1].reasons).toEqual(['Same GSTIN as row 1.']);
    const commit = await post(head, '/imports/vendors/commit', { fileName: 'creditors.xml', fileBase64, mapping });
    expect(commit.json()).toMatchObject({ imported: 1 });
    const again = await post(head, '/imports/vendors/check', { fileName: 'creditors.xml', fileBase64, mapping });
    expect(again.json().counts).toMatchObject({ ready: 0, exists: 2 });
  });
});

describe('C16 / V12 — Unregistered parties in an import are never joined automatically (owner, 24 Oct 2026)', () => {
  const unregCustomer = (name: string, city: string, pin: string, plantName = `${name} — ${city}`) =>
    customerRow(name, null, { 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Maharashtra', 'Plant name': plantName, City: city, 'PIN code': pin });
  const VENDOR_COLS = ['Vendor name', 'Unregistered (Yes/No)', 'State (for unregistered)', 'Types', 'Address line 1', 'City', 'PIN code'];
  const unregVendor = (name: string, city: string, pin: string) => ({ 'Vendor name': name, 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Maharashtra', Types: 'grinding', 'Address line 1': 'Gala 9', City: city, 'PIN code': pin });
  const where = 'add this plant or customer on the screen instead.';

  it('C16 — Two unregistered rows with the same name and state are both problem rows, whatever their city or PIN; nothing is joined', async () => {
    const fileBase64 = await xlsx(CUSTOMER_HEADERS, [
      unregCustomer('DEMO Same Pin Tools', 'Pimpri', '411018'),
      unregCustomer('DEMO Same Pin Tools', 'Pimpri Colony', '411018'),
      unregCustomer('DEMO Two Towns Tools', 'Satara', '415004'),
      unregCustomer('DEMO Two Towns Tools', 'Sangli', '416416'),
      unregCustomer('DEMO Alone Tools', 'Karad', '415110'),
    ]);
    const res = (await post(head, '/imports/customers/check', { fileName: 'unreg-file.xlsx', fileBase64 })).json();
    expect(res.counts).toEqual({ ready: 1, problem: 4, exists: 0, skipped: 0 });
    expect(res.rows.map((r: { reasons: string[] }) => r.reasons[0] ?? null)).toEqual([
      `A similar unregistered customer is in row 3 — ${where}`,
      `A similar unregistered customer is in row 2 — ${where}`,
      `A similar unregistered customer is in row 5 — ${where}`,
      `A similar unregistered customer is in row 4 — ${where}`,
      null,
    ]);
    expect((await post(head, '/imports/customers/commit', { fileName: 'unreg-file.xlsx', fileBase64 })).json()).toMatchObject({ imported: 1, problems: 4 });
    const { rows } = await t.pool.query(`SELECT legal_name FROM erp.customer WHERE legal_name IN ('DEMO Same Pin Tools', 'DEMO Two Towns Tools', 'DEMO Alone Tools')`);
    expect(rows).toEqual([{ legal_name: 'DEMO Alone Tools' }]);
  });

  it('C16 — Rows that match unregistered customers in the ERP are problem rows naming them: ERP A Pune 411026 and B Mumbai 400002; rows Pune 411026 and Pune 400002 are both problems', async () => {
    // A and B are added on the form, whose rule (name + state + city or PIN) lets them be two customers.
    const made: string[] = [];
    for (const [city, pin] of [['Pune', '411026'], ['Mumbai', '400002']] as const) {
      const res = await post(owner, '/customers', {
        legalName: 'DEMO Two Way Tools', unregistered: true, gstin: null, stateCode: '27',
        plants: [{ plantName: `DEMO Two Way Tools — ${city}`, creditBasis: 'credit', creditDays: 30, creditLimit: '100000', billing: { line1: 'Plot 3', city, pincode: pin }, deliverySameAsBilling: true, contact: { name: 'DEMO Buyer', mobile: '9000000001' } }],
      });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
      made.push(`${res.json().code} DEMO Two Way Tools`);
    }
    const fileBase64 = await xlsx(CUSTOMER_HEADERS, [
      unregCustomer('DEMO Two Way Tools', 'Pune', '411026', 'DEMO Two Way Tools — Hinjewadi'),
      unregCustomer('DEMO Two Way Tools', 'Pune', '400002', 'DEMO Two Way Tools — Wakad'),
    ]);
    const res = (await post(head, '/imports/customers/check', { fileName: 'unreg-erp.xlsx', fileBase64 })).json();
    expect(res.counts).toEqual({ ready: 0, problem: 2, exists: 0, skipped: 0 });
    expect(res.rows[0].reasons).toEqual([`A similar unregistered customer already exists (${made.join(', ')}) and is in row 3 — ${where}`]);
    expect(res.rows[1].reasons).toEqual([`A similar unregistered customer already exists (${made.join(', ')}) and is in row 2 — ${where}`]);
    // One row alone, matching one customer in the ERP by name and state only (another city and PIN): a problem too.
    const one = (await post(head, '/imports/customers/check', { fileName: 'unreg-erp-one.xlsx', fileBase64: await xlsx(CUSTOMER_HEADERS, [unregCustomer('DEMO Two Way Tools', 'Nashik', '422010')]) })).json();
    expect(one.rows[0].reasons).toEqual([`A similar unregistered customer already exists (${made.join(', ')}) — ${where}`]);
    const { rows } = await t.pool.query(`SELECT count(*)::int AS n FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Two Way Tools'`);
    expect(rows[0].n).toBe(2);
  });

  it('V12 — Unregistered vendors: the same name and state twice in a file, or as a vendor in the ERP, is a problem row; another name imports as new', async () => {
    const first = await xlsx(VENDOR_COLS, [unregVendor('DEMO Two Way Works', 'Pune', '411026'), unregVendor('DEMO Two Way Works', 'Mumbai', '400002'), unregVendor('DEMO Lone Works', 'Pune', '411026')], [], 'Vendors');
    const res = (await post(head, '/imports/vendors/check', { fileName: 'unreg-v.xlsx', fileBase64: first })).json();
    expect(res.rows.map((r: { status: string }) => r.status)).toEqual(['problem', 'problem', 'ready']);
    expect(res.rows[0].reasons).toEqual(['A similar unregistered vendor is in row 3 — add this vendor on the screen instead.']);
    expect((await post(head, '/imports/vendors/commit', { fileName: 'unreg-v.xlsx', fileBase64: first })).json()).toMatchObject({ imported: 1, problems: 2 });
    const again = (await post(head, '/imports/vendors/check', { fileName: 'unreg-v2.xlsx', fileBase64: await xlsx(VENDOR_COLS, [unregVendor('DEMO Lone Works', 'Satara', '415004')], [], 'Vendors') })).json();
    expect(again.rows[0].status).toBe('problem');
    expect(again.rows[0].reasons[0]).toMatch(/^A similar unregistered vendor already exists \(V-\d{5} DEMO Lone Works\) — add this vendor on the screen instead\.$/);
  });

  it('C16 / V12 — Registered rows are unchanged: the same GSTIN on two rows makes one customer with two plants', async () => {
    const g = gstin('27', 'AAACW6001W');
    const fileBase64 = await xlsx(CUSTOMER_HEADERS, [customerRow('DEMO Registered Two Plants', g, { 'Plant name': 'DEMO Registered — One' }), customerRow('DEMO Registered Two Plants', g, { 'Plant name': 'DEMO Registered — Two', City: 'Chakan', 'PIN code': '410501' })]);
    const res = (await post(head, '/imports/customers/check', { fileName: 'reg-two.xlsx', fileBase64 })).json();
    expect(res.counts).toEqual({ ready: 2, problem: 0, exists: 0, skipped: 0 });
    expect(res.rows[1].note).toBe('A further plant of the customer in row 2.');
  });

  it('V12 — Two unregistered vendors in one file with the same PAN: the second is a problem row; the other vendors still import', async () => {
    const headers = ['Vendor name', 'Unregistered (Yes/No)', 'State (for unregistered)', 'PAN (unregistered only)', 'Types', 'Address line 1', 'City', 'PIN code'];
    const row = (name: string, pan: string, city: string, pin: string) => ({ 'Vendor name': name, 'Unregistered (Yes/No)': 'Yes', 'State (for unregistered)': 'Maharashtra', 'PAN (unregistered only)': pan, Types: 'machining', 'Address line 1': 'Shed 4', City: city, 'PIN code': pin });
    const fileBase64 = await xlsx(
      headers,
      [row('DEMO Pan One Works', 'AAAPP1030P', 'Satara', '415004'), row('DEMO Pan Two Works', 'AAAPP1030P', 'Sangli', '416416'), row('DEMO Pan Three Works', 'AAAPP1031P', 'Karad', '415110')],
      [],
      'Vendors',
    );
    const res = await post(head, '/imports/vendors/check', { fileName: 'pan-reuse.xlsx', fileBase64 });
    expect(res.json().counts).toMatchObject({ ready: 2, problem: 1 });
    expect(res.json().rows[1].reasons).toEqual(["Same PAN as row 2 (AAAPP1030P): an unregistered vendor's PAN is unique."]);
    const commit = await post(head, '/imports/vendors/commit', { fileName: 'pan-reuse.xlsx', fileBase64 });
    expect(commit.statusCode).toBe(201);
    expect(commit.json()).toMatchObject({ imported: 2, problems: 1 });
  });
});

describe('C14 / C16 — Tally ledgers on plants', () => {
  const ledgerFile = (gst: string, name: string, ledgers: string[]) =>
    xlsx(CUSTOMER_HEADERS, ledgers.map((l, n) => customerRow(name, gst, { 'Plant name': `${name} — Plant ${n + 1}`, 'Tally ledger name': l })));

  it('C14 / C16 — Ledgers A, A and blank on three plants of a new customer: the second A is a problem row with a plain reason; the rest import', async () => {
    const fileBase64 = await ledgerFile(gstin('27', 'AAACD1020D'), 'DEMO Ledger Split Dies', ['DEMO Split A', 'DEMO Split A', '']);
    const res = await post(head, '/imports/customers/check', { fileName: 'ledgers-aa-blank.xlsx', fileBase64 });
    expect(res.json().counts).toEqual({ ready: 2, problem: 1, exists: 0, skipped: 0 });
    expect(res.json().rows[1].reasons).toEqual(['Tally ledger “DEMO Split A” is named on two plants of this customer (rows 2 and 3); give each plant its own ledger, or the same ledger on every plant.']);
    const commit = await post(head, '/imports/customers/commit', { fileName: 'ledgers-aa-blank.xlsx', fileBase64 });
    expect(commit.statusCode).toBe(201);
    expect(commit.json()).toMatchObject({ imported: 2, problems: 1 });
  });

  it('C14 / C16 — Ledgers A, A and B on three plants of a new customer: the second A is a problem row; A and B are linked plant-wise', async () => {
    const fileBase64 = await ledgerFile(gstin('27', 'AAACE1021E'), 'DEMO Ledger Mix Dies', ['DEMO Mix A', 'DEMO Mix A', 'DEMO Mix B']);
    const res = await post(head, '/imports/customers/check', { fileName: 'ledgers-aab.xlsx', fileBase64 });
    expect(res.json().counts).toEqual({ ready: 2, problem: 1, exists: 0, skipped: 0 });
    expect(res.json().rows[1].reasons[0]).toMatch(/“DEMO Mix A” is named on two plants of this customer \(rows 2 and 3\)/);
    expect((await post(head, '/imports/customers/commit', { fileName: 'ledgers-aab.xlsx', fileBase64 })).statusCode).toBe(201);
    const { rows } = await t.pool.query(
      `SELECT t.name, cl.customer_site_id IS NOT NULL AS plant_wise FROM erp.customer_ledger cl JOIN erp.tally_ledger t ON t.id = cl.ledger_id
        JOIN erp.customer c ON c.id = cl.customer_id WHERE c.legal_name = 'DEMO Ledger Mix Dies' ORDER BY t.name`,
    );
    expect(rows).toEqual([{ name: 'DEMO Mix A', plant_wise: true }, { name: 'DEMO Mix B', plant_wise: true }]);
  });

  it('C14 / C16 — Ledger A on every plant of a new customer is linked once, at customer level', async () => {
    const fileBase64 = await ledgerFile(gstin('27', 'AAACF1022F'), 'DEMO Ledger Same Dies', ['DEMO Same L', 'DEMO Same L']);
    expect((await post(head, '/imports/customers/check', { fileName: 'ledgers-same.xlsx', fileBase64 })).json().counts).toMatchObject({ ready: 2, problem: 0 });
    expect((await post(head, '/imports/customers/commit', { fileName: 'ledgers-same.xlsx', fileBase64 })).statusCode).toBe(201);
    const { rows } = await t.pool.query(
      `SELECT count(*)::int AS n, bool_and(cl.customer_site_id IS NULL) AS customer_level FROM erp.customer_ledger cl JOIN erp.customer c ON c.id = cl.customer_id WHERE c.legal_name = 'DEMO Ledger Same Dies'`,
    );
    expect(rows[0]).toEqual({ n: 1, customer_level: true });
  });

  it('C16 — Check and Import agree: after a green check, one customer with clashing ledgers never rolls back the others; every green row is imported', async () => {
    const rowsIn = [
      customerRow('DEMO Good One Dies', gstin('27', 'AAACH1024H'), { 'Plant name': 'DEMO Good One Dies', 'Tally ledger name': 'DEMO Good One' }),
      ...['DEMO Clash L', 'DEMO Clash L', ''].map((l, n) => customerRow('DEMO Clash Dies', gstin('27', 'AAACG1023G'), { 'Plant name': `DEMO Clash Dies — Plant ${n + 1}`, 'Tally ledger name': l })),
      customerRow('DEMO Good Two Dies', gstin('27', 'AAACJ1025J'), { 'Plant name': 'DEMO Good Two Dies', 'Tally ledger name': 'DEMO Good Two' }),
    ];
    const fileBase64 = await xlsx(CUSTOMER_HEADERS, rowsIn);
    const check = (await post(head, '/imports/customers/check', { fileName: 'mixed-ledgers.xlsx', fileBase64 })).json();
    const green = check.rows.filter((r: { status: string }) => r.status === 'ready').map((r: { rowNumber: number }) => r.rowNumber);
    expect(check.counts).toEqual({ ready: 4, problem: 1, exists: 0, skipped: 0 });
    const commit = await post(head, '/imports/customers/commit', { fileName: 'mixed-ledgers.xlsx', fileBase64 });
    expect(commit.statusCode).toBe(201);
    expect(commit.json()).toMatchObject({ imported: green.length, problems: 1 });
    const { rows } = await t.pool.query(`SELECT legal_name, (SELECT count(*)::int FROM erp.customer_site s WHERE s.customer_id = c.id) AS plants FROM erp.customer c WHERE legal_name IN ('DEMO Good One Dies', 'DEMO Clash Dies', 'DEMO Good Two Dies') ORDER BY legal_name`);
    expect(rows).toEqual([
      { legal_name: 'DEMO Clash Dies', plants: 2 },
      { legal_name: 'DEMO Good One Dies', plants: 1 },
      { legal_name: 'DEMO Good Two Dies', plants: 1 },
    ]);
  });
});

describe('C16 — Money in an imported file is exact', () => {
  it('C09 / C16 — Credit limits typed as Excel numbers or text keep every paisa (300000.10, 300000.15, 0.01, 99999999.99); a third decimal is a problem row, never rounded', async () => {
    const limits: [string, number | string, string | null][] = [
      ['DEMO Exact One', 300000.1, '300000.10'],
      ['DEMO Exact Two', 300000.15, '300000.15'],
      ['DEMO Exact Three', 0.01, '0.01'],
      ['DEMO Exact Four', '99999999.99', '99999999.99'],
      ['DEMO Exact Five', 300000.105, null],
    ];
    const rowsIn = limits.map(([name, limit], n) => customerRow(name, gstin('27', `AAACX${3001 + n}X`), { 'Credit limit (₹)': limit }));
    const fileBase64 = await xlsx(CUSTOMER_HEADERS, rowsIn);
    const check = (await post(head, '/imports/customers/check', { fileName: 'exact.xlsx', fileBase64 })).json();
    expect(check.counts).toEqual({ ready: 4, problem: 1, exists: 0, skipped: 0 });
    expect(check.rows[4].reasons).toContain('Credit limit 300000.105 has more than 2 decimals — round it in Excel to 300000.11.');
    expect((await post(head, '/imports/customers/commit', { fileName: 'exact.xlsx', fileBase64 })).statusCode).toBe(201);
    for (const [name, , stored] of limits.filter((l) => l[2])) {
      const { rows } = await t.pool.query(`SELECT s.credit_limit::text AS l FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE c.legal_name = $1`, [name]);
      expect(rows[0].l).toBe(stored);
    }
  });

  it('C09 / C16 — An Excel credit-limit cell is read from its stored value, never rounded: number, number shown as 0.00, formula result and text', async () => {
    // Each cell as Excel stores it. 300000.1000000001 looks like 300000.10 on screen; 100000.1*3 is 300000.30000000005.
    const cells: [string, ExcelJS.CellValue, string | null, string | null][] = [
      ['DEMO Cell Hidden Decimals', JSON.parse('300000.1000000001') as number, null, 'Credit limit 300000.1000000001 has more than 2 decimals — round it in Excel to 300000.10.'],
      ['DEMO Cell Number', 300000.1, null, null],
      ['DEMO Cell Shown Two Decimals', 300000.1, '0.00', null],
      ['DEMO Cell Formula Exact', { formula: '150000.05*2', result: 300000.1 } as ExcelJS.CellFormulaValue, '0.00', null],
      ['DEMO Cell Formula Noise', { formula: '100000.1*3', result: 100000.1 * 3 } as ExcelJS.CellFormulaValue, '0.00', 'Credit limit 300000.30000000005 has more than 2 decimals — round it in Excel to 300000.30.'],
      ['DEMO Cell Text', '300000.10', '@', null],
    ];
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Customers');
    ws.addRow(CUSTOMER_HEADERS);
    const limitCol = CUSTOMER_HEADERS.indexOf('Credit limit (₹)') + 1;
    cells.forEach(([name, value, numFmt], n) => {
      const row = customerRow(name, gstin('27', `AAACY${4001 + n}Y`), { 'Credit limit (₹)': undefined });
      const added = ws.addRow(CUSTOMER_HEADERS.map((h) => (row as Record<string, unknown>)[h] ?? null));
      const cell = added.getCell(limitCol);
      cell.value = value;
      if (numFmt) cell.numFmt = numFmt;
    });
    const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const check = (await post(head, '/imports/customers/check', { fileName: 'cells.xlsx', fileBase64 })).json();
    expect(check.counts).toEqual({ ready: 4, problem: 2, exists: 0, skipped: 0 });
    cells.forEach(([, , , reason], n) => {
      if (reason) expect(check.rows[n].reasons).toEqual([reason]);
      else expect(check.rows[n].status).toBe('ready');
    });
    const commit = await post(head, '/imports/customers/commit', { fileName: 'cells.xlsx', fileBase64 });
    expect(commit.statusCode).toBe(201);
    expect(commit.json()).toMatchObject({ imported: 4, problems: 2 });
    const { rows } = await t.pool.query(`SELECT c.legal_name, s.credit_limit::text AS l FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE c.legal_name LIKE 'DEMO Cell %' ORDER BY c.legal_name`);
    expect(rows).toEqual([
      { legal_name: 'DEMO Cell Formula Exact', l: '300000.10' },
      { legal_name: 'DEMO Cell Number', l: '300000.10' },
      { legal_name: 'DEMO Cell Shown Two Decimals', l: '300000.10' },
      { legal_name: 'DEMO Cell Text', l: '300000.10' },
    ]);
  });
});

describe('C16 / V12 — Safe files', () => {
  it('C16 — Formulas are read as their values', async () => {
    const row = customerRow('DEMO Formula Dies', gstin('27', 'AAACF1012M'), { 'Credit days (or Advance)': { formula: '15*2', result: 30 } as ExcelJS.CellFormulaValue });
    const file = await xlsx(CUSTOMER_HEADERS, [row]);
    const res = await post(head, '/imports/customers/check', { fileName: 'f.xlsx', fileBase64: file });
    expect(res.json().counts.ready).toBe(1);
  });

  it('C16 — Only .xlsx and .xml files of at most 5 MB are accepted', async () => {
    const csv = await post(head, '/imports/customers/read', { fileName: 'customers.csv', fileBase64: Buffer.from('a,b').toString('base64') });
    expect(csv.json().error).toMatch(/Only Excel \(\.xlsx\) files and Tally XML/);
    const fake = await post(head, '/imports/customers/read', { fileName: 'customers.xlsx', fileBase64: Buffer.from('not a zip').toString('base64') });
    expect(fake.json().error).toMatch(/not an Excel .xlsx file/);
    const big = await post(head, '/imports/customers/read', { fileName: 'big.xml', fileBase64: Buffer.alloc(5 * 1024 * 1024 + 10, 32).toString('base64') });
    expect(big.statusCode).toBe(400);
    expect(big.json().error).toMatch(/larger than 5 MB/);
    const entity = await post(head, '/imports/customers/read', { fileName: 'x.xml', fileBase64: Buffer.from('<!DOCTYPE x [<!ENTITY a "b">]><x/>').toString('base64') });
    expect(entity.json().error).toMatch(/not a Tally export/);
  });

  it('Permissions — Sales cannot import, download the template or undo an import', async () => {
    const file = await xlsx(CUSTOMER_HEADERS, GOOD.slice(0, 1));
    expect((await post(sales, '/imports/customers/check', { fileName: 'c.xlsx', fileBase64: file })).statusCode).toBe(403);
    expect((await post(sales, '/imports/customers/commit', { fileName: 'c.xlsx', fileBase64: file })).statusCode).toBe(403);
    expect((await t.request({ method: 'GET', url: '/imports/vendors/template.xlsx', cookie: as(sales) })).statusCode).toBe(403);
    expect((await post(sales, '/import-batches/1/undo', { reason: 'x', version: await t.version('import_batch', 1) })).statusCode).toBe(403);
  });

  it('C16 — 2,000 rows are checked in under 10 seconds', async () => {
    const rows: Row[] = [];
    for (let i = 0; i < 2000; i++) {
      const pan = `AABCZ${String(i).padStart(4, '0')}Q`;
      rows.push(customerRow(`DEMO Bulk Customer ${i}`, gstin('27', pan), { 'Tally ledger name': `DEMO Bulk Customer ${i}` }));
    }
    const file = await xlsx(CUSTOMER_HEADERS, rows);
    const started = Date.now();
    const res = await post(head, '/imports/customers/check', { fileName: 'bulk.xlsx', fileBase64: file });
    const ms = Date.now() - started;
    expect(res.json().counts.ready).toBe(2000);
    expect(ms).toBeLessThan(10_000);
  }, 60_000);
});

describe('C16 / V12 — Import saves exactly what was checked', () => {
  const headers = ['Vendor name', 'GSTIN', 'Types', 'Address line 1', 'City', 'PIN code'];
  const file = () => xlsx(headers, [{ 'Vendor name': 'DEMO Token Works', GSTIN: gstin('27', 'AAACT7001T'), 'Address line 1': 'Shed 7', City: 'Pune', 'PIN code': '411026' }], [], 'Vendors');
  const withType = async (fileBase64: string, type: string) => {
    const mapping = (await send(head, '/imports/vendors/read', { fileName: 'token.xlsx', fileBase64 })).json().mapping;
    return { ...mapping, types: { value: type } };
  };

  it('V12 — The vendor type changed after Check: Import is refused ("press Check the file again") and nothing is saved', async () => {
    const fileBase64 = await file();
    const checked = (await send(head, '/imports/vendors/check', { fileName: 'token.xlsx', fileBase64, mapping: await withType(fileBase64, 'Supplier') })).json();
    expect(checked.counts.ready).toBe(1);
    expect(checked.checkToken).toMatch(/^[0-9a-f]{64}$/);
    const changed = await send(head, '/imports/vendors/commit', { fileName: 'token.xlsx', fileBase64, mapping: await withType(fileBase64, 'Machining & Grinding'), checkToken: checked.checkToken });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toBe('The file or the choices changed after Check — press Check the file again.');
    const noToken = await send(head, '/imports/vendors/commit', { fileName: 'token.xlsx', fileBase64, mapping: await withType(fileBase64, 'Supplier') });
    expect(noToken.statusCode).toBe(409);
    const otherFile = await send(head, '/imports/vendors/commit', { fileName: 'token.xlsx', fileBase64: await xlsx(headers, [{ 'Vendor name': 'DEMO Token Other Works', GSTIN: gstin('27', 'AAACT7002T'), 'Address line 1': 'Shed 8', City: 'Pune', 'PIN code': '411026' }], [], 'Vendors'), mapping: await withType(fileBase64, 'Supplier'), checkToken: checked.checkToken });
    expect(otherFile.statusCode).toBe(409);
    const { rows } = await t.pool.query(`SELECT count(*)::int AS n FROM erp.vendor WHERE legal_name LIKE 'DEMO Token%'`);
    expect(rows[0].n).toBe(0);
  });

  it('V12 — A normal Check then Import with the same choices saves the checked rows, with the type that was checked', async () => {
    const fileBase64 = await file();
    const mapping = await withType(fileBase64, 'Machining & Grinding');
    const checked = (await send(head, '/imports/vendors/check', { fileName: 'token.xlsx', fileBase64, mapping })).json();
    const commit = await send(head, '/imports/vendors/commit', { fileName: 'token.xlsx', fileBase64, mapping, checkToken: checked.checkToken });
    expect(commit.statusCode).toBe(201);
    const { rows } = await t.pool.query(`SELECT type_ids::int[] AS type_ids FROM erp.vendor WHERE legal_name = 'DEMO Token Works'`);
    expect(rows[0].type_ids).toEqual([typeId('Machining & Grinding')]);
  });
});
