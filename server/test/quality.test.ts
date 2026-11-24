// Phase 3b2 — quality check per bar, hold and release, samples, rejected bars and the return challan, heat number and
// MTC, GRN reversal and the proposed requisitions, through the server as the screens use them. Every test names the rule
// it proves (docs/blueprint/Purchase.md Q07–Q10, N06–N08, O08; Masters P13). Owner's answers of 17 Nov 2026: QC and
// release by Stores or an Owner (qc.mark, qc.release); the Owners are alerted when Stores releases.
// Demo data only; money and weights always travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const v: Record<string, number> = {};
const p: Record<string, number> = {};
let rackId = 0;

const PDF = Buffer.from('%PDF-1.4\nDEMO mill test certificate\n').toString('base64');

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['owner2', 'owner'], ['purchase', 'purchase'], ['stores', 'stores_dispatch'], ['head', 'accounts_head'], ['sales', 'sales'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
      ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now()), ('7225', 'HSN', 'DEMO Plates', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Cold work')`);
  const hsn = (c: string) => `(SELECT id FROM erp.hsn_code WHERE code = '${c}')`;
  const grade = (c: string) => `(SELECT id FROM erp.grade WHERE code = '${c}')`;
  // P13 (owner, 28 Oct 2026): the reorder level's unit is fixed by the shape — mm for a round bar, pieces for a ring, kg for a plate.
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level) VALUES
      (${grade('EN31')}, 'ROUND', 50, ${hsn('7228')}, 'mm', 30000), (${grade('EN31')}, 'ROUND', 80, ${hsn('7228')}, NULL, NULL)`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product WHERE shape_code = 'ROUND'`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, thickness_mm, hsn_id, reorder_basis, reorder_level) VALUES (${grade('D2')}, 'PLATE', 20, ${hsn('7225')}, 'kg', 500)`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id, reorder_basis, reorder_level, buy_unit) VALUES (${grade('EN31')}, 'RING', 200, 100, 50, ${hsn('7228')}, 'pcs', 6, 'pcs')`);
  for (const r of (await t.pool.query<{ id: number; l: string }>(`SELECT id::int AS id, erp.product_label(id) AS l FROM erp.product`)).rows) p[r.l] = r.id;
  const type = `ARRAY[erp.list_entry_id('vendor_type', 'Supplier')]`;
  await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES
      ('DEMO Mumbai Alloys', ${type}, $1, 'AAKCM9106F', '27', 45), ('DEMO Pune Forgings', ${type}, $2, 'AAECM9101A', '27', 30)`,
  [gstin('27', 'AAKCM9106F'), gstin('27', 'AAECM9101A')]);
  for (const r of (await t.pool.query<{ id: number; n: string }>(`SELECT id::int AS id, legal_name AS n FROM erp.vendor`)).rows) v[r.n] = r.id;
  const s = await send('owner', 'PUT', '/purchase-settings', { approvalLimit: '500000', staffPct: '5', ownerPct: '10', tolerancePct: '2', calcTolerancePct: '2', weightLimitPct: '5' });
  expect(s.statusCode, s.body).toBe(200);
  const r = await send('stores', 'POST', '/racks', { code: 'W-A/R01/C1', name: 'DEMO Rack 1', area: 'DEMO Warehouse A' });
  rackId = r.json().id;
});
afterAll(() => t?.close());

function send(who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
}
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
const challan = () => `DEMO-QC-CH-${++challans}`;
const po = async (id: number) => (await send('purchase', 'GET', `/purchase-orders/${id}`)).json();
const grn = async (id: number, who = 'stores') => (await send(who, 'GET', `/grns/${id}`)).json();
const bar = async (id: number, who = 'stores') => (await send(who, 'GET', `/qc/bars/${id}`)).json();

interface Received { poId: number; grnId: number; challanNo: string; bars: { id: number; number: string }[] }

/**
 * Purchase orders `n` bars of EN31 Ø50 (per bar, MTC required or not); Stores receives them on one GRN, each 5500 mm,
 * with a heat number per bar when given, and posts it. Returns the bars as stock pieces.
 */
async function receive(vendor: string, n: number, opts: { heats?: (string | null)[]; mtc?: boolean; poId?: number; poLineId?: number } = {}): Promise<Received> {
  let poId = opts.poId;
  let poLineId = opts.poLineId;
  if (!poId) {
    const o = await send('purchase', 'POST', '/purchase-orders', { vendorId: v[vendor], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: opts.mtc ?? false, lines: [{ productId: p['EN31 Round Ø50'], quantity: String(n), unit: 'bar', rate: '8100', rateBasis: 'per_bar' }] });
    expect(o.statusCode, o.body).toBe(201);
    poId = o.json().id as number;
    const c = await send('purchase', 'POST', `/purchase-orders/${poId}/confirm`, { version: (await po(poId)).order.version });
    expect(c.statusCode, c.body).toBe(200);
    poLineId = (await po(poId)).lines[0].id;
  }
  const challanNo = challan();
  const g = await send('stores', 'POST', '/grns', { vendorId: v[vendor], challanNo, challanDate: today(), lines: [{ poLineId, actualWeightKg: (84.774 * n).toFixed(3) }] });
  expect(g.statusCode, g.body).toBe(201);
  const grnId = g.json().id as number;
  const lineId = (await grn(grnId)).lines[0].id as number;
  for (let i = 0; i < n; i++) {
    const heat = opts.heats?.[i];
    const a = await send('stores', 'POST', `/grns/${grnId}/lines/${lineId}/bars`, { lengthMm: '5500', rackId, ...(heat ? { heatNo: heat } : {}) });
    expect(a.statusCode, a.body).toBe(201);
  }
  const posted = await send('stores', 'POST', `/grns/${grnId}/post`, { version: (await grn(grnId)).grn.version });
  expect(posted.statusCode, posted.body).toBe(200);
  const pieces = (await grn(grnId)).lines[0].pieces as { pieceId: number; pieceNumber: string }[];
  return { poId: poId!, grnId, challanNo, bars: pieces.map((x) => ({ id: x.pieceId, number: x.pieceNumber })) };
}

/** Marks a bar as the QC screen does: open it (its version), then the button. */
async function mark(who: string, pieceId: number, action: string, reason?: string) {
  const version = (await bar(pieceId, who)).bar.version;
  return send(who, 'POST', `/qc/bars/${pieceId}/mark`, { action, version, ...(reason === undefined ? {} : { reason }) });
}
const received = async (poId: number) => {
  const o = await po(poId);
  return `${o.order.status} ${o.lines[0].received}`;
};
const ownerAlerts = async (kind: string) => (await t.pool.query<{ message: string }>(`SELECT message FROM erp.owner_alert WHERE kind = $1 ORDER BY id`, [kind])).rows.map((r) => r.message);

describe('Quality check per bar (Q08, N06)', () => {
  it('Q08 — QC by bar number, not position: the bar typed from its painted number is the one marked, whatever the order of the list', async () => {
    const r = await receive('DEMO Mumbai Alloys', 3);
    const third = r.bars[2]!;
    // The list shows the bars newest first: the third bar is not in the third row; the screen finds it by its number.
    const list = (await send('stores', 'GET', '/qc/bars?status=waiting')).json();
    expect(list.bars.map((b: { number: string }) => b.number)).toContain(third.number);
    const found = await send('stores', 'GET', `/qc/find?number=${third.number}`);
    expect(found.statusCode, found.body).toBe(200);
    expect(found.json().id).toBe(third.id);
    expect((await send('stores', 'GET', '/qc/find?number=999999999')).json().error).toMatch(/No bar with the number 999999999/);
    const m = await mark('stores', third.id, 'hold', 'DEMO crack near the end');
    expect(m.statusCode, m.body).toBe(200);
    expect(m.json().message).toBe(`Bar ${third.number}: Put on QC hold. Now in: QC hold.`);
    const where = await Promise.all(r.bars.map(async (b) => (await bar(b.id)).bar.qcStatus));
    expect(where).toEqual(['waiting', 'waiting', 'hold']);
    expect((await bar(third.id)).marks.map((x: { actionLabel: string; reason: string; markedBy: string }) => `${x.actionLabel}: ${x.reason} (${x.markedBy})`)).toEqual(['Put on QC hold: DEMO crack near the end (DEMO stores)']);
  });

  it('Q08 — QC is marked by Stores or an Owner (qc.mark); Sales and Purchase are refused on the server; a reason is needed except for Accepted', async () => {
    const r = await receive('DEMO Mumbai Alloys', 2);
    const [a, b] = r.bars;
    for (const who of ['sales', 'purchase', 'viewer']) expect((await mark(who, a!.id, 'hold', 'DEMO')).statusCode, who).toBe(403);
    expect((await mark('stores', a!.id, 'reject')).json().fields.reason).toMatch(/what is wrong with the bar/);
    expect((await mark('stores', a!.id, 'accept')).statusCode).toBe(200);
    expect((await mark('owner', b!.id, 'accept')).statusCode).toBe(200);
    expect((await bar(a!.id)).bar.qcStatusLabel).toBe('Accepted');
    // The database refuses it too (second line of defence).
    await expect(asUser(users.sales!.id, (c) => c.query(`SELECT erp.require_reviewed('stock_piece', $1, erp.review_version('stock_piece', $1)); SELECT erp.qc_apply($1, 'hold', 'DEMO', $2, current_date)`.split(';')[0]!, [a!.id]).then(() =>
      c.query(`SELECT erp.qc_apply($1, 'hold', 'DEMO', $2, current_date)`, [a!.id, users.sales!.id])))).rejects.toThrow(/mark the quality of a bar/);
  });

  it('Q08 — A mark is given on the bar as it was seen: a bar changed after it was opened is refused', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    const seen = (await bar(r.bars[0]!.id)).bar.version;
    expect((await mark('owner', r.bars[0]!.id, 'hold', 'DEMO check the size')).statusCode).toBe(200);
    const stale = await send('stores', 'POST', `/qc/bars/${r.bars[0]!.id}/mark`, { action: 'reject', reason: 'DEMO', version: seen });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('This was changed after you opened it — please review again.');
  });

  it('N06 — Received on the order = arrived − rejected: 4 arrive, 1 rejected, 1 on hold → the order shows 3 received; a replacement on a fresh GRN completes it', async () => {
    const r = await receive('DEMO Mumbai Alloys', 4);
    expect(await received(r.poId)).toBe('received 4');
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO crack through the section')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('partially_received 3');
    expect((await mark('stores', r.bars[1]!.id, 'hold', 'DEMO surface marks')).statusCode).toBe(200);
    // The held bar counts as received (N06).
    expect(await received(r.poId)).toBe('partially_received 3');
    // Q10: the vendor replaces it on a fresh GRN against the same order.
    const again = await receive('DEMO Mumbai Alloys', 1, { poId: r.poId, poLineId: (await po(r.poId)).lines[0].id });
    expect(again.bars).toHaveLength(1);
    expect(await received(r.poId)).toBe('received 4');
  });
});

describe('Hold, release and samples (Q09, N07)', () => {
  it('Q09 — A held bar is refused on every outgoing path: sale, cut, transfer, challan and the return challan', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    const held = r.bars[0]!;
    expect((await mark('stores', held.id, 'hold', 'DEMO hardness to check')).statusCode).toBe(200);
    for (const [kind, words] of [['sale', 'sold'], ['cut', 'cut'], ['transfer', 'transferred'], ['challan', 'put on a challan']] as const) {
      await expect(asUser(users.owner!.id, (c) => c.query(
        `INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES ($1, $2, current_date, -1, -84.774, 'qc_hold', $3)`, [held.id, kind, rackId])), kind)
        .rejects.toThrow(`Bar ${held.number} is on QC hold: it cannot be ${words} until it is released to Main stock (Q09)`);
    }
    const rc = await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Mumbai Alloys'], vehicleNo: 'MH01AB1234', settlement: 'replacement', pieceIds: [held.id] });
    expect(rc.json().fields.bars).toBe(`Bar ${held.number} is QC hold: only rejected bars go back (Q10).`);
    // The stock enquiry shows held stock apart.
    const stock = (await send('stores', 'GET', '/stock?location=qc_hold')).json();
    expect(stock.pieces.map((x: { number: string }) => x.number)).toContain(held.number);
  });

  it('Q09 — Release needs the right person and a reason, on the version seen; when Stores releases, the Owners get an alert (bar, product, reason, who)', async () => {
    const r = await receive('DEMO Mumbai Alloys', 2);
    const [a, b] = r.bars;
    expect((await mark('stores', a!.id, 'hold', 'DEMO crack?')).statusCode).toBe(200);
    expect((await mark('stores', b!.id, 'hold', 'DEMO crack?')).statusCode).toBe(200);
    for (const who of ['purchase', 'sales', 'head']) expect((await mark(who, a!.id, 'release', 'DEMO')).statusCode, who).toBe(403);
    expect((await mark('stores', a!.id, 'release', '  ')).json().fields.reason).toBe('Give the reason for releasing the bar (Q09).');
    const before = (await ownerAlerts('qc_release')).length;
    const ok = await mark('stores', a!.id, 'release', 'DEMO crack ground out, within size');
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().message).toMatch(/The Owners have been told\.$/);
    expect((await ownerAlerts('qc_release')).slice(before)).toEqual([`Bar ${a!.number} (EN31 Round Ø50) was released from QC hold to Main stock by DEMO stores. Reason: DEMO crack ground out, within size`]);
    // An Owner releasing it himself raises no alert.
    expect((await mark('owner', b!.id, 'release', 'DEMO fine after checking')).statusCode).toBe(200);
    expect((await ownerAlerts('qc_release')).length).toBe(before + 1);
    expect((await bar(a!.id)).bar.qcStatusLabel).toBe('Accepted');
  });

  it('N07 — A bar marked Sample goes to "Samples", is never sellable, and goes back to Main stock only with a reason (Owner alert when Stores does it)', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    const s = r.bars[0]!;
    expect((await mark('stores', s.id, 'sample')).json().fields.reason).toBe('Say what the sample is for (N07).');
    expect((await mark('stores', s.id, 'sample', 'DEMO sample for the customer trial')).statusCode).toBe(200);
    expect((await bar(s.id)).bar.locationLabel).toBe('Samples');
    await expect(asUser(users.owner!.id, (c) => c.query(
      `INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES ($1, 'sale', current_date, -1, -84.774, 'samples', $2)`, [s.id, rackId])))
      .rejects.toThrow('is a sample: it cannot be sold');
    expect((await send('stores', 'GET', '/qc/bars?status=sample')).json().bars.map((x: { number: string }) => x.number)).toContain(s.number);
    expect((await mark('stores', s.id, 'release', 'DEMO trial over, back to stock')).statusCode).toBe(200);
    expect((await ownerAlerts('qc_release')).at(-1)).toBe(`Bar ${s.number} (EN31 Round Ø50) was released from Samples to Main stock by DEMO stores. Reason: DEMO trial over, back to stock`);
  });
});

describe('Rejected bars and the return challan (Q10)', () => {
  it('Q10 — Rejected bars go back on a return challan RC/26-27/…: only rejected bars of that vendor; the bars leave stock; no customer data', async () => {
    const r = await receive('DEMO Pune Forgings', 2);
    const [a, b] = r.bars;
    expect((await mark('stores', a!.id, 'reject', 'DEMO crack through the section')).statusCode).toBe(200);
    const toReturn = (await send('stores', 'GET', '/vendor-returns/to-return')).json().bars as { number: string; vendor: string }[];
    expect(toReturn.find((x) => x.number === a!.number)?.vendor).toBe('DEMO Pune Forgings');
    const bad = await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: '', ewayBillNo: '1234', settlement: '', pieceIds: [] });
    expect(bad.json().fields).toMatchObject({ vehicleNo: 'Enter the vehicle number.', ewayBillNo: 'An e-way bill number has 12 digits.', bars: 'Choose at least one bar.' });
    expect((await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Mumbai Alloys'], vehicleNo: 'MH12AB1234', settlement: 'replacement', pieceIds: [a!.id] })).json().fields.bars)
      .toBe(`Bar ${a!.number} did not come from this vendor (Q10).`);
    expect((await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: 'MH12AB1234', settlement: 'replacement', pieceIds: [b!.id] })).json().fields.bars)
      .toBe(`Bar ${b!.number} is Main stock: only rejected bars go back (Q10).`);
    // Owner, 17 Nov 2026: Stores, Purchase or an Owner makes it (vendor_return.create) — not Sales or Accounts.
    expect((await send('sales', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: 'MH12AB1234', settlement: 'debit_note', pieceIds: [a!.id] })).statusCode).toBe(403);
    expect((await send('purchase', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: 'MH12AB1234', settlement: 'debit_note', pieceIds: [a!.id] })).statusCode).toBe(201);
    const list = (await send('viewer', 'GET', '/vendor-returns')).json();
    const rc = list.returns[0];
    expect(rc).toMatchObject({ number: 'RC/26-27/0001', vendor: 'DEMO Pune Forgings', vehicleNo: 'MH12AB1234', bars: 1, settlement: 'debit_note' });
    const detail = (await send('viewer', 'GET', `/vendor-returns/${rc.id}`)).json();
    expect(detail.lines.map((l: { number: string; rejectReason: string }) => `${l.number}: ${l.rejectReason}`)).toEqual([`${a!.number}: DEMO crack through the section`]);
    expect(JSON.stringify(detail)).not.toMatch(/customer/i);
    expect((await bar(a!.id)).bar).toMatchObject({ location: null, locationLabel: 'Out of stock', returnedOn: { number: 'RC/26-27/0001' } });
    // A bar goes back once; the challan is permanent.
    expect((await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: 'MH12AB1234', settlement: 'debit_note', pieceIds: [a!.id] })).json().fields.bars).toMatch(/no longer in stock/);
    await expect(asUser(users.owner!.id, (c) => c.query(`UPDATE erp.vendor_return SET vehicle_no = 'X' WHERE id = $1`, [rc.id]))).rejects.toThrow(/permanent/);
  });

  it('Q10 — The "debit note pending" list keeps the bars sent back for a debit note (step 3c); rates and values only for those with cost.view', async () => {
    const forStores = (await send('stores', 'GET', '/vendor-returns/debit-note-pending')).json().bars;
    expect(forStores.length).toBeGreaterThan(0);
    expect(forStores[0]).toMatchObject({ returnNumber: 'RC/26-27/0001', rate: null, value: null });
    const forPurchase = (await send('purchase', 'GET', '/vendor-returns/debit-note-pending')).json().bars;
    expect(forPurchase[0]).toMatchObject({ returnNumber: 'RC/26-27/0001', rate: '8100.00', value: '8100.00' });
  });
});

describe('Heat number and MTC (Q07, O08)', () => {
  it('O08 — MTC attach clears pending only for that heat: bars of heat H 4471 are cleared, the bar of heat H 9001 stays "MTC pending"', async () => {
    const r = await receive('DEMO Mumbai Alloys', 3, { mtc: true, heats: ['H 4471', 'h4471', 'H 9001'] });
    expect((await Promise.all(r.bars.map(async (b) => (await bar(b.id)).bar.mtcPending)))).toEqual([true, true, true]);
    const candidates = (await send('stores', 'GET', '/mtc/candidates?heat=H4471')).json().bars.map((b: { number: string }) => b.number);
    expect(candidates).toEqual(expect.arrayContaining([r.bars[0]!.number, r.bars[1]!.number]));
    expect(candidates).not.toContain(r.bars[2]!.number);
    const wrong = await send('stores', 'POST', '/mtc', { heatNo: 'H4471', fileName: 'DEMO-mtc.pdf', fileBase64: PDF, pieceIds: [r.bars[2]!.id] });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error).toBe(`Bar ${r.bars[2]!.number} is of heat H 9001, not H4471: an MTC is linked only to the bars of its own heat (Q07)`);
    const ok = await send('stores', 'POST', '/mtc', { heatNo: 'H4471', fileName: 'DEMO-mtc-H4471.pdf', fileBase64: PDF, pieceIds: [r.bars[0]!.id, r.bars[1]!.id] });
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().message).toBe('MTC of heat H4471 attached to 2 bars; “MTC pending” is cleared on them.');
    expect((await Promise.all(r.bars.map(async (b) => (await bar(b.id)).bar.mtcPending)))).toEqual([false, false, true]);
    expect((await bar(r.bars[0]!.id)).mtc).toEqual([{ id: ok.json().id, heatNo: 'H4471', fileName: 'DEMO-mtc-H4471.pdf' }]);
    // The Dashboard count of "MTC pending" is the stock list's count.
    const pending = (await send('stores', 'GET', '/stock?status=mtc_pending')).json().pieces.map((x: { number: string }) => x.number);
    expect(pending).toContain(r.bars[2]!.number);
    expect(pending).not.toContain(r.bars[0]!.number);
  });

  it('Q07 — A bar without a heat number takes the heat of the MTC linked to it; the MTC is a PDF, JPG or PNG ≤ 10 MB checked by its content; opening it is logged', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1, { mtc: true });
    const fake = await send('stores', 'POST', '/mtc', { heatNo: 'H 5005', fileName: 'mtc.pdf', fileBase64: Buffer.from('<html>not a pdf</html>').toString('base64'), pieceIds: [r.bars[0]!.id] });
    expect(fake.json().fields.document).toBe('Only a PDF, JPG or PNG file is accepted (checked by its content, not its name).');
    const big = await send('stores', 'POST', '/mtc', { heatNo: 'H 5005', fileName: 'big.pdf', fileBase64: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024)]).toString('base64'), pieceIds: [r.bars[0]!.id] });
    expect(big.json().fields.document).toBe('The file is larger than 10 MB. Scan it again at a lower resolution.');
    expect((await send('viewer', 'POST', '/mtc', { heatNo: 'H 5005', fileName: 'm.pdf', fileBase64: PDF, pieceIds: [r.bars[0]!.id] })).statusCode).toBe(403);
    const ok = await send('stores', 'POST', '/mtc', { heatNo: 'H 5005', fileName: 'DEMO-mtc-H5005.pdf', fileBase64: PDF, pieceIds: [r.bars[0]!.id] });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await bar(r.bars[0]!.id)).bar).toMatchObject({ heatNo: 'H 5005', mtcPending: false });
    const file = await send('viewer', 'GET', `/mtc-files/${ok.json().id}/DEMO-mtc-H5005.pdf`);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    const logged = await t.pool.query(`SELECT 1 FROM erp.activity_log WHERE table_name = 'mtc_document' AND action = 'view' AND record_id = $1 AND user_id = $2`, [String(ok.json().id), users.viewer!.id]);
    expect(logged.rowCount).toBe(1);
  });
});

describe('GRN reversal (N08)', () => {
  it('N08 — Reversal is refused once any bar is used: a bar returned to the vendor stops it, with a plain reason', async () => {
    const r = await receive('DEMO Pune Forgings', 2);
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO wrong grade')).statusCode).toBe(200);
    expect((await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: 'MH12AB9999', settlement: 'replacement', pieceIds: [r.bars[0]!.id] })).statusCode).toBe(201);
    const ask = await send('stores', 'POST', `/grns/${r.grnId}/reversal`, { reason: 'DEMO received against the wrong order' });
    expect(ask.statusCode, ask.body).toBe(201);
    const g = (await grn(r.grnId, 'owner')).grn;
    expect(g.reversalProblems).toEqual([expect.stringMatching(new RegExp(`^Bar ${r.bars[0]!.number} was returned to the vendor on RC/26-27/\\d{4}: the GRN cannot be reversed \\(N08\\)\\.$`))]);
    const rev = g.reversals[0];
    const refused = await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version });
    expect(refused.json().fields.reverse).toMatch(/was returned to the vendor/);
    expect((await send('owner', 'POST', `/grn-reversals/${rev.id}/refuse`, { version: rev.version, note: 'DEMO a bar went back already' })).statusCode).toBe(200);
    expect((await grn(r.grnId)).grn.reversals[0]).toMatchObject({ status: 'refused', statusLabel: 'Refused', decisionNote: 'DEMO a bar went back already' });
  });

  it('N08 — Reversal restores order quantities: only an Owner reverses, on the version seen; the bars leave stock, nothing is deleted, and the challan can be entered again', async () => {
    const r = await receive('DEMO Mumbai Alloys', 2);
    expect((await mark('stores', r.bars[1]!.id, 'reject', 'DEMO bent')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('partially_received 1');
    expect((await send('viewer', 'POST', `/grns/${r.grnId}/reversal`, { reason: 'DEMO' })).statusCode).toBe(403);
    expect((await send('stores', 'POST', `/grns/${r.grnId}/reversal`, {})).json().fields.reason).toBe('Say what is wrong with the GRN (N08).');
    expect((await send('stores', 'POST', `/grns/${r.grnId}/reversal`, { reason: 'DEMO entered against the wrong vendor' })).statusCode).toBe(201);
    expect((await ownerAlerts('grn_reversal')).at(-1)).toMatch(/^DEMO stores asks to reverse GRN\/26-27\/\d{4} \(DEMO Mumbai Alloys, challan DEMO-QC-CH-\d+\)\. Reason: DEMO entered against the wrong vendor$/);
    const g = (await grn(r.grnId, 'owner')).grn;
    expect(g.reversalProblems).toEqual([]);
    const rev = g.reversals[0];
    expect((await send('stores', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version })).statusCode).toBe(403);
    // A bar changed after the Owner opened the GRN: the reversal is refused on the older version.
    expect((await mark('stores', r.bars[0]!.id, 'hold', 'DEMO check')).statusCode).toBe(200);
    const stale = await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version });
    expect(stale.statusCode).toBe(409);
    const fresh = (await grn(r.grnId, 'owner')).grn.reversals[0].version;
    const done = await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: fresh });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().number).toMatch(/^GRR\/26-27\/\d{4}$/);
    expect(await received(r.poId)).toBe('confirmed 0');
    const after = (await grn(r.grnId)).grn;
    expect(after).toMatchObject({ status: 'reversed', statusLabel: 'Reversed' });
    expect(after.statusReason).toBe(`Reversed by ${done.json().number}: DEMO entered against the wrong vendor`);
    for (const b of r.bars) expect((await bar(b.id)).bar.locationLabel).toBe('Out of stock');
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.stock_piece WHERE id = ANY($1::bigint[])`, [r.bars.map((b) => b.id)])).rows[0]!.n).toBe(2);
    const again = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: r.challanNo, challanDate: today(), lines: [{ poLineId: (await po(r.poId)).lines[0].id, actualWeightKg: '169.548' }] });
    expect(again.statusCode, again.body).toBe(201);
    expect((await send('owner', 'GET', '/grn-reversals?status=posted')).json().reversals.map((x: { grnId: number }) => x.grnId)).toContain(r.grnId);
  });
});

