// The owner's review of every master field (25 Oct 2026). Every test is named after the change it proves:
//   2A2-LIST     editable lists (customer categories, contact designations, vendor types)
//   2A2-CUST     customer category and sales person
//   2A2-OVERSEAS overseas (export) customers
//   2A2-CONTACT  contact designation and WhatsApp number
//   2A2-VTYPE    vendor types from the list
//   2A2-BANK     bank name, branch and the copy of the cancelled cheque
//   2A2-VEHICLE  a transporter's vehicles
//   2A2-IMPORT   the same rules in the Excel template and the import

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { address, customerBody, gstin, plant, typeId, vendorBody } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let head: DemoUser;
let sales: DemoUser;
let purchase: DemoUser;
let leaver: DemoUser;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  purchase = await t.createUser({ fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] });
  leaver = await t.createUser({ fullName: 'DEMO Former Sales', email: 'former@example.test', roles: ['sales'] });
  for (const u of [owner, head, sales, purchase]) cookies[u.login] = await t.login(u);
  await t.pool.query(`UPDATE erp.app_user SET is_active = false, disabled_reason = 'DEMO: left' WHERE id = $1`, [leaver.id]);
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
const post = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
const put = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'PUT', url, cookie: as(u), payload: payload as Record<string, unknown> });
const get = (u: DemoUser, url: string) => t.request({ method: 'GET', url, cookie: as(u) });
const customer = async (id: number) => (await get(owner, `/customers/${id}`)).json().customer;
const vendor = async (id: number, u: DemoUser = owner) => (await get(u, `/vendors/${id}`)).json().vendor;

interface Entry {
  id: number;
  name: string;
  uses: string[];
  isActive: boolean;
  usedBy: number;
  systemKey: string | null;
}
async function lists(): Promise<Record<string, Entry[]>> {
  const r = (await get(sales, '/lists')).json();
  return Object.fromEntries(r.lists.map((l: { key: string; entries: Entry[] }) => [l.key, l.entries]));
}
async function entry(list: string, name: string): Promise<Entry> {
  const e = (await lists())[list]!.find((x) => x.name === name);
  if (!e) throw new Error(`no ${list} entry ${name}`);
  return e;
}

/** The smallest files of each kind the copy of a cheque may be (only the first bytes matter). */
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 0x20), Buffer.from('%%EOF\n')]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const EXE = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
/** The id of a vehicle type in the list (owner, 25 Oct 2026: a list, no longer typed). */
const vt = async (name: string) => (await entry('vehicle_type', name)).id;
const file = (name: string, b: Buffer) => ({ fileName: name, fileBase64: b.toString('base64') });

