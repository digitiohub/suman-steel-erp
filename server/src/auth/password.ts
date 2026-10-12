// Passwords: argon2id with the library's recommended settings (OWASP minimum:
// 19 MiB memory, 2 passes, 1 lane). A password or its hash is never logged
// and never sent back to a screen.

import { readFileSync } from 'node:fs';
import { hash, verify } from '@node-rs/argon2';

export const MIN_PASSWORD_LENGTH = 8; // owner's decision, 11 Oct 2026; 2-step is compulsory
export const RECOMMENDED_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 200;

// The 10,000 most common passwords (SecLists, MIT licence — see the LICENSE file beside it).
const COMMON_PASSWORDS = new Set(
  readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8')
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean),
);

export interface PasswordOwner {
  fullName: string;
  email: string | null;
  username?: string | null;
}

/** Why a password is refused, in plain words; null when it is acceptable. */
export function passwordProblem(password: string, owner: PasswordOwner): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters. ${RECOMMENDED_PASSWORD_LENGTH} or more is better.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    return 'This password is one of the most common ones. Choose something harder to guess.';
  }
  if (lower.includes('suman')) {
    return 'Do not use the company name in your password.';
  }
  if (nameParts(owner).some((part) => lower.includes(part))) {
    return 'Do not use your own name in your password.';
  }
  return null;
}

// Words of three letters or more from the person's name, user name and the
// part of their email before the @, so "rajesh2024" is refused for Rajesh Kumar.
function nameParts(owner: PasswordOwner): string[] {
  const local = owner.email?.split('@')[0] ?? '';
  return `${owner.fullName} ${local} ${owner.username ?? ''}`
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((part) => part.length >= 3);
}

/** The library's default is argon2id with the recommended parameters; a test checks the "$argon2id$" prefix. */
export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

/** False for a wrong password or an unreadable hash; never throws. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