describe('An order in metres: exactly what was posted comes back (Codex P1, 17 Nov 2026)', () => {
  /** An order of Ø50 bought by the metre, and a GRN of two bars of `mm` each, posted. */
  async function metres(mm: string) {
    const o = await send('purchase', 'POST', '/purchase-orders', { vendorId: v['DEMO Mumbai Alloys'], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines: [{ productId: p['EN31 Round Ø50'], quantity: '5', unit: 'm', rate: '1500', rateBasis: 'per_metre' }] });
    expect(o.statusCode, o.body).toBe(201);
    const poId = o.json().id as number;
    expect((await send('purchase', 'POST', `/purchase-orders/${poId}/confirm`, { version: (await po(poId)).order.version })).statusCode).toBe(200);
    const kg = (await t.pool.query<{ kg: string }>(`SELECT erp.piece_calc_weight_kg($1, 2, $2::numeric, NULL)::text AS kg`, [p['EN31 Round Ø50'], mm])).rows[0]!.kg;
    const g = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Mumbai Alloys'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: (await po(poId)).lines[0].id, actualWeightKg: kg }] });
    expect(g.statusCode, g.body).toBe(201);
    const grnId = g.json().id as number;
    const lineId = (await grn(grnId)).lines[0].id as number;
    for (let i = 0; i < 2; i++) expect((await send('stores', 'POST', `/grns/${grnId}/lines/${lineId}/bars`, { lengthMm: mm, rackId })).statusCode).toBe(201);
    expect((await send('stores', 'POST', `/grns/${grnId}/post`, { version: (await grn(grnId)).grn.version })).statusCode).toBe(200);
    const bars = ((await grn(grnId)).lines[0].pieces as { pieceId: number }[]).map((x) => x.pieceId);
    return { poId, grnId, bars };
  }
  const receivedM = async (poId: number) => (await po(poId)).lines[0].received as string;

  it('N06 / N08 — Two bars of 1000.60 mm post 2.001 m; rejecting both takes back exactly 2.001 m (0 left), and so does a reversal', async () => {
    const a = await metres('1000.6');
    expect(await receivedM(a.poId)).toBe('2.001');
    for (const b of a.bars) expect((await mark('stores', b, 'reject', 'DEMO bent')).statusCode).toBe(200);
    expect(await receivedM(a.poId)).toBe('0');
    const b = await metres('1000.6');
    expect((await mark('stores', b.bars[0]!, 'reject', 'DEMO bent')).statusCode).toBe(200);
    expect((await send('stores', 'POST', `/grns/${b.grnId}/reversal`, { reason: 'DEMO entered twice' })).statusCode).toBe(201);
    const rev = (await grn(b.grnId, 'owner')).grn.reversals[0];
    const done = await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version });
    expect(done.statusCode, done.body).toBe(200);
    expect(await receivedM(b.poId)).toBe('0');
  });

  it('N08 — Two bars of 1000.40 mm (posted 2.001 m): a reversal leaves no phantom 0.001 m', async () => {
    const a = await metres('1000.4');
    expect(await receivedM(a.poId)).toBe('2.001');
    expect((await send('stores', 'POST', `/grns/${a.grnId}/reversal`, { reason: 'DEMO wrong order' })).statusCode).toBe(201);
    const rev = (await grn(a.grnId, 'owner')).grn.reversals[0];
    expect((await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version })).statusCode).toBe(200);
    expect(await receivedM(a.poId)).toBe('0');
    // Each bar's share: the running total rounded once — 1.000 m and 1.001 m, adding up to the 2.001 m posted.
    const shares = (await t.pool.query<{ q: string }>(`SELECT erp.piece_order_qty(id)::text AS q FROM erp.stock_piece WHERE id = ANY($1::bigint[]) ORDER BY id`, [a.bars])).rows.map((r) => r.q);
    expect(shares).toEqual(['1.000', '1.001']);
  });
});

