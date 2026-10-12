import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCKOUT_MINUTES, MAX_FAILED_ATTEMPTS } from '../src/auth/flows.js';
import { cookieOf, generatePassword, makeTestApp, ownerAlerts, securityEvents, USER_AGENT, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
let owner: DemoUser;
let sales: DemoUser;

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'Demo Owner', email: 'owner@example.test', roles: ['owner'] });
  sales = await t.createUser({ fullName: 'Demo Sales', email: 'sales@example.test', roles: ['sales'] });
});
afterAll(() => t.close());

describe('Login', () => {
  it('Login — password then 2-step code; the cookie is HttpOnly, Secure, SameSite=Strict', async () => {
    const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ next: 'totp' });
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Strict/);

    // Before the code, nothing but the 2-step routes work.
    const early = await t.request({ method: 'GET', url: '/users', cookie: cookieOf(res) });
    expect(early.statusCode).toBe(401);
    expect(early.json().code).toBe('totp_required');

    const verified = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code: t.nextCode(sales) }, cookie: cookieOf(res) });
    expect(verified.statusCode).toBe(200);
    const me = await t.request({ method: 'GET', url: '/auth/me', cookie: cookieOf(verified) });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(sales.email);
    expect(me.json().user.username).toBeNull();
    expect(me.json().totpVerified).toBe(true);
    expect(JSON.stringify(me.json())).not.toMatch(/password|hash|secret/i);
  });

  it('Login — a new session id is issued at login and again after the 2-step code', async () => {
    const first = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password } });
    const second = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password } });
    expect(cookieOf(first)).not.toBe(cookieOf(second));
    const verified = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code: t.nextCode(sales) }, cookie: cookieOf(second) });
    expect(cookieOf(verified)).not.toBe(cookieOf(second));
    // The pre-2-step session is finished.
    const old = await t.request({ method: 'GET', url: '/auth/me', cookie: cookieOf(second) });
    expect(old.statusCode).toBe(401);
  });

  it('Login — the same message for a wrong email and a wrong password', async () => {
    const unknown = await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'nobody@example.test', password: 'whatever-123' } });
    const wrong = await t.request({ method: 'POST', url: '/auth/login', payload: { login: owner.login, password: 'whatever-123' } });
    expect(unknown.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
    expect(unknown.json().error).toBe('Wrong login name or password.');
  });

  it('Login — a reused 2-step code is refused', async () => {
    const a = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password } });
    const code = t.nextCode(sales);
    const ok = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code }, cookie: cookieOf(a) });
    expect(ok.statusCode).toBe(200);

    const b = await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: sales.password } });
    const again = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code }, cookie: cookieOf(b) });
    expect(again.statusCode).toBe(401);
    expect(again.json().error).toMatch(/already been used/);
  });

  it(`Login — ${MAX_FAILED_ATTEMPTS} wrong passwords lock the account for ${LOCKOUT_MINUTES} minutes and alert the Owner`, async () => {
    const victim = await t.createUser({ fullName: 'Demo Purchase', email: 'purchase@example.test', roles: ['purchase'] });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
      const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: victim.login, password: 'wrong-' + i } });
      expect(res.statusCode).toBe(401);
    }
    const locked = await t.request({ method: 'POST', url: '/auth/login', payload: { login: victim.login, password: victim.password } });
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error).toMatch(/Too many wrong attempts. Try again in 15 minutes/);

    const events = await securityEvents(t, victim.id);
    expect(events.map((e) => e.event)).toContain('lockout');
    expect((await ownerAlerts(t)).some((a) => a.kind === 'account_locked' && a.message.includes('Demo Purchase'))).toBe(true);

    t.clock.advanceMinutes(LOCKOUT_MINUTES + 1);
    const after = await t.request({ method: 'POST', url: '/auth/login', payload: { login: victim.login, password: victim.password } });
    expect(after.statusCode).toBe(200);
  });

  it('Login — wrong 2-step codes count towards the same lock', async () => {
    const victim = await t.createUser({ fullName: 'Demo Stores', email: 'stores@example.test', roles: ['stores_dispatch'] });
    const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: victim.login, password: victim.password } });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
      const bad = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code: '000000' }, cookie: cookieOf(res) });
      expect(bad.statusCode).toBe(401);
    }
    const locked = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code: t.nextCode(victim) }, cookie: cookieOf(res) });
    expect(locked.json().error).toMatch(/Too many wrong attempts/);
  });

  it('Login — too many attempts from one address are slowed down (rate limit)', async () => {
    const ip = '192.0.2.99';
    let last = 0;
    for (let i = 0; i < 25; i++) {
      const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'x@example.test', password: 'nothing-here' }, ip });
      last = res.statusCode;
      if (last === 429) break;
    }
    expect(last).toBe(429);
  });

  it('Security log — logins, successes and failures are recorded with who, when, address and device', async () => {
    const events = await securityEvents(t, sales.id);
    const success = events.find((e) => e.event === 'login_success');
    const failure = (await securityEvents(t, owner.id)).find((e) => e.event === 'login_failed');
    expect(success).toBeDefined();
    expect(success!.ip).toMatch(/^203\.0\.113\./);
    expect(success!.user_agent).toBe(USER_AGENT);
    expect(failure).toBeDefined();
    expect(failure!.detail).toMatchObject({ reason: 'wrong password' });
  });
});

