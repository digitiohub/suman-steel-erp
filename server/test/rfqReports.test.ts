// Phase 4a2 — makes, sharing, the reader route, the Vendor RFQ, the pipeline and the sales reports through the server,
// as the screens use them. Every test names its rule. Demo data only; money and weights travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerBody, gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const grade: Record<string, number> = {};
const vendor: Record<string, number> = {};
let customer = 0;
let enquiry = 0;
let reason = 0;
const CUSTOMER = 'DEMO Secret Customer';

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
async function ok(who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  const r = await send(who, method, url, payload);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const plusDays = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const line = (extra: Record<string, unknown> = {}) => ({ gradeId: grade.C45, shapeCode: 'SQUARE', dims: { side: '150', length: '3000' }, unit: 'pcs', quantity: '1', rate: '100', rateBasis: 'per_kg', ...extra });
const quote = async (lines: unknown[], extra: Record<string, unknown> = {}) => (await ok('sales', 'POST', '/quotations', { customerId: customer, validUntil: plusDays(7), lines, ...extra })).id as number;
async function sent(id: number): Promise<number> {
  await ok('sales', 'POST', `/quotations/${id}/prepare`);
  await ok('sales', 'POST', `/quotations/${id}/send`, { via: 'whatsapp', to: 'DEMO Buyer' });
  return id;
}
const OWNER_SAMPLE = 'Broker: DEMO Broker / Quotation: AZ_INQ-102443 / Grade: C-45 / Size: 150 x 150 / Length: 3000 / Qty: 1Pc / Rate: 85 per Kg / Make: JSW / Condition: VD Route / Payment Terms: 60 Days / Brokerage: 1% / Delivery: Ex-Taloja';

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['accounts', 'accounts'], ['head', 'accounts_head'], ['sales', 'sales'], ['stores', 'stores_dispatch'], ['purchase', 'purchase'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  for (const r of (await t.pool.query<{ id: number; code: string }>(`INSERT INTO erp.grade (code, material_code, description) VALUES ('C45', 'CARBON', 'DEMO Carbon'), ('P20', 'TOOL', 'DEMO Mould') RETURNING id::int AS id, code`)).rows) grade[r.code] = r.id;
  for (const r of (await t.pool.query<{ id: number; n: string }>(
    `INSERT INTO erp.vendor (legal_name, type_ids, is_unregistered, state_code) SELECT n, ARRAY[erp.list_entry_id('vendor_type', k)], true, '27' FROM (VALUES ('DEMO Mill', 'Supplier'), ('DEMO Stockist', 'Supplier'), ('DEMO Broker', 'Broker')) v(n, k) RETURNING id::int AS id, legal_name AS n`)).rows) vendor[r.n] = r.id;
  customer = (await ok('owner', 'POST', '/customers', customerBody(CUSTOMER, gstin('27', 'AAKCM9106F')))).id;
  const source = (await t.pool.query(`SELECT erp.list_entry_id('enquiry_source', 'Google Ads')::int AS id`)).rows[0].id;
  reason = (await t.pool.query(`SELECT erp.list_entry_id('lost_reason', 'Price')::int AS id`)).rows[0].id;
  enquiry = (await ok('sales', 'POST', '/enquiries', { customerId: customer, sourceId: source, items: 'C45 150 x 150 x 3000 1 pc' })).id;
});
afterAll(() => t?.close());

describe('Enquiry reader', () => {
  it('READ-PARTY — The customer is found by the sender’s mobile number; the lines come back green or amber', async () => {
    const mobile = (await t.pool.query(`SELECT k.mobile FROM erp.contact k JOIN erp.customer_site s ON s.id = k.customer_site_id WHERE s.customer_id = $1 AND k.mobile IS NOT NULL LIMIT 1`, [customer])).rows[0].mobile as string;
    const r = await ok('sales', 'POST', '/enquiries/read', { text: `From +91 ${mobile.slice(0, 5)} ${mobile.slice(5)}\nC-45 150 x 150 x 3000 1 pc\nP20 98x48x200 ground` });
    expect(r.party).toMatchObject({ kind: 'customer', id: customer });
    expect(r.lines).toMatchObject([{ grade: 'C45', shapeCode: 'SQUARE', unclear: [] }, { grade: 'P20', mg: true, unclear: ['The quantity is missing.'] }]);
  });
  it('READ-PARTY — Purchase may read text for an RFQ, but is not told whose number it is; Stores may not read', async () => {
    expect((await ok('purchase', 'POST', '/enquiries/read', { text: 'C45 150x150x3000 1 pc' })).party).toBeNull();
    expect((await send('stores', 'POST', '/enquiries/read', { text: 'x' })).statusCode).toBe(403);
    expect((await ok('sales', 'POST', '/enquiries/read', { fileBase64: Buffer.from('not a file').toString('base64') })).message).toMatch(/version 2/);
  });
});

