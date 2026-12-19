// Phases 4c, 5 and 6 — the last modules as the screens use them: the week's payment plan and TDS, the e-invoice number,
// scrap sales, the customer's own material, branch transfers, plate nesting, GSTR-2B, customer 360 and the all-data file.
// Every test names the rule it proves. Demo data only.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { layOut, usedPercent } from '../src/sales/nestLayout.js';
import { customerBody, gstin, plant } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const s: Record<string, number> = {};
const q = async <T>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];
const id = async (sql: string, p: unknown[] = []) => (await q<{ id: number }>(sql, p))[0]!.id;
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
  expect(r.json().error).toMatch(why);
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['sales', 'sales'], ['stores', 'stores_dispatch'], ['accounts', 'accounts'], ['head', 'accounts_head'], ['purchase', 'purchase']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  const c = await t.pool.connect();
  try {
    await c.query(`SET search_path = erp, public`);
    await c.query(`INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now()), ('998873', 'SAC', 'DEMO Cutting', 'verified', 1, now())`);
    await c.query(`INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM hsn_code`);
    await c.query(`INSERT INTO charge (code, name, sac_id, applies_to) SELECT 'DEMO-CUT', 'DEMO Cutting', id, 'sales' FROM hsn_code WHERE kind = 'SAC'`);
    await c.query(`INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Die steel')`);
    await c.query(`INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228'`);
    await c.query(`INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product`);
    await c.query(`INSERT INTO product (grade_id, shape_code, thickness_mm, hsn_id, nesting) SELECT g.id, 'PLATE', 20, h.id, true FROM grade g, hsn_code h WHERE g.code = 'D2' AND h.code = '7228'`);
    await c.query(`UPDATE shape SET min_usable_mm = 100, min_usable_width_mm = 50 WHERE code = 'PLATE'`);
    await c.query(`INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse')`);
    // Two bars and a plate as opening stock.
    await c.query(`INSERT INTO opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO', $1)`, [users.stores!.id]);
    await c.query(`INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, width_mm, weight_kg, location, rack_id)
      SELECT b.id, x.n, p.id, 1, 1000, x.w, x.kg, 'main', r.id FROM opening_stock_batch b, rack r, (VALUES (1, 'ROUND', NULL, 15.413), (2, 'ROUND', NULL, 15.413), (3, 'PLATE', 500, 78.500)) x(n, s, w, kg) JOIN product p ON p.shape_code = x.s`);
    await c.query(`SELECT set_config('erp.opening_approve', (SELECT id::text FROM opening_stock_batch), false)`);
    await c.query(`UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now()`);
    await c.query(`SELECT opening_write_stock(id, created_by, current_date) FROM opening_stock_batch`);
    await c.query(`SELECT set_config('erp.opening_approve', '', false)`);
    await c.query(`INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Mumbai Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], $1, 'AAKCM9106F', '27', 45)`, [gstin('27', 'AAKCM9106F')]);
    await c.query(`INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO Western Transport', ARRAY[list_entry_id('vendor_type', 'Transporter')], $1, 'AAPPT9001K', '27')`, [gstin('27', 'AAPPT9001K')]);
    // Only the bills' figures matter here: ₹49 lakh, then ₹10 lakh, which crosses ₹50 lakh of purchases in the year.
    await c.query(`BEGIN; SET LOCAL session_replication_role = replica`);
    await c.query(`INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, is_default, status, requested_by, decided_by, decided_at) SELECT id, legal_name, '00110022' || id, 'HDFC0000001', 'DEMO Bank', 'DEMO Fort', true, 'approved', $1, $2, now() FROM vendor`, [users.purchase!.id, users.owner!.id]);
    await c.query(`INSERT INTO purchase_bill (company_id, kind, vendor_id, number, document_number_id, vendor_invoice_no, invoice_date, bill_date, due_date, status, supply_state, inter_state, created_by, submitted_by, submitted_at, posted_by, posted_at)
      SELECT 1, 'material', (SELECT id FROM vendor WHERE pan = 'AAKCM9106F'), 'PV/T/' || n, 0, 'V' || n, erp.today_ist(), erp.today_ist(), erp.today_ist() + 30, 'posted', '27', false, 1, 1, now(), 2, now() FROM generate_series(1, 2) n`);
    await c.query(`INSERT INTO purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) SELECT b.id, c.id, CASE b.number WHEN 'PV/T/1' THEN 4900000 ELSE 1000000 END, true FROM purchase_bill b, charge c`);
    await c.query(`INSERT INTO transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by) SELECT 1, id, 'T1', erp.today_ist(), 'LR1', 35000, 5, 'posted', 'not_needed', 1 FROM vendor WHERE pan = 'AAPPT9001K'`);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  const r = await send('owner', 'POST', '/customers', customerBody('DEMO Pune Precision Dies', gstin('27', 'AAPCP9001K'), [plant('DEMO Pune — Main', { creditLimit: '500000' })]));
  expect(r.statusCode, r.body).toBe(201);
  s.site = await id(`SELECT id::int AS id FROM erp.customer_site`);
  s.customer = await id(`SELECT id::int AS id FROM erp.customer`);
  s.rack = await id(`SELECT id::int AS id FROM erp.rack`);
  s.alloys = await id(`SELECT id::int AS id FROM erp.vendor WHERE pan = 'AAKCM9106F'`);
  s.lorry = await id(`SELECT id::int AS id FROM erp.vendor WHERE pan = 'AAPPT9001K'`);
});
afterAll(() => t?.close());