describe('Owner’s answers of 17 Nov 2026', () => {
  it('3b2 permissions — return challan and MTC: Stores, Purchase, Owners; asking for a reversal: also the Accounts head; never Sales or Accounts', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    const pdf = Buffer.from('%PDF-1.4\n% DEMO MTC\n').toString('base64');
    expect((await send('sales', 'POST', '/mtc', { heatNo: 'H 1', fileName: 'm.pdf', fileBase64: pdf, pieceIds: [r.bars[0]!.id] })).statusCode).toBe(403);
    expect((await send('head', 'POST', '/mtc', { heatNo: 'H 1', fileName: 'm.pdf', fileBase64: pdf, pieceIds: [r.bars[0]!.id] })).statusCode).toBe(403);
    expect((await send('purchase', 'POST', '/mtc', { heatNo: 'H 1', fileName: 'm.pdf', fileBase64: pdf, pieceIds: [r.bars[0]!.id] })).statusCode).toBe(201);
    expect((await send('sales', 'POST', `/grns/${r.grnId}/reversal`, { reason: 'DEMO' })).statusCode).toBe(403);
    expect((await send('head', 'POST', `/grns/${r.grnId}/reversal`, { reason: 'DEMO wrong vendor' })).statusCode).toBe(201);
    expect((await send('head', 'GET', `/grns/${r.grnId}`)).json().may.askReversal).toBe(false);
    const roles = await t.pool.query<{ k: string; roles: string }>(
      `SELECT rp.permission_key AS k, string_agg(r.key, ',' ORDER BY r.key) AS roles FROM erp.role_permission rp JOIN erp.role r ON r.id = rp.role_id
        WHERE rp.permission_key IN ('vendor_return.create', 'mtc.attach', 'grn.reversal.request') GROUP BY 1 ORDER BY 1`);
    expect(Object.fromEntries(roles.rows.map((x) => [x.k, x.roles]))).toEqual({
      'grn.reversal.request': 'accounts_head,owner,purchase,stores_dispatch',
      'mtc.attach': 'owner,purchase,stores_dispatch',
      'vendor_return.create': 'owner,purchase,stores_dispatch',
    });
  });

  it('Q08 — A bar not checked yet stays usable, but every screen that shows or picks it says "QC not done yet"; once accepted, the warning goes', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1, { heats: ['H 8080'] });
    const b = r.bars[0]!;
    expect((await bar(b.id)).bar.qcWarning).toBe('QC not done yet');
    const stockRow = (await send('stores', 'GET', `/stock?q=${b.number}`)).json().pieces[0];
    expect(stockRow).toMatchObject({ number: b.number, location: 'main', qcWarning: 'QC not done yet' });
    const candidate = (await send('stores', 'GET', '/mtc/candidates?heat=H8080')).json().bars.find((x: { number: string }) => x.number === b.number);
    expect(candidate.qcWarning).toBe('QC not done yet');
    expect((await send('stores', 'GET', '/qc/bars?status=waiting')).json().bars.find((x: { number: string }) => x.number === b.number).qcWarning).toBe('QC not done yet');
    expect((await mark('stores', b.id, 'accept')).statusCode).toBe(200);
    expect((await bar(b.id)).bar.qcWarning).toBeNull();
    expect((await send('stores', 'GET', `/stock?q=${b.number}`)).json().pieces[0].qcWarning).toBeNull();
  });

  it('Q10 / Q09 — A rejected bar can be released before it is on a return challan, with a reason; the Owners are alerted when Stores does it', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    const b = r.bars[0]!;
    expect((await mark('stores', b.id, 'reject', 'DEMO looked cracked')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('confirmed 0');
    expect((await mark('stores', b.id, 'release', '')).json().fields.reason).toBe('Give the reason for releasing the bar (Q09).');
    expect((await mark('stores', b.id, 'release', 'DEMO only a paint mark, no crack')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('received 1');
    expect((await ownerAlerts('qc_release')).at(-1)).toBe(`Bar ${b.number} (EN31 Round Ø50) was released from Rejected — return to vendor to Main stock by DEMO stores. Reason: DEMO only a paint mark, no crack`);
  });
});

describe('Codex review of 17 Nov 2026 (second round)', () => {
  it('O14 / Q09 — A rejected bar released after its replacement came: the extra over the order needs an Owner; Stores is refused with a plain message', async () => {
    const r = await receive('DEMO Mumbai Alloys', 10);
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO crack')).statusCode).toBe(200);
    await receive('DEMO Mumbai Alloys', 1, { poId: r.poId, poLineId: (await po(r.poId)).lines[0].id });
    expect(await received(r.poId)).toBe('received 10');
    const refused = await mark('stores', r.bars[0]!.id, 'release', 'DEMO crack was only paint');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe(`Releasing bar ${r.bars[0]!.number} would make order ${(await po(r.poId)).order.number} line 1 10% more than ordered (its replacement has come): only an Owner may release it now, or send it back on a return challan (O14)`);
    expect(await received(r.poId)).toBe('received 10');
    expect((await bar(r.bars[0]!.id)).bar.location).toBe('rejected');
    expect((await mark('owner', r.bars[0]!.id, 'release', 'DEMO keep it, the extra is accepted')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('received 11');
  });

  it('O14 — Above the Owner limit nobody releases a rejected bar into the order: it goes back on a return challan', async () => {
    const r = await receive('DEMO Mumbai Alloys', 2);
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO crack')).statusCode).toBe(200);
    await receive('DEMO Mumbai Alloys', 1, { poId: r.poId, poLineId: (await po(r.poId)).lines[0].id });
    const refused = await mark('owner', r.bars[0]!.id, 'release', 'DEMO keep it');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/50% more than ordered — above the limit of 10%, so it cannot be accepted/);
  });

  it('Q08 — An old marking on two bars is never guessed: the screen asks for the ERP bar number; the bar number itself always opens its own bar', async () => {
    const c = await t.pool.connect();
    try {
      await c.query('BEGIN');
      const rackRow = (await c.query<{ id: number }>(`SELECT id::int AS id FROM erp.rack LIMIT 1`)).rows[0]!.id;
      const b = (await c.query<{ id: number }>(`INSERT INTO erp.opening_stock_batch (company_id, created_by, note) VALUES ((SELECT min(id) FROM erp.company), $1, 'DEMO two bars, one marking') RETURNING id::int AS id`, [users.stores!.id])).rows[0]!.id;
      for (const n of [1, 2]) {
        await c.query(`INSERT INTO erp.opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, rack_id, old_marking) VALUES ($1, $2, $3, 1, 1000, 15.413, $4, 'A-900')`, [b, n, p['EN31 Round Ø80'], rackRow]);
      }
      await c.query(`SELECT erp.require_reviewed('opening_stock', $1, erp.review_version('opening_stock', $1))`, [b]);
      await c.query(`SELECT set_config('erp.opening_approve', $1, true)`, [String(b)]);
      await c.query(`UPDATE erp.opening_stock_batch SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [b, users.stores!.id]);
      await c.query(`SELECT erp.opening_write_stock($1, $2, current_date)`, [b, users.stores!.id]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const both = (await t.pool.query<{ number: string; id: number }>(`SELECT number, id::int AS id FROM erp.stock_piece WHERE old_marking = 'A-900' ORDER BY number`)).rows;
    const r = await send('stores', 'GET', '/qc/find?number=A-900');
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(`The old marking A-900 is on 2 bars (${both.map((x) => x.number).join(', ')}). Type the ERP bar number painted on the bar instead (Q08).`);
    expect((await send('stores', 'GET', `/qc/find?number=${both[1]!.number}`)).json().id).toBe(both[1]!.id);
  });

  it('O13 — Every bar of a line rejected (net received 0): the line still keeps its product and unit, so a release can never land on a changed line', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO crack')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('confirmed 0');
    const lineId = (await po(r.poId)).lines[0].id as number;
    await expect(asUser(users.purchase!.id, async (c) => {
      await c.query(`SELECT set_config('erp.po_revision', $1, true)`, [String(r.poId)]);
      await c.query(`UPDATE erp.purchase_order_line SET product_id = $2 WHERE id = $1`, [lineId, p['EN31 Round Ø80']]);
    })).rejects.toThrow('Line 1 has goods received against it: its product and unit stay (O13)');
  });
});

describe('Codex review of 24 Nov 2026 — cancelling an order with a posted GRN (O11)', () => {
  const O11 = 'A GRN has been posted against this order: it cannot be cancelled. If the vendor will not send the rest, close the order instead (O11)';
  const cancel = (who: string, poId: number) => send(who, 'POST', `/purchase-orders/${poId}/cancel`, { reason: 'DEMO vendor cannot supply' });

  it('O11 — Every bar rejected (net received 0): cancelling is refused, by the cancel route and by the database itself', async () => {
    const r = await receive('DEMO Pune Forgings', 2);
    for (const b of r.bars) expect((await mark('stores', b.id, 'reject', 'DEMO cracked')).statusCode).toBe(200);
    expect(await received(r.poId)).toBe('confirmed 0');
    const refused = await cancel('purchase', r.poId);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe(`${O11}.`);
    await expect(asUser(users.owner!.id, (c) => c.query(`UPDATE erp.purchase_order SET status = 'cancelled', status_reason = 'DEMO' WHERE id = $1`, [r.poId]))).rejects.toThrow(O11);
    expect((await po(r.poId)).order.status).toBe('confirmed');
  });

  it('O11 / N08 — Once the GRN is fully reversed, the order can be cancelled again (a reversed GRN does not block it)', async () => {
    const r = await receive('DEMO Pune Forgings', 1);
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO wrong grade')).statusCode).toBe(200);
    expect((await cancel('purchase', r.poId)).statusCode).toBe(409);
    expect((await send('stores', 'POST', `/grns/${r.grnId}/reversal`, { reason: 'DEMO wrong vendor' })).statusCode).toBe(201);
    const rev = (await grn(r.grnId, 'owner')).grn.reversals[0];
    expect((await send('owner', 'POST', `/grn-reversals/${rev.id}/reverse`, { version: rev.version })).statusCode).toBe(200);
    const ok = await cancel('purchase', r.poId);
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await po(r.poId)).order.status).toBe('cancelled');
  });

  it('O11 / O12 / Q10 — Rejected bars sent back on a return challan, the rest kept: Purchase closes the order instead of cancelling it', async () => {
    const r = await receive('DEMO Pune Forgings', 3);
    expect((await mark('stores', r.bars[0]!.id, 'reject', 'DEMO cracked')).statusCode).toBe(200);
    expect((await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Pune Forgings'], vehicleNo: 'MH12DEMO11', settlement: 'debit_note', pieceIds: [r.bars[0]!.id] })).statusCode).toBe(201);
    expect(await received(r.poId)).toBe('partially_received 2');
    expect((await cancel('purchase', r.poId)).json().error).toBe(`${O11}.`);
    const closed = await send('purchase', 'POST', `/purchase-orders/${r.poId}/short-close`, { reason: 'DEMO vendor will not replace the cracked bar', choice: 'close' });
    expect(closed.statusCode, closed.body).toBe(200);
    expect((await po(r.poId)).order.status).toBe('short_closed');
  });

  it('O11 / O12 — A rejected bar is never released into a cancelled order; into a short-closed order only by an Owner', async () => {
    // Short-closed: Stores is refused, an Owner may (the order stays within what was ordered).
    const a = await receive('DEMO Pune Forgings', 3);
    expect((await mark('stores', a.bars[0]!.id, 'reject', 'DEMO cracked')).statusCode).toBe(200);
    expect((await send('purchase', 'POST', `/purchase-orders/${a.poId}/short-close`, { reason: 'DEMO no replacement', choice: 'close' })).statusCode).toBe(200);
    const storesTry = await mark('stores', a.bars[0]!.id, 'release', 'DEMO only paint');
    expect(storesTry.statusCode).toBe(409);
    expect(storesTry.json().error).toBe(`Order ${(await po(a.poId)).order.number} is closed: only an Owner may release bar ${a.bars[0]!.number} into it, or send it back on a return challan (O12)`);
    expect((await mark('owner', a.bars[0]!.id, 'release', 'DEMO only paint, keep it')).statusCode).toBe(200);
    expect(await received(a.poId)).toBe('short_closed 3');
    // Cancelled: an order cancelled before this rule existed (or by a step that bypassed it) never takes a bar back.
    const b = await receive('DEMO Pune Forgings', 1);
    expect((await mark('stores', b.bars[0]!.id, 'reject', 'DEMO cracked')).statusCode).toBe(200);
    const c = await t.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(`UPDATE erp.purchase_order SET status = 'cancelled', status_reason = 'DEMO cancelled by an older version' WHERE id = $1`, [b.poId]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    for (const who of ['stores', 'owner']) {
      const refused = await mark(who, b.bars[0]!.id, 'release', 'DEMO keep it');
      expect(refused.statusCode, who).toBe(409);
      expect(refused.json().error).toBe(`Order ${(await po(b.poId)).order.number} is cancelled: bar ${b.bars[0]!.number} cannot be released into it. Send it back on a return challan (O11)`);
    }
    // And the database never adds received quantity to a cancelled order, whatever step asks.
    await expect(asUser(users.owner!.id, (cl) => cl.query(`SELECT erp.po_line_receive((SELECT id FROM erp.purchase_order_line WHERE po_id = $1), 1)`, [b.poId])))
      .rejects.toThrow('The order is cancelled: nothing more is counted as received against it (O11)');
  });
});

describe('Codex review of 24 Nov 2026 (round 4) — values of rejected and replaced bars (N04, N09)', () => {
  const values = async (grnId: number) => (await t.pool.query<{ v: string | null }>(
    `SELECT sp.value::text AS v FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id WHERE gl.grn_id = $1 ORDER BY sp.id`, [grnId])).rows.map((r) => r.v);

  it('N04 — A draft order without a rate, every received bar rejected: once Purchase enters the rate and confirms, the bars are valued, and a bar released later is never “Rate pending”', async () => {
    const o = await send('purchase', 'POST', '/purchase-orders', { vendorId: v['DEMO Pune Forgings'], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines: [{ productId: p['EN31 Round Ø50'], quantity: '2', unit: 'bar' }] });
    expect(o.statusCode, o.body).toBe(201);
    const poId = o.json().id as number;
    const r = await receive('DEMO Pune Forgings', 2, { poId, poLineId: (await po(poId)).lines[0].id });
    expect(await values(r.grnId)).toEqual([null, null]);
    for (const b of r.bars) expect((await mark('stores', b.id, 'reject', 'DEMO cracked')).statusCode).toBe(200);
    expect(await received(poId)).toBe('draft 0');
    const d = await po(poId);
    const put = await send('purchase', 'PUT', `/purchase-orders/${poId}`, { vendorId: v['DEMO Pune Forgings'], deliveryDate: d.order.deliveryDate, deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, version: d.order.version, lines: [{ id: d.lines[0].id, productId: p['EN31 Round Ø50'], quantity: '2', unit: 'bar', rate: '8100', rateBasis: 'per_bar' }] });
    expect(put.statusCode, put.body).toBe(200);
    const c = await send('purchase', 'POST', `/purchase-orders/${poId}/confirm`, { version: (await po(poId)).order.version });
    expect(c.statusCode, c.body).toBe(200);
    expect(await received(poId)).toBe('confirmed 0');
    expect(await values(r.grnId)).toEqual(['8100.00', '8100.00']);
    expect((await grn(r.grnId, 'owner')).lines[0].value).toBe('16200.00');
    expect((await mark('stores', r.bars[0]!.id, 'release', 'DEMO only surface marks')).statusCode).toBe(200);
    expect(await received(poId)).toBe('partially_received 1');
    expect((await send('stores', 'GET', '/stock/rate-pending')).json().pieces.filter((x: { pieceId?: number; id?: number }) => (x.pieceId ?? x.id) === r.bars[0]!.id)).toHaveLength(0);
  });

  it('N09 / Q10 — A per-lot order of 10 bars for ₹1000: one bar rejected and returned, its replacement is valued at the share it frees (₹100), and the usable bars add up to ₹1000', async () => {
    const o = await send('purchase', 'POST', '/purchase-orders', { vendorId: v['DEMO Mumbai Alloys'], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines: [{ productId: p['EN31 Round Ø50'], quantity: '10', unit: 'bar', rate: '1000', rateBasis: 'per_lot' }] });
    expect(o.statusCode, o.body).toBe(201);
    const poId = o.json().id as number;
    expect((await send('purchase', 'POST', `/purchase-orders/${poId}/confirm`, { version: (await po(poId)).order.version })).statusCode).toBe(200);
    const poLineId = (await po(poId)).lines[0].id as number;
    const first = await receive('DEMO Mumbai Alloys', 10, { poId, poLineId });
    expect((await grn(first.grnId, 'owner')).lines[0].value).toBe('1000.00');
    expect((await mark('stores', first.bars[0]!.id, 'reject', 'DEMO cracked')).statusCode).toBe(200);
    expect((await send('stores', 'POST', '/vendor-returns', { vendorId: v['DEMO Mumbai Alloys'], vehicleNo: 'MH01DEMO04', settlement: 'replacement', pieceIds: [first.bars[0]!.id] })).statusCode).toBe(201);
    expect(await received(poId)).toBe('partially_received 9');
    const again = await receive('DEMO Mumbai Alloys', 1, { poId, poLineId });
    expect((await grn(again.grnId, 'owner')).lines[0].value).toBe('100.00');
    expect(await values(again.grnId)).toEqual(['100.00']);
    expect(await received(poId)).toBe('received 10');
    const usable = await t.pool.query<{ s: string }>(
      `SELECT sum(sp.value)::text AS s FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id
        WHERE gl.po_line_id = $1 AND NOT erp.piece_rejected_or_returned(sp.id)`, [poLineId]);
    expect(usable.rows[0]!.s).toBe('1000.00');
  });
});

describe('Proposed requisitions (P13)', () => {
  it('P13 — Proposals in the right unit: mm for bars, pieces for rings, kg for plates; Main stock only; one click makes a DRAFT requisition', async () => {
    const list = (await send('stores', 'GET', '/requisitions/proposals')).json();
    const byProduct = Object.fromEntries((list.proposals as { product: string; shortfall: string; shortfallUnit: string; quantity: string; unit: string }[])
      .map((x) => [x.product, `${x.shortfall} ${x.shortfallUnit} → ${x.quantity} ${x.unit}`]));
    // Ø50: Main stock is the bars received above that are still in Main stock; held, sample, rejected and reversed bars do not count.
    const mainMm = (await t.pool.query<{ s: string }>(`SELECT trim_scale(erp.reorder_stock($1))::text AS s`, [p['EN31 Round Ø50']])).rows[0]!.s;
    expect(Number(mainMm) % 5500).toBe(0);
    expect(byProduct['EN31 Ring OD 200 × ID 100 × H 50']).toBe('6 pcs → 6.000 pcs');
    expect(byProduct['D2 Plate 20 thick']).toBe('500 kg → 500.000 kg');
    if (Number(mainMm) < 30000) expect(byProduct['EN31 Round Ø50']).toMatch(new RegExp(`^${30000 - Number(mainMm)} mm → `));
    expect(list.total).toBe(list.proposals.length);
    const made = await send('stores', 'POST', '/requisitions/from-proposals', { productIds: [p['EN31 Ring OD 200 × ID 100 × H 50'], p['D2 Plate 20 thick']] });
    expect(made.statusCode, made.body).toBe(201);
    const req = (await send('stores', 'GET', `/requisitions/${made.json().id}`)).json();
    expect(req.requisition.status).toBe('draft');
    expect(req.lines.map((l: { product: string; quantity: string; unit: string }) => `${l.product} ${l.quantity} ${l.unit}`).sort()).toEqual(['D2 Plate 20 thick 500 kg', 'EN31 Ring OD 200 × ID 100 × H 50 6 pcs']);
    expect((await send('viewer', 'POST', '/requisitions/from-proposals', { productIds: [p['D2 Plate 20 thick']] })).statusCode).toBe(403);
    // The proposal now shows the draft requisition, so nobody asks twice without seeing it.
    const again = (await send('stores', 'GET', '/requisitions/proposals')).json().proposals.find((x: { product: string }) => x.product === 'D2 Plate 20 thick');
    expect(again.openRequisitions).toBe('draft requisition');
  });
});

describe('Proposed requisitions count Main stock and QC hold (owner, 17 Nov 2026)', () => {
  /** One order and one posted GRN of `bars` (each as the GRN screen adds it), for any product and unit. */
  async function receiveAny(productId: number, line: Record<string, unknown>, grnLine: Record<string, unknown>, bars: Record<string, unknown>[]) {
    const o = await send('purchase', 'POST', '/purchase-orders', { vendorId: v['DEMO Pune Forgings'], deliveryDate: plusDays(today(), 3), deliveryLateReason: '', paymentDays: '', freightTerms: 'paid', mtcRequired: false, lines: [{ productId, ...line }] });
    expect(o.statusCode, o.body).toBe(201);
    const poId = o.json().id as number;
    expect((await send('purchase', 'POST', `/purchase-orders/${poId}/confirm`, { version: (await po(poId)).order.version })).statusCode).toBe(200);
    const g = await send('stores', 'POST', '/grns', { vendorId: v['DEMO Pune Forgings'], challanNo: challan(), challanDate: today(), lines: [{ poLineId: (await po(poId)).lines[0].id, ...grnLine }] });
    expect(g.statusCode, g.body).toBe(201);
    const grnId = g.json().id as number;
    const lineId = (await grn(grnId)).lines[0].id as number;
    for (const b of bars) expect((await send('stores', 'POST', `/grns/${grnId}/lines/${lineId}/bars`, { rackId, ...b })).statusCode).toBe(201);
    const posted = await send('stores', 'POST', `/grns/${grnId}/post`, { version: (await grn(grnId)).grn.version });
    expect(posted.statusCode, posted.body).toBe(200);
    return ((await grn(grnId)).lines[0].pieces as { pieceId: number }[]).map((x) => x.pieceId);
  }
  const proposal = async (product: string) => (await send('purchase', 'GET', '/requisitions/proposals')).json().proposals.find((x: { product: string }) => x.product === product);

  it('P13 — Pieces (rings): 2 received, 1 on QC hold → stock 2 of the level 6 (4 pieces short), the held 1 shown in its own column; a sample never counts', async () => {
    const ring = 'EN31 Ring OD 200 × ID 100 × H 50';
    const before = await proposal(ring);
    const pieces = await receiveAny(p[ring]!, { quantity: '3', unit: 'pcs', rate: '1500', rateBasis: 'per_piece' }, { actualWeightKg: '27.750', vendorWeightKg: '27.750' }, [{ pieces: '1' }, { pieces: '1' }, { pieces: '1' }]);
    expect((await mark('stores', pieces[0]!, 'hold', 'DEMO check the bore')).statusCode).toBe(200);
    expect((await mark('stores', pieces[1]!, 'sample', 'DEMO customer trial')).statusCode).toBe(200);
    const after = await proposal(ring);
    expect(before).toMatchObject({ shortfall: '6', held: '0' });
    expect(after).toMatchObject({ shortfall: '4', shortfallUnit: 'pcs', held: '1' });
  });

  it('P13 — Kg (plates): two plates of 23.550 kg, one on QC hold → 47.1 kg counted of the level 500 kg, held 23.55 kg; a rejected plate never counts', async () => {
    const plate = 'D2 Plate 20 thick';
    const pieces = await receiveAny(p[plate]!, { quantity: '100', unit: 'kg', rate: '165', rateBasis: 'per_kg' }, { actualWeightKg: '70.650', vendorWeightKg: '70.650' },
      [{ widthMm: '300', lengthMm: '500' }, { widthMm: '300', lengthMm: '500' }, { widthMm: '300', lengthMm: '500' }]);
    expect((await mark('stores', pieces[0]!, 'hold', 'DEMO flatness')).statusCode).toBe(200);
    expect((await mark('stores', pieces[1]!, 'reject', 'DEMO wrong grade')).statusCode).toBe(200);
    expect(await proposal(plate)).toMatchObject({ shortfall: '452.9', shortfallUnit: 'kg', held: '23.55' });
  });

  it('P13 — mm (bars): the held bars of Ø50 are counted and shown apart; Rejected and Samples are not', async () => {
    const id = p['EN31 Round Ø50']!;
    const { rows } = await t.pool.query<{ main: string; held: string }>(
      `SELECT trim_scale(erp.reorder_stock_in($1, ARRAY['main']))::text AS main, trim_scale(erp.reorder_stock_in($1, ARRAY['qc_hold']))::text AS held`, [id]);
    expect(Number(rows[0]!.held)).toBeGreaterThan(0);
    const total = Number(rows[0]!.main) + Number(rows[0]!.held);
    const x = await proposal('EN31 Round Ø50');
    if (total < 30000) expect(x).toMatchObject({ shortfall: String(30000 - total), shortfallUnit: 'mm', held: rows[0]!.held });
    else expect(x).toBeUndefined();
    const notCounted = await t.pool.query<{ n: string }>(`SELECT trim_scale(erp.reorder_stock_in($1, ARRAY['rejected', 'samples']))::text AS n`, [id]);
    expect(Number((await t.pool.query<{ s: string }>(`SELECT erp.reorder_stock($1)::text AS s`, [id])).rows[0]!.s)).toBe(total);
    expect(Number(notCounted.rows[0]!.n)).toBeGreaterThan(0);
  });
});

describe('Rates and values stay with cost.view (shared redaction)', () => {
  it('Q08 — Stores receives no rate or value on the QC lists and a bar’s page; Purchase does', async () => {
    const r = await receive('DEMO Mumbai Alloys', 1);
    expect((await bar(r.bars[0]!.id, 'stores')).bar.value).toBeNull();
    expect((await bar(r.bars[0]!.id, 'purchase')).bar.value).toBe('8100.00');
    const rows = (await send('stores', 'GET', '/qc/bars')).json().bars as { value: string | null }[];
    expect(rows.every((x) => x.value === null)).toBe(true);
  });
});
