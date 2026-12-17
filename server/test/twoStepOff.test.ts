import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { cookieOf, generatePassword, makeTestApp, type DemoUser, type TestApp } from './helpers.js';

// Client's request (17 Dec 2026): 2-step login off until the production build; TWO_STEP_LOGIN=on brings it back.
let t: TestApp;
let fresh: DemoUser;
let enrolled: DemoUser;

beforeAll(async () => {
  t = await makeTestApp({ auth: { twoStepOff: true } });
  fresh = await t.createUser({ fullName: 'Demo New Person', email: 'new@example.test', roles: ['owner'], totp: false });
  enrolled = await t.createUser({ fullName: 'Demo Enrolled', email: 'enrolled@example.test', roles: ['owner'] });
});
afterAll(() => t.close());

const env = (value: string | undefined): NodeJS.ProcessEnv => ({ DATABASE_URL: 'postgres://x', APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), TWO_STEP_LOGIN: value });

describe('2-step login switch', () => {
  it('2-step switch — on unless TWO_STEP_LOGIN=off; anything else stops the server', () => {
    expect(loadConfig(env(undefined)).auth.twoStepOff).toBe(false);
    expect(loadConfig(env('on')).auth.twoStepOff).toBe(false);
    expect(loadConfig(env('OFF')).auth.twoStepOff).toBe(true);
    expect(() => loadConfig(env('no'))).toThrow(/TWO_STEP_LOGIN must be on or off/);
  });

  for (const who of ['never set up', 'already set up'] as const) {
    it(`2-step switch — when off, password alone opens every screen (${who})`, async () => {
      const u = who === 'never set up' ? fresh : enrolled;
      const login = await t.request({ method: 'POST', url: '/auth/login', payload: { login: u.login, password: u.password } });
      expect(login.statusCode).toBe(200);
      const users = await t.request({ method: 'GET', url: '/users', cookie: cookieOf(login) });
      expect(users.statusCode).toBe(200);
      const me = await t.request({ method: 'GET', url: '/auth/me', cookie: cookieOf(login) });
      expect(me.json().twoStepLogin).toBe(false);
    });
  }

  it('2-step switch — when off, the password changes without a code', async () => {
    const login = await t.request({ method: 'POST', url: '/auth/login', payload: { login: fresh.login, password: fresh.password } });
    const res = await t.request({
      method: 'POST',
      url: '/auth/password/change',
      cookie: cookieOf(login),
      payload: { currentPassword: fresh.password, newPassword: generatePassword() },
    });
    expect(res.statusCode).toBe(200);
  });
});
