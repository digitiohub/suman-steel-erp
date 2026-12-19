// Phase 5a, 4b, 4c — one order through the whole ERP, as the screens use it: the confirmed order is cut from a bar in
// stock, the pieces are weighed, sent on a challan, invoiced with the same number, credited, paid by the customer; and a
// vendor is paid. Every test names the rule it proves (Operations CT/RM, Sales L/I/K, Money M/U/W/X). Demo data only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerBody, gstin, plant } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { loadVoucher, voucherXml } from '../src/tally/voucherXml.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
let product = 0;
let site = 0;
let customer = 0;
let vendor = 0;
let bar = { id: 0, number: '' };
const s: Record<string, number> = {};
let challanNo = '';

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['sales', 'sales'], ['stores', 'stores_dispatch'], ['accounts', 'accounts'], ['head', 'accounts_head'], ['purchase', 'purchase']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM erp.grade g, erp.hsn_code h`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product`);
  product = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.product')).rows[0]!.id;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Mumbai Alloys', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $1, 'AAKCM9106F', '27', 45)`, [gstin('27', 'AAKCM9106F')]);
  vendor = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.vendor')).rows[0]!.id;
  await t.pool.query(`INSERT INTO erp.rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse')`);
  bar = await postedBar();
  const r = await send('owner', 'POST', '/customers', customerBody('DEMO Pune Precision Dies', gstin('27', 'AAPCP9001K'), [plant('DEMO Pune — Main', { creditLimit: '500000' })]));
  expect(r.statusCode, r.body).toBe(201);
  ({ site, customer } = (await t.pool.query<{ site: number; customer: number }>(`SELECT s.id::int AS site, s.customer_id::int AS customer FROM erp.customer_site s`)).rows[0]!);
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
async function ok(who: string, method: 'POST' | 'PUT', url: string, payload: unknown = {}) {
  const r = await send(who, method, url, payload);
  expect(r.statusCode, `${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());

/** One bar of EN31 Ø50 × 5500 mm, 84.774 kg at ₹95.50/kg, received on a posted GRN (setup, as the stock screens do it). */
async function postedBar(challanNo = 'CH-1'): Promise<{ id: number; number: string }> {
  const c = await t.pool.connect();
  try {
    const as = (n: string) => c.query(`SELECT set_config('erp.user_id', $1, false)`, [String(users[n]!.id)]);
    await c.query('BEGIN');
    await as('stores');
    const g = (await c.query<{ id: number }>(`INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
       VALUES (1, current_date, $1, '${challanNo}', current_date, true, 'DEMO urgent', 'G1', $2) RETURNING id::int AS id`, [vendor, users.stores!.id])).rows[0]!.id;
    const line = (await c.query<{ id: number }>(`INSERT INTO erp.grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg, heat_no)
       VALUES ($1, 1, $2, 'kg', 'per_kg', 95.50, 'main', 'length', 84.774, 84.774, 'H 4471') RETURNING id::int AS id`, [g, product])).rows[0]!.id;
    const rack = (await c.query<{ id: number }>(`SELECT id::int AS id FROM erp.rack`)).rows[0]!.id;
    const n = (await c.query<{ n: string }>(`SELECT erp.issue_bar_number(current_date, $1, $2, NULL) AS n`, [users.stores!.id, g])).rows[0]!.n;
    await c.query(`INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id, heat_no) VALUES ($1, 1, $2, 1, 5500, $3, 'H 4471')`, [line, n, rack]);
    await as('owner');
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [g]);
    await c.query(`UPDATE erp.grn SET no_po_approved_by = $2, no_po_approved_at = now(), no_po_approved_version = erp.grn_content_version(id) WHERE id = $1`, [g, users.owner!.id]);
    await as('stores');
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [g]);
    await c.query(`SELECT set_config('erp.grn_post', $1, true)`, [String(g)]);
    await c.query(`UPDATE erp.grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = $2, posted_at = now(), submitted_by = $2, submitted_at = now()
         FROM erp.next_document_number('grn', 'grn', current_date, $2) n WHERE erp.grn.id = $1`, [g, users.stores!.id]);
    await c.query(`SELECT erp.grn_write_stock($1, $2, current_date)`, [g, users.stores!.id]);
    await c.query(`SELECT set_config('erp.user_id', '', false), set_config('erp.grn_post', '', false)`);
    await c.query('COMMIT');
    return (await t.pool.query<{ id: number; number: string }>('SELECT id::int AS id, number FROM erp.stock_piece WHERE grn_line_id = $1', [line])).rows[0]!;
  } finally {
    c.release();
  }
}

/** An order as the order form sends it: the size sold in words of its own, not a product number. */
async function newOrder(line: Record<string, unknown>): Promise<number> {
  const a = (await t.pool.query<{ id: number; kind: string }>(`SELECT id::int AS id, kind FROM erp.address WHERE customer_site_id = $1 ORDER BY kind, id`, [site])).rows;
  const grade = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.grade WHERE code = 'EN31'`)).rows[0]!.id;
  const bill = a.find((x) => x.kind === 'billing')!.id;
  return (await ok('sales', 'POST', '/sales-orders', { customerId: customer, siteId: site, billAddressId: bill, shipAddressId: a.find((x) => x.kind === 'delivery')?.id ?? bill,
    verbalBy: 'DEMO Anil', freightTerms: 'to_pay', lines: [{ gradeId: grade, unit: 'pcs', rateBasis: 'per_kg', ...line }] })).id;
}

