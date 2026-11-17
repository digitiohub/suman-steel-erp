import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withActor } from '../src/audit.js';
import { cancelDocumentNumber, nextDocumentNumber, postChallanNumber } from '../src/numbering.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
let owner: DemoUser;
let sales: DemoUser;
let ownerCookie: string;

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'Demo Owner', email: 'owner@example.test', roles: ['owner'] });
  sales = await t.createUser({ fullName: 'Demo Sales', email: 'sales@example.test', roles: ['sales'] });
  ownerCookie = await t.login(owner);
});
afterAll(() => t.close());

const actor = () => ({ userId: owner.id, ip: '203.0.113.5', userAgent: 'test browser' });

describe('L05 / I05 — challan and invoice numbers', () => {
  it('L05 — the Owner enters the last number used at go-live, once; it then locks', async () => {
    const first = await t.request({ method: 'PUT', url: '/numbering/challan_invoice/start', cookie: ownerCookie, payload: { lastUsed: 1240 } });
    expect(first.statusCode).toBe(200);
    const again = await t.request({ method: 'PUT', url: '/numbering/challan_invoice/start', cookie: ownerCookie, payload: { lastUsed: 1300 } });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/locked/);
    const screen = await t.request({ method: 'GET', url: '/numbering', cookie: ownerCookie });
    const s = screen.json().series.find((x: { key: string }) => x.key === 'challan_invoice');
    expect(s).toMatchObject({ startNumber: 1240, startLocked: true, nextNumber: '1241' });
    const { rows } = await t.pool.query(`SELECT user_id, reason FROM erp.activity_log WHERE table_name = 'number_series' AND record_id = 'challan_invoice' ORDER BY id DESC LIMIT 1`);
    expect(rows[0]).toMatchObject({ user_id: owner.id, reason: 'Go-live start of challan_invoice set to 1240' });
  });

  it('L05 / I05 — posting a challan whose order has rates makes a draft invoice with the same number', async () => {
    const result = await withActor(t.pool, actor(), (db) => postChallanNumber(db, '2027-03-31', owner.id, true));
    expect(result.challan).toMatchObject({ formatted: '1241', documentType: 'delivery_challan', status: 'posted', fyLabel: '26-27' });
    expect(result.draftInvoice).toMatchObject({ formatted: '1241', documentType: 'sales_invoice', status: 'draft' });
    const noRates = await withActor(t.pool, actor(), (db) => postChallanNumber(db, '2027-03-31', owner.id, false));
    expect(noRates.challan.formatted).toBe('1242');
    expect(noRates.draftInvoice).toBeNull();
  });

  it('L05 — the number continues across 31 March → 1 April', async () => {
    const next = await withActor(t.pool, actor(), (db) => postChallanNumber(db, '2027-04-01', owner.id, true));
    expect(next.challan).toMatchObject({ formatted: '1243', fyLabel: '27-28' });
    expect(next.draftInvoice!.formatted).toBe('1243');
  });

  it('I05 — invoice numbers are unique per financial year and at most 16 characters', async () => {
    await expect(
      withActor(t.pool, actor(), (db) => db.query(`SELECT erp.claim_shared_number('challan_invoice', 'sales_invoice', 1241, '2027-03-31')`)),
    ).rejects.toThrow(/duplicate key/);
    await expect(
      t.pool.query(`INSERT INTO erp.number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types)
                    VALUES ('long_invoice', 'Long', 'INVOICE/{fy}/', true, 6, 16, ARRAY['sales_invoice'])`),
    ).rejects.toThrow(/longer than 16 characters/);
  });
});