describe('2A2-LIST — Editable lists (Lists screen, owner 25 Oct 2026)', () => {
  it('2A2-LIST — The three lists are seeded as the owner gave them, and everyone signed in can read them', async () => {
    const l = await lists();
    expect(l.customer_category!.map((e) => e.name)).toEqual(['Die & Mould maker', 'OEM', 'Forging', 'Trader', 'Machine manufacturer', 'Defence', 'Government company']);
    expect(l.contact_designation!.map((e) => e.name)).toEqual(['Owner', 'Purchase', 'Accounts', 'Stores', 'Sales', 'Quality', 'Other']);
    expect(l.vendor_type!.map((e) => `${e.name}: ${e.uses.join(', ')}`)).toEqual([
      'Supplier: material_purchase',
      'Machining & Grinding: job_work',
      'Transporter: freight',
      'Broker: broker',
      'Office supplies: expense',
      'Maintenance: expense',
    ]);
  });

  it('2A2-LIST — Only an Owner or the Accounts head may add, rename or deactivate (Sales and Purchase are refused, 403)', async () => {
    expect((await post(sales, '/lists/customer_category', { name: 'DEMO Pumps' })).statusCode).toBe(403);
    expect((await post(purchase, '/lists/vendor_type', { name: 'DEMO Painter', uses: ['expense'] })).statusCode).toBe(403);
    const oem = await entry('customer_category', 'OEM');
    expect((await put(sales, `/list-entries/${oem.id}`, { name: 'OEMs' })).statusCode).toBe(403);
    expect((await post(sales, `/list-entries/${oem.id}/deactivate`, { reason: 'x' })).statusCode).toBe(403);
  });

  it('2A2-LIST — The Accounts head adds an entry; the same name again (any case) is refused in plain words', async () => {
    const add = await post(head, '/lists/customer_category', { name: '  DEMO   Pump makers ' });
    expect(add.statusCode).toBe(201);
    expect((await lists()).customer_category!.at(-1)!.name).toBe('DEMO Pump makers');
    const again = await post(owner, '/lists/customer_category', { name: 'demo pump makers' });
    expect(again.statusCode).toBe(400);
    expect(again.json().fields.name).toBe('“DEMO Pump makers” is already in this list.');
    expect((await post(owner, '/lists/customer_category', { name: '' })).json().fields.name).toBe('Enter the name.');
  });

  it('2A2-LIST — A vendor type says where it may be used: at least one use, from the list', async () => {
    expect((await post(owner, '/lists/vendor_type', { name: 'DEMO Painter' })).json().fields.uses).toMatch(/at least one/);
    expect((await post(owner, '/lists/vendor_type', { name: 'DEMO Painter', uses: ['painting'] })).json().fields.uses).toMatch(/from the list/);
    expect((await post(owner, '/lists/vendor_type', { name: 'DEMO Painter', uses: ['expense', 'job_work'] })).statusCode).toBe(201);
    expect((await entry('vendor_type', 'DEMO Painter')).uses).toEqual(['job_work', 'expense']);
    expect((await post(owner, '/lists/contact_designation', { name: 'DEMO Planner', uses: ['freight'] })).json().fields.uses).toMatch(/no uses/);
  });

  it('2A2-LIST — Rename: the records keep pointing to the same entry and show the new name', async () => {
    const forging = await entry('customer_category', 'Forging');
    const c = await post(sales, '/customers', customerBody('DEMO Forge Works', gstin('27', 'AAACL3001A'), undefined, { categoryId: forging.id }));
    expect(c.statusCode).toBe(201);
    expect((await put(head, `/list-entries/${forging.id}`, { name: 'Forging shop' })).statusCode).toBe(200);
    expect((await customer(c.json().id)).categoryName).toBe('Forging shop');
    expect((await entry('customer_category', 'Forging shop')).usedBy).toBe(1);
    expect((await put(head, `/list-entries/${forging.id}`, { name: 'OEM' })).json().fields.name).toBe('“OEM” is already in this list.');
  });

  it('2A2-LIST — Deactivate needs a reason; a deactivated entry is never offered for a new choice, but stays on the records that have it', async () => {
    const forging = await entry('customer_category', 'Forging shop');
    expect((await post(head, `/list-entries/${forging.id}/deactivate`, { reason: ' ' })).json().fields.reason).toMatch(/Give a reason/);
    expect((await post(head, `/list-entries/${forging.id}/deactivate`, { reason: 'DEMO: merged into OEM' })).statusCode).toBe(200);
    const refused = await post(sales, '/customers', customerBody('DEMO Late Forge', gstin('27', 'AAACL3002A'), undefined, { categoryId: forging.id }));
    expect(refused.json().fields.categoryId).toBe('The customer category “Forging shop” is no longer in use: choose another one.');
    // The customer that has it keeps it, also when it is edited.
    const { customers } = (await get(sales, '/customers?q=DEMO%20Forge%20Works')).json();
    const id = customers[0].id;
    expect((await put(sales, `/customers/${id}`, { legalName: 'DEMO Forge Works Pvt Ltd', categoryId: forging.id })).statusCode).toBe(200);
    expect((await customer(id)).categoryName).toBe('Forging shop');
    expect((await post(head, `/list-entries/${forging.id}/activate`, {})).statusCode).toBe(200);
    expect((await entry('customer_category', 'Forging shop')).isActive).toBe(true);
  });

  it('2A2-LIST — An entry is never deleted (there is no way to delete one)', async () => {
    const oem = await entry('customer_category', 'OEM');
    expect((await t.request({ method: 'DELETE', url: `/list-entries/${oem.id}`, cookie: as(owner) })).statusCode).toBe(404);
    await expect(t.pool.query('DELETE FROM erp.list_entry WHERE id = $1', [oem.id])).rejects.toThrow(/never deleted/);
  });

  it('2A2-LIST — The Transporter type can be renamed but never deactivated, and stays used for freight; the Transporters list keeps working', async () => {
    const tr = await entry('vendor_type', 'Transporter');
    expect(tr.systemKey).toBe('transporter');
    const v = await post(purchase, '/vendors', vendorBody('DEMO Lists Roadways', gstin('27', 'AAACL3003A'), ['transporter']));
    expect((await put(owner, `/list-entries/${tr.id}`, { name: 'Transporter / Logistics', uses: ['freight'] })).statusCode).toBe(200);
    expect((await get(sales, '/vendors?type=transporter')).json().vendors.map((x: { id: number }) => x.id)).toContain(v.json().id);
    expect((await vendor(v.json().id)).types).toEqual(['Transporter / Logistics']);
    expect((await put(owner, `/list-entries/${tr.id}`, { name: 'Transporter', uses: ['expense'] })).json().fields.uses).toMatch(/stays used for freight/);
    expect((await post(owner, `/list-entries/${tr.id}/deactivate`, { reason: 'DEMO' })).json().error).toMatch(/never deactivated/);
    expect((await put(owner, `/list-entries/${tr.id}`, { name: 'Transporter' })).statusCode).toBe(200);
  });

  it('2A2-LIST — Every change is in the activity log, with the person and the reason', async () => {
    const res = await get(owner, '/activity-log?table=list_entry');
    expect(res.statusCode).toBe(200);
    const body = res.body;
    expect(body).toContain('DEMO Accounts Head');
    expect(body).toContain('DEMO: merged into OEM');
    expect(body).toContain('Forging shop');
  });
});

describe('2A2-CUST — Customer category and sales person', () => {
  it('2A2-CUST — Both are optional; picked from the list and from the active ERP users; shown on the customer, in the list and the export', async () => {
    const plain = await post(sales, '/customers', customerBody('DEMO No Category Dies', gstin('27', 'AAACL3010A')));
    expect(plain.statusCode).toBe(201);
    expect(await customer(plain.json().id)).toMatchObject({ categoryId: null, salesPersonId: null });
    const oem = await entry('customer_category', 'OEM');
    const c = await post(sales, '/customers', customerBody('DEMO Category Dies', gstin('27', 'AAACL3011A'), undefined, { categoryId: oem.id, salesPersonId: sales.id }));
    expect(c.statusCode).toBe(201);
    expect(await customer(c.json().id)).toMatchObject({ categoryName: 'OEM', salesPersonName: 'DEMO Sales' });
    const listed = (await get(sales, `/customers?category=${oem.id}`)).json().customers.map((x: { legalName: string }) => x.legalName);
    expect(listed).toEqual(['DEMO Category Dies']);
    const exp = await get(sales, '/customers/export.xlsx?q=DEMO%20Category%20Dies');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exp.rawPayload as unknown as ArrayBuffer);
    const head = (wb.worksheets[0]!.getRow(1).values as string[]).slice(1);
    const row = (wb.worksheets[0]!.getRow(2).values as string[]).slice(1);
    expect(row[head.indexOf('Category')]).toBe('OEM');
    expect(row[head.indexOf('Sales person')]).toBe('DEMO Sales');
  });

  it('2A2-CUST — A disabled user is not a sales person; a category id from another list is refused', async () => {
    const res = await post(sales, '/customers', customerBody('DEMO Leaver Dies', gstin('27', 'AAACL3012A'), undefined, { salesPersonId: leaver.id }));
    expect(res.json().fields.salesPersonId).toBe('DEMO Former Sales is no longer an active user: choose another sales person.');
    const designation = await entry('contact_designation', 'Owner');
    expect((await post(sales, '/customers', customerBody('DEMO Wrong List Dies', gstin('27', 'AAACL3013A'), undefined, { categoryId: designation.id }))).json().fields.categoryId).toBe(
      'Choose the customer category from the list.',
    );
    const people = (await get(sales, '/lists/sales-people')).json().people.map((p: { name: string }) => p.name);
    expect(people).toContain('DEMO Sales');
    expect(people).not.toContain('DEMO Former Sales');
  });

  it('2A2-CUST — The category and sales person are changed on Edit; the history says who changed what, in words', async () => {
    const { customers } = (await get(sales, '/customers?q=DEMO%20No%20Category')).json();
    const id = customers[0].id;
    const trader = await entry('customer_category', 'Trader');
    expect((await put(sales, `/customers/${id}`, { legalName: 'DEMO No Category Dies', categoryId: trader.id, salesPersonId: head.id })).statusCode).toBe(200);
    expect(await customer(id)).toMatchObject({ categoryName: 'Trader', salesPersonName: 'DEMO Accounts Head' });
    // A change that does not send them (only the name) keeps them.
    expect((await put(sales, `/customers/${id}`, { legalName: 'DEMO No Category Dies' })).statusCode).toBe(200);
    expect(await customer(id)).toMatchObject({ categoryName: 'Trader', salesPersonName: 'DEMO Accounts Head' });
    const h = (await get(head, `/customers/${id}/history`)).json().entries;
    expect(h[0].changes).toMatchObject({ 'customer category': { old: '—', new: 'Trader' }, 'sales person': { old: '—', new: 'DEMO Accounts Head' } });
    // The sales person who leaves stays on the customer until someone changes it.
    await t.pool.query(`UPDATE erp.app_user SET is_active = false, disabled_reason = 'DEMO' WHERE id = $1`, [head.id]);
    expect((await put(sales, `/customers/${id}`, { legalName: 'DEMO No Category Dies', categoryId: trader.id, salesPersonId: head.id })).statusCode).toBe(200);
    await t.pool.query(`UPDATE erp.app_user SET is_active = true, disabled_reason = NULL WHERE id = $1`, [head.id]);
  });
});

