// Office-only login (owner's decision, 11 Oct 2026). Non-Owner users may use
// the system only from the office's internet addresses, unless the Owner has
// given them a dated exception. Checked on every request, not only at login.

import { BlockList, isIP } from 'node:net';
import type { Db } from '../db.js';
import { getOfficeLogin } from './settings.js';
import type { AuthUser } from './users.js';

export const OUTSIDE_OFFICE_MESSAGE = 'You can log in only from the office. Contact the Owner.';

/** "203.0.113.7" or "203.0.113.0/24", IPv4 or IPv6. Returns a problem in words, or null. */
export function rangeProblem(range: string): string | null {
  const [address, prefix, extra] = range.trim().split('/');
  if (extra !== undefined || !address) return `"${range}" is not an address or an address range.`;
  const family = isIP(address);
  if (family === 0) return `"${address}" is not a valid internet address.`;
  if (prefix !== undefined) {
    const bits = Number(prefix);
    const max = family === 4 ? 32 : 128;
    if (!/^\d+$/.test(prefix) || bits < 0 || bits > max) return `"${range}": the part after / must be 0 to ${max}.`;
  }
  return null;
}

/** Node reports an IPv4 client behind IPv6 as "::ffff:1.2.3.4"; use the plain form. */
export function normaliseIp(ip: string): string {
  return ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}

export function isInRanges(ranges: string[], clientIp: string): boolean {
  const ip = normaliseIp(clientIp);
  const family = isIP(ip);
  if (family === 0) return false;
  const list = new BlockList();
  for (const range of ranges) {
    if (rangeProblem(range) !== null) continue;
    const [address, prefix] = range.trim().split('/');
    const rangeFamily = isIP(address!) === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) list.addAddress(address!, rangeFamily);
    else list.addSubnet(address!, Number(prefix), rangeFamily);
  }
  return list.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/** Today's date in the office's time zone, as YYYY-MM-DD. */
export function officeDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at);
}

export function hasAnywhereException(user: AuthUser, at: Date): boolean {
  return user.loginAnywhere && (user.loginAnywhereUntil === null || user.loginAnywhereUntil >= officeDate(at));
}

/** Owners and excepted users may come from anywhere; everyone else needs an office address while the setting is on. */
export async function isAllowedFrom(db: Db, user: AuthUser, clientIp: string, at: Date): Promise<boolean> {
  if (user.isOwner || hasAnywhereException(user, at)) return true;
  const setting = await getOfficeLogin(db);
  if (!setting.enabled) return true;
  return isInRanges(setting.ranges, clientIp);
}
