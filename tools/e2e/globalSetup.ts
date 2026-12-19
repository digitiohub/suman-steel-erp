// Demo database + demo users + server + screens, for the browser tests.

import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createServer as createViteServer } from 'vite';
import { loadDemo } from '../../db/src/demoLoad.js';
import { buildApp } from '../../server/src/app.js';
import { encrypt } from '../../server/src/auth/crypto.js';
import { hashPassword } from '../../server/src/auth/password.js';
import { generateTotpSecret, timeStepOf, totpCode } from '../../server/src/auth/totp.js';
import { setRoles } from '../../server/src/auth/users.js';
import { createPool } from '../../server/src/db.js';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const STATE_DIR = path.join(os.tmpdir(), 'suman-erp-e2e');
const WEB = `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}`;
const API_PORT = Number(process.env.E2E_API_PORT ?? 3100);

export const DEMO_USERS = {
  owner: { fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] },
  head: { fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] },
  sales: { fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] },
  purchase: { fullName: 'DEMO Purchase', email: 'purchase@example.test', roles: ['purchase'] },
  stores: { fullName: 'DEMO Stores', email: 'stores@example.test', roles: ['stores_dispatch'] },
  // Step 2h: the View only role, for the Home tiles each role sees.
  viewer: { fullName: 'DEMO View Only', email: 'viewer@example.test', roles: ['view_only'] },
} as const;
export type Who = keyof typeof DEMO_USERS;

export default async function globalSetup(): Promise<() => Promise<void>> {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) throw new Error('DATABASE_URL is not set.');
  const dbName = `erp_e2e_${process.pid}_demo`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(dbName)}`);
  await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(dbName)}`);
  await admin.end();
  const url = URL.parse(baseUrl)!;
  url.pathname = `/${dbName}`;

  // The same loader as `npm run demo:load`, with its two locks.
  const loader = new pg.Client({ connectionString: url.href });
  await loader.connect();
  await loadDemo(loader, { ERP_ENV: 'demo' });
  await loader.end();

  const pool = createPool(url.href);
  const key = randomBytes(32);
  const app = await buildApp(pool, { auth: { encryptionKey: key, origins: [WEB], appUrl: WEB, trustProxy: 0, issuer: 'SUMAN STEELS ERP' }, erpEnv: 'demo' });
  await app.listen({ host: '127.0.0.1', port: API_PORT });
  process.env.ERP_API_URL = `http://127.0.0.1:${API_PORT}`;
  const vite = await createViteServer({ configFile: path.join(ROOT, 'web/vite.config.ts'), root: path.join(ROOT, 'web'), server: { port: Number(process.env.E2E_WEB_PORT ?? 5180), strictPort: true }, logLevel: 'warn' });
  await vite.listen();

  // Demo users, logged in once each; the browser tests reuse the session.
  await mkdir(STATE_DIR, { recursive: true });
  for (const [who, u] of Object.entries(DEMO_USERS)) {
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const secret = generateTotpSecret();
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO erp.app_user (full_name, email, password_hash, password_set_at, totp_secret_enc, totp_confirmed_at) VALUES ($1, $2, $3, now(), $4, now()) RETURNING id`,
      [u.fullName, u.email, await hashPassword(password), encrypt(secret, key)],
    );
    await setRoles(pool, rows[0]!.id, [...u.roles], null, new Date());
    const first = await fetch(`${WEB}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: WEB }, body: JSON.stringify({ login: u.email, password }) });
    const cookie1 = /erp_session=([^;]+)/.exec(first.headers.get('set-cookie') ?? '')?.[1];
    const code = totpCode(secret, timeStepOf(Date.now()));
    const second = await fetch(`${WEB}/auth/totp/verify`, { method: 'POST', headers: { 'content-type': 'application/json', origin: WEB, cookie: `erp_session=${cookie1}` }, body: JSON.stringify({ code }) });
    const cookie = /erp_session=([^;]+)/.exec(second.headers.get('set-cookie') ?? '')?.[1];
    if (!cookie) throw new Error(`login of ${who} failed: ${first.status} ${second.status}`);
    await writeFile(
      path.join(STATE_DIR, `${who}.json`),
      JSON.stringify({ cookies: [{ name: 'erp_session', value: cookie, domain: 'localhost', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Strict' }], origins: [] }),
    );
  }
  await writeFile(path.join(STATE_DIR, 'db.json'), JSON.stringify({ databaseUrl: url.href }));

  return async () => {
    await vite.close();
    await app.close();
    const cleaner = new pg.Client({ connectionString: baseUrl });
    await cleaner.connect();
    await cleaner.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(dbName)}`);
    await cleaner.end();
  };
}