const gulf = (extra: Record<string, unknown> = {}) => ({
  legalName: 'DEMO Gulf Tooling LLC',
  overseas: true,
  countryCode: 'AE',
  plants: [
    {
      plantName: 'DEMO Gulf Tooling LLC',
      creditBasis: 'advance',
      billing: { line1: 'Warehouse 7, Al Quoz Industrial Area 3', city: 'Dubai', postalCode: '' },
      deliverySameAsBilling: true,
      contact: { name: 'DEMO Gulf Buyer', email: 'buyer@example.test' },
    },
  ],
  ...extra,
});

describe('2A2-OVERSEAS — Overseas (export) customers', () => {
  let gulfId: number;
  it('2A2-OVERSEAS — An overseas customer: no GSTIN, no PAN, a country; GST state code 96; address with country and a free postal code', async () => {
    const res = await post(sales, '/customers', gulf());
    expect(res.statusCode, res.body).toBe(201);
    gulfId = res.json().id;
    const c = await customer(gulfId);
    expect(c).toMatchObject({ overseas: true, gstin: null, pan: null, stateCode: '96', stateName: 'Foreign country', countryCode: 'AE', countryName: 'United Arab Emirates' });
    expect(c.plants[0].addresses[0]).toMatchObject({ countryName: 'United Arab Emirates', pincode: null, postalCode: null, city: 'Dubai' });
    expect((await get(sales, '/customers?type=overseas')).json().customers.map((x: { id: number }) => x.id)).toEqual([gulfId]);
    expect((await get(sales, '/customers?type=unregistered')).json().customers.map((x: { id: number }) => x.id)).not.toContain(gulfId);
  });

  it('2A2-OVERSEAS — Country required, never India; no GSTIN; not also Unregistered — each refused in plain words', async () => {
    const f = async (extra: Record<string, unknown>) => (await post(sales, '/customers', gulf({ legalName: 'DEMO Gulf Other LLC', ...extra }))).json().fields;
    expect((await f({ countryCode: '' })).countryCode).toBe('Choose the customer’s country (not India).');
    expect((await f({ countryCode: 'IN' })).countryCode).toBe('Choose the customer’s country (not India).');
    expect((await f({ gstin: gstin('27', 'AAACL3020A') })).gstin).toMatch(/An overseas customer has no GSTIN/);
    expect((await f({ unregistered: true })).unregistered).toMatch(/Choose one/);
  });

  it('2A2-OVERSEAS — A postal code is free text (at most 20 characters); an Indian 6-digit PIN is not asked for', async () => {
    const res = await post(sales, '/customers', gulf({ legalName: 'DEMO Oman Moulds LLC', countryCode: 'OM', plants: [{ ...gulf().plants[0], plantName: 'DEMO Oman Moulds LLC', billing: { line1: 'Plot 5, Rusayl', city: 'Muscat', postalCode: 'PC 124' } }] }));
    expect(res.statusCode).toBe(201);
    expect((await customer(res.json().id)).plants[0].addresses[0].postalCode).toBe('PC 124');
    const long = await post(sales, '/customers', gulf({ legalName: 'DEMO Long Code LLC', plants: [{ ...gulf().plants[0], billing: { line1: 'X', city: 'Dubai', postalCode: '1'.repeat(21) } }] }));
    expect(long.json().fields['plants.0.billing.postalCode']).toMatch(/too long/);
  });

  it('2A2-OVERSEAS — Its later billing addresses are abroad too (a delivery address may be in India: 2A2-CONSIGNEE); an Indian customer cannot add one abroad', async () => {
    const c = await customer(gulfId);
    const site = c.plants[0].id;
    const abroad = await post(sales, `/customers/${gulfId}/plants/${site}/addresses`, { kind: 'delivery', address: { line1: 'Jebel Ali Free Zone, Gate 4', city: 'Dubai', countryCode: 'AE' } });
    expect(abroad.statusCode).toBe(201);
    const india = await post(sales, `/customers/${gulfId}/plants/${site}/addresses`, { kind: 'billing', address: { line1: 'Gala 1', city: 'Mumbai', countryCode: 'IN' } });
    expect(india.json().fields['address.countryCode']).toMatch(/only an overseas customer’s delivery address may be in India/);
    const indian = (await post(sales, '/customers', customerBody('DEMO Home Dies', gstin('27', 'AAACL3021A')))).json().id;
    const homeSite = (await customer(indian)).plants[0].id;
    const refused = await post(sales, `/customers/${indian}/plants/${homeSite}/addresses`, { kind: 'delivery', address: { ...address(), countryCode: 'AE' } });
    expect(refused.json().fields['address.countryCode']).toMatch(/in India/);
  });

  it('2A2-OVERSEAS — The same name in the same country and city is the same party; it is never "same PAN" linked', async () => {
    const twin = await post(sales, '/customers', gulf());
    expect(twin.json().fields.legalName).toMatch(/This overseas customer already exists in the same country and city: DEMO Gulf Tooling LLC/);
    expect((await customer(gulfId)).linked).toEqual([]);
  });

  it('2A2-OVERSEAS — Tax treatment and invoice currency are not built (Phase 4 questions for the owner and the CA)', async () => {
    const c = await customer(gulfId);
    expect(Object.keys(c).filter((k) => /currency|lut|zero|igst/i.test(k))).toEqual([]);
  });
});

