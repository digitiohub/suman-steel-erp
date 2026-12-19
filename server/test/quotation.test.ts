// Phase 4a1 — sales settings, enquiries, follow-ups and the quotation through the server, as the screens use them.
// Every test names the rule it proves (docs/blueprint/Sales.md E01–E15; the design points QM-…; CR: the enquiry
// register). Demo data only; money, sizes and weights always travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { groupLines } from '../src/sales/quotation.js';
import { customerBody, gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
let customer = 0;
let other = 0;
let prospect = 0;
let source = 0;
let lostReason = 0;
const grade: Record<string, number> = {};
const process_: Record<string, number> = {};

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const round = (extra: Record<string, unknown> = {}) => ({ gradeId: grade.EN31, shapeCode: 'ROUND', dims: { dia: '50', length: '1000' }, unit: 'pcs', quantity: '2', rate: '100', rateBasis: 'per_kg', ...extra });
const flat = (extra: Record<string, unknown> = {}) => ({ gradeId: grade.P20, shapeCode: 'FLAT', dims: { width: '98', thickness: '48', length: '200' }, unit: 'pcs', quantity: '10', rate: '400', rateBasis: 'per_kg', ...extra });
const body = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ customerId: customer, validUntil: plusDays(today(), 7), lines, ...extra });
async function make(lines: unknown[], extra: Record<string, unknown> = {}, who = 'sales'): Promise<number> {
  const r = await send(who, 'POST', '/quotations', body(lines, extra));
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as number;
}
async function sent(lines: unknown[], extra: Record<string, unknown> = {}): Promise<number> {
  const q = await make(lines, extra);
  expect((await send('sales', 'POST', `/quotations/${q}/prepare`)).statusCode).toBe(200);
  const r = await send('sales', 'POST', `/quotations/${q}/send`, { via: 'whatsapp', to: 'DEMO Buyer' });
  expect(r.statusCode, r.body).toBe(200);
  return q;
}
const view = async (q: number, who = 'sales') => (await send(who, 'GET', `/quotations/${q}`)).json();

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['accounts', 'accounts'], ['head', 'accounts_head'], ['sales', 'sales'], ['stores', 'stores_dispatch'], ['purchase', 'purchase'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  for (const r of (await t.pool.query<{ id: number; code: string }>(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('P20', 'TOOL', 'DEMO Mould') RETURNING id::int AS id, code`)).rows) grade[r.code] = r.id;
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT $1, 'ROUND', 50, id FROM erp.hsn_code`, [grade.EN31]);
  for (const [name, pan] of [['DEMO Tooling', 'AAKCM9106F'], ['DEMO Other', 'AAECM9101A']] as const) {
    const c = await send('owner', 'POST', '/customers', customerBody(name, gstin('27', pan)));
    expect(c.statusCode, c.body).toBe(201);
    if (name === 'DEMO Tooling') customer = c.json().id;
    else other = c.json().id;
  }
  source = (await t.pool.query<{ id: number }>(`SELECT erp.list_entry_id('enquiry_source', 'Phone')::int AS id`)).rows[0]!.id;
  lostReason = (await t.pool.query<{ id: number }>(`SELECT erp.list_entry_id('lost_reason', 'Price')::int AS id`)).rows[0]!.id;
  const r = await send('owner', 'PUT', '/sales/settings', { validityDays: '7', marginLimitPct: '10', allowWidthMm: '4', allowLengthMm: '5', allowThickMm: '4', paymentTerms: 'DEMO 30 days', deliveryTerms: 'DEMO ex-Vasai', gstRate: '18', mgShapes: ['FLAT', 'SQUARE', 'PLATE', 'BLOCK'], confidentialWords: ['margin', 'our cost'] });
  expect(r.statusCode, r.body).toBe(200);
  for (const [name, rateBasis, sellRate, faceRule] of [['Mill', 'per_piece', '45', null], ['Grind', 'per_sq_inch', '1.25', 'all_six'], ['Unset', 'per_sq_inch', '1.25', null]] as const) {
    const p = await send('owner', 'POST', '/sales/processes', { name, rateBasis, sellRate, faceRule, costRate: name === 'Mill' ? '30' : '' });
    expect(p.statusCode, p.body).toBe(201);
    process_[name] = p.json().id;
  }
  const p = await send('sales', 'POST', '/prospects', { name: 'DEMO New Moulds', phone: '90000 00009' });
  expect(p.statusCode, p.body).toBe(201);
  prospect = p.json().id;
});
afterAll(() => t?.close());

describe('Sales settings and who may do what', () => {
  it('RP — only an Owner changes the settings; Sales and the Accounts head read them; Stores, Purchase and View only do not', async () => {
    expect((await send('sales', 'PUT', '/sales/settings', {})).statusCode).toBe(403);
    expect((await send('sales', 'POST', '/sales/processes', {})).statusCode).toBe(403);
    for (const who of ['sales', 'accounts', 'head']) expect((await send(who, 'GET', '/sales/settings')).statusCode, who).toBe(200);
    for (const who of ['stores', 'purchase', 'viewer']) expect((await send(who, 'GET', '/sales/settings')).statusCode, who).toBe(403);
  });
  it('RP — Stores, Purchase and View only see no quotation, enquiry or follow-up, and make none', async () => {
    for (const who of ['stores', 'purchase', 'viewer']) {
      for (const url of ['/quotations', '/quotations/export.xlsx', '/quotations/1', '/quotations/1/quotation.pdf', '/enquiries', '/enquiries/1', '/enquiries/export.xlsx', '/follow-ups', '/prospects']) expect((await send(who, 'GET', url)).statusCode, `${who} ${url}`).toBe(403);
      for (const url of ['/quotations', '/enquiries', '/quotations/preview', '/follow-ups/activities']) expect((await send(who, 'POST', url, {})).statusCode, `${who} ${url}`).toBe(403);
    }
  });
  it('Settings — a JSON number for a rate or a third decimal is refused; the change is in the activity log', async () => {
    const r = await send('owner', 'POST', '/sales/processes', { name: 'X', rateBasis: 'per_kg', sellRate: 12.5 });
    expect(r.statusCode).toBe(400);
    expect(r.json().fields.sellRate).toContain('as text');
    expect((await send('owner', 'POST', '/sales/processes', { name: 'X', rateBasis: 'per_kg', sellRate: '12.555' })).json().fields.sellRate).toContain('decimal');
    expect((await send('owner', 'POST', '/sales/processes', { name: 'mill', rateBasis: 'per_kg' })).json().error).toContain('already has this name');
    const log = await t.pool.query(`SELECT 1 FROM erp.activity_log WHERE table_name = 'sales_settings' AND changes->'allow_width_mm' IS NOT NULL AND user_id = $1`, [users.owner!.id]);
    expect(log.rowCount).toBe(1);
  });
});

describe('The quotation', () => {
  it('E08 — ₹1,000 per piece × 2 = ₹2,000, + GST ₹360 = ₹2,360, never rate × kg', async () => {
    const r = (await send('sales', 'POST', '/quotations/preview', body([round({ rate: '1000', rateBasis: 'per_piece' })]))).json();
    expect(r.totals).toMatchObject({ subTotal: '2000.00', gst: '360.00', cgst: '180.00', sgst: '180.00', igst: '0.00', grandTotal: '2360' });
    expect(r.lines[0]).toMatchObject({ materialAmount: '2000.00', problem: null });
  });
  it('E15, S03, CT06 — finish 98 × 48 × 200 is cut 102 × 52 × 205; kg on the rough size; ₹45 × 10; light cut keeps the finish size', async () => {
    const r = (await send('sales', 'POST', '/quotations/preview', body([flat({ mg: true, mgProcessId: process_.Mill }), flat({ mg: true, mgProcessId: process_.Mill, lightCut: true }), flat({ mg: true, mgProcessId: process_.Unset })]))).json();
    expect(r.lines[0]).toMatchObject({ roughSize: expect.stringContaining('102 × 52'), weightKg: '85.355', mgPerPiece: '45.00', mgAmount: '450.00', problem: null });
    expect(r.lines[1].weightKg).toBe('73.853');
    expect(r.lines[2].problem.message).toContain('Face rule not set for Unset');
  });
  it('E15 — machining on a round bar is refused in the preview and when saving', async () => {
    const r = (await send('sales', 'POST', '/quotations/preview', body([round({ mg: true, mgProcessId: process_.Mill })]))).json();
    expect(r.lines[0].problem.message).toBe('No machining for a round bar.');
    const s = await send('sales', 'POST', '/quotations', body([round({ mg: true, mgProcessId: process_.Mill })]));
    expect(s.statusCode).toBe(409);
    expect(s.body).toContain('No machining or grinding on a round bar');
  });
  it('E03 — a customer, a validity date and, for every line, grade, shape and quantity are needed; a number sent as JSON is refused', async () => {
    const r = await send('sales', 'POST', '/quotations', { lines: [{ shapeCode: 'ROUND', dims: { dia: 50 }, rate: 12.5 }] });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json().fields)).toEqual(expect.arrayContaining(['party', 'validUntil', 'lines.1.grade', 'lines.1.quantity', 'lines.1.dims.dia', 'lines.1.rate']));
    const q = await make([round({ rate: '' })]);
    const p = await send('sales', 'POST', `/quotations/${q}/prepare`);
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain('Line 1: Enter the rate.');
  });
  it('E04, E05, E11 — it gets its number when prepared; 7 days validity; the terms come from the customer, then the company', async () => {
    const c = (await send('sales', 'GET', '/quotations/choices')).json();
    expect(c.validUntil).toBe(plusDays(today(), 7));
    expect((await send('owner', 'PUT', `/customers/${customer}/selling-terms`, { paymentTerms: 'DEMO advance', allowWidthMm: '6', mgRates: [{ processId: process_.Mill, ownRate: '40' }] })).statusCode).toBe(200);
    expect((await send('sales', 'GET', `/quotations/defaults?customerId=${customer}`)).json()).toMatchObject({ paymentTerms: 'DEMO advance', deliveryTerms: 'DEMO ex-Vasai', allowWidthMm: '6', allowLengthMm: '5' });
    const r = (await send('sales', 'POST', '/quotations/preview', body([flat({ mg: true, mgProcessId: process_.Mill })]))).json();
    expect(r.lines[0]).toMatchObject({ mgRate: '40.00', roughDims: { width: '104', thickness: '52', length: '205' } });
    const q = await make([round()]);
    expect((await view(q)).quotation.number).toBeNull();
    expect((await send('sales', 'POST', `/quotations/${q}/prepare`)).json().number).toMatch(/^QT\/\d\d-\d\d\/0001$/);
    expect((await view(q)).quotation).toMatchObject({ status: 'prepared', title: expect.stringContaining('/0001') });
  });
  it('E05 — after its validity date a sent quotation shows Expired, and is found under Expired', async () => {
    const q = await sent([round()]);
    t.clock.advance(9 * 86_400_000);
    try {
      cookies.sales = await t.login(users.sales!);
      expect((await view(q)).quotation.shownStatus).toBe('expired');
      const list = (await send('sales', 'GET', '/quotations?status=expired')).json();
      expect(list.quotations.map((x: { id: number }) => x.id)).toContain(q);
    } finally {
      t.clock.advance(-9 * 86_400_000);
      cookies.sales = await t.login(users.sales!);
    }
  });
  it('E06 — a sent quotation is not changed but revised, with a reason; the earlier version stays readable', async () => {
    const q = await sent([round({ rate: '100' })]);
    expect((await send('sales', 'PUT', `/quotations/${q}`, body([round({ rate: '90' })]))).body).toContain('make a revision');
    expect((await send('sales', 'POST', `/quotations/${q}/revise`, {})).statusCode).toBe(400);
    expect((await send('sales', 'POST', `/quotations/${q}/revise`, { reason: 'DEMO asked for less' })).json()).toEqual({ revision: 1 });
    expect((await send('sales', 'PUT', `/quotations/${q}`, body([round({ rate: '90' })], { customerId: other }))).body).toContain('same customer');
    expect((await send('sales', 'PUT', `/quotations/${q}`, body([round({ rate: '90' })]))).statusCode).toBe(200);
    const now = await view(q);
    expect(now.quotation.title).toMatch(/-R1$/);
    expect(now.lines[0].rate).toBe('90.00');
    const old = (await send('sales', 'GET', `/quotations/${q}/revisions/0`)).json();
    expect(old).toMatchObject({ reason: 'DEMO asked for less', lines: [{ rate: '100.00' }] });
    expect((await send('sales', 'GET', `/quotations/${q}/quotation.pdf?revision=0`)).headers['content-type']).toBe('application/pdf');
  });
  it('E12 — no cost: it is sent all the same, the Owners get an alert; margins go to Owners only, on every reply', async () => {
    const q = await sent([round()]);
    const alerts = (await send('owner', 'GET', '/alerts')).json().alerts as { kind: string; ref_id: string | number; message: string }[];
    expect(alerts.find((a) => a.kind === 'low_margin' && Number(a.ref_id) === q)?.message).toContain('line 1: no cost');
    const forSales = await send('sales', 'GET', `/quotations/${q}`);
    for (const key of ['marginPct', '"low"', 'costAmount', 'sellAmount']) expect(forSales.body, key).not.toContain(key);
    expect(forSales.json().lines[0].margin).toEqual({ lineNo: 1, costPerKg: null, costSource: 'none' });
    expect((await view(q, 'owner')).lines[0].margin).toMatchObject({ low: true, marginPct: null });
    for (const r of [await send('sales', 'POST', '/quotations/preview', body([round()])), await send('sales', 'GET', '/quotations'), await send('accounts', 'GET', `/quotations/${q}`)]) expect(r.body).not.toContain('marginPct');
  });
  it('E12 — the margin is worked out on the last purchase order when nothing is in stock', async () => {
    await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('DEMO Mill', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], true, '27')`);
    await t.pool.query(`INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, inter_state, created_by) SELECT 1, id, current_date, current_date + 5, 30, 'paid', false, $1 FROM erp.vendor WHERE legal_name = 'DEMO Mill'`, [users.owner!.id]);
    await t.pool.query(`INSERT INTO erp.purchase_order_line (po_id, line_no, product_id, unit, quantity, weight_kg, rate_basis, rate, hsn_id, hsn_rate_id, gst_rate) SELECT o.id, 1, p.id, 'kg', 100, 100, 'per_kg', 95, p.hsn_id, r.id, r.gst_rate FROM erp.purchase_order o, erp.product p JOIN erp.hsn_rate r ON r.hsn_id = p.hsn_id`);
    const cost = async () => (await send('owner', 'POST', '/quotations/preview', body([round({ rate: '100' }), round({ rate: '120', dims: { dia: '50', length: '900' } })]))).json().lines.map((l: { margin: unknown }) => l.margin);
    expect((await cost())[0]).toMatchObject({ costSource: 'none' });      // a draft order is no cost
    await t.pool.query(`SELECT set_config('erp.user_id', '', false)`);
    const c = await t.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`UPDATE erp.purchase_order o SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = $1, confirmed_at = now(), approval = 'not_needed' FROM erp.next_document_number('purchase_order', 'purchase_order', current_date, $1) n`, [users.owner!.id]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const [low, fine] = await cost();
    expect(low).toMatchObject({ costSource: 'last_po', costPerKg: '95.00', marginPct: '5.00', low: true });
    expect(fine).toMatchObject({ marginPct: '20.83', low: false });
  });
  it('E13 — a confidential word stops the PDF and the sending; only an Owner lets it through, with a reason', async () => {
    const q = await make([round({ note: 'DEMO includes our margin' })]);
    await send('sales', 'POST', `/quotations/${q}/prepare`);
    expect((await send('sales', 'POST', `/quotations/${q}/send`, { via: 'email', to: 'x' })).body).toContain('confidential words (margin)');
    expect((await send('sales', 'GET', `/quotations/${q}/quotation.pdf`)).statusCode).toBe(409);
    expect((await send('sales', 'POST', `/quotations/${q}/allow-words`, { reason: 'x' })).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/quotations/${q}/allow-words`, { reason: 'DEMO a plant margin, not ours' })).statusCode).toBe(200);
    expect((await send('sales', 'GET', `/quotations/${q}/quotation.pdf`)).statusCode).toBe(200);
    expect((await send('sales', 'POST', `/quotations/${q}/send`, { via: 'email', to: 'x' })).statusCode).toBe(200);
  });
  it('QM-GROUP — same size in two thicknesses shares a letter; an identical line is asked about', async () => {
    const r = (await send('sales', 'POST', '/quotations/preview', body([flat(), flat({ dims: { width: '98', thickness: '50', length: '200' } }), flat(), round()]))).json();
    expect(r.lines.map((l: { group?: string; thicknesses?: number; duplicateOf?: number }) => [l.group, l.thicknesses, l.duplicateOf])).toEqual([['A', 2, undefined], ['A', 2, undefined], ['A', 2, 1], [undefined, undefined, undefined]]);
    expect(groupLines([]).size).toBe(0);
  });
  it('Rate hint — the last rate quoted to this customer for the same grade and shape is shown beside the line', async () => {
    const r = (await send('sales', 'POST', '/quotations/preview', body([round({ dims: { dia: '63', length: '500' } })]))).json();
    expect(r.lines[0].lastQuoted).toMatchObject({ rate: '100.00', basis: 'per_kg' });
    const elsewhere = (await send('sales', 'POST', '/quotations/preview', body([round()], { customerId: other }))).json();
    expect(elsewhere.lines[0].lastQuoted).toBeNull();
  });
  it('E01 — accepted needs who accepted it; a draft is cancelled with a reason, never deleted', async () => {
    const q = await sent([round()]);
    expect((await send('sales', 'POST', `/quotations/${q}/accept`, {})).json().fields.byName).toBeTruthy();
    expect((await send('sales', 'POST', `/quotations/${q}/accept`, { byName: 'DEMO Buyer', poRef: 'DEMO PO 7' })).statusCode).toBe(200);
    expect((await view(q)).quotation).toMatchObject({ status: 'accepted', customerPoRef: 'DEMO PO 7' });
    const d = await make([round()]);
    expect((await send('sales', 'POST', `/quotations/${d}/cancel`, {})).statusCode).toBe(400);
    expect((await send('sales', 'POST', `/quotations/${d}/cancel`, { reason: 'DEMO typed twice' })).statusCode).toBe(200);
  });
});

