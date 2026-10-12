// Server-side sessions. The browser holds only a random id in an HttpOnly,
// Secure, SameSite=Strict cookie; the database holds the session, keyed by
// the SHA-256 of that id. Idle and absolute limits come from settings.

import type { Db } from '../db.js';
import { randomToken, sha256Hex } from './crypto.js';
import type { SessionSettings } from './settings.js';

export const SESSION_COOKIE = 'erp_session';

export interface LiveSession {
  idHash: string;
  userId: number;
  createdAt: Date;
  lastSeenAt: Date;
  totpVerified: boolean;
}

export interface NewSession {
  userId: number;
  ip: string | null;
  userAgent: string | null;
  totpVerified: boolean;
  at: Date;
}

/** Creates a session and returns the cookie value (never stored itself). */
export async function createSession(db: Db, input: NewSession): Promise<{ cookieValue: string; idHash: string }> {
  const cookieValue = randomToken();
  const idHash = sha256Hex(cookieValue);
  await db.query(
    `INSERT INTO erp.user_session (id, user_id, created_at, last_seen_at, totp_verified, ip, user_agent)
     VALUES ($1, $2, $3, $3, $4, $5, $6)`,
    [idHash, input.userId, input.at, input.totpVerified, input.ip, input.userAgent],
  );
  return { cookieValue, idHash };
}

export async function endSession(db: Db, idHash: string, at: Date, reason: string): Promise<void> {
  await db.query(`UPDATE erp.user_session SET ended_at = $2, end_reason = $3 WHERE id = $1 AND ended_at IS NULL`, [idHash, at, reason]);
}

/** Ends every open session of a user, optionally keeping one (the current). */
export async function endAllSessions(db: Db, userId: number, at: Date, reason: string, keepIdHash?: string): Promise<void> {
  await db.query(
    `UPDATE erp.user_session SET ended_at = $2, end_reason = $3
     WHERE user_id = $1 AND ended_at IS NULL AND ($4::text IS NULL OR id <> $4)`,
    [userId, at, reason, keepIdHash ?? null],
  );
}

/**
 * Finds the open session behind a cookie value, applying the idle and absolute
 * limits. An expired session is ended here with its reason. Touches last_seen_at.
 */
export async function loadSession(db: Db, cookieValue: string, at: Date, settings: SessionSettings): Promise<LiveSession | null> {
  const idHash = sha256Hex(cookieValue);
  const { rows } = await db.query<{ user_id: number; created_at: Date; last_seen_at: Date; totp_verified: boolean }>(
    `SELECT user_id, created_at, last_seen_at, totp_verified FROM erp.user_session WHERE id = $1 AND ended_at IS NULL`,
    [idHash],
  );
  const row = rows[0];
  if (!row) return null;

  const ageMs = at.getTime() - row.created_at.getTime();
  const idleMs = at.getTime() - row.last_seen_at.getTime();
  if (ageMs > settings.absoluteHours * 3_600_000) {
    await endSession(db, idHash, at, `absolute limit of ${settings.absoluteHours} hours`);
    return null;
  }
  if (idleMs > settings.idleMinutes * 60_000) {
    await endSession(db, idHash, at, `idle for ${settings.idleMinutes} minutes`);
    return null;
  }

  await db.query('UPDATE erp.user_session SET last_seen_at = $2 WHERE id = $1', [idHash, at]);
  return { idHash, userId: row.user_id, createdAt: row.created_at, lastSeenAt: at, totpVerified: row.totp_verified };
}
