// Phase 4c — the money rules one by one: matching money to invoices, TDS kept back by a customer, a receipt under the wrong
// customer, grace days, the statement, part payments, closing a month and sending an invoice. Every test names its rule.
// Demo data only: the invoices and bills are written straight into the tables, because only their figures matter here.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadVoucher, voucherXml, type Queued } from '../src/tally/voucherXml.js';
import { customerBody, gstin, plant } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const c: Record<'A' | 'B', { id: number; site: number }> = { A: { id: 0, site: 0 }, B: { id: 0, site: 0 } };
let vendor = 0;
const q = async <T>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];
const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
async function ok(who: string, method: 'POST' | 'PUT', url: string, payload: unknown = {}) {
  const r = await send(who, method, url, payload);
  expect(r.statusCode, `${url}: ${r.body}`).toBeLessThan(300);
  return r.json();
}
const get = async (who: string, url: string) => {
  const r = await send(who, 'GET', url);
  expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
  return r.json();
};
async function no(who: string, url: string, payload: unknown, why: RegExp, code = 409) {
  const r = await send(who, 'POST', url, payload);
  expect(r.statusCode, r.body).toBe(code);
  expect(r.body).toMatch(why);
}
const on = (days = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(t.clock.now().getTime() - days * 864e5));
const lastMonth = () => new Date(Date.parse(`${on().slice(0, 7)}-01T00:00:00Z`) - 864e5).toISOString().slice(0, 10);

/** Rows written without their guards and foreign keys. */
async function raw(sql: string, p: unknown[] = []): Promise<void> {
  const db = await t.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SET LOCAL session_replication_role = replica`);
    await db.query(sql, p);
    await db.query('COMMIT');
  } finally {
    db.release();
  }
}
/** A posted invoice of one kg at the rate, plus 18% GST. */
async function invoice(who: 'A' | 'B', number: string, rate: string, dueDaysAgo: number, status = 'posted'): Promise<number> {
  await raw(`WITH i AS (INSERT INTO erp.sales_invoice (company_id, challan_id, number, invoice_date, due_date, status, customer_site_id, inter_state, created_by, posted_at)
               VALUES (1, (SELECT -1 - count(*) FROM erp.sales_invoice), $1, $2::date - 30, $2, $3, $4, false, 1, CASE WHEN $3 = 'posted' THEN now() END) RETURNING id)
             INSERT INTO erp.sales_invoice_line (invoice_id, line_no, description, hsn_id, unit, quantity, weight_kg, rate_basis, rate) SELECT i.id, 1, 'DEMO bar', h.id, 'kg', 1, 1, 'per_kg', $5 FROM i, erp.hsn_code h`,
    [number, on(dueDaysAgo), status, c[who].site, rate]);
  return (await q<{ id: number }>(`SELECT id::int AS id FROM erp.sales_invoice WHERE number = $1`, [number]))[0]!.id;
}
const owed = async (id: number) => (await q<{ b: string }>(`SELECT erp.invoice_balance($1)::text AS b`, [id]))[0]!.b;
const receipt = (who: 'A' | 'B', amount: string, more: Record<string, unknown> = {}) =>
  ok('accounts', 'POST', '/receipts', { customerId: c[who].id, receiptDate: on(), amount, mode: 'neft', ...more });
const inv: Record<string, number> = {};

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['accounts', 'accounts'], ['head', 'accounts_head'], ['stores', 'stores_dispatch']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await q(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await q(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  for (const [k, name, pan] of [['A', 'DEMO Pune Tools', 'AAPCP9001K'], ['B', 'DEMO Pune Precision', 'AAPCP9002L']] as const) {
    const r = await send('owner', 'POST', '/customers', customerBody(name, gstin('27', pan), [plant(`${name} — Main`, { creditLimit: '500000' })]));
    expect(r.statusCode, r.body).toBe(201);
    c[k] = (await q<{ id: number; site: number }>(`SELECT s.customer_id::int AS id, s.id::int AS site FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE c.legal_name = $1`, [name]))[0]!;
  }
  vendor = (await q<{ id: number }>(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Mumbai Alloys', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $1, 'AAKCM9106F', '27', 45) RETURNING id::int AS id`, [gstin('27', 'AAKCM9106F')]))[0]!.id;
  inv.f1 = await invoice('A', 'DEMO/1', '1000.00', 40);   // ₹1,180, the oldest
  inv.f2 = await invoice('A', 'DEMO/2', '2000.00', 20);   // ₹2,360
  inv.f3 = await invoice('A', 'DEMO/3', '300.00', 5);     // ₹354
  inv.b1 = await invoice('B', 'DEMO/4', '100.00', 5);     // ₹118
}, 60_000);
afterAll(() => t?.close());

