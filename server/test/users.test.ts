import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OUTSIDE_ATTEMPTS_PER_DAY_ALERT } from '../src/auth/flows.js';
import { cookieOf, generatePassword, makeTestApp, OFFICE_IP, OFFICE_RANGE, ORIGIN, OUTSIDE_IP, ownerAlerts, securityEvents, type DemoUser, type TestApp } from './helpers.js';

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

const ownerPost = (url: string, payload?: InjectOptions['payload']) => t.request({ method: 'POST', url, cookie: ownerCookie, payload });
const ownerPut = (url: string, payload?: InjectOptions['payload']) => t.request({ method: 'PUT', url, cookie: ownerCookie, payload });

describe('Roles and permissions', () => {
  it('Permissions — a Sales user calling an Owner-only route directly gets 403', async () => {
    const cookie = await t.login(sales);
    for (const [method, url, payload] of [
      ['GET', '/users', undefined],
      ['POST', '/users', { fullName: 'X', email: 'x@example.test', roles: ['sales'] }],
      ['PUT', '/settings/office-login', { enabled: false, ranges: [] }],
      ['GET', '/security-log', undefined],
    ] as const) {
      const res = await t.request({ method, url, cookie, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error).toBe('You do not have permission to do this.');
    }
  });

  it('Permissions — without a session every protected route says "Please log in."', async () => {
    const res = await t.request({ method: 'GET', url: '/users' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'Please log in.', code: 'login_required' });
  });

  it('Permissions — every route declares the permission it needs (deny by default)', () => {
    const undeclared = t.app.routeDeclarations.filter((r) => r.permission === undefined);
    expect(t.app.routeDeclarations.length).toBeGreaterThan(10);
    expect(undeclared.map((r) => `${r.method} ${r.url}`)).toEqual([]);
  });

  it('Permissions — the eight roles exist and the Owner has every permission', async () => {
    const res = await t.request({ method: 'GET', url: '/roles', cookie: ownerCookie });
    expect(res.json().roles.map((r: { name: string }) => r.name)).toEqual([
      'Owner', 'Accounts head', 'Accounts', 'Sales', 'Purchase', 'Stores & dispatch', 'Cutting operator', 'View only',
    ]);
    const me = await t.request({ method: 'GET', url: '/auth/me', cookie: ownerCookie });
    expect(me.json().user.isOwner).toBe(true);
    expect(me.json().user.permissions).toContain('report.profit.view');
  });

  it('SC05 — there is no role switch: roles come only from the login', () => {
    const urls = t.app.routeDeclarations.map((r) => r.url.toLowerCase());
    expect(urls.some((u) => /switch|impersonat|act-as|become/.test(u))).toBe(false);
  });
});

describe('Users (Owner only)', () => {
  it('Users — adding a user gives a single-use set-up link valid 48 hours [PENDING users-8dec]', async () => {
    const res = await ownerPost('/users', { fullName: 'Demo Cutting', email: 'cutting@example.test', roles: ['cutting_operator'] });
    expect(res.statusCode).toBe(201);
    const { setupUrl, expiresAt } = res.json();
    expect(setupUrl).toMatch(new RegExp(`^${ORIGIN}/setup/[A-Za-z0-9_-]{40,}$`));
    expect(new Date(expiresAt).getTime() - t.clock.now().getTime()).toBe(48 * 3_600_000);

    const token = setupUrl.split('/setup/')[1];
    const who = await t.request({ method: 'GET', url: `/auth/setup/${token}` });
    expect(who.json()).toEqual({ fullName: 'Demo Cutting', loginName: 'cutting@example.test' });

    const weak = await t.request({ method: 'POST', url: `/auth/setup/${token}`, payload: { password: 'cutting123' } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error).toMatch(/own name/);

    const chosen = generatePassword();
    const set = await t.request({ method: 'POST', url: `/auth/setup/${token}`, payload: { password: chosen } });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toEqual({ next: 'totp_setup' });

    const again = await t.request({ method: 'POST', url: `/auth/setup/${token}`, payload: { password: chosen } });
    expect(again.statusCode).toBe(410);
    expect(again.json().error).toMatch(/already used: your password is set\. Log in/);
    expect((await securityEvents(t)).map((e) => e.event)).toEqual(expect.arrayContaining(['user_added', 'setup_link_issued', 'setup_link_used', 'password_set']));
  });

  it('Users — a user can be added with a user name only; the Owner needs an email', async () => {
    const res = await ownerPost('/users', { fullName: 'Demo Ravi', username: 'Ravi', roles: ['sales'] });
    expect(res.statusCode).toBe(201);
    const token = res.json().setupUrl.split('/setup/')[1];
    expect((await t.request({ method: 'GET', url: `/auth/setup/${token}` })).json()).toEqual({ fullName: 'Demo Ravi', loginName: 'ravi' });

    const neither = await ownerPost('/users', { fullName: 'Demo Nobody', roles: ['sales'] });
    expect(neither.statusCode).toBe(400);
    expect(neither.json().error).toMatch(/email or a user name/);
    const bad = await ownerPost('/users', { fullName: 'Demo Bad', username: 'ravi kumar!', roles: ['sales'] });
    expect(bad.statusCode).toBe(400);
    const taken = await ownerPost('/users', { fullName: 'Demo Copy', username: 'RAVI', roles: ['sales'] });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toMatch(/already taken/);
    const ownerNoEmail = await ownerPost('/users', { fullName: 'Demo Owner Two', username: 'owner2', roles: ['owner'] });
    expect(ownerNoEmail.statusCode).toBe(400);
    expect(ownerNoEmail.json().error).toMatch(/Owner must have an email/);
    const promote = await ownerPut(`/users/${res.json().id}/roles`, { roles: ['owner'] });
    expect(promote.statusCode).toBe(400);
  });

  it('Users — the list shows when each person last completed a login', async () => {
    const fresh = await t.createUser({ fullName: 'Demo Fresh', email: 'fresh@example.test', roles: ['view_only'] });
    const before = await t.request({ method: 'GET', url: '/users', cookie: ownerCookie });
    const never = before.json().users.find((u: { id: number }) => u.id === fresh.id);
    expect(never.lastLoginAt).toBeNull();
    await t.login(fresh);
    const after = await t.request({ method: 'GET', url: '/users', cookie: ownerCookie });
    const now = after.json().users.find((u: { id: number }) => u.id === fresh.id);
    expect(new Date(now.lastLoginAt).getTime()).toBe(t.clock.now().getTime());
  });

  it('Users — an expired set-up link is refused and says it expired; a new one replaces it', async () => {
    const res = await ownerPost('/users', { fullName: 'Demo Viewer', email: 'viewer@example.test', roles: ['view_only'] });
    const token = res.json().setupUrl.split('/setup/')[1];
    t.clock.advanceMinutes(48 * 60 + 1);
    const late = await t.request({ method: 'GET', url: `/auth/setup/${token}` });
    expect(late.statusCode).toBe(410);
    expect(late.json().error).toMatch(/expired \(it worked for 48 hours\)/);
    ownerCookie = await t.login(owner); // a day has passed: the Owner's own session has reached its 12-hour limit
    // The Owner can issue a fresh one for a user who never set a password.
    const renew = await ownerPost(`/users/${res.json().id}/setup-link`);
    expect(renew.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: `/auth/setup/${renew.json().setupUrl.split('/setup/')[1]}` })).statusCode).toBe(200);
    // The old link now says it was replaced, so nobody waits on a link that can never work again [PENDING users-8dec].
    expect((await t.request({ method: 'GET', url: `/auth/setup/${token}` })).json().error).toMatch(/replaced by a newer one/);
  });

  it('Users — the same email twice is refused', async () => {
    const res = await ownerPost('/users', { fullName: 'Copy', email: 'SALES@example.test', roles: ['sales'] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/already exists/);
  });

  it("Users — the Owner can correct a user's name, email and user name; the person logs in with the new one, same password and 2-step [PENDING users-4dec]", async () => {
    const u = await t.createUser({ fullName: 'Demo Typo', email: 'typo@example.test', roles: ['view_only'] });
    const res = await ownerPut(`/users/${u.id}/details`, { fullName: '  Demo Fixed  ', email: 'fixed@example.test', username: 'Fixed.One' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, changed: true });
    const row = (await t.request({ method: 'GET', url: '/users', cookie: ownerCookie })).json().users.find((x: { id: number }) => x.id === u.id);
    expect([row.fullName, row.email, row.username]).toEqual(['Demo Fixed', 'fixed@example.test', 'fixed.one']);
    const changed = (await securityEvents(t, u.id)).find((e) => e.event === 'user_details_changed');
    expect(changed?.detail).toEqual({ from: { fullName: 'Demo Typo', email: 'typo@example.test', username: null }, to: { fullName: 'Demo Fixed', email: 'fixed@example.test', username: 'fixed.one' } });
    // The old email no longer logs in; the new email and the new user name do.
    await expect(t.login({ ...u, login: 'typo@example.test' })).rejects.toThrow(/login failed/);
    await t.login({ ...u, login: 'fixed@example.test' });
    t.clock.advanceMinutes(1); // a 2-step code is used only once
    await t.login({ ...u, login: 'fixed.one' });
    // Saving the same values again changes nothing and logs nothing new.
    expect((await ownerPut(`/users/${u.id}/details`, { fullName: 'Demo Fixed', email: 'fixed@example.test', username: 'fixed.one' })).json()).toEqual({ ok: true, changed: false });
  });

  it('Users — editing details is refused for a clash, a bad user name, no login at all, an Owner without email, or a non-Owner [PENDING users-4dec]', async () => {
    const u = await t.createUser({ fullName: 'Demo Edit', email: 'edit@example.test', roles: ['view_only'] });
    const cases: [Record<string, string>, number, RegExp][] = [
      [{ fullName: 'Demo Edit', email: 'SALES@example.test' }, 409, /already exists/],
      [{ fullName: 'Demo Edit', email: 'edit@example.test', username: 'ravi kumar!' }, 400, /2 to 40 letters/],
      [{ fullName: 'Demo Edit', email: '', username: '' }, 400, /email or a user name/],
      [{ fullName: '   ' }, 400, /full name/],
    ];
    for (const [body, code, msg] of cases) {
      const res = await ownerPut(`/users/${u.id}/details`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(code);
      expect(res.json().error).toMatch(msg);
    }
    const ownerNoEmail = await ownerPut(`/users/${owner.id}/details`, { fullName: 'Demo Owner', username: 'boss' });
    expect(ownerNoEmail.statusCode).toBe(400);
    expect(ownerNoEmail.json().error).toMatch(/Owner must have an email/);
    const asSales = await t.request({ method: 'PUT', url: `/users/${u.id}/details`, cookie: await t.login(sales), payload: { fullName: 'Hacked', email: 'edit@example.test' } });
    expect(asSales.statusCode).toBe(403);
  });

  it('Users — roles can be assigned and the change is logged', async () => {
    const res = await ownerPut(`/users/${sales.id}/roles`, { roles: ['sales', 'view_only'] });
    expect(res.statusCode).toBe(200);
    const list = await t.request({ method: 'GET', url: '/users', cookie: ownerCookie });
    expect(list.json().users.find((u: { id: number }) => u.id === sales.id).roles).toEqual(['sales', 'view_only']);
    expect((await securityEvents(t, sales.id)).some((e) => e.event === 'role_changed')).toBe(true);
    await ownerPut(`/users/${sales.id}/roles`, { roles: ['sales'] });
  });

  it("Users — disabling a user with a reason takes effect at once: the user's open session stops working", async () => {
    const victim = await t.createUser({ fullName: 'Demo Leaver', email: 'leaver@example.test', roles: ['accounts'] });
    const cookie = await t.login(victim);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(200);

    const noReason = await ownerPost(`/users/${victim.id}/disable`, { reason: '' });
    expect(noReason.statusCode).toBe(400);
    const res = await ownerPost(`/users/${victim.id}/disable`, { reason: 'Left the company' });
    expect(res.statusCode).toBe(200);

    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(401);
    const login = await t.request({ method: 'POST', url: '/auth/login', payload: { login: victim.login, password: victim.password } });
    expect(login.statusCode).toBe(401);
    expect(login.json().error).toBe('Wrong login name or password.');
    expect((await securityEvents(t, victim.id)).some((e) => e.event === 'user_disabled' && e.detail.reason === 'Left the company')).toBe(true);
  });

  it('Users — nobody can disable themselves', async () => {
    const res = await ownerPost(`/users/${owner.id}/disable`, { reason: 'test' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('You cannot disable yourself.');
  });

  it('Users — the last active Owner cannot lose the Owner role', async () => {
    const res = await ownerPut(`/users/${owner.id}/roles`, { roles: ['accounts_head'] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/last active Owner/);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie: ownerCookie })).json().user.isOwner).toBe(true);
  });

  it('Users — a second Owner can be disabled when another remains; the last one cannot', async () => {
    const second = await t.createUser({ fullName: 'Demo Second Owner', email: 'owner2@example.test', roles: ['owner'] });
    const secondCookie = await t.login(second);
    const ok = await ownerPost(`/users/${second.id}/disable`, { reason: 'Temporary owner no longer needed' });
    expect(ok.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie: secondCookie })).statusCode).toBe(401);
  });

  it("Users — resetting someone's 2-step verification needs the Owner's own code and ends their sessions", async () => {
    const victim = await t.createUser({ fullName: 'Demo Lost Phone', email: 'lostphone@example.test', roles: ['purchase'] });
    const cookie = await t.login(victim);

    const wrong = await ownerPost(`/users/${victim.id}/totp-reset`, { ownerCode: '000000' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe('Your own 2-step code is wrong.');

    const ok = await ownerPost(`/users/${victim.id}/totp-reset`, { ownerCode: t.nextCode(owner) });
    expect(ok.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(401);
    const login = await t.request({ method: 'POST', url: '/auth/login', payload: { login: victim.login, password: victim.password } });
    expect(login.json()).toEqual({ next: 'totp_setup' });
    expect((await securityEvents(t, victim.id)).some((e) => e.event === 'totp_reset')).toBe(true);
  });

  it('Users — a disabled user can be enabled again with a reason and logs in with their own password and 2-step', async () => {
    const back = await t.createUser({ fullName: 'Demo Returner', email: 'returner@example.test', roles: ['stores_dispatch'] });
    expect((await ownerPost(`/users/${back.id}/enable`, { reason: 'Never left' })).json().error).toBe('This user is already active.');
    await ownerPost(`/users/${back.id}/disable`, { reason: 'On long leave' });

    expect((await ownerPost(`/users/${back.id}/enable`, { reason: '  ' })).statusCode).toBe(400);
    const salesCookie = await t.login(sales);
    expect((await t.request({ method: 'POST', url: `/users/${back.id}/enable`, cookie: salesCookie, payload: { reason: 'Back' } })).statusCode).toBe(403);

    const ok = await ownerPost(`/users/${back.id}/enable`, { reason: 'Back from leave' });
    expect(ok.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie: await t.login(back) })).statusCode).toBe(200);
    const row = (await t.request({ method: 'GET', url: '/users', cookie: ownerCookie })).json().users.find((u: { id: number }) => u.id === back.id);
    expect(row).toMatchObject({ isActive: true, disabledReason: null, roles: ['stores_dispatch'] });
    expect((await securityEvents(t, back.id)).some((e) => e.event === 'user_enabled' && e.detail.reason === 'Back from leave')).toBe(true);
  });

  it("Users — resetting a login needs the Owner's own code; the old password stops at once and a new set-up link starts them again", async () => {
    const forgot = await t.createUser({ fullName: 'Demo Forgetful', email: 'forgetful@example.test', roles: ['accounts'] });
    const cookie = await t.login(forgot);

    expect((await ownerPost(`/users/${owner.id}/login-reset`, { ownerCode: t.nextCode(owner) })).json().error).toMatch(/cannot reset your own login/);
    const wrong = await ownerPost(`/users/${forgot.id}/login-reset`, { ownerCode: '000000' });
    expect(wrong.statusCode).toBe(401);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(200); // a wrong code changes nothing

    const ok = await ownerPost(`/users/${forgot.id}/login-reset`, { ownerCode: t.nextCode(owner) });
    expect(ok.statusCode).toBe(200);
    expect(new Date(ok.json().expiresAt).getTime() - t.clock.now().getTime()).toBe(48 * 3_600_000);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(401);
    const old = await t.request({ method: 'POST', url: '/auth/login', payload: { login: forgot.login, password: forgot.password } });
    expect(old.json().error).toBe('Wrong login name or password.');

    const token = ok.json().setupUrl.split('/setup/')[1];
    const set = await t.request({ method: 'POST', url: `/auth/setup/${token}`, payload: { password: generatePassword() } });
    expect(set.json()).toEqual({ next: 'totp_setup' });
    expect((await securityEvents(t, forgot.id)).map((e) => e.event)).toEqual(expect.arrayContaining(['login_reset', 'setup_link_issued', 'setup_link_used']));
  });

  it('Users — users are never deleted (the database refuses)', async () => {
    await expect(t.pool.query('DELETE FROM erp.app_user WHERE id = $1', [sales.id])).rejects.toThrow(/never deleted/);
  });

  it('Security log — the Owner can read it; it shows who, when, address and device', async () => {
    const res = await t.request({ method: 'GET', url: '/security-log?limit=5', cookie: ownerCookie });
    expect(res.statusCode).toBe(200);
    const entry = res.json().entries[0];
    expect(entry).toMatchObject({ ip: expect.any(String), user_agent: 'test browser' });
    expect(entry.at).toBeDefined();
  });
});

