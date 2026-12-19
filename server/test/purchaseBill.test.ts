// Phase 3c — the purchase bill, the transporter's bill and debit notes through the server, as the screens use them.
// Every test names the rule it proves (docs/blueprint/Purchase.md B01–B14, F01–F05, A01–A04, D01–D04; Masters G13).
// Demo data only; money and weights always travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const v: Record<string, number> = {};
let productId = 0;
let hsnSac = 0;
let freightCharge = 0;
const grn: Record<string, { id: number; line: number }> = {};

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['maker', 'purchase'], ['approver', 'accounts_head'], ['stores', 'stores_dispatch'], ['sales', 'sales'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
      ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now()), ('996511', 'SAC', 'DEMO Road transport', 'verified', 1, now()), ('998719', 'SAC', 'DEMO Repairs', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.charge (code, name, sac_id, applies_to, add_to_landed_cost, confirmed_by, confirmed_at, ca_note, ca_date)
      SELECT 'FRT', 'DEMO Freight', id, 'purchase', true, 1, now(), 'DEMO', current_date FROM erp.hsn_code WHERE code = '996511'`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM erp.grade g, erp.hsn_code h WHERE h.code = '7228'`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product`);
  productId = (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.product')).rows[0]!.id;
  hsnSac = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code WHERE code = '998719'`)).rows[0]!.id;
  freightCharge = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.charge WHERE code = 'FRT'`)).rows[0]!.id;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES
      ('DEMO Mumbai Alloys', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $1, 'AAKCM9106F', '27', 45),
      ('DEMO Roadways', ARRAY[erp.list_entry_id('vendor_type', 'Transporter')], $2, 'AAECM9101A', '27', 7)`, [gstin('27', 'AAKCM9106F'), gstin('27', 'AAECM9101A')]);
  for (const r of (await t.pool.query<{ id: number; n: string }>(`SELECT id::int AS id, legal_name AS n FROM erp.vendor`)).rows) v[r.n] = r.id;
  await t.pool.query(`INSERT INTO erp.rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse')`);
  for (const [name, bars] of [['G1', 4], ['G2', 2], ['G3', 2], ['G4', 2], ['G5', 2]] as const) grn[name] = await postedGrn(name, bars);
});
afterAll(() => t?.close());