describe('E10 — several makes on a line', () => {
  it('E10 — Two makes are offered, the total counts the first, and acceptance carries only the chosen one', async () => {
    const q = await quote([line({ make: 'JSW', options: [{ make: 'Tata', rate: '110' }] })]);
    const before = await ok('sales', 'GET', `/quotations/${q}`);
    const weight = before.lines[0].weightKg as string;
    expect(before.totals.material).toBe(before.lines[0].materialAmount);
    expect(before.lines[0].options).toMatchObject([{ make: 'Tata', rate: '110.00' }]);
    await sent(q);
    const share = (await ok('sales', 'GET', `/quotations/${q}/share-text`)).text as string;
    expect(share).toContain('JSW ₹100.00 per kg / Tata ₹110.00 per kg');
    expect(share).toContain('with the first make');
    const no = await send('sales', 'POST', `/quotations/${q}/accept`, { byName: 'DEMO Buyer' });
    expect(no.statusCode).toBe(409);
    expect(no.json().error).toContain('choose the make');
    await ok('sales', 'POST', `/quotations/${q}/accept`, { byName: 'DEMO Buyer', makes: { 1: 2 } });
    const after = await ok('sales', 'GET', `/quotations/${q}`);
    expect(after.lines[0]).toMatchObject({ make: 'Tata', rate: '110.00', options: [], weightKg: weight });
    expect((await ok('sales', 'GET', `/quotations/makes?gradeId=${grade.C45}`)).makes.sort()).toEqual(['JSW', 'Tata']);
  });
  it('E10 — A JSON number for a make’s rate is refused', async () => {
    const r = await send('sales', 'POST', '/quotations', { customerId: customer, validUntil: plusDays(7), lines: [line({ make: 'JSW', options: [{ make: 'Tata', rate: 110.5 }] })] });
    expect(r.statusCode).toBe(400);
  });
});

