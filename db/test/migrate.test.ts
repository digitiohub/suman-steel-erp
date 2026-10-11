import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, SCHEMA_DIR, sha256 } from '../src/migrate.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');

// Each run gets its own throwaway database, created and dropped here.
const testDb = `erp_migrate_test_${process.pid}`;
const testDbUrl = URL.parse(databaseUrl);
if (!testDbUrl) throw new Error('DATABASE_URL must look like postgres://user:password@host:5432/dbname');
testDbUrl.pathname = `/${testDb}`;

let admin: pg.Client;
let client: pg.Client;
let dir: string;

beforeAll(async () => {
  admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(testDb)}`);
  client = new pg.Client({ connectionString: testDbUrl.href });
  await client.connect();
  dir = await mkdtemp(path.join(os.tmpdir(), 'erp-migrate-'));
});

afterAll(async () => {
  await client.end();
  await admin.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(testDb)}`);
  await admin.end();
});

async function recordedFiles(): Promise<{ file_name: string; sha256: string }[]> {
  const { rows } = await client.query<{ file_name: string; sha256: string }>(
    'SELECT file_name, sha256 FROM erp.schema_migration ORDER BY file_name',
  );
  return rows;
}

describe('migration runner', () => {
  it('applies the real schema files once and records each SHA-256', async () => {
    expect(await migrate(client)).toEqual({ applied: ['001_masters.sql'], skipped: [] });
    expect(await migrate(client)).toEqual({ applied: [], skipped: ['001_masters.sql'] });

    const masters = await readFile(path.join(SCHEMA_DIR, '001_masters.sql'), 'utf8');
    expect(await recordedFiles()).toEqual([{ file_name: '001_masters.sql', sha256: sha256(masters) }]);
  });

  it('applies files in name order, each once', async () => {
    // 002 depends on 001, so it only works if the order is by name.
    await writeFile(path.join(dir, '002_second.sql'), 'CREATE TABLE erp.second (first_id int REFERENCES erp.first);');
    await writeFile(path.join(dir, '001_first.sql'), 'CREATE TABLE erp.first (id int PRIMARY KEY);');

    expect(await migrate(client, dir)).toEqual({ applied: ['001_first.sql', '002_second.sql'], skipped: [] });
    expect(await migrate(client, dir)).toEqual({ applied: [], skipped: ['001_first.sql', '002_second.sql'] });
  });

  it('refuses to run when an applied file has changed', async () => {
    const before = await recordedFiles();
    await writeFile(path.join(dir, '001_first.sql'), 'CREATE TABLE erp.first (id int PRIMARY KEY, name text);');

    await expect(migrate(client, dir)).rejects.toThrow(/001_first\.sql was already applied .* has changed/);
    expect(await recordedFiles()).toEqual(before);

    // Put the file back so later tests see a consistent directory.
    await writeFile(path.join(dir, '001_first.sql'), 'CREATE TABLE erp.first (id int PRIMARY KEY);');
  });

  it('does not record a file that fails', async () => {
    await writeFile(path.join(dir, '003_broken.sql'), 'CREATE TABLE erp.third (id int PRIMARY KEY); THIS IS NOT SQL;');

    await expect(migrate(client, dir)).rejects.toThrow(/syntax error/);
    expect((await recordedFiles()).map((r) => r.file_name)).not.toContain('003_broken.sql');
    // The good statement in the same file was rolled back with it.
    const { rows } = await client.query("SELECT to_regclass('erp.third') AS t");
    expect(rows[0]?.t).toBeNull();

    await writeFile(path.join(dir, '003_broken.sql'), 'CREATE TABLE erp.third (id int PRIMARY KEY);');
    expect(await migrate(client, dir)).toEqual({ applied: ['003_broken.sql'], skipped: ['001_first.sql', '002_second.sql'] });
  });
});
