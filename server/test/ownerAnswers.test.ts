// The owner's answers of 25 Oct 2026 and the review fix, on the forms and in the import (the database side is in
// db/tests/011_owner_answers_overseas_test.sql). Every test is named after the change it proves:
//   2A2-TWIN      the country is part of "the same overseas party" (review, Codex P2)
//   2A2-OVENDOR   overseas (import) vendors
//   2A2-CONSIGNEE an overseas customer's delivery address in India
//   2A2-PHONE     international numbers for contacts of overseas parties
//   2A2-VEHTYPE   vehicle types from the editable list

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { gstin, typeId, vendorBody } from './partyFixtures.js';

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
const customer = async (id: number) => (await get(owner, `/customers/${id}`)).json().customer;
const vendor = async (id: number) => (await get(owner, `/vendors/${id}`)).json().vendor;

const overseasCustomer = (name: string, country: string, city: string, extra: Record<string, unknown> = {}) => ({
  legalName: name,
  overseas: true,
  countryCode: country,
  plants: [{ plantName: name, creditBasis: 'advance', billing: { line1: 'Unit 1, Dock Road', city }, deliverySameAsBilling: true, contact: { name: 'DEMO Buyer', email: 'buyer@example.test' }, ...extra }],
});
const overseasVendor = (name: string, country: string, extra: Record<string, unknown> = {}) => ({
  ...vendorBody(name, null, ['supplier']),
  unregistered: false,
  overseas: true,
  countryCode: country,
  stateCode: null,
  address: { line1: 'Industrivägen 1', city: 'Hagfors', postalCode: '683 85' },
  contact: { name: 'DEMO Export Desk', email: 'export@example.test' },
  ...extra,
});

async function xlsx(headers: string[], rows: Record<string, string | number>[], sheet: string): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}
async function check(kind: 'customers' | 'vendors', fileBase64: string, fileName: string) {
  return (await post(head, `/imports/${kind}/check`, { fileName, fileBase64 })).json();
}
async function checkThenImport(kind: 'customers' | 'vendors', fileBase64: string, fileName: string) {
  const checked = await check(kind, fileBase64, fileName);
  const commit = checked.counts.ready ? await post(head, `/imports/${kind}/commit`, { fileName, fileBase64, checkToken: checked.checkToken }) : null;
  return { checked, commit };
}

const C_HEADERS = ['Customer name', 'Overseas / export (Yes/No)', 'Country (overseas only)', 'Address line 1', 'City', 'PIN code', 'Delivery address line 1', 'Delivery city', 'Delivery PIN code', 'Delivery state',
  'Delivery country (overseas only)', 'Contact person', 'Mobile', 'Email', 'Credit days (or Advance)'];
const overseasRow = (name: string, country: string, city: string, extra: Record<string, string> = {}) => ({
  'Customer name': name, 'Overseas / export (Yes/No)': 'Yes', 'Country (overseas only)': country, 'Address line 1': 'Unit 1, Dock Road', City: city,
  'Contact person': 'DEMO Buyer', Email: 'buyer@example.test', 'Credit days (or Advance)': 'Advance', ...extra,
});
const V_HEADERS = ['Vendor name', 'Overseas / import (Yes/No)', 'Country (overseas only)', 'GSTIN', 'Types', 'Address line 1', 'City', 'PIN code', 'Contact person', 'Mobile', 'Email'];