async function newOrder(line: Record<string, unknown>, grade: string): Promise<number> {
  const a = await q<{ id: number; kind: string }>(`SELECT id::int AS id, kind FROM erp.address WHERE customer_site_id = $1 ORDER BY kind, id`, [s.site]);
  const bill = a.find((x) => x.kind === 'billing')!.id;
  const oid = (await ok('sales', 'POST', '/sales-orders', { customerId: s.customer, siteId: s.site, billAddressId: bill, shipAddressId: a.find((x) => x.kind === 'delivery')?.id ?? bill, verbalBy: 'DEMO Anil', freightTerms: 'to_pay',
    lines: [{ gradeId: await id(`SELECT id::int AS id FROM erp.grade WHERE code = $1`, [grade]), unit: 'pcs', rateBasis: 'per_kg', rate: '180.00', ...line }] })).id;
  await ok('sales', 'POST', `/sales-orders/${oid}/confirm`);
  return oid;
}

describe('Vendor payments — plan, TDS, advances', () => {
  it('X01, G14 — Bills due show the TDS to keep back: 194Q on the part of the year above ₹50 lakh, 194C for the transporter', async () => {
    const d = await get('accounts', '/payments/due');
    expect(d.bills.map((b: Record<string, unknown>) => [b.number, b.tds, b.tdsSection])).toEqual(expect.arrayContaining([['PV/T/1', null, null], ['PV/T/2', '900.00', '194Q'], ['T1', '350.00', '194C']]));
  });
  it('X02 — The transporter’s declaration stops the TDS; only a transporter gives it', async () => {
    await no('accounts', '/payments/tds-declaration', { vendorId: s.alloys, declaredOn: today() }, /Only a transporter/);
    await ok('accounts', 'POST', '/payments/tds-declaration', { vendorId: s.lorry, declaredOn: today() });
    const d = await get('accounts', `/payments/due?vendorId=${s.lorry}`);
    expect(d.bills[0].tds).toBeNull();
  });
  it('W16 — The week’s plan makes one draft per vendor and TDS section; a bill is never planned twice; the Owner approves all', async () => {
    const due = (await get('accounts', '/payments/due')).bills as { id: number; kind: string; number: string }[];
    const bills = due.map((b) => (b.kind === 'bill' ? { billId: b.id } : { transporterBillId: b.id }));
    const { ids } = await ok('accounts', 'POST', '/payments/plan', { planDate: today(), bills });
    expect(ids).toHaveLength(3);
    const rows = await q(`SELECT v.pan, p.amount::text, p.tds_amount::text AS tds, p.tds_section AS section FROM erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id ORDER BY p.amount`);
    expect(rows).toEqual([{ pan: 'AAPPT9001K', amount: '36750.00', tds: '0.00', section: null }, { pan: 'AAKCM9106F', amount: '1179100.00', tds: '900.00', section: '194Q' }, { pan: 'AAKCM9106F', amount: '5782000.00', tds: '0.00', section: null }]);
    await no('accounts', '/payments/plan', { planDate: today(), bills: [bills[0]] }, /already on a payment that is not paid yet/);
    expect((await send('accounts', 'POST', '/payments/plan/approve', { ids })).statusCode).toBe(403);
    await ok('owner', 'POST', '/payments/plan/approve', { ids });
    expect((await get('accounts', '/payments/due')).bills.every((b: { planned: boolean }) => b.planned)).toBe(true);   // W12: still owed until the payment is marked paid
    s.paid = ids[0];
  });
  it('W17 — A paid payment has its advice, and it is noted where it was sent', async () => {
    expect((await send('accounts', 'GET', `/payments/${s.paid}/advice.pdf`)).statusCode).toBe(409);
    await ok('accounts', 'POST', `/payments/${s.paid}/paid`, { utr: 'DEMOUTR1' });
    const pdf = await send('accounts', 'GET', `/payments/${s.paid}/advice.pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await ok('accounts', 'POST', `/payments/${s.paid}/advice-sent`, { to: 'accounts@example.test' });
    expect((await get('accounts', `/payments/${s.paid}`)).payment).toMatchObject({ adviceSentTo: 'accounts@example.test', adviceSentOn: today() });
  });
  it('W08 — A paid advance is used for a later bill, never above what is free, and can be taken back', async () => {
    const account = await id(`SELECT id::int AS id FROM erp.vendor_bank_account WHERE vendor_id = $1`, [s.lorry]);
    const p = (await ok('accounts', 'POST', '/payments', { vendorId: s.lorry, paymentDate: today(), amount: '10000.00', mode: 'neft', bankAccountId: account, isAdvance: true, bills: [] })).id;
    await ok('owner', 'POST', `/payments/${p}/approve`);
    await ok('accounts', 'POST', `/payments/${p}/paid`, { utr: 'DEMOUTR2' });
    const c = await t.pool.connect();
    await c.query(`BEGIN; SET LOCAL session_replication_role = replica; INSERT INTO erp.transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by) SELECT 1, id, 'T2', erp.today_ist(), 'LR2', 20000, 5, 'posted', 'not_needed', 1 FROM erp.vendor WHERE pan = 'AAPPT9001K'; COMMIT`);
    c.release();
    const d = await get('accounts', `/payments/due?vendorId=${s.lorry}`);
    expect(d.advances).toMatchObject([{ id: p, free: '10000.00' }]);
    const t2 = (x: { bills: { id: number; number: string; balance: string }[] }) => x.bills.find((b) => b.number === 'T2')!;
    const bill = t2(d).id;
    expect((await send('accounts', 'POST', `/payments/${p}/apply-advance`, { transporterBillId: bill, amount: '10000.01' })).statusCode).toBe(409);
    await ok('accounts', 'POST', `/payments/${p}/apply-advance`, { transporterBillId: bill, amount: '10000.00' });
    expect(t2(await get('accounts', `/payments/due?vendorId=${s.lorry}`)).balance).toBe('11000.00');
    const view = await get('accounts', `/payments/${p}`);
    expect(view.payment.advanceFree).toBe('0.00');
    await ok('accounts', 'POST', `/payments/${p}/take-back-advance`, { allocationId: view.bills[0].id, reason: 'DEMO wrong bill' });
    expect((await get('accounts', `/payments/${p}`)).payment.advanceFree).toBe('10000.00');
  });
  it('X01 — The monthly TDS report lists what is due and whether it was deducted', async () => {
    const r = await get('head', '/reports/tds-payable');
    expect(r.rows).toMatchObject([{ section: '194Q', number: 'PV/T/2', tds: '900.00', deducted: 'Yes' }]);
  });
  it('X03 — MSME bills past 15 days are in the report and the morning summary; nothing is blocked', async () => {
    await q(`UPDATE erp.vendor SET msme_udyam = 'UDYAM-MH-19-0000001', msme_size = 'micro', msme_activity = 'services', credit_days = 0 WHERE id = $1`, [s.lorry]);
    const c = await t.pool.connect();
    await c.query(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE erp.transporter_bill SET bill_date = erp.today_ist() - 16 WHERE bill_no = 'T2'; COMMIT`);
    c.release();
    expect((await get('head', '/reports/msme-dues')).rows).toMatchObject([{ number: 'T2', status: 'Late' }, { number: 'T1', status: 'In time' }]);   // T1: approved, not yet paid (W12)
    expect((await get('head', '/reports/morning-summary')).summary.msmeLate).toBe(1);
  });
  it('X01 — Only an Owner changes the TDS rates', async () => {
    const body = { ratePct: '0.1', personRatePct: '0.1', noPanRatePct: '5', billLimit: null, yearLimit: '5000000' };
    expect((await send('head', 'PUT', '/settings/tds/194Q', body)).statusCode).toBe(403);
    expect((await send('owner', 'PUT', '/settings/tds/194Q', { ...body, ratePct: '100' })).statusCode).toBe(400);
    await ok('owner', 'PUT', '/settings/tds/194Q', body);
  });
});

