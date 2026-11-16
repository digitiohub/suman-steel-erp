// Takes screenshots of every screen with demo users, so the owner can see
// them before there is a test server.
//
//   npm run screenshots          (needs DATABASE_URL; writes docs/screenshots/phase1.2/*.png)
//
// A throwaway database is created and dropped. Demo passwords are generated
// here and never written anywhere.

import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer as createViteServer } from 'vite';
import { migrate } from '../../db/src/migrate.js';
import { buildApp } from '../../server/src/app.js';
import { encrypt, randomToken, sha256Hex } from '../../server/src/auth/crypto.js';
import { hashPassword } from '../../server/src/auth/password.js';
import { generateTotpSecret, timeStepOf, totpCode } from '../../server/src/auth/totp.js';
import { setRoles } from '../../server/src/auth/users.js';
import { createPool, type Pool } from '../../server/src/db.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'docs/screenshots/phase1.2');
const WEB_PORT = 5173;
const API_PORT = 3000;
const APP_URL = `http://localhost:${WEB_PORT}`;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');

interface Demo {
  id: number;
  email: string;
  password: string;
  secret: string;
}

async function seedUser(pool: Pool, fullName: string, email: string | null, roles: string[], key: Buffer, withTotp: boolean, username: string | null = null): Promise<Demo> {
  const password = `Pw-${randomBytes(9).toString('base64url')}`;
  const secret = generateTotpSecret();
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO erp.app_user (full_name, email, username, password_hash, password_set_at, totp_secret_enc, totp_confirmed_at)
     VALUES ($1, $2, $3, $4, now(), $5, $6) RETURNING id`,
    [fullName, email, username, await hashPassword(password), withTotp ? encrypt(secret, key) : null, withTotp ? new Date() : null],
  );
  await setRoles(pool, rows[0]!.id, roles, null, new Date());
  return { id: rows[0]!.id, email: email ?? username ?? '', password, secret };
}

async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch {
    const candidates = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium'].filter((c): c is string => Boolean(c));
    for (const executablePath of candidates) {
      try {
        return await chromium.launch({ executablePath });
      } catch {
        // try the next one
      }
    }
    throw new Error('No Chromium found. Set CHROMIUM_PATH to a Chromium binary.');
  }
}

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
  console.log(`saved ${name}.png`);
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });

  // ---- throwaway database
  const dbName = `erp_screens_${process.pid}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(dbName)}`);
  await admin.end();
  const url = URL.parse(baseUrl!)!;
  url.pathname = `/${dbName}`;
  const migrator = new pg.Client({ connectionString: url.href });
  await migrator.connect();
  await migrate(migrator);
  await migrator.end();

  const pool = createPool(url.href);
  const key = randomBytes(32);
  const app = await buildApp(pool, { auth: { encryptionKey: key, origins: [APP_URL], appUrl: APP_URL, trustProxy: 0, issuer: 'SUMAN STEELS ERP' } });
  await app.listen({ host: '127.0.0.1', port: API_PORT });

  const vite = await createViteServer({ configFile: path.join(ROOT, 'web/vite.config.ts'), root: path.join(ROOT, 'web'), server: { port: WEB_PORT, strictPort: true } });
  await vite.listen();

  const browser = await launchBrowser();
  try {
    // ---- demo data
    const owner = await seedUser(pool, 'Demo Owner', 'owner@example.test', ['owner'], key, true);
    const sales = await seedUser(pool, 'Demo Sales', 'sales@example.test', ['sales'], key, true, 'ravi');
    await seedUser(pool, 'Demo Accounts Head', 'accounts.head@example.test', ['accounts_head'], key, true);
    const storesUser = await seedUser(pool, 'Demo Stores', null, ['stores_dispatch'], key, true, 'stores1');
    const newcomer = await seedUser(pool, 'Demo Cutting', null, ['cutting_operator'], key, false, 'cutting1');
    await pool.query(`UPDATE erp.app_user SET password_hash = NULL, password_set_at = NULL WHERE id = $1`, [newcomer.id]);
    const token = randomToken();
    await pool.query(
      `INSERT INTO erp.setup_link (user_id, token_hash, purpose, created_at, expires_at) VALUES ($1, $2, 'user_setup', now(), now() + interval '24 hours')`,
      [newcomer.id, sha256Hex(token)],
    );
    await pool.query(
      `UPDATE erp.app_user SET login_anywhere = true, login_anywhere_reason = 'Visiting customers in Pune', login_anywhere_until = current_date + 10 WHERE id = $1`,
      [sales.id],
    );

    // Demo activity for the activity log: the Owner sets the go-live number and changes a user's roles.
    await pool.query(`SELECT set_config('erp.user_id', $1, false), set_config('erp.ip', '203.0.113.5', false), set_config('erp.user_agent', 'office PC', false), set_config('erp.reason', 'Go-live: last challan number used was 1240', false)`, [String(owner.id)]);
    await pool.query(`SELECT erp.set_series_start('challan_invoice', 1240)`);
    await pool.query(`SELECT set_config('erp.reason', 'Ravi also handles collections now', false)`);
    await pool.query(`INSERT INTO erp.user_role (user_id, role_id) SELECT $1, id FROM erp.role WHERE key = 'accounts'`, [sales.id]);
    await pool.query(`SELECT set_config('erp.user_id', '', false), set_config('erp.ip', '', false), set_config('erp.user_agent', '', false), set_config('erp.reason', '', false)`);

    // A past login for one person, so the "Last login" column has something to show.
    await pool.query(`INSERT INTO erp.security_log (event, user_id, detail, at) VALUES ('login_success', $1, '{"stage": "2-step code"}', now() - interval '26 hours')`, [sales.id]);

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();

    // 1. Login
    await page.goto(`${APP_URL}/`);
    await page.getByRole('heading', { name: 'Log in' }).waitFor();
    await shot(page, '01-login');

    // 2. Refused outside the office: office-only on with an address the browser does not have.
    await pool.query(`UPDATE erp.app_setting SET value = '{"enabled": true, "ranges": ["203.0.113.0/24"]}' WHERE key = 'office_login'`);
    await page.getByLabel('Email or user name').fill('stores1');
    await page.getByLabel('Password').fill(storesUser.password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('alert').waitFor();
    await shot(page, '02-login-refused-outside-office');
    await pool.query(`UPDATE erp.app_setting SET value = '{"enabled": false, "ranges": ["203.0.113.0/24"]}' WHERE key = 'office_login'`);

    // 3. Set password from a set-up link, 4. 2-step set-up with QR, 5. recovery codes
    await page.goto(`${APP_URL}/setup/${token}`);
    await page.getByText('Demo Cutting').waitFor();
    const chosen = `Pw-${randomBytes(9).toString('base64url')}`;
    await page.getByLabel('New password', { exact: true }).fill(chosen);
    await page.getByLabel('The same password again').fill(chosen);
    await shot(page, '03-set-password-from-link');
    await page.getByRole('button', { name: /Save and continue/ }).click();
    await page.getByRole('heading', { name: 'Set up 2-step verification' }).waitFor();
    await page.locator('.qr svg').waitFor();
    await shot(page, '04-two-step-setup-qr', true);
    const secret = (await page.locator('.secret').textContent())!.trim();
    await page.getByLabel(/Enter the 6-digit code/).fill(totpCode(secret, timeStepOf(Date.now())));
    await page.getByRole('button', { name: 'Turn on 2-step verification' }).click();
    await page.getByRole('heading', { name: 'Your recovery codes' }).waitFor();
    await shot(page, '05-recovery-codes', true);
    await page.getByRole('button', { name: 'I have saved my codes' }).click();
    await page.getByRole('heading', { level: 1, name: 'Home' }).waitFor();
    await page.getByRole('button', { name: 'Log out' }).click();
    await page.getByRole('heading', { name: 'Log in' }).waitFor();

    // 6. Enter 2-step code, 7. use a recovery code
    await page.getByLabel('Email or user name').fill(owner.email);
    await page.getByLabel('Password').fill(owner.password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('heading', { name: 'Enter your 2-step code' }).waitFor();
    await shot(page, '06-enter-two-step-code');
    await page.getByRole('button', { name: /Lost your phone/ }).click();
    await page.getByRole('heading', { name: 'Use a recovery code' }).waitFor();
    await shot(page, '07-use-recovery-code');
    await page.getByRole('button', { name: /Back to the code/ }).click();
    await page.getByLabel('6-digit code').fill(totpCode(owner.secret, timeStepOf(Date.now())));
    await page.getByRole('button', { name: 'Continue' }).click();

    // 8. Home (Step 2h: tiles and chips), 8b. the Dashboard (opened at /dashboard), 9. Users & roles, 10. Manage a
    // user, 11. Change password. Home is ready when its tiles are drawn and every chip has its number.
    await page.getByRole('heading', { level: 1, name: 'Home' }).waitFor();
    await page.locator('main a.app-tile').first().waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.chip-count')].every((c) => c.textContent !== '…'));
    await shot(page, '08-home');
    await page.goto(`${APP_URL}/dashboard`);
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    await page.getByText('Server and database are working').waitFor();
    await shot(page, '08b-dashboard');
    await page.getByRole('button', { name: 'Users & roles' }).click();
    await page.getByRole('heading', { name: 'Office-only login' }).waitFor();
    await shot(page, '09-users-and-roles', true);
    await page.getByRole('row', { name: /Demo Sales/ }).getByRole('button', { name: 'Manage' }).click();
    await page.getByRole('heading', { name: 'Manage Demo Sales' }).waitFor();
    await shot(page, '10-manage-a-user', true);
    await page.getByRole('button', { name: 'What each role may do' }).click();
    await page.getByRole('heading', { name: 'What each role may do', level: 2 }).waitFor();
    await shot(page, '12-what-each-role-may-do', true);
    await pool.query(`INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ('account_locked', 'app_user', $1, 'Demo Stores''s login was locked for 15 minutes after 5 wrong attempts.')`, [storesUser.id]);
    await page.getByRole('button', { name: 'Alerts' }).click();
    await page.getByRole('heading', { name: 'Alerts', level: 2 }).waitFor();
    await shot(page, '13-alerts');
    await page.getByRole('button', { name: 'Activity log' }).click();
    await page.getByRole('heading', { name: 'Activity log', level: 2 }).waitFor();
    await page.getByText(/entries/).waitFor();
    await shot(page, '14-activity-log', true);
    await page.getByRole('button', { name: 'Numbering' }).click();
    await page.getByRole('heading', { name: 'Number series', level: 2 }).waitFor();
    await shot(page, '15-numbering', true);
    await page.getByRole('button', { name: 'Session limits' }).click();
    await page.getByRole('heading', { name: 'Session limits', level: 2 }).waitFor();
    await shot(page, '16-session-limits');
    await page.getByRole('button', { name: 'Change my password' }).click();
    await page.getByRole('heading', { name: 'Change my password', level: 2 }).waitFor();
    await shot(page, '11-change-password');

    await context.close();
  } finally {
    await browser.close();
    await vite.close();
    await app.close();
    const cleaner = new pg.Client({ connectionString: baseUrl });
    await cleaner.connect();
    await cleaner.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(dbName)}`);
    await cleaner.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