describe('Numbering', () => {
  it('Numbering — 50 documents posted at once get 50 different, gap-free numbers', async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, () => withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'sales_order', 'sales_order', '2026-10-12', owner.id))),
    );
    const numbers = results.map((r) => r.number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(new Set(results.map((r) => r.formatted)).size).toBe(50);
    expect(results.map((r) => r.formatted)).toContain('SO/26-27/0001');
    expect(results.map((r) => r.formatted)).toContain('SO/26-27/0050');
  });

  it('Numbering — a posting that fails leaves no gap', async () => {
    const client = await t.pool.connect();
    try {
      await client.query('BEGIN');
      await nextDocumentNumber(client, 'purchase_order', 'purchase_order', '2026-10-12', owner.id);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const next = await withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'purchase_order', 'purchase_order', '2026-10-12', owner.id));
    expect(next.formatted).toBe('PO/26-27/0001');
  });

  it('Numbering — a cancelled document keeps its number and the number is never given out again', async () => {
    const q1 = await withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'quotation', 'quotation', '2026-10-12', owner.id));
    await withActor(t.pool, actor(), (db) => cancelDocumentNumber(db, q1.id));
    const { rows } = await t.pool.query('SELECT formatted, status FROM erp.document_number WHERE id = $1', [q1.id]);
    expect(rows[0]).toEqual({ formatted: 'QT/26-27/0001', status: 'cancelled' });
    const q2 = await withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'quotation', 'quotation', '2026-10-12', owner.id));
    expect(q2.formatted).toBe('QT/26-27/0002');
    await expect(t.pool.query('DELETE FROM erp.document_number WHERE id = $1', [q1.id])).rejects.toThrow(/never deleted/);
  });

  it('Numbering — a year-wise series restarts on 1 April', async () => {
    const march = await withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'quotation', 'quotation', '2027-03-31', owner.id));
    const april = await withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'quotation', 'quotation', '2027-04-01', owner.id));
    expect(march.formatted).toBe('QT/26-27/0003');
    expect(april.formatted).toBe('QT/27-28/0001');
  });

  it('Numbering — the Numbering screen is Owner only and lists every series with its next number', async () => {
    expect((await t.request({ method: 'GET', url: '/numbering', cookie: await t.login(sales) })).statusCode).toBe(403);
    const res = await t.request({ method: 'GET', url: '/numbering', cookie: ownerCookie });
    expect(res.json().series).toHaveLength(18);
    expect(res.json().series.map((s: { key: string }) => s.key)).toEqual(expect.arrayContaining(['job_work_order', 'purchase_bill']));
    expect(res.json().series.map((s: { key: string }) => s.key)).toContain('grn');
    expect(res.json().series.map((s: { key: string }) => s.key)).toContain('purchase_order_draft'); // DPO/26-27/0001, step 2r1 (017)
    expect(res.json().currentYear).toBe('26-27');
  });

  it('FY — only an Owner closes a year; nothing can be posted in a closed year', async () => {
    const salesCookie = await t.login(sales);
    expect((await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: salesCookie, payload: { status: 'closed' } })).statusCode).toBe(403);
    expect((await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: ownerCookie, payload: { status: 'closed' } })).statusCode).toBe(200);
    await expect(withActor(t.pool, actor(), (db) => nextDocumentNumber(db, 'quotation', 'quotation', '2026-10-12', owner.id))).rejects.toThrow(/closed/);
    expect((await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: ownerCookie, payload: { status: 'open', reason: 'late vendor bill' } })).statusCode).toBe(200);
    // The database refuses a non-Owner even if the server were bypassed.
    await expect(t.pool.query(`UPDATE erp.financial_year SET status = 'closed', closed_by = $1 WHERE label = '26-27'`, [sales.id])).rejects.toThrow(/Only an Owner/);
  });

  it('FY — reopening a closed year needs a reason and raises an alert to all Owners', async () => {
    expect((await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: ownerCookie, payload: { status: 'closed' } })).statusCode).toBe(200);
    const noReason = await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: ownerCookie, payload: { status: 'open' } });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json().error).toMatch(/reason/);
    expect((await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: ownerCookie, payload: { status: 'open', reason: '  ' } })).statusCode).toBe(400);
    // The database refuses a reopening without a reason even if the server were bypassed.
    await expect(t.pool.query(`UPDATE erp.financial_year SET status = 'open', reopened_by = $1 WHERE label = '26-27'`, [owner.id])).rejects.toThrow(/needs a reason/);
    expect((await t.request({ method: 'POST', url: '/financial-years/26-27/status', cookie: ownerCookie, payload: { status: 'open', reason: 'Vendor bill of March came late' } })).statusCode).toBe(200);
    const alerts = await t.request({ method: 'GET', url: '/alerts', cookie: ownerCookie });
    expect(alerts.statusCode).toBe(200);
    expect(alerts.json().alerts.map((a: { message: string }) => a.message)).toContain('Financial year 26-27 was reopened by Demo Owner. Reason: Vendor bill of March came late');
    const screen = await t.request({ method: 'GET', url: '/numbering', cookie: ownerCookie });
    expect(screen.json().years.find((y: { label: string }) => y.label === '26-27')).toMatchObject({ status: 'open', reopened_by_name: 'Demo Owner', reopen_reason: 'Vendor bill of March came late' });
    const { rows } = await t.pool.query(`SELECT reason, changes FROM erp.activity_log WHERE table_name = 'financial_year' AND record_id = '26-27' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].reason).toBe('Financial year 26-27 reopened: Vendor bill of March came late');
    expect(rows[0].changes.status).toEqual({ old: 'closed', new: 'open' });
  });
});

describe('Session limits', () => {
  it('Session limits — idle 15–240 minutes and absolute 4–24 hours; out of range is refused; defaults 60 and 12', async () => {
    const initial = await t.request({ method: 'GET', url: '/settings/session-limits', cookie: ownerCookie });
    expect(initial.json()).toMatchObject({ idleMinutes: 60, absoluteHours: 12 });
    for (const bad of [{ idleMinutes: 14, absoluteHours: 12 }, { idleMinutes: 241, absoluteHours: 12 }, { idleMinutes: 60, absoluteHours: 3 }, { idleMinutes: 60, absoluteHours: 25 }]) {
      const res = await t.request({ method: 'PUT', url: '/settings/session-limits', cookie: ownerCookie, payload: bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const ok = await t.request({ method: 'PUT', url: '/settings/session-limits', cookie: ownerCookie, payload: { idleMinutes: 30, absoluteHours: 8 } });
    expect(ok.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/settings/session-limits', cookie: ownerCookie })).json()).toMatchObject({ idleMinutes: 30, absoluteHours: 8 });
    const { rows } = await t.pool.query(`SELECT actor_id, detail FROM erp.security_log WHERE event = 'session_limits_changed' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].actor_id).toBe(owner.id);
    expect(rows[0].detail.to).toEqual({ session_idle_minutes: 30, session_absolute_hours: 8 });
    expect((await t.request({ method: 'PUT', url: '/settings/session-limits', cookie: await t.login(sales), payload: { idleMinutes: 60, absoluteHours: 12 } })).statusCode).toBe(403);
    await t.request({ method: 'PUT', url: '/settings/session-limits', cookie: ownerCookie, payload: { idleMinutes: 60, absoluteHours: 12 } });
  });

  it('Session limits — the database refuses values outside the range even if the server were bypassed', async () => {
    await expect(t.pool.query(`UPDATE erp.app_setting SET value = '10' WHERE key = 'session_idle_minutes'`)).rejects.toThrow(/session_idle_range/);
    await expect(t.pool.query(`UPDATE erp.app_setting SET value = '30' WHERE key = 'session_absolute_hours'`)).rejects.toThrow(/session_absolute_range/);
  });
});

// pg is imported so the test file type-checks the client type used by nextDocumentNumber.
void pg;