describe('Office-only login', () => {
  it('Office-only login — ships switched off, cannot be switched on with an empty list, and the list cannot be emptied while on', async () => {
    const initial = await t.request({ method: 'GET', url: '/settings/office-login', cookie: ownerCookie });
    expect(initial.json()).toEqual({ enabled: false, ranges: [] });

    const empty = await ownerPut('/settings/office-login', { enabled: true, ranges: [] });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toMatch(/at least one office address/);

    const bad = await ownerPut('/settings/office-login', { enabled: true, ranges: ['office-router'] });
    expect(bad.statusCode).toBe(400);

    const on = await ownerPut('/settings/office-login', { enabled: true, ranges: [OFFICE_RANGE] });
    expect(on.statusCode).toBe(200);

    const emptied = await ownerPut('/settings/office-login', { enabled: true, ranges: [] });
    expect(emptied.statusCode).toBe(400);
    expect((await t.request({ method: 'GET', url: '/settings/office-login', cookie: ownerCookie })).json()).toEqual({ enabled: true, ranges: [OFFICE_RANGE] });
    expect((await securityEvents(t)).some((e) => e.event === 'office_login_changed')).toBe(true);
  });

  it('Office-only login — a Sales user from an outside address is refused, with the message for the screen', async () => {
    const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password }, ip: OUTSIDE_IP });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'You can log in only from the office. Contact the Owner.', code: 'outside_office' });
    expect((await securityEvents(t, sales.id)).some((e) => e.event === 'login_refused_outside' && e.ip === OUTSIDE_IP)).toBe(true);
  });

  it('Office-only login — the Owner from the same outside address is allowed (always with 2-step)', async () => {
    const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: owner.login, password: owner.password }, ip: OUTSIDE_IP });
    expect(res.statusCode).toBe(200);
    expect(res.json().next).toBe('totp');
    const cookie = await t.login(owner, OUTSIDE_IP);
    expect((await t.request({ method: 'GET', url: '/users', cookie, ip: OUTSIDE_IP })).statusCode).toBe(200);
  });

  it('Office-only login — an open session from the office stops working from outside', async () => {
    const cookie = await t.login(sales, OFFICE_IP);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie, ip: OFFICE_IP })).statusCode).toBe(200);
    const outside = await t.request({ method: 'GET', url: '/auth/me', cookie, ip: OUTSIDE_IP });
    expect(outside.statusCode).toBe(403);
    expect(outside.json().code).toBe('outside_office');
    expect((await securityEvents(t, sales.id)).some((e) => e.event === 'request_refused_outside')).toBe(true);
  });

  it(`Office-only login — ${OUTSIDE_ATTEMPTS_PER_DAY_ALERT} refused attempts in a day raise an owner alert; the attempts are in the security log`, async () => {
    const before = (await ownerAlerts(t)).filter((a) => a.kind === 'outside_office_logins').length;
    for (let i = 0; i < OUTSIDE_ATTEMPTS_PER_DAY_ALERT; i++) {
      await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password }, ip: OUTSIDE_IP });
    }
    const alerts = (await ownerAlerts(t)).filter((a) => a.kind === 'outside_office_logins');
    expect(alerts.length).toBe(before + 1);
    expect(alerts.at(-1)!.message).toContain('Demo Sales');
    const refused = (await securityEvents(t, sales.id)).filter((e) => e.event === 'login_refused_outside');
    expect(refused.length).toBeGreaterThanOrEqual(OUTSIDE_ATTEMPTS_PER_DAY_ALERT);
  });

  it('Office-only login — an excepted user may log in from anywhere until the end date, with a reason recorded', async () => {
    const noReason = await ownerPut(`/users/${sales.id}/login-anywhere`, { allowed: true, reason: '', until: null });
    expect(noReason.statusCode).toBe(400);

    const until = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(t.clock.now().getTime() + 2 * 86_400_000));
    const ok = await ownerPut(`/users/${sales.id}/login-anywhere`, { allowed: true, reason: 'Travelling to customers in Pune', until });
    expect(ok.statusCode).toBe(200);
    expect((await securityEvents(t, sales.id)).some((e) => e.event === 'login_anywhere_changed' && e.detail.reason === 'Travelling to customers in Pune')).toBe(true);

    const allowed = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password }, ip: OUTSIDE_IP });
    expect(allowed.statusCode).toBe(200);

    t.clock.advance(3 * 86_400_000); // past the end date
    const expired = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password }, ip: OUTSIDE_IP });
    expect(expired.statusCode).toBe(403);

    ownerCookie = await t.login(owner); // three days have passed: the Owner's own session reached its limit
    const off = await ownerPut(`/users/${sales.id}/login-anywhere`, { allowed: false });
    expect(off.statusCode).toBe(200);
    const list = await t.request({ method: 'GET', url: '/users', cookie: ownerCookie });
    expect(list.json().users.find((u: { id: number }) => u.id === sales.id).loginAnywhere).toBe(false);
  });

  it('Office-only login — the Owner can switch it off again', async () => {
    const off = await ownerPut('/settings/office-login', { enabled: false, ranges: [OFFICE_RANGE] });
    expect(off.statusCode).toBe(200);
    const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password }, ip: OUTSIDE_IP });
    expect(res.statusCode).toBe(200);
  });
});

