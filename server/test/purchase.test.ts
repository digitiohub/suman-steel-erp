// Phase 3a — purchase requisitions and purchase orders through the server, as the screens use them.
// Every test names the rule it proves (docs/blueprint/Purchase.md R01–R07, O01–O16; Masters V05, V09, P09, P10,
// P12, P13; G05, G13). Demo data only; money and quantities always travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NO_STOCK_YET, proposeReorderLines, type StockSource } from '../src/purchase/reorder.js';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const v: Record<string, number> = {};
const p: Record<string, number> = {};

const MUMBAI = gstin('27', 'AAKCM9106F');
const GUJARAT = gstin('24', 'AAECM9101A');

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['purchase', 'purchase'], ['stores', 'stores_dispatch'], ['sales', 'sales'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  // Masters, entered as setup (nobody acting).
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
      ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now()), ('7225', 'HSN', 'DEMO Plates', 'verified', 1, now()), ('7226', 'HSN', 'DEMO Provisional', 'provisional', NULL, NULL)`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code WHERE status = 'verified'`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Cold work')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level) SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM erp.grade g, erp.hsn_code h WHERE g.code = 'EN31' AND h.code = '7228'`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 80, h.id FROM erp.grade g, erp.hsn_code h WHERE g.code = 'EN31' AND h.code = '7228'`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, thickness_mm, hsn_id, reorder_basis, reorder_level) SELECT g.id, 'PLATE', 20, h.id, 'kg', 1000 FROM erp.grade g, erp.hsn_code h WHERE g.code = 'D2' AND h.code = '7225'`);
  for (const r of (await t.pool.query<{ id: number; l: string }>(`SELECT id::int AS id, erp.product_label(id) AS l FROM erp.product`)).rows) p[r.l] = r.id;
  const type = (n: string) => `ARRAY[erp.list_entry_id('vendor_type', '${n}')]`;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES
      ('DEMO Mumbai Alloys', ${type('Supplier')}, $1, 'AAKCM9106F', '27', 45), ('DEMO Gujarat Mills', ${type('Supplier')}, $2, 'AAECM9101A', '24', 30),
      ('DEMO Grinders', ${type('Machining & Grinding')}, $3, 'AAFFM9102B', '27', 15)`, [MUMBAI, GUJARAT, gstin('27', 'AAFFM9102B')]);
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, purchase_hold, purchase_hold_reason) VALUES ('DEMO Held Supplier', ${type('Supplier')}, $1, 'AALFK9107G', '27', true, 'DEMO short supply')`, [gstin('27', 'AALFK9107G')]);
  for (const r of (await t.pool.query<{ id: number; n: string }>(`SELECT id::int AS id, legal_name AS n FROM erp.vendor`)).rows) v[r.n] = r.id;
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function requisition(who: string, lines: { product: string; quantity: string; days?: number }[], submit = true): Promise<number> {
  const r = await send(who, 'POST', '/requisitions', { note: 'DEMO', lines: lines.map((l) => ({ productId: p[l.product], quantity: l.quantity, requiredBy: plusDays(today(), l.days ?? 10), purpose: 'stock' })) });
  expect(r.statusCode, r.body).toBe(201);
  const id = r.json().id as number;
  if (submit) expect((await send(who, 'POST', `/requisitions/${id}/submit`)).statusCode).toBe(200);
  return id;
}
const reqLines = async (id: number) => (await send('owner', 'GET', `/requisitions/${id}`)).json().lines as Record<string, string | number>[];