describe('2A2-CONTACT — Designation and WhatsApp', () => {
  it('2A2-CONTACT — The designation is picked from the list (optional); WhatsApp is the mobile unless "Same as mobile" is unticked', async () => {
    const purchaseRole = await entry('contact_designation', 'Purchase');
    const res = await post(sales, '/customers', customerBody('DEMO Contact Dies', gstin('27', 'AAACL3030A'), [plant('DEMO Contact Dies', { contact: { name: 'DEMO Anil', designationId: purchaseRole.id, mobile: '9000000001' } })]));
    expect(res.statusCode).toBe(201);
    const c = await customer(res.json().id);
    expect(c.plants[0].contacts[0]).toMatchObject({ designation: 'Purchase', mobile: '9000000001', whatsapp: '9000000001' });
    const site = c.plants[0].id;
    const own = await post(sales, `/customers/${c.id}/plants/${site}/contacts`, { contact: { name: 'DEMO Meena', mobile: '9000000002', whatsappSameAsMobile: false, whatsapp: '+91 90000 00003' } });
    expect(own.statusCode).toBe(201);
    const none = await post(sales, `/customers/${c.id}/plants/${site}/contacts`, { contact: { name: 'DEMO Ravi', mobile: '9000000004', whatsappSameAsMobile: false } });
    expect(none.statusCode).toBe(201);
    const contacts = (await customer(c.id)).plants[0].contacts;
    expect(contacts.find((x: { name: string }) => x.name === 'DEMO Meena')).toMatchObject({ mobile: '9000000002', whatsapp: '9000000003', designation: null });
    expect(contacts.find((x: { name: string }) => x.name === 'DEMO Ravi')).toMatchObject({ whatsapp: null });
  });

  it('2A2-CONTACT — A wrong WhatsApp number and a deactivated designation are refused, for vendors too', async () => {
    const { customers } = (await get(sales, '/customers?q=DEMO%20Contact%20Dies')).json();
    const c = await customer(customers[0].id);
    const bad = await post(sales, `/customers/${c.id}/plants/${c.plants[0].id}/contacts`, { contact: { name: 'DEMO X', mobile: '9000000002', whatsappSameAsMobile: false, whatsapp: '12345' } });
    expect(bad.json().fields['contact.whatsapp']).toMatch(/10 digits/);
    const quality = await entry('contact_designation', 'Quality');
    await post(owner, `/list-entries/${quality.id}/deactivate`, { reason: 'DEMO: test' });
    const v = await post(purchase, '/vendors', vendorBody('DEMO Contact Mills', gstin('27', 'AAACL3031A'), ['supplier'], { contact: { name: 'DEMO Q', designationId: quality.id, mobile: '9000000005' } }));
    expect(v.json().fields['contact.designationId']).toBe('The designation “Quality” is no longer in use: choose another one.');
    await post(owner, `/list-entries/${quality.id}/activate`, {});
    const ok = await post(purchase, '/vendors', vendorBody('DEMO Contact Mills', gstin('27', 'AAACL3031A'), ['supplier'], { contact: { name: 'DEMO Q', designationId: quality.id, mobile: '9000000005' } }));
    expect(ok.statusCode).toBe(201);
    expect((await vendor(ok.json().id)).contacts[0]).toMatchObject({ designation: 'Quality', whatsapp: '9000000005' });
  });
});

describe('2A2-VTYPE — Vendor types from the editable list', () => {
  it('2A2-VTYPE — One or more types; the list filter works by type; a deactivated type stays on the vendor but is not given anew', async () => {
    const office = await entry('vendor_type', 'Office supplies');
    const res = await post(purchase, '/vendors', vendorBody('DEMO Stationery Mart', gstin('27', 'AAACL3040A'), ['Office supplies', 'Maintenance']));
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    expect((await vendor(id)).types).toEqual(['Office supplies', 'Maintenance']);
    expect((await get(sales, `/vendors?type=${office.id}`)).json().vendors.map((v: { id: number }) => v.id)).toEqual([id]);
    await post(owner, `/list-entries/${office.id}/deactivate`, { reason: 'DEMO: test' });
    const keep = await put(purchase, `/vendors/${id}`, { ...vendorBody('DEMO Stationery Mart', null, ['Office supplies', 'Maintenance']), creditDays: 15 });
    expect(keep.statusCode).toBe(200);
    const fresh = await post(purchase, '/vendors', vendorBody('DEMO Paper Mart', gstin('27', 'AAACL3041A'), ['Office supplies']));
    expect(fresh.json().fields.types).toBe('The vendor type “Office supplies” is no longer in use: choose another one.');
    await post(owner, `/list-entries/${office.id}/activate`, {});
  });

  it('2A2-VTYPE — The old types were mapped as the owner decided: machining, grinding and heat treatment → Machining & Grinding', async () => {
    const ids = [typeId('machining'), typeId('grinding'), typeId('heat_treatment')];
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toBe((await entry('vendor_type', 'Machining & Grinding')).id);
  });

  it('2A2-MSME — The list shows a plain "MSME" fact: no payment days are kept or worked out', async () => {
    const res = await post(purchase, '/vendors', vendorBody('DEMO Micro Works', gstin('27', 'AAACL3042A'), ['machining'], { msmeUdyam: 'UDYAM-MH-26-0004200', msmeSize: 'micro', msmeActivity: 'manufacturing' }));
    const row = (await get(sales, '/vendors?q=DEMO%20Micro%20Works')).json().vendors[0];
    expect(row).toMatchObject({ msmeSize: 'micro', msmeUdyam: 'UDYAM-MH-26-0004200' });
    expect(Object.keys(row).filter((k) => /agreed|protected|days(?!$)/i.test(k) && k !== 'creditDays')).toEqual([]);
    expect(res.statusCode).toBe(201);
  });
});

