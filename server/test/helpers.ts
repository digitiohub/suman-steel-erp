// Test harness: a fresh throwaway database per test file, a clock the tests
// can move, and demo users whose passwords are generated here and never
// written down anywhere.

import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { migrate } from '../../db/src/migrate.js';
import { previousMigrations } from '../../db/src/previousVersion.js';
import { buildApp, type Clock } from '../src/app.js';
import type { ErpEnv } from '../src/config.js';
import { encrypt } from '../src/auth/crypto.js';
import { hashPassword } from '../src/auth/password.js';
import { generateTotpSecret, timeStepOf, totpCode, TOTP_STEP_SECONDS } from '../src/auth/totp.js';
import { setRoles } from '../src/auth/users.js';
import { createPool, type Pool } from '../src/db.js';
import { setTypeIds } from './partyFixtures.js';

export const ORIGIN = 'https://erp.test';
export const OFFICE_IP = '203.0.113.10';
export const OFFICE_RANGE = '203.0.113.0/24';

/** A fresh office address per request, so the per-address rate limit (real time) does not trip across tests. */
function someOfficeIp(): string {
  return `203.0.113.${20 + Math.floor(Math.random() * 200)}`;
}
export const OUTSIDE_IP = '198.51.100.77';
export const USER_AGENT = 'test browser';

export class FakeClock implements Clock {
  private ms: number;
  constructor(start = Date.now()) {
    this.ms = start;
  }
  now(): Date {
    return new Date(this.ms);
  }
  advance(ms: number): void {
    this.ms += ms;
  }
  advanceMinutes(minutes: number): void {
    this.advance(minutes * 60_000);
  }
}

export interface DemoUser {
  id: number;
  fullName: string;
  email: string | null;
  username: string | null;
  /** What the person types to log in: email, else user name. */
  login: string;
  password: string;
  totpSecret: string;
}

export interface TestApp {
  app: FastifyInstance;
  pool: Pool;
  clock: FakeClock;
  databaseUrl: string;
  encryptionKey: Buffer;
  /** Inject a request; non-GET requests carry the web app's Origin unless told otherwise. */
  request(options: InjectOptions & { cookie?: string; ip?: string; origin?: string | null }): Promise<LightMyRequestResponse>;
  /** A user with password and 2-step already set up, directly in the database. */
  createUser(input: { fullName: string; email: string | null; username?: string; roles: string[]; totp?: boolean }): Promise<DemoUser>;
  /** The code the user's authenticator app shows now. Moves the clock to a fresh window first. */
  nextCode(user: DemoUser): string;
  /** Logs a user fully in (password + 2-step) and returns the session cookie. */
  login(user: DemoUser, ip?: string): Promise<string>;
  /**
   * The version of a record as a screen showing it now would get (db/schema/013): every approval sends it back.
   * For a GST head, `id` is the head (with its rate when rate-wise).
   */
  version(kind: string, id: number | string, rate?: string | null): Promise<string>;
  close(): Promise<void>;
}

export function generatePassword(): string {
  return `Pw-${randomBytes(9).toString('base64url')}`;
}

export function cookieOf(res: { cookies: { name: string; value: string }[] }): string {
  const c = res.cookies.find((x) => x.name === 'erp_session');
  if (!c) throw new Error('no session cookie in reply');
  return `erp_session=${c.value}`;
}

/**
 * `auth` replaces the web app's address and allowed origins (default: https://erp.test only); `erpEnv` the kind of server (default dev).
 * `upgrade` builds the database at the version before `upgrade.before` (e.g. '014'), runs `seed` on it, then the rest of
 * the migrations: the database an upgraded server would have (upgrade tests, server/test/upgrade/).
 */