describe('Scrap, the customer’s own material, e-invoice', () => {
  it('RM06 — Scrap is sold by the kg on a challan the Owner approves, once its family has an HSN', async () => {
    await ok('stores', 'POST', '/scrap/movements', { family: 'ALLOY', kg: '100', direction: 'in', note: 'DEMO weighed' });
    const cid = (await ok('sales', 'POST', '/challans/scrap', { customerSiteId: s.site, vehicleNo: 'MH04 AB 1234', lines: [{ family: 'ALLOY', kg: '60.000', rate: '30.00' }] })).id;
    await no('sales', `/challans/${cid}/post`, {}, /Owner/);
    await ok('owner', 'POST', `/challans/${cid}/approve`, { reason: 'DEMO sold to the dealer' });
    await no('sales', `/challans/${cid}/post`, {}, /HSN/);
    await ok('owner', 'PUT', '/scrap/families/ALLOY', { rate: '30.00', hsnId: await id(`SELECT id::int AS id FROM erp.hsn_code WHERE code = '7228'`) });
    await ok('sales', 'POST', `/challans/${cid}/post`);
    const d = await get('sales', `/challans/${cid}`);
    expect(d.scrapLines).toMatchObject([{ kg: '60.000', rate: '30.00', amount: '1800.00', hsn: '7228' }]);
    expect((await get('accounts', `/invoices/${d.challan.invoiceId}`)).totals.grandTotal).toBe('2124');
    expect((await get('stores', '/scrap')).families.find((f: { code: string }) => f.code === 'ALLOY').kg).toBe('40.000');
    expect((await send('sales', 'GET', `/challans/${cid}/challan.pdf`)).headers['content-type']).toBe('application/pdf');
    const list = (await get('sales', '/challans')).challans;
    expect(list[0].weightKg).toBe('60.000');
  });
  it('CT13 — The customer’s own bar is received, cut for a charge and goes back; the invoice has the cutting only (CT11)', async () => {
    await ok('owner', 'PUT', '/settings/dispatch', { ...(await get('owner', '/settings/money-stock')).dispatch, cutChargeId: await id(`SELECT id::int AS id FROM erp.charge`) });
    await ok('stores', 'POST', '/customer-material', { customerSiteId: s.site, theirChallanNo: 'PP-77', receivedOn: today(), lines: [{ grade: 'EN31', size: 'Ø50 × 3000', pieces: '2', weightKg: '92.480', rackId: s.rack }] });
    const m = (await get('stores', '/customer-material')).materials[0];
    expect((await get('stores', '/stock?q=PP-77')).total).toBe(0);
    await no('head', `/customer-material/${m.id}/cut`, { cutSize: 'x', cutPieces: '1', cutKg: '1', leftKg: '0', charge: '0' }, /./, 403);
    await ok('stores', 'POST', `/customer-material/${m.id}/cut`, { cutSize: 'Ø50 × 250', cutPieces: '20', cutKg: '77.000', leftKg: '14.500', charge: '1200.00' });
    const cid = (await ok('sales', 'POST', '/challans/own-material', { materialIds: [m.id] })).id;
    await ok('sales', 'POST', `/challans/${cid}/post`);
    const d = await get('sales', `/challans/${cid}`);
    expect(d.ownLines).toMatchObject([{ cutPieces: 20, cutKg: '77.000', leftKg: '14.500' }]);
    s.invoice = d.challan.invoiceId;
    const i = await get('accounts', `/invoices/${s.invoice}`);
    expect(i.lines).toEqual([]);
    expect(i.totals.grandTotal).toBe('1416');
    expect((await send('sales', 'GET', `/challans/${cid}/challan.pdf`)).statusCode).toBe(200);
    expect((await get('stores', '/customer-material?status=returned')).total).toBe(1);
  });
  it('I16 — With e-invoicing on, a registered customer’s invoice prints only with its number, which is entered once', async () => {
    await ok('accounts', 'POST', `/invoices/${s.invoice}/submit`);
    await ok('head', 'POST', `/invoices/${s.invoice}/post`);
    expect((await get('accounts', `/invoices/${s.invoice}`)).invoice.irnNeeded).toBe(false);
    await ok('owner', 'PUT', '/settings/dispatch', { ...(await get('owner', '/settings/money-stock')).dispatch, einvoiceOn: true });
    expect((await send('accounts', 'GET', `/invoices/${s.invoice}/invoice.pdf`)).statusCode).toBe(409);
    expect((await send('accounts', 'POST', `/invoices/${s.invoice}/irn`, { irn: 'abc', ackNo: '1', ackAt: today() })).statusCode).toBe(400);
    const irn = { irn: 'a1'.repeat(32), ackNo: '112010036563310', ackAt: `${today()}T00:01` };
    await ok('accounts', 'POST', `/invoices/${s.invoice}/irn`, irn);
    expect((await get('accounts', `/invoices/${s.invoice}`)).invoice).toMatchObject({ irn: irn.irn, irnNeeded: false });
    expect((await send('accounts', 'GET', `/invoices/${s.invoice}/invoice.pdf`)).statusCode).toBe(200);
    expect((await send('accounts', 'POST', `/invoices/${s.invoice}/irn`, { ...irn, irn: 'b2'.repeat(32) })).statusCode).toBe(409);
  });
});