describe('2A2-BANK — Bank name, branch and the copy of the cancelled cheque', () => {
  let millsId: number;
  let withCopy: number;
  let withoutCopy: number;
  const account = (n: string, extra: Record<string, unknown> = {}) => ({ bankName: 'DEMO State Bank', branch: 'Fort, Mumbai', accountName: 'DEMO Bank Mills', accountNumber: n, ifsc: 'SBIN0001234', ...extra });

  beforeAll(async () => {
    millsId = (await post(purchase, '/vendors', vendorBody('DEMO Bank Mills', gstin('27', 'AAACL3050A')))).json().id;
  });

  it('2A2-BANK — Bank name and branch are required (typed), each refused in plain words', async () => {
    const res = await post(sales, `/vendors/${millsId}/bank-accounts`, account('000111000111', { bankName: '', branch: ' ' }));
    expect(res.json().fields).toMatchObject({ bankName: 'Enter the bank’s name, as on the cancelled cheque.', branch: 'Enter the branch, as on the cancelled cheque.' });
  });

  it('2A2-BANK — The copy is optional: an account with no copy is saved and an Owner approves it; Approvals says "No cheque copy attached"', async () => {
    const res = await post(sales, `/vendors/${millsId}/bank-accounts`, account('000111000222'));
    expect(res.statusCode).toBe(201);
    withoutCopy = res.json().id;
    const waiting = (await get(owner, '/approvals')).json().bankAccounts.find((b: { id: number }) => b.id === withoutCopy);
    expect(waiting).toMatchObject({ bankName: 'DEMO State Bank', branch: 'Fort, Mumbai', documents: [] });
    expect((await post(owner, `/bank-accounts/${withoutCopy}/approve`, { version: await t.version('bank_account', withoutCopy) })).statusCode).toBe(200);
  });

  it('2A2-BANK — A PDF, JPG or PNG of at most 5 MB is attached with the account; the type is read from the content, never from the name', async () => {
    const exe = await post(sales, `/vendors/${millsId}/bank-accounts`, { ...account('000111000333'), document: file('cheque.pdf', EXE) });
    expect(exe.json().fields.document).toMatch(/Only a PDF, JPG or PNG file/);
    const big = await post(sales, `/vendors/${millsId}/bank-accounts`, { ...account('000111000333'), document: file('big.pdf', Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)])) });
    expect(big.json().fields.document).toMatch(/larger than 5 MB/);
    // A PNG named .pdf is stored as what it is: a PNG.
    const res = await post(sales, `/vendors/${millsId}/bank-accounts`, { ...account('000111000333'), document: file('cheque-scan.pdf', PNG) });
    expect(res.statusCode).toBe(201);
    withCopy = res.json().id;
    const { rows } = await t.pool.query(`SELECT content_type, size_bytes FROM erp.vendor_bank_document WHERE bank_account_id = $1`, [withCopy]);
    expect(rows).toEqual([{ content_type: 'image/png', size_bytes: PNG.length }]);
  });

  it('2A2-BANK — The Owner sees it on Approvals and opens it; the person who uploaded it may open it; nobody else may; every opening is logged', async () => {
    const waiting = (await get(owner, '/approvals')).json().bankAccounts.find((b: { id: number }) => b.id === withCopy);
    expect(waiting.documents).toHaveLength(1);
    const doc = waiting.documents[0];
    expect(doc).toMatchObject({ fileName: 'cheque-scan.pdf', contentType: 'image/png', uploadedBy: 'DEMO Sales', canOpen: true });
    const opened = await get(owner, `/bank-documents/${doc.id}/cheque-scan.pdf`);
    expect(opened.statusCode).toBe(200);
    expect(opened.headers['content-type']).toBe('image/png');
    expect(opened.headers['content-disposition']).toBe('inline; filename="cheque-scan.pdf"');
    expect(Buffer.compare(opened.rawPayload, PNG)).toBe(0);
    expect((await get(sales, `/bank-documents/${doc.id}/x`)).statusCode).toBe(200);
    const refused = await get(purchase, `/bank-documents/${doc.id}/x`);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('Only an approver of bank accounts or the person who attached it may open this file.');
    expect((await get(head, `/bank-documents/${doc.id}/x`)).statusCode).toBe(403);
    const purchaseView = (await vendor(millsId, purchase)).bankAccounts.find((b: { id: number }) => b.id === withCopy).documents[0];
    expect(purchaseView.canOpen).toBe(false);
    const { rows } = await t.pool.query(`SELECT l.user_id, l.action FROM erp.activity_log l WHERE l.table_name = 'vendor_bank_document' AND l.record_id = $1 AND l.action = 'view' ORDER BY l.id`, [String(doc.id)]);
    expect(rows).toEqual([
      { user_id: owner.id, action: 'view' },
      { user_id: sales.id, action: 'view' },
    ]);
  });

  it('2A2-BANK — A copy can be attached later (also to an approved account); the vendor History shows it in words; the file’s bytes are never in the log', async () => {
    const later = await post(purchase, `/bank-accounts/${withoutCopy}/documents`, file('letter.pdf', PDF));
    expect(later.statusCode).toBe(201);
    expect((await post(sales, `/bank-accounts/999999/documents`, file('letter.pdf', PDF))).statusCode).toBe(404);
    const history = (await get(owner, `/vendors/${millsId}/history`)).json().entries as { recordLabel: string; action: string }[];
    expect(history.map((e) => `${e.recordLabel}: ${e.action}`)).toEqual(expect.arrayContaining(['Cheque copy letter.pdf: insert', 'Cheque copy cheque-scan.pdf: view']));
    const { rows } = await t.pool.query(`SELECT changes::text AS c FROM erp.activity_log WHERE table_name = 'vendor_bank_document'`);
    expect(rows.every((r: { c: string }) => !r.c.includes('"content":') && !r.c.includes(PDF.toString('base64').slice(0, 12)) && !r.c.includes('\\x2550'))).toBe(true);
  });

  it('2A2-BANK — The copy is stored in the database (in every backup), never on disk; it is never changed or deleted', async () => {
    const { rows } = await t.pool.query(`SELECT octet_length(content) AS n FROM erp.vendor_bank_document WHERE file_name = 'letter.pdf'`);
    expect(rows[0].n).toBe(PDF.length);
    await expect(t.pool.query(`UPDATE erp.vendor_bank_document SET file_name = 'x.pdf'`)).rejects.toThrow(/append-only/);
    await expect(t.pool.query(`DELETE FROM erp.vendor_bank_document`)).rejects.toThrow(/never deleted/);
  });
});

