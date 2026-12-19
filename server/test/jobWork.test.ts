// Phase 5d — job work through the server: the job from a confirmed M&G line, the job-work order, the challan that sends
// the pieces to "At vendor", receiving them back with loss or rejection, the cost on the piece, and the M&G charge on
// the customer's invoice. Every test names its rule (Operations JW01–JW12). Demo data only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerBody, gstin, plant } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const s: Record<string, number> = {};
let pieces: number[] = [];

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['sales', 'sales'], ['purchase', 'purchase'], ['stores', 'stores_dispatch'], ['head', 'accounts_head']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now()), ('998898', 'SAC', 'DEMO Machining', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.charge (code, name, sac_id, applies_to, confirmed_by, confirmed_at, ca_note, ca_date) SELECT 'MG', 'DEMO Machining charge', id, 'sales', 1, now(), 'DEMO', current_date FROM erp.hsn_code WHERE code = '998898'`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('P20', 'TOOL', 'DEMO Mould')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, width_mm, thickness_mm, hsn_id) SELECT g.id, 'FLAT', 50, 50, h.id FROM erp.grade g, erp.hsn_code h WHERE h.code = '7228'`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product`);
  await t.pool.query(`INSERT INTO erp.rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO A')`);
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Grinding Works', ARRAY[erp.list_entry_id('vendor_type', 'Machining & Grinding')], $1, 'AAKCM9106F', '27', 30)`, [gstin('27', 'AAKCM9106F')]);
  s.vendor = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.vendor')).rows[0]!.id;
  s.product = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.product')).rows[0]!.id;
  s.process = (await t.pool.query<{ id: number }>(`INSERT INTO erp.mg_process (name, rate_basis, sell_rate, created_by) VALUES ('DEMO Surface grinding', 'per_piece', 45, $1) RETURNING id::int AS id`, [users.owner!.id])).rows[0]!.id;
  // Two opening pieces of 300 mm, valued at ₹200/kg.
  const c = await t.pool.connect();
  try {
    await c.query('BEGIN');
    const b = (await c.query<{ id: number }>(`INSERT INTO erp.opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO JW', $1) RETURNING id::int AS id`, [users.stores!.id])).rows[0]!.id;
    await c.query(`INSERT INTO erp.opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id) SELECT $1, n, $2, 1, 300, 5.888, 'main', (SELECT id FROM erp.rack) FROM generate_series(1, 2) n`, [b, s.product]);
    await c.query(`SELECT set_config('erp.opening_approve', $1, true)`, [String(b)]);
    await c.query(`UPDATE erp.opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now() WHERE id = $1`, [b]);
    await c.query(`SELECT erp.opening_write_stock($1, $2, current_date)`, [b, users.stores!.id]);
    await c.query(`INSERT INTO erp.opening_stock_rate (batch_id, product_id, rate, entered_by) VALUES ($1, $2, 200, $3)`, [b, s.product, users.head!.id]);
    await c.query(`SELECT set_config('erp.opening_value', $1, true)`, [String(b)]);
    await c.query(`UPDATE erp.opening_stock_batch SET value_status = 'approved', value_approved_by = $2, value_approved_at = now() WHERE id = $1`, [b, users.head!.id]);
    await c.query(`SELECT erp.opening_write_value($1)`, [b]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  pieces = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.stock_piece ORDER BY id')).rows.map((r) => r.id);
  const r = await send('owner', 'POST', '/customers', customerBody('DEMO Pune Moulds', gstin('27', 'AAPCP9001K'), [plant('DEMO Pune Moulds — Main', { creditLimit: '900000' })]));
  expect(r.statusCode, r.body).toBe(201);
  s.site = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.customer_site')).rows[0]!.id;
  s.customer = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.customer')).rows[0]!.id;
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
async function ok(who: string, method: 'POST' | 'PUT', url: string, payload: unknown = {}) {
  const r = await send(who, method, url, payload);
  expect(r.statusCode, `${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const place = async (id: number) => (await t.pool.query(`SELECT erp.piece_location($1) AS l`, [id])).rows[0].l as string | null;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());

/** An order as the order form sends it: the size sold in words of its own, not a product number. */
async function newOrder(line: Record<string, unknown>): Promise<number> {
  const a = (await t.pool.query<{ id: number; kind: string }>(`SELECT id::int AS id, kind FROM erp.address WHERE customer_site_id = $1 ORDER BY kind, id`, [s.site])).rows;
  const grade = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.grade WHERE code = 'P20'`)).rows[0]!.id;
  const bill = a.find((x) => x.kind === 'billing')!.id;
  return (await ok('sales', 'POST', '/sales-orders', { customerId: s.customer, siteId: s.site, billAddressId: bill, shipAddressId: a.find((x) => x.kind === 'delivery')?.id ?? bill,
    verbalBy: 'DEMO Anil', freightTerms: 'to_pay', lines: [{ gradeId: grade, unit: 'pcs', rateBasis: 'per_kg', ...line }] })).id;
}

describe('Job work — Phase 5d', () => {
  it('JW01 — A job appears only when the order with an M&G line is confirmed', async () => {
    s.order = await newOrder({ shapeCode: 'FLAT', dims: { width: '48', thickness: '48', length: '295' }, allowWidthMm: '2', allowThickMm: '2', allowLengthMm: '5', quantity: '2', rate: '250.00', mg: true, mgProcessId: s.process, mgRate: '45.00' });
    expect((await send('purchase', 'GET', '/job-work/to-order')).json().lines).toHaveLength(0);
    await ok('sales', 'POST', `/sales-orders/${s.order}/confirm`);
    const lines = (await send('purchase', 'GET', '/job-work/to-order')).json().lines;
    expect(lines).toHaveLength(1);
    s.line = lines[0].orderLineId;
  });

  it('JW02 — The job-work order: process, finish size, quantity, rate and return date; numbered JWO/ when sent', async () => {
    s.jwo = (await ok('purchase', 'POST', '/job-work', { vendorId: s.vendor, orderLineId: s.line, processId: s.process, finishSize: '48x295', quantity: '2', rate: '45.00', returnBy: today() })).id;
    const r = await ok('purchase', 'POST', `/job-work/${s.jwo}/send`);
    expect(r.number).toMatch(/^JWO\/\d\d-\d\d\/\d+$/);
    expect((await send('purchase', 'GET', '/job-work/to-order')).json().lines).toHaveLength(0);
  });

  it('JW05 — The job-work challan sends real pieces: they move to “At vendor” and count their days (JW06, JW07)', async () => {
    const r = await ok('purchase', 'POST', `/job-work/${s.jwo}/challan`, { pieceIds: pieces, vehicleNo: 'MH12JW0001' });
    expect(r.number).toMatch(/^JW\/\d+$/);
    expect(await place(pieces[0]!)).toBe('at_vendor');
    const at = (await send('owner', 'GET', '/job-work/at-vendor')).json().pieces;
    expect(at).toHaveLength(2);
    expect(at[0]).toMatchObject({ daysOut: 0, over300: false, value: '1177.60' });
    const pdf = await send('purchase', 'GET', `/job-work-challans/${r.challanId}/challan.pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('JW09 — A rejection needs its reason and the piece stays at the vendor for rework', async () => {
    const lines = (await send('stores', 'GET', `/job-work/${s.jwo}`)).json().lines;
    expect((await send('stores', 'POST', `/job-work-lines/${lines[1].id}/receive`, { rejected: true })).statusCode).toBe(400);
    await ok('stores', 'POST', `/job-work-lines/${lines[1].id}/receive`, { rejected: true, reason: 'DEMO under size on one face' });
    expect(await place(pieces[1]!)).toBe('at_vendor');
  });

  it('JW08 — A piece comes back at the weight returned (the rest is machining loss) and its job cost is added (JW11)', async () => {
    const lines = (await send('stores', 'GET', `/job-work/${s.jwo}`)).json().lines;
    expect((await send('stores', 'POST', `/job-work-lines/${lines[0].id}/receive`, { backKg: '6.000' })).statusCode).toBe(409);
    await ok('stores', 'POST', `/job-work-lines/${lines[0].id}/receive`, { backKg: '5.600' });
    expect(await place(pieces[0]!)).toBe('main');
    expect((await t.pool.query(`SELECT weight_kg::text AS kg FROM erp.stock_balance WHERE piece_id = $1`, [pieces[0]])).rows[0].kg).toBe('5.600');
    expect((await t.pool.query(`SELECT erp.piece_job_cost($1)::text AS c`, [pieces[0]])).rows[0].c).toBe('45.00');
    // the rejected piece is received after rework, and the order closes
    await ok('stores', 'POST', `/job-work-lines/${lines[1].id}/receive`, { backKg: '5.590' });
    expect((await send('purchase', 'GET', `/job-work/${s.jwo}`)).json().order.status).toBe('closed');
  });

  it('JW12 — The customer’s invoice carries the M&G charge of the same order line once the process has its charge', async () => {
    const charge = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.charge WHERE code = 'MG'`)).rows[0]!.id;
    const body = { name: 'DEMO Surface grinding', rateBasis: 'per_piece', sellRate: '45', isActive: true, chargeId: charge };
    expect((await send('sales', 'PUT', `/sales/processes/${s.process}`, body)).statusCode).toBe(403);
    await ok('owner', 'PUT', `/sales/processes/${s.process}`, body);
    const ch = (await ok('sales', 'POST', '/challans', { customerSiteId: s.site, lines: pieces.map((p) => ({ orderLineId: s.line, pieceId: p })) })).id;
    await ok('sales', 'POST', `/challans/${ch}/post`);
    const inv = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.sales_invoice WHERE challan_id = $1', [ch])).rows[0]!.id;
    const d = (await send('head', 'GET', `/invoices/${inv}`)).json();
    expect(d.charges).toHaveLength(1);
    expect(d.charges[0]).toMatchObject({ name: 'DEMO Machining charge', amount: '90.00' });
  });

  it('I10 — A discount above the limit stops the invoice until the Owner approves it; I21 — wording is corrected after posting with a reason', async () => {
    const inv = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.sales_invoice WHERE status = 'draft' ORDER BY id DESC LIMIT 1`)).rows[0]!.id;
    const d = (await send('sales', 'GET', `/invoices/${inv}`)).json();
    const lines = d.lines.map((l: { id: number; rate: string }) => ({ id: l.id, rate: '225.00', rateReason: 'DEMO agreed 10% off' }));
    await ok('sales', 'PUT', `/invoices/${inv}`, { invoiceDate: today(), lines, charges: d.charges.map((c: { chargeId: number; amount: string }) => ({ chargeId: c.chargeId, amount: c.amount })) });
    const r = await send('sales', 'POST', `/invoices/${inv}/submit`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/discount of 10.00% is above your limit/);
    expect((await send('head', 'POST', `/invoices/${inv}/approve-discount`, { reason: 'DEMO' })).statusCode).toBe(403);
    await ok('owner', 'POST', `/invoices/${inv}/approve-discount`, { reason: 'DEMO long-standing customer' });
    await ok('sales', 'POST', `/invoices/${inv}/submit`);
    await ok('head', 'POST', `/invoices/${inv}/post`);
    const line = (await send('head', 'GET', `/invoices/${inv}`)).json().lines[0];
    await ok('head', 'POST', `/invoices/${inv}/correct`, { reason: 'DEMO customer wants their grade name', note: 'DEMO', lines: [{ id: line.id, description: 'DEMO 1.2311 — P20 Round Ø50' }] });
    expect((await send('head', 'GET', `/invoices/${inv}`)).json().lines[0].description).toBe('DEMO 1.2311 — P20 Round Ø50');
  });

  it('I22, TL08 — Cancelling a posted invoice queues its cancellation in Tally', async () => {
    const inv = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.sales_invoice WHERE status = 'posted' ORDER BY id DESC LIMIT 1`)).rows[0]!.id;
    await ok('head', 'POST', `/invoices/${inv}/cancel`, { reason: 'DEMO entered against the wrong customer' });
    const v = (await t.pool.query(`SELECT voucher_type, voucher_number FROM erp.tally_voucher WHERE source_type = 'sales_invoice_cancel' AND source_id = $1`, [inv])).rows[0];
    expect(v).toMatchObject({ voucher_type: 'Sales', voucher_number: expect.stringMatching(/-CANCEL$/) });
  });

  it('RP05 — The sales register lists the period’s invoices with their status and exact totals; RP09 — it exports to Excel and PDF', async () => {
    const r = (await send('head', 'GET', `/reports/sales-register?from=${today()}&to=${today()}`)).json();
    expect(r.rows.some((x: { status: string }) => x.status === 'cancelled')).toBe(true);
    const sum = r.rows.reduce((a: bigint, x: { total: string }) => a + BigInt(x.total.replace('.', '')), 0n);
    expect(r.totals.total.replace('.', '')).toBe(sum.toString());
    for (const end of ['export.xlsx', 'report.pdf']) expect((await send('head', 'GET', `/reports/sales-register/${end}?from=${today()}&to=${today()}`)).statusCode).toBe(200);
  });

  it('RP02 — The GSTR-3B summary gives output GST and input credit; RP07 — profit is for Owners only; RP08 — the morning summary', async () => {
    const r = (await send('head', 'GET', '/reports/gstr3b')).json();
    expect(r.rows.map((x: { head: string }) => x.head.slice(0, 6))).toEqual(['3.1(a)', '4(A)(5']);
    expect((await send('head', 'GET', '/reports/profit')).statusCode).toBe(403);
    expect((await send('owner', 'GET', '/reports/profit')).statusCode).toBe(200);
    expect((await send('head', 'GET', '/reports')).json().reports.some((x: { name: string }) => x.name === 'profit')).toBe(false);
    expect((await send('head', 'GET', '/reports/morning-summary')).json().summary).toHaveProperty('overdue');
  });

  it('JW10 — The vendor’s job-work bill is matched to the jobs received; a value off the agreed rate alerts the Owner at posting', async () => {
    const sac = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code WHERE code = '998898'`)).rows[0]!.id;
    const bill = (await ok('purchase', 'POST', '/purchase-bills', { kind: 'expense', vendorId: s.vendor, vendorInvoiceNo: 'GW-77', invoiceDate: today(), dueDate: today(), grnIds: [], charges: [],
      lines: [{ description: 'DEMO grinding, 2 pieces', hsnId: sac, quantity: '1', rate: '100.00' }] })).id;
    const jw = (await send('purchase', 'GET', `/purchase-bills/${bill}/job-work`)).json();
    expect(jw.lines.length).toBeGreaterThan(0);
    await ok('purchase', 'PUT', `/purchase-bills/${bill}/job-work`, { lineIds: jw.lines.map((l: { id: number }) => l.id) });
    const want = (await send('purchase', 'GET', `/purchase-bills/${bill}/job-work`)).json().expected;
    expect(want).toBe(jw.lines.reduce((a: bigint, l: { jobCost: string }) => a + BigInt(l.jobCost.replace('.', '')), 0n).toString().replace(/(\d\d)$/, '.$1'));
    const other = (await ok('purchase', 'POST', '/purchase-bills', { kind: 'expense', vendorId: s.vendor, vendorInvoiceNo: 'GW-78', invoiceDate: today(), dueDate: today(), grnIds: [], charges: [],
      lines: [{ description: 'DEMO again', hsnId: sac, quantity: '1', rate: '10.00' }] })).id;
    expect((await send('purchase', 'PUT', `/purchase-bills/${other}/job-work`, { lineIds: [jw.lines[0].id] })).statusCode).toBe(409);
    await ok('purchase', 'POST', `/purchase-bills/${bill}/submit`);
    await ok('head', 'POST', `/purchase-bills/${bill}/post`);
    expect((await t.pool.query(`SELECT message FROM erp.owner_alert WHERE kind = 'job_work_bill_rate'`)).rows[0].message).toMatch(/agreed rate/);
  });
});
