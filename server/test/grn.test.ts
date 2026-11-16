// Phase 3b1 — goods receipt (GRN), racks, stock pieces, the stock register and opening stock, through the server as
// the screens use them. Every test names the rule it proves (docs/blueprint/Purchase.md N01–N11, Q01, Q03–Q06, Q11,
// O09, O12, O14; N04 for draft orders; RP04; Masters P01 bar numbers). Demo data only; money and weights always travel as text.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstin } from './partyFixtures.js';
import { MONEY_KEYS, redactMoney } from '../src/money/redact.js';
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
  // O14 limits and the Q05 tolerances and upper limit, as the Owner sets them in Purchase settings.
  const s = await send('owner', 'PUT', '/purchase-settings', { approvalLimit: '500000', staffPct: '5', ownerPct: '10', tolerancePct: '2', calcTolerancePct: '2', weightLimitPct: '5' });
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
async function order(vendor: string, lines: Record<string, unknown>[], confirm = true, mtcRequired = false): Promise<{ id: number; lines: number[] }> {
  const r = await send('purchase', 'POST', '/purchase-orders', { vendorId: v[vendor], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired, lines });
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
const yymmdd = () => today().slice(2).replaceAll('-', '');
const serial = (n: string) => Number(n.slice(6));

/** Stores adds one bar to a line of an open GRN, as on the screen ("Add bar"): it gets its number at once. */
async function addBar(who: string, id: number, lineId: number, bar: Record<string, unknown>) {
  return send(who, 'POST', `/grns/${id}/lines/${lineId}/bars`, bar);
}
/** A GRN as Stores records it: the header and lines saved first, then each bar added one by one. */
async function makeGrn(who: string, vendor: string, lines: Record<string, unknown>[], extra: Record<string, unknown> = {}): Promise<number> {
  const r = await send(who, 'POST', '/grns', { vendorId: v[vendor], challanNo: challan(), challanDate: today(), lines: lines.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k !== 'pieces'))), ...extra });
  expect(r.statusCode, r.body).toBe(201);
  const id = r.json().id as number;
  const d = await grn(id, who);
  for (const [i, l] of lines.entries()) {
    for (const b of (l.pieces as Record<string, unknown>[] | undefined) ?? []) {
      const a = await addBar(who, id, d.lines[i].id, b);
      expect(a.statusCode, a.body).toBe(201);
    }
  }
  return id;
}
async function post(who: string, id: number, weightReason?: string) {
  return send(who, 'POST', `/grns/${id}/post`, { version: (await grn(id, who)).grn.version, ...(weightReason ? { weightReason } : {}) });
}
const photo = (id: number) => send('stores', 'POST', `/grns/${id}/documents`, { fileName: 'weighbridge.png', fileBase64: PNG });
const alerts = async (id: number) => (await t.pool.query<{ message: string }>(`SELECT message FROM erp.owner_alert WHERE ref_table = 'grn' AND ref_id = $1 ORDER BY id`, [id])).rows.map((r) => r.message);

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
    const g = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '100' }]);
    const b = await addBar('stores', g, (await grn(g)).lines[0].id, { lengthMm: '500', rackId: id });
    expect(b.json().fields['bar.rackId']).toMatch(/not in use/);
    expect((await t.pool.query('DELETE FROM erp.rack WHERE id = $1', [id]).catch((e: Error) => e)) instanceof Error).toBe(true);
  });
});

describe('Goods receipt (N01, O09, Q01, Q03, Q04, Q06)', () => {
  it('N01 — A GRN needs the vendor, the challan number and date; its lines come from that vendor’s open order lines only', async () => {
    const r = await send('stores', 'POST', '/grns', { lines: [] });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json().fields).sort()).toEqual(['challanDate', 'challanNo', 'vendorId']);
    const other = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '100', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const r2 = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: other.lines[0], actualWeightKg: '84.77' }] });
    expect(r2.json().fields['lines.1.poLineId']).toMatch(/this vendor’s open order lines/);
    const r3 = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: plusDays(today(), 1), lines: [] });
    expect(r3.json().fields.challanDate).toMatch(/after today/);
    const lines = (await send('stores', 'GET', `/grns/open-lines?vendorId=${v['DEMO Pune Forgings']}`)).json().lines;
    expect(lines[0]).toMatchObject({ poLineId: other.lines[0], ordered: '100', received: '0', balance: '100', rateBasis: 'per_kg', sizeKind: 'length' });
    // Stores sees no rates (cost.view).
    expect(lines[0].rate).toBeNull();
  });

  it('O09 / Q01 / Q06 — Receive part of an order, then the rest: each bar gets its number, the order shows what is received and the balance', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '500', unit: 'kg', rate: '95.50', rateBasis: 'per_kg' }]);
    // Three bars, each at its measured length.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '252', actualWeightKg: '250.000', heatNo: 'DEMO-H1', pieces: bars(['5500', '5500', '5300']) }]);
    const d = await grn(id);
    expect(d.grn).toMatchObject({ status: 'draft', number: null, problems: [], needsWeight: null, needsOver: null });
    expect(d.lines[0].pieces.map((x: { barNumber: string }) => x.barNumber)).toEqual([expect.stringMatching(new RegExp(`^${yymmdd()}\\d{3}$`)), expect.anything(), expect.anything()]);
    const r = await post('stores', id);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: 'posted', number: expect.stringMatching(/^GRN\/\d\d-\d\d\/0001$/) });
    const after = await po(o.id);
    expect(after.order.status).toBe('partially_received');
    expect(after.lines[0]).toMatchObject({ received: '250' });
    // The stock pieces carry the bar numbers given at "Add bar", with the measured lengths.
    const stock = (await send('owner', 'GET', `/stock?q=${encodeURIComponent('Round Ø50')}`)).json();
    expect(stock.pieces.map((x: { number: string }) => x.number)).toEqual(d.lines[0].pieces.map((x: { barNumber: string }) => x.barNumber));
    expect(stock.pieces.map((x: { lengthLabel: string }) => x.lengthLabel)).toEqual(['Measured', 'Measured', 'Measured']);
    expect(stock.totals).toMatchObject({ pieces: '3', kg: '250.000', lengthMm: '16300.00' });
    // Q04: 250 kg split over the bars by calculated weight; the parts add up to exactly 250.000.
    const kg = stock.pieces.map((x: { weightKg: string }) => x.weightKg);
    expect(kg).toEqual(['84.356', '84.356', '81.288']);
    expect(stock.totals.value).toBe('23875.00');
    // The rest arrives: the order is received in full.
    const rest = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '250', pieces: bars(['5500', '5500', '5300'], 'W-A/R01/C2') }]);
    expect((await post('stores', rest)).json()).toMatchObject({ status: 'posted', number: expect.stringMatching(/\/0002$/) });
    expect((await po(o.id)).order.status).toBe('received');
    const all = (await send('owner', 'GET', `/stock?q=${encodeURIComponent('Round Ø50')}`)).json();
    expect(all.totals).toMatchObject({ pieces: '6', kg: '500.000' });
    // One running serial for the day: six bars in a row, no number twice.
    const serials = all.pieces.map((x: { number: string }) => serial(x.number));
    expect(serials).toEqual(serials.map((_: number, i: number) => serials[0] + i));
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
    const plain = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '92.5' }]);
    const r = await addBar('stores', plain, (await grn(plain)).lines[0].id, { pieces: '10', rackId: rack['W-A/R01/C1'] });
    expect(r.json().fields['bar.pieces']).toMatch(/Bundle/);
    expect((await send('stores', 'POST', `/grns/${plain}/cancel`, { reason: 'DEMO entered without Bundle' })).statusCode).toBe(200);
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
    const r = await send('stores', 'POST', '/grns', { ...base, lines: [{ poLineId: o.lines[0], actualWeightKg: 39.5 }] });
    expect(r.json().fields['lines.1.actualWeightKg']).toMatch(/as text/);
    const r2 = await send('stores', 'POST', '/grns', { ...base, lines: [{ poLineId: o.lines[0], actualWeightKg: '39.5004' }] });
    expect(r2.json().fields['lines.1.actualWeightKg']).toMatch(/3 decimals/);
  });
});

