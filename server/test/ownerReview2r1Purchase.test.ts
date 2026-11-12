// Step 2r1, Part B — the owner's answers of 12 Nov 2026 on Phase 3a, through the server as the screens use it.
// A draft PO sent before its rates are final (DPO reference), unregistered suppliers, the Owner's own large order,
// the holiday list. Every test names the rule (docs/blueprint/Purchase.md O03, O04, O06, O09, O10, O13, O15).
// Demo data only; money and quantities always travel as text.

import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const v: Record<string, number> = {};
let product = 0;

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['purchase', 'purchase'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM erp.grade g, erp.hsn_code h`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product`);
  product = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.product')).rows[0]!.id;
  const supplier = `ARRAY[erp.list_entry_id('vendor_type', 'Supplier')]`;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Kolhapur Alloys', ${supplier}, $1, 'AAKCM9106F', '27', 45)`, [gstin('27', 'AAKCM9106F')]);
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('DEMO Local Scrap Trader', ${supplier}, true, '27')`);
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, is_overseas, state_code, country_code) VALUES ('DEMO Nordic Steel AB', ${supplier}, true, '96', 'SE')`);
  for (const r of (await t.pool.query<{ id: number; n: string }>('SELECT id::int AS id, legal_name AS n FROM erp.vendor')).rows) v[r.n] = r.id;
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const order = (vendor: string, lines: Record<string, unknown>[]) => ({ vendorId: v[vendor], deliveryDate: plusDays(today(), 3), paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines });
async function draft(who: string, vendor: string, lines: Record<string, unknown>[]): Promise<number> {
  const r = await send(who, 'POST', '/purchase-orders', order(vendor, lines));
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as number;
}
const detail = async (id: number, who = 'purchase') => (await send(who, 'GET', `/purchase-orders/${id}`)).json();
const dpoCount = async () => Number((await t.pool.query(`SELECT count(*) AS n FROM erp.document_number WHERE series_key = 'purchase_order_draft'`)).rows[0].n);

