// The DEMO preview in GitHub Codespaces: one list of allowed origins for every state-changing
// request. On a demo server in a codespace it is the codespace's forwarded web address (which is
// also the address in the set-up link); on test and live only the configured ERP address.

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueSetupLink } from '../src/auth/flows.js';
import { timeStepOf, totpCode } from '../src/auth/totp.js';
import { createUser, setRoles } from '../src/auth/users.js';
import { codespaceWebOrigin, loadConfig, type ErpEnv } from '../src/config.js';
import { originVerdict, REFUSED } from '../src/originCheck.js';
import { cookieOf, generatePassword, makeTestApp, type TestApp } from './helpers.js';

const FORWARDED = 'https://suman-demo-x7q9-5173.app.github.dev';
const OTHER = 'https://not-the-erp.example.com';
const LIVE = 'https://erp.sumansteels.example';

function env(erpEnv: ErpEnv, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: 'postgres://unused@localhost/unused',
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ERP_ENV: erpEnv,
    CODESPACE_NAME: 'suman-demo-x7q9',
    GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev',
    ...extra,
  };
}

describe('Codespaces origin — the address the ERP accepts', () => {
  it('DEMO-ORIGIN — a demo server in a codespace accepts only its forwarded address, and puts it in set-up links', () => {
    const c = loadConfig(env('demo'));
    expect(c.auth.appUrl).toBe(FORWARDED);
    expect(c.auth.origins).toEqual([FORWARDED]);
  });

  it('DEMO-ORIGIN — the forwarded port is ERP_WEB_PORT; a demo server outside a codespace keeps its configured address', () => {
    expect(codespaceWebOrigin(env('demo', { ERP_WEB_PORT: '8080' }), 'demo')).toBe('https://suman-demo-x7q9-8080.app.github.dev');
    const c = loadConfig(env('demo', { CODESPACE_NAME: '', APP_URL: 'http://localhost:5173' }));
    expect(c.auth.appUrl).toBe('http://localhost:5173');
    expect(c.auth.origins).toEqual(['http://localhost:5173']);
  });

  it.each(['dev', 'test', 'live'] as const)('DEMO-ORIGIN — a %s server never accepts the codespace address, even with the Codespaces variables set', (erpEnv) => {
    const c = loadConfig(env(erpEnv, { APP_URL: LIVE }));
    expect(c.auth.appUrl).toBe(LIVE);
    expect(c.auth.origins).toEqual([LIVE]);
    expect(codespaceWebOrigin(env(erpEnv), erpEnv)).toBeUndefined();
  });

  it('DEMO-ORIGIN — a codespace name or domain that is not one is refused, never turned into an allowed origin', () => {
    expect(() => loadConfig(env('demo', { CODESPACE_NAME: 'evil.example.com/x' }))).toThrow(/is not a codespace name/);
    expect(() => loadConfig(env('demo', { GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'evil.com/#' }))).toThrow(/is not a domain/);
  });
});

/** Set-up link → own password → 2-step enrolment → log out → log in, every request from `origin`. */
async function firstLogin(t: TestApp, appUrl: string, origin: string | null, headers: Record<string, string> = {}): Promise<number[]> {
  const now = t.clock.now();
  const id = await createUser(t.pool, { fullName: `DEMO Owner ${randomBytes(3).toString('hex')}`, email: `owner-${randomBytes(3).toString('hex')}@example.test`, createdBy: null, at: now });
  await setRoles(t.pool, id, ['owner'], null, now);
  const link = await issueSetupLink(t.app, id, 'owner_setup', null, { ip: null, userAgent: 'test' });
  expect(link.url.startsWith(`${appUrl}/setup/`)).toBe(true);
  const token = link.url.split('/setup/')[1]!;
  const password = generatePassword();
  const statuses: number[] = [];

  const setPassword = await t.request({ method: 'POST', url: `/auth/setup/${token}`, payload: { password }, origin, headers });
  statuses.push(setPassword.statusCode);
  if (setPassword.statusCode !== 200) return statuses;
  let cookie = cookieOf(setPassword);
  const setup = await t.request({ method: 'POST', url: '/auth/totp/setup', cookie, origin, headers });
  statuses.push(setup.statusCode);
  const code = totpCode(setup.json().secret, timeStepOf(t.clock.now().getTime()));
  const confirm = await t.request({ method: 'POST', url: '/auth/totp/confirm', payload: { code }, cookie, origin, headers });
  statuses.push(confirm.statusCode);
  cookie = cookieOf(confirm);
  statuses.push((await t.request({ method: 'POST', url: '/auth/logout', cookie, origin, headers })).statusCode);
  const login = await t.request({ method: 'POST', url: '/auth/login', payload: { login: (await t.pool.query('SELECT email FROM erp.app_user WHERE id = $1', [id])).rows[0].email, password }, origin, headers });
  statuses.push(login.statusCode);
  return statuses;
}

