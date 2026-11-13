// Phase 3b1 — goods receipt (GRN), racks, stock pieces, the stock register and opening stock, through the server as
// the screens use them. Every test names the rule it proves (docs/blueprint/Purchase.md N01–N11, Q01, Q03–Q06, Q11,
// O09, O14; N04 for draft orders; RP04). Demo data only; money and weights always travel as text.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const v: Record<string, number> = {};
const p: Record<string, number> = {};
const rack: Record<string, number> = {};

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('DEMO weighbridge photo')]).toString('base64');

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['purchase', 'purchase'], ['stores', 'stores_dispatch'], ['head', 'accounts_head'], ['sales', 'sales'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
      ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now()), ('7225', 'HSN', 'DEMO Plates', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Cold work')`);
  const hsn = (c: string) => `(SELECT id FROM erp.hsn_code WHERE code = '${c}')`;
  const grade = (c: string) => `(SELECT id FROM erp.grade WHERE code = '${c}')`;
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) VALUES (${grade('EN31')}, 'ROUND', 50, ${hsn('7228')}), (${grade('EN31')}, 'ROUND', 80, ${hsn('7228')})`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product WHERE shape_code = 'ROUND'`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, thickness_mm, hsn_id) VALUES (${grade('D2')}, 'PLATE', 20, ${hsn('7225')})`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id) VALUES (${grade('EN31')}, 'RING', 200, 100, 50, ${hsn('7228')})`);
  for (const r of (await t.pool.query<{ id: number; l: string }>(`SELECT id::int AS id, erp.product_label(id) AS l FROM erp.product`)).rows) p[r.l] = r.id;
  const type = `ARRAY[erp.list_entry_id('vendor_type', 'Supplier')]`;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES
      ('DEMO Mumbai Alloys', ${type}, $1, 'AAKCM9106F', '27', 45), ('DEMO Pune Forgings', ${type}, $2, 'AAECM9101A', '27', 30)`,
  [gstin('27', 'AAKCM9106F'), gstin('27', 'AAECM9101A')]);
  for (const r of (await t.pool.query<{ id: number; n: string }>(`SELECT id::int AS id, legal_name AS n FROM erp.vendor`)).rows) v[r.n] = r.id;
  // O14 limits and the Q05 tolerance, as the Owner sets them in Purchase settings.
  const s = await send('owner', 'PUT', '/purchase-settings', { approvalLimit: '500000', staffPct: '5', ownerPct: '10', tolerancePct: '2' });
  expect(s.statusCode, s.body).toBe(200);
  for (const [code, name] of [['W-A/R01/C1', 'DEMO Rack 1, column 1'], ['W-A/R01/C2', 'DEMO Rack 1, column 2'], ['W-B/QC', 'DEMO QC bay']] as const) {
    const r = await send('stores', 'POST', '/racks', { code, name, area: 'DEMO Warehouse A' });
    expect(r.statusCode, r.body).toBe(201);
    rack[code] = r.json().id;
  }
});
afterAll(() => t?.close());

function send(who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
}
/** A direct database change as a signed-in user (the guards' second line of defence), rolled back. */
async function asUser<T>(userId: number, fn: (c: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const c = await t.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [String(userId)]);
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let challans = 0;
const challan = () => `DEMO-CH-${++challans}`;

/** A purchase order as Purchase makes it: confirmed (or left a draft). Returns the order and its line ids. */
async function order(vendor: string, lines: Record<string, unknown>[], confirm = true): Promise<{ id: number; lines: number[] }> {
  const r = await send('purchase', 'POST', '/purchase-orders', { vendorId: v[vendor], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines });
  expect(r.statusCode, r.body).toBe(201);
  const id = r.json().id as number;
  if (confirm) {
    const c = await send('purchase', 'POST', `/purchase-orders/${id}/confirm`, { version: (await po(id)).order.version });
    expect(c.statusCode, c.body).toBe(200);
  }
  return { id, lines: (await po(id)).lines.map((l: { id: number }) => l.id) };
}
const po = async (id: number) => (await send('purchase', 'GET', `/purchase-orders/${id}`)).json();
const grn = async (id: number, who = 'stores') => (await send(who, 'GET', `/grns/${id}`)).json();

/** Bars of the given lengths, all on one rack. */
const bars = (lengths: string[], r = 'W-A/R01/C1', extra: Record<string, unknown> = {}) => lengths.map((l) => ({ lengthMm: l, rackId: rack[r], ...extra }));

async function makeGrn(who: string, vendor: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}): Promise<number> {
  const r = await send(who, 'POST', '/grns', { vendorId: v[vendor], challanNo: challan(), challanDate: today(), lines, ...extra });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as number;
}
async function post(who: string, id: number) {
  return send(who, 'POST', `/grns/${id}/post`, { version: (await grn(id, who)).grn.version });
}

describe('Racks (Q11)', () => {
  it('Q11 — Stores keeps the rack list: a code like W-A/R12/C3, a name and an area; the same code twice is refused; Sales cannot add racks', async () => {
    const list = (await send('stores', 'GET', '/racks')).json();
    expect(list.racks.map((r: { code: string }) => r.code)).toEqual(['W-A/R01/C1', 'W-A/R01/C2', 'W-B/QC']);
    expect(list.may.manage).toBe(true);
    const again = await send('stores', 'POST', '/racks', { code: 'w-a/r01/c1', name: 'DEMO again', area: 'DEMO Warehouse A' });
    expect(again.json().fields.code).toMatch(/already in the rack list/);
    const bad = await send('stores', 'POST', '/racks', { code: 'Rack #1', name: '', area: '' });
    expect(Object.keys(bad.json().fields).sort()).toEqual(['area', 'code', 'name']);
    expect((await send('sales', 'POST', '/racks', { code: 'X1', name: 'DEMO', area: 'DEMO' })).statusCode).toBe(403);
  });

  it('Q11 — A rack is never deleted: deactivating needs a reason, and a deactivated rack cannot be chosen for a piece', async () => {
    const r = await send('stores', 'POST', '/racks', { code: 'W-Z/OLD', name: 'DEMO old rack', area: 'DEMO Yard' });
    const id = r.json().id as number;
    expect((await send('stores', 'POST', `/racks/${id}/deactivate`, {})).json().fields.reason).toMatch(/reason/);
    expect((await send('stores', 'POST', `/racks/${id}/deactivate`, { reason: 'DEMO rack removed' })).statusCode).toBe(200);
    expect((await send('stores', 'GET', '/racks')).json().racks.map((x: { code: string }) => x.code)).not.toContain('W-Z/OLD');
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const g = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '100', pieces: [{ lengthMm: '500', rackId: id }] }] });
    expect(g.json().fields['lines.1.pieces.1.rackId']).toMatch(/not in use/);
    expect((await t.pool.query('DELETE FROM erp.rack WHERE id = $1', [id]).catch((e: Error) => e)) instanceof Error).toBe(true);
  });
});

describe('Goods receipt (N01, O09, Q01, Q03, Q04, Q06)', () => {
  it('N01 — A GRN needs the vendor, the challan number and date; its lines come from that vendor’s open order lines only', async () => {
    const r = await send('stores', 'POST', '/grns', { lines: [] });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json().fields).sort()).toEqual(['challanDate', 'challanNo', 'vendorId']);
    const other = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '100', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const r2 = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: other.lines[0], actualWeightKg: '84.77', pieces: bars(['5500']) }] });
    expect(r2.json().fields['lines.1.poLineId']).toMatch(/this vendor’s open order lines/);
    const r3 = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: plusDays(today(), 1), lines: [] });
    expect(r3.json().fields.challanDate).toMatch(/after today/);
    const lines = (await send('stores', 'GET', `/grns/open-lines?vendorId=${v['DEMO Pune Forgings']}`)).json().lines;
    expect(lines[0]).toMatchObject({ poLineId: other.lines[0], ordered: '100', received: '0', balance: '100', rateBasis: 'per_kg', sizeKind: 'length' });
    // Stores sees no rates (cost.view).
    expect(lines[0].rate).toBeNull();
  });

  it('O09 / Q01 / Q06 — Receive part of an order, then the rest: each piece gets its number, the order shows what is received and the balance', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '500', unit: 'kg', rate: '95.50', rateBasis: 'per_kg' }]);
    // Three bars: two at the mill length (Nominal), one measured shorter.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '252', actualWeightKg: '250.000', heatNo: 'DEMO-H1', pieces: bars(['5500', '5500', '5300']) }]);
    const d = await grn(id);
    expect(d.grn).toMatchObject({ status: 'draft', number: null, problems: [], needsWeight: false, needsOver: null });
    expect(d.lines[0].pieces.map((x: { lengthMeasured: boolean }) => x.lengthMeasured)).toEqual([false, false, true]);
    const r = await post('stores', id);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: 'posted', number: expect.stringMatching(/^GRN\/\d\d-\d\d\/0001$/) });
    const after = await po(o.id);
    expect(after.order.status).toBe('partially_received');
    expect(after.lines[0]).toMatchObject({ received: '250' });
    // The pieces, numbered product code + running number, with Nominal / Measured lengths.
    const stock = (await send('owner', 'GET', `/stock?q=${encodeURIComponent('Round Ø50')}`)).json();
    expect(stock.pieces.map((x: { number: string }) => x.number)).toEqual([expect.stringMatching(/^P-\d{5}\/0001$/), expect.stringMatching(/\/0002$/), expect.stringMatching(/\/0003$/)]);
    expect(stock.pieces.map((x: { lengthLabel: string }) => x.lengthLabel)).toEqual(['Nominal', 'Nominal', 'Measured']);
    expect(stock.totals).toMatchObject({ pieces: '3', kg: '250.000', lengthMm: '16300.00' });
    // Q04: 250 kg split over the bars by length; the parts add up to exactly 250.000.
    const kg = stock.pieces.map((x: { weightKg: string }) => x.weightKg);
    expect(kg).toEqual(['84.356', '84.356', '81.288']);
    expect(stock.totals.value).toBe('23875.00');
    // The rest arrives: the order is received in full.
    const rest = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '250', pieces: bars(['5500', '5500', '5300'], 'W-A/R01/C2') }]);
    expect((await post('stores', rest)).json()).toMatchObject({ status: 'posted', number: expect.stringMatching(/\/0002$/) });
    expect((await po(o.id)).order.status).toBe('received');
    const all = (await send('owner', 'GET', `/stock?q=${encodeURIComponent('Round Ø50')}`)).json();
    expect(all.totals).toMatchObject({ pieces: '6', kg: '500.000' });
    expect(all.pieces.map((x: { number: string }) => x.number.slice(-4))).toEqual(['0001', '0002', '0003', '0004', '0005', '0006']);
  });

  it('Q04 — Weighed piece by piece: each piece’s own weight is kept; the line’s actual weight is their sum', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '400', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], splitMode: 'weighed', pieces: [{ lengthMm: '1000', weighedKg: '39.500', rackId: rack['W-A/R01/C1'] }, { lengthMm: '1000', weighedKg: '39.400', rackId: rack['W-A/R01/C1'] }] }]);
    expect((await post('stores', id)).json().status).toBe('posted');
    const stock = (await send('owner', 'GET', `/stock?q=${encodeURIComponent('Round Ø80')}`)).json();
    expect(stock.pieces.map((x: { weightKg: string }) => x.weightKg)).toEqual(['39.500', '39.400']);
    expect((await po(o.id)).lines[0].received).toBe('78.9');
  });

  it('Q01 — Small sizes in a bundle: several pieces under one number; without “Bundle” the count is refused', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Ring OD 200 × ID 100 × H 50'], quantity: '20', unit: 'pcs', rate: '1500', rateBasis: 'per_piece' }]);
    const r = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '92.5', pieces: [{ pieces: '10', rackId: rack['W-A/R01/C1'] }] }] });
    expect(r.json().fields['lines.1.pieces.1.pieces']).toMatch(/Bundle/);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], bundle: true, actualWeightKg: '92.5', vendorWeightKg: '92.5', pieces: [{ pieces: '10', rackId: rack['W-A/R01/C1'] }] }]);
    expect((await post('stores', id)).json().status).toBe('posted');
    const stock = (await send('owner', 'GET', `/stock?q=Ring`)).json();
    expect(stock.pieces).toHaveLength(1);
    expect(stock.pieces[0]).toMatchObject({ pieces: 10, weightKg: '92.500', lengthMm: null, value: '15000.00' });
    expect((await po(o.id)).lines[0].received).toBe('10');
  });

  it('Q03 — Exact decimals: a weight sent as a JSON number is refused; more than 3 decimals of kg is refused', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const base = { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today() };
    const r = await send('stores', 'POST', '/grns', { ...base, lines: [{ poLineId: o.lines[0], actualWeightKg: 39.5, pieces: bars(['1000']) }] });
    expect(r.json().fields['lines.1.actualWeightKg']).toMatch(/as text/);
    const r2 = await send('stores', 'POST', '/grns', { ...base, lines: [{ poLineId: o.lines[0], actualWeightKg: '39.5004', pieces: bars(['1000']) }] });
    expect(r2.json().fields['lines.1.actualWeightKg']).toMatch(/3 decimals/);
  });
});

describe('Challans, weights and over-receipt (N02, Q05, O14, N05)', () => {
  it('N02 — The same vendor + challan number is blocked within the financial year (spaces and capitals ignored); a match in an earlier year only warns', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '1000', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const line = { poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) };
    const first = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Pune Forgings'], challanNo: 'DEMO PF 101', challanDate: today(), lines: [line] });
    expect(first.statusCode).toBe(201);
    const again = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Pune Forgings'], challanNo: 'demo pf101', challanDate: today(), lines: [line] });
    expect(again.json().fields.challanNo).toMatch(/already on a draft GRN of the same financial year \(N02\)/);
    // Another vendor may use the same challan number.
    const other = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    expect((await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: 'DEMO PF 101', challanDate: today(), lines: [{ ...line, poLineId: other.lines[0] }] })).statusCode).toBe(201);
    // The same challan dated in the last financial year: allowed, with a warning on the GRN.
    const lastYear = plusDays(today(), -400);
    const old = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Pune Forgings'], challanNo: 'demo pf 101', challanDate: lastYear, lines: [line] });
    expect(old.statusCode, old.body).toBe(201);
    expect((await grn(old.json().id)).grn.challanWarnings[0]).toMatch(/earlier year, so it is allowed/);
    // The database refuses it too (second line of defence).
    const db = await t.pool.query(`SELECT count(*)::int AS n FROM erp.grn WHERE vendor_id = $1 AND challan_key = 'DEMOPF101' AND status <> 'cancelled'`, [v['DEMO Pune Forgings']]);
    expect(db.rows[0].n).toBe(2);
    await expect(t.pool.query(`UPDATE erp.grn SET challan_date = $2::date WHERE id = $1`, [old.json().id, today()])).rejects.toThrow();
  });

  it('Q05 — Outside the weight tolerance the GRN waits: a different person with permission approves it, only with the weighbridge photo', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // The vendor says 500 kg; we weigh 520 kg: 4% off, above the 2% tolerance.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '500', actualWeightKg: '520', pieces: bars(['6000', '6000', '1200']) }]);
    expect((await grn(id)).grn.weightOutside[0]).toMatchObject({ kind: 'vendor', diffPct: '4.00', tolerance: '2.00' });
    const r = await post('stores', id);
    expect(r.json()).toMatchObject({ status: 'waiting', needsWeight: true });
    expect((await po(o.id)).lines[0].received).toBe('0');
    // Stores cannot approve weights; the Accounts head can, but only with the photo.
    expect((await send('stores', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id)).grn.version })).statusCode).toBe(403);
    const noPhoto = await send('head', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'head')).grn.version });
    expect(noPhoto.json().fields.document).toMatch(/weighbridge photo/);
    const fake = await send('stores', 'POST', `/grns/${id}/documents`, { fileName: 'weighbridge.png', fileBase64: Buffer.from('not really a picture').toString('base64') });
    expect(fake.json().fields.document).toMatch(/checked by its content/);
    expect((await send('stores', 'POST', `/grns/${id}/documents`, { fileName: 'weighbridge.png', fileBase64: PNG })).statusCode).toBe(201);
    const d = await grn(id, 'head');
    expect(d.may.approveWeight).toBe(true);
    // Opening the photo is in the activity log.
    const file = await send('head', 'GET', `/grn-documents/${d.documents[0].id}/weighbridge.png`);
    expect(file.headers['content-type']).toBe('image/png');
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'grn_document' AND action = 'view'`)).rows[0].n).toBe(1);
    const ok = await send('head', 'POST', `/grns/${id}/approve-weight`, { version: d.grn.version, note: 'DEMO weighbridge slip checked' });
    expect(ok.json()).toMatchObject({ status: 'posted' });
    const after = await grn(id, 'owner');
    expect(after.grn).toMatchObject({ weightApproval: 'approved', weightApprovedBy: 'DEMO head', postedBy: 'DEMO head', submittedBy: 'DEMO stores' });
    expect((await po(o.id)).lines[0].received).toBe('520');
  });

  it('Q05 — The person who made or posts the GRN never approves its weight, even with the permission', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('head', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '100', actualWeightKg: '110', pieces: bars(['2800']) }]);
    expect((await post('head', id)).json().status).toBe('waiting');
    await send('head', 'POST', `/grns/${id}/documents`, { fileName: 'wb.png', fileBase64: PNG });
    const d = await grn(id, 'head');
    expect(d.may.approveWeight).toBe(false);
    const r = await send('head', 'POST', `/grns/${id}/approve-weight`, { version: d.grn.version });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/different person/);
    // The database refuses it as well.
    await expect(asUser(users.head!.id, (c) => c.query(`UPDATE erp.grn SET weight_approval = 'approved', weight_approved_by = $2, weight_approved_at = now() WHERE id = $1`, [id, users.head!.id]))).rejects.toThrow(/different person/);
    // The Owner may.
    expect((await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version })).json().status).toBe('posted');
  });

  it('O14 / N05 — Over-receipt in kg: up to the first limit Purchase (or an Owner) accepts; above it only an Owner; above the second limit nobody', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const line = (kg: string, length: string) => ({ poLineId: o.lines[0], vendorWeightKg: kg, actualWeightKg: kg, pieces: bars([length]) });
    // 104 kg of 100: 4% over — Stores posts, Purchase accepts.
    const a = await makeGrn('stores', 'DEMO Mumbai Alloys', [line('104', '2650')]);
    expect((await post('stores', a)).json()).toMatchObject({ status: 'waiting', needsWeight: false, needsOver: 'staff' });
    const ok = await send('purchase', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'purchase')).grn.version });
    expect(ok.json(), ok.body).toMatchObject({ status: 'posted' });
    expect((await grn(a, 'owner')).grn).toMatchObject({ overApproval: 'approved', overApprovedBy: 'DEMO purchase' });
    // A second order: 108 kg of 100 — 8%, above the first limit: only an Owner.
    const o2 = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const b = await makeGrn('purchase', 'DEMO Mumbai Alloys', [{ ...line('108', '2750'), poLineId: o2.lines[0] }]);
    expect((await post('purchase', b)).json()).toMatchObject({ status: 'waiting', needsOver: 'owner' });
    expect((await send('purchase', 'POST', `/grns/${b}/approve-over`, { version: (await grn(b, 'purchase')).grn.version })).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/grns/${b}/approve-over`, { version: (await grn(b, 'owner')).grn.version })).json().status).toBe('posted');
    // A third: 112 kg of 100 — 12%, above the Owner's 10%: cannot be posted at all.
    const o3 = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const c = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ ...line('112', '2850'), poLineId: o3.lines[0] }]);
    const r = await post('owner', c);
    expect(r.statusCode).toBe(400);
    expect(r.json().fields.post).toMatch(/above the limit of 10% — it cannot be accepted \(O14\)/);
  });

  it('O14 — Over-receipt in pieces follows the same two limits: 11 rings of 10 ordered (10%) waits for an Owner; the Owner posting it accepts it at once', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Ring OD 200 × ID 100 × H 50'], quantity: '10', unit: 'pcs', rate: '1500', rateBasis: 'per_piece' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], bundle: true, vendorWeightKg: '101.75', actualWeightKg: '101.75', pieces: [{ pieces: '11', rackId: rack['W-A/R01/C2'] }] }]);
    expect((await post('stores', id)).json()).toMatchObject({ status: 'waiting', needsOver: 'owner' });
    expect((await send('stores', 'POST', `/grns/${id}/reopen`, { reason: 'DEMO the Owner posts it himself', version: (await grn(id)).grn.version })).statusCode).toBe(200);
    expect((await post('owner', id)).json().status).toBe('posted');
    expect((await grn(id, 'owner')).grn).toMatchObject({ overApproval: 'approved', overApprovedBy: 'DEMO owner' });
    expect((await po(o.id)).lines[0].received).toBe('11');
  });

  it('N09 / O14 — The order is revised while the GRN waits: accepting the extra posts the GRN at the order’s current rate', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '104', actualWeightKg: '104', pieces: bars(['2650']) }]);
    expect((await post('stores', id)).json()).toMatchObject({ status: 'waiting', needsOver: 'staff' });
    const d = await po(o.id);
    const rev = await send('purchase', 'POST', `/purchase-orders/${o.id}/revise`, {
      vendorId: v['DEMO Mumbai Alloys'], deliveryDate: d.order.deliveryDate, deliveryLateReason: 'DEMO', paymentDays: '45', freightTerms: 'paid', mtcRequired: false,
      reason: 'DEMO vendor lowered the rate', version: d.order.version,
      lines: [{ id: d.lines[0].id, productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '95', rateBasis: 'per_kg' }],
    });
    expect(rev.statusCode, rev.body).toBe(200);
    const ok = await send('purchase', 'POST', `/grns/${id}/approve-over`, { version: (await grn(id, 'purchase')).grn.version });
    expect(ok.json(), ok.body).toMatchObject({ status: 'posted' });
    expect((await grn(id, 'owner')).lines[0]).toMatchObject({ rate: '95.00', value: '9880.00' });
  });

  it('Q05 / O14 — Taking a waiting GRN back to draft clears approvals only on the version the person saw: a stale “Take back” is refused', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '100', actualWeightKg: '104', pieces: bars(['2650']) }]);
    expect((await post('stores', id)).json()).toMatchObject({ status: 'waiting', needsWeight: true, needsOver: 'staff' });
    const seenByStores = (await grn(id)).grn.version;
    // Meanwhile Purchase accepts the extra (the weight still waits).
    expect((await send('purchase', 'POST', `/grns/${id}/approve-over`, { version: (await grn(id, 'purchase')).grn.version })).json().status).toBe('waiting');
    const stale = await send('stores', 'POST', `/grns/${id}/reopen`, { reason: 'DEMO re-weigh', version: seenByStores });
    expect(stale.statusCode).toBe(409);
    expect((await grn(id, 'owner')).grn).toMatchObject({ status: 'waiting', overApproval: 'approved' });
    expect((await send('stores', 'POST', `/grns/${id}/reopen`, { reason: 'DEMO re-weigh' })).statusCode).toBe(409);
    // The database refuses an unreviewed take-back too.
    await expect(asUser(users.stores!.id, (c) => c.query(`UPDATE erp.grn SET status = 'draft', weight_approval = 'not_needed', over_approval = 'not_needed', over_approved_by = NULL, over_approved_at = NULL WHERE id = $1`, [id]))).rejects.toThrow(/which version was reviewed/);
    expect((await send('stores', 'POST', `/grns/${id}/reopen`, { reason: 'DEMO re-weigh', version: (await grn(id)).grn.version })).statusCode).toBe(200);
  });

  it('N04 — An Owner’s view of a GRN covers the whole draft order it may confirm: a change to another line of that order after he opened it refuses his posting', async () => {
    const o = await order('DEMO Pune Forgings', [
      { productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '97', rateBasis: 'per_kg' },
      { productId: p['EN31 Round Ø50'], quantity: '100', unit: 'kg', rate: '95', rateBasis: 'per_kg' },
    ], false);
    const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '79', pieces: bars(['1000', '1000']) }]);
    const seen = (await grn(id, 'owner')).grn.version;
    const d = await po(o.id);
    const put = await send('purchase', 'PUT', `/purchase-orders/${o.id}`, {
      vendorId: v['DEMO Pune Forgings'], deliveryDate: d.order.deliveryDate, deliveryLateReason: 'DEMO', paymentDays: '', freightTerms: 'paid', mtcRequired: false, version: d.order.version,
      lines: [
        { id: d.lines[0].id, productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '97', rateBasis: 'per_kg' },
        { id: d.lines[1].id, productId: p['EN31 Round Ø50'], quantity: '9000', unit: 'kg', rate: '95', rateBasis: 'per_kg' },
      ],
    });
    expect(put.statusCode, put.body).toBe(200);
    const stale = await send('owner', 'POST', `/grns/${id}/post`, { version: seen });
    expect(stale.statusCode).toBe(409);
    expect((await po(o.id)).order.status).toBe('draft');
  });

  it('N09 — A per-lot price is shared over part deliveries: two deliveries of 5 bars of a ₹10,000 lot of 10 bars are valued ₹5,000 each, never ₹20,000', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '10', unit: 'bar', rate: '10000', rateBasis: 'per_lot' }]);
    const five = ['1000', '1000', '1000', '1000', '1000'];
    const a = await makeGrn('purchase', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '197.5', pieces: bars(five) }]);
    expect((await post('purchase', a)).json().status).toBe('posted');
    const b = await makeGrn('purchase', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '197.5', pieces: bars(five) }]);
    expect((await post('purchase', b)).json().status).toBe('posted');
    expect((await grn(a, 'owner')).lines[0].value).toBe('5000.00');
    expect((await grn(b, 'owner')).lines[0].value).toBe('5000.00');
    const total = await t.pool.query(`SELECT sum(sp.value)::text AS v FROM erp.stock_piece sp JOIN erp.grn_line l ON l.id = sp.grn_line_id WHERE l.po_line_id = $1`, [o.lines[0]]);
    expect(total.rows[0].v).toBe('10000.00');
  });

  it('N04 / N09 — A per-lot draft order received in two parts, then rated and confirmed: the lot is shared, not counted twice', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '4', unit: 'bar', rateBasis: 'per_lot' }], false);
    const a = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '79', pieces: bars(['1000', '1000']) }]);
    const b = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '79', pieces: bars(['1000', '1000']) }]);
    expect((await post('stores', a)).json().status).toBe('posted');
    expect((await post('stores', b)).json().status).toBe('posted');
    const d = await po(o.id);
    const put = await send('purchase', 'PUT', `/purchase-orders/${o.id}`, { vendorId: v['DEMO Pune Forgings'], deliveryDate: d.order.deliveryDate, deliveryLateReason: 'DEMO', paymentDays: '', freightTerms: 'paid', mtcRequired: false, version: d.order.version, lines: [{ id: d.lines[0].id, productId: p['EN31 Round Ø80'], quantity: '4', unit: 'bar', rate: '8000', rateBasis: 'per_lot' }] });
    expect(put.statusCode, put.body).toBe(200);
    expect((await send('purchase', 'POST', `/purchase-orders/${o.id}/confirm`, { version: (await po(o.id)).order.version })).statusCode).toBe(200);
    expect([(await grn(a, 'owner')).lines[0].value, (await grn(b, 'owner')).lines[0].value]).toEqual(['4000.00', '4000.00']);
  });

  it('O14 — An over-receipt accepted by Purchase that another receipt pushes above 5% waits again for an Owner; it is never posted on the old acceptance', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // GRN A: 104 kg (4% over) with the weight outside the tolerance; Purchase accepts the extra, the weight still waits.
    const a = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '100', actualWeightKg: '104', pieces: bars(['2650']) }]);
    expect((await post('stores', a)).json()).toMatchObject({ status: 'waiting', needsWeight: true, needsOver: 'staff' });
    expect((await send('purchase', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'purchase')).grn.version })).json().status).toBe('waiting');
    // GRN B: 2 kg more arrive and are posted (the Owner accepts his own 2%… of a full order).
    const b = await makeGrn('owner', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '2', actualWeightKg: '2', pieces: bars(['51']) }]);
    expect((await post('owner', b)).json().status).toBe('posted');
    // A is now 6% over in all: approving the weight does not post it; it waits for an Owner again.
    await send('stores', 'POST', `/grns/${a}/documents`, { fileName: 'wb.png', fileBase64: PNG });
    const w = await send('head', 'POST', `/grns/${a}/approve-weight`, { version: (await grn(a, 'head')).grn.version });
    expect(w.json(), w.body).toMatchObject({ status: 'waiting', needsOver: 'owner' });
    expect((await grn(a, 'owner')).grn).toMatchObject({ status: 'waiting', overApproval: 'pending', weightApproval: 'approved' });
    expect((await send('purchase', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'purchase')).grn.version })).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'owner')).grn.version })).json().status).toBe('posted');
  });

  it('Q01 — Piece numbers keep growing past 9999: the 10,000th piece of a product is …/10000, never …/1000 again', async () => {
    const r = await t.pool.query<{ a: string; b: string }>(`SELECT erp.piece_number($1, 999) AS a, erp.piece_number($1, 10000) AS b`, [p['EN31 Round Ø80']]);
    expect(r.rows[0]!.a).toMatch(/\/0999$/);
    expect(r.rows[0]!.b).toMatch(/\/10000$/);
  });

  it('Under-receipt — the order line stays open for the balance [PENDING owner question]', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '1000', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '84.77', pieces: bars(['5500']) }]);
    expect((await post('stores', id)).json().status).toBe('posted');
    const open = (await send('stores', 'GET', `/grns/open-lines?vendorId=${v['DEMO Pune Forgings']}`)).json().lines.find((l: { poLineId: number }) => l.poLineId === o.lines[0]);
    expect(open).toMatchObject({ received: '84.77', balance: '915.23' });
  });
});

describe('Posted, stock value and the register (O09, N08 lock, N09, RP04)', () => {
  it('N08 — A posted GRN is locked: it cannot be changed or cancelled (corrections come with reversals in 3b2)', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) }]);
    await post('stores', id);
    const d = await grn(id);
    expect(d.may).toMatchObject({ edit: false, post: false, cancel: false });
    expect((await send('stores', 'PUT', `/grns/${id}`, { vendorId: v['DEMO Mumbai Alloys'], challanNo: 'X', challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) }] })).statusCode).toBe(409);
    expect((await send('stores', 'POST', `/grns/${id}/cancel`, { reason: 'DEMO' })).statusCode).toBe(409);
    await expect(asUser(users.owner!.id, (c) => c.query(`UPDATE erp.grn SET note = 'DEMO' WHERE id = $1`, [id]))).rejects.toThrow(/never changes/);
    await expect(t.pool.query(`UPDATE erp.grn_line SET actual_weight_kg = 1 WHERE grn_id = $1`, [id])).rejects.toThrow();
  });

  it('N09 — Stock is valued at the order’s rate on the order’s basis; a different rate needs a reason and is flagged on the GRN', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '10', unit: 'bar', rate: '3000', rateBasis: 'per_bar' }]);
    const body = (rate: string, rateReason = '') => ({ vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '79', rate, rateReason, pieces: bars(['1000', '1000']) }] });
    const bad = await send('purchase', 'POST', '/grns', body('2900'));
    expect(bad.json().fields['lines.1.rateReason']).toMatch(/differs from the order’s ₹3000.00 — give the reason \(N09\)/);
    const r = await send('purchase', 'POST', '/grns', body('2900', 'DEMO vendor gave a discount on the challan'));
    expect(r.statusCode, r.body).toBe(201);
    const d = await grn(r.json().id, 'purchase');
    expect(d.lines[0]).toMatchObject({ rate: '2900.00', poRate: '3000.00', rateChanged: true, rateBasis: 'per_bar' });
    expect((await post('purchase', r.json().id)).json().status).toBe('posted');
    const stock = (await send('owner', 'GET', `/stock?q=${encodeURIComponent(d.grn.number ?? (await grn(r.json().id, 'owner')).grn.number)}`)).json();
    expect(stock.pieces.map((x: { value: string }) => x.value)).toEqual(['2900.00', '2900.00']);
    // Without "See purchase rates" (cost.view) Stores sees kg and pieces but no value.
    const blind = (await send('stores', 'GET', '/stock')).json();
    expect(blind.may.money).toBe(false);
    expect(blind.totals.value).toBeNull();
    expect(blind.pieces.every((x: { value: string | null; rate: string | null }) => x.value === null && x.rate === null)).toBe(true);
  });

  it('RP04 — Stock balances always equal the sum of the movements; a movement is never written, changed or deleted by hand', async () => {
    const sums = (await t.pool.query(`SELECT (SELECT sum(pieces) FROM erp.stock_movement)::text AS pcs, (SELECT sum(weight_kg) FROM erp.stock_movement)::text AS kg`)).rows[0];
    const all = (await send('owner', 'GET', '/stock?pageSize=200')).json();
    expect(all.totals.pieces).toBe(sums.pcs);
    expect(all.totals.kg).toBe(sums.kg);
    const anyMove = (await t.pool.query(`SELECT id, piece_id, rack_id FROM erp.stock_movement LIMIT 1`)).rows[0];
    await expect(t.pool.query(`UPDATE erp.stock_movement SET weight_kg = 1 WHERE id = $1`, [anyMove.id])).rejects.toThrow(/permanent/);
    await expect(t.pool.query(`DELETE FROM erp.stock_movement WHERE id = $1`, [anyMove.id])).rejects.toThrow(/permanent/);
    await expect(t.pool.query(`INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, grn_id) VALUES ($1, 'receipt', now()::date, 1, 1, 'main', $2, 1)`, [anyMove.piece_id, anyMove.rack_id])).rejects.toThrow(/only by the document/);
    await expect(t.pool.query(`UPDATE erp.stock_piece SET weight_kg = 1 WHERE id = $1`, [anyMove.piece_id])).rejects.toThrow(/never changes/);
    // The Excel export carries the same rows.
    const x = await send('owner', 'GET', '/stock/export.xlsx');
    expect(x.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets[0]!.rowCount - 1).toBe(all.total);
  });

  it('Stock enquiry — filters by shape, location, rack and status; the piece shows its movements', async () => {
    const byRack = (await send('stores', 'GET', `/stock?rackId=${rack['W-A/R01/C2']}`)).json();
    expect(byRack.pieces.length).toBeGreaterThan(0);
    expect(byRack.pieces.every((x: { rack: string }) => x.rack === 'W-A/R01/C2')).toBe(true);
    const rings = (await send('stores', 'GET', '/stock?shape=RING&status=bundle')).json();
    expect(rings.pieces.every((x: { shape: string; pieces: number }) => x.shape === 'Ring' && x.pieces > 1)).toBe(true);
    const nominal = (await send('stores', 'GET', '/stock?status=nominal')).json();
    expect(nominal.pieces.every((x: { lengthLabel: string }) => x.lengthLabel === 'Nominal')).toBe(true);
    const piece = (await send('stores', 'GET', `/stock/pieces/${byRack.pieces[0].id}`)).json();
    expect(piece.movements[0]).toMatchObject({ kind: 'receipt', kindLabel: 'Received', locationLabel: 'Main stock', rack: 'W-A/R01/C2' });
    expect(piece.piece.rate).toBeNull();
  });
});

describe('Receiving against a draft order, and without an order (N04, N03)', () => {
  it('N04 — A GRN against a draft order with every rate entered confirms the order: “Confirmed by GRN/… — name, date”', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '97', rateBasis: 'per_kg' }], false);
    expect((await po(o.id)).order.status).toBe('draft');
    const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '79', pieces: bars(['1000', '1000']) }]);
    const r = await post('stores', id);
    expect(r.json().status, r.body).toBe('posted');
    expect(r.json().poNotes[0]).toMatch(/confirmed as PO\/\d\d-\d\d\/\d{4} by GRN\/\d\d-\d\d\/\d{4} — DEMO stores, \d{4}-\d\d-\d\d/);
    const after = await po(o.id);
    expect(after.order).toMatchObject({ status: 'partially_received', number: expect.stringMatching(/^PO\//) });
    expect(after.order.note).toMatch(/Confirmed by GRN\/\d\d-\d\d\/\d{4} — DEMO stores, \d{4}-\d\d-\d\d/);
    expect((await grn(id, 'owner')).grn.poNote).toMatch(/confirmed as PO\//);
    const stock = (await send('owner', 'GET', `/stock?q=${encodeURIComponent((await grn(id, 'owner')).grn.number)}`)).json();
    expect(stock.totals).toMatchObject({ kg: '79.000', value: '7663.00', ratePending: 0 });
  });

  it('N04 — A GRN against a draft without rates posts with value “Rate pending”; once Purchase enters the rates and confirms, the stock value fills in', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '200', unit: 'kg' }], false);
    const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '169.540', pieces: bars(['5500', '5500']) }]);
    const r = await post('stores', id);
    expect(r.json().status, r.body).toBe('posted');
    expect(r.json().poNotes[0]).toMatch(/received — rate pending/);
    expect((await po(o.id)).order).toMatchObject({ status: 'draft' });
    expect((await grn(id, 'owner')).grn.ratePending).toBe(true);
    const pending = (await send('stores', 'GET', '/stock/rate-pending')).json().pieces;
    expect(pending).toHaveLength(2);
    expect(pending[0]).toMatchObject({ vendor: 'DEMO Pune Forgings', grnNumber: (await grn(id)).grn.number });
    expect((await send('owner', 'GET', '/stock?status=rate_pending')).json().totals).toMatchObject({ ratePending: 2, value: null });
    // Purchase enters the rate and confirms.
    const d = await po(o.id);
    const put = await send('purchase', 'PUT', `/purchase-orders/${o.id}`, { vendorId: v['DEMO Pune Forgings'], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, version: d.order.version, lines: [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '200', unit: 'kg', rate: '95.25', rateBasis: 'per_kg' }] });
    expect(put.statusCode, put.body).toBe(200);
    const c = await send('purchase', 'POST', `/purchase-orders/${o.id}/confirm`, { version: (await po(o.id)).order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect((await po(o.id)).order.status).toBe('partially_received');
    expect((await send('stores', 'GET', '/stock/rate-pending')).json().pieces).toHaveLength(0);
    const stock = (await send('owner', 'GET', `/stock?q=${encodeURIComponent((await grn(id, 'owner')).grn.number)}`)).json();
    expect(stock.pieces.map((x: { value: string }) => x.value)).toEqual(['8074.34', '8074.34']);
    expect(stock.totals.ratePending).toBe(0);
  });

  it('N03 — Receiving without an order is posted only after an Owner approves it in the ERP (on the version he saw)', async () => {
    const body = { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), withoutPo: true, noPoReason: 'DEMO urgent sample', lines: [{ productId: p['EN31 Round Ø80'], rate: '99', rateBasis: 'per_kg', actualWeightKg: '39.5', pieces: bars(['1000']) }] };
    const nope = await send('stores', 'POST', '/grns', { ...body, noPoReason: '' });
    expect(nope.json().fields.noPoReason).toMatch(/N03/);
    // Stores sees no rates, so Purchase records it.
    const r = await send('purchase', 'POST', '/grns', body);
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as number;
    const refused = await post('purchase', id);
    expect(refused.json().fields.post).toMatch(/needs an Owner's approval first \(N03\)/);
    expect((await send('purchase', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'purchase')).grn.version })).statusCode).toBe(403);
    const stale = (await grn(id, 'owner')).grn.version;
    await send('purchase', 'PUT', `/grns/${id}`, { ...body, challanNo: (await grn(id, 'purchase')).grn.challanNo, note: 'DEMO changed after the Owner opened it' });
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: stale })).statusCode).toBe(409);
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(200);
    expect((await post('purchase', id)).json().status).toBe('posted');
    expect((await grn(id, 'owner')).grn).toMatchObject({ noPoApprovedBy: 'DEMO owner', status: 'posted' });
  });
});

describe('Opening stock (N11)', () => {
  const row = (product: string, extra: Record<string, unknown> = {}) => ({ productId: p[product], pieces: '1', lengthMm: '2500', weightKg: '38.530', rate: '92.50', location: 'main', rackId: rack['W-A/R01/C1'], heatNo: 'DEMO-OH1', mtcRef: 'DEMO-MTC-1', ...extra });

  it('N11 — Each row needs the product, its size, a weight, a rate above 0 and a rack; heat number and MTC are optional and listed as missing', async () => {
    const bad = await send('head', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50', { rate: '0', rackId: '' }), row('EN31 Ring OD 200 × ID 100 × H 50', { lengthMm: '100' }), row('D2 Plate 20 thick', { widthMm: '' })] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toMatchObject({ 'lines.1.rate': expect.stringMatching(/above 0 \(N11\)/), 'lines.1.rackId': expect.stringMatching(/Q11/), 'lines.2.lengthMm': expect.stringMatching(/fixed size/), 'lines.3.widthMm': expect.stringMatching(/width/) });
    expect((await send('head', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50', { weightKg: 38.53 })] })).json().fields['lines.1.weightKg']).toMatch(/as text/);
    // Stores and Sales do not enter opening stock.
    expect((await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50')] })).statusCode).toBe(403);
    const r = await send('head', 'POST', '/opening-stock', { lines: [
      row('EN31 Round Ø50'),
      row('D2 Plate 20 thick', { widthMm: '300', lengthMm: '500', weightKg: '23.550', heatNo: '', mtcRef: '' }),
      row('EN31 Ring OD 200 × ID 100 × H 50', { pieces: '4', lengthMm: '', weightKg: '37.000', rackId: rack['W-A/R01/C2'] }),
    ] });
    expect(r.statusCode, r.body).toBe(201);
    const d = (await send('head', 'GET', `/opening-stock/${r.json().id}`)).json();
    expect(d.batch).toMatchObject({ status: 'draft', missingCount: 1, totals: { kg: '99.080', value: '9164.91', pieces: '6' } });
    expect(d.lines[1].missing).toEqual(['Heat number missing', 'MTC missing']);
    expect(d.may).toMatchObject({ edit: true, approve: false });
  });

  it('N11 — Opening stock counts only after an Owner approves the batch he reviewed; then each row gets its piece number', async () => {
    const id = (await send('head', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180' }), row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180' })] })).json().id as number;
    const before = (await send('owner', 'GET', '/stock?q=Round Ø80')).json().totals.pieces;
    // The Accounts head enters but does not approve.
    expect((await send('head', 'POST', `/opening-stock/${id}/approve`, { version: 'x' })).statusCode).toBe(403);
    const seen = (await send('owner', 'GET', `/opening-stock/${id}`)).json();
    expect(seen.may.approve).toBe(true);
    // A change after the Owner opened it: his approval is refused until he looks again.
    await send('head', 'PUT', `/opening-stock/${id}`, { lines: [row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180' }), row('EN31 Round Ø80', { lengthMm: '1600', weightKg: '63.120' })] });
    expect((await send('owner', 'POST', `/opening-stock/${id}/approve`, { version: seen.batch.version })).statusCode).toBe(409);
    const again = (await send('owner', 'GET', `/opening-stock/${id}`)).json();
    const ok = await send('owner', 'POST', `/opening-stock/${id}/approve`, { version: again.batch.version });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().pieces).toBe(2);
    const after = (await send('owner', 'GET', `/opening-stock/${id}`)).json();
    expect(after.batch).toMatchObject({ status: 'approved', approvedBy: 'DEMO owner' });
    expect(after.lines.map((l: { pieceNumber: string }) => l.pieceNumber)).toEqual([expect.stringMatching(/^P-\d{5}\/\d{4}$/), expect.stringMatching(/^P-\d{5}\/\d{4}$/)]);
    const stock = (await send('owner', 'GET', '/stock?q=Round Ø80&pageSize=200')).json();
    expect(Number(stock.totals.pieces) - Number(before)).toBe(2);
    const opening = stock.pieces.filter((x: { sourceLabel: string }) => x.sourceLabel === 'Opening stock');
    expect(opening.map((x: { lengthLabel: string; value: string }) => [x.lengthLabel, x.value])).toEqual([['Measured', '5474.15'], ['Measured', '5838.60']]);
    // An approved batch never changes.
    expect((await send('head', 'PUT', `/opening-stock/${id}`, { lines: [row('EN31 Round Ø80')] })).statusCode).toBe(409);
    expect((await send('head', 'POST', `/opening-stock/${id}/cancel`, { reason: 'DEMO' })).statusCode).toBe(409);
  });

  it('N11 — Opening stock from Excel: Check shows each problem row with a plain reason; Import makes exactly the green rows into one draft batch for the Owner', async () => {
    const tpl = await send('head', 'GET', '/imports/opening-stock/template.xlsx');
    expect(tpl.statusCode).toBe(200);
    const code = (await t.pool.query<{ code: string }>(`SELECT code FROM erp.product WHERE id = $1`, [p['EN31 Round Ø50']])).rows[0]!.code;
    const ring = (await t.pool.query<{ code: string }>(`SELECT code FROM erp.product WHERE id = $1`, [p['EN31 Ring OD 200 × ID 100 × H 50']])).rows[0]!.code;
    const headers = ['Product code', 'Pieces', 'Length (mm)', 'Width (mm) — plates only', 'Weight (kg)', 'Rate (₹ per kg)', 'Location', 'Rack code', 'Heat number', 'MTC reference'];
    const rows = [
      [code, '1', '3000', '', '46.230', '95.50', 'Main stock', 'w-a/r01/c1', 'DEMO-H9', ''],
      [code, '1', '3000', '', '46.230', '0', 'Main stock', 'W-A/R01/C1', '', ''],
      [code, '1', '3000', '', '46.230', '95.50', 'Main stock', 'W-Q/NONE', '', ''],
      ['P-99999', '1', '3000', '', '46.230', '95.50', '', 'W-A/R01/C1', '', ''],
      [ring, '2', '50', '', '18.500', '120', 'QC hold', 'W-B/QC', '', ''],
      [ring, '2', '', '', '18.500', '120', 'qc hold', 'W-B/QC', 'DEMO-H10', 'DEMO-MTC-10'],
    ];
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Opening stock');
    ws.addRow(headers);
    for (const r of rows) ws.addRow(r);
    const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const check = (await send('head', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).json();
    expect(check.counts).toMatchObject({ ready: 2, problem: 4 });
    const reason = (n: number) => check.rows.find((r: { rowNumber: number }) => r.rowNumber === n).reasons.join(' ');
    expect(reason(3)).toMatch(/above 0 \(N11\)/);
    expect(reason(4)).toMatch(/No rack W-Q\/NONE in use/);
    expect(reason(5)).toMatch(/No product P-99999/);
    expect(reason(6)).toMatch(/fixed size/);
    expect(check.rows.find((r: { rowNumber: number }) => r.rowNumber === 2).note).toBe('MTC missing');
    // Stores (no stock.adjust.enter, no master.import) cannot import it.
    expect((await send('stores', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).statusCode).toBe(403);
    const commit = await send('head', 'POST', '/imports/opening-stock/commit', { fileName: 'DEMO-opening.xlsx', fileBase64, checkToken: check.checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    expect(commit.json()).toMatchObject({ imported: 2, problems: 4 });
    const batch = (await send('owner', 'GET', `/opening-stock/${commit.json().openingBatchId}`)).json();
    expect(batch.batch).toMatchObject({ status: 'draft', source: 'import', fileName: 'DEMO-opening.xlsx' });
    expect(batch.lines.map((l: { rack: string; location: string; pieces: number }) => [l.rack, l.location, l.pieces])).toEqual([['W-A/R01/C1', 'main', 1], ['W-B/QC', 'qc_hold', 2]]);
    expect((await send('owner', 'POST', `/opening-stock/${batch.batch.id}/approve`, { version: batch.batch.version })).json().pieces).toBe(2);
    // The same file again would count the stock twice: Check already says so, and Import (the same check) saves nothing.
    const again = (await send('head', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).json();
    expect(again.counts).toMatchObject({ ready: 0, exists: 2, problem: 4 });
    expect(again.rows.find((r: { status: string }) => r.status === 'exists').note).toMatch(/Already imported from DEMO-opening.xlsx as opening-stock batch #\d+ \(approved\)/);
    const twice = await send('head', 'POST', '/imports/opening-stock/commit', { fileName: 'DEMO-opening.xlsx', fileBase64, checkToken: again.checkToken });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toMatch(/no rows ready/);
    // Only Main stock is ever sellable: the QC-hold bundle is shown in its own location.
    const qc = (await send('owner', 'GET', '/stock?location=qc_hold')).json();
    expect(qc.pieces.map((x: { locationLabel: string; pieces: number }) => [x.locationLabel, x.pieces])).toEqual([['QC hold', 2]]);
  });
});