describe('Branches — Phase 5', () => {
  it('BT01 — Only an Owner adds a branch, with a GSTIN that checks; a rack is put in it', async () => {
    const body = { name: 'DEMO Vasai', address: 'DEMO Plot 4, Vasai', gstin: (await q<{ g: string }>('SELECT gstin AS g FROM erp.company'))[0]!.g };
    expect((await send('stores', 'POST', '/branches', body)).statusCode).toBe(403);
    expect((await send('owner', 'POST', '/branches', { ...body, gstin: '27AAAAA0000A1Z9' })).statusCode).toBe(400);
    s.vasai = (await ok('owner', 'POST', '/branches', body)).id;
    s.main = await id(`SELECT erp.main_branch()::int AS id`);
    s.vrack = (await ok('owner', 'POST', '/racks', { code: 'V/R1', name: 'DEMO Vasai rack', area: 'DEMO Vasai', branchId: s.vasai })).id;
  });
  it('BT04, BT05, BT06, BT08 — Bars are kept on the draft, leave with a number, arrive one by one; a missing one tells the Owner; the list shows what is on the way and short', async () => {
    const bars = (await get('sales', `/branch-transfers/bars?branchId=${s.main}&q=EN31`)).bars;
    expect(bars).toHaveLength(2);
    const tid = (await ok('sales', 'POST', '/branch-transfers', { fromBranchId: s.main, toBranchId: s.vasai, pieceIds: bars.map((b: { id: number }) => b.id), ewayBillNo: '123456789012' })).id;
    expect((await get('sales', `/branch-transfers/bars?branchId=${s.main}&q=EN31`)).bars).toEqual([]);
    await ok('sales', 'POST', `/branch-transfers/${tid}/dispatch`);
    expect((await get('stores', '/stock?location=in_transit')).total).toBe(2);
    const d = await get('stores', `/branch-transfers/${tid}`);
    expect(d.transfer).toMatchObject({ status: 'in_transit', value: null });
    expect((await send('sales', 'GET', `/branch-transfers/${tid}/transfer.pdf`)).headers['content-type']).toBe('application/pdf');
    await ok('stores', 'POST', `/branch-transfers/${tid}/receive`, { lineId: d.lines[0].id, rackId: s.vrack });
    await ok('stores', 'POST', `/branch-transfers/${tid}/missing`, { lineId: d.lines[1].id, note: 'DEMO not on the lorry' });
    expect((await get('stores', '/branch-transfers?status=short')).total).toBe(1);
    expect((await get('stores', '/branch-transfers?status=in_transit')).total).toBe(1);
    expect((await get('stores', '/branch-transfers?status=delayed')).total).toBe(0);
    expect((await q(`SELECT kind FROM erp.owner_alert WHERE kind IN ('branch_transfer', 'transfer_short')`)).length).toBe(2);
    await ok('stores', 'POST', `/branch-transfers/${tid}/receive`, { lineId: d.lines[1].id, rackId: s.vrack });
    expect((await get('stores', `/branch-transfers/${tid}`)).transfer.status).toBe('received');
    expect((await get('stores', `/stock?branchId=${s.vasai}`)).total).toBe(2);
  });
  it('BT01 — A branch with stock on its racks is not closed', async () => {
    await no('owner', `/branches/${s.vasai}/deactivate`, { reason: 'DEMO' }, /stock on its racks/);
  });
});