describe('Sessions', () => {
  it('Sessions — logout ends the session on the server', async () => {
    const cookie = await t.login(sales);
    const out = await t.request({ method: 'POST', url: '/auth/logout', cookie });
    expect(out.statusCode).toBe(200);
    const me = await t.request({ method: 'GET', url: '/auth/me', cookie });
    expect(me.statusCode).toBe(401);
    const { rows } = await t.pool.query(`SELECT end_reason FROM erp.user_session WHERE user_id = $1 AND end_reason = 'logged out'`, [sales.id]);
    expect(rows.length).toBeGreaterThan(0);
  });

  it('Sessions — idle for more than 60 minutes ends the session', async () => {
    const cookie = await t.login(sales);
    t.clock.advanceMinutes(59);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(200);
    t.clock.advanceMinutes(61);
    const res = await t.request({ method: 'GET', url: '/auth/me', cookie });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toMatch(/session has ended/);
    const { rows } = await t.pool.query(`SELECT end_reason FROM erp.user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [sales.id]);
    expect(rows[0].end_reason).toMatch(/idle for 60 minutes/);
  });

  it('Sessions — an absolute limit of 12 hours applies even when the user stays active', async () => {
    const cookie = await t.login(sales);
    for (let i = 0; i < 24; i++) {
      t.clock.advanceMinutes(30);
      expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(200);
    }
    t.clock.advanceMinutes(30);
    const res = await t.request({ method: 'GET', url: '/auth/me', cookie });
    expect(res.statusCode).toBe(401);
    const { rows } = await t.pool.query(`SELECT end_reason FROM erp.user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [sales.id]);
    expect(rows[0].end_reason).toMatch(/absolute limit of 12 hours/);
  });

  it('Sessions — the idle and absolute limits are settings', async () => {
    const { rows } = await t.pool.query(`SELECT key, value FROM erp.app_setting WHERE key LIKE 'session_%' ORDER BY key`);
    expect(rows).toEqual([
      { key: 'session_absolute_hours', value: 12 },
      { key: 'session_idle_minutes', value: 60 },
    ]);
  });

  it('Sessions — a state-changing request without the ERP as its origin is refused', async () => {
    const cookie = await t.login(sales);
    const foreign = await t.request({ method: 'POST', url: '/auth/logout', cookie, origin: 'https://evil.example' });
    expect(foreign.statusCode).toBe(403);
    const missing = await t.request({ method: 'POST', url: '/auth/logout', cookie, origin: null });
    expect(missing.statusCode).toBe(403);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(200);
  });
});

