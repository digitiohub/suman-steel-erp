// Settings the Owner edits on the Users & roles screen, with their defaults.

import type { Db } from '../db.js';

export interface OfficeLoginSetting {
  enabled: boolean;
  ranges: string[];
}

export interface SessionSettings {
  idleMinutes: number;
  absoluteHours: number;
}

export const DEFAULT_SESSION_SETTINGS: SessionSettings = { idleMinutes: 60, absoluteHours: 12 };

export async function getSessionSettings(db: Db): Promise<SessionSettings> {
  const { rows } = await db.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM erp.app_setting WHERE key IN ('session_idle_minutes', 'session_absolute_hours')`,
  );
  const settings = { ...DEFAULT_SESSION_SETTINGS };
  for (const row of rows) {
    if (row.key === 'session_idle_minutes' && typeof row.value === 'number') settings.idleMinutes = row.value;
    if (row.key === 'session_absolute_hours' && typeof row.value === 'number') settings.absoluteHours = row.value;
  }
  return settings;
}

export async function getOfficeLogin(db: Db): Promise<OfficeLoginSetting> {
  const { rows } = await db.query<{ value: Partial<OfficeLoginSetting> }>(
    `SELECT value FROM erp.app_setting WHERE key = 'office_login'`,
  );
  const value = rows[0]?.value ?? {};
  return { enabled: value.enabled === true, ranges: Array.isArray(value.ranges) ? value.ranges : [] };
}

export async function setOfficeLogin(db: Db, setting: OfficeLoginSetting, updatedBy: number, at: Date): Promise<void> {
  await db.query(
    `UPDATE erp.app_setting SET value = $1, updated_at = $2, updated_by = $3 WHERE key = 'office_login'`,
    [JSON.stringify(setting), at, updatedBy],
  );
}