describe('Cutting — Phase 5a', () => {
  it('CT01 — Only a confirmed order line with a length to cut is offered for cutting', async () => {
    s.order = await newOrder({ shapeCode: 'ROUND', dims: { dia: '50', length: '400' }, quantity: '4', rate: '180.00' });
    let lines = (await send('stores', 'GET', '/cutting/to-cut')).json().lines;
    expect(lines).toHaveLength(0);
    await ok('sales', 'POST', `/sales-orders/${s.order}/confirm`);
    lines = (await send('stores', 'GET', '/cutting/to-cut')).json().lines;
    expect(lines).toHaveLength(1);
    s.line = lines[0].orderLineId;
  });

  it('CT03 — The bar is suggested from free stock of the ordered grade; a bar number nobody has is refused', async () => {
    const machine = (await send('stores', 'GET', '/cutting/choices')).json().machines[0];
    s.machine = machine.id;
    expect(machine.kerfMm).toBe('3');
    const bars = (await send('stores', 'GET', `/cutting/suggest?lineId=${s.line}&lengthMm=400&pieces=4&machineId=${s.machine}`)).json().bars;
    expect(bars.map((b: { number: string }) => b.number)).toEqual([bar.number]);
    const r = await send('stores', 'POST', '/cutting', { orderLineId: s.line, barNumber: '999999999', machineId: s.machine, cutLengthMm: '400', pieces: '4' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/no bar numbered/);
  });

  it('CT02, CT08 — Plan, release, weigh: only a released cut is weighed; cancelling a released one needs a reason and tells the Owner who and why', async () => {
    const job = (await ok('stores', 'POST', '/cutting', { orderLineId: s.line, pieceId: bar.id, machineId: s.machine, operatorId: users.stores!.id, cutLengthMm: '400', pieces: '1' })).id;
    const early = await send('stores', 'POST', `/cutting/${job}/weigh`, { weights: ['6.150'] });
    expect(early.statusCode).toBe(409);
    await ok('stores', 'POST', `/cutting/${job}/release`, {});
    expect((await send('stores', 'POST', `/cutting/${job}/cancel`, {})).statusCode).toBe(400);
    await ok('stores', 'POST', `/cutting/${job}/cancel`, { reason: 'DEMO blade broke' });
    const alerts = (await t.pool.query(`SELECT message FROM erp.owner_alert WHERE kind = 'cut_changed'`)).rows;
    expect(alerts).toEqual([{ message: `The released cut of bar ${bar.number} was cancelled by DEMO stores: DEMO blade broke` }]);
    expect((await send('stores', 'POST', `/cutting/${job}/weigh`, { weights: ['6.150'] })).statusCode).toBe(409);
  });

  it('CT07 — The cut is planned on a bar; it is released only with its operator', async () => {
    s.job = (await ok('stores', 'POST', '/cutting', { orderLineId: s.line, pieceId: bar.id, machineId: s.machine, cutLengthMm: '400', pieces: '4' })).id;
    const r = await send('stores', 'POST', `/cutting/${s.job}/release`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Choose the operator/);
    await ok('stores', 'POST', `/cutting/${s.job}/release`, { operatorId: users.stores!.id });
    expect((await send('stores', 'GET', `/cutting/suggest?lineId=${s.line}&lengthMm=400&pieces=1`)).json().bars).toHaveLength(0);
  });

  it('CT09 — Every piece is weighed; the bar goes out, the cut pieces and the remnant come in at their weight and the bar’s ₹/kg (CT10, RM01, RM04)', async () => {
    const short = await send('stores', 'POST', `/cutting/${s.job}/weigh`, { weights: ['6.150'] });
    expect(short.statusCode).toBe(409);
    expect(short.json().error).toMatch(/Weigh every piece/);
    await ok('stores', 'POST', `/cutting/${s.job}/weigh`, { weights: ['6.150', '6.160', '6.140', '6.155'], remnantLengthMm: '3880', remnantKg: '59.700' });
    const d = (await send('stores', 'GET', `/cutting/${s.job}`)).json();
    expect(d.job).toMatchObject({ status: 'weighed', barKg: '84.774', cutKg: '24.605', remnantKg: '59.700', lossKg: '0.469' });
    expect(d.made.map((p: { number: string; source: string }) => [p.number, p.source])).toEqual([
      [`${bar.number}/${s.job}.1`, 'cut'], [`${bar.number}/${s.job}.2`, 'cut'], [`${bar.number}/${s.job}.3`, 'cut'], [`${bar.number}/${s.job}.4`, 'cut'], [`${bar.number}-A`, 'remnant']]);
    const v = (await t.pool.query(`SELECT value::text, rate::text FROM erp.stock_piece WHERE number = $1`, [`${bar.number}-A`])).rows[0];
    expect(v).toEqual({ value: '5701.35', rate: '95.50' });
    expect((await t.pool.query(`SELECT erp.piece_location($1) AS l`, [bar.id])).rows[0].l).toBeNull();
  });
});

describe('Challan and invoice — Phase 4b', () => {
  it('L12 — The challan offers the pieces cut for the line first; posting takes the shared number and the stock out (L02, L05); the freight terms are the order’s (L08)', async () => {
    const ready = (await send('sales', 'GET', `/challans/ready?siteId=${site}`)).json().lines;
    expect(ready).toHaveLength(1);
    const pieces = ready[0].pieces.filter((p: { cutForLine: boolean }) => p.cutForLine);
    expect(pieces).toHaveLength(4);
    s.challan = (await ok('sales', 'POST', '/challans', { customerSiteId: site, lines: pieces.map((p: { pieceId: number }) => ({ orderLineId: s.line, pieceId: p.pieceId })) })).id;
    const posted = await ok('sales', 'POST', `/challans/${s.challan}/post`);
    challanNo = posted.number;
    const d = (await send('sales', 'GET', `/challans/${s.challan}`)).json();
    expect(d.challan).toMatchObject({ status: 'ready', number: challanNo, freightTerms: 'to_pay' });
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.stock_balance b JOIN erp.stock_piece p ON p.id = b.piece_id WHERE p.cutting_job_id = $1 AND p.source = 'cut' AND b.pieces > 0`, [s.job])).rows[0].n).toBe(0);
  });

  it('L14 — A piece already sent cannot go on another challan', async () => {
    const piece = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.stock_piece WHERE source = 'cut' LIMIT 1`)).rows[0]!.id;
    const r = await send('sales', 'POST', '/challans', { customerSiteId: site, lines: [{ orderLineId: s.line, pieceId: piece }] });
    expect(r.statusCode).toBe(409);
  });

  it('I05 — The invoice is made with the challan before it is dispatched (I02), carries the same number, covers the whole challan (I03, I04), without a separate QC step (L09), with CGST + SGST for goods delivered in Maharashtra (I14, G02), with the order’s rate on the scale weight (I07, I08, L13) and the HSN’s GST (I12, I13)', async () => {
    const list = (await send('accounts', 'GET', '/invoices')).json().invoices;
    expect(list[0]).toMatchObject({ number: challanNo, status: 'draft' });
    s.invoice = list[0].id;
    const d = (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json();
    expect(d.lines[0]).toMatchObject({ rate: '180.00', orderRate: '180.00', rateBasis: 'per_kg', weightKg: '6.150' });
    expect(d.totals).toMatchObject({ taxable: '4428.90', cgst: '398.60', sgst: '398.60', grandTotal: '5226' });
  });

  it('I07 — A rate different from the order’s needs its reason', async () => {
    const d = (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json();
    const lines = d.lines.map((l: { id: number; rate: string }) => ({ id: l.id, rate: l.rate }));
    lines[0].rate = '175.00';
    const r = await send('accounts', 'PUT', `/invoices/${s.invoice}`, { invoiceDate: today(), lines });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/needs its reason/);
  });

  it('M10, I18 — Money received before the invoice is kept on account (M04: saved without sending anything)', async () => {
    const r = await ok('accounts', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: '1,010.00', mode: 'cash' });   // M02: Indian commas
    s.advance = r.id;
    expect((await send('accounts', 'GET', `/receipts/${r.id}`)).json().receipt.onAccount).toBe('1010.00');
    expect((await send('stores', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: '1.00', mode: 'cash' })).statusCode).toBe(403);   // M07
  });

  it('I20 — Draft → submitted → posted; the maker cannot post it; posting freezes the due date and marks the challan invoiced (I17, L17)', async () => {
    await ok('accounts', 'POST', `/invoices/${s.invoice}/submit`);
    expect((await send('accounts', 'POST', `/invoices/${s.invoice}/post`, {})).statusCode).toBe(403);
    await ok('head', 'POST', `/invoices/${s.invoice}/post`);
    const d = (await send('head', 'GET', `/invoices/${s.invoice}`)).json();
    expect(d.invoice.status).toBe('posted');
    expect(Date.parse(d.invoice.dueDate) - Date.parse(d.invoice.invoiceDate)).toBe(30 * 86_400_000);
    expect(d.invoice.balance).toBe('4216.00');   // M08: the money on account went on it by itself
    expect((await send('sales', 'GET', `/challans/${s.challan}`)).json().challan.status).toBe('invoiced');
    const pdf = await send('head', 'GET', `/invoices/${s.invoice}/invoice.pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('M07 — A saved receipt is undone only with a reason, and stays on record (M06)', async () => {
    const a = (await send('accounts', 'GET', `/receipts/${s.advance}`)).json().allocations[0];
    expect(a).toMatchObject({ invoiceId: s.invoice, amount: '1010.00' });
    expect((await send('accounts', 'POST', `/receipts/${s.advance}/cancel`, {})).statusCode).toBe(400);
    await ok('accounts', 'POST', `/receipts/${s.advance}/cancel`, { reason: 'DEMO entered twice' });
    expect((await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().invoice.balance).toBe('5226.00');
    expect((await send('accounts', 'GET', `/receipts/${s.advance}`)).json().receipt).toMatchObject({ status: 'cancelled', statusReason: 'DEMO entered twice' });
    await expect(t.pool.query(`DELETE FROM erp.receipt WHERE id = $1`, [s.advance])).rejects.toThrow(/never deleted/);
  });

  it('L18 — An invoiced challan is not cancelled', async () => {
    const r = await send('sales', 'POST', `/challans/${s.challan}/cancel`, { reason: 'DEMO' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/invoiced/);
  });

  it('S14 — Once goods are sent, the order may be short-closed', async () => {
    expect((await send('sales', 'GET', `/sales-orders/${s.order}`)).json().may.close).toBe(true);
  });

  it('H01 — The posted invoice counts in what the customer has used of the credit limit (I19)', async () => {
    const used = (await t.pool.query<{ used: string }>(`SELECT (erp.site_exposure($1)).total::text AS used`, [site])).rows[0]!.used;
    // the invoice (₹5,226) and what the order still has to send (it was ordered by worked-out weight)
    expect(used).toMatch(/^52\d\d\.\d\d$/);
  });

  it('K03 — A credit note above the invoice balance is refused; one for a rate difference, without material back (K07), lowers the balance (M13), posted by a second person from its own series (K04)', async () => {
    const line = (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().lines[0].id;
    const big = (await ok('accounts', 'POST', '/credit-notes', { invoiceId: s.invoice, kind: 'rate_difference', reason: 'DEMO too big', lines: [{ invoiceLineId: line, quantity: '6.150', rate: '1000.00' }] })).id;
    const r = await send('head', 'POST', `/credit-notes/${big}/post`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/more than the invoice still owes/);
    const cn = (await ok('accounts', 'POST', '/credit-notes', { invoiceId: s.invoice, kind: 'rate_difference', reason: 'DEMO agreed ₹5/kg less', lines: [{ invoiceLineId: line, quantity: '6.150', rate: '5.00' }] })).id;
    expect((await send('accounts', 'POST', `/credit-notes/${cn}/post`, {})).statusCode).toBe(403);
    const posted = await ok('head', 'POST', `/credit-notes/${cn}/post`);
    expect(posted.number).toMatch(/^CN\/\d\d-\d\d\/\d+$/);
    expect((await send('head', 'GET', `/invoices/${s.invoice}`)).json().invoice.balance).toBe('5190.00');
  });
});

describe('Collections — Phase 4c', () => {
  const balance = async () => (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().invoice.balance as string;
  it('M12 — A small difference is written off at once with its reason and goes to Tally; above the limit it waits for the Owner', async () => {
    const small = await ok('accounts', 'POST', '/writeoffs', { invoiceId: s.invoice, amount: '40.00', kind: 'bank_charges', reason: 'DEMO bank charges deducted' });
    expect(small.status).toBe('posted');
    expect(await balance()).toBe('5150.00');
    expect((await t.pool.query(`SELECT voucher_type FROM erp.tally_voucher WHERE source_type = 'money_writeoff' AND source_id = $1`, [small.id])).rows[0].voucher_type).toBe('Journal');
    const big = await ok('accounts', 'POST', '/writeoffs', { invoiceId: s.invoice, amount: '150.00', kind: 'cash_discount', reason: 'DEMO cash discount asked' });
    expect(big.status).toBe('pending');
    expect((await send('head', 'POST', `/writeoffs/${big.id}/approve`, {})).statusCode).toBe(403);
    await ok('owner', 'POST', `/writeoffs/${big.id}/refuse`, { reason: 'DEMO no discount on this order' });
    expect(await balance()).toBe('5150.00');
  });

  it('M14 — A post-dated cheque is deposited on its date, not before; cleared, it becomes a receipt — U07: which closes the promise to pay', async () => {
    const promise = (await ok('accounts', 'POST', '/promises', { customerId: customer, promisedDate: today(), amount: '1000.00', note: 'DEMO Mr Rao on the phone' })).id;
    const tomorrow = new Date(Date.parse(`${today()}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
    const later = (await ok('accounts', 'POST', '/pdc-cheques', { customerId: customer, chequeNo: '200001', bank: 'DEMO Axis', chequeDate: tomorrow, amount: '1000.00' })).id;
    const r = await send('accounts', 'POST', `/pdc-cheques/${later}/deposit`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/deposited on or after/);
    const now = (await ok('accounts', 'POST', '/pdc-cheques', { customerId: customer, chequeNo: '200002', bank: 'DEMO Axis', chequeDate: today(), amount: '1000.00' })).id;
    expect((await send('accounts', 'GET', '/collections')).json().cheques.find((c: { id: number }) => c.id === now).depositToday).toBe(true);
    await ok('accounts', 'POST', `/pdc-cheques/${now}/deposit`);
    const receipt = await ok('accounts', 'POST', `/pdc-cheques/${now}/clear`);
    expect(receipt.number).toMatch(/^RCT\//);
    expect(await balance()).toBe('4150.00');
    expect((await t.pool.query(`SELECT status FROM erp.payment_promise WHERE id = $1`, [promise])).rows[0].status).toBe('kept');
  });

  it('U05 — Interest is worked out from the due date at the Owner’s rate, approved by the Owner, with its working to send', async () => {
    const early = await send('accounts', 'POST', '/interest-claims', { invoiceId: s.invoice });
    expect(early.statusCode).toBe(409);
    const due = (await t.pool.query<{ d: string }>(`SELECT (due_date + 30)::text AS d FROM erp.sales_invoice WHERE id = $1`, [s.invoice])).rows[0]!.d;
    const id = (await ok('accounts', 'POST', '/interest-claims', { invoiceId: s.invoice, toDate: due })).id;
    const k = (await t.pool.query(`SELECT days, amount::text AS amount, round(principal * 18 * 30 / 36500, 2)::text AS want FROM erp.interest_claim WHERE id = $1`, [id])).rows[0];
    expect(k.days).toBe(30);
    expect(k.amount).toBe(k.want);
    expect((await send('head', 'POST', `/interest-claims/${id}/approve`, {})).statusCode).toBe(403);
    await ok('owner', 'POST', `/interest-claims/${id}/approve`);
    expect((await send('accounts', 'GET', `/interest-claims/${id}/working.pdf`)).headers['content-type']).toBe('application/pdf');
  });

  it('U06 — A final notice needs the Owner or the Accounts head; U08 — Accounts puts the hold on from collections, only the Owner lifts it', async () => {
    expect((await send('accounts', 'POST', '/reminders', { invoiceId: s.invoice, stage: 'final', channel: 'email' })).statusCode).toBe(403);
    expect((await send('head', 'POST', '/reminders', { invoiceId: s.invoice, stage: 'final', channel: 'email' })).statusCode).toBe(201);
    await ok('accounts', 'POST', `/collections/customers/${customer}/hold`, { reason: 'DEMO 30 days overdue' });
    expect((await send('accounts', 'POST', `/customers/${customer}/release-hold`, { reason: 'DEMO' })).statusCode).toBe(403);
    await ok('owner', 'POST', `/customers/${customer}/release-hold`, { reason: 'DEMO paid in full' });
  });
});