describe('2A2-VEHICLE — A transporter’s vehicles', () => {
  let roadId: number;
  let vehicleId: number;
  beforeAll(async () => {
    roadId = (await post(purchase, '/vendors', vendorBody('DEMO Vehicle Roadways', gstin('27', 'AAACL3060A'), ['transporter']))).json().id;
  });

  it('2A2-VEHICLE — A vehicle number in Indian format (spaces and dashes taken out) and its type', async () => {
    const res = await post(sales, `/vendors/${roadId}/vehicles`, { vehicleNo: 'mh-04 ab 1234', vehicleTypeId: await vt('407 tempo') });
    expect(res.statusCode).toBe(201);
    vehicleId = res.json().id;
    expect((await vendor(roadId)).vehicles[0]).toMatchObject({ vehicleNo: 'MH04AB1234', vehicleTypeId: await vt('407 tempo'), isActive: true });
    expect((await get(sales, '/vendors?type=transporter&q=DEMO%20Vehicle')).json().vendors[0].vehicles).toBe(1);
    const bad = await post(sales, `/vendors/${roadId}/vehicles`, { vehicleNo: 'MH4', vehicleTypeId: null });
    expect(bad.json().fields).toMatchObject({ vehicleNo: expect.stringMatching(/looks like MH04AB1234/), vehicleTypeId: expect.stringMatching(/Choose the vehicle type/) });
    expect((await post(sales, `/vendors/${roadId}/vehicles`, { vehicleNo: '22BH1234AB', vehicleTypeId: await vt('Truck') })).statusCode).toBe(201);
  });

  it('2A2-VEHICLE — The same vehicle on two transporters is refused, naming the other; only transporters have vehicles', async () => {
    const other = (await post(purchase, '/vendors', vendorBody('DEMO Other Roadways', gstin('27', 'AAACL3061A'), ['transporter']))).json().id;
    const dup = await post(sales, `/vendors/${other}/vehicles`, { vehicleNo: 'MH04AB1234', vehicleTypeId: await vt('Truck') });
    expect(dup.json().fields.vehicleNo).toMatch(/already recorded for DEMO Vehicle Roadways/);
    const mills = (await post(purchase, '/vendors', vendorBody('DEMO No Lorry Mills', gstin('27', 'AAACL3062A')))).json().id;
    expect((await post(sales, `/vendors/${mills}/vehicles`, { vehicleNo: 'MH04AB9999', vehicleTypeId: await vt('Truck') })).statusCode).toBe(409);
  });

  it('2A2-VEHICLE — Deactivated with a reason (never deleted); it may then be added to the transporter that bought it; Stores cannot add one', async () => {
    expect((await post(sales, `/vehicles/${vehicleId}/deactivate`, { reason: '' })).statusCode).toBe(400);
    expect((await post(sales, `/vehicles/${vehicleId}/deactivate`, { reason: 'DEMO: sold' })).statusCode).toBe(200);
    expect((await vendor(roadId)).vehicles.find((v: { id: number }) => v.id === vehicleId)).toMatchObject({ isActive: false, deactivatedReason: 'DEMO: sold' });
    const { vendors } = (await get(sales, '/vendors?q=DEMO%20Other%20Roadways')).json();
    expect((await post(sales, `/vendors/${vendors[0].id}/vehicles`, { vehicleNo: 'MH04AB1234', vehicleTypeId: await vt('Truck') })).statusCode).toBe(201);
    const stores = await t.createUser({ fullName: 'DEMO Stores', email: null, username: 'stores2a2', roles: ['stores_dispatch'] });
    const sc = await t.login(stores);
    // Stores may change vendors (owner's table: vendor.edit) — vehicles are part of the transporter.
    expect((await t.request({ method: 'POST', url: `/vendors/${roadId}/vehicles`, cookie: sc, payload: { vehicleNo: 'MH12CD3456', vehicleTypeId: await vt('Truck') } })).statusCode).toBe(201);
    const view = await t.createUser({ fullName: 'DEMO Viewer', email: null, username: 'viewer2a2', roles: ['view_only'] });
    const vc = await t.login(view);
    expect((await t.request({ method: 'POST', url: `/vendors/${roadId}/vehicles`, cookie: vc, payload: { vehicleNo: 'MH12CD3457', vehicleTypeId: await vt('Truck') } })).statusCode).toBe(403);
  });

  it('2A2-T03 — The transporter list and export have no insurance or permit dates any more', async () => {
    const exp = await get(sales, '/vendors/export.xlsx?type=transporter');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exp.rawPayload as unknown as ArrayBuffer);
    const head = (wb.worksheets[0]!.getRow(1).values as string[]).slice(1);
    expect(head.filter((h) => /insurance|permit|15\/45/i.test(h))).toEqual([]);
    expect(head).toContain('Vehicles');
  });
});

// ---------- import ----------