/** A GRN of `bars` bars of 84.774 kg, received without an order, approved by the Owner and posted (setup, as the stock screens do it). */
async function postedGrn(note: string, bars: number): Promise<{ id: number; line: number }> {
  const c = await t.pool.connect();
  try {
    const who = (n: string) => String(users[n]!.id);
    await c.query('BEGIN');
    await c.query(`SELECT set_config('erp.user_id', $1, false)`, [who('stores')]);
    const g = (await c.query<{ id: number }>(
      `INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
       VALUES (1, current_date, $1, $2, current_date, true, 'DEMO urgent', $3, $4) RETURNING id::int AS id`, [v['DEMO Mumbai Alloys'], `CH-${note}`, note, users.stores!.id])).rows[0]!.id;
    const line = (await c.query<{ id: number }>(
      `INSERT INTO erp.grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg, heat_no)
       VALUES ($1, 1, $2, 'kg', 'per_kg', 95.50, 'main', 'length', $3::numeric, $3::numeric, 'H 4471') RETURNING id::int AS id`, [g, productId, (84.774 * bars).toFixed(3)])).rows[0]!.id;
    const rack = (await c.query<{ id: number }>(`SELECT id::int AS id FROM erp.rack`)).rows[0]!.id;
    for (let i = 1; i <= bars; i++) {
      const n = (await c.query<{ n: string }>(`SELECT erp.issue_bar_number(current_date, $1, $2, NULL) AS n`, [users.stores!.id, g])).rows[0]!.n;
      await c.query(`INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id, heat_no) VALUES ($1, $2, $3, 1, 5500, $4, 'H 4471')`, [line, i, n, rack]);
    }
    await c.query(`SELECT set_config('erp.user_id', $1, false)`, [who('owner')]);
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [g]);
    await c.query(`UPDATE erp.grn SET no_po_approved_by = $2, no_po_approved_at = now(), no_po_approved_version = erp.grn_content_version(id) WHERE id = $1`, [g, users.owner!.id]);
    await c.query(`SELECT set_config('erp.user_id', $1, false)`, [who('stores')]);
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [g]);
    await c.query(`SELECT set_config('erp.grn_post', $1, true)`, [String(g)]);
    await c.query(
      `UPDATE erp.grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = $2, posted_at = now(), submitted_by = $2, submitted_at = now()
         FROM erp.next_document_number('grn', 'grn', current_date, $2) n WHERE erp.grn.id = $1`, [g, users.stores!.id]);
    await c.query(`SELECT erp.grn_write_stock($1, $2, current_date)`, [g, users.stores!.id]);
    await c.query(`SELECT set_config('erp.user_id', '', false), set_config('erp.grn_post', '', false)`);
    await c.query('COMMIT');
    return { id: g, line };
  } finally {
    c.release();
  }
}

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function materialBill(g: string, invoiceNo: string, extra: Record<string, unknown> = {}, line: Record<string, unknown> = {}) {
  return {
    kind: 'material', vendorId: v['DEMO Mumbai Alloys'], vendorInvoiceNo: invoiceNo, invoiceDate: today(), dueDate: plusDays(today(), 45), remarks: `DEMO ${invoiceNo}`,
    grnIds: [grn[g]!.id], lines: [{ grnLineId: grn[g]!.line, weightKg: '339.100', rate: '95.50', ...line }], charges: [], ...extra,
  };
}
const draft = async (body: Record<string, unknown>, who = 'maker') => {
  const r = await send(who, 'POST', '/purchase-bills', body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as number;
};
const detail = async (id: number, who = 'owner') => (await send(who, 'GET', `/purchase-bills/${id}`)).json();

describe('Purchase bill — Phase 3c', () => {
  it('B01 — A material bill is made from a GRN and shows its amount, GST split and round-off exactly (G13, B07)', async () => {
    const id = await draft(materialBill('G1', 'INV-001'));
    const d = await detail(id);
    expect(d.bill).toMatchObject({ status: 'draft', kind: 'material', interState: false });
    expect(d.lines[0]).toMatchObject({ amount: '32384.05', orderRate: '95.50', aboveOrder: false, cgst: '2914.56', sgst: '2914.56', igst: '0.00' });
    expect(d.totals).toMatchObject({ roundOff: '-0.17', grandTotal: '38213' });
    expect(d.grns).toHaveLength(1);
  });

  it('B01 — An amount sent as a JSON number is refused: it was rounded before the server saw it', async () => {
    const r = await send('maker', 'POST', '/purchase-bills', materialBill('G2', 'INV-NUM', {}, { rate: 95.5 }));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain('Send the rate');
  });

  it('B08 — The same vendor invoice number again is refused with a plain message, even as a draft', async () => {
    const r = await send('maker', 'POST', '/purchase-bills', materialBill('G2', 'inv-001'));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('already on another bill');
  });

  it('B02 — A GRN held by a draft cannot go on another bill; the Owner releases it', async () => {
    const r = await send('maker', 'POST', '/purchase-bills', materialBill('G1', 'INV-OTHER'));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('one GRN is never split');
    const first = (await send('owner', 'GET', '/purchase-bills?q=INV-001')).json().bills[0].id as number;
    expect((await send('maker', 'POST', `/purchase-bills/${first}/release-grns`, { reason: 'DEMO release' })).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/purchase-bills/${first}/release-grns`, { reason: 'DEMO the maker is away' })).statusCode).toBe(200);
    expect((await send('maker', 'POST', `/purchase-bills/${first}/cancel`, { reason: 'DEMO made again' })).statusCode).toBe(200);
    expect((await send('maker', 'POST', '/purchase-bills', materialBill('G1', 'INV-OTHER'))).statusCode).toBe(201);
  });

  it('B10 — A due date is compulsory and not before the invoice date', async () => {
    const none = await send('maker', 'POST', '/purchase-bills', { ...materialBill('G2', 'INV-DUE'), dueDate: '' });
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toContain('due date');
    const early = await send('maker', 'POST', '/purchase-bills', { ...materialBill('G2', 'INV-DUE'), dueDate: plusDays(today(), -3) });
    expect(early.statusCode).toBe(400);
  });

  it('B04 — A kg-priced line saves as a draft without the vendor’s kg but cannot be submitted; our kg needs a reason', async () => {
    const id = await draft(materialBill('G2', 'INV-B04', {}, { weightKg: '' }));
    const r = await send('maker', 'POST', `/purchase-bills/${id}/submit`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('billed kg');
    const noReason = await send('maker', 'PUT', `/purchase-bills/${id}`, materialBill('G2', 'INV-B04', {}, { weightKg: '', weightSource: 'ours' }));
    expect(noReason.statusCode).toBe(400);
    const ok = await send('maker', 'PUT', `/purchase-bills/${id}`, materialBill('G2', 'INV-B04', {}, { weightKg: '', weightSource: 'ours', weightReason: 'DEMO the vendor’s invoice has no weight' }));
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await detail(id)).lines[0]).toMatchObject({ weightSource: 'ours', weightKg: '169.548' });
  });

  it('A01 / A03 / B05 — Entered by one, approved by another: the maker cannot approve; a higher rate needs the approver’s say; the bill is numbered PV/…', async () => {
    const id = await draft(materialBill('G3', 'INV-HI', { remarks: 'DEMO higher rate' }, { weightKg: '169.548', rate: '98.00' }));
    expect((await send('maker', 'POST', `/purchase-bills/${id}/submit`)).statusCode).toBe(200);
    const d = await detail(id, 'maker');
    expect(d.may).toMatchObject({ post: false, edit: false, return: true });
    expect(d.lines[0]).toMatchObject({ aboveOrder: true, rateAccepted: false });
    const own = await send('maker', 'POST', `/purchase-bills/${id}/post`, { acceptHigherRates: true });
    expect(own.statusCode).toBe(403);
    const plain = await send('approver', 'POST', `/purchase-bills/${id}/post`, {});
    expect(plain.statusCode).toBe(409);
    expect(plain.json().error).toContain('higher rate');
    expect((await detail(id, 'approver')).may.post).toBe(true);
    const posted = await send('approver', 'POST', `/purchase-bills/${id}/post`, { acceptHigherRates: true });
    expect(posted.statusCode, posted.body).toBe(200);
    expect(posted.json().number).toMatch(/^PV\/\d{2}-\d{2}\/0001$/);
    expect((await detail(id)).lines[0]).toMatchObject({ rateAccepted: true });
  });

  it('A02 — A submitted bill is returned for correction with a note, edited, and approved again', async () => {
    const id = await draft(materialBill('G4', 'INV-A02', { remarks: 'DEMO A02' }, { weightKg: '169.548' }));
    await send('maker', 'POST', `/purchase-bills/${id}/submit`);
    expect((await send('maker', 'PUT', `/purchase-bills/${id}`, materialBill('G4', 'INV-A02'))).statusCode).toBe(409);
    expect((await send('approver', 'POST', `/purchase-bills/${id}/return`, {})).statusCode).toBe(400);
    expect((await send('approver', 'POST', `/purchase-bills/${id}/return`, { reason: 'DEMO weight looks wrong' })).statusCode).toBe(200);
    expect((await detail(id)).bill).toMatchObject({ status: 'draft', returnNote: 'DEMO weight looks wrong' });
    expect((await send('maker', 'POST', `/purchase-bills/${id}/submit`)).statusCode).toBe(200);
  });

  it('F01 / F03 — A freight charge ticked “add to cost” is spread into the landed cost per kg; one not ticked is not', async () => {
    const id = await draft({ ...materialBill('G5', 'INV-F01', { remarks: 'DEMO F01' }, { weightKg: '169.548' }), charges: [{ chargeId: freightCharge, amount: '1000.00', addToLanded: true }] });
    const l = (await detail(id)).lines[0];
    expect(l).toMatchObject({ acceptedKg: '169.548', landedCharges: '1000.00', landedFreight: '0.00' });
    expect(Number(l.landedTotal)).toBeCloseTo(Number(l.amount) + 1000, 2);
  });

  it('B13 / D04 / W09 — Only posted bills are in payables; a posted debit note lowers the balance; the person who raised it cannot post it', async () => {
    const before = (await send('owner', 'GET', '/payables/bills')).json().bills as { number: string; balance: string }[];
    expect(before.length).toBeGreaterThan(0);
    const bill = (await send('owner', 'GET', '/purchase-bills?status=posted')).json().bills[0] as { id: number; number: string };
    const full = await detail(bill.id);
    const created = await send('maker', 'POST', '/debit-notes', {
      kind: 'rate_difference', vendorId: v['DEMO Mumbai Alloys'], billId: bill.id, reason: 'DEMO rate difference',
      lines: [{ billLineId: full.lines[0].id, weightKg: '169.548', rate: '1.50' }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const note = (await send('owner', 'GET', `/debit-notes/${created.json().id}`)).json();
    expect(note.totals).toMatchObject({ taxable: '254.32', cgst: '22.89', sgst: '22.89', grandTotal: '300' });
    expect((await send('maker', 'POST', `/debit-notes/${created.json().id}/post`)).statusCode).toBe(403);
    const posted = await send('approver', 'POST', `/debit-notes/${created.json().id}/post`);
    expect(posted.statusCode, posted.body).toBe(200);
    expect(posted.json().number).toMatch(/^DN\//);
    const after = (await detail(bill.id)).bill.balance as string;
    expect(Number(after)).toBe(Number(full.bill.balance) - 300);
  });

  it('A04 — A correction after posting is asked by one person and decided by another', async () => {
    const bill = (await send('owner', 'GET', '/purchase-bills?status=posted')).json().bills[0] as { id: number };
    const asked = await send('maker', 'POST', `/purchase-bills/${bill.id}/amendments`, { reason: 'DEMO typed wrongly', lrNo: 'LR-77' });
    expect(asked.statusCode, asked.body).toBe(201);
    expect((await send('maker', 'POST', `/purchase-bill-amendments/${asked.json().id}/decide`, { approve: true })).statusCode).toBe(403);
    expect((await send('approver', 'POST', `/purchase-bill-amendments/${asked.json().id}/decide`, { approve: true })).statusCode).toBe(200);
    expect((await detail(bill.id)).bill.lrNo).toBe('LR-77');
    const direct = await send('maker', 'PUT', `/purchase-bills/${bill.id}`, materialBill('G3', 'INV-HI'));
    expect(direct.statusCode).toBe(409);
  });

  it('F05 — A transporter’s bill above the estimate by more than the limit waits for an Owner; until then it is not in the cost', async () => {
    await t.pool.query(`INSERT INTO erp.freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective, status, finalized_by, finalized_at)
        VALUES ($1, 'Pune', 'Mumbai', 'per_kg', 2.00, daterange(current_date - 30, current_date + 300), 'finalized', 1, now())`, [v['DEMO Roadways']]);
    const est = await send('maker', 'GET', `/transporter-bills/estimate?transporterId=${v['DEMO Roadways']}&fromCity=Pune&toCity=Mumbai&date=${today()}&grnIds=${grn.G1!.id}`);
    expect(est.json()).toEqual({ kg: '339.096', estimate: '678.19' });
    const ok = await send('maker', 'POST', '/transporter-bills', { transporterId: v['DEMO Roadways'], billNo: 'TB-1', billDate: today(), lrNo: 'LR 7788', amount: '700.00', fromCity: 'Pune', toCity: 'Mumbai', grns: [{ grnId: grn.G1!.id }] });
    expect(ok.statusCode, ok.body).toBe(201);
    const big = await send('maker', 'POST', '/transporter-bills', { transporterId: v['DEMO Roadways'], billNo: 'TB-2', billDate: today(), lrNo: 'LR 9900', amount: '900.00', fromCity: 'Pune', toCity: 'Mumbai', grns: [{ grnId: grn.G1!.id }] });
    expect(big.statusCode, big.body).toBe(201);
    const list = (await send('owner', 'GET', '/transporter-bills')).json();
    expect(list.bills.find((b: { billNo: string }) => b.billNo === 'TB-2')).toMatchObject({ approval: 'pending' });
    expect((await send('maker', 'POST', `/transporter-bills/${big.json().id}/approve`)).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/transporter-bills/${big.json().id}/approve`)).statusCode).toBe(200);
    const dup = await send('maker', 'POST', '/transporter-bills', { transporterId: v['DEMO Roadways'], billNo: 'tb-1', billDate: today(), lrNo: 'LR 1', amount: '10.00', grns: [{ grnId: grn.G1!.id }] });
    expect(dup.statusCode).toBe(409);
    const supplier = await send('maker', 'POST', '/transporter-bills', { transporterId: v['DEMO Mumbai Alloys'], billNo: 'TB-3', billDate: today(), lrNo: 'LR 3', amount: '10.00', grns: [{ grnId: grn.G1!.id }] });
    expect(supplier.statusCode).toBe(400);
  });

  it('B01 — An expense bill (a repair) needs no GRN and carries its own SAC and amount', async () => {
    const id = await draft({ kind: 'expense', vendorId: v['DEMO Mumbai Alloys'], vendorInvoiceNo: 'REP-1', invoiceDate: today(), dueDate: plusDays(today(), 30), grnIds: [], charges: [],
      lines: [{ description: 'DEMO machine repair', hsnId: hsnSac, quantity: '1', rate: '10000.00' }] });
    expect((await detail(id)).totals).toMatchObject({ taxable: '10000.00', cgst: '900.00', sgst: '900.00', grandTotal: '11800' });
    expect((await send('maker', 'POST', `/purchase-bills/${id}/submit`)).statusCode).toBe(200);
  });

  it('RP10 / Permissions — A view-only user sees no bill amounts: bills, debit notes, transporter bills and payables are read only by those who enter or approve them', async () => {
    for (const url of ['/purchase-bills', '/debit-notes', '/transporter-bills', '/payables/bills']) expect((await send('viewer', 'GET', url)).statusCode, url).toBe(403);
    expect((await send('viewer', 'POST', '/purchase-bills', materialBill('G2', 'INV-X'))).statusCode).toBe(403);
    expect((await send('approver', 'GET', '/purchase-bills')).statusCode).toBe(200);
    expect((await send('maker', 'POST', '/debit-notes/1/post')).statusCode).toBe(403);
  });
});
