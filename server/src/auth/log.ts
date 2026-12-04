// The security log: who did what, when, from which address and device.
// The table is append-only (see 002_auth.sql); nothing here ever updates it.

import type { FastifyRequest } from 'fastify';
import type { Db } from '../db.js';

export type SecurityEvent =
  | 'login_success'
  | 'login_failed'
  | 'login_refused_outside'
  | 'request_refused_outside'
  | 'lockout'
  | 'logout'
  | 'totp_setup'
  | 'totp_reset'
  | 'recovery_code_used'
  | 'password_set'
  | 'password_changed'
  | 'setup_link_issued'
  | 'setup_link_used'
  | 'user_added'
  | 'user_disabled'
  | 'user_enabled'
  | 'user_details_changed'
  | 'login_reset'
  | 'role_changed'
  | 'role_permissions_changed'
  | 'login_anywhere_changed'
  | 'office_login_changed'
  | 'session_limits_changed';

export interface RequestInfo {
  ip: string | null;
  userAgent: string | null;
}

export function requestInfo(request: FastifyRequest): RequestInfo {
  return { ip: request.ip, userAgent: request.headers['user-agent'] ?? null };
}

export interface LogEntry extends Partial<RequestInfo> {
  event: SecurityEvent;
  at: Date;
  userId?: number | null;
  actorId?: number | null;
  detail?: Record<string, unknown>;
}

export async function logSecurity(db: Db, entry: LogEntry): Promise<void> {
  await db.query(
    `INSERT INTO erp.security_log (at, event, user_id, actor_id, ip, user_agent, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [entry.at, entry.event, entry.userId ?? null, entry.actorId ?? null, entry.ip ?? null, entry.userAgent ?? null, entry.detail ?? {}],
  );
}

/** An alert the Owner sees on the dashboard (table from 001_masters.sql). */
export async function raiseOwnerAlert(db: Db, kind: string, userId: number, message: string): Promise<void> {
  await db.query(
    `INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ($1, 'app_user', $2, $3)`,
    [kind, userId, message],
  );
}
