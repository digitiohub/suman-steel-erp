// Migration runner: applies db/schema/*.sql in name order, each file once.
//
// Every applied file is recorded in erp.schema_migration with its SHA-256.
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

export async function migrate(client: pg.Client, dir: string = SCHEMA_DIR): Promise<MigrationResult> {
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

  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of files) {
    const sql = await readFile(path.join(dir, file), 'utf8');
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

    // One multi-statement query: PostgreSQL runs it as one unit, so a file
    // that fails part-way leaves nothing behind and is not recorded.
    await client.query(sql);
    await client.query('INSERT INTO erp.schema_migration (file_name, sha256) VALUES ($1, $2)', [file, hash]);
    result.applied.push(file);
  }

  return result;
}
