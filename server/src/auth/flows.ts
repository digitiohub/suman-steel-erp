// The login flows: password, 2-step verification, recovery codes, password
// change, set-up links. Each function does its own logging and returns a
// result the route turns into a reply. Timestamps come from the app clock.

import type { FastifyInstance } from 'fastify';
import { withTransaction } from '../db.js';
import { decrypt, encrypt, generateRecoveryCodes, normaliseRecoveryCode, randomToken, sha256Hex } from './crypto.js';
import { logSecurity, raiseOwnerAlert, type RequestInfo } from './log.js';
import { isAllowedFrom, OUTSIDE_OFFICE_MESSAGE } from './office.js';
import { hashPassword, passwordProblem, verifyPassword } from './password.js';
import { createSession, endAllSessions, endSession, type LiveSession } from './sessions.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';
import { findUserByLogin, loadUser, loginNameOf, type AuthUser } from './users.js';

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;
export const OUTSIDE_ATTEMPTS_PER_DAY_ALERT = 3;
export const OWNER_SETUP_LINK_MINUTES = 30;
// [PENDING users-8dec] 48 hours (was 24): team request of 8 Dec 2026, awaiting the Owner's confirmation.
export const USER_SETUP_LINK_HOURS = 48;

const WRONG_LOGIN = 'Wrong login name or password.';
const WRONG_CODE = 'Wrong code. Check the time on your phone and try again.';

export class FlowError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

// A hash to verify against when the email is unknown, so a wrong email takes
// as long as a wrong password.
let dummyHash: Promise<string> | undefined;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomToken());
  return dummyHash;
}

/** One wrong password or code. Locks the account after MAX_FAILED_ATTEMPTS. */
async function recordFailedAttempt(app: FastifyInstance, user: AuthUser, info: RequestInfo, reason: string): Promise<void> {
  const now = app.clock.now();
  await withTransaction(app.db, async (db) => {
    const { rows } = await db.query<{ failed_logins: number }>(
      'UPDATE erp.app_user SET failed_logins = failed_logins + 1 WHERE id = $1 RETURNING failed_logins',
      [user.id],
    );
    await logSecurity(db, { event: 'login_failed', at: now, userId: user.id, ...info, detail: { reason } });
    if ((rows[0]?.failed_logins ?? 0) >= MAX_FAILED_ATTEMPTS) {
      const until = new Date(now.getTime() + LOCKOUT_MINUTES * 60_000);
      await db.query('UPDATE erp.app_user SET failed_logins = 0, locked_until = $2 WHERE id = $1', [user.id, until]);
      await logSecurity(db, { event: 'lockout', at: now, userId: user.id, ...info, detail: { minutes: LOCKOUT_MINUTES } });
      await raiseOwnerAlert(db, 'account_locked', user.id, `${user.fullName}'s login was locked for ${LOCKOUT_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} wrong attempts.`);
    }
  });
}

async function assertNotLocked(app: FastifyInstance, userId: number): Promise<void> {
  const { rows } = await app.db.query<{ locked_until: Date | null }>('SELECT locked_until FROM erp.app_user WHERE id = $1', [userId]);
  const until = rows[0]?.locked_until;
  const now = app.clock.now();
  if (until && until.getTime() > now.getTime()) {
    const minutes = Math.ceil((until.getTime() - now.getTime()) / 60_000);
    throw new FlowError(401, `Too many wrong attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`, 'locked');
  }
}

export interface LoginResult {
  cookieValue: string;
  next: 'totp' | 'totp_setup';
}