describe('Codespaces origin — the Owner’s first login on the DEMO preview', () => {
  let demo: TestApp;
  let live: TestApp;
  beforeAll(async () => {
    const d = loadConfig(env('demo'));
    demo = await makeTestApp({ auth: { origins: d.auth.origins, appUrl: d.auth.appUrl } });
    const l = loadConfig(env('live', { APP_URL: LIVE }));
    live = await makeTestApp({ auth: { origins: l.auth.origins, appUrl: l.auth.appUrl } });
  });
  afterAll(async () => {
    await demo.close();
    await live.close();
  });

  it('DEMO-ORIGIN — set-up, password, 2-step enrolment, log out and login from the forwarded address are accepted', async () => {
    expect(await firstLogin(demo, FORWARDED, FORWARDED)).toEqual([200, 200, 200, 200, 200]);
  });

  it.each([OTHER, 'http://localhost:5173', LIVE])('DEMO-ORIGIN — the same requests from %s are refused', async (origin) => {
    expect(await firstLogin(demo, FORWARDED, origin)).toEqual([403]);
    const refused = await demo.request({ method: 'POST', url: '/auth/login', payload: { login: 'nobody@example.test', password: 'x' }, origin });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('This request did not come from the ERP itself and was refused.');
  });

  it('DEMO-ORIGIN — a live server refuses the codespace address and accepts only its own', async () => {
    expect(await firstLogin(live, LIVE, FORWARDED)).toEqual([403]);
    expect(await firstLogin(live, LIVE, LIVE)).toEqual([200, 200, 200, 200, 200]);
  });

  it('DEMO-ORIGIN — every other change (here: adding a user) uses the same list', async () => {
    const res = await demo.request({ method: 'POST', url: '/users', payload: {}, origin: OTHER });
    expect(res.statusCode).toBe(403);
  });
});