describe('Money from customers', () => {
  it('M08 — An amount equal to a group of open invoices pays exactly that group, though an older one stays open', async () => {
    const r = await receipt('A', '2714.00', { utr: 'DEMOUTR100' });
    expect(r.number).toMatch(/^RCT\/\d\d-\d\d\/\d{4}$/);   // M05
    expect([await owed(inv.f1!), await owed(inv.f2!), await owed(inv.f3!)]).toEqual(['1180.00', '0.00', '0.00']);
  });
  it('M08 — Otherwise the oldest due is filled first; the person may choose the invoices; none gets more than it owes', async () => {
    inv.f5 = await invoice('A', 'DEMO/5', '500.00', 1);   // ₹590
    await receipt('A', '500.00', { allocations: [{ invoiceId: inv.f5, amount: '500.00' }] });
    expect([await owed(inv.f1!), await owed(inv.f5!)]).toEqual(['1180.00', '90.00']);
    await no('accounts', '/receipts', { customerId: c.A.id, receiptDate: on(), amount: '500.00', mode: 'neft', allocations: [{ invoiceId: inv.f5, amount: '90.01' }] }, /owes only ₹90.00/);
    await receipt('A', '500.00');
    expect(await owed(inv.f1!)).toBe('680.00');
  });
  it('M11 — TDS kept back by the customer needs its section, settles the invoice with the money, and waits until it is in Form 26AS', async () => {
    await no('accounts', '/receipts', { customerId: c.A.id, receiptDate: on(), amount: '679.00', tdsAmount: '1.00', mode: 'neft' }, /TDS section/, 400);
    const r = await receipt('A', '679.00', { tdsAmount: '1.00', tdsSection: '194Q' });
    expect(await owed(inv.f1!)).toBe('0.00');
    expect((await get('accounts', '/receipts?status=tds_waiting')).receipts.map((x: { id: number }) => x.id)).toEqual([r.id]);
    await ok('accounts', 'POST', `/receipts/${r.id}/tds-seen`);
    expect((await get('accounts', '/receipts?status=tds_waiting')).receipts).toEqual([]);
    expect((await get('accounts', `/receipts/${r.id}`)).receipt).toMatchObject({ tdsSection: '194Q', tdsSeenOn: on() });
    await no('accounts', `/receipts/${r.id}/tds-seen`, {}, /No TDS/);
  });
  it('M16 — The same UTR or cheque number is refused even under a different customer', async () => {
    await no('accounts', '/receipts', { customerId: c.B.id, receiptDate: on(), amount: '10.00', mode: 'neft', utr: 'demoutr100' }, /already/i);
    await receipt('A', '1.00', { mode: 'cheque', chequeNo: '654321', bank: 'DEMO SBI', chequeDate: on() });
    await no('accounts', '/receipts', { customerId: c.B.id, receiptDate: on(), amount: '1.00', mode: 'cheque', chequeNo: '654321', bank: 'DEMO SBI', chequeDate: on() }, /already/i);
  });
  it('M17 — A receipt under the wrong customer is moved in one step with its reason: same number, and both statements show it', async () => {
    const r = await receipt('A', '100.00', { utr: 'DEMOUTR101' });
    await no('accounts', `/receipts/${r.id}/move`, { customerId: c.B.id }, /reason/, 400);
    await no('accounts', `/receipts/${r.id}/move`, { customerId: c.A.id, reason: 'DEMO' }, /another customer/);
    await ok('accounts', 'POST', `/receipts/${r.id}/move`, { customerId: c.B.id, reason: 'DEMO wrong party selected' });
    const moved = await get('accounts', `/receipts/${r.id}`);
    expect(moved.receipt).toMatchObject({ number: r.number, customerId: c.B.id });
    expect(moved.moves).toMatchObject([{ from: 'DEMO Pune Tools', reason: 'DEMO wrong party selected', by: 'DEMO accounts' }]);
    expect(await owed(inv.b1!)).toBe('18.00');
    const a = (await statement('A')).filter((x) => x[2] === r.number);
    expect(a.map((x) => [x[1], x[3], x[4]])).toEqual([['Receipt', '', '100.00'], ['Removed (not this customer’s)', '100.00', '']]);
    expect((await statement('B')).filter((x) => x[2] === r.number)).toHaveLength(1);
    await expect(q(`DELETE FROM erp.receipt_move`)).rejects.toThrow(/never changes/);
  });
  it('M08, M10 — Money on account is applied to the customer’s next invoice by itself when that is posted; an advance for another order is not', async () => {
    const free = (await q<{ f: string }>(`SELECT coalesce(sum(erp.receipt_unallocated(id)), 0)::numeric(14,2)::text AS f FROM erp.receipt WHERE customer_id = $1 AND status = 'posted'`, [c.B.id]))[0]!.f;
    expect(free).toBe('0.00');
    await receipt('B', '218.00');                          // ₹18 on DEMO/4, ₹200 on account
    inv.b2 = await invoice('B', 'DEMO/6', '100.00', 0, 'submitted');
    await raw(`INSERT INTO erp.receipt (company_id, number, customer_id, receipt_date, amount, mode, advance_order_id, created_by) VALUES (1, 'RCT/X', $1, $2, 50, 'cash', -5, 1)`, [c.B.id, on()]);
    // The posting itself is proved in dispatch.test.ts (M10); here only the trigger runs on an invoice without its challan.
    await q(`ALTER TABLE erp.sales_invoice ENABLE ALWAYS TRIGGER invoice_takes_advances`);
    const db = await t.pool.connect();
    await db.query(`BEGIN; SELECT set_config('erp.user_id', '${users.accounts!.id}', true); SET LOCAL session_replication_role = replica; UPDATE erp.sales_invoice SET status = 'posted', posted_at = now() WHERE id = ${inv.b2}; COMMIT`);
    db.release();
    await q(`ALTER TABLE erp.sales_invoice ENABLE TRIGGER invoice_takes_advances`);
    expect(await owed(inv.b2)).toBe('0.00');
    expect((await q<{ f: string }>(`SELECT erp.receipt_unallocated(id)::text AS f FROM erp.receipt WHERE customer_id = $1 AND status = 'posted' ORDER BY id DESC LIMIT 2`, [c.B.id])).map((x) => x.f)).toEqual(['50.00', '82.00']);
  });
});