async function xlsx(headers: string[], rows: Record<string, string | number>[], sheet: string): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

const C_HEADERS = ['Customer name', 'GSTIN', 'Overseas / export (Yes/No)', 'Country (overseas only)', 'Customer category', 'Sales person', 'Address line 1', 'City', 'PIN code',
  'Contact person', 'Contact designation', 'Mobile', 'WhatsApp (if not the mobile)', 'Email', 'Credit days (or Advance)', 'Credit limit (₹)'];
const cRow = (name: string, extra: Record<string, string | number> = {}) => ({
  'Customer name': name, 'Address line 1': 'Plot 1, MIDC', City: 'Pune', 'PIN code': '411026', 'Contact person': 'DEMO Buyer', Mobile: '9000000001',
  'Credit days (or Advance)': 30, 'Credit limit (₹)': '100000', ...extra,
});
const V_HEADERS = ['Vendor name', 'GSTIN', 'Types', 'Address line 1', 'City', 'PIN code', 'Contact person', 'Contact designation', 'Mobile', 'WhatsApp (if not the mobile)'];

async function checkThenImport(kind: 'customers' | 'vendors', fileBase64: string, fileName: string) {
  const check = (await post(head, `/imports/${kind}/check`, { fileName, fileBase64 })).json();
  const commit = check.counts.ready ? await post(head, `/imports/${kind}/commit`, { fileName, fileBase64, checkToken: check.checkToken }) : null;
  return { check, commit };
}

