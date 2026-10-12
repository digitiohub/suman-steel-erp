import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasTransactionControl, migrate, SCHEMA_DIR, sha256 } from '../src/migrate.js';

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

async function recordedNames(): Promise<string[]> {
  return (await recordedFiles()).map((r) => r.file_name);
}

async function tableExists(name: string): Promise<boolean> {
  const { rows } = await client.query<{ t: string | null }>('SELECT to_regclass($1) AS t', [name]);
  return rows[0]?.t !== null;
}

describe('migration runner', () => {
  it('applies the real schema files once, in order, and records each SHA-256', async () => {
    const files = (await readdir(SCHEMA_DIR)).filter((f) => f.endsWith('.sql')).sort();
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(await migrate(client)).toEqual({ applied: files, skipped: [] });
    expect(await migrate(client)).toEqual({ applied: [], skipped: files });

    const expected = [];
    for (const f of files) expected.push({ file_name: f, sha256: sha256(await readFile(path.join(SCHEMA_DIR, f), 'utf8')) });
    expect(await recordedFiles()).toEqual(expected);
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

  it('does not record a file that fails, and rolls back its earlier statements', async () => {
    await writeFile(path.join(dir, '003_broken.sql'), 'CREATE TABLE erp.third (id int PRIMARY KEY); THIS IS NOT SQL;');

    await expect(migrate(client, dir)).rejects.toThrow(/syntax error/);
    expect(await recordedNames()).not.toContain('003_broken.sql');
    expect(await tableExists('erp.third')).toBe(false);

    await writeFile(path.join(dir, '003_broken.sql'), 'CREATE TABLE erp.third (id int PRIMARY KEY);');
    expect(await migrate(client, dir)).toEqual({ applied: ['003_broken.sql'], skipped: ['001_first.sql', '002_second.sql'] });
  });

  it('records the file in the same transaction as the file itself', async () => {
    // Make the record itself fail for one file. If the file and its record
    // share a transaction, the file's table must not exist afterwards either.
    await client.query(`
      CREATE FUNCTION erp.refuse_record() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'record refused (test)'; END $$;
      CREATE TRIGGER refuse_record BEFORE INSERT ON erp.schema_migration
        FOR EACH ROW WHEN (NEW.file_name = '004_fourth.sql') EXECUTE FUNCTION erp.refuse_record();`);
    await writeFile(path.join(dir, '004_fourth.sql'), 'CREATE TABLE erp.fourth (id int PRIMARY KEY);');

    await expect(migrate(client, dir)).rejects.toThrow(/record refused/);
    expect(await tableExists('erp.fourth')).toBe(false);
    expect(await recordedNames()).not.toContain('004_fourth.sql');

    await client.query('DROP TRIGGER refuse_record ON erp.schema_migration; DROP FUNCTION erp.refuse_record();');
    expect((await migrate(client, dir)).applied).toEqual(['004_fourth.sql']);
    expect(await tableExists('erp.fourth')).toBe(true);
  });

  it('refuses a file with its own BEGIN or COMMIT before running any of it', async () => {
    await writeFile(path.join(dir, '005_fifth.sql'), 'BEGIN;\nCREATE TABLE erp.fifth (id int PRIMARY KEY);\nCOMMIT;\n');

    await expect(migrate(client, dir)).rejects.toThrow(/005_fifth\.sql contains its own BEGIN, COMMIT or ROLLBACK/);
    expect(await tableExists('erp.fifth')).toBe(false);
    expect(await recordedNames()).not.toContain('005_fifth.sql');

    await writeFile(path.join(dir, '005_fifth.sql'), 'CREATE TABLE erp.fifth (id int PRIMARY KEY);');
    expect((await migrate(client, dir)).applied).toEqual(['005_fifth.sql']);
  });
});

describe('hasTransactionControl', () => {
  it('sees top-level BEGIN, COMMIT, ROLLBACK and END', () => {
    expect(hasTransactionControl('BEGIN; CREATE TABLE t (id int); COMMIT;')).toBe(true);
    expect(hasTransactionControl('CREATE TABLE t (id int);\nrollback;')).toBe(true);
    expect(hasTransactionControl('START TRANSACTION; SELECT 1; END;')).toBe(true);
  });

  it('ignores BEGIN and END inside function bodies, strings and comments', () => {
    expect(
      hasTransactionControl(`
        -- BEGIN; a comment, not a statement
        /* COMMIT; neither is this */
        CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$;
        CREATE FUNCTION g() RETURNS int LANGUAGE plpgsql AS $body$ BEGIN RETURN 2; END $body$;
        INSERT INTO t (note) VALUES ('BEGIN; COMMIT;');`),
    ).toBe(false);
  });
});
