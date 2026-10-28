// Upgrade test for db/schema/014 (grades and products): a server whose database was built by the version before
// 014 and holds grades, spellings and products (the demo data of db/tests/upgrade/014_before.sql), after the update.
// Every older grade must be found by its code and its older spellings, take new products, and a grade or product
// already there must show "already exists" at the import Check — never "ready" and then fail at Import (C16).
// Also: older data the new rules would refuse stops the update, listing all of it, and changes nothing.
// Runs with `npm run test:upgrade`. Demo data only; sizes always travel as text.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../db/src/migrate.js';
import { makeTestApp, type DemoUser, type TestApp } from '../helpers.js';

const BEFORE_014 = path.resolve(import.meta.dirname, '../../../db/tests/upgrade/014_before.sql');

let t: TestApp;
let owner: DemoUser;
let sales: DemoUser;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  const seed = await readFile(BEFORE_014, 'utf8');
  t = await makeTestApp({ upgrade: { before: '014', seed: async (db) => void (await db.query(seed)) } });
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  for (const u of [owner, sales]) cookies[u.login] = await t.login(u);
});
afterAll(() => t?.close());

const as = (u: DemoUser) => cookies[u.login]!;
const post = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
const get = (u: DemoUser, url: string) => t.request({ method: 'GET', url, cookie: as(u) });
const hsn = async (code: string) => (await t.pool.query<{ id: number }>('SELECT id::int AS id FROM erp.hsn_code WHERE code = $1', [code])).rows[0]!.id;