describe('Recovery codes and own password', () => {
  it('Recovery codes — 2-step set-up gives ten codes once; one code logs in once', async () => {
    const fresh = await t.createUser({ fullName: 'Demo Accounts', email: 'accounts@example.test', roles: ['accounts'], totp: false });
    const login = await t.request({ method: 'POST', url: '/auth/login', payload: { login: fresh.login, password: fresh.password } });
    expect(login.json()).toEqual({ next: 'totp_setup' });

    const setup = await t.request({ method: 'POST', url: '/auth/totp/setup', cookie: cookieOf(login) });
    expect(setup.statusCode).toBe(200);
    expect(setup.json().qrSvg).toContain('<svg');
    fresh.totpSecret = setup.json().secret;
    const { rows } = await t.pool.query('SELECT totp_secret_enc FROM erp.app_user WHERE id = $1', [fresh.id]);
    expect(rows[0].totp_secret_enc).not.toContain(fresh.totpSecret); // stored encrypted

    const confirm = await t.request({ method: 'POST', url: '/auth/totp/confirm', payload: { code: t.nextCode(fresh) }, cookie: cookieOf(login) });
    expect(confirm.statusCode).toBe(200);
    const codes: string[] = confirm.json().recoveryCodes;
    expect(codes).toHaveLength(10);
    const stored = await t.pool.query('SELECT code_hash FROM erp.recovery_code WHERE user_id = $1', [fresh.id]);
    expect(stored.rows.map((r) => r.code_hash)).not.toContain(codes[0]); // stored hashed

    const again = await t.request({ method: 'POST', url: '/auth/login', payload: { login: fresh.login, password: fresh.password } });
    const used = await t.request({ method: 'POST', url: '/auth/recovery', payload: { code: codes[0]! }, cookie: cookieOf(again) });
    expect(used.statusCode).toBe(200);
    expect(used.json().remaining).toBe(9);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie: cookieOf(used) })).json().totpVerified).toBe(true);

    const third = await t.request({ method: 'POST', url: '/auth/login', payload: { login: fresh.login, password: fresh.password } });
    const reused = await t.request({ method: 'POST', url: '/auth/recovery', payload: { code: codes[0]! }, cookie: cookieOf(third) });
    expect(reused.statusCode).toBe(401);
    expect(reused.json().error).toMatch(/wrong or has already been used/);
  });

  it('Change password — needs the current password and a 2-step code, refuses weak ones, ends other sessions', async () => {
    const cookie = await t.login(sales);
    const other = await t.login(sales);
    const newPassword = generatePassword();

    const wrongCurrent = await t.request({ method: 'POST', url: '/auth/password/change', cookie, payload: { currentPassword: 'nope-nope-nope', code: t.nextCode(sales), newPassword } });
    expect(wrongCurrent.statusCode).toBe(401);
    const wrongCode = await t.request({ method: 'POST', url: '/auth/password/change', cookie, payload: { currentPassword: sales.password, code: '000000', newPassword } });
    expect(wrongCode.statusCode).toBe(401);
    const weak = await t.request({ method: 'POST', url: '/auth/password/change', cookie, payload: { currentPassword: sales.password, code: t.nextCode(sales), newPassword: 'qwerty123' } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error).toMatch(/most common/);

    const ok = await t.request({ method: 'POST', url: '/auth/password/change', cookie, payload: { currentPassword: sales.password, code: t.nextCode(sales), newPassword } });
    expect(ok.statusCode).toBe(200);
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie: other })).statusCode).toBe(401); // other session ended
    expect((await t.request({ method: 'GET', url: '/auth/me', cookie })).statusCode).toBe(200); // this one continues
    sales.password = newPassword;
    expect((await t.request({ method: 'POST', url: '/auth/login', payload: { login: sales.login, password: newPassword } })).statusCode).toBe(200);
    expect((await securityEvents(t, sales.id)).map((e) => e.event)).toContain('password_changed');
  });
});

describe('Login name', () => {
  it('Login name — a user with only a simple user name logs in with it, in any case', async () => {
    const ravi = await t.createUser({ fullName: 'Demo Ravi', email: null, username: 'ravi', roles: ['sales'] });
    const res = await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'RAVI', password: ravi.password } });
    expect(res.statusCode).toBe(200);
    const cookie = await t.login(ravi);
    const me = await t.request({ method: 'GET', url: '/auth/me', cookie });
    expect(me.json().user).toMatchObject({ username: 'ravi', email: null });
  });

  it('Login name — a user with an email can log in with the email or the user name', async () => {
    const both = await t.createUser({ fullName: 'Demo Both', email: 'both@example.test', username: 'cutting1', roles: ['cutting_operator'] });
    expect((await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'both@example.test', password: both.password } })).statusCode).toBe(200);
    expect((await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'cutting1', password: both.password } })).statusCode).toBe(200);
  });

  it('Login name — the same message for an unknown user name and a wrong password', async () => {
    const ravi = await t.createUser({ fullName: 'Demo Ravi Two', email: null, username: 'ravi2', roles: ['sales'] });
    const unknown = await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'nobody', password: 'whatever-123' } });
    const wrong = await t.request({ method: 'POST', url: '/auth/login', payload: { login: ravi.username!, password: 'whatever-123' } });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
  });

  it(`Login name — ${MAX_FAILED_ATTEMPTS} wrong passwords against a user name lock the account too`, async () => {
    const ravi = await t.createUser({ fullName: 'Demo Ravi Three', email: null, username: 'ravi3', roles: ['sales'] });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
      await t.request({ method: 'POST', url: '/auth/login', payload: { login: 'Ravi3', password: 'wrong-' + i } });
    }
    const locked = await t.request({ method: 'POST', url: '/auth/login', payload: { login: ravi.username!, password: ravi.password } });
    expect(locked.json().error).toMatch(/Too many wrong attempts/);
  });

  it("Login name — a password containing the user's own user name is refused", async () => {
    const ravi = await t.createUser({ fullName: 'Demo Ravi Four', email: null, username: 'ravi4', roles: ['sales'] });
    const cookie = await t.login(ravi);
    const res = await t.request({ method: 'POST', url: '/auth/password/change', cookie, payload: { currentPassword: ravi.password, code: t.nextCode(ravi), newPassword: 'Ravi4-is-here-2026' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/own name/);
  });
});