describe('2A2-TWIN — The country is part of the same overseas party (review fix)', () => {
  it('2A2-TWIN — Form: "DEMO London Tools Ltd" in London (UK) and in London (Canada) are two customers; the same in the UK twice is refused', async () => {
    expect((await post(sales, '/customers', overseasCustomer('DEMO London Tools Ltd', 'GB', 'London'))).statusCode).toBe(201);
    const canada = await post(sales, '/customers', overseasCustomer('DEMO London Tools Ltd', 'CA', 'London'));
    expect(canada.statusCode, canada.body).toBe(201);
    const again = await post(sales, '/customers', overseasCustomer('DEMO London Tools Ltd', 'GB', 'London'));
    expect(again.json().fields.legalName).toMatch(/^This overseas customer already exists in the same country and city: DEMO London Tools Ltd/);
  });

  it('2A2-TWIN — Form: two overseas vendors of one name in two countries are two vendors; the same country twice is refused', async () => {
    expect((await post(sales, '/vendors', overseasVendor('DEMO Twin Steel AB', 'SE'))).statusCode).toBe(201);
    expect((await post(sales, '/vendors', overseasVendor('DEMO Twin Steel AB', 'FI', { address: { line1: 'Teräskatu 1', city: 'Hagfors' } }))).statusCode).toBe(201);
    const again = await post(sales, '/vendors', overseasVendor('DEMO Twin Steel AB', 'SE'));
    expect(again.json().fields.legalName).toMatch(/^This overseas vendor already exists in the same country and city: DEMO Twin Steel AB/);
  });

  it('2A2-TWIN — Import: a row in another country than the party in the ERP is a new party; the same country is a problem row; two rows of one name in two countries both import', async () => {
    const fileBase64 = await xlsx(C_HEADERS, [
      overseasRow('DEMO London Tools Ltd', 'Australia', 'London'),
      overseasRow('DEMO London Tools Ltd', 'United Kingdom', 'Leeds'),
      overseasRow('DEMO Paris Moulds SARL', 'France', 'Paris'),
      overseasRow('DEMO Paris Moulds SARL', 'United States', 'Paris'),
    ], 'Customers');
    const { checked, commit } = await checkThenImport('customers', fileBase64, 'twins.xlsx');
    expect(checked.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'problem', 'ready', 'ready']);
    expect(checked.rows[1].reasons[0]).toMatch(/^A similar overseas customer already exists \(C-\d{5} DEMO London Tools Ltd\)/);
    expect(commit!.json().imported).toBe(3);
    const same = await check('customers', await xlsx(C_HEADERS, [overseasRow('DEMO Rome Dies Srl', 'Italy', 'Rome'), overseasRow('DEMO Rome Dies Srl', 'Italy', 'Milan')], 'Customers'), 'same-country.xlsx');
    expect(same.rows.map((r: { reasons: string[] }) => r.reasons[0])).toEqual([expect.stringMatching(/is in row 3/), expect.stringMatching(/is in row 2/)]);
  });
});

