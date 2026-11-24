// Migration runner: applies db/schema/*.sql in name order, each file once.
//
// Each file runs inside one transaction together with its record in
// erp.schema_migration (file name + SHA-256), so a file is either applied
// and recorded, or neither — a crash can never leave it half done.
// A file that was applied and has since been edited is refused: applied
// schema files are history. Change the database by adding a new file.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';

export const SCHEMA_DIR = path.resolve(import.meta.dirname, '../schema');

export interface MigrationResult {
  /** Files applied by this run, in order. */
  applied: string[];
  /** Files already applied earlier and unchanged. */
  skipped: string[];
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// Comments and string literals (including $$ function bodies) are blanked out,
// then a transaction-control statement at the start of a statement is looked
// for. Such a file would end the runner's transaction early, so it is refused.
const COMMENTS_AND_STRINGS = /\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g;
const TRANSACTION_CONTROL = /(^|;)\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT)\b/i;

export function hasTransactionControl(sql: string): boolean {
  return TRANSACTION_CONTROL.test(sql.replace(COMMENTS_AND_STRINGS, ' '));
}

/**
 * `before` stops at that file (e.g. '014' applies 001 … 013 only): upgrade tests build a database at the
 * previous version (with `files`: the texts committed on main), put realistic demo data in it, then run the rest.
 */
export async function migrate(client: pg.Client, dir: string = SCHEMA_DIR, options: { before?: string; files?: Map<string, string> } = {}): Promise<MigrationResult> {
  await client.query('CREATE SCHEMA IF NOT EXISTS erp');
  await client.query(`
    CREATE TABLE IF NOT EXISTS erp.schema_migration (
      file_name  text PRIMARY KEY,
      sha256     char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);

  const recorded = new Map<string, string>();
  const { rows } = await client.query<{ file_name: string; sha256: string }>(
    'SELECT file_name, sha256 FROM erp.schema_migration',
  );
  for (const row of rows) recorded.set(row.file_name, row.sha256);

  // `files`: the exact texts to apply (an upgrade test's previous version, read from git — previousVersion.ts).
  const files = (options.files ? [...options.files.keys()] : await readdir(dir)).filter((f) => f.endsWith('.sql') && (options.before === undefined || f < options.before)).sort();
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of files) {
    const sql = options.files?.get(file) ?? (await readFile(path.join(dir, file), 'utf8'));
    const hash = sha256(sql);
    const known = recorded.get(file);

    if (known === hash) {
      result.skipped.push(file);
      continue;
    }
    if (known !== undefined) {
      throw new Error(
        `${file} was already applied to this database but has changed since ` +
          `(recorded ${known.slice(0, 12)}…, file now ${hash.slice(0, 12)}…). ` +
          'Applied schema files must not be edited: put the change in a new file.',
      );
    }
    if (hasTransactionControl(sql)) {
      throw new Error(
        `${file} contains its own BEGIN, COMMIT or ROLLBACK. The migration runner ` +
          'wraps each file in a transaction and records it in that same transaction; ' +
          'remove the transaction statements from the file.',
      );
    }

    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO erp.schema_migration (file_name, sha256) VALUES ($1, $2)', [file, hash]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
    result.applied.push(file);
  }

  return result;
}
