import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

const TABLE = path.resolve(import.meta.dirname, '../../docs/security/role_permissions.md');
const ROLE_COLUMNS = ['owner', 'accounts_head', 'accounts', 'sales', 'purchase', 'stores_dispatch', 'cutting_operator', 'view_only'];

interface TableRow {
  key: string;
  description: string;
  group: string;
  ticks: Set<string>;
}

/** The owner's table, read from the markdown file. */
async function readOwnerTable(): Promise<{ rows: TableRow[]; groups: string[] }> {
  const rows: TableRow[] = [];
  const groups: string[] = [];
  let group = '';
  for (const line of (await readFile(TABLE, 'utf8')).split('\n')) {
    if (!line.startsWith('| ')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells[0]!.startsWith('**')) {
      group = cells[0]!.replace(/\*/g, '');
      groups.push(group);
      continue;
    }
    const m = /^`([a-z._]+)`$/.exec(cells[0]!);
    if (!m) continue;
    const ticks = new Set(ROLE_COLUMNS.filter((_, i) => cells[2 + i] === '✓'));
    rows.push({ key: m[1]!, description: cells[1]!, group, ticks });
  }
  return { rows, groups };
}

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

describe('Role permissions — the database matches docs/security/role_permissions.md', () => {
  it('Roles — the 63 permissions, their wording, groups and order are exactly those of the owner-approved table (12 Oct 2026, changed 24 and 25 Oct 2026, step 2b1 included; grade.manage added 28 Oct 2026; five added 15 Nov 2026, step 3b1, as the owner answered on 13 Nov 2026; qc.mark, qc.release, vendor_return.create, mtc.attach and grn.reversal.request added 17 Nov 2026, step 3b2; sales.enquiry.create and sales.settings.edit added in Phase 4a1)', async () => {
    const { rows, groups } = await readOwnerTable();
    expect(rows).toHaveLength(63);
    const db = await t.pool.query<{ key: string; description: string; group: string }>('SELECT key, description, "group" FROM erp.permission ORDER BY sort_order');
    expect(db.rows).toEqual(rows.map((r) => ({ key: r.key, description: r.description, group: r.group })));
    expect([...new Set(db.rows.map((r) => r.group))]).toEqual(groups);
  });

  it('Roles — every tick in the table is granted and every blank is denied, for all eight roles', async () => {
    const { rows } = await readOwnerTable();
    const db = await t.pool.query<{ role: string; key: string }>(
      'SELECT r.key AS role, rp.permission_key AS key FROM erp.role_permission rp JOIN erp.role r ON r.id = rp.role_id',
    );
    const granted = new Set(db.rows.map((r) => `${r.role}:${r.key}`));
    const expected = new Set(rows.flatMap((r) => [...r.ticks].map((role) => `${role}:${r.key}`)));
    expect([...granted].filter((g) => !expected.has(g)).sort(), 'granted in the database but not ticked in the table').toEqual([]);
    expect([...expected].filter((e) => !granted.has(e)).sort(), 'ticked in the table but missing in the database').toEqual([]);
  });

  it('Roles — the Owner column is fully ticked and the Owner role holds everything', async () => {
    const { rows } = await readOwnerTable();
    expect(rows.every((r) => r.ticks.has('owner'))).toBe(true);
    const me = await t.request({ method: 'GET', url: '/auth/me', cookie: ownerCookie });
    expect(me.json().user.permissions).toHaveLength(63);
  });
});

describe('What each role may do (screen)', () => {
  it('Roles — a Sales user cannot open or change the grid (403)', async () => {
    const cookie = await t.login(sales);
    expect((await t.request({ method: 'GET', url: '/roles/permissions', cookie })).statusCode).toBe(403);
    expect((await t.request({ method: 'PUT', url: '/roles/sales/permissions', cookie, payload: { permissions: ['margin.view'] } })).statusCode).toBe(403);
  });

  it('Roles — the grid shows the 63 permissions grouped as in the table, with each role\'s ticks', async () => {
    const res = await t.request({ method: 'GET', url: '/roles/permissions', cookie: ownerCookie });
    expect(res.statusCode).toBe(200);
    const grid = res.json();
    expect(grid.groups.map((g: { name: string }) => g.name)).toEqual((await readOwnerTable()).groups);
    expect(grid.groups.flatMap((g: { permissions: unknown[] }) => g.permissions)).toHaveLength(63);
    expect(grid.roles.find((r: { key: string }) => r.key === 'cutting_operator').permissions).toEqual(['product.view', 'stock.cut', 'stock.view']);
  });

  it('Roles — an Owner changes what a role may do; it is logged with before and after, and applies on the next request', async () => {
    const cookie = await t.login(sales);
    expect((await t.request({ method: 'GET', url: '/security-log', cookie })).statusCode).toBe(403);

    const before = (await t.request({ method: 'GET', url: '/roles/permissions', cookie: ownerCookie })).json().roles.find((r: { key: string }) => r.key === 'sales').permissions;
    const res = await t.request({ method: 'PUT', url: '/roles/sales/permissions', cookie: ownerCookie, payload: { permissions: [...before, 'security.log.view'] } });
    expect(res.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/security-log', cookie })).statusCode).toBe(200);

    const { rows } = await t.pool.query(`SELECT actor_id, detail FROM erp.security_log WHERE event = 'role_permissions_changed' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].actor_id).toBe(owner.id);
    expect(rows[0].detail.role).toBe('sales');
    expect(rows[0].detail.from).toEqual(before);
    expect(rows[0].detail.to).toContain('security.log.view');

    await t.request({ method: 'PUT', url: '/roles/sales/permissions', cookie: ownerCookie, payload: { permissions: before } });
    expect((await t.request({ method: 'GET', url: '/security-log', cookie })).statusCode).toBe(403);
  });

  it('Roles — the Owner role cannot be changed, and an unknown permission is refused', async () => {
    const res = await t.request({ method: 'PUT', url: '/roles/owner/permissions', cookie: ownerCookie, payload: { permissions: [] } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/Owner role always has every permission/);
    const bad = await t.request({ method: 'PUT', url: '/roles/sales/permissions', cookie: ownerCookie, payload: { permissions: ['moon.landing'] } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('Owner alerts', () => {
  it('Alerts — every Owner sees the alerts; a non-Owner gets 403; an alert can be marked seen', async () => {
    const second = await t.createUser({ fullName: 'Demo Second Owner', email: 'owner2@example.test', roles: ['owner'] });
    await t.pool.query(`INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ('account_locked', 'app_user', $1, 'Demo Sales was locked')`, [sales.id]);
    const secondCookie = await t.login(second);
    const res = await t.request({ method: 'GET', url: '/alerts', cookie: secondCookie });
    expect(res.statusCode).toBe(200);
    expect(res.json().alerts.some((a: { message: string }) => a.message === 'Demo Sales was locked')).toBe(true);
    expect((await t.request({ method: 'GET', url: '/alerts', cookie: await t.login(sales) })).statusCode).toBe(403);

    const id = res.json().alerts[0].id;
    expect((await t.request({ method: 'PUT', url: `/alerts/${id}/seen`, cookie: ownerCookie })).statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/alerts', cookie: secondCookie })).json().alerts.some((a: { id: number }) => a.id === id)).toBe(false);
    expect((await t.request({ method: 'GET', url: '/alerts?all=true', cookie: secondCookie })).json().alerts.some((a: { id: number }) => a.id === id)).toBe(true);
  });
});