describe('2A2-OVENDOR — Overseas (import) vendors', () => {
  let id: number;
  it('2A2-OVENDOR — No GSTIN, no PAN, a country, GST state 96, an address abroad with a postal code; shown with its country', async () => {
    const res = await post(sales, '/vendors', overseasVendor('DEMO Uddeholm Steel AB', 'SE', { contact: { name: 'DEMO Export Desk', mobile: '+46 70 123 45 67' } }));
    expect(res.statusCode, res.body).toBe(201);
    id = res.json().id;
    const v = await vendor(id);
    expect(v).toMatchObject({ overseas: true, countryName: 'Sweden', stateCode: '96', gstin: null, pan: null, linked: [] });
    expect(v.addresses[0]).toMatchObject({ countryName: 'Sweden', postalCode: '683 85', pincode: null });
    expect(v.contacts[0]).toMatchObject({ mobile: '+46701234567', whatsapp: '+46701234567' });
    expect((await get(sales, '/vendors?q=Uddeholm')).json().vendors[0]).toMatchObject({ overseas: true, countryName: 'Sweden' });
  });

  it('2A2-OVENDOR — Refused in plain words: a GSTIN, no country, India, also unregistered, a PAN (it is not kept), an address in India', async () => {
    const f = async (extra: Record<string, unknown>) => (await post(sales, '/vendors', overseasVendor('DEMO Other Steel AB', 'SE', extra))).json().fields ?? {};
    expect((await f({ gstin: gstin('27', 'AAACL4001A') })).gstin).toBe('An overseas vendor has no GSTIN. Clear the GSTIN, or choose Registered.');
    expect((await f({ countryCode: '' })).countryCode).toBe('Choose the vendor’s country (not India).');
    expect((await f({ countryCode: 'IN' })).countryCode).toBe('Choose the vendor’s country (not India).');
    expect((await f({ unregistered: true })).unregistered).toMatch(/Choose one/);
    expect((await f({ address: { line1: 'Gala 1', city: 'Mumbai', countryCode: 'IN', pincode: '400001' } }))['address.countryCode']).toMatch(/abroad/);
    const withPan = await post(sales, '/vendors', overseasVendor('DEMO Pan Steel AB', 'SE', { pan: 'AAACL4002A' }));
    expect(withPan.statusCode).toBe(201);
    expect((await vendor(withPan.json().id)).pan).toBeNull();
  });

  it('2A2-OVENDOR — Its later addresses are abroad; its country never changes on Edit', async () => {
    const abroad = await post(sales, `/vendors/${id}/addresses`, { address: { line1: 'Box 101', city: 'Munkfors', countryCode: 'SE' } });
    expect(abroad.statusCode).toBe(201);
    const india = await post(sales, `/vendors/${id}/addresses`, { address: { line1: 'Gala 1', city: 'Mumbai', countryCode: 'IN', pincode: '400001' } });
    expect(india.json().fields['address.countryCode']).toMatch(/abroad/);
    const edit = await t.request({ method: 'PUT', url: `/vendors/${id}`, cookie: as(sales), payload: { ...overseasVendor('DEMO Uddeholm Steel AB', 'FI'), creditDays: 60 } });
    expect(edit.statusCode).toBe(200);
    expect(await vendor(id)).toMatchObject({ countryName: 'Sweden', creditDays: 60 });
  });

  it('2A2-OVENDOR — Import: Overseas / import = Yes with the country; problems in plain words; the template has the columns', async () => {
    const fileBase64 = await xlsx(V_HEADERS, [
      { 'Vendor name': 'DEMO Import Bohler GmbH', 'Overseas / import (Yes/No)': 'Yes', 'Country (overseas only)': 'Austria', Types: 'Supplier', 'Address line 1': 'Mariazeller Strasse 25', City: 'Kapfenberg', 'PIN code': '8605', 'Contact person': 'DEMO Sales Desk', Mobile: '+43 3862 200' },
      { 'Vendor name': 'DEMO Import No Country', 'Overseas / import (Yes/No)': 'Yes', Types: 'Supplier' },
      { 'Vendor name': 'DEMO Import Country Only', 'Country (overseas only)': 'Austria', GSTIN: gstin('27', 'AAACL4003A'), Types: 'Supplier' },
    ], 'Vendors');
    const { checked, commit } = await checkThenImport('vendors', fileBase64, 'overseas-vendors.xlsx');
    expect(checked.rows[0].status, JSON.stringify(checked.rows[0].reasons)).toBe('ready');
    expect(checked.rows[1].reasons).toEqual(['Country missing: an overseas vendor needs its country.']);
    expect(checked.rows[2].reasons).toEqual(['A country is given only for an overseas vendor: write Yes under Overseas, or clear the country.']);
    expect(commit!.statusCode).toBe(201);
    const v = await vendor((await get(sales, '/vendors?q=Bohler')).json().vendors[0].id);
    expect(v).toMatchObject({ overseas: true, countryName: 'Austria' });
    expect(v.addresses[0]).toMatchObject({ postalCode: '8605', city: 'Kapfenberg' });
    expect(v.contacts[0].mobile).toBe('+433862200');
    const tpl = new ExcelJS.Workbook();
    await tpl.xlsx.load((await get(head, '/imports/vendors/template.xlsx')).rawPayload as unknown as ArrayBuffer);
    expect((tpl.getWorksheet('Vendors')!.getRow(1).values as string[]).slice(1)).toEqual(expect.arrayContaining(['Overseas / import (Yes/No)', 'Country (overseas only)']));
  });
});

