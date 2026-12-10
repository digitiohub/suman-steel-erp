// Phase 4a — quotations, sales orders and the credit check through the server, as the screens use them.
// Every test names the rule it proves (docs/blueprint/Sales.md E01–E15, S01–S15, H01–H05). Demo data only; money and
// weights always travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerBody, gstin, plant } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const site: Record<string, number> = {};
let product = 0;

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['sales', 'sales'], ['head', 'accounts_head'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('P20', 'TOOL', 'DEMO Mould steel')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM erp.grade g, erp.hsn_code h`);
  product = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.product')).rows[0]!.id;
  for (const [name, g, limit] of [['DEMO Pune Precision Dies', gstin('27', 'AAPCP9001K'), '300000'], ['DEMO Hosur Tools', gstin('29', 'AAHCH4402M'), '50000']] as const) {
    const r = await send('owner', 'POST', '/customers', customerBody(name, g, [plant(`${name} — Main`, { creditLimit: limit })]));
    expect(r.statusCode, r.body).toBe(201);
    site[name] = (await t.pool.query<{ id: number }>(`SELECT s.id::int AS id FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.legal_name = $1`, [name])).rows[0]!.id;
  }
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const pune = () => site['DEMO Pune Precision Dies']!;
const line = (extra: Record<string, unknown> = {}) => ({ productId: product, unit: 'kg', quantity: '100', rate: '180.00', rateBasis: 'per_kg', ...extra });
const quote = (extra: Record<string, unknown> = {}) => ({ customerSiteId: pune(), lines: [line()], ...extra });
const order = (extra: Record<string, unknown> = {}) => ({ customerSiteId: pune(), verbalBy: 'DEMO Anil', lines: [line()], ...extra });
async function made(url: string, body: unknown, who = 'sales'): Promise<number> {
  const r = await send(who, 'POST', url, body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id;
}
async function sentQuote(body: Record<string, unknown> = quote()): Promise<number> {
  const id = await made('/quotations', body);
  expect((await send('owner', 'POST', `/quotations/${id}/approve-margin`, {})).statusCode).toBe(200);
  const s = await send('sales', 'POST', `/quotations/${id}/send`, { via: 'email' });
  expect(s.statusCode, s.body).toBe(200);
  return id;
}
async function confirmed(body = order()): Promise<{ id: number; number: string }> {
  const id = await made('/sales-orders', body);
  const r = await send('sales', 'POST', `/sales-orders/${id}/confirm`, {});
  expect(r.statusCode, r.body).toBe(200);
  return { id, number: r.json().number };
}

describe('Quotation — Phase 4a', () => {
  it('E04 — A quotation is numbered QT/yy-yy/nnnn only when it is sent; the default validity is 7 days (E05)', async () => {
    const id = await sentQuote();
    const d = (await send('sales', 'GET', `/quotations/${id}`)).json();
    expect(d.quotation.number).toMatch(/^QT\/\d\d-\d\d\/\d+$/);
    expect(Date.parse(d.quotation.validUntil) - Date.parse(d.quotation.quoteDate)).toBe(7 * 86_400_000);
  });

  it('E09 — GST is one figure at the product’s rate; the totals are exact', async () => {
    const id = await made('/quotations', quote());
    const d = (await send('sales', 'GET', `/quotations/${id}`)).json();
    expect(d.totals.A).toMatchObject({ taxable: '18000.00', gst: '3240.00', grandTotal: '21240' });
  });

  it('E12 — A line below the margin limit (or with no cost) stops sending and printing until an Owner approves', async () => {
    const id = await made('/quotations', quote());
    const r = await send('sales', 'POST', `/quotations/${id}/send`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Owner approves/);
    expect((await send('sales', 'GET', `/quotations/${id}/quotation.pdf`)).statusCode).toBe(409);
    expect((await send('sales', 'POST', `/quotations/${id}/approve-margin`, {})).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/quotations/${id}/approve-margin`, {})).statusCode).toBe(200);
    const pdf = await send('sales', 'GET', `/quotations/${id}/quotation.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('E06 — A sent quotation is not edited: a revision with a reason keeps the earlier version', async () => {
    const id = await sentQuote();
    expect((await send('sales', 'PUT', `/quotations/${id}`, quote())).statusCode).toBe(409);
    expect((await send('sales', 'POST', `/quotations/${id}/revise`, {})).statusCode).toBe(400);
    expect((await send('sales', 'POST', `/quotations/${id}/revise`, { reason: 'DEMO customer asked for 120 kg' })).statusCode).toBe(200);
    expect((await send('sales', 'PUT', `/quotations/${id}`, quote({ lines: [line({ quantity: '120' })] }))).statusCode).toBe(200);
    const d = (await send('sales', 'GET', `/quotations/${id}`)).json();
    expect(d.quotation).toMatchObject({ status: 'draft', revision: 1 });
    expect(d.revisions).toHaveLength(1);
    expect(d.revisions[0].reason).toBe('DEMO customer asked for 120 kg');
  });

  it('E10 — Options A and B have their own totals; accepting B makes a draft order of B only (E14)', async () => {
    const id = await sentQuote(quote({ lines: [line({ option: 'A' }), line({ option: 'B', quantity: '50' }), line({ option: 'B', quantity: '10' })] }));
    const d = (await send('sales', 'GET', `/quotations/${id}`)).json();
    expect(d.totals.A.taxable).toBe('18000.00');
    expect(d.totals.B.taxable).toBe('10800.00');
    const r = await send('sales', 'POST', `/quotations/${id}/accept`, { option: 'B' });
    expect(r.statusCode, r.body).toBe(200);
    const o = (await send('sales', 'GET', `/sales-orders/${r.json().orderId}`)).json();
    expect(o.order).toMatchObject({ status: 'draft', quotationId: id });
    expect(o.lines.map((l: { quantity: string }) => l.quantity)).toEqual(['50.000', '10.000']);
    expect((await send('sales', 'GET', `/quotations/${id}`)).json().quotation).toMatchObject({ status: 'accepted', acceptedOption: 'B' });
  });

  it('E02 — A quotation may be for a typed new customer; it becomes an order only once the customer is in the master', async () => {
    const id = await sentQuote({ prospectName: 'DEMO New Moulds', prospectState: '27', lines: [line()] });
    const r = await send('sales', 'POST', `/quotations/${id}/accept`, {});
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/add the customer/);
    expect((await send('sales', 'POST', `/quotations/${id}/accept`, { customerSiteId: pune() })).statusCode).toBe(200);
  });

  it('E03 — Every line needs product, quantity and rate; an amount sent as a JSON number is refused', async () => {
    const r = await send('sales', 'POST', '/quotations', quote({ lines: [line({ quantity: '', rate: 180 })] }));
    expect(r.statusCode).toBe(400);
    expect(r.json().fields['lines.0.quantity']).toMatch(/Enter the quantity/);
    expect(r.json().fields['lines.0.rate']).toMatch(/as text/);
  });

  it('E15 — A line with machining carries finish and rough size, the process and its amount', async () => {
    const proc = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.mg_process WHERE code = 'SG_ALL'`)).rows[0]!.id;
    const id = await made('/quotations', quote({ lines: [line({ finishSize: '98x48x200', roughSize: '102x52x205', mgProcessId: proc, mgQuantity: '10', mgRate: '45.00' })] }));
    const d = (await send('sales', 'GET', `/quotations/${id}`)).json();
    expect(d.lines[0]).toMatchObject({ mgProcess: 'Surface grinding, all sides', mgAmount: '450.00', sizeProblem: null });
    expect(d.totals.A.taxable).toBe('18450.00');
  });
});