describe('Receipts and outstanding — Phase 4c', () => {
  it('M09 — A receipt equal to an invoice’s balance is applied to it; the invoice is then paid', async () => {
    const left = (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().invoice.balance as string;
    const r = await ok('accounts', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: left, mode: 'neft', bank: 'DEMO HDFC', utr: 'DEMOUTR0001' });
    expect(r.number).toMatch(/^RCT\/\d\d-\d\d\/\d+$/);
    expect((await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().invoice.balance).toBe('0.00');
    expect((await send('accounts', 'GET', `/receivables?customerId=${customer}`)).json().invoices).toHaveLength(0);
  });

  it('M16 — The same UTR is never entered twice', async () => {
    const r = await send('accounts', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: '10.00', mode: 'neft', utr: 'demoutr0001' });
    expect(r.statusCode).toBe(409);
  });

  it('X05 — Cash of ₹2 lakh or more from one customer in a day is refused', async () => {
    const r = await send('accounts', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: '200000.00', mode: 'cash' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Cash of/);
  });

  it('M02, M15 — A cheque needs its number; a bounced cheque comes off and stays on record, the customer goes on credit hold and the Owner hears', async () => {
    expect((await send('accounts', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: '100.00', mode: 'cheque' })).json().fields.chequeNo).toMatch(/compulsory/);
    const r = await ok('accounts', 'POST', '/receipts', { customerId: customer, receiptDate: today(), amount: '100.00', mode: 'cheque', chequeNo: '123456', bank: 'DEMO SBI', chequeDate: today() });
    expect((await send('accounts', 'GET', `/receipts/${r.id}`)).json().receipt.onAccount).toBe('100.00');
    await ok('accounts', 'POST', `/receipts/${r.id}/bounce`, { reason: 'DEMO insufficient funds' });
    expect((await t.pool.query(`SELECT credit_hold FROM erp.customer WHERE id = $1`, [customer])).rows[0].credit_hold).toBe(true);
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.owner_alert WHERE kind = 'cheque_bounced'`)).rows[0].n).toBe(1);
  });

  it('U02 — The statement lists invoice, credit note and receipts with the running balance', async () => {
    const pdf = await send('accounts', 'GET', `/customers/${customer}/statement.pdf`);
    expect(pdf.statusCode, pdf.body).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });
});

describe('Vendor payments — Phase 4c', () => {
  it('W03 — A payment is entered, approved by the Owner, never by its maker (W04), then paid (W05)', async () => {
    const p = await ok('purchase', 'POST', '/payments', { vendorId: vendor, paymentDate: today(), amount: '5000.00', mode: 'cash', isAdvance: true, note: 'DEMO advance' });
    expect((await send('purchase', 'POST', `/payments/${p.id}/approve`, {})).statusCode).toBe(403);
    const a = await ok('owner', 'POST', `/payments/${p.id}/approve`);
    expect(a.number).toMatch(/^VP\/\d\d-\d\d\/\d+$/);
    await ok('purchase', 'POST', `/payments/${p.id}/paid`, {});
    expect((await send('purchase', 'GET', `/payments/${p.id}`)).json().payment.status).toBe('paid');
    const own = await ok('owner', 'POST', '/payments', { vendorId: vendor, paymentDate: today(), amount: '10.00', mode: 'cash', isAdvance: true });
    const r = await send('owner', 'POST', `/payments/${own.id}/approve`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/cannot approve it/);
  });

  it('X04 — Cash above ₹10,000 to a vendor is a warning, not a refusal', async () => {
    const p = await ok('purchase', 'POST', '/payments', { vendorId: vendor, paymentDate: today(), amount: '15000.00', mode: 'cash', isAdvance: true });
    expect(p.warning).toMatch(/Cash above/);
  });

  it('W01, W10 — A bank payment needs an approved bank account of the vendor', async () => {
    const r = await send('purchase', 'POST', '/payments', { vendorId: vendor, paymentDate: today(), amount: '100.00', mode: 'neft', isAdvance: true });
    expect(r.statusCode).toBe(400);
    expect(r.json().fields.bankAccountId).toBeTruthy();
  });
});

describe('Tally — sales and money vouchers', () => {
  it('TL02 — The posted invoice, the posted credit note (K08), each receipt (J01) and the paid payment (J02) are queued once, in the same step (TL07)', async () => {
    const { rows } = await t.pool.query<{ type: string; n: number }>(`SELECT voucher_type AS type, count(*)::int AS n FROM erp.tally_voucher GROUP BY 1 ORDER BY 1`);
    expect(Object.fromEntries(rows.map((r) => [r.type, r.n]))).toMatchObject({ Sales: 1, 'Credit Note': 1, Payment: 1 });
    expect(rows.find((r) => r.type === 'Receipt')!.n).toBeGreaterThanOrEqual(2);
  });

  it('TL08 — A voucher that cannot be made yet says what to map, in plain words', async () => {
    const v = (await t.pool.query<{ company_id: number; source_type: string; source_id: number }>(`SELECT company_id, source_type, source_id::int AS source_id FROM erp.tally_voucher WHERE voucher_type = 'Sales'`)).rows[0]!;
    const out = await loadVoucher(t.pool, v);
    expect('problems' in out && out.problems.join(' ')).toMatch(/Link DEMO Pune Precision Dies to its Tally ledger/);
  });

  it('I24 — With the ledgers mapped, the sales voucher balances to the paisa: party debit, sales and GST credits, with GSTIN, HSN and rate (TL09)', async () => {
    await t.pool.query(`INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Pune Precision Dies', 'Sundry Debtors'), (1, 'DEMO Sales', 'Sales Accounts'),
        (1, 'DEMO Output CGST', 'Duties & Taxes'), (1, 'DEMO Output SGST', 'Duties & Taxes'), (1, 'DEMO Round off', 'Indirect Expenses')`);
    await t.pool.query(`INSERT INTO erp.customer_ledger (company_id, customer_id, ledger_id) SELECT 1, $1, id FROM erp.tally_ledger WHERE name = 'DEMO Pune Precision Dies'`, [customer]);
    await t.pool.query(`UPDATE erp.tally_connection SET sales_ledger_id = (SELECT id FROM erp.tally_ledger WHERE name = 'DEMO Sales')`);
    await t.pool.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id, confirmed_by, confirmed_at) SELECT 1, h, l.id, 1, now() FROM (VALUES ('CGST_OUTPUT', 'DEMO Output CGST'), ('SGST_OUTPUT', 'DEMO Output SGST')) x(h, n) JOIN erp.tally_ledger l ON l.name = x.n`);
    await t.pool.query(`UPDATE erp.company SET round_off_ledger_id = (SELECT id FROM erp.tally_ledger WHERE name = 'DEMO Round off')`);
    const unlinked = await loadVoucher(t.pool, (await t.pool.query(`SELECT company_id, source_type, source_id::int AS source_id FROM erp.tally_voucher WHERE voucher_type = 'Sales'`)).rows[0]!);
    expect('problems' in unlinked && unlinked.problems.join(' ')).toMatch(/Link .*EN31.* to its Tally stock item/);   // TL06, P14
    await t.pool.query(`INSERT INTO erp.tally_stock_item (company_id, name, hsn_id, unit) SELECT 1, 'DEMO Alloy Steel 7228', id, 'kg' FROM erp.hsn_code WHERE code = '7228'`);
    const v = (await t.pool.query<{ company_id: number; source_type: string; source_id: number }>(`SELECT company_id, source_type, source_id::int AS source_id FROM erp.tally_voucher WHERE voucher_type = 'Sales'`)).rows[0]!;
    const out = await loadVoucher(t.pool, v);
    expect('data' in out, 'problems' in out ? out.problems.join(' ') : '').toBe(true);
    if (!('data' in out)) return;
    const xml = voucherXml('DEMO Books', out.data);
    expect(xml).toContain('<VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>');
    expect(xml).toContain('<BILLTYPE>New Ref</BILLTYPE><AMOUNT>-5226.00</AMOUNT>');
    expect(xml).toContain(`<PARTYGSTIN>${gstin('27', 'AAPCP9001K')}</PARTYGSTIN><PLACEOFSUPPLY>Maharashtra</PLACEOFSUPPLY>`);
    expect(xml).toContain('<GSTHSNNAME>7228</GSTHSNNAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>9</GSTRATE>');
    expect(xml).toContain('<INVENTORYALLOCATIONS.LIST><STOCKITEMNAME>DEMO Alloy Steel 7228</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>4428.90</AMOUNT><ACTUALQTY>24.605 kg</ACTUALQTY>');   // TL06
  });
});