describe('E13 — sharing', () => {
  it('E13 — The WhatsApp text is refused with a confidential word, until an Owner allows it with a reason', async () => {
    await ok('owner', 'PUT', '/sales/settings', { validityDays: '7', marginLimitPct: '10', allowWidthMm: '0', allowLengthMm: '0', allowThickMm: '0', gstRate: '18', mgShapes: ['FLAT'], confidentialWords: ['broker'], silentDays: '60' });
    const q = await quote([line({ note: 'DEMO through broker' })]);
    await ok('sales', 'POST', `/quotations/${q}/prepare`);
    const r = await send('sales', 'GET', `/quotations/${q}/share-text`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('broker');
    await ok('owner', 'POST', `/quotations/${q}/allow-words`, { reason: 'DEMO agreed' });
    expect((await ok('sales', 'GET', `/quotations/${q}/share-text`)).text).toContain('Quotation QT/');
  });
});

describe('Vendor RFQ', () => {
  let rfq = 0;
  const view = async (who = 'sales') => ok(who, 'GET', `/rfqs/${rfq}`);
  it('RFQ — The number is RFQ/{year}/0001, and the request never names the customer, our rate or another vendor', async () => {
    await sent(await quote([line({ rate: '777.77' })], { enquiryId: enquiry }));
    const made = await ok('sales', 'POST', '/rfqs', { enquiryId: enquiry, vendorIds: Object.values(vendor), lines: [{ ...line(), makeWanted: 'JSW', conditionWanted: 'VD route' }] });
    rfq = made.id;
    expect(made.number).toMatch(/^RFQ\/\d\d-\d\d\/0001$/);
    const v = await view();
    expect(v.rfq.customer).toBe(CUSTOMER);
    expect(v.message).toContain(`Our enquiry ${made.number}`);
    expect(v.message).toContain('Item 1: Grade C45, Size Square 150, Length 3000, Qty 1 pcs, Make wanted JSW, Condition VD route');
    for (const secret of [CUSTOMER, '777.77', ...Object.keys(vendor), 'AAKCM9106F']) expect(v.message).not.toContain(secret);
    expect((await send('sales', 'GET', `/rfqs/${rfq}/request.pdf`)).rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });
  it('RP — Purchase makes RFQs but is not told the customer; the Accounts head, Stores and View only cannot open them', async () => {
    expect((await view('purchase')).rfq).toMatchObject({ customer: null, enquiryId: null });
    for (const who of ['head', 'stores', 'viewer']) expect((await send(who, 'GET', `/rfqs/${rfq}`)).statusCode, who).toBe(403);
  });
  it('RFQ-READ — The owner’s sample reply is understood and laid on the line', async () => {
    const r = await ok('purchase', 'POST', `/rfqs/${rfq}/read`, { text: OWNER_SAMPLE });
    expect(r).toMatchObject({ vendorRef: 'AZ_INQ-102443', paymentDays: '60', brokeragePct: '1', validUntil: null });
    expect(r.deliveryPointId).not.toBeNull();
    expect(r.lines).toEqual([{ lineNo: 1, rate: '85', rateBasis: 'per_kg', make: 'JSW', condition: 'VD Route', unclear: [] }]);
  });
  it('RFQ — Landed cost, lowest marked, a reason when another is chosen, and the quotation takes the cost while it is valid', async () => {
    const v = await view();
    const of = (name: string) => v.vendors.find((x: { name: string }) => x.name === name).id as number;
    const point = (await ok('sales', 'GET', '/rfqs/choices')).deliveryPoints.find((p: { name: string }) => p.name === 'Ex-Taloja');
    expect(point.freightPerKg).toBeNull();
    await ok('purchase', 'PUT', `/rfqs/delivery-points/${point.id}`, { name: 'Ex-Taloja', freightPerKg: '1.50' });
    const reply = (name: string, rate: string, extra: Record<string, unknown>) => ok('purchase', 'POST', `/rfqs/${rfq}/vendors/${of(name)}/reply`, { text: OWNER_SAMPLE, lines: [{ lineNo: 1, rate, rateBasis: 'per_kg' }], ...extra });
    await reply('DEMO Broker', '85', { brokeragePct: '1', deliveryPointId: point.id, paymentDays: '60', validUntil: plusDays(3) });
    await reply('DEMO Mill', '86', { validUntil: plusDays(3) });
    await ok('purchase', 'POST', `/rfqs/${rfq}/vendors/${of('DEMO Stockist')}/reply`, { notAvailable: true });
    const now = await view();
    expect(now.lines[0].replies.map((r: Record<string, unknown>) => [r.vendor, r.landedPerKg, r.lowest])).toEqual([['DEMO Mill', '86.00', true], ['DEMO Broker', '87.35', false]]); // 85 + 0.85 + 1.50
    const broker = now.lines[0].replies[1].id;
    const no = await send('purchase', 'POST', `/rfqs/${rfq}/choose`, { replyId: broker });
    expect(no.statusCode).toBe(409);
    expect(no.json().error).toContain('not the lowest');
    await ok('purchase', 'POST', `/rfqs/${rfq}/choose`, { replyId: broker, reason: 'DEMO ready stock' });
    const p = await ok('sales', 'POST', '/quotations/preview', { customerId: customer, enquiryId: enquiry, lines: [line()] });
    expect(p.lines[0].margin).toEqual({ lineNo: 1, costPerKg: '87.35', costSource: 'rfq' }); // the cost for Sales, never the margin
    expect((await ok('owner', 'POST', '/quotations/preview', { customerId: customer, enquiryId: enquiry, lines: [line()] })).lines[0].margin.marginPct).toBe('12.65');
  });
  it('E13 — Nothing of the vendor is on the customer’s PDF data or share text', async () => {
    const q = await sent(await quote([line()], { enquiryId: enquiry }));
    const share = (await ok('sales', 'GET', `/quotations/${q}/share-text`)).text as string;
    const doc = JSON.stringify((await t.pool.query('SELECT erp.quotation_document($1) AS d', [q])).rows[0].d);
    for (const text of [share, doc]) for (const secret of [...Object.keys(vendor), '87.35', 'AZ_INQ', 'rokerage']) expect(text).not.toContain(secret);
  });
});

describe('Pipeline and reports', () => {
  it('CRM — The board shows the enquiry with its value; a lost enquiry needs its reason', async () => {
    const board = await ok('sales', 'GET', '/enquiries/pipeline');
    expect(board.columns.map((c: { key: string }) => c.key)).toEqual(['new', 'quoted', 'negotiation', 'won', 'lost']);
    expect(board.columns.flatMap((c: { cards: { id: number; value: string }[] }) => c.cards)[0]).toMatchObject({ id: enquiry, party: CUSTOMER });
    const e2 = (await ok('sales', 'POST', '/enquiries', { customerId: customer, sourceId: (await t.pool.query(`SELECT erp.list_entry_id('enquiry_source', 'Phone')::int AS id`)).rows[0].id, items: 'DEMO lost one' })).id;
    expect((await send('sales', 'POST', `/enquiries/${e2}/lost`, {})).statusCode).toBe(400);
    await ok('sales', 'POST', `/enquiries/${e2}/lost`, { lostReasonId: reason, competitorRate: '91.50' });
    expect((await ok('sales', 'GET', '/sales/reports/lost')).rows).toMatchObject([{ reason: 'Price', competitor: '91.50' }]);
  });
  it('CRM — Cost per enquiry and per order from the Ads spend; only Owners see or enter it', async () => {
    const google = (await ok('owner', 'GET', '/sales/ads-spend')).sources.find((s: { name: string }) => s.name === 'Google Ads').id;
    expect((await send('sales', 'PUT', '/sales/ads-spend', { sourceId: google, month: today().slice(0, 7), amount: '5000' })).statusCode).toBe(403);
    expect((await send('sales', 'GET', '/sales/ads-spend')).statusCode).toBe(403);
    await ok('owner', 'PUT', '/sales/ads-spend', { sourceId: google, month: today().slice(0, 7), amount: '4000' });
    await ok('owner', 'PUT', '/sales/ads-spend', { sourceId: google, month: today().slice(0, 7), amount: '5000' }); // the same month is corrected, not added
    const row = (r: { rows: Record<string, unknown>[] }) => r.rows.find((x) => x.name === 'Google Ads')!;
    expect(row(await ok('owner', 'GET', '/sales/reports/ads'))).toMatchObject({ enquiries: 1, spend: '5000.00', perEnquiry: '5000.00', perOrder: null });
    expect(row(await ok('sales', 'GET', '/sales/reports/ads'))).not.toHaveProperty('spend');
  });
  it('CRM — Every report opens on the screen, as Excel and as PDF; margins only for Owners', async () => {
    const won = (await ok('owner', 'GET', '/sales/reports/conversion?by=customer')).rows[0];
    expect(won).toMatchObject({ name: CUSTOMER, won: 1 });
    for (const name of ['conversion', 'conversion?by=grade', 'conversion?by=source', 'months', 'response', 'lost', 'customers', 'ads', 'rfq', 'rfq-rates']) {
      const [path, query = ''] = name.split('?');
      expect((await ok('sales', 'GET', `/sales/reports/${path}?${query}`)).columns.length).toBeGreaterThan(2);
      const x = await send('sales', 'GET', `/sales/reports/${path}/export.xlsx?${query}`);
      expect(x.rawPayload.subarray(0, 2).toString(), name).toBe('PK');
      expect((await send('sales', 'GET', `/sales/reports/${path}/export.pdf?${query}`)).rawPayload.subarray(0, 5).toString(), name).toBe('%PDF-');
      expect((await send('purchase', 'GET', `/sales/reports/${path}`)).statusCode).toBe(403);
    }
    const months = async (who: string) => (await ok(who, 'GET', '/sales/reports/months')).columns.map((c: { key: string }) => c.key);
    expect(await months('sales')).not.toContain('margin');
    expect(await months('owner')).toContain('margin');
    expect((await send('sales', 'GET', '/sales/reports/nothing')).statusCode).toBe(404);
  });
  it('CRM — A customer with nothing for longer than the set days is on the follow-up list', async () => {
    expect((await ok('sales', 'GET', '/follow-ups/silent?whose=all'))).toMatchObject({ total: 0, days: 60 });
    await t.pool.query(`SELECT set_config('erp.user_id', '', false)`);
    const r = await t.pool.query('SELECT customer_id::int AS id FROM erp.silent_customers($1::date + 61)', [today()]);
    expect(r.rows).toEqual([{ id: customer }]);
  });
});
