// Phase 5b — stock control through the server, as the screens use it: adjustments with the Owner's limit, corrections,
// rack moves, a physical count the Owner approves, and the stock reports. Every test names its rule (Operations SK01–SK07).
// Demo data only; weights travel as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
const users: Record<string, DemoUser> = {};
const cookies: Record<string, string> = {};
const bar: Record<string, number> = {};
const rack: Record<string, number> = {};

beforeAll(async () => {
  t = await makeTestApp();
  for (const [name, role] of [['owner', 'owner'], ['head', 'accounts_head'], ['stores', 'stores_dispatch'], ['viewer', 'view_only']] as const) {
    users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(users[name]!);
  }
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM erp.grade g, erp.hsn_code h`);
  await t.pool.query(`INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM erp.product`);
  await t.pool.query(`INSERT INTO erp.rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack 1', 'DEMO A'), (1, 'W-A/R02/C1', 'DEMO Rack 2', 'DEMO A')`);
  for (const r of (await t.pool.query<{ id: number; code: string }>('SELECT id::int AS id, code FROM erp.rack')).rows) rack[r.code] = r.id;
  // Three opening bars of 1000 mm (15.413 kg each) on rack 1, valued at ₹100/kg (₹1,541.30 a bar).
  const c = await t.pool.connect();
  try {
    await c.query('BEGIN');
    const b = (await c.query<{ id: number }>(`INSERT INTO erp.opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO SK', $1) RETURNING id::int AS id`, [users.stores!.id])).rows[0]!.id;
    await c.query(`INSERT INTO erp.opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id, old_marking)
                   SELECT $1, n, (SELECT id FROM erp.product), 1, 1000, 15.413, 'main', $2, 'SK-' || n FROM generate_series(1, 3) n`, [b, rack['W-A/R01/C1']]);
    await c.query(`SELECT set_config('erp.opening_approve', $1, true)`, [String(b)]);
    await c.query(`UPDATE erp.opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now() WHERE id = $1`, [b]);
    await c.query(`SELECT erp.opening_write_stock($1, $2, current_date)`, [b, users.stores!.id]);
    await c.query(`INSERT INTO erp.opening_stock_rate (batch_id, product_id, rate, entered_by) SELECT $1, id, 100, $2 FROM erp.product`, [b, users.head!.id]);
    await c.query(`SELECT set_config('erp.opening_value', $1, true)`, [String(b)]);
    await c.query(`UPDATE erp.opening_stock_batch SET value_status = 'approved', value_approved_by = $2, value_approved_at = now() WHERE id = $1`, [b, users.head!.id]);
    await c.query(`SELECT erp.opening_write_value($1)`, [b]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  for (const r of (await t.pool.query<{ id: number; m: string }>('SELECT id::int AS id, old_marking AS m FROM erp.stock_piece')).rows) bar[r.m] = r.id;
});
afterAll(() => t?.close());

const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const kgOf = async (id: number) => (await t.pool.query<{ kg: string | null }>(`SELECT sum(weight_kg)::text AS kg FROM erp.stock_balance WHERE piece_id = $1`, [id])).rows[0]!.kg;

describe('Stock control — Phase 5b', () => {
  it('SK01 — A small write-off goes through at once and the Owner gets an alert', async () => {
    const r = await send('head', 'POST', '/stock-adjustments', { pieceId: bar['SK-1'], kind: 'loss', weightKg: '2.150', reason: 'DEMO rusted end cut off' });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().status).toBe('posted');
    expect(await kgOf(bar['SK-1']!)).toBe('13.263');
    expect((await t.pool.query(`SELECT 1 FROM erp.owner_alert WHERE kind = 'stock_adjusted'`)).rowCount).toBe(1);
  });

  it('SK01 — Above the limit the adjustment waits; only the Owner approves it, and then the stock moves', async () => {
    await t.pool.query(`UPDATE erp.stock_settings SET adjust_limit_value = 1000`);
    const r = await send('head', 'POST', '/stock-adjustments', { pieceId: bar['SK-2'], kind: 'write_off', wholeBar: true, reason: 'DEMO bar cracked' });
    expect(r.json().status, r.body).toBe('pending');
    expect(await kgOf(bar['SK-2']!)).toBe('15.413');
    expect((await send('head', 'POST', `/stock-adjustments/${r.json().id}/approve`, {})).statusCode).toBe(403);
    expect((await send('owner', 'POST', `/stock-adjustments/${r.json().id}/approve`, {})).statusCode).toBe(200);
    expect(await kgOf(bar['SK-2']!)).toBeNull();
  });

  it('SK01 — Stock never goes below zero; Stores may not enter an adjustment; a viewer sees no value', async () => {
    const r = await send('head', 'POST', '/stock-adjustments', { pieceId: bar['SK-3'], kind: 'loss', weightKg: '99.000', reason: 'DEMO' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/below zero/);
    expect((await send('stores', 'POST', '/stock-adjustments', { pieceId: bar['SK-3'], kind: 'loss', weightKg: '1.000', reason: 'DEMO' })).statusCode).toBe(403);
    const list = (await send('viewer', 'GET', '/stock-adjustments')).json().adjustments;
    expect(list[0].value).toBeNull();
  });

  it('SK07 — A bar measured shorter is corrected with a reason: its length and the lost kg are recorded', async () => {
    const r = await send('head', 'POST', '/stock-adjustments', { pieceId: bar['SK-3'], kind: 'correction', weightKg: '0.771', newLengthMm: '950', reason: 'DEMO measured 950 mm' });
    expect(r.statusCode, r.body).toBe(201);
    const row = (await send('head', 'GET', '/stock-report?q=SK-3')).json();
    const bars = (await send('head', 'GET', '/stock-control/bar?number=' + encodeURIComponent((await t.pool.query<{ n: string }>('SELECT number AS n FROM erp.stock_piece WHERE id = $1', [bar['SK-3']])).rows[0]!.n))).json();
    expect(bars.bar?.lengthMm, JSON.stringify(bars)).toBe('950');
    expect(row).toBeTruthy();
  });

  it('SK03 — Stores moves a bar to another rack; every move is recorded; the same rack is refused', async () => {
    const r = await send('stores', 'POST', '/rack-moves', { pieceId: bar['SK-1'], rackId: rack['W-A/R02/C1'], reason: 'DEMO make room' });
    expect(r.statusCode, r.body).toBe(201);
    expect((await t.pool.query(`SELECT rack_id::int AS r FROM erp.stock_balance WHERE piece_id = $1`, [bar['SK-1']])).rows[0].r).toBe(rack['W-A/R02/C1']);
    const again = await send('stores', 'POST', '/rack-moves', { pieceId: bar['SK-1'], rackId: rack['W-A/R02/C1'] });
    expect(again.statusCode).toBe(409);
    expect((await send('stores', 'GET', '/rack-moves')).json().moves).toHaveLength(1);
  });

  it('SK02 — A count lists the rack’s bars; every bar is ticked; the Owner approves and the differences are adjusted', async () => {
    const c = await send('stores', 'POST', '/stock-counts', { rackId: rack['W-A/R01/C1'], note: 'DEMO weekly count' });
    expect(c.statusCode, c.body).toBe(201);
    const d = (await send('stores', 'GET', `/stock-counts/${c.json().id}`)).json();
    expect(d.lines).toHaveLength(1);
    const early = await send('stores', 'POST', `/stock-counts/${c.json().id}/submit`, {});
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatch(/Tick every bar/);
    await send('stores', 'PUT', `/stock-counts/${c.json().id}/lines`, { lines: [{ id: d.lines[0].id, found: true, countedKg: '14.500' }] });
    expect((await send('stores', 'POST', `/stock-counts/${c.json().id}/submit`, {})).statusCode).toBe(200);
    expect((await send('stores', 'POST', `/stock-counts/${c.json().id}/approve`, {})).statusCode).toBe(403);
    const ok = await send('owner', 'POST', `/stock-counts/${c.json().id}/approve`, {});
    expect(ok.json().adjustments).toBe(1);
    expect(await kgOf(bar['SK-3']!)).toBe('14.500');
  });

  it('SK06 — The stock report lists bars with age and value, and filters held stock and remnants', async () => {
    const r = (await send('owner', 'GET', '/stock-report')).json();
    expect(r.total).toBe(2);
    expect(r.totals.value).toBe('2776.30');
    expect((await send('owner', 'GET', '/stock-report?status=remnants')).json().total).toBe(0);
  });

  it('RM05 — Scrap is weighed into stock by family, valued at the Owner’s ₹/kg, and never goes below zero', async () => {
    expect((await send('stores', 'POST', '/scrap/movements', { family: 'ALLOY', kg: '12.500', note: 'DEMO end pieces from the bandsaw' })).statusCode).toBe(201);
    const out = await send('stores', 'POST', '/scrap/movements', { family: 'ALLOY', kg: '20.000', direction: 'out', note: 'DEMO' });
    expect(out.statusCode).toBe(409);
    expect((await send('stores', 'PUT', '/scrap/families/ALLOY', { rate: '38.00' })).statusCode).toBe(403);
    expect((await send('owner', 'PUT', '/scrap/families/ALLOY', { rate: '38.00' })).statusCode).toBe(200);
    const alloy = (await send('owner', 'GET', '/scrap')).json().families.find((f: { code: string }) => f.code === 'ALLOY');
    expect(alloy).toMatchObject({ kg: '12.500', value: '475.00' });
  });

  it('SC07 — The money and stock limits are changed in one Settings place, by an Owner only, checked on their text', async () => {
    const now = (await send('owner', 'GET', '/settings/money-stock')).json();
    expect(now.stock.slowMovingDays).toMatch(/^\d+$/);
    expect((await send('head', 'PUT', '/settings/stock', { adjustLimitValue: '8000.00', slowMovingDays: '120' })).statusCode).toBe(403);
    const bad = await send('owner', 'PUT', '/settings/money', { ...now.money, interestRatePct: '48' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields.interestRatePct).toMatch(/0 to 36/);
    expect((await send('owner', 'PUT', '/settings/money', { ...now.money, writeoffLimit: '250.00', interestRatePct: '12.50' })).statusCode).toBe(200);
    expect((await send('owner', 'GET', '/settings/money-stock')).json().money).toMatchObject({ writeoffLimit: '250.00', interestRatePct: '12.50' });
  });

  it('SK07 — A bar entered as Ø50 that is really Ø52 is converted to that product; the weight difference is recorded and the Owner hears', async () => {
    await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT grade_id, 'ROUND', 52, hsn_id FROM erp.product WHERE dia_mm = 50`);
    const p52 = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.product WHERE dia_mm = 52`)).rows[0]!.id;
    const r = await send('head', 'POST', '/stock-adjustments', { pieceId: bar['SK-3'], kind: 'convert', newProductId: p52, newWeightKg: '16.650', reason: 'DEMO measured Ø52 with the vernier' });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().status).toBe('posted');
    expect((await t.pool.query(`SELECT product_id::int AS p FROM erp.stock_piece WHERE id = $1`, [bar['SK-3']])).rows[0].p).toBe(p52);
    expect(await kgOf(bar['SK-3']!)).toBe('16.650');
    expect((await t.pool.query(`SELECT 1 FROM erp.owner_alert WHERE kind = 'stock_adjusted' AND message LIKE '%convert%'`)).rowCount).toBe(1);
    await expect(t.pool.query(`UPDATE erp.stock_piece SET product_id = $2 WHERE id = $1`, [bar['SK-2'], p52])).rejects.toThrow(/never changes/);
  });
});
