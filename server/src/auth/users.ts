// Users, roles and permissions as the server sees them.

import type { Db } from '../db.js';

export interface AuthUser {
  id: number;
  fullName: string;
  email: string | null;
  /** Simple login name (letters, digits, dots), or null. */
  username: string | null;
  isActive: boolean;
  isOwner: boolean;
  roles: string[];
  permissions: Set<string>;
  hasPassword: boolean;
  totpSetUp: boolean;
  loginAnywhere: boolean;
  /** YYYY-MM-DD, or null for no end date. */
  loginAnywhereUntil: string | null;
}

interface UserRow {
  id: number;
  full_name: string;
  email: string | null;
  username: string | null;
  is_active: boolean;
  is_owner: boolean;
  roles: string[];
  has_password: boolean;
  totp_set_up: boolean;
  login_anywhere: boolean;
  login_anywhere_until: string | null;
}

const USER_SELECT = `
  SELECT u.id, u.full_name, u.email, u.username, u.is_active,
         u.password_hash IS NOT NULL AS has_password,
         u.totp_confirmed_at IS NOT NULL AS totp_set_up,
         u.login_anywhere, to_char(u.login_anywhere_until, 'YYYY-MM-DD') AS login_anywhere_until,
         coalesce(bool_or(r.is_owner), false) AS is_owner,
         coalesce(array_agg(r.key ORDER BY r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
  FROM erp.app_user u
  LEFT JOIN erp.user_role ur ON ur.user_id = u.id
  LEFT JOIN erp.role r ON r.id = ur.role_id`;

async function toAuthUser(db: Db, row: UserRow): Promise<AuthUser> {
  const { rows } = await db.query<{ permission_key: string }>(
    `SELECT DISTINCT rp.permission_key FROM erp.user_role ur
     JOIN erp.role_permission rp ON rp.role_id = ur.role_id WHERE ur.user_id = $1`,
    [row.id],
  );
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    username: row.username,
    isActive: row.is_active,
    isOwner: row.is_owner,
    roles: row.roles,
    permissions: new Set(rows.map((r) => r.permission_key)),
    hasPassword: row.has_password,
    totpSetUp: row.totp_set_up,
    loginAnywhere: row.login_anywhere,
    loginAnywhereUntil: row.login_anywhere_until,
  };
}

export async function loadUser(db: Db, id: number): Promise<AuthUser | null> {
  const { rows } = await db.query<UserRow>(`${USER_SELECT} WHERE u.id = $1 GROUP BY u.id`, [id]);
  return rows[0] ? toAuthUser(db, rows[0]) : null;
}

/** By email or by user name, case-insensitively. */
export async function findUserByLogin(db: Db, login: string): Promise<AuthUser | null> {
  const { rows } = await db.query<UserRow>(`${USER_SELECT} WHERE u.email = $1 OR u.username = $1 GROUP BY u.id`, [login.trim()]);
  return rows[0] ? toAuthUser(db, rows[0]) : null;
}

/** The name a person logs in with: their email, else their user name. */
export function loginNameOf(user: Pick<AuthUser, 'email' | 'username'>): string {
  return user.email ?? user.username ?? '';
}

export const USERNAME_PATTERN = /^[a-z0-9.]{2,40}$/i;

export interface UserSummary extends AuthUser {
  disabledReason: string | null;
  lockedUntil: string | null;
  loginAnywhereReason: string | null;
  /** When the person last completed a login (password and 2-step), from the security log. */
  lastLoginAt: Date | null;
}

export async function listUsers(db: Db): Promise<UserSummary[]> {
  const { rows } = await db.query<UserRow & { disabled_reason: string | null; locked_until: string | null; login_anywhere_reason: string | null; last_login_at: Date | null }>(
    `${USER_SELECT.replace('SELECT u.id,', 'SELECT u.disabled_reason, u.locked_until, u.login_anywhere_reason, ll.last_login_at, u.id,')}
     LEFT JOIN LATERAL (
       SELECT max(l.at) AS last_login_at FROM erp.security_log l
       WHERE l.user_id = u.id AND l.event = 'login_success' AND l.detail ->> 'stage' <> 'password'
     ) ll ON true
     GROUP BY u.id, ll.last_login_at ORDER BY u.is_active DESC, u.full_name`,
  );
  const users: UserSummary[] = [];
  for (const row of rows) {
    users.push({
      ...(await toAuthUser(db, row)),
      disabledReason: row.disabled_reason,
      lockedUntil: row.locked_until,
      loginAnywhereReason: row.login_anywhere_reason,
      lastLoginAt: row.last_login_at,
    });
  }
  return users;
}

export async function roleIdsFor(db: Db, keys: string[]): Promise<Map<string, number>> {
  const { rows } = await db.query<{ key: string; id: number }>('SELECT key, id FROM erp.role WHERE key = ANY($1)', [keys]);
  return new Map(rows.map((r) => [r.key, r.id]));
}

export async function listRoles(db: Db): Promise<{ key: string; name: string; isOwner: boolean }[]> {
  const { rows } = await db.query<{ key: string; name: string; is_owner: boolean }>('SELECT key, name, is_owner FROM erp.role ORDER BY id');
  return rows.map((r) => ({ key: r.key, name: r.name, isOwner: r.is_owner }));
}

export async function createUser(db: Db, input: { fullName: string; email: string | null; username?: string | null; createdBy: number | null; at: Date }): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.app_user (full_name, email, username, created_by, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [input.fullName.trim(), input.email?.trim() || null, input.username?.trim().toLowerCase() || null, input.createdBy, input.at],
  );
  return rows[0]!.id;
}

/** Replaces the user's roles with exactly these keys. Unknown keys are refused. */
export async function setRoles(db: Db, userId: number, roleKeys: string[], grantedBy: number | null, at: Date): Promise<void> {
  const ids = await roleIdsFor(db, roleKeys);
  const unknown = roleKeys.filter((k) => !ids.has(k));
  if (unknown.length > 0) throw new Error(`Unknown role: ${unknown.join(', ')}`);
  await db.query('DELETE FROM erp.user_role WHERE user_id = $1 AND role_id <> ALL($2)', [userId, [...ids.values()]]);
  for (const id of ids.values()) {
    await db.query(
      `INSERT INTO erp.user_role (user_id, role_id, granted_by, granted_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [userId, id, grantedBy, at],
    );
  }
}