// What the Codespaces port forwarding is reported to deliver: the browser's Origin rewritten to
// https://localhost:<port>, the codespace's own address in Host / X-Forwarded-Host, and the
// browser's own Sec-Fetch-Site and Referer.
const HOST = 'suman-demo-x7q9-5173.app.github.dev';
const REWRITTEN = 'https://localhost:5173';
const fromTheCodespace = { host: HOST, 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https', 'sec-fetch-site': 'same-origin', referer: `${FORWARDED}/setup/abc` };

describe('Codespaces origin — the origin check when Codespaces rewrites Origin (DEMO-ORIGIN-REWRITTEN)', () => {
  const allowed = [FORWARDED];

  it('DEMO-ORIGIN-REWRITTEN — on a demo server, a request the browser marks same-origin is accepted although Origin was rewritten to localhost', () => {
    const v = originVerdict({ origin: REWRITTEN, ...fromTheCodespace }, allowed, true);
    expect(v.ok).toBe(true);
    expect(v.reason).toMatch(/Sec-Fetch-Site: same-origin/);
    expect(v.seen).toEqual({ origin: REWRITTEN, refererOrigin: FORWARDED, secFetchSite: 'same-origin', host: HOST, forwardedHost: HOST, forwardedProto: 'https' });
  });

  it('DEMO-ORIGIN-REWRITTEN — without Sec-Fetch-Site (an older browser), the Referer from the codespace’s own address is accepted', () => {
    expect(originVerdict({ origin: REWRITTEN, referer: `${FORWARDED}/setup/abc` }, allowed, true).ok).toBe(true);
  });

  it.each([
    ['another site, marked cross-site', { origin: OTHER, 'sec-fetch-site': 'cross-site', referer: `${OTHER}/x` }],
    ['another site whose Origin was rewritten to localhost too', { origin: REWRITTEN, 'sec-fetch-site': 'cross-site', referer: `${OTHER}/x` }],
    ['another codespace (same site, other address)', { origin: 'https://someone-else-5173.app.github.dev', 'sec-fetch-site': 'same-site', referer: 'https://someone-else-5173.app.github.dev/' }],
    ['a cross-site request that claims our own Origin', { origin: FORWARDED, 'sec-fetch-site': 'cross-site' }],
    ['another site, from a browser that sends no Sec-Fetch-Site', { origin: OTHER, referer: `${OTHER}/x` }],
    ['a rewritten Origin with nothing else', { origin: REWRITTEN }],
    ['no Origin, Referer or Sec-Fetch-Site at all', {}],
  ])('DEMO-ORIGIN-REWRITTEN — refused on a demo server: %s', (_name, headers) => {
    expect(originVerdict({ ...headers, host: HOST }, allowed, true).ok).toBe(false);
  });

  it.each(['test', 'live'] as const)('DEMO-ORIGIN-REWRITTEN — a %s server keeps the Origin rule alone: Sec-Fetch-Site or a Referer never replace it', (erpEnv) => {
    expect(erpEnv).not.toBe('demo');
    expect(originVerdict({ origin: REWRITTEN, ...fromTheCodespace, referer: `${LIVE}/x` }, [LIVE], false).ok).toBe(false);
    expect(originVerdict({ origin: LIVE }, [LIVE], false).ok).toBe(true);
    expect(originVerdict({ referer: `${LIVE}/x` }, [LIVE], false).ok).toBe(true);
  });
});

describe('Codespaces origin — the Owner’s first login through the Codespaces port forwarding (DEMO-ORIGIN-REWRITTEN)', () => {
  let demo: TestApp;
  let live: TestApp;
  beforeAll(async () => {
    const d = loadConfig(env('demo'));
    demo = await makeTestApp({ auth: { origins: d.auth.origins, appUrl: d.auth.appUrl }, erpEnv: 'demo' });
    const l = loadConfig(env('live', { APP_URL: LIVE }));
    live = await makeTestApp({ auth: { origins: l.auth.origins, appUrl: l.auth.appUrl } });
  });
  afterAll(async () => {
    await demo.close();
    await live.close();
  });

  it('DEMO-ORIGIN-REWRITTEN — set-up, password, 2-step enrolment, log out and login with the headers Codespaces delivers are accepted', async () => {
    expect(await firstLogin(demo, FORWARDED, REWRITTEN, fromTheCodespace)).toEqual([200, 200, 200, 200, 200]);
  });

  it('DEMO-ORIGIN-REWRITTEN — the same requests from another site are refused, and the demo message says what arrived', async () => {
    expect(await firstLogin(demo, FORWARDED, REWRITTEN, { host: HOST, 'sec-fetch-site': 'cross-site', referer: `${OTHER}/x` })).toEqual([403]);
    const res = await demo.request({ method: 'POST', url: '/auth/login', payload: { login: 'nobody@example.test', password: 'x' }, origin: OTHER, headers: { 'sec-fetch-site': 'cross-site' } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe(`${REFUSED} (DEMO preview: it said it came from ${OTHER}; this preview accepts ${FORWARDED}. Open /demo/diagnostics for details.)`);
  });

  it('DEMO-ORIGIN-REWRITTEN — a live server refuses the Codespaces headers, and its message says nothing more', async () => {
    expect(await firstLogin(live, LIVE, REWRITTEN, fromTheCodespace)).toEqual([403]);
    const res = await live.request({ method: 'POST', url: '/auth/login', payload: { login: 'nobody@example.test', password: 'x' }, origin: OTHER });
    expect(res.json().error).toBe(REFUSED);
  });

  it('DEMO-DIAGNOSTICS — on a demo server /demo/diagnostics shows what the check sees, with no cookie, token or key', async () => {
    const res = await demo.request({ method: 'POST', url: '/demo/diagnostics', payload: {}, origin: REWRITTEN, headers: { ...fromTheCodespace, cookie: 'erp_session=secret-value' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      erpEnv: 'demo',
      appUrl: FORWARDED,
      allowed: [FORWARDED],
      ok: true,
      reason: 'the browser says the request comes from this same address (Sec-Fetch-Site: same-origin)',
      seen: { origin: REWRITTEN, refererOrigin: FORWARDED, secFetchSite: 'same-origin', host: HOST, forwardedHost: HOST, forwardedProto: 'https' },
    });
    expect(res.body).not.toMatch(/secret-value|erp_session/);
    // A refused request is reported, not refused: the page must be able to show why.
    const refused = await demo.request({ method: 'POST', url: '/demo/diagnostics', payload: {}, origin: OTHER, headers: { 'sec-fetch-site': 'cross-site' } });
    expect(refused.statusCode).toBe(200);
    expect(refused.json().ok).toBe(false);
  });

  it('DEMO-DIAGNOSTICS — on a live server /demo/diagnostics does not exist', async () => {
    const res = await live.request({ method: 'POST', url: '/demo/diagnostics', payload: {}, origin: LIVE });
    expect(res.statusCode).toBe(404);
  });
});