describe('Plate nesting — Phase 5', () => {
  it('CT12 — The layout keeps the gap and the edge, turns a part when that fits, and says so when nothing fits', () => {
    const plate = { lengthMm: '1000', widthMm: '500' };
    const parts = [{ part: 1, lengthMm: '200', widthMm: '300', quantity: 4 }, { part: 2, lengthMm: '100.5', widthMm: '100', quantity: 2 }];
    const l = layOut(plate, '3', '5', parts)!;
    expect(l).toHaveLength(6);
    const box = (p: (typeof l)[number]) => [p.x, p.y, p.w, p.h].map(Number) as [number, number, number, number];
    for (const [i, a] of l.entries()) {
      const [x, y, w, h] = box(a);
      expect(x >= 5 && y >= 5 && x + w <= 995 && y + h <= 495).toBe(true);
      for (const b of l.slice(i + 1)) {
        const [x2, y2, w2, h2] = box(b);
        expect(x + w + 3 <= x2 || x2 + w2 + 3 <= x || y + h + 3 <= y2 || y2 + h2 + 3 <= y).toBe(true);
      }
    }
    expect(usedPercent(plate, parts)).toBe('52.02');
    expect(layOut(plate, '3', '5', [{ part: 1, lengthMm: '450', widthMm: '980', quantity: 1 }])).toHaveLength(1);
    expect(layOut(plate, '3', '5', [{ part: 1, lengthMm: '991', widthMm: '100', quantity: 1 }])).toBeNull();
    expect(layOut(plate, '3', '5', [{ part: 1, lengthMm: '490', widthMm: '490', quantity: 3 }])).toBeNull();
  });
  it('CT12 — A nesting plate is cut from a saved layout; only an Owner cuts without one, with a reason', async () => {
    await newOrder({ shapeCode: 'PLATE', dims: { thickness: '20', width: '200', length: '200' }, quantity: '4' }, 'D2');
    const line = (await get('stores', '/cutting/to-cut')).lines[0];
    expect(line.nesting).toBe(true);
    const c = await get('stores', '/nests/choices');
    s.plate = c.plates[0].id;
    s.machine = c.machines[0].id;
    const cut = { orderLineId: line.orderLineId, pieceId: s.plate, machineId: s.machine, cutLengthMm: '200', cutWidthMm: '200', pieces: '1' };
    await no('stores', '/cutting', cut, /saved nest/);
    await no('stores', '/cutting', { ...cut, skipNestReason: 'DEMO urgent' }, /Owner/);
    const job = (await ok('owner', 'POST', '/cutting', { ...cut, skipNestReason: 'DEMO urgent' })).id;
    await ok('owner', 'POST', `/cutting/${job}/cancel`, { reason: 'DEMO' });
    s.nline = line.orderLineId;
  });
  it('CT12, CT09 — Parts of the order are laid out, saved, weighed together: pieces, what is left and scrap add up to the plate', async () => {
    const c = await get('stores', `/nests/choices?pieceId=${s.plate}`);
    expect(c.lines).toMatchObject([{ orderLineId: s.nline, left: 4 }]);
    const body = { pieceId: s.plate, machineId: s.machine, operatorId: users.stores!.id, gapMm: '3', marginMm: '5',
      parts: [{ orderLineId: s.nline, form: 'circle', lengthMm: '200', quantity: '2' }, { orderLineId: s.nline, form: 'ring', lengthMm: '200', innerMm: '100', quantity: '1' }] };
    expect((await ok('stores', 'POST', '/nests/try', body)).layout).toHaveLength(3);
    await no('stores', '/nests/try', { ...body, parts: [{ ...body.parts[0], quantity: '30' }] }, /do not fit/);
    const nid = (await ok('stores', 'POST', '/nests', body)).id;
    expect((await get('stores', '/nests/choices')).plates).toEqual([]);
    await no('stores', `/nests/${nid}/weigh`, { weights: { 1: ['4.900'], 2: ['3.700'] }, left: [] }, /eigh every piece/);
    await ok('stores', 'POST', `/nests/${nid}/weigh`, { weights: { 1: ['4.900', '4.950'], 2: ['3.700'] }, left: [{ lengthMm: '380', widthMm: '490', kg: '29.200' }], scrapKg: '34.250' });
    const d = await get('stores', `/nests/${nid}`);
    expect(d.nest.status).toBe('weighed');
    expect(d.result).toEqual({ cutKg: '13.550', remnantKg: '29.200', scrapKg: '34.250', lossKg: '1.500' });
    expect(d.parts[0].made).toHaveLength(2);
    expect(d.left).toHaveLength(1);
  });
});