/** The text a PDF shows (pdfkit's standard fonts write it as hex strings inside compressed streams). */
function pdfText(pdf: Buffer): string {
  let out = '';
  let at = 0;
  for (;;) {
    const s = pdf.indexOf('stream\n', at);
    if (s < 0) break;
    const e = pdf.indexOf('\nendstream', s);
    let body: Buffer;
    try {
      body = inflateSync(pdf.subarray(s + 7, e));
    } catch {
      at = e + 10;
      continue;
    }
    for (const m of body.toString('latin1').matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(m[1]!, 'hex').toString('latin1');
    out += '\n';
    at = e + 10;
  }
  return out.replace(/\u0097/g, '—');
}

describe('2R1 — a draft PO sent before the rate is final (owner, 12 Nov 2026)', () => {
  let id = 0;

  it('2R1-B1 — A draft with lines but no rates is sent to the vendor: it gets DPO/26-27/0001, the send is recorded, it stays a draft', async () => {
    id = await draft('purchase', 'DEMO Kolhapur Alloys', [{ productId: product, quantity: '2000', unit: 'kg' }]);
    const before = await detail(id);
    expect(before.may).toMatchObject({ sendDraft: true, draftPdf: false, pdf: false });
    expect((await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`)).json().error).toMatch(/not been sent yet/);
    const noWording = await send('purchase', 'POST', `/purchase-orders/${id}/send-draft`, { via: 'whatsapp' });
    expect(noWording.json().fields.rateWording).toMatch(/As negotiated.*Through broker/);
    expect(await dpoCount()).toBe(0);
    const r = await send('purchase', 'POST', `/purchase-orders/${id}/send-draft`, { via: 'whatsapp', rateWording: 'through_broker', note: 'DEMO rate via broker' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().draftNumber).toMatch(/^DPO\/\d\d-\d\d\/0001$/);
    const d = await detail(id);
    expect(d.order).toMatchObject({ status: 'draft', number: null, draftNumber: r.json().draftNumber, draftRateWordingLabel: 'Through broker' });
    expect(d.sends[0]).toMatchObject({ draft: true, via: 'whatsapp', recordedBy: 'DEMO purchase', note: 'DEMO rate via broker' });
    expect(d.may).toMatchObject({ draftPdf: true, confirm: true, edit: true });
  });

  it('2R1-B2 — The draft PDF says "DRAFT PURCHASE ORDER — rate to be confirmed", shows "Through broker" for the rate and no totals; WhatsApp text the same', async () => {
    const pdf = await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`);
    expect(pdf.statusCode, pdf.body).toBe(200);
    const text = pdfText(pdf.rawPayload);
    expect(text).toContain('DRAFT PURCHASE ORDER — rate to be confirmed');
    expect(text).toMatch(/DPO\/\d\d-\d\d\/0001/);
    expect(text).toContain('Through broker');
    expect(text).not.toContain('Value before GST');
    expect(text).not.toMatch(/(?<!D)PO\/\d\d-\d\d\//);
    expect(pdf.headers['content-disposition']).toMatch(/DPO-\d\d-\d\d-0001\.pdf/);
    const wa = (await send('purchase', 'GET', `/purchase-orders/${id}/whatsapp`)).json().text as string;
    expect(wa).toMatch(/^DRAFT purchase order DPO\/\d\d-\d\d\/0001 .* rate to be confirmed/);
    expect(wa).toContain('rate: Through broker');
    expect(wa).not.toContain('Total with GST');
  });

  it('2R1-B3 — The draft is changed and sent again: the same DPO, no new number, both sends kept; its vendor can no longer change', async () => {
    const d = await detail(id);
    const changed = await send('purchase', 'PUT', `/purchase-orders/${id}`, order('DEMO Kolhapur Alloys', [{ id: d.lines[0].id, productId: product, quantity: '2500', unit: 'kg' }]));
    expect(changed.statusCode, changed.body).toBe(200);
    const again = await send('purchase', 'POST', `/purchase-orders/${id}/send-draft`, { via: 'email', rateWording: 'as_negotiated' });
    expect(again.json().draftNumber).toBe(d.order.draftNumber);
    expect(await dpoCount()).toBe(1);
    const after = await detail(id);
    expect(after.sends.filter((s: { draft: boolean }) => s.draft)).toHaveLength(2);
    expect(after.order.draftRateWordingLabel).toBe('As negotiated');
    const moved = await send('purchase', 'PUT', `/purchase-orders/${id}`, order('DEMO Local Scrap Trader', [{ id: d.lines[0].id, productId: product, quantity: '2500', unit: 'kg' }]));
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error).toMatch(/already sent to its vendor/);
  });

  it('2R1-B4 — A draft without rates cannot be confirmed; once the rates are entered Confirm gives the PO number, O04 applies at Confirm, and the PDF says "against draft DPO/…"', async () => {
    const c0 = await send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: (await detail(id)).order.version });
    expect(c0.statusCode).toBe(400);
    expect(c0.json().fields.confirm).toMatch(/enter the rate/);
    const d = await detail(id);
    // 2500 kg × ₹220 = ₹5,50,000 + 18% GST = ₹6,49,000: above the ₹5 lakh limit.
    expect((await send('purchase', 'PUT', `/purchase-orders/${id}`, order('DEMO Kolhapur Alloys', [{ id: d.lines[0].id, productId: product, quantity: '2500', unit: 'kg', rate: '220', rateBasis: 'per_kg' }]))).statusCode).toBe(200);
    const c = await send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: (await detail(id)).order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json()).toMatchObject({ approval: 'pending' });
    expect(c.json().number).toMatch(/^PO\/\d\d-\d\d\/\d{4}$/);
    const after = await detail(id);
    expect(after.order).toMatchObject({ status: 'confirmed', grandTotal: '649000', draftNumber: d.order.draftNumber });
    expect(after.may).toMatchObject({ sendDraft: false, draftPdf: false, send: false });
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send-draft`, { via: 'email', rateWording: 'as_negotiated' })).statusCode).toBe(409);
    expect((await send('owner', 'POST', `/purchase-orders/${id}/approve`, { version: (await detail(id, 'owner')).order.version })).statusCode).toBe(200);
    const text = pdfText((await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`)).rawPayload);
    expect(text).toContain('PURCHASE ORDER');
    expect(text).not.toContain('DRAFT PURCHASE ORDER');
    expect(text).toContain(`Against draft ${d.order.draftNumber}`);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email' })).statusCode).toBe(200);
    expect((await detail(id)).order.status).toBe('sent');
  });

  it('2R1-B5 — The DPO series is gap-free: a refused draft send takes no number; the next draft takes 0002', async () => {
    const empty = await draft('purchase', 'DEMO Kolhapur Alloys', [{ productId: product, quantity: '10', unit: 'kg' }]);
    expect((await send('viewer', 'POST', `/purchase-orders/${empty}/send-draft`, { via: 'email', rateWording: 'as_negotiated' })).statusCode).toBe(403);
    expect(await dpoCount()).toBe(1);
    const r = await send('purchase', 'POST', `/purchase-orders/${empty}/send-draft`, { via: 'email', rateWording: 'as_negotiated' });
    expect(r.json().draftNumber).toMatch(/\/0002$/);
    // A cancelled draft keeps its DPO (never reused); the number is marked cancelled.
    expect((await send('purchase', 'POST', `/purchase-orders/${empty}/cancel`, { reason: 'DEMO not needed' })).statusCode).toBe(200);
    const st = await t.pool.query(`SELECT status FROM erp.document_number WHERE formatted = $1`, [r.json().draftNumber]);
    expect(st.rows[0].status).toBe('cancelled');
  });
});