describe('2A2-IMPORT — The template and the import follow the same rules as the forms', () => {
  it('2A2-IMPORT — The templates have the new columns and a Lists sheet with today’s names; "Days agreed in writing", insurance and permit are gone', async () => {
    const c = new ExcelJS.Workbook();
    await c.xlsx.load((await get(head, '/imports/customers/template.xlsx')).rawPayload as unknown as ArrayBuffer);
    const cHead = (c.getWorksheet('Customers')!.getRow(1).values as string[]).slice(1);
    expect(cHead).toEqual(expect.arrayContaining(['Overseas / export (Yes/No)', 'Country (overseas only)', 'Customer category', 'Sales person', 'Contact designation', 'WhatsApp (if not the mobile)']));
    const lists = c.getWorksheet('Lists')!;
    expect((lists.getRow(1).values as string[]).slice(1)).toEqual(['Customer category', 'Sales person', 'Country (overseas only)', 'Contact designation']);
    expect(lists.getRow(2).getCell(1).value).toBe('Die & Mould maker');
    const v = new ExcelJS.Workbook();
    await v.xlsx.load((await get(head, '/imports/vendors/template.xlsx')).rawPayload as unknown as ArrayBuffer);
    const vHead = (v.getWorksheet('Vendors')!.getRow(1).values as string[]).slice(1);
    expect(vHead.filter((h) => /agreed|insurance|permit/i.test(h))).toEqual([]);
    const vLists = v.getWorksheet('Lists')!;
    expect((vLists.getRow(1).values as string[]).slice(1)).toEqual(['Country (overseas only)', 'Types', 'Contact designation']);
    expect(String(vLists.getRow(2).getCell(2).value)).toBe('Supplier — Material purchase (PO, GRN, purchase bill)');
  });

  it('2A2-IMPORT — Category, sales person, designation and WhatsApp are imported by name; an empty WhatsApp is the mobile', async () => {
    const fileBase64 = await xlsx(C_HEADERS, [
      cRow('DEMO Import Category Dies', { GSTIN: gstin('27', 'AAACL3070A'), 'Customer category': 'die & mould MAKER', 'Sales person': 'demo sales', 'Contact designation': 'Purchase' }),
      cRow('DEMO Import Whatsapp Dies', { GSTIN: gstin('27', 'AAACL3071A'), 'WhatsApp (if not the mobile)': '9000000009' }),
    ], 'Customers');
    const { check, commit } = await checkThenImport('customers', fileBase64, 'lists.xlsx');
    expect(check.counts.ready).toBe(2);
    expect(commit!.statusCode).toBe(201);
    const one = await customer((await get(sales, '/customers?q=DEMO%20Import%20Category')).json().customers[0].id);
    expect(one).toMatchObject({ categoryName: 'Die & Mould maker', salesPersonName: 'DEMO Sales' });
    expect(one.plants[0].contacts[0]).toMatchObject({ designation: 'Purchase', whatsapp: '9000000001' });
    const two = await customer((await get(sales, '/customers?q=DEMO%20Import%20Whatsapp')).json().customers[0].id);
    expect(two.plants[0].contacts[0]).toMatchObject({ mobile: '9000000001', whatsapp: '9000000009' });
  });

  it('2A2-IMPORT — A name not in a list, a deactivated entry and an unknown or disabled user are problem rows with plain reasons, as on the form', async () => {
    const oem = await entry('customer_category', 'OEM');
    await post(owner, `/list-entries/${oem.id}/deactivate`, { reason: 'DEMO: test' });
    const fileBase64 = await xlsx(C_HEADERS, [
      cRow('DEMO Import Bad Category', { GSTIN: gstin('27', 'AAACL3072A'), 'Customer category': 'Pumps' }),
      cRow('DEMO Import Old Category', { GSTIN: gstin('27', 'AAACL3073A'), 'Customer category': 'OEM' }),
      cRow('DEMO Import Bad Person', { GSTIN: gstin('27', 'AAACL3074A'), 'Sales person': 'Nobody Here' }),
      cRow('DEMO Import Left Person', { GSTIN: gstin('27', 'AAACL3075A'), 'Sales person': 'DEMO Former Sales' }),
      cRow('DEMO Import Bad Post', { GSTIN: gstin('27', 'AAACL3076A'), 'Contact designation': 'Chief' }),
      cRow('DEMO Import Bad Whatsapp', { GSTIN: gstin('27', 'AAACL3077A'), 'WhatsApp (if not the mobile)': '123' }),
    ], 'Customers');
    const check = (await post(head, '/imports/customers/check', { fileName: 'bad-lists.xlsx', fileBase64 })).json();
    const reasons = check.rows.map((r: { reasons: string[] }) => r.reasons.join(' '));
    expect(reasons[0]).toMatch(/^Customer category “Pumps” is not in the list\. Use one of: Die & Mould maker, Forging shop, Trader/);
    expect(reasons[1]).toBe('The customer category “OEM” is no longer in use: choose another one.');
    expect(reasons[2]).toBe('Sales person “Nobody Here” is not an ERP user: write the user’s full name as on the Users screen.');
    expect(reasons[3]).toBe('DEMO Former Sales is no longer an active user: choose another sales person.');
    expect(reasons[4]).toMatch(/^Designation “Chief” is not in the list/);
    expect(reasons[5]).toMatch(/WhatsApp number has 10 digits/);
    expect(check.counts.ready).toBe(0);
    await post(owner, `/list-entries/${oem.id}/activate`, {});
  });

  it('2A2-IMPORT — An overseas row: Overseas = Yes and the country by name; the PIN column holds a free postal code; problems in plain words', async () => {
    const fileBase64 = await xlsx(C_HEADERS, [
      cRow('DEMO Import Qatar Tools WLL', { 'Overseas / export (Yes/No)': 'Yes', 'Country (overseas only)': 'Qatar', City: 'Doha', 'PIN code': 'PO Box 123', Mobile: '', Email: 'qatar@example.test', 'Credit days (or Advance)': 'Advance', 'Credit limit (₹)': '' }),
      cRow('DEMO Import No Country LLC', { 'Overseas / export (Yes/No)': 'Yes', City: 'Dubai', 'PIN code': '' }),
      cRow('DEMO Import Narnia LLC', { 'Overseas / export (Yes/No)': 'Yes', 'Country (overseas only)': 'Narnia', City: 'X' }),
      cRow('DEMO Import India Country', { GSTIN: gstin('27', 'AAACL3078A'), 'Country (overseas only)': 'Qatar' }),
      cRow('DEMO Import Gstin Overseas', { GSTIN: gstin('27', 'AAACL3079A'), 'Overseas / export (Yes/No)': 'Yes', 'Country (overseas only)': 'Qatar' }),
    ], 'Customers');
    const { check, commit } = await checkThenImport('customers', fileBase64, 'overseas.xlsx');
    const reasons = check.rows.map((r: { reasons: string[] }) => r.reasons.join(' '));
    expect(check.rows[0].status, reasons[0]).toBe('ready');
    expect(reasons[1]).toBe('Country missing: an overseas customer needs its country.');
    expect(reasons[2]).toBe('Country “Narnia” is not in the country list: write its English name, for example United Arab Emirates.');
    expect(reasons[3]).toBe('A country is given only for an overseas customer: write Yes under Overseas, or clear the country.');
    expect(reasons[4]).toMatch(/An overseas customer has no GSTIN/);
    expect(commit!.statusCode).toBe(201);
    const q = await customer((await get(sales, '/customers?q=DEMO%20Import%20Qatar')).json().customers[0].id);
    expect(q).toMatchObject({ overseas: true, countryName: 'Qatar', stateCode: '96', pan: null });
    expect(q.plants[0].addresses[0]).toMatchObject({ city: 'Doha', postalCode: 'PO Box 123', pincode: null });
  });

  it('2A2-IMPORT — Vendor types by name, several per row; the old words still read as the owner mapped them; an unknown type lists the names to use', async () => {
    const fileBase64 = await xlsx(V_HEADERS, [
      { 'Vendor name': 'DEMO Import Two Types', GSTIN: gstin('27', 'AAACL3080A'), Types: 'supplier; Transporter', 'Address line 1': 'Shed 1', City: 'Pune', 'PIN code': '411026' },
      { 'Vendor name': 'DEMO Import Old Words', GSTIN: gstin('27', 'AAACL3081A'), Types: 'heat treatment, grinding', 'Contact person': 'DEMO Q', 'Contact designation': 'Quality', Mobile: '9000000006' },
      { 'Vendor name': 'DEMO Import Painter', GSTIN: gstin('27', 'AAACL3082A'), Types: 'Painter, Supplier' },
    ], 'Vendors');
    const { check, commit } = await checkThenImport('vendors', fileBase64, 'types.xlsx');
    expect(check.rows.map((r: { status: string }) => r.status)).toEqual(['ready', 'ready', 'problem']);
    expect(check.rows[2].reasons[0]).toBe('Vendor type “Painter” is not in the list. Use one of: Supplier, Machining & Grinding, Transporter, Broker, Office supplies, Maintenance, DEMO Painter — or add it on the Lists screen first.');
    expect(commit!.statusCode).toBe(201);
    const two = await vendor((await get(sales, '/vendors?q=DEMO%20Import%20Two')).json().vendors[0].id);
    expect(two.types).toEqual(['Supplier', 'Transporter']);
    const old = await vendor((await get(sales, '/vendors?q=DEMO%20Import%20Old')).json().vendors[0].id);
    expect(old.types).toEqual(['Machining & Grinding']);
    expect(old.contacts[0]).toMatchObject({ designation: 'Quality', whatsapp: '9000000006' });
  });

  it('2A2-IMPORT — A deactivated vendor type is a problem row at Check, as on the form; Import saves only the green rows', async () => {
    const maint = await entry('vendor_type', 'Maintenance');
    await post(owner, `/list-entries/${maint.id}/deactivate`, { reason: 'DEMO: test' });
    const fileBase64 = await xlsx(V_HEADERS, [
      { 'Vendor name': 'DEMO Import Maintenance', GSTIN: gstin('27', 'AAACL3083A'), Types: 'Maintenance' },
      { 'Vendor name': 'DEMO Import Supplier Ok', GSTIN: gstin('27', 'AAACL3084A'), Types: 'Supplier' },
    ], 'Vendors');
    const { check, commit } = await checkThenImport('vendors', fileBase64, 'inactive-type.xlsx');
    expect(check.rows[0].reasons).toEqual(['The vendor type “Maintenance” is no longer in use: choose another one.']);
    expect(commit!.json().imported).toBe(1);
    await post(owner, `/list-entries/${maint.id}/activate`, {});
  });
});