describe('Enquiries and follow-ups (CR)', () => {
  const enquiry = async (extra: Record<string, unknown> = {}) => send('sales', 'POST', '/enquiries', { prospectId: prospect, sourceId: source, items: 'DEMO P20 98 x 48 x 200, 10 pcs', ...extra });
  it('CR — the source is required, and exactly one customer or prospect', async () => {
    expect((await enquiry({ sourceId: '' })).json().fields.sourceId).toContain('where');
    expect((await enquiry({ customerId: customer })).json().fields.party).toBeTruthy();
    expect((await enquiry({ receivedAt: `${plusDays(today(), 2)}T10:00` })).json().fields.receivedAt).toContain('future');
  });
  it('E01, E02, CR — enquiry of a prospect → quotation → sent: Quoted, two follow-ups; lost takes the enquiry along', async () => {
    const e = (await enquiry()).json().id as number;
    const q = await sent([round()], { customerId: undefined, prospectId: prospect, enquiryId: e });
    let d = (await send('sales', 'GET', `/enquiries/${e}`)).json();
    expect(d.enquiry.status).toBe('quoted');
    expect(d.quotations).toHaveLength(1);
    expect(d.activities.map((a: { followUpOn: string }) => a.followUpOn).sort()).toHaveLength(2);
    expect((await send('sales', 'POST', `/enquiries/${e}/lost`, { lostReasonId: lostReason })).body).toContain('open quotation');
    expect((await send('sales', 'POST', `/quotations/${q}/lost`, {})).json().fields.lostReasonId).toBeTruthy();
    expect((await send('sales', 'POST', `/quotations/${q}/lost`, { lostReasonId: lostReason, competitorRate: '95.50', note: 'DEMO' })).statusCode).toBe(200);
    d = (await send('sales', 'GET', `/enquiries/${e}`)).json();
    expect(d.enquiry).toMatchObject({ status: 'lost', lostReason: 'Price', competitorRate: '95.50' });
    expect(d.activities.every((a: { doneAt: string | null }) => a.doneAt)).toBe(true);
  });
  it('CR — Log call with a follow-up date puts it on the salesperson’s list; closing it takes it off', async () => {
    const r = await send('sales', 'POST', '/follow-ups/activities', { customerId: customer, kind: 'call', note: 'DEMO will confirm', followUpOn: today() });
    expect(r.statusCode, r.body).toBe(201);
    const mine = async () => (await send('sales', 'GET', '/follow-ups')).json().followUps.map((f: { id: number }) => f.id);
    expect(await mine()).toContain(r.json().id);
    expect((await send('accounts', 'GET', '/follow-ups')).json().total).toBe(0);
    expect((await send('sales', 'POST', `/follow-ups/${r.json().id}/done`)).statusCode).toBe(200);
    expect(await mine()).not.toContain(r.json().id);
  });
  it('CR — a follow-up two days overdue raises one Owner alert', async () => {
    const r = await send('sales', 'POST', '/follow-ups/activities', { customerId: customer, note: 'DEMO call back', followUpOn: today() });
    t.clock.advance(2 * 86_400_000);
    try {
      cookies.sales = await t.login(users.sales!);
      await send('sales', 'GET', '/follow-ups');
      await send('sales', 'GET', '/follow-ups');
      const n = await t.pool.query(`SELECT 1 FROM erp.owner_alert WHERE kind = 'follow_up_overdue' AND ref_id = $1`, [r.json().id]);
      expect(n.rowCount).toBe(1);
    } finally {
      t.clock.advance(-2 * 86_400_000);
      cookies.sales = await t.login(users.sales!);
    }
  });
  it('CR — the customer’s file is kept with the enquiry: checked by its content, and opening it is in the activity log', async () => {
    const e = (await enquiry()).json().id as number;
    const post = (fileName: string, data: string) => send('sales', 'POST', `/enquiries/${e}/documents`, { fileName, fileBase64: Buffer.from(data).toString('base64') });
    expect((await post('list.pdf', 'MZ not a pdf')).statusCode).toBe(400);
    const r = await post('list.pdf', '%PDF-1.4 DEMO');
    expect(r.statusCode, r.body).toBe(201);
    expect((await send('sales', 'GET', `/enquiry-documents/${r.json().id}/list.pdf`)).headers['content-type']).toBe('application/pdf');
    expect((await t.pool.query(`SELECT 1 FROM erp.activity_log WHERE table_name = 'enquiry_document' AND action = 'view'`)).rowCount).toBe(1);
    expect((await send('stores', 'GET', `/enquiry-documents/${r.json().id}/list.pdf`)).statusCode).toBe(403);
  });
  it('Exports — enquiries and quotations open as Excel files; the history reads in words', async () => {
    for (const url of ['/enquiries/export.xlsx', '/quotations/export.xlsx']) expect((await send('sales', 'GET', url)).statusCode, url).toBe(200);
    const q = (await send('sales', 'GET', '/quotations')).json().quotations[0].id;
    const h = await send('owner', 'GET', `/quotations/${q}/history`);
    expect(h.statusCode).toBe(200);
    expect(h.json().entries.length).toBeGreaterThan(0);
  });
});