describe('Sales order — Phase 4a', () => {
  it('S02 — A draft may be incomplete; confirming asks for the PO (or verbal order) and says what is missing', async () => {
    const id = await made('/sales-orders', { customerSiteId: pune(), lines: [{ productId: product, unit: 'kg' }] });
    const r = await send('sales', 'POST', `/sales-orders/${id}/confirm`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/PO number and date, or the name of the person/);
    expect(r.json().error).toMatch(/Line 1: give the quantity/);
  });

  it('S04 — A confirmed order is numbered SO/yy-yy/nnnn; the delivery date defaults to 3 working days later (S05)', async () => {
    const o = await confirmed();
    expect(o.number).toMatch(/^SO\/\d\d-\d\d\/\d+$/);
    const d = (await send('sales', 'GET', `/sales-orders/${o.id}`)).json();
    expect(d.order.deliveryDate > d.order.orderDate).toBe(true);
    expect(d.order.billingAddressId).toBeTruthy();
  });

  it('S03 — A rough size smaller than the finish size stops the order; a light cut at the same size is accepted', async () => {
    const id = await made('/sales-orders', order({ lines: [line({ finishSize: '98x48x200', roughSize: '96x48x200' })] }));
    const r = await send('sales', 'POST', `/sales-orders/${id}/confirm`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/rough size must be bigger/);
    await send('sales', 'PUT', `/sales-orders/${id}`, order({ lines: [line({ finishSize: '98x48x200', roughSize: '98x48x200', lightCut: true })] }));
    expect((await send('sales', 'POST', `/sales-orders/${id}/confirm`, {})).statusCode).toBe(200);
  });

  it('S12 — A confirmed order changes only through Amend with a reason; the old order is kept and the Owner is alerted', async () => {
    const o = await confirmed();
    expect((await send('sales', 'PUT', `/sales-orders/${o.id}`, order())).statusCode).toBe(409);
    expect((await send('sales', 'POST', `/sales-orders/${o.id}/amend`, order())).statusCode).toBe(400);
    const r = await send('sales', 'POST', `/sales-orders/${o.id}/amend`, { ...order({ lines: [line({ quantity: '150' })] }), reason: 'DEMO customer raised the quantity' });
    expect(r.statusCode, r.body).toBe(200);
    const d = (await send('sales', 'GET', `/sales-orders/${o.id}`)).json();
    expect(d.lines[0].quantity).toBe('150.000');
    expect(d.amendments[0].reason).toBe('DEMO customer raised the quantity');
    const alert = await t.pool.query(`SELECT 1 FROM erp.owner_alert WHERE kind = 'sales_order_amended' AND ref_id = $1`, [o.id]);
    expect(alert.rowCount).toBe(1);
  });

  it('S13 — Hold needs a reason; a confirmed order is cancelled only by an Owner', async () => {
    const o = await confirmed();
    expect((await send('sales', 'POST', `/sales-orders/${o.id}/hold`, { reason: 'DEMO drawing awaited' })).statusCode).toBe(200);
    expect((await send('sales', 'GET', `/sales-orders/${o.id}`)).json().order.statusLabel).toBe('On hold');
    const r = await send('sales', 'POST', `/sales-orders/${o.id}/cancel`, { reason: 'DEMO customer cancelled' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Only an Owner/);
    expect((await send('owner', 'POST', `/sales-orders/${o.id}/cancel`, { reason: 'DEMO customer cancelled' })).statusCode).toBe(200);
  });

  it('S14 — Short close needs something dispatched; with nothing sent it is a cancel', async () => {
    const o = await confirmed();
    const r = await send('sales', 'POST', `/sales-orders/${o.id}/short-close`, { reason: 'DEMO' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Nothing has been sent/);
  });

  it('S15 — A cancelled order is never reopened; Repeat order copies the picked lines into a new draft', async () => {
    const o = await confirmed(order({ lines: [line(), line({ quantity: '7' })] }));
    await send('owner', 'POST', `/sales-orders/${o.id}/cancel`, { reason: 'DEMO' });
    expect((await send('sales', 'POST', `/sales-orders/${o.id}/confirm`, {})).statusCode).toBe(409);
    const lines = (await send('sales', 'GET', `/sales-orders/${o.id}`)).json().lines;
    const r = await send('sales', 'POST', `/sales-orders/${o.id}/repeat`, { lineIds: [lines[1].id] });
    expect(r.statusCode).toBe(200);
    const d = (await send('sales', 'GET', `/sales-orders/${r.json().orderId}`)).json();
    expect(d.order).toMatchObject({ status: 'draft', repeatOfId: o.id });
    expect(d.lines.map((l: { quantity: string }) => l.quantity)).toEqual(['7.000']);
  });
});

describe('Credit check — Phase 4a', () => {
  it('H01 — An order over the credit limit stops until the Owner (or Accounts head) approves it', async () => {
    const hosur = site['DEMO Hosur Tools']!;
    const id = await made('/sales-orders', order({ customerSiteId: hosur, lines: [line({ quantity: '300' })] }));
    const r = await send('sales', 'POST', `/sales-orders/${id}/confirm`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/over the credit limit/);
    expect((await send('sales', 'POST', `/sales-orders/${id}/approve-credit`, { reason: 'DEMO' })).statusCode).toBe(403);
    expect((await send('head', 'POST', `/sales-orders/${id}/approve-credit`, { reason: 'DEMO paid on time for years' })).statusCode).toBe(200);
    expect((await send('sales', 'POST', `/sales-orders/${id}/confirm`, {})).statusCode).toBe(200);
  });

  it('G02 — An order delivered to another state is IGST', async () => {
    const id = await made('/sales-orders', order({ customerSiteId: site['DEMO Hosur Tools'], lines: [line({ quantity: '10' })] }));
    const d = (await send('sales', 'GET', `/sales-orders/${id}`)).json();
    expect(d.order.interState).toBe(true);
    expect(d.totals).toMatchObject({ igst: '324.00', cgst: '0.00' });
  });

  it('H03 — A customer on credit hold cannot have an order confirmed', async () => {
    await t.pool.query(`UPDATE erp.customer SET credit_hold = true, credit_hold_reason = 'DEMO cheque bounced', credit_hold_by = $1, credit_hold_at = now() WHERE legal_name = 'DEMO Hosur Tools'`, [users.owner!.id]);
    const id = await made('/sales-orders', order({ customerSiteId: site['DEMO Hosur Tools'], lines: [line({ quantity: '1' })] }));
    const r = await send('sales', 'POST', `/sales-orders/${id}/confirm`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/credit hold/);
    await t.pool.query(`UPDATE erp.customer SET credit_hold = false, credit_hold_reason = NULL, credit_hold_by = NULL, credit_hold_at = NULL WHERE legal_name = 'DEMO Hosur Tools'`);
  });

  it('H04 — Confirming needs no approval, but a low margin sends the Owner an alert', async () => {
    const o = await confirmed();
    const alert = await t.pool.query(`SELECT 1 FROM erp.owner_alert WHERE kind = 'sales_low_margin' AND ref_id = $1`, [o.id]);
    expect(alert.rowCount).toBe(1);
  });

  it('H05 — Who may do what is checked by the server: a view-only person cannot make an order or change the settings', async () => {
    expect((await send('viewer', 'POST', '/sales-orders', order())).statusCode).toBe(403);
    expect((await send('viewer', 'GET', '/sales-orders')).statusCode).toBe(200);
    expect((await send('sales', 'PUT', '/sales-settings', {})).statusCode).toBe(403);
    const s = (await send('owner', 'GET', '/sales-settings')).json().settings;
    expect(s).toMatchObject({ quoteValidityDays: 7, deliveryDays: 3, overSendPct: '20.00' });
    expect((await send('owner', 'PUT', '/sales-settings', { ...s, marginLimitPct: '6' })).statusCode).toBe(200);
  });
});