describe('2R1 — unregistered suppliers, the Owner\'s own large order, holidays', () => {
  it('2R1-B6 — O03: an unregistered supplier is offered with an "Unregistered" flag and gets an order; an overseas supplier stays refused', async () => {
    const choices = (await send('purchase', 'GET', '/purchase-orders/vendor-choices')).json().vendors as { name: string; problem: string | null; unregistered: boolean }[];
    expect(choices.find((c) => c.name === 'DEMO Local Scrap Trader')).toMatchObject({ problem: null, unregistered: true });
    expect(choices.find((c) => c.name === 'DEMO Nordic Steel AB')?.problem).toMatch(/overseas/);
    const id = await draft('purchase', 'DEMO Local Scrap Trader', [{ productId: product, quantity: '100', unit: 'kg', rate: '50', rateBasis: 'per_kg' }]);
    const c = await send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: (await detail(id)).order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect((await send('purchase', 'GET', `/purchase-orders?q=Scrap`)).json().orders[0]).toMatchObject({ vendorUnregistered: true });
    const abroad = await send('purchase', 'POST', '/purchase-orders', order('DEMO Nordic Steel AB', [{ productId: product, quantity: '1', unit: 'kg' }]));
    expect(abroad.json().fields.vendorId).toMatch(/overseas/);
  });

  it('2R1-B7 — O04: the Owner\'s own order above the limit is approved by his Confirm (no separate Approve) and is in the activity log; Purchase\'s still waits', async () => {
    const id = await draft('owner', 'DEMO Kolhapur Alloys', [{ productId: product, quantity: '3000', unit: 'kg', rate: '200', rateBasis: 'per_kg' }]);
    expect((await detail(id, 'owner')).order.ownerConfirmApproves).toBe(true);
    const c = await send('owner', 'POST', `/purchase-orders/${id}/confirm`, { version: (await detail(id, 'owner')).order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json().approval).toBe('approved');
    const d = await detail(id, 'owner');
    expect(d.order).toMatchObject({ approval: 'approved', approvedBy: 'DEMO owner', approvalNote: 'Confirmed by an Owner: no separate approval needed (O04).' });
    expect(d.may).toMatchObject({ approve: false, send: true });
    const log = await t.pool.query(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'purchase_order' AND record_id = $1 AND changes->'approval'->>'new' = 'approved' AND user_id = $2`, [String(id), users.owner!.id]);
    expect(log.rows[0].n).toBe(1);
    expect((await send('owner', 'POST', `/purchase-orders/${id}/send`, { via: 'email' })).statusCode).toBe(200);
    const theirs = await draft('purchase', 'DEMO Kolhapur Alloys', [{ productId: product, quantity: '3000', unit: 'kg', rate: '200', rateBasis: 'per_kg' }]);
    expect((await detail(theirs)).order.ownerConfirmApproves).toBe(false);
    expect((await send('purchase', 'POST', `/purchase-orders/${theirs}/confirm`, { version: (await detail(theirs)).order.version })).json().approval).toBe('pending');
  });

  it('2R1-B8 — O06: Owners keep a holiday list; the next working day skips Sundays and these holidays; Purchase cannot change the list', async () => {
    const next = (await send('purchase', 'GET', '/purchase-orders/defaults')).json().deliveryDate as string;
    expect((await send('purchase', 'POST', '/purchase-settings/holidays', { date: next, name: 'DEMO Holiday' })).statusCode).toBe(403);
    const add = await send('owner', 'POST', '/purchase-settings/holidays', { date: next, name: 'DEMO Holiday' });
    expect(add.statusCode, add.body).toBe(201);
    const twice = await send('owner', 'POST', '/purchase-settings/holidays', { date: next, name: 'DEMO again' });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toMatch(/already on the holiday list/);
    const moved = (await send('purchase', 'GET', '/purchase-orders/defaults')).json().deliveryDate as string;
    expect(moved > next).toBe(true);
    expect(new Date(`${moved}T00:00:00Z`).getUTCDay()).not.toBe(0);
    const list = (await send('purchase', 'GET', '/purchase-settings/holidays')).json();
    expect(list.holidays[0]).toMatchObject({ date: next, name: 'DEMO Holiday', isActive: true, addedBy: 'DEMO owner' });
    expect(list.may.edit).toBe(false);
    expect((await send('owner', 'POST', `/purchase-settings/holidays/${add.json().id}/deactivate`, {})).json().fields.reason).toBeTruthy();
    expect((await send('owner', 'POST', `/purchase-settings/holidays/${add.json().id}/deactivate`, { reason: 'DEMO office open' })).statusCode).toBe(200);
    expect((await send('purchase', 'GET', '/purchase-orders/defaults')).json().deliveryDate).toBe(next);
  });

  it('2R1-23 — Owner, 13 Nov 2026: an order to an Unregistered supplier shows NO GST — rate and amount without tax; the PDF and WhatsApp text say "Unregistered supplier — no GST charged"; a registered vendor keeps GST', async () => {
    const id = await draft('purchase', 'DEMO Local Scrap Trader', [{ productId: product, quantity: '1000', unit: 'kg', rate: '45.50', rateBasis: 'per_kg' }]);
    const preview = (await send('purchase', 'POST', '/purchase-orders/preview', order('DEMO Local Scrap Trader', [{ productId: product, quantity: '1000', unit: 'kg', rate: '45.50', rateBasis: 'per_kg' }]))).json();
    expect(preview).toMatchObject({ noGst: true, totals: { taxable: '45500.00', cgst: '0.00', sgst: '0.00', igst: '0.00', grandTotal: '45500' } });
    const c = await send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: (await detail(id)).order.version });
    expect(c.statusCode, c.body).toBe(200);
    const d = await detail(id);
    expect(d.order).toMatchObject({ noGst: true, gstKind: 'Unregistered supplier — no GST charged', taxable: '45500.00', cgst: '0.00', sgst: '0.00', igst: '0.00', grandTotal: '45500' });
    expect(d.lines[0]).toMatchObject({ amount: '45500.00', cgst: '0.00', sgst: '0.00', igst: '0.00' });
    const text = pdfText((await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`)).rawPayload);
    expect(text).toContain('Unregistered supplier — no GST charged');
    expect(text).not.toContain('CGST');
    expect(text).not.toContain('Value before GST');
    const wa = (await send('purchase', 'GET', `/purchase-orders/${id}/whatsapp`)).json().text as string;
    expect(wa).toContain('Unregistered supplier — no GST charged');
    expect(wa).toContain('Total: Rs. 45,500.00');
    expect(wa).not.toContain('Total with GST');
    // A registered vendor in Maharashtra keeps CGST + SGST.
    const reg = await draft('purchase', 'DEMO Kolhapur Alloys', [{ productId: product, quantity: '1000', unit: 'kg', rate: '45.50', rateBasis: 'per_kg' }]);
    expect((await detail(reg)).order).toMatchObject({ noGst: false, gstKind: 'CGST + SGST', cgst: '4095.00', sgst: '4095.00', grandTotal: '53690' });
  });
});