/** The Excel statement's rows, as text. */
async function statement(who: 'A' | 'B', period = ''): Promise<string[][]> {
  const r = await send('accounts', 'GET', `/customers/${c[who].id}/statement.xlsx${period}`);
  expect(r.statusCode).toBe(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(r.rawPayload as unknown as ArrayBuffer);
  const rows: string[][] = [];
  book.worksheets[0]!.eachRow((row, n) => {
    if (n > 1) rows.push([1, 2, 3, 4, 5, 6].map((i) => row.getCell(i).text));
  });
  return rows;
}

describe('What customers owe', () => {
  it('U04 — The statement is a full ledger of any period, in PDF or Excel: opening balance, invoices, receipts and TDS', async () => {
    const all = await statement('A');
    expect(all.map((r) => r[1])).toEqual(expect.arrayContaining(['Invoice', 'Receipt', 'TDS 194Q']));
    const now = await statement('A', `?from=${on()}`);
    expect(now[0]!.slice(1)).toEqual(['Opening balance', '', '', '', '4484.00']);   // 1180 + 2360 + 354 + 590
    expect(now.at(-1)![5]).toBe(all.at(-1)![5]);
    expect((await send('accounts', 'GET', `/customers/${c.A.id}/statement.pdf?from=${on(60)}&to=${on()}`)).headers['content-type']).toBe('application/pdf');
    expect((await send('accounts', 'GET', `/customers/${c.A.id}/statement.pdf?from=${on()}&to=${on(5)}`)).statusCode).toBe(400);
  });
  it('U01 — One figure everywhere: posted invoices − credit notes − receipts − TDS; a draft never counts', async () => {
    await invoice('A', 'DEMO/7', '900.00', 0, 'draft');
    const due = (await get('accounts', `/receivables?customerId=${c.A.id}`)).customers[0].total;
    const free = (await q<{ f: string }>(`SELECT sum(erp.receipt_unallocated(id))::text AS f FROM erp.receipt WHERE customer_id = $1`, [c.A.id]))[0]!.f;
    expect((await q<{ ok: boolean }>(`SELECT $1::numeric - $2::numeric = $3::numeric AS ok`, [due, free, (await statement('A')).at(-1)![5]]))[0]!.ok).toBe(true);
  });
  it('U03 — One grace setting per customer, with a default for everyone', async () => {
    const id = await invoice('A', 'DEMO/8', '700.00', 5);
    const late = async () => (await get('accounts', `/receivables?customerId=${c.A.id}`)).invoices.find((x: { id: number }) => x.id === id).daysOverdue as number;
    expect(await late()).toBe(5);
    expect((await send('accounts', 'PUT', `/customers/${c.A.id}/grace-days`, { graceDays: '3' })).statusCode).toBe(403);
    expect((await send('head', 'PUT', `/customers/${c.A.id}/grace-days`, { graceDays: '61' })).statusCode).toBe(400);
    await ok('head', 'PUT', `/customers/${c.A.id}/grace-days`, { graceDays: '3' });
    expect(await late()).toBe(2);
    await ok('head', 'PUT', `/customers/${c.A.id}/grace-days`, { graceDays: '' });
    expect(await late()).toBe(5);
  });
});

describe('Vendor payments, closing a month, sending an invoice', () => {
  it('W06 — Part payments are fine; the same bill, amount and day twice gives a warning', async () => {
    await raw(`INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by) VALUES (1, $1, 'T9', $2, 'LR9', 3000, 0, 'posted', 'not_needed', 1)`, [vendor, on()]);
    const bill = (await q<{ id: number }>(`SELECT id::int AS id FROM erp.transporter_bill`))[0]!.id;
    const pay = (amount: string) => ok('accounts', 'POST', '/payments', { vendorId: vendor, paymentDate: on(), amount, mode: 'cash', bills: [{ transporterBillId: bill, amount }] });
    expect((await pay('1000.00')).warning).toBeNull();
    expect((await pay('500.00')).warning).toBeNull();
    expect((await pay('1000.00')).warning).toMatch(/same amount was already entered for the same bill/);
  });
  it('W12, W14, W15 — A transporter’s bill is payable like any other, and owes less only when the payment is marked paid, never when it is approved', async () => {
    await raw(`INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by) VALUES (1, $1, 'T20', $2, 'LR20', 900, 0, 'posted', 'not_needed', 1)`, [vendor, on()]);
    const bill = (await q<{ id: number }>(`SELECT id::int AS id FROM erp.transporter_bill WHERE bill_no = 'T20'`))[0]!.id;
    const due = async () => (await get('accounts', '/payments/due')).bills.find((b: { kind: string; id: number }) => b.kind === 'transporter' && b.id === bill);
    const pay = (amount: string) => ok('accounts', 'POST', '/payments', { vendorId: vendor, paymentDate: on(), amount, mode: 'cash', bills: [{ transporterBillId: bill, amount }] });
    const first = await pay('600.00');
    await ok('owner', 'POST', `/payments/${first.id}/approve`);
    expect(await due()).toMatchObject({ balance: '900.00', planned: true });
    const second = await pay('400.00');
    await no('owner', `/payments/${second.id}/approve`, {}, /counting what is already approved/);
    await ok('accounts', 'POST', `/payments/${first.id}/paid`);
    expect((await due()).balance).toBe('300.00');
  });

  it('W11 — Anyone who enters bills may keep one bill back from payment; only the Accounts head or an Owner releases it', async () => {
    const bill = (await q<{ id: number }>(`SELECT id::int AS id FROM erp.transporter_bill WHERE bill_no = 'T20'`))[0]!.id;
    const url = `/payments/due/transporter/${bill}`;
    await no('accounts', `${url}/hold`, {}, /./, 400);
    await ok('accounts', 'POST', `${url}/hold`, { reason: 'DEMO one bundle was short' });
    await no('accounts', `${url}/hold`, { reason: 'DEMO again' }, /already kept back/);
    const p = await ok('accounts', 'POST', '/payments', { vendorId: vendor, paymentDate: on(), amount: '300.00', mode: 'cash', bills: [{ transporterBillId: bill, amount: '300.00' }] });
    await no('owner', `/payments/${p.id}/approve`, {}, /kept back from payment: DEMO one bundle was short/);
    expect((await send('accounts', 'POST', `${url}/release`, { reason: 'DEMO' })).statusCode).toBe(403);
    await ok('head', 'POST', `${url}/release`, { reason: 'DEMO credit received' });
    await ok('owner', 'POST', `/payments/${p.id}/approve`);
  });

  it('A05, M03, I06 — The Accounts head closes a month that is over: nothing is entered or posted with a date in it; only an Owner opens it again', async () => {
    const month = lastMonth().slice(0, 7);
    expect((await send('accounts', 'POST', '/month-close', { month })).statusCode).toBe(403);
    await no('head', '/month-close', { month: on().slice(0, 7) }, /month that is over/);
    const { id } = await ok('head', 'POST', '/month-close', { month });
    await no('head', '/month-close', { month }, /already closed/);
    expect((await get('accounts', '/month-close')).months[0]).toMatchObject({ month, closedBy: 'DEMO head' });
    await no('accounts', '/receipts', { customerId: c.A.id, receiptDate: lastMonth(), amount: '5.00', mode: 'cash' }, /is closed in accounts/);
    await raw(`INSERT INTO erp.purchase_bill (company_id, kind, vendor_id, number, document_number_id, vendor_invoice_no, invoice_date, bill_date, due_date, status, supply_state, inter_state, created_by, submitted_by, submitted_at, posted_by, posted_at)
               VALUES (1, 'material', $1, 'PV/T/9', 0, 'V9', $2, $2, $2, 'posted', '27', false, 1, 1, now(), 2, now())`, [vendor, lastMonth()]);
    await expect(q(`UPDATE erp.purchase_bill SET status = 'cancelled' WHERE number = 'PV/T/9'`)).rejects.toThrow(/is closed in accounts/);
    await expect(q(`INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, created_by) VALUES (1, $1, 'T12', $2, 'LR12', 10, 0, 1)`, [vendor, lastMonth()])).rejects.toThrow(/is closed in accounts/);
    await receipt('A', '5.00', { mode: 'cash' });   // today is still open
    expect((await send('head', 'POST', `/month-close/${id}/reopen`, { reason: 'DEMO' })).statusCode).toBe(403);
    await ok('owner', 'POST', `/month-close/${id}/reopen`, { reason: 'DEMO a late bank entry' });
    await receipt('A', '5.00', { receiptDate: lastMonth(), mode: 'cash' });
  });
  it('I23 — Sending a posted invoice is noted: how, to whom, by whom and when; a draft is not sent', async () => {
    await ok('accounts', 'POST', `/invoices/${inv.b1}/sent`, { via: 'whatsapp', to: 'DEMO Mr Rao' });
    await expect(q(`UPDATE erp.invoice_sent SET sent_to = 'x'`)).rejects.toThrow(/never changes/);
    expect(await q(`SELECT s.via, s.sent_to AS "to", u.full_name AS who FROM erp.invoice_sent s JOIN erp.app_user u ON u.id = s.sent_by`)).toEqual([{ via: 'whatsapp', to: 'DEMO Mr Rao', who: 'DEMO accounts' }]);
    const draft = (await q<{ id: number }>(`SELECT id::int AS id FROM erp.sales_invoice WHERE status = 'draft'`))[0]!.id;
    await no('accounts', `/invoices/${draft}/sent`, { via: 'email', to: 'x@example.test' }, /Only a posted invoice/);
  });

  // ---------- What Tally is told (TL02, TL07–TL10) ----------
  const voucher = async (source: string, id: number) => {
    const row = (await q<Queued & { status: string }>(`SELECT company_id, source_type, source_id::int AS source_id, change_no, voucher_number, voucher_date::text AS voucher_date, status FROM erp.tally_voucher
       WHERE source_type = $1 AND source_id = $2 ORDER BY change_no DESC LIMIT 1`, [source, id]))[0]!;
    const out = await loadVoucher(t.pool, row);
    if ('problems' in out) throw new Error(out.problems.join(' '));
    return { ...row, data: out.data, xml: voucherXml('DEMO Books', out.data) };
  };
  /** The connector takes the waiting voucher and Tally accepts it. */
  const taken = async (source: string, id: number) => {
    await q(`UPDATE erp.tally_voucher SET status = 'claimed', claimed_at = now() WHERE source_type = $1 AND source_id = $2 AND status = 'pending'`, [source, id]);
    await q(`UPDATE erp.tally_voucher SET status = 'sent', sent_at = now(), sent_mode = 'test' WHERE source_type = $1 AND source_id = $2 AND status = 'claimed'`, [source, id]);
  };

  it('TL10, J01 — A receipt goes to Tally split over every invoice it settles, the rest on account', async () => {
    await q(`INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO A Debtor', 'Sundry Debtors'), (1, 'DEMO B Debtor', 'Sundry Debtors'), (1, 'DEMO Bank', 'Bank Accounts'), (1, 'DEMO Cash', 'Cash-in-hand'),
       (1, 'DEMO Transport', 'Sundry Creditors'), (1, 'DEMO Freight', 'Direct Expenses'), (1, 'DEMO In IGST', 'Duties & Taxes'), (1, 'DEMO In CGST', 'Duties & Taxes'), (1, 'DEMO In SGST', 'Duties & Taxes')`);
    const led = async (n: string) => (await q<{ id: number }>(`SELECT id::int AS id FROM erp.tally_ledger WHERE name = $1`, [n]))[0]!.id;
    await q(`INSERT INTO erp.customer_ledger (company_id, customer_id, ledger_id) VALUES (1, $1, $2), (1, $3, $4)`, [c.A.id, await led('DEMO A Debtor'), c.B.id, await led('DEMO B Debtor')]);
    await q(`INSERT INTO erp.vendor_ledger (company_id, vendor_id, ledger_id) VALUES (1, $1, $2)`, [vendor, await led('DEMO Transport')]);
    await q(`UPDATE erp.tally_connection SET bank_ledger_id = $1, cash_ledger_id = $2`, [await led('DEMO Bank'), await led('DEMO Cash')]);
    await q(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id, confirmed_by, confirmed_at) VALUES (1, 'FREIGHT_INWARD', $1, 1, now()), (1, 'IGST_INPUT', $2, 1, now()), (1, 'CGST_INPUT', $3, 1, now()), (1, 'SGST_INPUT', $4, 1, now())`,
      [await led('DEMO Freight'), await led('DEMO In IGST'), await led('DEMO In CGST'), await led('DEMO In SGST')]);
    const [x, y] = [await invoice('A', 'DEMO/T1', '100.00', 400), await invoice('A', 'DEMO/T2', '200.00', 399)];
    const r = await receipt('A', '400.00', { utr: 'DEMOTALLY1', allocations: [{ invoiceId: x, amount: '118.00' }, { invoiceId: y, amount: '236.00' }] });
    inv.tallyReceipt = r.id;
    expect((await voucher('receipt', r.id)).data.entries[0]!.bills).toEqual([
      { name: 'DEMO/T1', type: 'Agst Ref', paise: 11800n }, { name: 'DEMO/T2', type: 'Agst Ref', paise: 23600n }, { name: r.number, type: 'On Account', paise: 4600n }]);
  });

  it('TL07 — A receipt Tally already has, moved to its real customer, goes again as one alteration of the same voucher; one still waiting does not', async () => {
    const id = inv.tallyReceipt!;
    const count = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM erp.tally_voucher WHERE source_type = 'receipt' AND source_id = $1`, [id]))[0]!.n;
    await ok('accounts', 'POST', `/receipts/${id}/move`, { customerId: c.B.id, reason: 'DEMO wrong party' });
    expect(await count()).toBe(1);
    await taken('receipt', id);
    await ok('accounts', 'POST', `/receipts/${id}/move`, { customerId: c.A.id, reason: 'DEMO it was theirs after all' });
    expect(await count()).toBe(2);
    const v = await voucher('receipt', id);
    expect(v).toMatchObject({ change_no: 1, status: 'pending' });
    expect(v.xml).toContain(`TAGNAME="Voucher Number" TAGVALUE="${v.voucher_number}" VCHTYPE="Receipt" ACTION="Alter"`);
    expect(v.xml).toContain('<LEDGERNAME>DEMO A Debtor</LEDGERNAME>');
  });

  it('TL08 — A cancelled receipt is cancelled in Tally; a bounced cheque is turned round by a journal against the same invoices', async () => {
    await ok('accounts', 'POST', `/receipts/${inv.tallyReceipt}/cancel`, { reason: 'DEMO entered twice' });
    expect((await voucher('receipt_cancel', inv.tallyReceipt!)).xml).toContain('VCHTYPE="Receipt" ACTION="Cancel"');
    const x = await invoice('A', 'DEMO/T3', '300.00', 500);
    const r = await receipt('A', '354.00', { mode: 'cheque', utr: undefined, bank: 'DEMO Bank', chequeNo: '778899', chequeDate: on(), allocations: [{ invoiceId: x, amount: '354.00' }] });
    await ok('accounts', 'POST', `/receipts/${r.id}/bounce`, { reason: 'DEMO funds insufficient' });
    const v = await voucher('receipt_cancel', r.id);
    expect(v.data).toMatchObject({ type: 'Journal', number: `${r.number}-BOUNCED` });
    expect(v.data.entries[0]).toMatchObject({ side: 'Dr', bills: [{ name: 'DEMO/T3', type: 'Agst Ref', paise: 35400n }] });
  });

  it('TL02, J02 — A transporter’s bill goes to Tally once it is payable, the payment names it, and cancelling it cancels it there', async () => {
    await raw(`INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by) VALUES (1, $1, 'T10', $2, 'LR10', 1000.10, 5, 'posted', 'pending', 1)`, [vendor, on()]);
    const id = (await q<{ id: number }>(`SELECT id::int AS id FROM erp.transporter_bill WHERE bill_no = 'T10'`))[0]!.id;
    const queued = async () => (await q<{ source_type: string }>(`SELECT source_type FROM erp.tally_voucher WHERE source_type LIKE 'transporter%' AND source_id = $1 ORDER BY id`, [id])).map((r) => r.source_type);
    expect(await queued()).toEqual([]);
    await ok('owner', 'POST', `/transporter-bills/${id}/approve`);
    expect(await queued()).toEqual(['transporter_bill']);
    const v = await voucher('transporter_bill', id);
    expect(v.data.entries[0]).toMatchObject({ ledger: 'DEMO Transport', side: 'Cr', paise: 105011n });   // 1000.10 + 5% = 1050.11, as it is owed
    expect(v.data.entries[1]).toMatchObject({ ledger: 'DEMO Freight', side: 'Dr', paise: 100010n });
    const pay = await ok('accounts', 'POST', '/payments', { vendorId: vendor, paymentDate: on(), amount: '50.00', mode: 'cash', bills: [{ transporterBillId: id, amount: '50.00' }] });
    await ok('owner', 'POST', `/payments/${pay.id}/approve`);
    await ok('accounts', 'POST', `/payments/${pay.id}/paid`);
    expect((await voucher('vendor_payment', pay.id)).data.entries[0]!.bills).toEqual([{ name: `TB-${id}`, type: 'Agst Ref', paise: 5000n }]);
    await raw(`INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by) VALUES (1, $1, 'T11', $2, 'LR11', 10, 0, 'posted', 'pending', 1)`, [vendor, on()]);
    const other = (await q<{ id: number }>(`SELECT id::int AS id FROM erp.transporter_bill WHERE bill_no = 'T11'`))[0]!.id;
    await ok('owner', 'POST', `/transporter-bills/${other}/approve`);
    await ok('head', 'POST', `/transporter-bills/${other}/cancel`, { reason: 'DEMO' });
    expect((await voucher('transporter_bill_cancel', other)).xml).toContain('VCHTYPE="Purchase" ACTION="Cancel"');
  });
});