async function xlsx(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

describe('Upgrade to 014 — grades and products written by the previous version', () => {
  it('P04 — Upgrade: every older grade is found by its code and by its older spellings', async () => {
    for (const [q, code] of [['EN31', 'EN31'], ['en-31', 'EN31'], ['535A-99', 'EN31'], ['P-20', 'P-20'], ['p 20', 'P-20'], ['1.2311', 'P-20'], ['D2', 'D2']]) {
      const res = await get(sales, `/grades/choices?q=${encodeURIComponent(q!)}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().grades.map((g: { code: string }) => g.code), q).toContain(code);
    }
  });

  it('P02 — Upgrade: a product is added for an older grade by its code or an older spelling; an older product typed again is refused', async () => {
    const byCode = await post(sales, '/products', { grade: 'EN31', shapeCode: 'ROUND', dims: { dia: '60' }, hsnId: await hsn('7228'), millLengths: ['6000'] });
    expect(byCode.statusCode, byCode.body).toBe(201);
    const bySpelling = await post(sales, '/products', { grade: 'p20', shapeCode: 'FLAT', dims: { width: '150', thickness: '50' }, hsnId: await hsn('7224'), millLengths: ['3000'] });
    expect(bySpelling.statusCode, bySpelling.body).toBe(201);
    expect((await get(sales, `/products/${bySpelling.json().id}`)).json().product).toMatchObject({ label: 'P-20 Flat 150 × 50', weight: '58.875' });
    const again = await post(sales, '/products', { grade: 'EN-31', shapeCode: 'ROUND', dims: { dia: '50.00' }, hsnId: await hsn('7228'), millLengths: ['6000'] });
    expect(again.statusCode).toBe(400);
    expect(JSON.stringify(again.json())).toMatch(/This product already exists: P-00003 EN31 Round Ø50/);
  });

  it('P06 / P13 — Upgrade: an older product keeps its code, weight, reorder level, mill lengths and Tally link', async () => {
    const list = (await get(sales, '/products?q=EN31')).json().products as { id: number; label: string }[];
    const old = list.find((p) => p.label === 'EN31 Round Ø50')!;
    expect((await get(sales, `/products/${old.id}`)).json().product).toMatchObject({
      code: 'P-00003', weight: '15.413', millLengths: '6000, 5500', reorderLevel: '30000', stockItem: 'DEMO Old Alloy Bars 7228',
    });
  });

  it('P04 / P05 — Upgrade: an equivalence approved before 014 stays approved on both grade pages, by the same Owner, and is not waiting for approval', async () => {
    const p20 = (await get(sales, '/grades/choices?q=P-20')).json().grades[0].id as number;
    const page = (await get(owner, `/grades/${p20}`)).json();
    expect(page.equivalents).toEqual([expect.objectContaining({ other: 'D2', status: 'approved', decidedBy: 'DEMO Upgrade Owner', decisionNote: 'Approved before update 014' })]);
    expect(page.equivalents[0].decidedAt).toBeTruthy();
    expect((await get(owner, '/grade-equivalents/waiting')).json().equivalents).toEqual([]);
    const list = (await get(sales, '/grades?q=P-20')).json().grades[0];
    expect(list.equivalents).toContain('D2');
    // Its History shows the approval as the previous version logged it.
    const history = (await get(owner, `/grades/${p20}/history`)).json().entries as { tableName: string }[];
    expect(history.some((e) => e.tableName === 'grade_equivalent')).toBe(true);
  });

  it('C16 — Upgrade: re-importing EN31 (and older spellings) shows "already exists" at Check; the Import then saves only the new grade', async () => {
    const GRADE = ['Grade code', 'Material', 'DIN number', 'Other spellings (aliases)', 'Description'];
    const file = await xlsx('Grades', GRADE, [
      { 'Grade code': 'EN31', Material: 'Alloy steel' },
      { 'Grade code': 'P20', Material: 'Tool steel', 'DIN number': '1.2311' },
      { 'Grade code': 'en 24', Material: 'Alloy steel' },
      { 'Grade code': 'DEMO H13', Material: 'Tool steel', 'DIN number': '1.2344', 'Other spellings (aliases)': '535A99' },
      { 'Grade code': 'DEMO OHNS', Material: 'Tool steel', 'DIN number': '1.2510' },
    ]);
    const check = await post(owner, '/imports/grades/check', { fileName: 'demo-grades-again.xlsx', fileBase64: file });
    expect(check.statusCode, check.body).toBe(200);
    const by = (n: number) => check.json().rows.find((r: { rowNumber: number }) => r.rowNumber === n);
    expect(by(2)).toMatchObject({ status: 'exists' });
    expect(by(3)).toMatchObject({ status: 'exists' });
    expect(by(4)).toMatchObject({ status: 'exists' });
    expect(by(5).reasons.join(' ')).toMatch(/The spelling “535A99” already belongs to EN31/);
    expect(check.json().counts).toMatchObject({ ready: 1, exists: 3, problem: 1 });
    const commit = await post(owner, '/imports/grades/commit', { fileName: 'demo-grades-again.xlsx', fileBase64: file, checkToken: check.json().checkToken });
    expect(commit.statusCode, commit.body).toBe(201);
    expect((await t.pool.query(`SELECT count(*)::int AS n FROM erp.grade`)).rows[0].n).toBe(5);
  });

  it('C16 — Upgrade: re-importing an older product by an older spelling shows "already exists" at Check', async () => {
    const PRODUCT = ['Grade', 'Shape', 'Diameter D (mm)', 'HSN code', 'Mill lengths mm (first = default)'];
    const file = await xlsx('Products', PRODUCT, [{ Grade: '535A99', Shape: 'Round', 'Diameter D (mm)': '50', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' }]);
    const check = await post(owner, '/imports/products/check', { fileName: 'demo-products-again.xlsx', fileBase64: file });
    expect(check.statusCode, check.body).toBe(200);
    expect(check.json().rows[0]).toMatchObject({ status: 'exists', note: expect.stringMatching(/Already in the ERP as P-00003 EN31 Round Ø50/) });
  });
});

describe('Upgrade to 014 — older data the new rules would refuse', () => {
  it('P04 / P13 — Upgrade: a spelling that is another grade\'s code, an equivalence with no approver, or a reorder level the new rules refuse, stops the update, all listed; nothing is changed', async () => {
    const base = process.env.DATABASE_URL!;
    const name = `erp_upgrade_refused_${process.pid}_${randomBytes(3).toString('hex')}`;
    const admin = new pg.Client({ connectionString: base });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(name)}`);
    const url = URL.parse(base)!;
    url.pathname = `/${name}`;
    const db = new pg.Client({ connectionString: url.href });
    try {
      await db.connect();
      await migrate(db, undefined, { before: '014' });
      await db.query(await readFile(BEFORE_014, 'utf8'));
      await db.query(`INSERT INTO erp.grade_alias (alias_key, grade_id) SELECT 'D2', id FROM erp.grade WHERE code = 'EN24'`);
      await db.query(`UPDATE erp.product SET reorder_basis = 'kg', reorder_level = 500 WHERE size_key LIKE 'SQUARE:%'`);
      await db.query(`UPDATE erp.product SET reorder_level = 2000.5 WHERE reorder_level = 2000`);
      await db.query(`INSERT INTO erp.grade_equivalent (grade_a, grade_b) SELECT a.id, b.id FROM erp.grade a, erp.grade b WHERE a.code = 'EN31' AND b.code = 'EN24'`);
      const err = await migrate(db).then(() => null, (e: Error) => e);
      expect(err?.message).toMatch(/cannot be installed until these are put right by hand/);
      expect(err?.message).toContain('spelling "D2" of grade EN24 is grade D2\'s own code');
      expect(err?.message).toContain('product P-00001: its reorder level is in kg, but a square bar\'s reorder level is now in mm');
      expect(err?.message).toContain('product P-00004: its reorder level 2000.50 mm is not a whole number of mm');
      expect(err?.message).toContain('equivalence EN31 = EN24: no approver was recorded');
      const after = await db.query(`SELECT (SELECT count(*)::int FROM erp.schema_migration WHERE file_name >= '014') AS applied,
                                           (SELECT count(*)::int FROM erp.grade_alias) AS spellings,
                                           (SELECT count(*)::int FROM erp.grade_equivalent WHERE approved_by IS NULL) AS unclear`);
      expect(after.rows[0]).toEqual({ applied: 0, spellings: 4, unclear: 1 });
    } finally {
      await db.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(name)}`);
      await admin.end();
    }
  });
});