describe('GSTR-2B, customer 360, all data', () => {
  async function portalFile(rows: (string | number)[][]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Read me').addRow(['Goods and Services Tax']);
    const ws = wb.addWorksheet('B2B');
    ws.addRow(['Goods and Services Tax - GSTR-2B']);
    ws.addRow(['GSTIN of supplier', 'Trade/Legal name', 'Invoice Details', '', '', '', 'Place of supply', 'Supply Attract Reverse Charge', 'Taxable Value (₹)', 'Tax Amount']);
    ws.addRow(['', '', 'Invoice number', 'Invoice type', 'Invoice Date', 'Invoice Value(₹)', '', '', '', 'Integrated Tax(₹)', 'Central Tax(₹)', 'State/UT Tax(₹)', 'Cess(₹)']);
    for (const r of rows) ws.addRow(r);
    return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer).toString('base64');
  }
  it('RP03 — The portal’s file is read by its headings and set against our bills; a bad row stops the whole file', async () => {
    const g = gstin('27', 'AAKCM9106F');
    const [y, m, d] = today().split('-');
    const row = (no: string, taxable: string | number, tax: string | number) => [g, 'DEMO Mumbai Alloys', no, 'Regular', `${d}/${m}/${y}`, 0, 'Maharashtra', 'No', taxable, 0, tax, tax, 0];
    const month = `${y}-${m}`;
    await no('accounts', '/gst-check', { month, fileName: 'demo.xlsx', fileBase64: await portalFile([row('V1', 'lots', 1)]) }, /row 4/, 422);
    // V1 in two rates: two rows, added up.
    const r = await ok('accounts', 'POST', '/gst-check', { month, fileName: 'demo.xlsx', fileBase64: await portalFile([row('v 1', '40,00,000.00', 360000), row('V1', 900000, 81000), row('NOBILL', 100, 9)]) });
    expect(r.invoices).toBe(2);
    const c = await get('accounts', `/gst-check?month=${month}`);
    expect(Object.fromEntries(c.counts.map((x: { key: string; n: number }) => [x.key, x.n]))).toEqual({ matched: 1, differs: 0, no_bill: 1, not_on_portal: 1 });
    expect((await send('stores', 'GET', '/gst-check')).statusCode).toBe(403);
    expect((await send('accounts', 'GET', `/gst-check/export.xlsx?month=${month}`)).statusCode).toBe(200);
  });
  it('L03 — One challan per purchase order is set on the customer, and refuses two orders on one challan', async () => {
    await ok('sales', 'PUT', `/customers/${s.customer}/dispatch-rule`, { oneChallanPerPo: true });
    expect((await get('sales', `/customers/${s.customer}/360`)).customer.oneChallanPerPo).toBe(true);
    expect((await send('purchase', 'PUT', `/customers/${s.customer}/dispatch-rule`, { oneChallanPerPo: false })).statusCode).toBe(403);
  });
  it('CRM — The customer on one page; a part is empty for someone who may not see it elsewhere', async () => {
    const d = await get('sales', `/customers/${s.customer}/360`);
    expect(d.buys).toMatchObject([{ times: 1, lastRate: '180.00' }]);
    expect(d.next).toMatchObject({ orders: 1, nextOn: null });
    expect(d.year).toMatchObject({ orders: 1, turnover: '1200.00' });
    const p = await get('head', `/customers/${s.customer}/360`);
    expect(p.money.outstanding).toBe('1416.00');
    const stores = await send('stores', 'GET', `/customers/${s.customer}/360`);
    if (stores.statusCode === 200) expect(stores.json()).toMatchObject({ buys: null, year: null, money: null });
    else expect(stores.statusCode).toBe(403);
  });
  it('RP12 — Only an Owner downloads all data; no password, secret or session is in it, and the download is logged', async () => {
    expect((await send('head', 'GET', '/settings/all-data.xlsx')).statusCode).toBe(403);
    const r = await send('owner', 'GET', '/settings/all-data.xlsx');
    expect(r.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.rawPayload as unknown as ArrayBuffer);
    const names = wb.worksheets.map((w) => w.name);
    expect(names).toEqual(expect.arrayContaining(['About', 'customer', 'vendor', 'stock_piece', 'sales_invoice']));
    for (const n of ['user_session', 'totp_used', 'tally_connector_key']) expect(names).not.toContain(n);
    const heads = wb.worksheets.flatMap((w) => (w.getRow(1).values as unknown[]).map(String));
    expect(heads.filter((h) => /password|secret|totp|token/i.test(h))).toEqual([]);
    expect(wb.getWorksheet('customer')!.rowCount).toBe(2);
    expect(await q(`SELECT 1 FROM erp.activity_log WHERE action = 'view' AND reason LIKE 'All data%'`)).toHaveLength(1);
  });
});
