// Phase 4b — the sales order and credit control through the server, on the demo data (bars in stock, quotations, RFQ).
// Every test names its rule. Demo data only; money and weights travel as text.

import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_FIXTURES } from '../../db/src/demoLoad.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
interface Plant { id: number; creditBasis: string; creditLimit: string | null; addresses: { id: number; kind: string }[] }
let customer = 0;
let plant: Plant;
let grade = 0;
const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
async function ok(who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  const r = await send(who, method, url, payload);
  expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
async function no(status: number, text: RegExp, who: string, method: 'POST' | 'PUT' | 'GET', url: string, payload?: unknown) {
  const r = await send(who, method, url, payload);
  expect([r.statusCode, r.body], url).toEqual([status, expect.stringMatching(text)]);
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
// EN31 round 50 is in Products: 15.414 kg per metre.
const line = (extra: Record<string, unknown> = {}) => ({ gradeId: grade, shapeCode: 'ROUND', dims: { dia: '50', length: '1000' }, unit: 'pcs', quantity: '10', rate: '130', rateBasis: 'per_kg', ...extra });
const body = (extra: Record<string, unknown> = {}) => ({
  customerId: customer, siteId: plant.id, billAddressId: plant.addresses.find((a) => a.kind === 'billing')!.id, shipAddressId: plant.addresses.find((a) => a.kind === 'delivery')?.id ?? plant.addresses[0]!.id,
  poNo: 'DEMO-PO-1', poDate: today(), freightTerms: 'to_pay', lines: [line()], ...extra,
});
const make = async (extra: Record<string, unknown> = {}) => (await ok('sales', 'POST', '/sales-orders', body(extra))).id as number;
const confirmed = async (extra: Record<string, unknown> = {}) => {
  const id = await make(extra);
  await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
  return id;
};
const get = (id: number, who = 'sales') => ok(who, 'GET', `/sales-orders/${id}`);
const alerts = async (kind: string, id: number) => (await t.pool.query(`SELECT message FROM erp.owner_alert WHERE kind = $1 AND ref_table = 'sales_order' AND ref_id = $2`, [kind, id])).rows.map((r) => r.message as string);
const limit = (v: string | null, none = false) => t.pool.query('UPDATE erp.customer_site SET credit_limit = $2, no_limit = $3, no_limit_approved_by = CASE WHEN $3 THEN $4::bigint END WHERE id = $1', [plant.id, v, none, users.owner!.id]);

beforeAll(async () => {
  t = await makeTestApp();
  const db = await t.pool.connect();
  try {
    await db.query('BEGIN');
    for (const f of DEMO_FIXTURES) await db.query(await readFile(f, 'utf8'));
    await db.query('COMMIT');
  } finally {
    db.release(true);
  }
  for (const [name, role] of [['owner', 'owner'], ['accounts', 'accounts'], ['head', 'accounts_head'], ['sales', 'sales'], ['stores', 'stores_dispatch'], ['purchase', 'purchase'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name} 4b`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  grade = (await t.pool.query(`SELECT id::int AS id FROM erp.grade WHERE code = 'EN31'`)).rows[0].id;
  customer = (await t.pool.query(`SELECT c.id::int AS id FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE c.status = 'active' AND c.state_code = '27' AND s.credit_basis = 'credit' AND NOT c.credit_hold ORDER BY c.id LIMIT 1`)).rows[0].id;
  plant = (await ok('sales', 'GET', `/sales-orders/customers/${customer}`)).plants.find((p: Plant) => p.creditBasis === 'credit');
  await limit('10000000');
}, 60_000);
afterAll(() => t?.close());

describe('Sales order', () => {
  it('S02 — A draft may be incomplete; confirming says everything that is missing', async () => {
    const id = (await ok('sales', 'POST', '/sales-orders', { customerId: customer, lines: [line({ rate: '' })] })).id;
    const o = await get(id);
    expect(o.order.status).toBe('draft');
    expect(o.problems.join(' ')).toMatch(/plant.*billing address.*delivery address.*PO number and date, or who gave the order by word.*freight terms.*Line 1: Enter the rate/s);
    await no(409, /Choose the customer/, 'sales', 'POST', `/sales-orders/${id}/confirm`);
    expect((await get(id)).order.number).toBeNull();
  });
  it('S02 — A verbal order needs the name of the person instead of the PO', async () => {
    const id = await make({ poNo: '', poDate: '', verbalBy: 'DEMO Mr Patil' });
    expect((await ok('sales', 'POST', `/sales-orders/${id}/confirm`)).number).toMatch(/^SO\/\d\d-\d\d\/\d{4}$/);
  });
  it('S02 — A size that is not in Products needs the product it is cut from; its HSN then gives the GST (S07)', async () => {
    const odd = line({ dims: { dia: '47', length: '300' } });
    const id = await make({ lines: [odd] });
    expect((await get(id)).lines[0].problem.message).toMatch(/choose the product it is cut from/);
    const p = (await ok('sales', 'GET', `/sales-orders/products?gradeId=${grade}`)).products[0];
    await ok('sales', 'PUT', `/sales-orders/${id}`, body({ lines: [{ ...odd, pickedProductId: p.id }] }));
    const o = await get(id);
    expect(o.lines[0]).toMatchObject({ problem: null, productId: p.id, gstRate: '18' });
    await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
  });
  it('S03 — Rough size equal to finish size stops the order, unless “light cut” is ticked', async () => {
    const p20 = (await t.pool.query(`SELECT g.id::int AS grade, p.id::int AS product FROM erp.grade g JOIN erp.product p ON p.grade_id = g.id AND p.shape_code = 'FLAT' WHERE g.code = 'P20' LIMIT 1`)).rows[0];
    const process = (await ok('sales', 'GET', '/sales-orders/choices')).processes.find((x: { rateBasis: string }) => x.rateBasis === 'per_piece') ?? (await ok('sales', 'GET', '/sales-orders/choices')).processes[0];
    const mg = { gradeId: p20.grade, shapeCode: 'FLAT', dims: { width: '98', thickness: '48', length: '200' }, quantity: '2', rate: '420', mg: true, mgProcessId: process.id, mgRate: '45', allowWidthMm: '0', allowThickMm: '0', allowLengthMm: '0', pickedProductId: p20.product };
    const id = await make({ lines: [line(mg)] });
    await no(409, /rough size is the same as the finish size.*S03/, 'sales', 'POST', `/sales-orders/${id}/confirm`);
    await ok('sales', 'PUT', `/sales-orders/${id}`, body({ lines: [line({ ...mg, lightCut: true })] }));
    await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
    expect((await get(id)).lines[0].lightCut).toBe(true);
  });
  it('S01, S04 — One save path and one series whatever the order came from, its number given at confirmation and never used again', async () => {
    const [a, b] = [await confirmed(), await confirmed()];
    const [x, y] = [(await get(a)).order.number, (await get(b)).order.number];
    expect(Number(y.slice(-4))).toBe(Number(x.slice(-4)) + 1);
  });
  it('S05 — The delivery date is 3 working days after confirmation when it is left empty', async () => {
    const want = (await t.pool.query(`SELECT to_char(erp.add_working_days($1::date, 3), 'YYYY-MM-DD') AS d`, [today()])).rows[0].d;
    expect((await get(await confirmed())).order.deliveryDate).toBe(want);
    const own = new Date(Date.parse(`${today()}T00:00:00Z`) + 20 * 86_400_000).toISOString().slice(0, 10);
    expect((await get(await confirmed({ deliveryDate: own }))).order.deliveryDate).toBe(own);
  });
  it('S06 / S07 — kg to 3 decimals, GST per line from the HSN, the same figures in the preview and in the order', async () => {
    const p = await ok('sales', 'POST', '/sales-orders/preview', body());
    const o = await get(await make());
    expect(p.totals).toEqual(o.totals);
    expect(o.totals).toMatchObject({ weightKg: expect.stringMatching(/^\d+\.\d{3}$/), igst: '0.00' });
    const t2 = o.totals;
    expect(BigInt(t2.cgst.replace('.', ''))).toBe(BigInt(t2.sgst.replace('.', '')));
  });
  it('S06 — Money and weights reach the server as text: a JSON number is refused', async () => {
    await no(400, /./, 'sales', 'POST', '/sales-orders', body({ lines: [line({ rate: 130.5 })] }));
  });
  it('S08 — Saving a draft plans nothing: bars are kept only for a confirmed order', async () => {
    const id = await make();
    const bar = (await ok('sales', 'GET', `/sales-orders/${id}/bars?line=1`)).bars[0];
    await no(409, /confirmed order \(N10\)/, 'sales', 'POST', `/sales-orders/${id}/keep`, { line: 1, pieceIds: [bar.id] });
  });
  it('S09 — An advance order waits for its advance; only an Owner lets it go, with a reason', async () => {
    const id = await confirmed({ advancePct: '50' });
    const o = await get(id);
    expect(o.advance).toMatchObject({ waiting: true, received: '0.00' });
    expect(2n * BigInt(o.advance.due.replace('.', ''))).toBeGreaterThanOrEqual(BigInt(o.totals.grandTotal.replace('.', '')) - 1n);
    await no(403, /Only an Owner/, 'sales', 'POST', `/sales-orders/${id}/release-advance`, { reason: 'DEMO' });
    await no(400, /reason/i, 'owner', 'POST', `/sales-orders/${id}/release-advance`, {});
    await ok('owner', 'POST', `/sales-orders/${id}/release-advance`, { reason: 'DEMO old customer' });
    expect((await get(id)).advance.waiting).toBe(false);
  });
  it('S11 — Only a confirmed order is printed; the print holds no internal note', async () => {
    const id = await make({ internalNote: 'DEMO secret margin note' });
    await no(409, /S11/, 'sales', 'GET', `/sales-orders/${id}/confirmation.pdf`);
    await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
    const pdf = await send('sales', 'GET', `/sales-orders/${id}/confirmation.pdf`);
    expect([pdf.statusCode, pdf.headers['content-type']]).toEqual([200, 'application/pdf']);
    const { rows } = await t.pool.query('SELECT erp.sales_order_document($1)::text AS d', [id]);
    expect(rows[0].d).not.toContain('secret');
  });
  it('E13 — A confidential word is taken out before the order is printed', async () => {
    await t.pool.query(`UPDATE erp.sales_settings SET confidential_words = ARRAY['margin']`);
    const id = await confirmed({ otherTerms: 'DEMO our margin is low' });
    await no(409, /confidential words \(margin\)/, 'sales', 'GET', `/sales-orders/${id}/confirmation.pdf`);
  });
  it('S12 — A confirmed order changes only by an amendment with a reason: the earlier version is kept and the Owners get an alert', async () => {
    const id = await confirmed();
    const before = await get(id);
    const lines = [{ ...line({ quantity: '12' }), id: before.lines[0].id }];
    await no(400, /reason/i, 'sales', 'PUT', `/sales-orders/${id}`, body({ deliveryDate: before.order.deliveryDate, lines }));
    await ok('sales', 'PUT', `/sales-orders/${id}`, body({ deliveryDate: before.order.deliveryDate, lines, reason: 'DEMO two more pieces' }));
    const o = await get(id);
    expect([o.order.status, o.order.revision, o.order.number]).toEqual(['confirmed', 1, before.order.number]);
    expect([o.lines[0].id, o.lines[0].quantity]).toEqual([before.lines[0].id, '12']);
    expect(o.revisions[0]).toMatchObject({ revision: 0, reason: 'DEMO two more pieces', grandTotal: before.totals.grandTotal });
    expect((await alerts('order_amended', id))[0]).toMatch(/amended \(DEMO two more pieces\): total ₹.* → ₹/);
    const history = await ok('owner', 'GET', `/sales-orders/${id}/history`);
    expect(JSON.stringify(history)).toContain('DEMO two more pieces');
  });
  it('S12 — Even directly in the database, a confirmed order and its lines never change without an amendment', async () => {
    const id = await confirmed();
    await expect(t.pool.query(`UPDATE erp.sales_order SET po_no = 'x' WHERE id = $1`, [id])).rejects.toThrow(/amendment/);
    await expect(t.pool.query(`UPDATE erp.sales_order_line SET quantity = 1 WHERE order_id = $1`, [id])).rejects.toThrow(/amendment/);
    await expect(t.pool.query(`DELETE FROM erp.sales_order WHERE id = $1`, [id])).rejects.toThrow();
  });
  it('S13 — Hold and release need a reason; saving never changes the status; only an Owner cancels', async () => {
    const id = await confirmed();
    await ok('sales', 'POST', `/sales-orders/${id}/hold`, { reason: 'DEMO customer asked to wait' });
    await no(409, /on hold: release it first/, 'sales', 'PUT', `/sales-orders/${id}`, body({ reason: 'x' }));
    await ok('sales', 'POST', `/sales-orders/${id}/release`, { reason: 'DEMO go on' });
    await no(403, /Only an Owner cancels/, 'sales', 'POST', `/sales-orders/${id}/cancel`, { reason: 'DEMO' });
    await ok('owner', 'POST', `/sales-orders/${id}/cancel`, { reason: 'DEMO customer stopped the project' });
    await no(409, /finished/, 'owner', 'POST', `/sales-orders/${id}/cancel`, { reason: 'DEMO' });
  });
  it('S14 — With nothing sent out, an order is not closed short: that is a cancellation', async () => {
    const id = await confirmed();
    expect((await get(id)).may.close).toBe(false);
    await no(409, /Nothing has gone out yet.*S14/, 'sales', 'POST', `/sales-orders/${id}/close`, { reason: 'DEMO' });
  });
  it('S15 — A repeat order is a new order; a cancelled one is not reopened', async () => {
    const id = await confirmed();
    await ok('owner', 'POST', `/sales-orders/${id}/cancel`, { reason: 'DEMO' });
    const again = await make({ repeatOf: id });
    expect((await get(again)).order).toMatchObject({ source: 'repeat', repeatOf: id, status: 'draft', number: null });
    await expect(t.pool.query(`UPDATE erp.sales_order SET status = 'confirmed' WHERE id = $1`, [id])).rejects.toThrow(/S15/);
  });
  it('E14 — An accepted quotation, even an expired one, becomes one order with the chosen make; only once', async () => {
    const c = (await t.pool.query(`SELECT customer_id::int AS id FROM erp.quotation WHERE status = 'sent' AND customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM erp.quotation_line l WHERE l.quotation_id = quotation.id AND options <> '[]') LIMIT 1`)).rows[0].id;
    const q = (await t.pool.query(`SELECT q.id::int AS id FROM erp.quotation q WHERE q.status = 'sent' AND q.customer_id = $1 AND EXISTS (SELECT 1 FROM erp.quotation_line l WHERE l.quotation_id = q.id AND options <> '[]') LIMIT 1`, [c])).rows[0].id;
    await no(409, /Only an accepted quotation/, 'sales', 'GET', `/sales-orders/from-quotation/${q}`);
    await ok('sales', 'POST', `/quotations/${q}/accept`, { byName: 'DEMO Buyer', makes: { 1: 2 } });
    const start = await ok('sales', 'GET', `/sales-orders/from-quotation/${q}`);
    expect(start.lines[0]).toMatchObject({ make: 'DEMO Mill Two', rate: '134.50' });
    const mine = { customerId: start.customerId, quotationId: q, lines: start.lines };
    const id = (await ok('sales', 'POST', '/sales-orders', mine)).id;
    expect((await get(id)).order).toMatchObject({ source: 'quotation', quotationId: q });
    await no(409, /already an order/, 'sales', 'POST', '/sales-orders', mine);
    await no(409, /another customer/, 'sales', 'POST', '/sales-orders', { ...mine, customerId: customer === start.customerId ? 1 : customer });
  });
  it('H04 — A low margin never stops an order: the Owners get an alert; Sales does not see the margin', async () => {
    const id = await confirmed({ lines: [line({ rate: '1' })] });
    expect((await alerts('low_margin', id))[0]).toMatch(/confirmed with a low margin — line 1/);
    expect(JSON.stringify((await get(id)).lines)).not.toContain('marginPct');
    expect((await get(id, 'owner')).lines[0].margin).toHaveProperty('marginPct');
  });
});

describe('Credit control', () => {
  it('C09 — A plant without a credit limit takes no order; “No limit” does', async () => {
    const id = await make();
    await limit(null);
    await no(409, /no credit limit yet.*C09/, 'sales', 'POST', `/sales-orders/${id}/confirm`);
    await limit(null, true);
    await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
    await limit('10000000');
  });
  it('H01 — Open orders count: over the limit the order stops until the Accounts head or an Owner allows it, with a reason', async () => {
    await confirmed();
    const id = await make();
    const { exposure } = (await get(id)).credit;
    const below = (await t.pool.query('SELECT ($1::numeric - 1)::text AS v', [exposure])).rows[0].v;
    await limit(below);
    await no(409, /Over the credit limit.*H01/, 'sales', 'POST', `/sales-orders/${id}/confirm`);
    await ok('sales', 'POST', `/sales-orders/${id}/ask-credit`);
    expect((await ok('head', 'GET', '/sales-orders?credit=asked')).orders.map((o: { id: number }) => o.id)).toContain(id);
    await no(403, /permission/i, 'accounts', 'POST', `/sales-orders/${id}/allow-credit`, { reason: 'DEMO' });
    await no(400, /reason/i, 'head', 'POST', `/sales-orders/${id}/allow-credit`, {});
    await ok('head', 'POST', `/sales-orders/${id}/allow-credit`, { reason: 'DEMO cheque in hand' });
    // Allowed up to the figure they saw: a bigger order asks again.
    await ok('sales', 'PUT', `/sales-orders/${id}`, body({ lines: [line({ quantity: '100' })] }));
    await no(409, /Over the credit limit/, 'sales', 'POST', `/sales-orders/${id}/confirm`);
    await ok('sales', 'PUT', `/sales-orders/${id}`, body());
    await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
    await limit('10000000');
  });
  it('H01 — An amendment that raises the value is checked again; one that lowers it is not', async () => {
    const id = await confirmed();
    const o = await get(id);
    const change = (quantity: string) => body({ deliveryDate: o.order.deliveryDate, reason: 'DEMO', lines: [{ ...line({ quantity }), id: o.lines[0].id }] });
    await limit('1');
    await no(409, /Over the credit limit/, 'sales', 'PUT', `/sales-orders/${id}`, change('11'));
    expect((await get(id)).order.revision).toBe(0);
    await ok('sales', 'PUT', `/sales-orders/${id}`, change('9'));
    await limit('10000000');
  });
  it('H03 / C08 — A credit hold stops a new order, a confirmation and a release, whatever the way in', async () => {
    const [draft, held] = [await make(), await confirmed()];
    await ok('sales', 'POST', `/sales-orders/${held}/hold`, { reason: 'DEMO' });
    await t.pool.query(`UPDATE erp.customer SET credit_hold = true, credit_hold_reason = 'DEMO cheque bounced', credit_hold_by = $2, credit_hold_at = now() WHERE id = $1`, [customer, users.owner!.id]);
    await no(400, /credit hold/, 'sales', 'POST', '/sales-orders', body());
    await no(409, /credit hold/, 'sales', 'POST', `/sales-orders/${draft}/confirm`);
    await no(409, /credit hold/, 'sales', 'POST', `/sales-orders/${held}/release`, { reason: 'DEMO' });
    await t.pool.query('UPDATE erp.customer SET credit_hold = false, credit_hold_reason = NULL, credit_hold_by = NULL, credit_hold_at = NULL WHERE id = $1', [customer]);
  });
  it('H05 — Who may what: Stores and Purchase read, Stores without any rate; View only does not', async () => {
    const id = await confirmed();
    const s = await get(id, 'stores');
    expect([s.lines[0].rate, s.lines[0].materialAmount, s.totals.grandTotal, s.lines[0].quantity]).toEqual([null, null, null, '10']);
    expect((await get(id, 'purchase')).lines[0].rate).toBe('130.00');
    await no(403, /permission/i, 'viewer', 'GET', `/sales-orders/${id}`);
    await no(403, /permission/i, 'stores', 'POST', '/sales-orders', body());
    const list = await ok('stores', 'GET', '/sales-orders');
    expect(list.orders.every((o: { status: string; grandTotal: null }) => o.grandTotal === null && o.status !== 'draft')).toBe(true);
  });
});

describe('Bars kept for an order, and buying for it', () => {
  it('N10 — A bar kept for one order is not kept for another until it is released with a reason; a cancelled order frees it', async () => {
    const [a, b] = [await confirmed(), await confirmed()];
    const bar = (await ok('stores', 'GET', `/sales-orders/${a}/bars?line=1`)).bars[0];
    await ok('stores', 'POST', `/sales-orders/${a}/keep`, { line: 1, pieceIds: [bar.id] });
    await no(409, /already kept/, 'sales', 'POST', `/sales-orders/${b}/keep`, { line: 1, pieceIds: [bar.id] });
    const kept = (await get(a)).kept[0];
    expect(kept.barNumber).toBe(bar.barNumber);
    await no(400, /reason/i, 'sales', 'POST', `/sales-orders/${a}/free`, { reservationId: kept.id });
    await ok('sales', 'POST', `/sales-orders/${a}/free`, { reservationId: kept.id, reason: 'DEMO other bar chosen' });
    await ok('sales', 'POST', `/sales-orders/${b}/keep`, { line: 1, pieceIds: [bar.id] });
    await ok('owner', 'POST', `/sales-orders/${b}/cancel`, { reason: 'DEMO' });
    await ok('sales', 'POST', `/sales-orders/${a}/keep`, { line: 1, pieceIds: [bar.id] });
  });
  it('RFQ — A confirmed order whose lines have a chosen vendor gives Purchase one draft purchase order per vendor, once', async () => {
    const e = (await t.pool.query(`SELECT r.id::int AS rfq, r.enquiry_id::int AS id, e.customer_id::int AS customer FROM erp.rfq r JOIN erp.enquiry e ON e.id = r.enquiry_id WHERE r.status = 'open' LIMIT 1`)).rows[0];
    const rfq = await ok('sales', 'GET', `/rfqs/${e.rfq}`);
    const round = rfq.lines.find((l: { grade: string }) => l.grade === 'EN31');
    const lowest = round.replies.find((r: { lowest: boolean }) => r.lowest);
    await ok('sales', 'POST', `/rfqs/${e.rfq}/choose`, { replyId: lowest.id });
    const q = (await ok('sales', 'POST', '/quotations', { customerId: e.customer, enquiryId: e.id, validUntil: today(), lines: [line({ quantity: '4' })] })).id;
    await ok('sales', 'POST', `/quotations/${q}/prepare`);
    await ok('sales', 'POST', `/quotations/${q}/send`, { via: 'whatsapp', to: 'DEMO' });
    await ok('sales', 'POST', `/quotations/${q}/accept`, { byName: 'DEMO Buyer' });
    const p = (await ok('sales', 'GET', `/sales-orders/customers/${e.customer}`)).plants[0];
    await t.pool.query(`UPDATE erp.customer_site SET credit_limit = 10000000, no_limit = false, no_limit_approved_by = NULL WHERE id = $1`, [p.id]);
    const id = (await ok('sales', 'POST', '/sales-orders', { ...body(), customerId: e.customer, siteId: p.id, billAddressId: p.addresses.find((a: { kind: string }) => a.kind === 'billing').id, shipAddressId: p.addresses[0].id, advancePct: p.creditBasis === 'advance' ? '100' : '0', quotationId: q, lines: [line({ quantity: '4' })] })).id;
    await ok('sales', 'POST', `/sales-orders/${id}/confirm`);
    await no(403, /permission/i, 'sales', 'POST', `/sales-orders/${id}/buy`);
    expect((await ok('purchase', 'GET', '/sales-orders?buy=yes')).orders.map((o: { id: number }) => o.id)).toContain(id);
    const made = (await ok('purchase', 'POST', `/sales-orders/${id}/buy`)).purchaseOrders;
    const po = await ok('purchase', 'GET', `/purchase-orders/${made[0]}`);
    expect(po.order).toMatchObject({ status: 'draft', vendorId: rfq.vendors.find((v: { id: number }) => v.id === lowest.rfqVendorId).vendorId, paymentDays: lowest.paymentDays });
    expect(po.lines[0]).toMatchObject({ rate: lowest.rate, rateBasis: lowest.rateBasis, quantity: '4.000', lengthMm: '1000' });
    await no(409, /No line of this order/, 'purchase', 'POST', `/sales-orders/${id}/buy`);
  });
});