describe('First Owner (npm run setup:owner)', () => {
  const serverDir = path.resolve(import.meta.dirname, '..');

  function runSetupOwner(databaseUrl: string, key: Buffer, name: string, email: string): { status: number; out: string } {
    try {
      const out = execFileSync(process.execPath, ['--import=tsx', 'src/cli/setupOwner.ts', '--name', name, '--email', email], {
        cwd: serverDir,
        env: { ...process.env, DATABASE_URL: databaseUrl, APP_ENCRYPTION_KEY: key.toString('base64'), APP_URL: ORIGIN },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: 0, out };
    } catch (err) {
      const e = err as { status: number; stdout: string; stderr: string };
      return { status: e.status, out: `${e.stdout}${e.stderr}` };
    }
  }

  it('Setup owner — refuses to run when an active Owner already exists', () => {
    const result = runSetupOwner(t.databaseUrl, t.encryptionKey, 'Another Owner', 'another@example.test');
    expect(result.status).toBe(1);
    expect(result.out).toMatch(/An active Owner already exists/);
  });

  it('Setup owner — on an empty system it creates the Owner without a password and prints a 30-minute single-use link', async () => {
    const fresh = await makeTestApp();
    try {
      const result = runSetupOwner(fresh.databaseUrl, fresh.encryptionKey, 'Demo First Owner', 'first@example.test');
      expect(result.status, result.out).toBe(0);
      const url = result.out.match(/https:\/\/erp\.test\/setup\/[A-Za-z0-9_-]+/)?.[0];
      expect(url).toBeDefined();
      const token = url!.split('/setup/')[1]!;

      const { rows } = await fresh.pool.query('SELECT password_hash FROM erp.app_user WHERE email = $1', ['first@example.test']);
      expect(rows[0].password_hash).toBeNull();

      const who = await fresh.request({ method: 'GET', url: `/auth/setup/${token}` });
      expect(who.json().fullName, who.body).toBe('Demo First Owner');
      const link = await fresh.pool.query(`SELECT purpose, expires_at - created_at AS valid_for FROM erp.setup_link ORDER BY id DESC LIMIT 1`);
      expect(link.rows[0]).toEqual({ purpose: 'owner_setup', valid_for: { minutes: 30 } });

      // Running again before the Owner has set up renews the link instead of refusing.
      const renewed = runSetupOwner(fresh.databaseUrl, fresh.encryptionKey, 'Demo First Owner', 'first@example.test');
      expect(renewed.status, renewed.out).toBe(0);
      expect(renewed.out).toMatch(/link renewed/);
      const token2 = renewed.out.match(/\/setup\/([A-Za-z0-9_-]+)/)![1]!;
      expect((await fresh.request({ method: 'GET', url: `/auth/setup/${token}` })).statusCode).toBe(410); // the first link is now used up
      const set = await fresh.request({ method: 'POST', url: `/auth/setup/${token2}`, payload: { password: generatePassword() } });
      expect(set.statusCode).toBe(200);
      expect(set.json()).toEqual({ next: 'totp_setup' });
      const setup = await fresh.request({ method: 'POST', url: '/auth/totp/setup', cookie: cookieOf(set) });
      expect(setup.statusCode).toBe(200);
    } finally {
      await fresh.close();
    }
  });
});

describe('Screens — every server address is passed on by the development server', () => {
  it('Routes — every route prefix of the server is in the Vite proxy list (web/vite.config.ts), so no screen action is lost in development', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const config = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/vite.config.ts'), 'utf8');
    const listed = new Set([...config.match(/const apiPaths = \[([^\]]*)\]/)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!));
    const prefixes = new Set(t.app.routeDeclarations.map((r) => `/${r.url.split('/')[1]}`).filter((p) => p !== '/'));
    expect([...prefixes].filter((p) => !listed.has(p)).sort()).toEqual([]);
    // Production routing, once it is written (deploy/): every Caddyfile names every prefix too.
    const { existsSync, readdirSync } = await import('node:fs');
    const deploy = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../deploy');
    const caddyfiles = existsSync(deploy) ? readdirSync(deploy, { recursive: true, encoding: 'utf8' }).filter((f) => /(^|\/)Caddyfile/.test(f)) : [];
    for (const f of caddyfiles) {
      const text = readFileSync(path.join(deploy, f), 'utf8');
      expect([...prefixes].filter((p) => !new RegExp(`${p}(/|\\*|\\s|$)`, 'm').test(text)).sort(), `deploy/${f}`).toEqual([]);
    }
  });

  it('Routes — every address a screen calls is one the server has, so no button calls nowhere', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/src');
    const prefixes = new Set(t.app.routeDeclarations.map((r) => `/${r.url.split('/')[1]}`));
    const called = new Map<string, string>();
    for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((n) => /\.tsx?$/.test(n))) {
      const text = readFileSync(path.join(src, f), 'utf8');
      // api('POST', `/vendor-requests/${id}/approve`) and downloadPost(`/imports/...`): the first fixed path segment.
      for (const m of text.matchAll(/(?:api(?:<[^>]*>)?\('(?:GET|POST|PUT|PATCH|DELETE)',\s*|download(?:Post|Get)?\()[`']\/([a-z][a-z-]*)/g)) called.set(`/${m[1]}`, f);
      // Download links: href={`/activity-log/export.pdf?…`}.
      for (const m of text.matchAll(/href=\{`\/([a-z][a-z-]*)[^`]*\.(?:xlsx|pdf)/g)) called.set(`/${m[1]}`, f);
    }
    expect(called.size).toBeGreaterThan(10);
    expect([...called].filter(([p]) => !prefixes.has(p)).map(([p, f]) => `${p} (${f})`)).toEqual([]);
  });
});