function order(vendor: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return { vendorId: v[vendor], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines, ...extra };
}
async function draft(vendor: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}): Promise<number> {
  const r = await send('purchase', 'POST', '/purchase-orders', order(vendor, lines, extra));
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as number;
}
const detail = async (id: number, who = 'purchase') => (await send(who, 'GET', `/purchase-orders/${id}`)).json();
async function confirm(id: number) {
  return send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: (await detail(id)).order.version });
}
async function grn(orderId: number, receivedByLine: Record<number, string>) {
  // Step 3b's GRN, simulated as it will do it: the only way a receipt is ever recorded (O09).
  const c = await t.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('erp.grn_posting', 'on', true)`);
    for (const [lineNo, q] of Object.entries(receivedByLine)) await c.query('UPDATE erp.purchase_order_line SET received_qty = $3::numeric WHERE po_id = $1 AND line_no = $2', [orderId, Number(lineNo), q]);
    await c.query(`UPDATE erp.purchase_order SET status = 'partially_received' WHERE id = $1`, [orderId]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
}

describe('Purchase requisition (R01, R02, R05–R07)', () => {
  it('R01 — Stores raises a requisition: it saves as a draft without a number; View only cannot raise one', async () => {
    const r = await send('stores', 'POST', '/requisitions', { lines: [{ productId: p['EN31 Round Ø50'], quantity: '500', requiredBy: plusDays(today(), 7), purpose: 'stock' }] });
    expect(r.statusCode, r.body).toBe(201);
    const d = (await send('stores', 'GET', `/requisitions/${r.json().id}`)).json();
    expect(d.requisition).toMatchObject({ status: 'draft', number: null, progressLabel: 'Draft' });
    expect(d.lines[0]).toMatchObject({ unit: 'kg', quantity: '500' });
    expect((await send('viewer', 'POST', '/requisitions', { lines: [] })).statusCode).toBe(403);
  });

  it('R02 — Each line needs an active product, a quantity, a required-by date and the purpose; sales orders come in Phase 4', async () => {
    const r = await send('stores', 'POST', '/requisitions', {
      lines: [
        { productId: p['EN31 Round Ø80'], quantity: '', requiredBy: '', purpose: 'stock' },
        { productId: p['EN31 Round Ø50'], quantity: '10', requiredBy: plusDays(today(), -1), purpose: 'sales_order' },
      ],
    });
    expect(r.statusCode).toBe(400);
    const f = r.json().fields;
    expect(f['lines.1.quantity']).toMatch(/Enter the quantity/);
    expect(f['lines.1.requiredBy']).toMatch(/required-by date/);
    expect(f['lines.2.requiredBy']).toMatch(/already passed/);
    expect(f['lines.2.purpose']).toMatch(/Phase 4/);
    await t.pool.query(`UPDATE erp.product SET is_active = false, status_reason = 'DEMO' WHERE id = $1`, [p['EN31 Round Ø80']]);
    const r2 = await send('stores', 'POST', '/requisitions', { lines: [{ productId: p['EN31 Round Ø80'], quantity: '10', requiredBy: plusDays(today(), 3) }] });
    expect(r2.json().fields['lines.1.productId']).toMatch(/deactivated .*P12/);
    expect((await send('stores', 'POST', '/requisitions', { lines: [] })).json().fields.lines).toMatch(/at least one line/);
  });

  it('R02 — Exact decimals: a quantity sent as a JSON number is refused; kg keeps 3 decimals; more is refused with the rounded text', async () => {
    const r = await send('stores', 'POST', '/requisitions', { lines: [{ productId: p['EN31 Round Ø50'], quantity: 500.1, requiredBy: plusDays(today(), 3) }] });
    expect(r.json().fields['lines.1.quantity']).toMatch(/as text/);
    const r2 = await send('stores', 'POST', '/requisitions', { lines: [{ productId: p['EN31 Round Ø50'], quantity: '500.1255', requiredBy: plusDays(today(), 3) }] });
    expect(r2.json().fields['lines.1.quantity']).toMatch(/more than 3 decimals — round it to 500.126/);
  });

  it('R07 — Submitting takes the next PR number (PR/26-27/0001 …) from the numbering service; no approval is needed (owner, 12 Oct 2026)', async () => {
    const a = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '100' }]);
    const b = await requisition('sales', [{ product: 'EN31 Round Ø50', quantity: '100' }]);
    const na = (await send('owner', 'GET', `/requisitions/${a}`)).json().requisition.number as string;
    const nb = (await send('owner', 'GET', `/requisitions/${b}`)).json().requisition.number as string;
    expect(na).toMatch(/^PR\/\d\d-\d\d\/\d{4}$/);
    expect(Number(nb.slice(-4))).toBe(Number(na.slice(-4)) + 1);
    expect((await send('owner', 'GET', `/requisitions/${a}`)).json().requisition.progressLabel).toBe('Submitted');
    expect((await send('stores', 'POST', `/requisitions/${a}/submit`)).statusCode).toBe(409);
  });

  it('R01 — A draft is cancelled with a reason, never deleted; a submitted requisition is not changed', async () => {
    const id = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '5' }], false);
    expect((await send('stores', 'POST', `/requisitions/${id}/cancel`, { reason: '' })).statusCode).toBe(400);
    expect((await send('stores', 'POST', `/requisitions/${id}/cancel`, { reason: 'DEMO raised twice' })).statusCode).toBe(200);
    expect((await send('stores', 'GET', `/requisitions/${id}`)).json().requisition).toMatchObject({ status: 'cancelled', statusReason: 'DEMO raised twice' });
    const sub = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '5' }]);
    const put = await send('stores', 'PUT', `/requisitions/${sub}`, { lines: [{ productId: p['EN31 Round Ø50'], quantity: '6', requiredBy: plusDays(today(), 3) }] });
    expect(put.statusCode).toBe(409);
  });
});

describe('Purchase order (O01–O16)', () => {
  it('V09 / O03 — A purchase order for a vendor on purchase hold is refused; a Machining & Grinding vendor is not a material-purchase type (V05)', async () => {
    const line = [{ productId: p['EN31 Round Ø50'], quantity: '100', unit: 'kg' }];
    const held = await send('purchase', 'POST', '/purchase-orders', order('DEMO Held Supplier', line));
    expect(held.statusCode).toBe(400);
    expect(held.json().fields.vendorId).toMatch(/purchase hold .*V09/);
    const grinder = await send('purchase', 'POST', '/purchase-orders', order('DEMO Grinders', line));
    expect(grinder.json().fields.vendorId).toMatch(/material purchase.*V05/);
    const choices = (await send('purchase', 'GET', '/purchase-orders/vendor-choices')).json().vendors as { name: string; problem: string | null }[];
    expect(choices.find((c) => c.name === 'DEMO Held Supplier')?.problem).toMatch(/purchase hold/);
    expect(choices.some((c) => c.name === 'DEMO Grinders')).toBe(false);
    expect((await send('sales', 'POST', '/purchase-orders', order('DEMO Mumbai Alloys', line))).statusCode).toBe(403);
  });

  it('R05 / R06 / O01 — A PO from two requisitions: the rate starts blank, the last PO\'s vendor, rate and date are shown; a draft shows "being ordered", Confirm makes it ordered', async () => {
    const r1 = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '1000' }]);
    const r2 = await requisition('sales', [{ product: 'D2 Plate 20 thick', quantity: '500.5' }]);
    const open = (await send('purchase', 'GET', '/requisitions/open-lines')).json().lines as { id: number; requisitionId: number; free: string }[];
    const l1 = open.find((l) => l.requisitionId === r1)!;
    const l2 = open.find((l) => l.requisitionId === r2)!;
    expect(l1.free).toBe('1000');
    // A previous confirmed order of the same product, so a last rate exists.
    const prev = await draft('DEMO Gujarat Mills', [{ productId: p['EN31 Round Ø50'], quantity: '50', unit: 'kg', rate: '92.75', rateBasis: 'per_kg' }]);
    expect((await confirm(prev)).statusCode).toBe(200);
    const hint = (await send('purchase', 'GET', `/purchase-orders/last-rate?productId=${p['EN31 Round Ø50']}`)).json().last;
    expect(hint).toMatchObject({ vendor: 'DEMO Gujarat Mills', rate: '92.75', rateBasis: 'per_kg', poDate: today() });
    const id = await draft('DEMO Mumbai Alloys', [
      { requisitionLineId: l1.id, quantity: '600' },
      { requisitionLineId: l2.id, quantity: '500.5' },
    ]);
    const d = await detail(id);
    expect(d.lines.map((l: { rate: string | null }) => l.rate)).toEqual([null, null]); // O01: blank, never filled in
    expect(d.lines[0]).toMatchObject({ unit: 'kg', requisitionId: r1, weightKg: '600.000' });
    const rl = await reqLines(r1);
    expect(rl[0]).toMatchObject({ beingOrdered: '600', ordered: '0', balance: '1000', free: '400' });
    // Ordering more than is left is refused (R05) — the requisition asks 1000 kg, 600 are on this draft.
    const over = await send('purchase', 'POST', '/purchase-orders', order('DEMO Gujarat Mills', [{ requisitionLineId: l1.id, quantity: '400.001' }]));
    expect(over.json().fields['lines.1.quantity']).toMatch(/only 400 kg left to order .*R05/);
    // Fill the rates and weights, confirm.
    const put = await send('purchase', 'PUT', `/purchase-orders/${id}`, order('DEMO Mumbai Alloys', [
      { id: d.lines[0].id, requisitionLineId: l1.id, quantity: '600', rate: '95.50', rateBasis: 'per_kg' },
      { id: d.lines[1].id, requisitionLineId: l2.id, quantity: '500.5', rate: '140', rateBasis: 'per_kg' },
    ]));
    expect(put.statusCode, put.body).toBe(200);
    const c = await confirm(id);
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json().number).toMatch(/^PO\/\d\d-\d\d\/\d{4}$/);
    expect((await reqLines(r1))[0]).toMatchObject({ beingOrdered: '0', ordered: '600', balance: '400' });
    expect((await send('owner', 'GET', `/requisitions/${r1}`)).json().requisition.progressLabel).toBe('Partly ordered');
    expect((await send('owner', 'GET', `/requisitions/${r2}`)).json().requisition.progressLabel).toBe('Ordered');
  });

  it('R06 — "Still to order" (Dashboard, step 2d): 500 kg asked and 300 kg ordered still counts as Partly ordered; once all 500 kg are ordered it drops out', async () => {
    const toOrder = async () => {
      const r = (await send('stores', 'GET', '/requisitions?status=to_order&pageSize=200')).json() as { requisitions: { id: number; progress: string }[]; total: number };
      expect(r.requisitions.every((x) => x.progress === 'submitted' || x.progress === 'partly_ordered')).toBe(true);
      expect(r.total).toBe(r.requisitions.length);
      return r.requisitions;
    };
    const req = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '500' }]);
    expect((await toOrder()).find((x) => x.id === req)?.progress).toBe('submitted');
    const line = (await reqLines(req))[0]!;
    const first = await draft('DEMO Mumbai Alloys', [{ requisitionLineId: line.id, quantity: '300', rate: '95', rateBasis: 'per_kg' }]);
    expect((await confirm(first)).statusCode).toBe(200);
    expect(await reqLines(req)).toMatchObject([{ ordered: '300', balance: '200' }]);
    // 300 of 500 kg ordered: the balance of 200 kg is still to order, so it still counts.
    expect((await toOrder()).find((x) => x.id === req)?.progress).toBe('partly_ordered');
    const rest = await draft('DEMO Mumbai Alloys', [{ requisitionLineId: line.id, quantity: '200', rate: '95', rateBasis: 'per_kg' }]);
    expect((await confirm(rest)).statusCode).toBe(200);
    expect((await toOrder()).some((x) => x.id === req)).toBe(false);
    // The plain status filters are unchanged.
    expect((await send('stores', 'GET', '/requisitions?status=ordered&pageSize=200')).json().requisitions.some((x: { id: number }) => x.id === req)).toBe(true);
  });

  it('O05 / G13, G03 — GST per line from the HSN: CGST + SGST within Maharashtra, IGST from Gujarat; round-off to the rupee; exact decimals throughout', async () => {
    const lines = [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'bar', rate: '95.50', rateBasis: 'per_kg' }];
    const intra = await send('purchase', 'POST', '/purchase-orders/preview', { vendorId: v['DEMO Mumbai Alloys'], lines });
    expect(intra.json().lines[0]).toMatchObject({ weightKg: '847.739', amount: '80959.07', gstRate: '18.00', cgst: '7286.32', sgst: '7286.32', igst: '0.00' });
    expect(intra.json().totals).toMatchObject({ taxable: '80959.07', grandTotal: '95532', roundOff: '0.29' });
    expect(intra.json().lengths).toEqual(['5500']); // P09: the product's default mill length
    const inter = await send('purchase', 'POST', '/purchase-orders/preview', { vendorId: v['DEMO Gujarat Mills'], lines });
    expect(inter.json().lines[0]).toMatchObject({ cgst: '0.00', sgst: '0.00', igst: '14572.63' });
    expect(inter.json().totals).toMatchObject({ grandTotal: '95532', roundOff: '0.30' });
    // A rate as a JSON number was rounded before the server saw it: refused.
    const bad = await send('purchase', 'POST', '/purchase-orders/preview', { vendorId: v['DEMO Mumbai Alloys'], lines: [{ ...lines[0], rate: 95.5 }] });
    expect(bad.json().problems['lines.1.rate']).toMatch(/as text/);
  });

  it('O02 — Rate basis: per piece needs pieces, per metre is quantity × length × rate; the basis chosen is kept on the line for the GRN and bill', async () => {
    const pre = await send('purchase', 'POST', '/purchase-orders/preview', {
      vendorId: v['DEMO Mumbai Alloys'],
      lines: [
        { productId: p['EN31 Round Ø50'], quantity: '10', unit: 'bar', lengthMm: '6000', rate: '150', rateBasis: 'per_metre' },
        { productId: p['EN31 Round Ø50'], quantity: '10', unit: 'bar', rate: '8000', rateBasis: 'per_bar' },
        { productId: p['EN31 Round Ø50'], quantity: '100', unit: 'kg', rate: '8000', rateBasis: 'per_piece' },
      ],
    });
    expect(pre.json().lines.map((l: { amount: string | null }) => l.amount)).toEqual(['9000.00', '80000.00', null]);
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'bar', rate: '8000', rateBasis: 'per_bar' }]);
    expect((await detail(id)).lines[0]).toMatchObject({ rateBasis: 'per_bar', basisWord: '₹ per bar', lengthMm: '5500' });
  });

  it('O03 — Confirm refused when a kg line has no weight; every problem is listed in one place', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['D2 Plate 20 thick'], quantity: '2', unit: 'pcs', rate: '140', rateBasis: 'per_kg' }]);
    const d = await detail(id);
    expect(d.order.confirmProblems).toEqual(['Line 1 (D2 Plate 20 thick): a kg line needs its weight in kg.']);
    const c = await confirm(id);
    expect(c.statusCode).toBe(400);
    expect(c.json().fields.confirm).toMatch(/a kg line needs its weight/);
    expect((await detail(id)).order.status).toBe('draft');
    // A vendor put on hold after the draft was made: Confirm runs the same vendor check (O03, V09).
    const id2 = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await t.pool.query(`UPDATE erp.vendor SET purchase_hold = true, purchase_hold_reason = 'DEMO dispute' WHERE id = $1`, [v['DEMO Mumbai Alloys']]);
    try {
      const c2 = await confirm(id2);
      expect(c2.json().fields.confirm).toMatch(/on purchase hold/);
    } finally {
      await t.pool.query(`UPDATE erp.vendor SET purchase_hold = false, purchase_hold_reason = NULL WHERE id = $1`, [v['DEMO Mumbai Alloys']]);
    }
  });

  it('O09 — A refused Confirm takes no number (gap-free); Confirm needs the version that was on screen (013)', async () => {
    const before = (await t.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.document_number WHERE series_key = 'purchase_order'`)).rows[0]!.n;
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rateBasis: 'per_kg' }]);
    expect((await confirm(id)).statusCode).toBe(400);
    expect((await t.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.document_number WHERE series_key = 'purchase_order'`)).rows[0]!.n).toBe(before);
    const old = (await detail(id)).order.version;
    await send('purchase', 'PUT', `/purchase-orders/${id}`, order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]));
    const stale = await send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: old });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('changed_since_opened');
  });

  it('O04 — An above-limit order cannot be sent until an Owner approves exactly the version seen', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '6000', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const c = await confirm(id);
    expect(c.json()).toMatchObject({ approval: 'pending' });
    const d = await detail(id);
    expect(d.order).toMatchObject({ status: 'confirmed', approval: 'pending', approvalLabel: 'Waiting for the Owner', aboveLimit: true, approvalLimit: '500000.00' });
    expect(d.may).toMatchObject({ send: false, approve: false });
    const refused = await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/waits for an Owner’s approval .*O04/);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/approve`, { version: d.order.version })).statusCode).toBe(403);
    // The version the Owner opened is no longer current (the order was revised meanwhile): refused.
    const ownerSaw = (await detail(id, 'owner')).order.version;
    const rev = await send('purchase', 'POST', `/purchase-orders/${id}/revise`, { ...order('DEMO Mumbai Alloys', [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '6000', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]), reason: 'DEMO better price', version: d.order.version });
    expect(rev.statusCode, rev.body).toBe(200);
    const stale = await send('owner', 'POST', `/purchase-orders/${id}/approve`, { version: ownerSaw });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('This was changed after you opened it — please review again.');
    expect((await detail(id)).order.approval).toBe('pending');
    const ok = await send('owner', 'POST', `/purchase-orders/${id}/approve`, { version: (await detail(id, 'owner')).order.version });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'hand', note: 'DEMO handed to the driver' })).statusCode).toBe(200);
    const after = await detail(id);
    expect(after.order).toMatchObject({ status: 'sent', approval: 'approved', approvedBy: 'DEMO owner', sentVia: 'hand', sentBy: 'DEMO purchase' });
    expect(after.sends[0]).toMatchObject({ via: 'hand', recordedBy: 'DEMO purchase', note: 'DEMO handed to the driver', revision: 1 });
  });

  it('O04 — Within the limit Purchase confirms and sends on its own; an Owner sets the limit (company.settings)', async () => {
    expect((await send('purchase', 'PUT', '/purchase-settings', { approvalLimit: '100000', staffPct: '5' })).statusCode).toBe(403);
    expect((await send('owner', 'PUT', '/purchase-settings', { approvalLimit: 100000, staffPct: '5' })).json().fields.approvalLimit).toMatch(/amount/);
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    expect((await confirm(id)).json().approval).toBe('not_needed');
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'whatsapp' })).statusCode).toBe(200);
  });

  it('O14 — An Owner sets the two over-receipt limits (Purchase or Owner up to 5%, Owner only up to 10%); the Owner limit is never below the first', async () => {
    expect((await send('owner', 'PUT', '/purchase-settings', { approvalLimit: '500000', staffPct: '5', ownerPct: '3' })).json().fields.ownerPct).toMatch(/never below/);
    expect((await send('owner', 'PUT', '/purchase-settings', { approvalLimit: '500000.00', staffPct: '5', ownerPct: '10' })).statusCode).toBe(200);
    expect((await send('purchase', 'GET', '/purchase-settings')).json().settings).toMatchObject({ approvalLimit: '500000.00', staffPct: '5.00', ownerPct: '10.00', updatedBy: 'DEMO owner' });
  });

  it('O06 / O07 / O08 — Delivery defaults to the next working day (Sunday → Monday); later than the required-by date needs a reason; payment days from the vendor; freight terms; MTC tick', async () => {
    const defaults = (await send('purchase', 'GET', '/purchase-orders/defaults')).json();
    const next = plusDays(today(), 1);
    expect(defaults.deliveryDate).toBe(new Date(`${next}T00:00:00Z`).getUTCDay() === 0 ? plusDays(today(), 2) : next);
    const r = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '50', days: 2 }]);
    const line = (await reqLines(r))[0]!;
    const late = await send('purchase', 'POST', '/purchase-orders', order('DEMO Gujarat Mills', [{ requisitionLineId: line.id, quantity: '50' }], { deliveryDate: plusDays(today(), 9) }));
    expect(late.json().fields.deliveryLateReason).toMatch(/later than a requisition’s required-by date .*O06/);
    const id = await draft('DEMO Gujarat Mills', [{ requisitionLineId: line.id, quantity: '50', rate: '90', rateBasis: 'per_kg' }], { deliveryDate: plusDays(today(), 9), deliveryLateReason: 'DEMO mill rolling later', freightTerms: 'to_pay', mtcRequired: true });
    const d = await detail(id);
    expect(d.order).toMatchObject({ paymentDays: 30, freightTerms: 'to_pay', freightLabel: 'To-Pay', mtcRequired: true, deliveryLateReason: 'DEMO mill rolling later' });
    expect((await send('purchase', 'POST', '/purchase-orders', order('DEMO Gujarat Mills', [{ productId: p['EN31 Round Ø50'], quantity: '1' }], { freightTerms: 'free' }))).json().fields.freightTerms).toMatch(/Paid, To-Pay or Ex-works/);
  });

  it('O10 / O15 — Send: PDF, WhatsApp text, mark as sent with how and when; the requisition is never printed for the vendor', async () => {
    const r = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '20' }]);
    const rn = (await send('owner', 'GET', `/requisitions/${r}`)).json().requisition.number as string;
    const id = await draft('DEMO Mumbai Alloys', [{ requisitionLineId: (await reqLines(r))[0]!.id, quantity: '20', rate: '90', rateBasis: 'per_kg' }], { mtcRequired: true });
    expect((await confirm(id)).statusCode).toBe(200);
    const pdf = await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const text = (await send('purchase', 'GET', `/purchase-orders/${id}/whatsapp`)).json().text as string;
    expect(text).toMatch(/SUMAN STEELS INDIA LLP/);
    expect(text).toMatch(/MTC required/);
    expect(text).not.toContain(rn);
    const future = new Date(t.clock.now().getTime() + 3_600_000).toISOString();
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email', sentAt: future })).json().fields.sentAt).toMatch(/future/);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'fax' })).statusCode).toBe(400);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email' })).statusCode).toBe(200);
    expect((await detail(id)).sends[0]).toMatchObject({ via: 'email', viaLabel: 'By email', recordedBy: 'DEMO purchase' });
  });

  it('2D-LOGO — The purchase order PDF, draft and confirmed, carries the company’s official logo: the same 1000 × 1000 file the screens show', async () => {
    const logos = (pdf: Buffer) => {
      const raw = pdf.toString('latin1');
      return [...raw.matchAll(/\/Subtype \/Image[\s\S]{0,400}?>>/g)].filter((m) => /\/Width 1000\b/.test(m[0]) && /\/Height 1000\b/.test(m[0])).length;
    };
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '20', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send-draft`, { via: 'whatsapp', rateWording: 'as_negotiated' })).statusCode).toBe(200);
    const draftPdf = await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`);
    expect(draftPdf.statusCode, draftPdf.body).toBe(200);
    expect(logos(draftPdf.rawPayload), 'the draft PDF carries the logo once').toBe(1);
    expect((await confirm(id)).statusCode).toBe(200);
    const finalPdf = await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`);
    expect(finalPdf.statusCode).toBe(200);
    expect(logos(finalPdf.rawPayload), 'the confirmed PDF carries the logo once').toBe(1);
    // One file for the screens and the PDF: the web app's own logo.
    const { LOGO_FILE } = await import('../src/purchase/pdf.js');
    expect(LOGO_FILE.pathname).toMatch(/\/web\/public\/brand\/logo\.png$/);
  });

  it('O13 — Revision keeps history: Rev 1 with a reason, Rev 0 viewable; the vendor never changes; within the limit no approval', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '500', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    expect((await confirm(id)).statusCode).toBe(200);
    await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email' });
    const d = await detail(id);
    const changeVendor = await send('purchase', 'POST', `/purchase-orders/${id}/revise`, { ...order('DEMO Gujarat Mills', []), reason: 'x', version: d.order.version });
    expect(changeVendor.json().fields.vendorId).toMatch(/vendor cannot be changed .*O13/);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/revise`, { ...order('DEMO Mumbai Alloys', [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '600', unit: 'kg', rate: '98', rateBasis: 'per_kg' }]), reason: '', version: d.order.version })).statusCode).toBe(400);
    const rev = await send('purchase', 'POST', `/purchase-orders/${id}/revise`, {
      ...order('DEMO Mumbai Alloys', [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '600', unit: 'kg', rate: '98', rateBasis: 'per_kg' }]),
      reason: 'DEMO need 600 kg at ₹98',
      version: d.order.version,
    });
    expect(rev.statusCode, rev.body).toBe(200);
    expect(rev.json()).toMatchObject({ revision: 1, approval: 'not_needed' });
    const after = await detail(id);
    expect(after.order).toMatchObject({ revision: 1, revisionReason: 'DEMO need 600 kg at ₹98', status: 'confirmed', number: d.order.number });
    expect(after.revisions[0]).toMatchObject({ revision: 0, reason: 'DEMO need 600 kg at ₹98', revisedBy: 'DEMO purchase' });
    const rev0 = (await send('purchase', 'GET', `/purchase-orders/${id}/revisions/0`)).json().revision.snapshot;
    expect(rev0.lines[0]).toMatchObject({ quantity: '500.000', rate: '95.00' });
    expect(after.lines[0]).toMatchObject({ quantity: '600.000', rate: '98.00' });
  });

  it('O13 — A higher rate or quantity on an above-limit order needs the Owner\'s approval again', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '6000', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await confirm(id);
    await send('owner', 'POST', `/purchase-orders/${id}/approve`, { version: (await detail(id, 'owner')).order.version });
    const d = await detail(id);
    expect(d.order.approval).toBe('approved');
    const rev = await send('purchase', 'POST', `/purchase-orders/${id}/revise`, { ...order('DEMO Mumbai Alloys', [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '6000', unit: 'kg', rate: '91', rateBasis: 'per_kg' }]), reason: 'DEMO price up', version: d.order.version });
    expect(rev.json()).toMatchObject({ revision: 1, approval: 'pending' });
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email' })).statusCode).toBe(409);
  });

  it('O13 — A revision that changes the rate basis (per lot → per kg) and so crosses the limit needs the Owner\'s approval (Codex review)', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10000', unit: 'kg', rate: '100', rateBasis: 'per_lot' }]);
    expect((await confirm(id)).json().approval).toBe('not_needed');
    const d = await detail(id);
    const rev = await send('purchase', 'POST', `/purchase-orders/${id}/revise`, { ...order('DEMO Mumbai Alloys', [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '10000', unit: 'kg', rate: '100', rateBasis: 'per_kg' }]), reason: 'DEMO priced per kg after all', version: d.order.version });
    expect(rev.json()).toMatchObject({ revision: 1, approval: 'pending' });
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/send`, { via: 'email' })).statusCode).toBe(409);
  });

  it('O13 / O03 — A revision cannot leave a line without its rate or basis: a confirmed order stays complete (Codex review)', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await confirm(id);
    const d = await detail(id);
    const rev = await send('purchase', 'POST', `/purchase-orders/${id}/revise`, { ...order('DEMO Mumbai Alloys', [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '', rateBasis: 'per_kg' }]), reason: 'DEMO', version: d.order.version });
    expect(rev.statusCode).toBe(400);
    expect(rev.json().fields.confirm).toMatch(/enter the rate/);
    expect((await detail(id)).order).toMatchObject({ revision: 0 });
    expect((await detail(id)).lines[0].rate).toBe('90.00');
  });

  it('O10 — Without cost.view the WhatsApp text (it carries the rates) is refused, like the PDF (Codex review)', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await confirm(id);
    await t.pool.query(`DELETE FROM erp.role_permission WHERE permission_key = 'cost.view' AND role_id = (SELECT id FROM erp.role WHERE key = 'purchase')`);
    try {
      expect((await send('purchase', 'GET', `/purchase-orders/${id}/whatsapp`)).statusCode).toBe(403);
      expect((await send('purchase', 'GET', `/purchase-orders/${id}/order.pdf`)).statusCode).toBe(403);
    } finally {
      await t.pool.query(`INSERT INTO erp.role_permission (role_id, permission_key) SELECT id, 'cost.view' FROM erp.role WHERE key = 'purchase'`);
    }
    expect((await send('purchase', 'GET', `/purchase-orders/${id}/whatsapp`)).statusCode).toBe(200);
  });

  it('R05 — Two orders taking from the same requisition line at the same moment never order more than it asks (Codex review)', async () => {
    const r = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '100' }]);
    const line = (await reqLines(r))[0]!.id as number;
    const a = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '1', unit: 'kg' }]);
    const b = await draft('DEMO Gujarat Mills', [{ productId: p['EN31 Round Ø50'], quantity: '1', unit: 'kg' }]);
    const ca = await t.pool.connect();
    const cb = await t.pool.connect();
    const take = `INSERT INTO erp.purchase_order_line (po_id, line_no, product_id, requisition_line_id, quantity, unit, hsn_id)
                  SELECT $1, 2, product_id, id, 80, unit, (SELECT hsn_id FROM erp.product WHERE id = product_id) FROM erp.purchase_requisition_line WHERE id = $2`;
    try {
      await ca.query('BEGIN');
      await cb.query('BEGIN');
      await ca.query(take, [a, line]);
      await cb.query(take, [b, line]);
      await ca.query('SET CONSTRAINTS ALL IMMEDIATE');
      const second = cb.query('COMMIT').then(() => 'committed', (e: Error) => e.message);
      await ca.query('COMMIT');
      expect(await second).toMatch(/would come to 160 kg .*R05/);
    } finally {
      await ca.query('ROLLBACK').catch(() => undefined);
      await cb.query('ROLLBACK').catch(() => undefined);
      ca.release();
      cb.release();
    }
    expect((await reqLines(r))[0]).toMatchObject({ beingOrdered: '80', free: '20' });
  });

  it('O11 — Cancel needs a reason and keeps the number; refused once anything is received', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await confirm(id);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/cancel`, { reason: '' })).statusCode).toBe(400);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/cancel`, { reason: 'DEMO not needed' })).statusCode).toBe(200);
    const d = await detail(id);
    expect(d.order).toMatchObject({ status: 'cancelled', statusReason: 'DEMO not needed' });
    expect(d.order.number).toMatch(/^PO\//);
    expect((await t.pool.query(`SELECT status FROM erp.document_number WHERE formatted = $1`, [d.order.number])).rows[0].status).toBe('cancelled');
    const id2 = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await confirm(id2);
    await grn(id2, { 1: '4' });
    expect((await send('purchase', 'POST', `/purchase-orders/${id2}/cancel`, { reason: 'DEMO' })).json().error).toMatch(/A GRN has been posted against this order: it cannot be cancelled/);
  });

  it('O12 / R06 — Short-close only from Partially received; "back to the requisition" returns the unreceived balance, "close" does not', async () => {
    const r = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '1000' }, { product: 'D2 Plate 20 thick', quantity: '300' }]);
    const lines = await reqLines(r);
    const id = await draft('DEMO Mumbai Alloys', [
      { requisitionLineId: lines[0]!.id, quantity: '1000', rate: '95', rateBasis: 'per_kg' },
      { requisitionLineId: lines[1]!.id, quantity: '300', rate: '140', rateBasis: 'per_kg' },
    ]);
    await confirm(id);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/short-close`, { reason: 'DEMO', choice: 'return' })).statusCode).toBe(409);
    await grn(id, { 1: '300', 2: '300' });
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/short-close`, { reason: 'DEMO mill stopped', choice: '' })).json().fields.choice).toMatch(/back to the requisition/);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/short-close`, { reason: 'DEMO mill stopped Ø50', choice: 'return' })).statusCode).toBe(200);
    const after = await reqLines(r);
    expect(after[0]).toMatchObject({ ordered: '300', received: '300', balance: '700', free: '700' });
    expect(after[1]).toMatchObject({ ordered: '300', received: '300', balance: '0' });
    expect((await detail(id)).order).toMatchObject({ status: 'short_closed', statusLabel: 'Short-closed', shortCloseChoice: 'return' });
    // "Close it completely": the balance is not offered again.
    const r2 = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '100' }]);
    const id2 = await draft('DEMO Mumbai Alloys', [{ requisitionLineId: (await reqLines(r2))[0]!.id, quantity: '100', rate: '95', rateBasis: 'per_kg' }]);
    await confirm(id2);
    await grn(id2, { 1: '40' });
    expect((await send('purchase', 'POST', `/purchase-orders/${id2}/short-close`, { reason: 'DEMO enough', choice: 'close' })).statusCode).toBe(200);
    expect((await reqLines(r2))[0]).toMatchObject({ ordered: '100', received: '40', balance: '0' });
  });

  it('O12 / N05 — Less than ordered: the balance of one line stays open until Purchase closes it with a reason — back to the requisition, or closed', async () => {
    const r = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '1000' }, { product: 'D2 Plate 20 thick', quantity: '300' }]);
    const lines = await reqLines(r);
    const id = await draft('DEMO Mumbai Alloys', [
      { requisitionLineId: lines[0]!.id, quantity: '1000', rate: '95', rateBasis: 'per_kg' },
      { requisitionLineId: lines[1]!.id, quantity: '300', rate: '140', rateBasis: 'per_kg' },
    ]);
    await confirm(id);
    // Nothing has arrived yet: a line balance is not closed (the order is revised or short-closed instead).
    const before = await detail(id);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/lines/${before.lines[0].id}/close-balance`, { reason: 'DEMO', choice: 'close', version: before.order.version })).statusCode).toBe(409);
    await grn(id, { 1: '600', 2: '100' });
    const d = await detail(id);
    // The balance stays open on its own (keep the balance open).
    expect(d.lines[0]).toMatchObject({ received: '600', balance: '400', closed: '0', closeChoice: null, mayCloseBalance: true });
    // Stores does not close it; the reason and the choice are needed.
    expect((await send('stores', 'POST', `/purchase-orders/${id}/lines/${d.lines[0].id}/close-balance`, { reason: 'DEMO', choice: 'close', version: d.order.version })).statusCode).toBe(403);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/lines/${d.lines[0].id}/close-balance`, { reason: '', choice: 'close', version: d.order.version })).statusCode).toBe(400);
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/lines/${d.lines[0].id}/close-balance`, { reason: 'DEMO', choice: '', version: d.order.version })).json().fields.choice).toMatch(/back to the requisition, or close it/);
    // Line 1: the balance goes back to the requisition, to be ordered again.
    const back = await send('purchase', 'POST', `/purchase-orders/${id}/lines/${d.lines[0].id}/close-balance`, { reason: 'DEMO mill has no more Ø50', choice: 'return', version: d.order.version });
    expect(back.json(), back.body).toMatchObject({ ok: true, closed: '400', orderStatus: 'partially_received' });
    expect((await reqLines(r))[0]).toMatchObject({ ordered: '600', received: '600', balance: '400', free: '400' });
    const after = await detail(id);
    expect(after.lines[0]).toMatchObject({ closed: '400', closeChoice: 'return', closeReason: 'DEMO mill has no more Ø50', closedBy: 'DEMO purchase', balance: '0', mayCloseBalance: false });
    // A second close of the same line is refused.
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/lines/${d.lines[0].id}/close-balance`, { reason: 'DEMO', choice: 'close', version: after.order.version })).statusCode).toBe(409);
    // Line 2: closed completely; with no line open the order is Received.
    const shut = await send('owner', 'POST', `/purchase-orders/${id}/lines/${d.lines[1].id}/close-balance`, { reason: 'DEMO 100 kg is enough', choice: 'close', version: (await detail(id, 'owner')).order.version });
    expect(shut.json(), shut.body).toMatchObject({ closed: '200', orderStatus: 'received' });
    expect((await reqLines(r))[1]).toMatchObject({ ordered: '300', received: '100', balance: '0' });
    expect((await detail(id)).order.status).toBe('received');
    // Both closings are in the activity log with their reasons.
    const log = await t.pool.query(`SELECT reason FROM erp.activity_log WHERE table_name = 'purchase_order_line' AND action = 'update' AND reason LIKE 'DEMO%' ORDER BY id`);
    expect(log.rows.map((x: { reason: string }) => x.reason)).toEqual(expect.arrayContaining(['DEMO mill has no more Ø50', 'DEMO 100 kg is enough']));
    // The database refuses a close outside this route (second line of defence).
    await expect(t.pool.query(`UPDATE erp.purchase_order_line SET closed_qty = 1 WHERE id = $1`, [d.lines[0].id])).rejects.toThrow();
  });

  it('O12 — A line whose balance was closed keeps its choice when the whole order is later short-closed “back to the requisition”', async () => {
    const r = await requisition('stores', [{ product: 'EN31 Round Ø50', quantity: '500' }, { product: 'D2 Plate 20 thick', quantity: '200' }]);
    const lines = await reqLines(r);
    const id = await draft('DEMO Mumbai Alloys', [
      { requisitionLineId: lines[0]!.id, quantity: '500', rate: '95', rateBasis: 'per_kg' },
      { requisitionLineId: lines[1]!.id, quantity: '200', rate: '140', rateBasis: 'per_kg' },
    ]);
    await confirm(id);
    await grn(id, { 1: '300', 2: '50' });
    const d = await detail(id);
    // Line 1: the balance of 200 kg is closed — not to be ordered again.
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/lines/${d.lines[0].id}/close-balance`, { reason: 'DEMO enough Ø50', choice: 'close', version: d.order.version })).statusCode).toBe(200);
    // The whole order is then short-closed with “back to the requisition”: only line 2's balance goes back.
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/short-close`, { reason: 'DEMO mill stopped', choice: 'return' })).statusCode).toBe(200);
    const after = await detail(id);
    expect(after.lines.map((l: { returned: string; closeChoice: string | null }) => [l.returned, l.closeChoice])).toEqual([['0', 'close'], ['150', null]]);
    expect((await reqLines(r)).map((l) => [l.balance, l.free])).toEqual([['0', '0'], ['150', '150']]);
    // The database keeps the closed line's choice too.
    await expect(t.pool.query(`UPDATE erp.purchase_order_line SET returned_qty = 200 WHERE id = $1`, [d.lines[0].id])).rejects.toThrow();
  });

  it('O01 — Repeat order copies the vendor, products, quantities and rates into a new draft', async () => {
    const id = await draft('DEMO Gujarat Mills', [{ productId: p['EN31 Round Ø50'], quantity: '75.5', unit: 'kg', rate: '93.25', rateBasis: 'per_kg' }]);
    await confirm(id);
    const rep = await send('purchase', 'POST', `/purchase-orders/${id}/repeat`);
    expect(rep.statusCode, rep.body).toBe(201);
    const d = await detail(rep.json().id);
    expect(d.order).toMatchObject({ status: 'draft', vendor: 'DEMO Gujarat Mills', repeatOf: id });
    expect(d.lines[0]).toMatchObject({ quantity: '75.500', rate: '93.25', rateBasis: 'per_kg' });
  });

  it('O16 — The order register filters by status and approval and exports every matching row to Excel; View only sees no rates (cost.view)', async () => {
    const all = (await send('owner', 'GET', '/purchase-orders?pageSize=200')).json();
    expect(all.total).toBeGreaterThan(5);
    const pending = (await send('owner', 'GET', '/purchase-orders?approval=pending&pageSize=200')).json().orders as { approval: string }[];
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((o) => o.approval === 'pending')).toBe(true);
    const drafts = (await send('owner', 'GET', '/purchase-orders?status=draft&pageSize=200')).json().orders as { status: string; number: string | null }[];
    expect(drafts.every((o) => o.status === 'draft' && o.number === null)).toBe(true);
    const x = await send('owner', 'GET', '/purchase-orders/export.xlsx?status=confirmed');
    expect(x.statusCode).toBe(200);
    expect(x.headers['content-type']).toMatch(/spreadsheetml/);
    const viewer = (await send('viewer', 'GET', '/purchase-orders')).json();
    expect(viewer.orders[0].grandTotal).toBeNull();
    expect(viewer.may.money).toBe(false);
    expect((await send('owner', 'GET', '/purchase-orders')).json().orders[0].grandTotal).toMatch(/^\d+$/);
  });

  it('Permissions — every write is checked on the server: Stores cannot make, confirm or send an order; Purchase cannot approve or change the settings', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    for (const [m, u, b] of [['POST', '/purchase-orders', {}], ['PUT', `/purchase-orders/${id}`, {}], ['POST', `/purchase-orders/${id}/confirm`, {}], ['POST', `/purchase-orders/${id}/send`, { via: 'email' }],
      ['POST', `/purchase-orders/${id}/cancel`, { reason: 'x' }], ['POST', `/purchase-orders/${id}/revise`, {}], ['POST', `/purchase-orders/${id}/short-close`, {}], ['POST', `/purchase-orders/${id}/repeat`, {}]] as const) {
      expect((await send('stores', m, u, b)).statusCode, `${m} ${u}`).toBe(403);
    }
    expect((await send('purchase', 'POST', `/purchase-orders/${id}/approve`, {})).statusCode).toBe(403);
    expect((await send('viewer', 'POST', '/requisitions/1/submit')).statusCode).toBe(403);
  });

  it('History — a purchase order\'s History names the order, its lines and who confirmed it, in words', async () => {
    const id = await draft('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'kg', rate: '90', rateBasis: 'per_kg' }]);
    await confirm(id);
    const h = (await send('owner', 'GET', `/purchase-orders/${id}/history`)).json().entries as { recordLabel: string; userName: string }[];
    expect(h.some((e) => /^Purchase order PO\//.test(e.recordLabel))).toBe(true);
    expect(h.some((e) => /^Line 1 of order PO\//.test(e.recordLabel))).toBe(true);
    expect(h.every((e) => e.userName === 'DEMO purchase')).toBe(true);
  });
});

describe('P13 — auto requisition from the reorder level (stock comes in step 3b)', () => {
  it('P13 — With the step-3a stock stub nothing is proposed', async () => {
    expect(await proposeReorderLines(t.pool, NO_STOCK_YET)).toEqual([]);
  });
  it('P13 — With stock below the level (mm for bars, kg for plates) a line is proposed in the buying unit', async () => {
    const fake: StockSource = { stockOf: async () => new Map([[p['EN31 Round Ø50']!, '12000'], [p['D2 Plate 20 thick']!, '1500']]) };
    expect(await proposeReorderLines(t.pool, fake)).toEqual([{ productId: p['EN31 Round Ø50'], product: 'EN31 Round Ø50', quantity: '277.442', unit: 'kg', shortfall: '18000', shortfallUnit: 'mm' }]);
  });
});
