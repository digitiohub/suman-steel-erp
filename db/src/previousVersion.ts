// The previous version of the database is the migration files as they are committed on main — read from git, never
// from the working tree (Codex P1, 17 Nov 2026). An upgrade test builds its "before" database from these files, so their
// checksums are the ones a real server recorded; if a branch edits a merged migration, the upgrade then fails exactly
// as it would on that server ("applied schema files must not be edited").
//
// ERP_PREVIOUS_REF names the git ref (default origin/main; CI fetches it). A merged migration is never edited
// (CLAUDE.md, AGENTS.md): tools/check-merged-migrations.sh fails CI if one changes.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
export const PREVIOUS_REF = process.env.ERP_PREVIOUS_REF || 'origin/main';

function git(args: string[]): string {
  return execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** The migration files before `before` (e.g. '021') exactly as committed at `ref`: file name → its text. */
export function previousMigrations(before: string, ref: string = PREVIOUS_REF): Map<string, string> {
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  } catch {
    throw new Error(`The previous version (${ref}) is not in this checkout. Run: git fetch origin main`);
  }
  const files = git(['ls-tree', '--name-only', ref, '--', 'db/schema/'])
    .split('\n')
    .map((f) => path.basename(f))
    .filter((f) => f.endsWith('.sql') && f < before)
    .sort();
  const merged = new Map(files.map((f) => [f, git(['show', `${ref}:db/schema/${f}`])]));
  // A branch with several new migrations: those before `before` that main does not have yet belong to the previous
  // version too (main's merged files above still come from git, never from the working tree).
  const dir = path.join(REPO_ROOT, 'db/schema');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && x < before && !merged.has(x)).sort()) merged.set(f, readFileSync(path.join(dir, f), 'utf8'));
  return new Map([...merged].sort(([a], [b]) => a.localeCompare(b)));
}