describe('2A2-CONSIGNEE — An overseas customer’s delivery address in India', () => {
  it('2A2-CONSIGNEE — Form: a delivery address in India (state and PIN) is "Consignee in India"; the billing address stays abroad', async () => {
    const body = overseasCustomer('DEMO Dubai Consignee Tools LLC', 'AE', 'Dubai', {
      deliverySameAsBilling: false,
      delivery: { line1: 'DEMO Forwarders, Gala 4, JNPT Road', city: 'Navi Mumbai', countryCode: 'IN', stateCode: '27', pincode: '400707' },
    });
    const res = await post(sales, '/customers', body);
    expect(res.statusCode, res.body).toBe(201);
    const c = await customer(res.json().id);
    expect(c.consigneeInIndia).toBe(true);
    const delivery = c.plants[0].addresses.find((a: { kind: string }) => a.kind === 'delivery');
    expect(delivery).toMatchObject({ consigneeInIndia: true, stateName: 'Maharashtra', pincode: '400707', countryName: null });
    expect(c.plants[0].addresses.find((a: { kind: string }) => a.kind === 'billing')).toMatchObject({ consigneeInIndia: false, countryName: 'United Arab Emirates' });
    const billingIndia = await post(sales, '/customers', overseasCustomer('DEMO Billing India LLC', 'AE', 'Dubai', { billing: { line1: 'X', city: 'Mumbai', countryCode: 'IN', stateCode: '27', pincode: '400001' } }));
    expect(billingIndia.json().fields['plants.0.billing.countryCode']).toMatch(/only an overseas customer’s delivery address may be in India/);
    const noPin = await post(sales, '/customers', { ...body, legalName: 'DEMO No Pin LLC', plants: [{ ...body.plants[0], plantName: 'DEMO No Pin LLC', delivery: { line1: 'X', city: 'Mumbai', countryCode: 'IN', stateCode: '27' } }] });
    expect(noPin.json().fields['plants.0.delivery.pincode']).toBe('Enter the PIN code.');
    // Added later on the view: a delivery address in India, but never a billing one.
    const site = c.plants[0].id;
    expect((await post(sales, `/customers/${c.id}/plants/${site}/addresses`, { kind: 'delivery', address: { line1: 'Gate 2, Kalamboli', city: 'Navi Mumbai', countryCode: 'IN', stateCode: '27', pincode: '410218' } })).statusCode).toBe(201);
    expect((await post(sales, `/customers/${c.id}/plants/${site}/addresses`, { kind: 'billing', address: { line1: 'Gate 2', city: 'Navi Mumbai', countryCode: 'IN', stateCode: '27', pincode: '410218' } })).statusCode).toBe(400);
  });

  it('2A2-CONSIGNEE — Import: Delivery country "India" with the delivery state and PIN; problems in plain words', async () => {
    const fileBase64 = await xlsx(C_HEADERS, [
      overseasRow('DEMO Import Consignee LLC', 'Oman', 'Muscat', { 'Delivery address line 1': 'DEMO Forwarders, Gala 9', 'Delivery city': 'Navi Mumbai', 'Delivery PIN code': '400707', 'Delivery state': 'Maharashtra', 'Delivery country (overseas only)': 'India' }),
      overseasRow('DEMO Import No State LLC', 'Oman', 'Sohar', { 'Delivery address line 1': 'Gala 1', 'Delivery city': 'Pune', 'Delivery PIN code': '411026', 'Delivery country (overseas only)': 'India' }),
      { 'Customer name': 'DEMO Import Home Delivery', 'Address line 1': 'Plot 1', City: 'Pune', 'PIN code': '411026', 'Delivery address line 1': 'Gala 2', 'Delivery city': 'Pune', 'Delivery PIN code': '411026', 'Delivery country (overseas only)': 'Oman', 'Credit days (or Advance)': 'Advance' },
    ], 'Customers');
    const { checked, commit } = await checkThenImport('customers', fileBase64, 'consignee.xlsx');
    expect(checked.rows[0].status, JSON.stringify(checked.rows[0].reasons)).toBe('ready');
    expect(checked.rows[1].reasons).toEqual(['Delivery state missing: a delivery address in India needs its state.']);
    expect(checked.rows[2].reasons).toEqual(['A delivery country is given only for an overseas customer: write Yes under Overseas, or clear the delivery country.']);
    expect(commit!.json().imported).toBe(1);
    const c = await customer((await get(sales, '/customers?q=DEMO%20Import%20Consignee')).json().customers[0].id);
    expect(c.plants[0].addresses.find((a: { kind: string }) => a.kind === 'delivery')).toMatchObject({ consigneeInIndia: true, stateName: 'Maharashtra', pincode: '400707' });
  });
});

