// CI: the Owner's whole first login on the DEMO preview, through the codespace's forwarded
// address, with the headers the Codespaces port forwarding delivers: set-up link → own password →
// 2-step enrolment → log out → log in again. Each state-changing step is first sent as another
// site would send it, which must be refused. The 2-step secret is the one the ERP generates for
// this throwaway run; nothing is kept.
//
//   node .devcontainer/check-owner-setup.mjs <set-up link> <port> [truthful|rewritten]
//
// truthful:  the browser's Origin arrives as the codespace's own address.
// rewritten: Codespaces is reported to rewrite Origin to https://localhost:<port>; the browser's
//            Sec-Fetch-Site and Referer still say where the request comes from.

import { createHmac, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import http from 'node:http';
import process from 'node:process';
import { URL } from 'node:url';

const [link, port, mode = 'truthful'] = process.argv.slice(2);
const page = new URL(link);
const ORIGIN = page.origin;
const OTHER = 'https://not-the-erp.example.com';
const REWRITTEN = `https://localhost:${port}`;
// What the server receives from the ERP's own page, and from another site, through the forwarding.
const forwarding = { 'x-forwarded-host': page.host, 'x-forwarded-proto': 'https' };
const OWN = mode === 'rewritten'
  ? { ...forwarding, origin: REWRITTEN, referer: `${ORIGIN}/setup/x`, 'sec-fetch-site': 'same-origin' }
  : { ...forwarding, origin: ORIGIN, referer: `${ORIGIN}/setup/x`, 'sec-fetch-site': 'same-origin' };
const ELSEWHERE = mode === 'rewritten'
  ? { ...forwarding, origin: REWRITTEN, referer: `${OTHER}/x`, 'sec-fetch-site': 'cross-site' }
  : { ...forwarding, origin: OTHER, referer: `${OTHER}/x`, 'sec-fetch-site': 'cross-site' };
const token = page.pathname.split('/setup/')[1];
let cookie = '';

function send(method, path, { from = OWN, body } = {}) {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const headers = { host: page.host, accept: 'application/json', ...(cookie ? { cookie } : {}) };
  if (method !== 'GET') Object.assign(headers, from);
  if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(port), method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        const set = /erp_session=[^;]*/.exec([res.headers['set-cookie'] ?? []].flat().join('\n'))?.[0];
        if (set) cookie = set;
        let json;
        try { json = JSON.parse(text); } catch { json = text; }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function expectStatus(what, res, status) {
  if (res.status !== status) {
    console.error(`FAILED: ${what}: expected ${status}, got ${res.status} ${JSON.stringify(res.json)}`);
    process.exit(1);
  }
  console.log(`ok  ${what} → ${status}`);
}

async function refusedFromElsewhere(what, method, path, body) {
  const res = await send(method, path, { from: ELSEWHERE, body });
  expectStatus(`${what}, from another origin, is refused`, res, 403);
}

// RFC 6238 code from the base32 secret, written here independently of the server's own code.
function totp(secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

if (!token) throw new Error(`not a set-up link: ${link}`);
console.log(`(mode: ${mode} — Origin from the ERP's own page arrives as ${OWN.origin})`);

// Evidence: what the server receives through the web app's proxy (vite preview) — is Host changed?
const diag = await send('POST', '/demo/diagnostics', { body: {} });
expectStatus('the diagnostics answer on the forwarded address', diag, 200);
console.log(`    the server received: ${JSON.stringify(diag.json.seen)}; it accepts ${diag.json.allowed.join(', ')}`);
if (diag.json.seen.host !== page.host || diag.json.seen.forwardedHost !== page.host || diag.json.seen.origin !== OWN.origin || !diag.json.ok) {
  console.error('FAILED: the headers did not reach the server unchanged, or the check refuses them');
  process.exit(1);
}
const password = `Ci-${randomBytes(12).toString('base64url')}-Check`;

expectStatus('the set-up page answers on the forwarded address', await send('GET', `/auth/setup/${token}`), 200);
await refusedFromElsewhere('setting the password', 'POST', `/auth/setup/${token}`, { password });
expectStatus('setting the password from the forwarded address', await send('POST', `/auth/setup/${token}`, { body: { password } }), 200);

await refusedFromElsewhere('starting 2-step enrolment', 'POST', '/auth/totp/setup');
const setup = await send('POST', '/auth/totp/setup');
expectStatus('starting 2-step enrolment from the forwarded address', setup, 200);
await refusedFromElsewhere('confirming 2-step enrolment', 'POST', '/auth/totp/confirm', { code: totp(setup.json.secret) });
const confirm = await send('POST', '/auth/totp/confirm', { body: { code: totp(setup.json.secret) } });
expectStatus('confirming 2-step enrolment from the forwarded address', confirm, 200);

const me = await send('GET', '/auth/me');
if (me.json?.user?.fullName !== 'DEMO Owner' || !me.json.totpSetUp || !me.json.totpVerified) {
  console.error(`FAILED: after set-up the Owner is not fully logged in: ${JSON.stringify(me.json)}`);
  process.exit(1);
}
console.log('ok  DEMO Owner is logged in with 2-step verification');

await refusedFromElsewhere('logging out', 'POST', '/auth/logout');
expectStatus('logging out from the forwarded address', await send('POST', '/auth/logout'), 200);

cookie = '';
await refusedFromElsewhere('logging in', 'POST', '/auth/login', { login: 'owner@example.test', password });
expectStatus('logging in from the forwarded address', await send('POST', '/auth/login', { body: { login: 'owner@example.test', password } }), 200);
// The code just used at enrolment cannot be used twice; a recovery code completes the second step.
expectStatus('the second step (a recovery code) from the forwarded address', await send('POST', '/auth/recovery', { body: { code: confirm.json.recoveryCodes[0] } }), 200);
console.log(`The Owner's first login works through ${ORIGIN}, and every step from another origin is refused.`);
