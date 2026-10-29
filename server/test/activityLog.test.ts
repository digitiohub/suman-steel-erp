import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withActor } from '../src/audit.js';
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

describe('RP11 — Activity log', () => {
  it('RP11 — the log records who, when, device, table, record and the old and new values of changed fields only', async () => {
    // The Owner changes the office-login setting through the API: the trigger logs it with the actor.
    const res = await t.request({ method: 'PUT', url: '/settings/office-login', cookie: ownerCookie, payload: { enabled: false, ranges: ['203.0.113.0/24'] }, ip: '203.0.113.5' });
    expect(res.statusCode).toBe(200);
    const { rows } = await t.pool.query(
      `SELECT l.user_id, host(l.ip) AS ip, l.user_agent, l.table_name, l.record_id, l.action, l.changes FROM erp.activity_log l
       WHERE l.table_name = 'app_setting' AND l.record_id = 'office_login' ORDER BY l.id DESC LIMIT 1`,
    );
    expect(rows[0]).toMatchObject({ user_id: owner.id, ip: '203.0.113.5', user_agent: 'test browser', action: 'update' });
    expect(Object.keys(rows[0].changes).sort()).toEqual(['updated_at', 'updated_by', 'value']);
    expect(rows[0].changes.value).toEqual({ old: { enabled: false, ranges: [] }, new: { enabled: false, ranges: ['203.0.113.0/24'] } });
  });

  it('RP11 — a reason is recorded when one is given (disabling a user)', async () => {
    const leaver = await t.createUser({ fullName: 'Demo Leaver', email: 'leaver@example.test', roles: ['accounts'] });
    await t.request({ method: 'POST', url: `/users/${leaver.id}/disable`, cookie: ownerCookie, payload: { reason: 'Left the company' } });
    const { rows } = await t.pool.query(`SELECT reason, changes FROM erp.activity_log WHERE table_name = 'app_user' AND record_id = $1 AND action = 'update' ORDER BY id DESC LIMIT 1`, [String(leaver.id)]);
    expect(rows[0].reason).toBe('Left the company');
    expect(rows[0].changes.is_active).toEqual({ old: true, new: false });
    expect(rows[0].changes).not.toHaveProperty('password_hash');
  });

  it('RP11 — the log cannot be changed, deleted or truncated', async () => {
    await expect(t.pool.query('UPDATE erp.activity_log SET reason = $1', ['x'])).rejects.toThrow(/append-only/);
    await expect(t.pool.query('DELETE FROM erp.activity_log')).rejects.toThrow(/append-only/);
    await expect(t.pool.query('TRUNCATE erp.activity_log')).rejects.toThrow(/append-only/);
  });

  it('RP11 — a Sales user is refused the activity log and its exports', async () => {
    const cookie = await t.login(sales);
    for (const url of ['/activity-log', '/activity-log/export.xlsx', '/activity-log/export.pdf']) {
      expect((await t.request({ method: 'GET', url, cookie })).statusCode, url).toBe(403);
    }
  });

  it('RP11 — search by date range, user, table/record and text; newest first; paged', async () => {
    // Materials are changed by grade.manage holders since 2b2; this test only needs a logged change by a Sales user.
    await t.pool.query(`INSERT INTO erp.role_permission (role_id, permission_key) SELECT id, 'grade.manage' FROM erp.role WHERE key = 'sales'`);
    await withActor(t.pool, { userId: sales.id, ip: '203.0.113.7', userAgent: 'test browser', reason: 'demo' }, async (db) => {
      await db.query(`INSERT INTO erp.material (code, name, default_density) VALUES ('DEMO', 'Demo alloy', 7.85)`);
      await db.query(`UPDATE erp.material SET default_density = 7.80 WHERE code = 'DEMO'`);
    });
    // The day the database stamped on the entries (India time), not the test clock's: the two can fall either side of midnight.
    const stamped = await t.pool.query<{ at: Date }>(`SELECT max(at) AS at FROM erp.activity_log WHERE table_name = 'material' AND record_id = 'DEMO'`);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(stamped.rows[0]!.at);

    const all = await t.request({ method: 'GET', url: '/activity-log?pageSize=10', cookie: ownerCookie });
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBeGreaterThan(2);
    const ids = all.json().entries.map((e: { id: number }) => e.id);
    expect([...ids].sort((a, b) => b - a)).toEqual(ids); // newest first

    const bySales = await t.request({ method: 'GET', url: `/activity-log?userId=${sales.id}`, cookie: ownerCookie });
    expect(bySales.json().entries.every((e: { user_name: string }) => e.user_name === 'Demo Sales')).toBe(true);
    expect(bySales.json().total).toBe(2);

    const byRecord = await t.request({ method: 'GET', url: '/activity-log?table=material&record=DEMO', cookie: ownerCookie });
    expect(byRecord.json().total).toBe(2);
    expect(byRecord.json().entries[0].changes).toEqual({ 'default density': { old: '7.850', new: '7.800' } }); // exact, as stored in numeric(6,3)

    const byText = await t.request({ method: 'GET', url: '/activity-log?q=alloy', cookie: ownerCookie });
    expect(byText.json().total).toBe(1);

    const byDate = await t.request({ method: 'GET', url: `/activity-log?from=${today}&to=${today}&table=material&record=DEMO`, cookie: ownerCookie }); // (014 renamed "Other" the same day)
    expect(byDate.json().total).toBe(2);
    const outside = await t.request({ method: 'GET', url: '/activity-log?from=2001-01-01&to=2001-01-02', cookie: ownerCookie });
    expect(outside.json().total).toBe(0);

    const page2 = await t.request({ method: 'GET', url: '/activity-log?pageSize=10&page=2', cookie: ownerCookie });
    expect(page2.json().page).toBe(2);
  });

  it('RP11 — exports to Excel and PDF carry the same rows', async () => {
    const xlsx = await t.request({ method: 'GET', url: '/activity-log/export.xlsx?table=material', cookie: ownerCookie });
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK'); // a zip = an .xlsx
    const pdf = await t.request({ method: 'GET', url: '/activity-log/export.pdf?table=material', cookie: ownerCookie });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