export async function makeTestApp(
  options: { auth?: { origins?: string[]; appUrl?: string; twoStepOff?: boolean }; erpEnv?: ErpEnv; upgrade?: { before: string; seed: (db: pg.Client) => Promise<void> } } = {},
): Promise<TestApp> {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  const dbName = `erp_auth_test_${process.pid}_${randomBytes(3).toString('hex')}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(dbName)}`);
  await admin.end();

  const url = URL.parse(baseUrl);
  if (!url) throw new Error('DATABASE_URL must look like postgres://user:password@host:5432/dbname');
  url.pathname = `/${dbName}`;
  const databaseUrl = url.href;

  const migrator = new pg.Client({ connectionString: databaseUrl });
  await migrator.connect();
  if (options.upgrade) {
    // The previous version as a real server has it: main's committed migration files and their checksums (git).
    await migrate(migrator, undefined, { before: options.upgrade.before, files: previousMigrations(options.upgrade.before) });
    await options.upgrade.seed(migrator);
  }
  await migrate(migrator);
  await migrator.end();

  const pool = createPool(databaseUrl);
  setTypeIds((await pool.query<{ id: number; name: string }>(`SELECT id, name FROM erp.list_entry WHERE list = 'vendor_type'`)).rows);
  const clock = new FakeClock();
  const encryptionKey = randomBytes(32);
  const app = await buildApp(pool, {
    auth: { encryptionKey, origins: [ORIGIN], appUrl: ORIGIN, trustProxy: 0, issuer: 'SUMAN STEELS ERP', ...options.auth },
    clock,
    logger: Boolean(process.env.TEST_LOG),
    erpEnv: options.erpEnv,
  });

  const t: TestApp = {
    app,
    pool,
    clock,
    databaseUrl,
    encryptionKey,
    async version(kind, id, rate = null) {
      const { rows } =
        kind === 'gst_ledger' && typeof id === 'string'
          ? await pool.query<{ v: string }>(
              `SELECT erp.review_version('gst_ledger', id) AS v FROM erp.tax_ledger_map WHERE tax_head = $1 AND gst_rate IS NOT DISTINCT FROM $2::numeric`,
              [id, rate],
            )
          : await pool.query<{ v: string }>('SELECT erp.review_version($1, $2) AS v', [kind, id]);
      return rows[0]?.v ?? '';
    },
    request({ cookie, ip, origin, headers, ...options }) {
      const method = (options.method ?? 'GET').toString().toUpperCase();
      const all: Record<string, string> = { 'user-agent': USER_AGENT, ...(headers as Record<string, string>) };
      if (cookie) all.cookie = cookie;
      if (method !== 'GET' && origin !== null) all.origin = origin ?? ORIGIN;
      return app.inject({ ...options, headers: all, remoteAddress: ip ?? someOfficeIp() });
    },
    async createUser({ fullName, email, username, roles, totp = true }) {
      const password = generatePassword();
      const totpSecret = generateTotpSecret();
      const now = clock.now();
      const { rows } = await pool.query<{ id: number }>(
        `INSERT INTO erp.app_user (full_name, email, username, password_hash, password_set_at, totp_secret_enc, totp_confirmed_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $5) RETURNING id`,
        [fullName, email, username ?? null, await hashPassword(password), now, totp ? encrypt(totpSecret, encryptionKey) : null, totp ? now : null],
      );
      const id = rows[0]!.id;
      await setRoles(pool, id, roles, null, now);
      return { id, fullName, email, username: username ?? null, login: email ?? username ?? '', password, totpSecret };
    },
    nextCode(user) {
      clock.advance(TOTP_STEP_SECONDS * 1000);
      return totpCode(user.totpSecret, timeStepOf(clock.now().getTime()));
    },
    async login(user, ip?: string) {
      const first = await t.request({ method: 'POST', url: '/auth/login', payload: { login: user.login, password: user.password }, ip });
      if (first.statusCode !== 200) throw new Error(`login failed: ${first.statusCode} ${first.body}`);
      const second = await t.request({ method: 'POST', url: '/auth/totp/verify', payload: { code: t.nextCode(user) }, cookie: cookieOf(first), ip });
      if (second.statusCode !== 200) throw new Error(`2-step failed: ${second.statusCode} ${second.body}`);
      return cookieOf(second);
    },
    async close() {
      await app.close(); // ends the pool too
      const cleaner = new pg.Client({ connectionString: baseUrl });
      await cleaner.connect();
      await cleaner.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(dbName)}`);
      await cleaner.end();
    },
  };
  return t;
}

export async function securityEvents(t: TestApp, userId?: number): Promise<{ event: string; ip: string | null; user_agent: string | null; detail: Record<string, unknown> }[]> {
  const { rows } = await t.pool.query(
    `SELECT event, host(ip) AS ip, user_agent, detail FROM erp.security_log WHERE ($1::bigint IS NULL OR user_id = $1) ORDER BY id`,
    [userId ?? null],
  );
  return rows;
}

export async function ownerAlerts(t: TestApp): Promise<{ kind: string; message: string }[]> {
  const { rows } = await t.pool.query('SELECT kind, message FROM erp.owner_alert ORDER BY id');
  return rows;
}