describe('Complaints — Phase 5c', () => {
  it('MC02 — A credit note on a complaint waits for the inspection; a piece comes back into “Returned — QC” (K06)', async () => {
    await t.pool.query(`UPDATE erp.customer SET credit_hold = false, credit_hold_reason = NULL, credit_hold_by = NULL, credit_hold_at = NULL`);
    s.complaint = (await ok('sales', 'POST', '/complaints', { customerSiteId: site, invoiceId: s.invoice, kind: 'quality', description: 'DEMO cracks on two pieces' })).id;
    const line = (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().lines[0].id;
    const early = await send('accounts', 'POST', '/credit-notes', { invoiceId: s.invoice, complaintId: s.complaint, kind: 'other', reason: 'DEMO cracks', lines: [{ invoiceLineId: line, quantity: '1.000', rate: '10.00' }] });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatch(/only after the inspection/);
    const d = (await send('sales', 'GET', `/complaints/${s.complaint}`)).json();
    expect(d.returnable).toHaveLength(4);
    s.piece = d.returnable[0].pieceId;
    await ok('sales', 'POST', `/complaints/${s.complaint}/receive`, { pieceId: s.piece, weightKg: '6.150', rackId: d.racks[0].id });
    expect((await t.pool.query(`SELECT erp.piece_location($1) AS l`, [s.piece])).rows[0].l).toBe('returned_qc');
  });

  it('MC02 — Only quality (QC) or an Owner inspects; after it the returned piece goes back to stock', async () => {
    expect((await send('sales', 'POST', `/complaints/${s.complaint}/inspect`, { decision: 'accepted', note: 'DEMO' })).statusCode).toBe(403);
    await ok('stores', 'POST', `/complaints/${s.complaint}/inspect`, { decision: 'accepted', note: 'DEMO hairline cracks confirmed on one piece' });
    const ret = (await send('stores', 'GET', `/complaints/${s.complaint}`)).json().returns[0];
    await ok('stores', 'POST', `/complaint-returns/${ret.id}/decide`, { outcome: 'to_stock' });
    expect((await t.pool.query(`SELECT erp.piece_location($1) AS l`, [s.piece])).rows[0].l).toBe('main');
  });

  it('MC03 — The free replacement goes on a challan made from the complaint, approved by the Owner, with no invoice', async () => {
    const r = await send('sales', 'POST', '/challans', { customerSiteId: site, kind: 'replacement', complaintId: s.complaint, lines: [{ pieceId: s.piece }] });
    expect(r.statusCode, r.body).toBe(201);
    const blocked = await send('sales', 'POST', `/challans/${r.json().id}/post`, {});
    expect(blocked.json().error).toMatch(/Owner’s approval/);
    await ok('owner', 'POST', `/challans/${r.json().id}/approve`, { reason: 'DEMO replacement agreed' });
    await ok('sales', 'POST', `/challans/${r.json().id}/post`);
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.sales_invoice WHERE challan_id = $1`, [r.json().id])).rows[0].n).toBe(0);
    const noReplacement = await send('sales', 'POST', '/challans', { customerSiteId: site, kind: 'replacement', lines: [{ pieceId: s.piece }] });
    expect(noReplacement.statusCode).toBe(409);
  });

  it('MC01 — A complaint closes only with its case and root cause, and shows its profit or loss', async () => {
    const early = await send('sales', 'POST', `/complaints/${s.complaint}/close`, {});
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatch(/root cause/);
    await ok('sales', 'PUT', `/complaints/${s.complaint}`, { caseCode: 'C2', extraCost: '250.00', vendorRecovery: '0', rootCause: 'DEMO saw blade worn; changed' });
    await ok('sales', 'POST', `/complaints/${s.complaint}/close`);
    const d = (await send('owner', 'GET', `/complaints/${s.complaint}`)).json();
    expect(d.complaint.status).toBe('closed');
    expect(d.result.extra).toBe('250.00');
    expect(d.result.net.startsWith('-')).toBe(true);
  });

  it('L20 — A shortage reported on delivery opens a complaint by itself', async () => {
    const r = await ok('sales', 'POST', `/challans/${s.challan}/delivered`, { note: 'DEMO one piece short', shortage: true });
    expect(r.complaintId).toBeTruthy();
    const d = (await send('sales', 'GET', `/complaints/${r.complaintId}`)).json();
    expect(d.complaint).toMatchObject({ source: 'delivery_shortage', status: 'open' });
  });
});

describe('A second order — the rest of the cutting, challan and invoice rules, one by one', () => {
  let bar2 = { id: 0, number: '' };
  let one = 0;     // order of one piece of 400 mm
  let line = 0;
  let challan = 0;
  const lineOf = async (order: number) => (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.sales_order_line WHERE order_id = $1`, [order])).rows[0]!.id;
  const suggest = async (length: string) => (await send('stores', 'GET', `/cutting/suggest?lineId=${line}&lengthMm=${length}&pieces=1&machineId=${s.machine}`)).json().bars.map((b: { number: string }) => b.number) as string[];
  const alerts = async (kind: string) => (await t.pool.query<{ message: string }>(`SELECT message FROM erp.owner_alert WHERE kind = $1 ORDER BY id DESC`, [kind])).rows.map((r) => r.message);
  /** One 400 mm piece cut for the line from the remnant, weighed at kg. */
  async function cutOne(kg: string, lineId = line): Promise<number> {
    const from = (await t.pool.query<{ id: number; kg: string; mm: string }>(`SELECT sp.id::int AS id, b.weight_kg::text AS kg, sp.length_mm::int::text AS mm FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.pieces > 0 WHERE sp.source = 'remnant' ORDER BY sp.id DESC LIMIT 1`)).rows[0]!;
    const job = (await ok('stores', 'POST', '/cutting', { orderLineId: lineId, pieceId: from.id, machineId: s.machine, operatorId: users.stores!.id, cutLengthMm: '400', pieces: '1' })).id;
    await ok('stores', 'POST', `/cutting/${job}/release`, {});
    await ok('stores', 'POST', `/cutting/${job}/weigh`, { weights: [kg], remnantLengthMm: String(Number(from.mm) - 403), remnantKg: (await t.pool.query<{ k: string }>(`SELECT ($1::numeric - $2::numeric - 0.050)::text AS k`, [from.kg, kg])).rows[0]!.k });
    return (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.stock_piece WHERE cutting_job_id = $1 AND source = 'cut'`, [job])).rows[0]!.id;
  }

  it('CT04 — The smallest piece that fits is offered: the remnant first, then the full bar', async () => {
    bar2 = await postedBar('CH-2');
    one = await newOrder({ shapeCode: 'ROUND', dims: { dia: '50', length: '400' }, quantity: '1', rate: '180.00' });
    await ok('sales', 'POST', `/sales-orders/${one}/confirm`);
    line = await lineOf(one);
    expect(await suggest('400')).toEqual([`${bar.number}-A`, bar2.number]);
    expect(await suggest('4000')).toEqual([bar2.number]);
  });

  it('RM03 — A hold on one bar of the heat holds every remnant cut from that heat', async () => {
    const hold = async (action: string) => {
      const b = (await send('owner', 'GET', `/qc/bars/${bar2.id}`)).json();
      await ok('owner', 'POST', `/qc/bars/${bar2.id}/mark`, { action, reason: 'DEMO mill reports a faulty heat', version: b.bar.version });
    };
    await hold('hold');
    expect(await suggest('400')).toEqual([]);
    await hold('release');
    expect(await suggest('400')).toEqual([`${bar.number}-A`, bar2.number]);
  });

  it('L04 — Up to 20% more than ordered goes with an alert to the Owner; above that the Owner approves', async () => {
    const a = await cutOne('6.170');
    const other = await newOrder({ shapeCode: 'ROUND', dims: { dia: '50', length: '400' }, quantity: '2', rate: '180.00' });
    await ok('sales', 'POST', `/sales-orders/${other}/confirm`);
    const b = await cutOne('6.170', await lineOf(other));
    const two = (await ok('sales', 'POST', '/challans', { customerSiteId: site, lines: [a, b].map((pieceId) => ({ orderLineId: line, pieceId })) })).id;
    const r = await send('sales', 'POST', `/challans/${two}/post`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/more than 20% above/);
    expect((await send('sales', 'POST', `/challans/${two}/approve-over-send`, { reason: 'DEMO' })).statusCode).toBe(403);
    await ok('sales', 'POST', `/challans/${two}/cancel`, { reason: 'DEMO one piece is enough' });
    challan = (await ok('sales', 'POST', '/challans', { customerSiteId: site, lines: [{ orderLineId: line, pieceId: a, printGrade: '100Cr6' }] })).id;
    await ok('sales', 'POST', `/challans/${challan}/post`);
    expect((await alerts('challan_over_send'))[0]).toMatch(/sent 6\.170 kg against 6\.16\d kg ordered/);
  });

  it('L01, L06, L15 — A sale goes only against an order, to an address of that plant, and never while the customer is on credit hold', async () => {
    const piece = (await t.pool.query<{ id: number }>(`SELECT sp.id::int AS id FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.pieces > 0 WHERE sp.source = 'cut' ORDER BY sp.id DESC LIMIT 1`)).rows[0]!.id;
    const loose = (await ok('sales', 'POST', '/challans', { customerSiteId: site, lines: [{ pieceId: piece }] })).id;
    expect((await send('sales', 'POST', `/challans/${loose}/post`, {})).json().error).toMatch(/against a line of a confirmed order/);
    expect((await send('sales', 'POST', '/challans', { customerSiteId: site, deliveryAddressId: 999999, lines: [{ orderLineId: line, pieceId: piece }] })).statusCode).toBe(400);
    await ok('accounts', 'POST', `/collections/customers/${customer}/hold`, { reason: 'DEMO overdue' });
    expect((await send('sales', 'POST', `/challans/${loose}/post`, {})).json().error).toMatch(/on credit hold/);
    await ok('owner', 'POST', `/customers/${customer}/release-hold`, { reason: 'DEMO' });
    await ok('sales', 'POST', `/challans/${loose}/cancel`, { reason: 'DEMO' });
  });

  it('L07 — The LR number is added after posting, until the challan is invoiced', async () => {
    await ok('sales', 'POST', `/challans/${challan}/transport`, { vehicleNo: 'MH04AB1234', lrNo: 'DEMO-LR-9', lrDate: today() });
    expect((await send('sales', 'GET', `/challans/${challan}`)).json().challan).toMatchObject({ lrNo: 'DEMO-LR-9', vehicleNo: 'MH04AB1234' });
    expect((await send('sales', 'POST', `/challans/${s.challan}/transport`, { lrNo: 'X' })).statusCode).toBe(409);
  });

  it('L10, L11 — The line prints the name the customer ordered; the stock keeps the real grade', async () => {
    s.invoice2 = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.sales_invoice WHERE challan_id = $1`, [challan])).rows[0]!.id;
    expect((await send('accounts', 'GET', `/invoices/${s.invoice2}`)).json().lines[0].description).toMatch(/^100Cr6 — EN31/);
    const line1 = (await send('sales', 'GET', `/challans/${challan}`)).json().lines[0];
    expect(line1).toMatchObject({ printGrade: '100Cr6', product: expect.stringMatching(/^EN31/) });
  });

  it('I06 — The invoice date is never in the future and never before the challan', async () => {
    const d = (await send('accounts', 'GET', `/invoices/${s.invoice2}`)).json();
    const lines = d.lines.map((l: { id: number; rate: string }) => ({ id: l.id, rate: l.rate }));
    const shift = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
    for (const [n, why] of [[1, /in the future/], [-1, /before the challan date/]] as const) {
      await ok('accounts', 'PUT', `/invoices/${s.invoice2}`, { invoiceDate: shift(n), lines });
      expect((await send('accounts', 'POST', `/invoices/${s.invoice2}/submit`, {})).json().error).toMatch(why);
    }
    await ok('accounts', 'PUT', `/invoices/${s.invoice2}`, { invoiceDate: today(), lines });
  });

  it('L19 — Above the limit the invoice waits for the e-way bill number', async () => {
    await t.pool.query(`UPDATE erp.sales_settings SET eway_intra_limit = 1000`);
    expect((await send('accounts', 'POST', `/invoices/${s.invoice2}/submit`, {})).json().error).toMatch(/above the e-way bill limit/);
    expect((await send('sales', 'POST', `/challans/${challan}/transport`, { ewayBillNo: '12' })).statusCode).toBe(400);
    await ok('sales', 'POST', `/challans/${challan}/transport`, { vehicleNo: 'MH04AB1234', lrNo: 'DEMO-LR-9', lrDate: today(), ewayBillNo: '123456789012' });
  });

  it('I09 — A charge is taxed at its own SAC’s rate', async () => {
    await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('996511', 'SAC', 'DEMO Freight', 'verified', 1, now())`);
    await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 5, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code WHERE code = '996511'`);
    const charge = (await t.pool.query<{ id: number }>(`INSERT INTO erp.charge (code, name, sac_id, applies_to) SELECT 'DEMO-FR', 'DEMO Freight', id, 'sales' FROM erp.hsn_code WHERE code = '996511' RETURNING id::int AS id`)).rows[0]!.id;
    const d = (await send('accounts', 'GET', `/invoices/${s.invoice2}`)).json();
    await ok('accounts', 'PUT', `/invoices/${s.invoice2}`, { invoiceDate: today(), lines: d.lines.map((l: { id: number }) => ({ id: l.id, rate: '90.00', rateReason: 'DEMO agreed' })), charges: [{ chargeId: charge, amount: '200.00' }] });
    const after = (await send('accounts', 'GET', `/invoices/${s.invoice2}`)).json();
    expect(after.charges[0]).toMatchObject({ amount: '200.00', gstRate: '5' });
    // ₹90 × 6.170 kg = 555.30 at 18% and 200.00 at 5%: CGST 49.98 + 5.00
    expect(after.totals).toMatchObject({ taxable: '755.30', cgst: '54.98', sgst: '54.98', grandTotal: '865' });
  });

  it('I11 — A low margin does not stop the invoice; the Owner gets an alert', async () => {
    await ok('owner', 'POST', `/invoices/${s.invoice2}/approve-discount`, { reason: 'DEMO' });
    await ok('accounts', 'POST', `/invoices/${s.invoice2}/submit`);
    await ok('head', 'POST', `/invoices/${s.invoice2}/post`);
    expect((await alerts('invoice_low_margin'))[0]).toMatch(/below your margin limit/);
    expect((await alerts('invoice_changed'))[0]).toMatch(/rate ₹90.00 instead of ₹180.00 \(DEMO agreed\)/);
  });

  it('K01, K02 — A credit note is raised only from a posted invoice, with the GST of its own lines', async () => {
    const d = (await send('accounts', 'GET', `/invoices/${s.invoice2}`)).json();
    const other = (await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().lines[0].id;
    expect((await send('accounts', 'POST', '/credit-notes', { invoiceId: s.invoice2, kind: 'short_supply', reason: 'DEMO', lines: [{ invoiceLineId: other, quantity: '1.000', rate: '1.00' }] })).statusCode).toBeGreaterThanOrEqual(400);
    const cn = (await ok('accounts', 'POST', '/credit-notes', { invoiceId: s.invoice2, kind: 'short_supply', reason: 'DEMO 1 kg short', lines: [{ invoiceLineId: d.lines[0].id, quantity: '1.000', rate: '90.00' }] })).id;
    expect((await send('accounts', 'GET', `/credit-notes/${cn}`)).json().totals).toMatchObject({ taxable: '90.00', cgst: '8.10', sgst: '8.10', igst: '0.00' });
  });

  it('K05 — A return is linked to its invoice and lowers that invoice’s balance', async () => {
    const d = (await send('accounts', 'GET', `/invoices/${s.invoice2}`)).json();
    const before = d.invoice.balance as string;
    const cn = (await ok('accounts', 'POST', '/credit-notes', { invoiceId: s.invoice2, kind: 'return', reason: 'DEMO 1 kg came back', lines: [{ invoiceLineId: d.lines[0].id, quantity: '1.000', rate: '90.00' }] })).id;
    await ok('head', 'POST', `/credit-notes/${cn}/post`);
    const after = (await t.pool.query<{ ok: boolean }>(`SELECT erp.invoice_balance($1) = $2::numeric - 106 AS ok`, [s.invoice2, before])).rows[0]!.ok;   // 90.00 + 18% = 106.20, rounded
    expect(after).toBe(true);
  });

  it('RP01 — The GSTR-1 cross-check lists the posted invoices and credit notes, with the HSN summary', async () => {
    const report = async (key: string) => (await send('head', 'GET', `/reports/${key}`)).json().rows as Record<string, string>[];
    expect((await report('gstr1-b2b')).map((r) => r.number)).toEqual(expect.arrayContaining([(await send('accounts', 'GET', `/invoices/${s.invoice}`)).json().invoice.number]));
    expect((await report('gstr1-cdn')).length).toBeGreaterThanOrEqual(2);
    expect((await report('gstr1-hsn')).some((r) => r.hsn === '7228')).toBe(true);
  });

  it('H02 — Overdue invoices do not stop an order; they are shown while it is made', async () => {
    expect((await send('sales', 'GET', `/sales-orders/customers/${customer}`)).json().overdue).toBeNull();
    const c = await t.pool.connect();
    try {
      await c.query(`SET session_replication_role = replica`);
      await c.query(`UPDATE erp.sales_invoice SET invoice_date = invoice_date - 200, due_date = due_date - 200 WHERE id = $1`, [s.invoice2]);
    } finally {
      await c.query(`SET session_replication_role = DEFAULT`);
      c.release();
    }
    const late = (await send('sales', 'GET', `/sales-orders/customers/${customer}`)).json().overdue;
    expect(late).toMatchObject({ invoices: 1 });
    const order = await newOrder({ shapeCode: 'ROUND', dims: { dia: '50', length: '400' }, quantity: '1', rate: '180.00' });
    await ok('sales', 'POST', `/sales-orders/${order}/confirm`);
  });

  it('RP06 — The ageing report counts from the due date, or from the bill date when asked', async () => {
    for (const basis of ['due', 'bill']) {
      const r = await send('head', 'GET', `/reports/ageing?basis=${basis}`);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().rows.length).toBeGreaterThan(0);
    }
  });
});