/** Step 1 of logging in: email or user name, and password. */
export async function loginWithPassword(app: FastifyInstance, login: string, password: string, info: RequestInfo): Promise<LoginResult> {
  const now = app.clock.now();
  const user = await findUserByLogin(app.db, login);

  if (!user || !user.isActive || !user.hasPassword) {
    await verifyPassword(await getDummyHash(), password);
    await logSecurity(app.db, { event: 'login_failed', at: now, userId: user?.id ?? null, ...info, detail: { reason: user ? 'not active' : 'unknown login name', login: login.trim() } });
    throw new FlowError(401, WRONG_LOGIN);
  }
  await assertNotLocked(app, user.id);

  const { rows } = await app.db.query<{ password_hash: string }>('SELECT password_hash FROM erp.app_user WHERE id = $1', [user.id]);
  if (!(await verifyPassword(rows[0]!.password_hash, password))) {
    await recordFailedAttempt(app, user, info, 'wrong password');
    throw new FlowError(401, WRONG_LOGIN);
  }

  if (!(await isAllowedFrom(app.db, user, info.ip ?? '', now))) {
    await refuseOutside(app, user, info);
  }

  const { cookieValue } = await withTransaction(app.db, async (db) => {
    await db.query('UPDATE erp.app_user SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);
    const session = await createSession(db, { userId: user.id, ip: info.ip, userAgent: info.userAgent, totpVerified: false, at: now });
    await logSecurity(db, { event: 'login_success', at: now, userId: user.id, ...info, detail: { stage: 'password' } });
    return session;
  });
  return { cookieValue, next: user.totpSetUp ? 'totp' : 'totp_setup' };
}

async function refuseOutside(app: FastifyInstance, user: AuthUser, info: RequestInfo): Promise<never> {
  const now = app.clock.now();
  await withTransaction(app.db, async (db) => {
    await logSecurity(db, { event: 'login_refused_outside', at: now, userId: user.id, ...info });
    const { rows } = await db.query<{ n: string }>(
      `SELECT count(*) AS n FROM erp.security_log WHERE event = 'login_refused_outside' AND user_id = $1 AND at > $2`,
      [user.id, new Date(now.getTime() - 24 * 3_600_000)],
    );
    if (Number(rows[0]?.n ?? 0) === OUTSIDE_ATTEMPTS_PER_DAY_ALERT) {
      await raiseOwnerAlert(db, 'outside_office_logins', user.id, `${user.fullName} tried to log in from outside the office ${OUTSIDE_ATTEMPTS_PER_DAY_ALERT} times today.`);
    }
  });
  throw new FlowError(403, OUTSIDE_OFFICE_MESSAGE, 'outside_office');
}

async function totpSecretOf(app: FastifyInstance, userId: number): Promise<string | null> {
  const { rows } = await app.db.query<{ totp_secret_enc: string | null }>('SELECT totp_secret_enc FROM erp.app_user WHERE id = $1', [userId]);
  const sealed = rows[0]?.totp_secret_enc;
  return sealed ? decrypt(sealed, app.authConfig.encryptionKey) : null;
}

/** Checks a code and records its time window; the same code is refused a second time. */
async function checkTotp(app: FastifyInstance, user: AuthUser, code: string, info: RequestInfo): Promise<void> {
  await assertNotLocked(app, user.id);
  const secret = await totpSecretOf(app, user.id);
  const step = secret ? verifyTotp(secret, code, app.clock.now().getTime()) : null;
  if (step === null) {
    await recordFailedAttempt(app, user, info, 'wrong 2-step code');
    throw new FlowError(401, WRONG_CODE);
  }
  const { rowCount } = await app.db.query(
    'INSERT INTO erp.totp_used (user_id, time_step) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [user.id, step],
  );
  if (rowCount === 0) {
    await logSecurity(app.db, { event: 'login_failed', at: app.clock.now(), userId: user.id, ...info, detail: { reason: 'reused 2-step code' } });
    throw new FlowError(401, 'This code has already been used. Wait for the next one.');
  }
}

/** Ends the current session and starts a verified one: a new id after 2-step. */
async function promoteSession(app: FastifyInstance, user: AuthUser, session: LiveSession, info: RequestInfo, how: string): Promise<string> {
  const now = app.clock.now();
  return withTransaction(app.db, async (db) => {
    await endSession(db, session.idHash, now, 'replaced after 2-step');
    const fresh = await createSession(db, { userId: user.id, ip: info.ip, userAgent: info.userAgent, totpVerified: true, at: now });
    await logSecurity(db, { event: 'login_success', at: now, userId: user.id, ...info, detail: { stage: how } });
    return fresh.cookieValue;
  });
}

/** Step 2 of logging in: the code from the authenticator app. Returns the new cookie value. */
export async function verifyTotpStep(app: FastifyInstance, user: AuthUser, session: LiveSession, code: string, info: RequestInfo): Promise<string> {
  if (!user.totpSetUp) throw new FlowError(409, 'Set up 2-step verification first.', 'totp_setup_required');
  await checkTotp(app, user, code, info);
  await withTransaction(app.db, async (db) => {
    await db.query('UPDATE erp.app_user SET failed_logins = 0 WHERE id = $1', [user.id]);
  });
  return promoteSession(app, user, session, info, '2-step code');
}

export interface TotpSetup {
  secret: string;
  otpauthUrl: string;
}

/** Starts 2-step set-up: a fresh secret, stored encrypted, shown once as a QR code. */
export async function beginTotpSetup(app: FastifyInstance, user: AuthUser): Promise<TotpSetup> {
  if (user.totpSetUp) throw new FlowError(409, '2-step verification is already set up. Ask the Owner to reset it if you have lost your phone.');
  const secret = generateTotpSecret();
  await app.db.query('UPDATE erp.app_user SET totp_secret_enc = $2 WHERE id = $1', [user.id, encrypt(secret, app.authConfig.encryptionKey)]);
  return { secret, otpauthUrl: otpauthUrl(app.authConfig.issuer, loginNameOf(user), secret) };
}

/** Finishes 2-step set-up with the first code; returns the recovery codes and the new cookie value. */
export async function confirmTotpSetup(app: FastifyInstance, user: AuthUser, session: LiveSession, code: string, info: RequestInfo): Promise<{ recoveryCodes: string[]; cookieValue: string }> {
  if (user.totpSetUp) throw new FlowError(409, '2-step verification is already set up.');
  const secret = await totpSecretOf(app, user.id);
  if (!secret) throw new FlowError(409, 'Start the 2-step set-up first.', 'totp_setup_required');
  await checkTotp(app, user, code, info);

  const now = app.clock.now();
  const recoveryCodes = generateRecoveryCodes();
  await withTransaction(app.db, async (db) => {
    await db.query('UPDATE erp.app_user SET totp_confirmed_at = $2, failed_logins = 0 WHERE id = $1', [user.id, now]);
    await db.query('UPDATE erp.recovery_code SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL', [user.id, now]);
    for (const c of recoveryCodes) {
      await db.query('INSERT INTO erp.recovery_code (user_id, code_hash, created_at) VALUES ($1, $2, $3)', [user.id, sha256Hex(normaliseRecoveryCode(c)), now]);
    }
    await logSecurity(db, { event: 'totp_setup', at: now, userId: user.id, ...info });
  });
  const cookieValue = await promoteSession(app, user, session, info, '2-step set-up');
  return { recoveryCodes, cookieValue };
}

/** Logging in with one of the ten recovery codes instead of the app. */
export async function useRecoveryCode(app: FastifyInstance, user: AuthUser, session: LiveSession, code: string, info: RequestInfo): Promise<{ cookieValue: string; remaining: number }> {
  await assertNotLocked(app, user.id);
  const now = app.clock.now();
  const { rowCount } = await app.db.query(
    `UPDATE erp.recovery_code SET used_at = $3 WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL`,
    [user.id, sha256Hex(normaliseRecoveryCode(code)), now],
  );
  if (rowCount === 0) {
    await recordFailedAttempt(app, user, info, 'wrong recovery code');
    throw new FlowError(401, 'That recovery code is wrong or has already been used.');
  }
  const { rows } = await app.db.query<{ n: string }>('SELECT count(*) AS n FROM erp.recovery_code WHERE user_id = $1 AND used_at IS NULL', [user.id]);
  await logSecurity(app.db, { event: 'recovery_code_used', at: now, userId: user.id, ...info, detail: { remaining: Number(rows[0]?.n ?? 0) } });
  const cookieValue = await promoteSession(app, user, session, info, 'recovery code');
  return { cookieValue, remaining: Number(rows[0]?.n ?? 0) };
}

export async function logout(app: FastifyInstance, user: AuthUser, session: LiveSession, info: RequestInfo): Promise<void> {
  const now = app.clock.now();
  await endSession(app.db, session.idHash, now, 'logged out');
  await logSecurity(app.db, { event: 'logout', at: now, userId: user.id, ...info });
}

/** Own password: current password and a 2-step code are both required. Other sessions are ended. */
export async function changePassword(app: FastifyInstance, user: AuthUser, session: LiveSession, input: { currentPassword: string; code?: string; newPassword: string }, info: RequestInfo): Promise<void> {
  const { rows } = await app.db.query<{ password_hash: string }>('SELECT password_hash FROM erp.app_user WHERE id = $1', [user.id]);
  if (!(await verifyPassword(rows[0]?.password_hash ?? '', input.currentPassword))) {
    await recordFailedAttempt(app, user, info, 'wrong current password');
    throw new FlowError(401, 'The current password is wrong.');
  }
  if (!app.authConfig.twoStepOff) {
    if (!input.code) throw new FlowError(400, 'Enter the 2-step code from your app.');
    await checkTotp(app, user, input.code, info);
  }
  const problem = passwordProblem(input.newPassword, user);
  if (problem) throw new FlowError(400, problem);

  const now = app.clock.now();
  const hash = await hashPassword(input.newPassword);
  await withTransaction(app.db, async (db) => {
    await db.query('UPDATE erp.app_user SET password_hash = $2, password_set_at = $3 WHERE id = $1', [user.id, hash, now]);
    await endAllSessions(db, user.id, now, 'password changed', session.idHash);
    await logSecurity(db, { event: 'password_changed', at: now, userId: user.id, ...info });
  });
}

// ---------- set-up links ----------

export interface SetupLink {
  url: string;
  expiresAt: Date;
}

/** A single-use link for setting a password. Only its hash is stored. */
export async function issueSetupLink(app: FastifyInstance, userId: number, purpose: 'owner_setup' | 'user_setup', createdBy: number | null, info: RequestInfo): Promise<SetupLink> {
  const now = app.clock.now();
  const minutes = purpose === 'owner_setup' ? OWNER_SETUP_LINK_MINUTES : USER_SETUP_LINK_HOURS * 60;
  const expiresAt = new Date(now.getTime() + minutes * 60_000);
  const token = randomToken();
  await withTransaction(app.db, async (db) => {
    await db.query('UPDATE erp.setup_link SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL', [userId, now]); // one live link at a time
    await db.query(
      `INSERT INTO erp.setup_link (user_id, token_hash, purpose, created_at, created_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, sha256Hex(token), purpose, now, createdBy, expiresAt],
    );
    await logSecurity(db, { event: 'setup_link_issued', at: now, userId, actorId: createdBy, ...info, detail: { purpose } });
  });
  return { url: `${app.authConfig.appUrl}/setup/${token}`, expiresAt };
}

const LINK_PROBLEM = 'This link has expired or was already used. Ask the Owner for a new one.';

/** Why a link no longer works, in words the person can act on (team request, 8 Dec 2026). */
async function deadLinkReason(app: FastifyInstance, token: string): Promise<string> {
  const { rows } = await app.db.query<{ purpose: string; used_at: Date | null; has_password: boolean; newer: boolean }>(
    `SELECT l.purpose, l.used_at, u.password_hash IS NOT NULL AS has_password,
            EXISTS (SELECT 1 FROM erp.setup_link n WHERE n.user_id = l.user_id AND n.created_at > l.created_at) AS newer
       FROM erp.setup_link l JOIN erp.app_user u ON u.id = l.user_id WHERE l.token_hash = $1`,
    [sha256Hex(token)],
  );
  const link = rows[0];
  if (!link) return LINK_PROBLEM;
  if (link.newer) return 'This link was replaced by a newer one. Use the latest link the Owner gave you, or ask for a new one.';
  if (link.used_at && link.has_password) return 'This link was already used: your password is set. Log in with your email or user name and that password.';
  if (link.used_at) return LINK_PROBLEM;
  const lasts = link.purpose === 'owner_setup' ? `${OWNER_SETUP_LINK_MINUTES} minutes` : `${USER_SETUP_LINK_HOURS} hours`;
  return `This link has expired (it worked for ${lasts}). Ask the Owner for a new one.`;
}

interface LinkRow {
  id: number;
  user_id: number;
  purpose: string;
}

async function findLiveLink(app: FastifyInstance, token: string): Promise<LinkRow> {
  const { rows } = await app.db.query<LinkRow>(
    `SELECT id, user_id, purpose FROM erp.setup_link WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2`,
    [sha256Hex(token), app.clock.now()],
  );
  if (!rows[0]) throw new FlowError(410, await deadLinkReason(app, token), 'link_invalid');
  return rows[0];
}

/** Who the link is for, so the screen can greet them. */
export async function describeSetupLink(app: FastifyInstance, token: string): Promise<{ fullName: string; loginName: string }> {
  const link = await findLiveLink(app, token);
  const user = await loadUser(app.db, link.user_id);
  if (!user || !user.isActive) throw new FlowError(410, LINK_PROBLEM, 'link_invalid');
  return { fullName: user.fullName, loginName: loginNameOf(user) };
}

/** Sets the first password from a link and starts a session so 2-step set-up follows at once. */
export async function setPasswordFromLink(app: FastifyInstance, token: string, password: string, info: RequestInfo): Promise<{ cookieValue: string }> {
  const link = await findLiveLink(app, token);
  const user = await loadUser(app.db, link.user_id);
  if (!user || !user.isActive) throw new FlowError(410, LINK_PROBLEM, 'link_invalid');
  const problem = passwordProblem(password, user);
  if (problem) throw new FlowError(400, problem);

  const now = app.clock.now();
  const hash = await hashPassword(password);
  return withTransaction(app.db, async (db) => {
    const { rowCount } = await db.query('UPDATE erp.setup_link SET used_at = $2 WHERE id = $1 AND used_at IS NULL', [link.id, now]);
    if (rowCount === 0) throw new FlowError(410, LINK_PROBLEM, 'link_invalid');
    await db.query(
      `UPDATE erp.app_user SET password_hash = $2, password_set_at = $3, totp_secret_enc = NULL, totp_confirmed_at = NULL, failed_logins = 0, locked_until = NULL WHERE id = $1`,
      [user.id, hash, now],
    );
    await endAllSessions(db, user.id, now, 'password set from link');
    const session = await createSession(db, { userId: user.id, ip: info.ip, userAgent: info.userAgent, totpVerified: false, at: now });
    await logSecurity(db, { event: 'setup_link_used', at: now, userId: user.id, ...info, detail: { purpose: link.purpose } });
    await logSecurity(db, { event: 'password_set', at: now, userId: user.id, ...info });
    return { cookieValue: session.cookieValue };
  });
}