describe('2A2-PHONE — International numbers for contacts of overseas parties', () => {
  it('2A2-PHONE — An overseas customer’s contact: +971… (spaces and 00 accepted); an Indian 10-digit number too', async () => {
    const res = await post(sales, '/customers', overseasCustomer('DEMO Phone Tools LLC', 'AE', 'Sharjah', { contact: { name: 'DEMO Gulf Buyer', mobile: '00971 50 123 4567', whatsappSameAsMobile: false, whatsapp: '9000000001' } }));
    expect(res.statusCode, res.body).toBe(201);
    expect((await customer(res.json().id)).plants[0].contacts[0]).toMatchObject({ mobile: '+971501234567', whatsapp: '9000000001' });
    const bad = await post(sales, '/customers', overseasCustomer('DEMO Bad Phone LLC', 'AE', 'Ajman', { contact: { name: 'DEMO X', mobile: '+97' } }));
    expect(bad.json().fields['plants.0.contact.mobile']).toBe('A mobile number has 10 digits (India), or + and the country code, for example +971501234567.');
  });

  it('2A2-PHONE — An Indian contact keeps the 10-digit rule: an international number is refused, on the form and in the import', async () => {
    const res = await post(sales, '/vendors', vendorBody('DEMO Phone Mills', gstin('27', 'AAACL4010A'), ['supplier'], { contact: { name: 'DEMO X', mobile: '+971501234567' } }));
    expect(res.json().fields['contact.mobile']).toBe('A mobile number with a country code is only for a contact of an overseas customer or vendor. In India it has 10 digits and starts with 6, 7, 8 or 9.');
    const checked = await check('vendors', await xlsx(V_HEADERS, [{ 'Vendor name': 'DEMO Import Phone Mills', GSTIN: gstin('27', 'AAACL4011A'), Types: 'Supplier', 'Contact person': 'DEMO X', Mobile: '+971501234567' }], 'Vendors'), 'phones.xlsx');
    expect(checked.rows[0].reasons[0]).toMatch(/only for a contact of an overseas customer or vendor/);
  });
});

describe('2A2-VEHTYPE — Vehicle types from the editable list', () => {
  it('2A2-VEHTYPE — The list is seeded; an Owner or the Accounts head adds a type; a deactivated type is not given to a new vehicle', async () => {
    const lists = (await get(sales, '/lists')).json().lists;
    const types = lists.find((l: { key: string }) => l.key === 'vehicle_type');
    expect(types.title).toBe('Vehicle types');
    expect(types.entries.map((e: { name: string }) => e.name)).toEqual(['407 tempo', 'Tata Ace', 'Pickup', 'Truck', 'Trailer', 'Container']);
    expect((await post(sales, '/lists/vehicle_type', { name: 'DEMO Hydra crane' })).statusCode).toBe(403);
    const added = await post(head, '/lists/vehicle_type', { name: 'DEMO Hydra crane' });
    expect(added.statusCode).toBe(201);
    const road = (await post(sales, '/vendors', vendorBody('DEMO Type Roadways', gstin('27', 'AAACL4020A'), ['transporter']))).json().id;
    expect((await post(sales, `/vendors/${road}/vehicles`, { vehicleNo: 'MH04CR1234', vehicleTypeId: added.json().id })).statusCode).toBe(201);
    expect((await vendor(road)).vehicles[0]).toMatchObject({ vehicleType: 'DEMO Hydra crane' });
    await post(owner, `/list-entries/${added.json().id}/deactivate`, { reason: 'DEMO: test' });
    const refused = await post(sales, `/vendors/${road}/vehicles`, { vehicleNo: 'MH04CR1235', vehicleTypeId: added.json().id });
    expect(refused.json().fields.vehicleTypeId).toBe('The vehicle type “DEMO Hydra crane” is no longer in use: choose another one.');
    expect((await post(sales, `/vendors/${road}/vehicles`, { vehicleNo: 'MH04CR1236', vehicleTypeId: typeId('supplier') })).json().fields.vehicleTypeId).toBe('Choose the vehicle type from the list.');
    const after = (await get(sales, '/lists')).json().lists.find((l: { key: string }) => l.key === 'vehicle_type').entries.find((e: { name: string }) => e.name === 'DEMO Hydra crane');
    expect(after).toMatchObject({ isActive: false, usedBy: 1 });
  });
});