describe('Challans, weights and over-receipt (N02, Q05, O14, N05)', () => {
  it('N02 — The same vendor + challan number is blocked within the financial year (spaces and capitals ignored); a match in an earlier year only warns', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '1000', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const line = { poLineId: o.lines[0], actualWeightKg: '39.5' };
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

  it('Q05 — Within both tolerances the GRN posts at once; the three weights and both differences are shown side by side', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // Vendor 515 kg, weighed 514 kg, calculated from the measured lengths 514.93 kg.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '515', actualWeightKg: '514', pieces: bars(['6000', '6000', '1050']) }]);
    const c = (await grn(id)).grn.weightChecks[0];
    expect(c).toMatchObject({ actual: '514.000', vendor: '515.000', vendorDiffPct: '-0.19', level: 'ok', vendorTolerance: '2.00', calcTolerance: '2.00', limitPct: '5.00' });
    expect(c.calc).toMatch(/^514\.9\d\d$/);
    expect((await post('stores', id)).json().status).toBe('posted');
    expect((await grn(id, 'owner')).lines[0].weightReview).toBe('not_needed');
  });

  it('Q05 — Above the tolerance, up to the upper limit: Stores posts with a reason and the weighbridge photo; the stock is usable; the Owner is alerted and marks it “Claim from vendor”', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // The vendor says 500 kg; we weigh 515 kg: 3% off — above the 2% tolerance, within the 5% limit.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '500', actualWeightKg: '515', pieces: bars(['6000', '6000', '1050']) }]);
    const d = await grn(id);
    expect(d.grn).toMatchObject({ needsWeight: 'difference' });
    expect(d.grn.weightChecks[0]).toMatchObject({ vendorDiffPct: '3.00', level: 'difference' });
    // Purchase has no permission to post a weight difference.
    const purchase = await post('purchase', id, 'DEMO');
    expect(purchase.statusCode).toBe(403);
    expect(purchase.json().error).toMatch(/Stores, an Owner or the Accounts head/);
    // Stores needs the reason and the photo.
    const bare = await post('stores', id);
    expect(bare.statusCode).toBe(400);
    expect(Object.keys(bare.json().fields).sort()).toEqual(['document', 'weightReason']);
    const fake = await send('stores', 'POST', `/grns/${id}/documents`, { fileName: 'weighbridge.png', fileBase64: Buffer.from('not really a picture').toString('base64') });
    expect(fake.json().fields.document).toMatch(/checked by its content/);
    expect((await photo(id)).statusCode).toBe(201);
    const r = await post('stores', id, 'DEMO weighbridge slip shows 515 kg');
    expect(r.json(), r.body).toMatchObject({ status: 'posted' });
    // The stock is usable at once, at the weight we weighed.
    expect((await po(o.id)).lines[0].received).toBe('515');
    const after = await grn(id, 'owner');
    expect(after.grn).toMatchObject({ weightApproval: 'approved', weightLevel: 'difference', weightApprovedBy: 'DEMO stores', weightNote: 'DEMO weighbridge slip shows 515 kg' });
    expect(after.lines[0]).toMatchObject({ weightReview: 'pending', mayReview: true });
    // The Owner is alerted at once, with the three weights and both differences.
    const [alert] = await alerts(id);
    expect(alert).toMatch(/posted with a weight difference by DEMO stores/);
    expect(alert).toMatch(/515\.000/);
    expect(alert).toMatch(/500\.000/);
    expect(alert).toMatch(/3\.00%/);
    expect(alert).toMatch(/DEMO weighbridge slip shows 515 kg/);
    // Opening the photo is in the activity log.
    const file = await send('owner', 'GET', `/grn-documents/${after.documents[0].id}/weighbridge.png`);
    expect(file.headers['content-type']).toBe('image/png');
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'grn_document' AND action = 'view'`)).rows[0].n).toBeGreaterThan(0);
    // The GRN register lists the differences waiting for the Owner.
    expect((await send('owner', 'GET', '/grns?weight=pending')).json().grns.map((g: { id: number }) => g.id)).toContain(id);
    // Only an Owner reviews it; a claim needs a note.
    const lineId = after.lines[0].id;
    expect((await send('head', 'POST', `/grns/${id}/lines/${lineId}/weight-review`, { decision: 'accepted' })).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/grns/${id}/lines/${lineId}/weight-review`, { decision: 'claim' })).json().fields.note).toMatch(/claimed from the vendor/);
    // The review is given on the GRN as the Owner saw it (Codex P1 sweep): no version, or an old one, is refused.
    expect((await send('owner', 'POST', `/grns/${id}/lines/${lineId}/weight-review`, { decision: 'claim', note: 'DEMO claim 15 kg short on the bill' })).statusCode).toBe(409);
    expect((await send('owner', 'POST', `/grns/${id}/lines/${lineId}/weight-review`, { decision: 'claim', note: 'DEMO claim 15 kg short on the bill', version: 'an older version' })).statusCode).toBe(409);
    expect((await send('owner', 'POST', `/grns/${id}/lines/${lineId}/weight-review`, { decision: 'claim', note: 'DEMO claim 15 kg short on the bill', version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(200);
    expect((await grn(id, 'owner')).lines[0]).toMatchObject({ weightReview: 'claim', weightReviewLabel: 'Claim from vendor', weightReviewNote: 'DEMO claim 15 kg short on the bill', weightReviewedBy: 'DEMO owner', mayReview: false });
    // Claims are listed for the purchase bill / debit note (3c, D03).
    expect((await send('owner', 'GET', '/grns?weight=claim')).json().grns.map((g: { id: number }) => g.id)).toEqual([id]);
    // Decided once: a second review is refused, and the database refuses a review by anyone but an Owner.
    expect((await send('owner', 'POST', `/grns/${id}/lines/${lineId}/weight-review`, { decision: 'accepted', version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(409);
    await expect(asUser(users.stores!.id, (c) => c.query(`UPDATE erp.grn_line SET weight_review = 'accepted', weight_reviewed_by = $2, weight_reviewed_at = now() WHERE id = $1`, [lineId, users.stores!.id]))).rejects.toThrow();
    await expect(asUser(users.owner!.id, (c) => c.query(`UPDATE erp.grn_line SET weight_review = 'accepted', weight_reviewed_by = $2, weight_reviewed_at = now() WHERE id = $1`, [lineId, users.owner!.id]))).rejects.toThrow();
  });

  it('Q05 — Check B: the weighed weight against the weight calculated from the measured sizes, with no vendor weight', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // Weighed 530 kg; the bars measure 13.05 m, about 514.9 kg: 2.9% off.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '530', pieces: bars(['6000', '6000', '1050']) }]);
    const c = (await grn(id)).grn.weightChecks[0];
    expect(c).toMatchObject({ vendor: null, vendorDiffPct: null, calcDiffPct: '2.93', level: 'difference' });
    expect((await post('stores', id)).json().fields.weightReason).toMatch(/reason/);
  });

  it('Q05 — Above the upper limit the GRN waits for an Owner, who approves it with the photo as “Accepted” or “Claim from vendor”', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // The vendor says 500 kg; we weigh 530 kg: 6% off, above the 5% limit.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '500', actualWeightKg: '530', pieces: bars(['6000', '6000', '1430']) }]);
    const r = await post('stores', id, 'DEMO the vendor’s challan looks wrong');
    expect(r.json(), r.body).toMatchObject({ status: 'waiting', needsWeight: 'limit' });
    expect((await po(o.id)).lines[0].received).toBe('0');
    expect((await alerts(id))[0]).toMatch(/waits for an Owner: the weight difference is above the upper limit/);
    // The Accounts head and Stores do not approve above the limit.
    expect((await send('head', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'head')).grn.version })).statusCode).toBe(403);
    const seen = await grn(id, 'owner');
    expect(seen.may.approveWeight).toBe(true);
    const noPhoto = await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: seen.grn.version, decision: 'claim', note: 'DEMO claim the difference' });
    expect(noPhoto.json().fields.document).toMatch(/weighbridge photo/);
    await photo(id);
    const claimNoNote = await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version, decision: 'claim' });
    expect(claimNoNote.json().fields.note).toMatch(/claimed/);
    const ok = await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version, decision: 'claim', note: 'DEMO claim 30 kg' });
    expect(ok.json(), ok.body).toMatchObject({ status: 'posted' });
    const after = await grn(id, 'owner');
    expect(after.grn).toMatchObject({ weightApproval: 'approved', weightLevel: 'limit', weightApprovedBy: 'DEMO owner', postedBy: 'DEMO owner', submittedBy: 'DEMO stores' });
    expect(after.lines[0]).toMatchObject({ weightReview: 'claim', weightReviewNote: 'DEMO claim 30 kg' });
    expect((await po(o.id)).lines[0].received).toBe('530');
    // The database refuses a weight approval above the limit by anyone but an Owner (second line of defence).
    const o2 = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '600', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id2 = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o2.lines[0], vendorWeightKg: '500', actualWeightKg: '530', pieces: bars(['6000', '6000', '1430']) }]);
    expect((await post('stores', id2, 'DEMO')).json().status).toBe('waiting');
    await photo(id2);
    await expect(asUser(users.head!.id, (c) => c.query(`UPDATE erp.grn SET weight_approval = 'approved', weight_level = 'limit', weight_approved_by = $2, weight_approved_at = now(), weight_note = 'DEMO' WHERE id = $1`, [id2, users.head!.id]))).rejects.toThrow();
  });

  it('Q05 — The Owner may lower the upper limit; a GRN whose difference was accepted at the old level waits again for an Owner (an approval counts only for its level)', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // 103 kg weighed against the vendor's 100: 3% (a difference); also 3% over the order, which Purchase accepts.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '100', actualWeightKg: '103', pieces: bars(['2600']) }]);
    await photo(id);
    expect((await post('stores', id, 'DEMO 3 kg more on our weighbridge')).json()).toMatchObject({ status: 'waiting', needsWeight: null, needsOver: 'staff' });
    const set = (limit: string) => send('owner', 'PUT', '/purchase-settings', { approvalLimit: '500000', staffPct: '5', ownerPct: '10', tolerancePct: '2', calcTolerancePct: '2', weightLimitPct: limit });
    expect((await set('2.5')).statusCode).toBe(200);
    try {
      const r = await send('purchase', 'POST', `/grns/${id}/approve-over`, { version: (await grn(id, 'purchase')).grn.version });
      expect(r.json(), r.body).toMatchObject({ status: 'waiting', needsWeight: 'limit', message: expect.stringMatching(/no longer covers it: the weight difference is now above the upper limit/) });
      expect((await grn(id, 'owner')).grn).toMatchObject({ status: 'waiting', weightApproval: 'pending', overApproval: 'approved', overApprovedBy: 'DEMO purchase' });
      expect((await alerts(id)).at(-1)).toMatch(/waits for an Owner again/);
      const ok = await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version, decision: 'accepted' });
      expect(ok.json(), ok.body).toMatchObject({ status: 'posted' });
    } finally {
      expect((await set('5')).statusCode).toBe(200);
    }
    // The upper limit is never below a tolerance.
    expect((await set('1.5')).json().fields.weightLimitPct).toMatch(/never below a tolerance/);
  });

  it('O14 / N05 — Over-receipt in kg: up to the first limit Purchase (or an Owner) accepts; above it only an Owner; above the second limit nobody', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const line = (kg: string, length: string) => ({ poLineId: o.lines[0], vendorWeightKg: kg, actualWeightKg: kg, pieces: bars([length]) });
    // 104 kg of 100: 4% over — Stores posts, Purchase accepts.
    const a = await makeGrn('stores', 'DEMO Mumbai Alloys', [line('104', '2650')]);
    expect((await post('stores', a)).json()).toMatchObject({ status: 'waiting', needsWeight: null, needsOver: 'staff' });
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
    // 104 kg against the vendor's 98: above the upper limit (an Owner approves), and 4% over the order.
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '98', actualWeightKg: '104', pieces: bars(['2650']) }]);
    expect((await post('stores', id, 'DEMO')).json()).toMatchObject({ status: 'waiting', needsWeight: 'limit', needsOver: 'staff' });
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

  it('O14 / Q05 (Codex P1) — An approval counts only for the level it was given at: Purchase accepts 4% over, a second GRN of 2% is posted, and the first waits for an Owner', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    // GRN A: 104 kg (4% over the order), weighed 6% above the vendor's 98 kg — it waits for an Owner's weight approval.
    const a = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '98', actualWeightKg: '104', pieces: bars(['2650']) }]);
    expect((await post('stores', a, 'DEMO vendor under-declared')).json()).toMatchObject({ status: 'waiting', needsWeight: 'limit', needsOver: 'staff' });
    // Purchase accepts the 4% extra (its level); the weight still waits.
    expect((await send('purchase', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'purchase')).grn.version })).json().status).toBe('waiting');
    // GRN B: 2 kg more arrive and are posted.
    const b = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '2', actualWeightKg: '2', pieces: bars(['51']) }]);
    expect((await post('stores', b)).json().status).toBe('posted');
    // A is now 6% over in all: the Owner approves the weight, but A is not posted on Purchase's old acceptance.
    await photo(a);
    const w = await send('owner', 'POST', `/grns/${a}/approve-weight`, { version: (await grn(a, 'owner')).grn.version, decision: 'accepted' });
    expect(w.json(), w.body).toMatchObject({ status: 'waiting', needsOver: 'owner', message: expect.stringMatching(/only an Owner accepts it now \(O14\)/) });
    expect((await grn(a, 'owner')).grn).toMatchObject({ status: 'waiting', overApproval: 'pending', overApprovedBy: null, weightApproval: 'approved' });
    expect((await alerts(a)).at(-1)).toMatch(/waits for an Owner again: another receipt has taken it above the first over-receipt limit/);
    expect((await po(o.id)).lines[0].received).toBe('2');
    expect((await send('purchase', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'purchase')).grn.version })).statusCode).toBe(403);
    // The database refuses to post it on the old acceptance too (second line of defence).
    await expect(asUser(users.purchase!.id, (c) => c.query(`UPDATE erp.grn SET over_approval = 'approved', over_approved_by = $2, over_approved_at = now() WHERE id = $1`, [a, users.purchase!.id]))).rejects.toThrow();
    expect((await send('owner', 'POST', `/grns/${a}/approve-over`, { version: (await grn(a, 'owner')).grn.version })).json().status).toBe('posted');
    expect((await po(o.id)).lines[0].received).toBe('106');
  });

  it('P01 / Q01 — Bar numbers: date YYMMDD + the day’s serial, one counter for all vendors and GRNs; two GRNs open at once number across both', async () => {
    const o1 = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '500', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const o2 = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '500', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const x = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o1.lines[0], actualWeightKg: '79' }]);
    const y = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o2.lines[0], actualWeightKg: '79' }]);
    const lx = (await grn(x)).lines[0].id;
    const ly = (await grn(y)).lines[0].id;
    const one = bars(['1000'])[0]!;
    const n1 = (await addBar('stores', x, lx, one)).json();
    const n2 = (await addBar('stores', y, ly, one)).json();
    const n3 = (await addBar('stores', x, lx, one)).json();
    const n4 = (await addBar('stores', y, ly, one)).json();
    for (const n of [n1, n2, n3, n4]) expect(n.barNumber).toMatch(new RegExp(`^${yymmdd()}\\d{3,}$`));
    expect([n2, n3, n4].map((n) => serial(n.barNumber) - serial(n1.barNumber))).toEqual([1, 2, 3]);
    // "Add bar" answers with the number to paint on the bar end and the bar's calculated weight.
    expect(n1).toMatchObject({ seq: 1, calcKg: expect.stringMatching(/^39\.\d{3}$/) });
    expect((await grn(x)).lines[0].pieces.map((b: { barNumber: string }) => b.barNumber)).toEqual([n1.barNumber, n3.barNumber]);
    expect((await post('stores', y)).json().status).toBe('posted');
    expect((await post('stores', x)).json().status).toBe('posted');
    const stock = (await send('owner', 'GET', `/stock?q=${n3.barNumber}`)).json();
    expect(stock.pieces.map((s: { number: string }) => s.number)).toEqual([n3.barNumber]);
    // The database keeps one number per piece: the same number twice is refused.
    await expect(t.pool.query(`INSERT INTO erp.bar_number (number, day, serial, status, grn_id, issued_by) VALUES ($1, $2::date, $3, 'open', $4, 1)`, [n1.barNumber, today(), serial(n1.barNumber), x])).rejects.toThrow();
    await expect(t.pool.query(`UPDATE erp.stock_piece SET number = $2 WHERE number = $1`, [n3.barNumber, n1.barNumber])).rejects.toThrow();
  });

  it('P01 / Q01 (Codex P2) — The serial is never cut short: 999 is followed by 1000 (4 digits), then 10000; no two bars ever share a number', async () => {
    const r = await t.pool.query<{ a: string; b: string; c: string }>(`SELECT erp.bar_number_text('2026-11-13', 999) AS a, erp.bar_number_text('2026-11-13', 1000) AS b, erp.bar_number_text('2026-11-13', 10000) AS c`);
    expect(r.rows[0]).toEqual({ a: '261113999', b: '2611131000', c: '26111310000' });
    // A thousand and one bars on one day, as the counter gives them (rolled back).
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '500', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const g = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '79' }]);
    const issued = await asUser(users.stores!.id, async (c) => (await c.query<{ n: string }>(`SELECT erp.issue_bar_number(DATE '2030-01-01', $1, $2, NULL) AS n FROM generate_series(1, 1001)`, [users.stores!.id, g])).rows.map((x) => x.n));
    expect(issued.slice(0, 2)).toEqual(['300101001', '300101002']);
    expect(issued.slice(-3)).toEqual(['300101999', '3001011000', '3001011001']);
    expect(new Set(issued).size).toBe(1001);
    // The database refuses a number written another way (a cut-short serial).
    await expect(t.pool.query(`INSERT INTO erp.bar_number (number, day, serial, status, grn_id, issued_by) VALUES ('300101000', DATE '2030-01-01', 1000, 'open', $1, 1)`, [g])).rejects.toThrow();
  });

  it('Q01 — A bar removed from a draft, or every bar of a cancelled draft, keeps its number as void; numbers are never given again; a refused posting does not move the counter', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '500', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const g = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '41', actualWeightKg: '39.5' }]);
    const line = (await grn(g)).lines[0].id;
    const one = bars(['1000'])[0]!;
    const a = (await addBar('stores', g, line, one)).json();
    const b = (await addBar('stores', g, line, one)).json();
    const gone = await send('stores', 'POST', `/grns/${g}/bars/${b.id}/remove`, { reason: 'DEMO bar belongs to another lot' });
    expect(gone.json()).toMatchObject({ barNumber: b.barNumber, status: 'void' });
    const bn = async (n: string) => (await t.pool.query(`SELECT status, void_reason AS reason FROM erp.bar_number WHERE number = $1`, [n])).rows[0];
    expect(await bn(b.barNumber)).toEqual({ status: 'void', reason: 'DEMO bar belongs to another lot' });
    // A refused "Add bar" (no rack) uses no number.
    const bad = await addBar('stores', g, line, { lengthMm: '1000' });
    expect(bad.json().fields['bar.rackId']).toMatch(/Q11/);
    // A refused posting (the weight is 3.7% off the vendor's: the reason is missing) does not move the counter.
    const counter = async () => (await t.pool.query(`SELECT last_serial AS s FROM erp.bar_number_day WHERE day = $1::date`, [today()])).rows[0].s as number;
    const before = await counter();
    expect((await post('stores', g)).statusCode).toBe(400);
    expect(await counter()).toBe(before);
    const c = (await addBar('stores', g, line, one)).json();
    expect(serial(c.barNumber)).toBe(serial(b.barNumber) + 1);
    expect(await counter()).toBe(before + 1);
    // Cancelling the draft voids every number still on it, with the reason.
    expect((await send('stores', 'POST', `/grns/${g}/cancel`, { reason: 'DEMO wrong vendor' })).statusCode).toBe(200);
    expect(await bn(a.barNumber)).toEqual({ status: 'void', reason: 'GRN cancelled: DEMO wrong vendor' });
    expect(await bn(c.barNumber)).toEqual({ status: 'void', reason: 'GRN cancelled: DEMO wrong vendor' });
    // A void number is never given again, nor brought back, nor deleted; the counter never goes back.
    const g2 = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) }]);
    expect(serial((await grn(g2)).lines[0].pieces[0].barNumber)).toBe(serial(c.barNumber) + 1);
    await expect(t.pool.query(`UPDATE erp.bar_number SET status = 'open', void_reason = NULL WHERE number = $1`, [a.barNumber])).rejects.toThrow();
    await expect(t.pool.query(`DELETE FROM erp.bar_number WHERE number = $1`, [a.barNumber])).rejects.toThrow();
    await expect(t.pool.query(`UPDATE erp.bar_number_day SET last_serial = 1 WHERE day = $1::date`, [today()])).rejects.toThrow();
    // The void numbers are in the activity log.
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.activity_log WHERE table_name = 'bar_number' AND record_id = $1`, [b.barNumber])).rows[0].n).toBeGreaterThan(0);
  });

  it('Q03 — Stores enters the actual length and, when it differs, the actual cross-section: the calculated weight follows the actual sizes; the product stays the ordered one', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '500', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const g = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '173' }]);
    const d = await grn(g);
    expect(d.lines[0].sectionFields).toEqual([{ key: 'dia', label: 'diameter', ordered: '50' }]);
    const line = d.lines[0].id;
    // The measured length is needed; a width is refused on a round bar.
    expect((await addBar('stores', g, line, { rackId: rack['W-A/R01/C1'] })).json().fields['bar.lengthMm']).toBeTruthy();
    expect((await addBar('stores', g, line, { lengthMm: '5500', rackId: rack['W-A/R01/C1'], section: { width: '51' } })).json().fields['bar.section.width']).toMatch(/has no width/);
    const asOrdered = (await addBar('stores', g, line, { lengthMm: '5500', rackId: rack['W-A/R01/C1'] })).json();
    const actual = (await addBar('stores', g, line, { lengthMm: '5500', rackId: rack['W-A/R01/C1'], section: { dia: '51' } })).json();
    expect(asOrdered.calcKg).toBe('84.774');
    expect(actual.calcKg).toBe('88.199');
    const added = (await grn(g)).lines[0].pieces;
    expect(added.map((b: { actualSize: string | null }) => b.actualSize)).toEqual([null, expect.stringContaining('51')]);
    expect((await post('stores', g)).json().status).toBe('posted');
    const s = (await send('owner', 'GET', `/stock?q=${actual.barNumber}`)).json().pieces[0];
    expect(s).toMatchObject({ product: expect.stringContaining('Ø50'), actualSize: expect.stringContaining('51') });
  });

  it('O12 — Less than ordered: the balance stays open for the next GRN until Purchase closes the balance of the line', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '1000', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '84.77', pieces: bars(['5500']) }]);
    expect((await post('stores', id)).json().status).toBe('posted');
    const openLine = async () => (await send('stores', 'GET', `/grns/open-lines?vendorId=${v['DEMO Pune Forgings']}`)).json().lines.find((l: { poLineId: number }) => l.poLineId === o.lines[0]);
    expect(await openLine()).toMatchObject({ received: '84.77', balance: '915.23' });
    const d = await po(o.id);
    const r = await send('purchase', 'POST', `/purchase-orders/${o.id}/lines/${o.lines[0]}/close-balance`, { reason: 'DEMO the rest is not coming', choice: 'close', version: d.order.version });
    expect(r.json(), r.body).toMatchObject({ closed: '915.23', orderStatus: 'received' });
    // The closed balance is no longer offered to Stores.
    expect(await openLine()).toBeUndefined();
    const late = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Pune Forgings'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '84.77' }] });
    expect(late.json().fields['lines.1.poLineId']).toMatch(/balance of that order line was closed \(O12\)/);
  });
});

describe('Posted, stock value and the register (O09, N08 lock, N09, RP04)', () => {
  it('N08 — A posted GRN is locked: it cannot be changed or cancelled (corrections come with reversals in 3b2)', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) }]);
    await post('stores', id);
    const d = await grn(id);
    expect(d.may).toMatchObject({ edit: false, post: false, cancel: false });
    expect((await send('stores', 'PUT', `/grns/${id}`, { vendorId: v['DEMO Mumbai Alloys'], challanNo: 'X', challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '39.5' }] })).statusCode).toBe(409);
    expect((await send('stores', 'POST', `/grns/${id}/cancel`, { reason: 'DEMO' })).statusCode).toBe(409);
    await expect(asUser(users.owner!.id, (c) => c.query(`UPDATE erp.grn SET note = 'DEMO' WHERE id = $1`, [id]))).rejects.toThrow(/never changes/);
    await expect(t.pool.query(`UPDATE erp.grn_line SET actual_weight_kg = 1 WHERE grn_id = $1`, [id])).rejects.toThrow();
  });

  it('N09 — Stock is valued at the order’s rate on the order’s basis; a different rate needs a reason and is flagged on the GRN', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '10', unit: 'bar', rate: '3000', rateBasis: 'per_bar' }]);
    const body = (rate: string, rateReason = '') => ({ vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: o.lines[0], actualWeightKg: '79', rate, rateReason }] });
    const bad = await send('purchase', 'POST', '/grns', body('2900'));
    expect(bad.json().fields['lines.1.rateReason']).toMatch(/differs from the order’s ₹3000.00 — give the reason \(N09\)/);
    const r = await send('purchase', 'POST', '/grns', body('2900', 'DEMO vendor gave a discount on the challan'));
    expect(r.statusCode, r.body).toBe(201);
    for (const b of bars(['1000', '1000'])) expect((await addBar('purchase', r.json().id, (await grn(r.json().id, 'purchase')).lines[0].id, b)).statusCode).toBe(201);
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
    const body = { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), withoutPo: true, noPoReason: 'DEMO urgent sample', lines: [{ productId: p['EN31 Round Ø80'], rate: '99', rateBasis: 'per_kg', actualWeightKg: '39.5' }] };
    const nope = await send('stores', 'POST', '/grns', { ...body, noPoReason: '' });
    expect(nope.json().fields.noPoReason).toMatch(/N03/);
    // Stores sees no rates, so Purchase records it.
    const r = await send('purchase', 'POST', '/grns', body);
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as number;
    expect((await addBar('purchase', id, (await grn(id, 'purchase')).lines[0].id, bars(['1000'])[0]!)).statusCode).toBe(201);
    const refused = await post('purchase', id);
    expect(refused.json().fields.post).toMatch(/needs an Owner's approval first \(N03\)/);
    expect((await send('purchase', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'purchase')).grn.version })).statusCode).toBe(403);
    const stale = (await grn(id, 'owner')).grn.version;
    const cur = await grn(id, 'purchase');
    await send('purchase', 'PUT', `/grns/${id}`, { ...body, challanNo: cur.grn.challanNo, note: 'DEMO changed after the Owner opened it', lines: body.lines.map((l) => ({ ...l, id: cur.lines[0].id })) });
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: stale })).statusCode).toBe(409);
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(200);
    expect((await post('purchase', id)).json().status).toBe('posted');
    expect((await grn(id, 'owner')).grn).toMatchObject({ noPoApprovedBy: 'DEMO owner', status: 'posted' });
  });
});

describe('Approvals cover exactly what was reviewed (Codex P1, 15 Nov 2026)', () => {
  const noPoBody = () => ({ vendorId: v['DEMO Pune Forgings'], challanNo: challan(), challanDate: today(), withoutPo: true, noPoReason: 'DEMO sample lot', lines: [{ productId: p['EN31 Round Ø80'], rate: '99', rateBasis: 'per_kg', actualWeightKg: '39.5' }] });
  async function approvedNoPo() {
    const r = await send('purchase', 'POST', '/grns', noPoBody());
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as number;
    expect((await addBar('purchase', id, (await grn(id, 'purchase')).lines[0].id, bars(['1000'])[0]!)).statusCode).toBe(201);
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(200);
    return id;
  }

  it('N03 — The Owner approves receiving without an order; the quantity is changed afterwards: the approval is cleared, the Owner is alerted, and posting waits until he approves again', async () => {
    const id = await approvedNoPo();
    expect((await grn(id, 'owner')).grn.noPoApprovedBy).toBe('DEMO owner');
    const d = await grn(id, 'purchase');
    // Purchase changes the weight received (the quantity) after the approval.
    const put = await send('purchase', 'PUT', `/grns/${id}`, { ...noPoBody(), challanNo: d.grn.challanNo, lines: [{ ...noPoBody().lines[0], id: d.lines[0].id, actualWeightKg: '39.8' }] });
    expect(put.json(), put.body).toMatchObject({ ok: true, message: expect.stringMatching(/waits for the Owner’s approval again \(N03\)/) });
    expect((await grn(id, 'owner')).grn).toMatchObject({ noPoApprovedBy: null, noPoApprovedAt: null, problems: expect.arrayContaining([expect.stringMatching(/needs an Owner's approval first \(N03\)/)]) });
    expect((await alerts(id)).at(-1)).toMatch(/was changed after an Owner approved receiving it without an order/);
    expect((await post('purchase', id)).json().fields.post).toMatch(/needs an Owner's approval first \(N03\)/);
    // Approved again on what it says now: it posts.
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(200);
    const r = await post('purchase', id);
    expect(r.json(), r.body).toMatchObject({ status: 'posted' });
    expect((await grn(id, 'owner')).lines[0].actualWeightKg).toBe('39.800');
  });

  it('N03 — The same for a rate, a bar added or removed, or a changed reason; the database refuses to post on a stale approval and refuses an approval of another version', async () => {
    const changes: ((id: number) => Promise<unknown>)[] = [
      async (id) => { const d = await grn(id, 'purchase'); return send('purchase', 'PUT', `/grns/${id}`, { ...noPoBody(), challanNo: d.grn.challanNo, lines: [{ ...noPoBody().lines[0], id: d.lines[0].id, rate: '120' }] }); },
      async (id) => { const d = await grn(id, 'purchase'); return send('purchase', 'PUT', `/grns/${id}`, { ...noPoBody(), challanNo: d.grn.challanNo, noPoReason: 'DEMO another reason', lines: [{ ...noPoBody().lines[0], id: d.lines[0].id }] }); },
      async (id) => addBar('purchase', id, (await grn(id, 'purchase')).lines[0].id, bars(['1000'])[0]!),
      async (id) => send('purchase', 'POST', `/grns/${id}/bars/${(await grn(id, 'purchase')).lines[0].pieces[0].id}/remove`, { reason: 'DEMO wrong bar' }),
    ];
    for (const change of changes) {
      const id = await approvedNoPo();
      const r = (await change(id)) as { json: () => { message?: string } };
      expect(r.json().message).toMatch(/waits for the Owner’s approval again/);
      expect((await grn(id, 'owner')).grn.noPoApprovedBy).toBeNull();
    }
    // Second line of defence: an approval whose stored version is not the GRN's is refused at posting and when given.
    const id = await approvedNoPo();
    await t.pool.query(`ALTER TABLE erp.grn DISABLE TRIGGER grn_guard`);
    await t.pool.query(`UPDATE erp.grn SET no_po_approved_version = 'an older version' WHERE id = $1`, [id]);
    await t.pool.query(`ALTER TABLE erp.grn ENABLE TRIGGER grn_guard`);
    expect((await post('purchase', id)).json().fields.post).toMatch(/changed after the Owner approved receiving without an order/);
    await expect(asUser(users.owner!.id, async (c) => {
      await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [id]);
      await c.query(`UPDATE erp.grn SET no_po_approved_at = now(), no_po_approved_version = 'an older version' WHERE id = $1`, [id]);
    })).rejects.toThrow(/as it is now/);
  });

  it('Q05 / O14 — A weight approval and an over-receipt acceptance are tied to the GRN they were given on: the database refuses one given on another version, or posting on one that no longer matches', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '98', actualWeightKg: '104', pieces: bars(['2650']) }]);
    await photo(id);
    expect((await post('stores', id, 'DEMO')).json()).toMatchObject({ status: 'waiting', needsWeight: 'limit', needsOver: 'staff' });
    const stored = (await t.pool.query(`SELECT erp.grn_content_version(id) AS v FROM erp.grn WHERE id = $1`, [id])).rows[0].v as string;
    // Given on another version: refused.
    await expect(asUser(users.owner!.id, async (c) => {
      await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [id]);
      await c.query(`UPDATE erp.grn SET weight_approval = 'approved', weight_level = 'limit', weight_approved_by = $2, weight_approved_at = now(), weight_note = 'DEMO', weight_approved_version = 'x' WHERE id = $1`, [id, users.owner!.id]);
    })).rejects.toThrow(/approved on the GRN as it is now/);
    await expect(asUser(users.purchase!.id, async (c) => {
      await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [id]);
      await c.query(`UPDATE erp.grn SET over_approval = 'approved', over_approved_by = $2, over_approved_at = now(), over_approved_version = 'x' WHERE id = $1`, [id, users.purchase!.id]);
    })).rejects.toThrow(/accepted on the GRN as it is now/);
    // Through the screens both are given on the version stored: the GRN posts.
    expect((await send('purchase', 'POST', `/grns/${id}/approve-over`, { version: (await grn(id, 'purchase')).grn.version })).json().status).toBe('waiting');
    const ok = await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version, decision: 'accepted' });
    expect(ok.json(), ok.body).toMatchObject({ status: 'posted' });
    const g = (await t.pool.query(`SELECT weight_approved_version AS w, over_approved_version AS o FROM erp.grn WHERE id = $1`, [id])).rows[0];
    expect(g).toEqual({ w: stored, o: stored });
  });
});

describe('Codex review of 15 Nov 2026, second round', () => {
  it('O12 — A GRN opened before the balance of its order line was closed is not posted against the closed balance', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø50'], quantity: '1000', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const first = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '84.77', pieces: bars(['5500']) }]);
    expect((await post('stores', first)).json().status).toBe('posted');
    // A second lorry is being received while Purchase closes the balance of that line.
    const second = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '84.77', pieces: bars(['5500']) }]);
    const close = await send('purchase', 'POST', `/purchase-orders/${o.id}/lines/${o.lines[0]}/close-balance`, { reason: 'DEMO back to the requisition', choice: 'close', version: (await po(o.id)).order.version });
    expect(close.statusCode, close.body).toBe(200);
    const r = await post('stores', second);
    expect(r.statusCode).toBe(400);
    expect(r.json().fields.post).toMatch(/the balance of order PO\/\d\d-\d\d\/\d{4} line 1 was closed \(O12\)/);
    expect((await grn(second)).grn.problems.join(' ')).toMatch(/was closed \(O12\)/);
    expect((await po(o.id)).lines[0].received).toBe('84.77');
  });

  it('O14 / Q05 — Purchase submits a GRN whose extra it may accept but whose weight needs an Owner: it waits for the weight, with the acceptance stored on the version it covers', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('purchase', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '98', actualWeightKg: '104', pieces: bars(['2650']) }]);
    const r = await post('purchase', id, 'DEMO challan under-states');
    expect(r.json(), r.body).toMatchObject({ status: 'waiting', needsWeight: 'limit', needsOver: null });
    expect((await grn(id, 'owner')).grn).toMatchObject({ overApproval: 'approved', overApprovedBy: 'DEMO purchase', weightApproval: 'pending' });
    const v = (await t.pool.query(`SELECT over_approved_version = erp.grn_content_version(id) AS same FROM erp.grn WHERE id = $1`, [id])).rows[0].same;
    expect(v).toBe(true);
    await photo(id);
    expect((await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version, decision: 'accepted' })).json().status).toBe('posted');
  });

  it('Q05 — The Owner approves the weight with “Claim from vendor” while the extra still waits: the claim is kept and recorded on the line when another approval posts the GRN', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '96', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], vendorWeightKg: '98', actualWeightKg: '104', pieces: bars(['2650']) }]);
    await photo(id);
    expect((await post('stores', id, 'DEMO')).json()).toMatchObject({ status: 'waiting', needsWeight: 'limit', needsOver: 'staff' });
    const w = await send('owner', 'POST', `/grns/${id}/approve-weight`, { version: (await grn(id, 'owner')).grn.version, decision: 'claim', note: 'DEMO claim 6 kg on the bill' });
    expect(w.json(), w.body).toMatchObject({ status: 'waiting' });
    expect((await send('purchase', 'POST', `/grns/${id}/approve-over`, { version: (await grn(id, 'purchase')).grn.version })).json().status).toBe('posted');
    expect((await grn(id, 'owner')).lines[0]).toMatchObject({ weightReview: 'claim', weightReviewNote: 'DEMO claim 6 kg on the bill', weightReviewedBy: 'DEMO owner' });
    expect((await send('owner', 'GET', '/grns?weight=claim')).json().grns.map((g: { id: number }) => g.id)).toContain(id);
    // The decision is an Owner's, also in the database.
    await expect(asUser(users.stores!.id, (c) => c.query(`UPDATE erp.grn SET weight_decision = 'accepted' WHERE id = $1`, [id]))).rejects.toThrow();
  });
});

describe('Codex review of 15 Nov 2026, third round', () => {
  it('N09 — A per-lot price is capped at the lot whatever order the GRNs are posted in: the newer receipt first, then the older one, still ₹10,000 in all', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '10000', rateBasis: 'per_lot' }]);
    const older = await makeGrn('owner', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '1', pieces: bars(['25']) }]);
    const newer = await makeGrn('owner', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '100', pieces: bars(['2534']) }]);
    expect((await post('owner', newer)).json().status).toBe('posted');
    expect((await post('owner', older)).json().status).toBe('posted');
    expect([(await grn(newer, 'owner')).lines[0].value, (await grn(older, 'owner')).lines[0].value]).toEqual(['10000.00', '0.00']);
    const total = await t.pool.query(`SELECT sum(sp.value)::text AS v FROM erp.stock_piece sp JOIN erp.grn_line l ON l.id = sp.grn_line_id WHERE l.po_line_id = $1`, [o.lines[0]]);
    expect(total.rows[0].v).toBe('10000.00');
  });

  for (const change of [
    { what: 'another product', line: { productId: 'EN31 Round Ø50', unit: 'kg', rateBasis: 'per_kg' } },
    { what: 'another unit', line: { productId: 'EN31 Round Ø80', unit: 'bar', rateBasis: 'per_bar' } },
  ]) {
    it(`N01 / Q03 — The order line is changed to ${change.what} after the GRN was made: every posting path refuses it — “Order line changed after this GRN was made — refresh the GRN.”`, async () => {
      const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '97', rateBasis: 'per_kg' }], false);
      const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) }]);
      const d = await po(o.id);
      const put = await send('purchase', 'PUT', `/purchase-orders/${o.id}`, { vendorId: v['DEMO Pune Forgings'], deliveryDate: d.order.deliveryDate, deliveryLateReason: 'DEMO', paymentDays: '', freightTerms: 'paid', mtcRequired: false, version: d.order.version, lines: [{ id: d.lines[0].id, productId: p[change.line.productId], quantity: '100', unit: change.line.unit, rate: '97', rateBasis: change.line.rateBasis }] });
      expect(put.statusCode, put.body).toBe(200);
      // Posting from the screen.
      const r = await post('stores', id);
      expect(r.statusCode).toBe(400);
      expect(r.json().fields.post).toMatch(/Order line changed after this GRN was made — refresh the GRN\./);
      expect((await grn(id)).grn.problems.join(' ')).toMatch(/Order line changed after this GRN was made — refresh the GRN\./);
      // Posting straight in the database (the posting step itself) is refused too.
      await expect(asUser(users.stores!.id, async (c) => {
        await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [id]);
        await c.query(`SELECT set_config('erp.grn_post', $1::text, true)`, [id]);
        await c.query(`UPDATE erp.grn SET status = 'posted', number = 'GRN/TEST/1', document_number_id = (SELECT min(id) FROM erp.document_number), posted_by = $2, posted_at = now() WHERE id = $1`, [id, users.stores!.id]);
      })).rejects.toThrow(/Order line changed after this GRN was made/);
      expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.stock_piece WHERE grn_line_id IN (SELECT id FROM erp.grn_line WHERE grn_id = $1)`, [id])).rows[0].n).toBe(0);
    });
  }

  it('N03 / N09 — The Owner enters the rate on a without-order GRN; Stores (who cannot see rates) saves the weights: the rate, basis and reason are kept by the saved line, and the GRN posts', async () => {
    const body = { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), withoutPo: true, noPoReason: 'DEMO urgent sample', lines: [{ productId: p['EN31 Round Ø80'], rate: '99', rateBasis: 'per_kg', actualWeightKg: '39.5' }] };
    const r = await send('owner', 'POST', '/grns', body);
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as number;
    const d = await grn(id, 'stores');
    expect(d.lines[0].rate).toBeNull();
    expect((await addBar('stores', id, d.lines[0].id, bars(['1000'])[0]!)).statusCode).toBe(201);
    const put = await send('stores', 'PUT', `/grns/${id}`, { ...body, challanNo: d.grn.challanNo, lines: [{ id: d.lines[0].id, productId: p['EN31 Round Ø80'], actualWeightKg: '39.6' }] });
    expect(put.statusCode, put.body).toBe(200);
    expect((await grn(id, 'owner')).lines[0]).toMatchObject({ rate: '99.00', rateBasis: 'per_kg', actualWeightKg: '39.600' });
    expect((await send('owner', 'POST', `/grns/${id}/approve-without-po`, { version: (await grn(id, 'owner')).grn.version })).statusCode).toBe(200);
    const posted = await post('stores', id);
    expect(posted.json(), posted.body).toMatchObject({ status: 'posted' });
    expect((await grn(id, 'owner')).lines[0]).toMatchObject({ rate: '99.00', value: '3920.40' });
  });

  it('N11 — A row’s own opening-stock rate is shown only to those who may see rates: Stores reads none', async () => {
    const r = await send('stores', 'POST', '/opening-stock', { lines: [{ productId: p['EN31 Round Ø80'], pieces: '1', lengthMm: '1000', weightKg: '39.460', location: 'main', rackId: rack['W-A/R01/C1'] }] });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as number;
    const lineId = (await send('head', 'GET', `/opening-stock/${id}`)).json().lines[0].id;
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId, rate: '93.00' }] })).statusCode).toBe(200);
    expect((await send('head', 'GET', `/opening-stock/${id}`)).json().lines[0].rowRate).toBe('93.00');
    const stores = (await send('stores', 'GET', `/opening-stock/${id}`)).json();
    expect(stores.lines[0]).toMatchObject({ rowRate: null, rate: null, value: null });
    expect(JSON.stringify(stores)).not.toContain('93.00');
  });
});

describe('Codex review of 16 Nov 2026', () => {
  it('N04 — Purchase changes the draft order while the Owner’s Post is on its way: the order is locked before the version he saw is checked, so the posting is refused, never confirming changes he did not see', async () => {
    const o = await order('DEMO Pune Forgings', [{ productId: p['EN31 Round Ø80'], quantity: '100', unit: 'kg', rate: '97', rateBasis: 'per_kg' }], false);
    const id = await makeGrn('stores', 'DEMO Pune Forgings', [{ poLineId: o.lines[0], actualWeightKg: '39.5', pieces: bars(['1000']) }]);
    const seen = (await grn(id, 'owner')).grn.version;
    // Purchase's change is in progress (the order row locked, not yet saved) when the Owner presses Post.
    const c = await t.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('erp.user_id', $1, true)`, [String(users.purchase!.id)]);
      await c.query(`UPDATE erp.purchase_order SET note = 'DEMO changed while the Owner was posting' WHERE id = $1`, [o.id]);
      const posting = send('owner', 'POST', `/grns/${id}/post`, { version: seen });
      await new Promise((r) => setTimeout(r, 400));
      await c.query('COMMIT');
      const r = await posting;
      expect(r.statusCode, r.body).toBe(409);
    } finally {
      c.release();
    }
    expect((await po(o.id)).order.status).toBe('draft');
    expect((await grn(id, 'owner')).grn.status).toBe('draft');
  });
});

describe('MTC required on the order (O08, Codex P2, 15 Nov 2026)', () => {
  it('O08 — An order that requires an MTC: the GRN posts with the warning “MTC is pending”; its bars are marked MTC pending in the GRN, the stock enquiry (filter) and the piece', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '200', unit: 'kg', rate: '95', rateBasis: 'per_kg' }], true, true);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '169.5', pieces: bars(['5500', '5500']) }]);
    const d = await grn(id);
    expect(d.lines[0].mtcRequired).toBe(true);
    expect(d.grn.mtcWarnings[0]).toMatch(/MTC is pending — the order requires an MTC/);
    const r = await post('stores', id);
    expect(r.json(), r.body).toMatchObject({ status: 'posted', warning: 'MTC is pending: 2 bars are marked “MTC pending” (O08).' });
    const after = await grn(id, 'owner');
    expect(after.lines[0].pieces.map((x: { mtcPending: boolean }) => x.mtcPending)).toEqual([true, true]);
    const pending = (await send('stores', 'GET', '/stock?status=mtc_pending&pageSize=200')).json();
    const numbers = after.lines[0].pieces.map((x: { barNumber: string }) => x.barNumber);
    expect(pending.pieces.filter((x: { number: string }) => numbers.includes(x.number)).map((x: { mtcPending: boolean }) => x.mtcPending)).toEqual([true, true]);
    expect(pending.pieces.every((x: { mtcPending: boolean }) => x.mtcPending)).toBe(true);
    const pieceId = pending.pieces.find((x: { number: string }) => x.number === numbers[0]).id;
    expect((await send('stores', 'GET', `/stock/pieces/${pieceId}`)).json().piece.mtcPending).toBe(true);
    // The mark is the database's: never typed on a GRN line, never changed on a piece by hand.
    await expect(t.pool.query(`UPDATE erp.stock_piece SET mtc_pending = false WHERE id = $1`, [pieceId])).rejects.toThrow(/never changes/);
  });

  it('O08 — An order without the MTC requirement: no mark; a GRN line cannot be marked by hand', async () => {
    const o = await order('DEMO Mumbai Alloys', [{ productId: p['EN31 Round Ø50'], quantity: '200', unit: 'kg', rate: '95', rateBasis: 'per_kg' }]);
    const id = await makeGrn('stores', 'DEMO Mumbai Alloys', [{ poLineId: o.lines[0], actualWeightKg: '84.77', pieces: bars(['5500']) }]);
    expect((await grn(id)).grn.mtcWarnings).toEqual([]);
    // Typed true, the database puts back the order's "no".
    const lineId = (await grn(id)).lines[0].id;
    const v = await asUser(users.stores!.id, async (c) => (await c.query(`UPDATE erp.grn_line SET mtc_required = true WHERE id = $1 RETURNING mtc_required AS m`, [lineId])).rows[0].m);
    expect(v).toBe(false);
    const r = await post('stores', id);
    expect(r.json().status).toBe('posted');
    expect(r.json().warning).toBeUndefined();
    expect((await grn(id, 'owner')).lines[0].pieces[0].mtcPending).toBe(false);
  });
});

describe('Opening stock (N11)', () => {
  const row = (product: string, extra: Record<string, unknown> = {}) => ({ productId: p[product], pieces: '1', lengthMm: '2500', weightKg: '38.530', location: 'main', rackId: rack['W-A/R01/C1'], heatNo: 'DEMO-OH1', mtcRef: 'DEMO-MTC-1', ...extra });

  it('N11 — The physical part: each row needs the product, its size, a weight and a rack; heat number, MTC and old marking are optional; Stores enters it, not the Accounts head or Sales', async () => {
    const bad = await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50', { rackId: '' }), row('EN31 Ring OD 200 × ID 100 × H 50', { lengthMm: '100' }), row('D2 Plate 20 thick', { widthMm: '' })] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toMatchObject({ 'lines.1.rackId': expect.stringMatching(/Q11/), 'lines.2.lengthMm': expect.stringMatching(/fixed size/), 'lines.3.widthMm': expect.stringMatching(/width/) });
    expect((await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50', { weightKg: 38.53 })] })).json().fields['lines.1.weightKg']).toMatch(/as text/);
    expect((await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50', { oldMarking: 'X'.repeat(41) })] })).json().fields['lines.1.oldMarking']).toMatch(/40 characters/);
    // The physical part is Stores' (or an Owner's); the Accounts head and Sales do not enter it.
    expect((await send('head', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50')] })).statusCode).toBe(403);
    expect((await send('sales', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø50')] })).statusCode).toBe(403);
    const r = await send('stores', 'POST', '/opening-stock', { lines: [
      row('EN31 Round Ø50', { oldMarking: 'A-117' }),
      row('D2 Plate 20 thick', { widthMm: '300', lengthMm: '500', weightKg: '23.550', heatNo: '', mtcRef: '' }),
      row('EN31 Ring OD 200 × ID 100 × H 50', { pieces: '4', lengthMm: '', weightKg: '37.000', rackId: rack['W-A/R01/C2'] }),
    ] });
    expect(r.statusCode, r.body).toBe(201);
    const d = (await send('stores', 'GET', `/opening-stock/${r.json().id}`)).json();
    expect(d.batch).toMatchObject({ status: 'draft', valueStatus: 'pending', missingCount: 1, totals: { kg: '99.080', value: null, pieces: '6' } });
    expect(d.lines[0]).toMatchObject({ oldMarking: 'A-117', rate: null });
    expect(d.lines[1].missing).toEqual(['Heat number missing', 'MTC missing']);
    expect(d.may).toMatchObject({ edit: true, approve: true, enterRates: false, approveValue: false });
    // The Accounts head sees the batch to value it, but does not change its physical part.
    const h = (await send('head', 'GET', `/opening-stock/${r.json().id}`)).json();
    expect(h.may).toMatchObject({ edit: false, approve: false, enterRates: true, approveValue: false });
    expect(h.items.map((i: { productCode: string; kg: string }) => i.kg)).toHaveLength(3);
  });

  it('N11 — Stores approves the physical part it reviewed: each row gets its bar number and counts as stock, “Rate pending”; the Accounts head then enters the rates and approves the value', async () => {
    const id = (await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180', oldMarking: 'OLD-80-1' }), row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180' })] })).json().id as number;
    const before = (await send('owner', 'GET', '/stock?q=Round Ø80')).json().totals.pieces;
    // The value cannot be approved before the physical part.
    expect((await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: (await send('head', 'GET', `/opening-stock/${id}`)).json().batch.version })).statusCode).toBe(409);
    // The Accounts head does not approve the physical part.
    expect((await send('head', 'POST', `/opening-stock/${id}/approve`, { version: 'x' })).statusCode).toBe(403);
    const seen = (await send('stores', 'GET', `/opening-stock/${id}`)).json();
    // A change after Stores opened it: the approval is refused until it is looked at again.
    await send('owner', 'PUT', `/opening-stock/${id}`, { lines: [row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180', oldMarking: 'OLD-80-1' }), row('EN31 Round Ø80', { lengthMm: '1600', weightKg: '63.120' })] });
    expect((await send('stores', 'POST', `/opening-stock/${id}/approve`, { version: seen.batch.version })).statusCode).toBe(409);
    const again = (await send('stores', 'GET', `/opening-stock/${id}`)).json();
    const ok = await send('stores', 'POST', `/opening-stock/${id}/approve`, { version: again.batch.version });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().pieces).toBe(2);
    const after = (await send('owner', 'GET', `/opening-stock/${id}`)).json();
    expect(after.batch).toMatchObject({ status: 'approved', approvedBy: 'DEMO stores', valueStatus: 'pending' });
    // Bar numbers on the day the batch was entered, in the same format as a GRN's.
    expect(after.lines.map((l: { pieceNumber: string }) => l.pieceNumber)).toEqual([expect.stringMatching(new RegExp(`^${yymmdd()}\\d{3,}$`)), expect.stringMatching(/^\d{9,}$/)]);
    const stock = (await send('owner', 'GET', '/stock?q=Round Ø80&pageSize=200')).json();
    expect(Number(stock.totals.pieces) - Number(before)).toBe(2);
    // Until valued: “Rate pending”, in the same report as GRNs against a draft order.
    const pending = (await send('stores', 'GET', '/stock/rate-pending')).json().pieces.filter((x: { openingBatchId: number | null }) => x.openingBatchId === id);
    expect(pending).toHaveLength(2);
    const opening = stock.pieces.filter((x: { sourceLabel: string; number: string }) => x.sourceLabel === 'Opening stock' && after.lines.some((l: { pieceNumber: string }) => l.pieceNumber === x.number));
    expect(opening.map((x: { value: string | null }) => x.value)).toEqual([null, null]);
    // The old marking is kept and searchable.
    expect((await send('stores', 'GET', '/stock?q=OLD-80-1')).json().pieces.map((x: { oldMarking: string; number: string }) => [x.number, x.oldMarking])).toEqual([[after.lines[0].pieceNumber, 'OLD-80-1']]);
    // The physical part never changes now.
    expect((await send('stores', 'PUT', `/opening-stock/${id}`, { lines: [row('EN31 Round Ø80')] })).statusCode).toBe(409);
    expect((await send('stores', 'POST', `/opening-stock/${id}/cancel`, { reason: 'DEMO' })).statusCode).toBe(409);
    // The value part: rates per item, as text, by the Accounts head (or an Owner) — not by Stores.
    expect((await send('stores', 'PUT', `/opening-stock/${id}/rates`, { rates: [{ productId: p['EN31 Round Ø80'], rate: '92.50' }] })).statusCode).toBe(403);
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rates: [{ productId: p['EN31 Round Ø80'], rate: 92.5 }] })).json().fields['rates.1.rate']).toMatch(/as text/);
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rates: [{ productId: p['EN31 Round Ø80'], rate: '0' }] })).statusCode).toBe(400);
    const seenHead = (await send('head', 'GET', `/opening-stock/${id}`)).json();
    expect(seenHead.may).toMatchObject({ enterRates: true, approveValue: false });
    expect((await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: seenHead.batch.version })).json().fields.rates).toMatch(/rate of every item/);
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rates: [{ productId: p['EN31 Round Ø80'], rate: '92.50' }] })).statusCode).toBe(200);
    // Approved only on the version seen: the rate entered after the head opened it refuses the stale approval.
    expect((await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: seenHead.batch.version })).statusCode).toBe(409);
    const valued = (await send('head', 'GET', `/opening-stock/${id}`)).json();
    expect(valued.items[0]).toMatchObject({ rate: '92.50', value: '11312.75' });
    expect(valued.may.approveValue).toBe(true);
    const v2 = await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: valued.batch.version });
    expect(v2.json(), v2.body).toMatchObject({ ok: true, value: '11312.75' });
    const done = (await send('owner', 'GET', `/opening-stock/${id}`)).json();
    expect(done.batch).toMatchObject({ valueStatus: 'approved', valueApprovedBy: 'DEMO head', totals: { value: '11312.75' } });
    const stock2 = (await send('owner', 'GET', '/stock?q=Round Ø80&pageSize=200')).json();
    expect(stock2.pieces.filter((x: { number: string }) => after.lines.some((l: { pieceNumber: string }) => l.pieceNumber === x.number)).map((x: { value: string }) => x.value)).toEqual(['5474.15', '5838.60']);
    expect((await send('stores', 'GET', '/stock/rate-pending')).json().pieces.filter((x: { openingBatchId: number | null }) => x.openingBatchId === id)).toHaveLength(0);
    // The value never changes after its approval.
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rates: [{ productId: p['EN31 Round Ø80'], rate: '99' }] })).statusCode).toBe(409);
    await expect(t.pool.query(`UPDATE erp.opening_stock_rate SET rate = 99 WHERE batch_id = $1`, [id])).rejects.toThrow();
  });

  it('N11 — One rate per kg per item, and an optional rate on a row that overrides it (owner, 18 Nov 2026): entered and approved by the Accounts head on the version seen', async () => {
    const r = await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180', oldMarking: 'OLD-MAKE' }), row('EN31 Round Ø80', { lengthMm: '1500', weightKg: '59.180' })] });
    const id = r.json().id as number;
    expect((await send('stores', 'POST', `/opening-stock/${id}/approve`, { version: (await send('stores', 'GET', `/opening-stock/${id}`)).json().batch.version })).statusCode).toBe(200);
    const lines = (await send('head', 'GET', `/opening-stock/${id}`)).json().lines as { id: number }[];
    // Stores keeps the physical part only: no rates, not even a row's.
    expect((await send('stores', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId: lines[0]!.id, rate: '95' }] })).statusCode).toBe(403);
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId: lines[0]!.id, rate: 95 }] })).json().fields['rowRates.1.rate']).toMatch(/as text/);
    // The older bar of another make gets its own rate; the other row has none yet: the value cannot be approved.
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId: lines[0]!.id, rate: '95.00' }] })).statusCode).toBe(200);
    const one = (await send('head', 'GET', `/opening-stock/${id}`)).json();
    expect(one.lines.map((l: { rowRate: string | null; rate: string | null }) => [l.rowRate, l.rate])).toEqual([['95.00', '95.00'], [null, null]]);
    expect(one.may.approveValue).toBe(false);
    expect((await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: one.batch.version })).json().fields.rates).toMatch(/1 row has no rate/);
    // The item's rate covers the other row.
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rates: [{ productId: p['EN31 Round Ø80'], rate: '92.50' }] })).statusCode).toBe(200);
    const seen = (await send('head', 'GET', `/opening-stock/${id}`)).json();
    expect(seen.lines.map((l: { rate: string; value: string }) => [l.rate, l.value])).toEqual([['95.00', '5622.10'], ['92.50', '5474.15']]);
    expect(seen.items[0]).toMatchObject({ rate: '92.50', value: '11096.25', ownRates: 1 });
    // A row's rate changed after the head opened it: the approval is refused until it is looked at again.
    expect((await send('owner', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId: lines[0]!.id, rate: '96.00' }] })).statusCode).toBe(200);
    expect((await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: seen.batch.version })).statusCode).toBe(409);
    const again = (await send('head', 'GET', `/opening-stock/${id}`)).json();
    const ok = await send('head', 'POST', `/opening-stock/${id}/approve-value`, { version: again.batch.version });
    expect(ok.json(), ok.body).toMatchObject({ value: '11155.43' });
    const numbers = again.lines.map((l: { pieceNumber: string }) => l.pieceNumber);
    const stock = (await send('owner', 'GET', '/stock?q=Round Ø80&pageSize=200')).json().pieces.filter((x: { number: string }) => numbers.includes(x.number));
    expect(stock.map((x: { value: string }) => x.value)).toEqual(['5681.28', '5474.15']);
    // After approval a row's rate never changes.
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId: lines[0]!.id, rate: '99' }] })).statusCode).toBe(409);
    await expect(t.pool.query(`UPDATE erp.opening_stock_line_rate SET rate = 99 WHERE line_id = $1`, [lines[0]!.id])).rejects.toThrow();
  });

  it('N11 — Stores changes a draft batch after the Accounts head gave a row its own rate: the saved rows keep their identity and that rate; only a removed row goes', async () => {
    const r = await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø80', { lengthMm: '1000', weightKg: '39.460' }), row('EN31 Round Ø80', { lengthMm: '1100', weightKg: '43.410' }), row('EN31 Round Ø80', { lengthMm: '1200', weightKg: '47.350' })] });
    const id = r.json().id as number;
    const before = (await send('head', 'GET', `/opening-stock/${id}`)).json().lines as { id: number }[];
    expect((await send('head', 'PUT', `/opening-stock/${id}/rates`, { rowRates: [{ lineId: before[1]!.id, rate: '93.00' }] })).statusCode).toBe(200);
    // Stores changes the note and the first row's weight, removes the third row and adds a new one — the screen sends the saved rows' ids.
    const put = await send('stores', 'PUT', `/opening-stock/${id}`, { note: 'DEMO counted again', lines: [
      row('EN31 Round Ø80', { id: before[0]!.id, lengthMm: '1000', weightKg: '39.500' }),
      row('EN31 Round Ø80', { id: before[1]!.id, lengthMm: '1100', weightKg: '43.410' }),
      row('EN31 Round Ø80', { lengthMm: '900', weightKg: '35.510' }),
    ] });
    expect(put.statusCode, put.body).toBe(200);
    const after = (await send('head', 'GET', `/opening-stock/${id}`)).json().lines as { id: number; lineNo: number; weightKg: string; rowRate: string | null }[];
    expect(after.map((l) => [l.lineNo, l.weightKg, l.rowRate])).toEqual([[1, '39.500', null], [2, '43.410', '93.00'], [3, '35.510', null]]);
    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[1]!.id).toBe(before[1]!.id);
    expect(after.map((l) => l.id)).not.toContain(before[2]!.id);
  });

  it('O08 / N11 — Opening stock needs no MTC unless “MTC required” is ticked: only that piece is marked MTC pending', async () => {
    const r = await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø80', { lengthMm: '1000', weightKg: '39.460', mtcRef: '', mtcRequired: true }), row('EN31 Round Ø80', { lengthMm: '1000', weightKg: '39.460' })] });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().id as number;
    expect((await send('stores', 'POST', '/opening-stock', { lines: [row('EN31 Round Ø80', { mtcRequired: 'perhaps' })] })).json().fields['lines.1.mtcRequired']).toMatch(/Yes/);
    const d = (await send('stores', 'GET', `/opening-stock/${id}`)).json();
    expect(d.lines.map((l: { mtcRequired: boolean }) => l.mtcRequired)).toEqual([true, false]);
    expect((await send('stores', 'POST', `/opening-stock/${id}/approve`, { version: d.batch.version })).statusCode).toBe(200);
    const numbers = (await send('stores', 'GET', `/opening-stock/${id}`)).json().lines.map((l: { pieceNumber: string }) => l.pieceNumber);
    const pending = (await send('stores', 'GET', '/stock?status=mtc_pending&pageSize=200')).json().pieces.map((x: { number: string }) => x.number);
    expect(numbers.map((n: string) => pending.includes(n))).toEqual([true, false]);
  });

  it('N11 — Opening stock from Excel by Stores: Check shows each problem row with a plain reason; Import makes exactly the green rows into one draft batch', async () => {
    const tpl = await send('stores', 'GET', '/imports/opening-stock/template.xlsx');
    expect(tpl.statusCode).toBe(200);
    const code = (await t.pool.query<{ code: string }>(`SELECT code FROM erp.product WHERE id = $1`, [p['EN31 Round Ø50']])).rows[0]!.code;
    const ring = (await t.pool.query<{ code: string }>(`SELECT code FROM erp.product WHERE id = $1`, [p['EN31 Ring OD 200 × ID 100 × H 50']])).rows[0]!.code;
    const headers = ['Product code', 'Pieces', 'Length (mm)', 'Width (mm) — plates only', 'Weight (kg)', 'Location', 'Rack code', 'Heat number', 'Old marking', 'MTC reference'];
    const rows = [
      [code, '1', '3000', '', '46.230', 'Main stock', 'w-a/r01/c1', 'DEMO-H9', 'XL-9', ''],
      [code, '1', '3000', '', '46.2304', 'Main stock', 'W-A/R01/C1', '', '', ''],
      [code, '1', '3000', '', '46.230', 'Main stock', 'W-Q/NONE', '', '', ''],
      ['P-99999', '1', '3000', '', '46.230', '', 'W-A/R01/C1', '', '', ''],
      [ring, '2', '50', '', '18.500', 'QC hold', 'W-B/QC', '', '', ''],
      [ring, '2', '', '', '18.500', 'qc hold', 'W-B/QC', 'DEMO-H10', '', 'DEMO-MTC-10'],
    ];
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Opening stock');
    ws.addRow(headers);
    for (const r of rows) ws.addRow(r);
    const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const check = (await send('stores', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).json();
    expect(check.counts).toMatchObject({ ready: 2, problem: 4 });
    const reason = (n: number) => check.rows.find((r: { rowNumber: number }) => r.rowNumber === n).reasons.join(' ');
    expect(reason(3)).toMatch(/3 decimals/);
    expect(reason(4)).toMatch(/No rack W-Q\/NONE in use/);
    expect(reason(5)).toMatch(/No product P-99999/);
    expect(reason(6)).toMatch(/fixed size/);
    expect(check.rows.find((r: { rowNumber: number }) => r.rowNumber === 2).note).toBe('MTC missing');
    // The Accounts head (no opening_stock.approve) and Sales cannot import it, even with master.import.
    expect((await send('head', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).statusCode).toBe(403);
    expect((await send('sales', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).statusCode).toBe(403);
    // Stores imports opening stock, but no other kind of import.
    expect((await send('stores', 'GET', '/imports/customers/template.xlsx')).statusCode).toBe(403);
    const commit = await send('stores', 'POST', '/imports/opening-stock/commit', { fileName: 'DEMO-opening.xlsx', fileBase64, checkToken: check.checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    expect(commit.json()).toMatchObject({ imported: 2, problems: 4 });
    const batch = (await send('stores', 'GET', `/opening-stock/${commit.json().openingBatchId}`)).json();
    expect(batch.batch).toMatchObject({ status: 'draft', source: 'import', fileName: 'DEMO-opening.xlsx', valueStatus: 'pending' });
    expect(batch.lines.map((l: { rack: string; location: string; pieces: number; oldMarking: string | null }) => [l.rack, l.location, l.pieces, l.oldMarking])).toEqual([['W-A/R01/C1', 'main', 1, 'XL-9'], ['W-B/QC', 'qc_hold', 2, null]]);
    expect((await send('stores', 'POST', `/opening-stock/${batch.batch.id}/approve`, { version: batch.batch.version })).json().pieces).toBe(2);
    expect((await send('owner', 'GET', '/stock?q=XL-9')).json().pieces).toHaveLength(1);
    // The same file again would count the stock twice: Check already says so, and Import (the same check) saves nothing.
    const again = (await send('stores', 'POST', '/imports/opening-stock/check', { fileName: 'DEMO-opening.xlsx', fileBase64 })).json();
    expect(again.counts).toMatchObject({ ready: 0, exists: 2, problem: 4 });
    expect(again.rows.find((r: { status: string }) => r.status === 'exists').note).toMatch(/Already imported from DEMO-opening.xlsx as opening-stock batch #\d+ \(approved\)/);
    const twice = await send('stores', 'POST', '/imports/opening-stock/commit', { fileName: 'DEMO-opening.xlsx', fileBase64, checkToken: again.checkToken });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toMatch(/no rows ready/);
    // Only Main stock is ever sellable: the QC-hold bundle is shown in its own location.
    const qc = (await send('owner', 'GET', '/stock?location=qc_hold')).json();
    expect(qc.pieces.map((x: { locationLabel: string; pieces: number }) => [x.locationLabel, x.pieces])).toEqual([['QC hold', 2]]);
  });
});

describe('No purchase rate reaches someone who may not see it (Codex, 18 Nov 2026: one shared redaction on the server)', () => {
  /** Every money field found anywhere in a reply, with its path. */
  function moneyIn(x: unknown, path = ''): string[] {
    if (Array.isArray(x)) return x.flatMap((v, i) => moneyIn(v, `${path}[${i}]`));
    if (x === null || typeof x !== 'object') return [];
    return Object.entries(x as Record<string, unknown>).flatMap(([k, v]) =>
      MONEY_KEYS.has(k) && v !== null && v !== undefined ? [`${path}.${k}=${String(v)}`] : moneyIn(v, `${path}.${k}`));
  }

  it('RP — redactMoney takes every rate and value out, at any depth, and leaves everything else', () => {
    const data = { rate: '95.00', lines: [{ value: '10.00', pieces: [{ pieceValue: '5.00', number: '261113001' }], rowRate: '1', rateReason: 'DEMO', kg: '1.000' }], may: { money: false } };
    expect(redactMoney(data, true)).toBe(data);
    expect(redactMoney(data, false)).toEqual({ rate: null, lines: [{ value: null, pieces: [{ pieceValue: null, number: '261113001' }], rowRate: null, rateReason: null, kg: '1.000' }], may: { money: false } });
  });

  it('RP — Stores receives no rate, value or amount from any GRN, stock, opening-stock or rate-pending route; an Owner does', async () => {
    const posted = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.grn WHERE status = 'posted' AND EXISTS (SELECT 1 FROM erp.grn_line WHERE grn_id = grn.id AND value > 0) ORDER BY id DESC LIMIT 1`)).rows[0]!.id;
    const piece = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.stock_piece WHERE value > 0 ORDER BY id LIMIT 1`)).rows[0]!.id;
    const batch = (await t.pool.query<{ id: number }>(`SELECT batch_id::int AS id FROM erp.opening_stock_line_rate ORDER BY batch_id DESC LIMIT 1`)).rows[0]!.id;
    const urls = ['/grns', `/grns/${posted}`, `/grns/open-lines?vendorId=${v['DEMO Mumbai Alloys']}`, '/stock?pageSize=200', `/stock/pieces/${piece}`, '/stock/rate-pending', '/opening-stock', `/opening-stock/${batch}`];
    for (const url of urls) {
      const r = await send('stores', 'GET', url);
      expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
      expect(moneyIn(r.json()), url).toEqual([]);
    }
    // The Owner sees them: the same routes carry money, so nothing above was empty by accident.
    for (const url of [`/grns/${posted}`, '/stock?pageSize=200', `/stock/pieces/${piece}`, `/opening-stock/${batch}`]) {
      expect(moneyIn((await send('owner', 'GET', url)).json()).length, url).toBeGreaterThan(0);
    }
    // The Excel export of the stock register has no rate or value column, and no figure from one.
    const x = await send('stores', 'GET', '/stock/export.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.rawPayload as unknown as ArrayBuffer);
    const header = (wb.worksheets[0]!.getRow(1).values as unknown[]).map(String);
    expect(header.filter((h) => /Value|Rate/.test(h))).toEqual([]);
  });
});

describe('GRN history', () => {
  it('Activity log — a GRN’s History opens with its lines and bars (the GRN id is compared as a number and as text correctly)', async () => {
    const id = (await t.pool.query<{ id: number }>(`SELECT g.id::int AS id FROM erp.grn g WHERE EXISTS (SELECT 1 FROM erp.grn_line l JOIN erp.grn_piece p ON p.grn_line_id = l.id WHERE l.grn_id = g.id) ORDER BY g.id LIMIT 1`)).rows[0]!.id;
    const r = await send('owner', 'GET', `/grns/${id}/history`);
    expect(r.statusCode, r.body).toBe(200);
    const tables = new Set((r.json().entries as { tableName: string }[]).map((e) => e.tableName));
    expect([...tables]).toEqual(expect.arrayContaining(['grn', 'grn_line', 'grn_piece']));
  });
});
