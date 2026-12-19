// Phase 2b2 — grades and products, through the server (the database side is in
// db/tests/014_products_test.sql). Every test is named after the rule it proves:
//   P02 duplicates · P03 grade list · P04 spellings and equivalents · P05 equivalents when cutting
//   P06 the twelve shapes and their formulas · P07 density · P08 3 decimals · P09 mill lengths
//   P10 units · P11 new products alert the Owner · P12 inactive products · P13 reorder level
//   P14 the Tally stock item · CT12 Nesting · RM02 minimum usable size · C16 import
// Owner's answers of 28 Oct 2026: block = grade + W × T (length per piece); the reorder unit is fixed by the
// shape (mm, pieces or kg); plates have a minimum usable width × length.
// Demo data only; sizes, densities and weights always travel as text.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, ownerAlerts, type DemoUser, type TestApp } from './helpers.js';

let t: TestApp;
let owner: DemoUser;
let head: DemoUser;
let sales: DemoUser;
let stores: DemoUser;
let viewer: DemoUser;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  stores = await t.createUser({ fullName: 'DEMO Stores', email: 'stores@example.test', roles: ['stores_dispatch'] });
  viewer = await t.createUser({ fullName: 'DEMO Viewer', email: 'viewer@example.test', roles: ['view_only'] });
  for (const u of [owner, head, sales, stores, viewer]) cookies[u.login] = await t.login(u);
  // Setup (nobody acting): verified HSN codes, one provisional, and Tally stock items.
  await t.pool.query(
    `INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at)
     VALUES ('7228', 'HSN', 'DEMO Bars and rods of alloy steel', 'verified', $1, now()), ('7224', 'HSN', 'DEMO Alloy steel blocks', 'verified', $1, now()),
            ('7306', 'HSN', 'DEMO Tubes and pipes', 'verified', $1, now())`,
    [owner.id],
  );
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description) VALUES ('7226', 'HSN', 'DEMO Provisional flat-rolled')`);
  await t.pool.query(
    `INSERT INTO erp.tally_stock_item (company_id, name, hsn_id, unit)
     SELECT 1, x.name, h.id, x.unit FROM (VALUES ('DEMO Alloy Steel Bars 7228', '7228', 'kg'), ('DEMO Tool Steel Blocks 7224', '7224', 'kg'), ('DEMO Pipes 7306', '7306', 'kg'))
       AS x(name, code, unit) JOIN erp.hsn_code h ON h.code = x.code`,
  );
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
const post = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
const put = (u: DemoUser, url: string, payload: unknown = {}) => t.request({ method: 'PUT', url, cookie: as(u), payload: payload as Record<string, unknown> });
const get = (u: DemoUser, url: string) => t.request({ method: 'GET', url, cookie: as(u) });
const one = async <T = number>(sql: string, args: unknown[] = []): Promise<T> => (await t.pool.query(sql, args)).rows[0]?.v as T;
const hsn = (code: string) => one<number>('SELECT id::int AS v FROM erp.hsn_code WHERE code = $1', [code]);
const item = (name: string) => one<number>('SELECT id::int AS v FROM erp.tally_stock_item WHERE name = $1', [name]);
const gradeId = (code: string) => one<number>('SELECT id::int AS v FROM erp.grade WHERE code = $1', [code]);

function fieldsOf(res: { json(): { fields?: Record<string, string>; error?: string } }): string {
  const j = res.json();
  return [...Object.values(j.fields ?? {}), j.error ?? ''].join(' ');
}

async function round50(extra: Record<string, unknown> = {}) {
  return post(sales, '/products', { grade: 'EN31', shapeCode: 'ROUND', dims: { dia: '50' }, hsnId: await hsn('7228'), millLengths: ['5500', '6000'], ...extra });
}

describe('Permissions — product.view is checked on the server, not only by hiding the menu', () => {
  it('Roles — Without product.view, the product, grade, shape and material reads and the weight preview are refused', async () => {
    const urls = ['/products', '/products/export.xlsx', '/products/choices', '/grades', '/grades/export.xlsx', '/grades/choices', '/shapes', '/materials'];
    for (const url of urls) expect((await get(viewer, url)).statusCode, url).toBe(200);
    await t.pool.query(`DELETE FROM erp.role_permission WHERE permission_key = 'product.view' AND role_id = (SELECT id FROM erp.role WHERE key = 'view_only')`);
    try {
      const fresh = await t.login(viewer);
      for (const url of urls) expect((await t.request({ method: 'GET', url, cookie: fresh })).statusCode, url).toBe(403);
      expect((await t.request({ method: 'POST', url: '/products/weight', cookie: fresh, payload: { shapeCode: 'ROUND', dims: { dia: '50' } } })).statusCode).toBe(403);
    } finally {
      await t.pool.query(`INSERT INTO erp.role_permission (role_id, permission_key) SELECT id, 'product.view' FROM erp.role WHERE key = 'view_only'`);
    }
  });
});

describe('P07 — Materials and their density', () => {
  it('P07 — Steel 7.85, stainless 7.90, aluminium 2.70, brass 8.50, copper 8.96; "Other" has none', async () => {
    const res = await get(viewer, '/materials');
    expect(res.statusCode).toBe(200);
    const d = Object.fromEntries(res.json().materials.map((m: { code: string; density: string | null }) => [m.code, m.density]));
    expect(d).toMatchObject({ TOOL: '7.85', ALLOY: '7.85', CARBON: '7.85', MILD: '7.85', STAINLESS: '7.9', ALUMINIUM: '2.7', BRASS: '8.5', COPPER: '8.96', OTHER: null });
  });

  it('P07 — Only an Owner adds a material (grade.manage); a density as a JSON number is refused', async () => {
    expect((await post(sales, '/materials', { name: 'DEMO Titanium', density: '4.51' })).statusCode).toBe(403);
    const num = await post(owner, '/materials', { name: 'DEMO Titanium', density: 4.51 });
    expect(num.statusCode).toBe(400);
    expect(fieldsOf(num)).toMatch(/must be sent as text/);
    const ok = await post(owner, '/materials', { name: 'DEMO Titanium', density: '4.51' });
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().code).toBe('DEMO_TITANIUM');
  });
});

describe('P03 / P04 — Grades and their spellings', () => {
  it('P03 — Only an Owner adds a grade: Sales and the Accounts head are refused (grade.manage)', async () => {
    for (const u of [sales, head]) expect((await post(u, '/grades', { code: 'EN31', materialCode: 'ALLOY' })).statusCode).toBe(403);
  });

  it('P03 / P04 — An Owner adds EN31 with the alias 535A99, P20 and DEMO 2311 (both DIN 1.2311), D2 and Inconel 718', async () => {
    for (const g of [
      { code: 'EN31', materialCode: 'ALLOY', description: 'DEMO bearing steel', aliases: ['535A99'] },
      { code: 'P20', materialCode: 'TOOL', din: '1.2311' },
      { code: 'DEMO 2311', materialCode: 'TOOL', din: '1.2311', description: 'DEMO mould steel of another mill' },
      { code: 'D2', materialCode: 'TOOL', din: '1.2379' },
      { code: 'Inconel 718', materialCode: 'OTHER' },
    ]) {
      const res = await post(owner, '/grades', g);
      expect(res.statusCode, res.body).toBe(201);
    }
  });

  it('P03 — "EN-31" or "en 31" is the same grade as EN31 and is refused; so is a spelling another grade already has', async () => {
    const res = await post(owner, '/grades', { code: 'EN-31', materialCode: 'ALLOY' });
    expect(res.statusCode).toBe(400);
    expect(fieldsOf(res)).toMatch(/“EN-31” is the same grade as EN31/);
    const alias = await post(owner, '/grades', { code: '535 A 99', materialCode: 'ALLOY' });
    expect(fieldsOf(alias)).toMatch(/same grade as EN31/);
    const taken = await post(owner, `/grades/${await gradeId('P20')}/aliases`, { alias: 'en-31' });
    expect(fieldsOf(taken)).toMatch(/“en-31” is a spelling of EN31/);
  });

  it('P03 — A DIN number not written as 1.2311 is refused in plain words', async () => {
    const res = await post(owner, '/grades', { code: 'H13', materialCode: 'TOOL', din: '12344' });
    expect(fieldsOf(res)).toMatch(/A DIN number is written like 1\.2311/);
  });

  it('P04 — Search finds a grade by any spelling, its DIN number or description', async () => {
    for (const q of ['en 31', 'EN-31', '535-a', '1.2311']) {
      const res = await get(viewer, `/grades?q=${encodeURIComponent(q)}`);
      expect(res.json().total, q).toBeGreaterThan(0);
    }
    const choice = (await get(viewer, '/grades/choices?q=535a')).json().grades;
    expect(choice).toEqual([expect.objectContaining({ code: 'EN31', matchedSpelling: '535A99', density: '7.85' })]);
  });

  it('P04 — An Owner removes an alias; the grade’s own code always stays', async () => {
    const id = await gradeId('D2');
    expect((await post(owner, `/grades/${id}/aliases`, { alias: 'DEMO D-2 cold' })).statusCode).toBe(200);
    expect((await post(sales, `/grades/${id}/aliases/remove`, { alias: 'DEMO D-2 cold' })).statusCode).toBe(403);
    expect((await post(owner, `/grades/${id}/aliases/remove`, { alias: 'D2' })).statusCode).toBe(409);
    expect((await post(owner, `/grades/${id}/aliases/remove`, { alias: 'demo d 2 cold' })).statusCode).toBe(200);
  });

  it('P04 — History: a spelling removed from one grade and added to another shows on each grade only for its own part', async () => {
    const [d2, en31] = [await gradeId('D2'), await gradeId('EN31')];
    expect((await post(owner, `/grades/${d2}/aliases`, { alias: 'DEMO MOVED' })).statusCode).toBe(200);
    expect((await post(owner, `/grades/${d2}/aliases/remove`, { alias: 'DEMO MOVED' })).statusCode).toBe(200);
    expect((await post(owner, `/grades/${en31}/aliases`, { alias: 'DEMO MOVED' })).statusCode).toBe(200);
    const spellingEvents = async (id: number) =>
      ((await get(owner, `/grades/${id}/history`)).json().entries as { tableName: string; recordId: string; action: string }[])
        .filter((e) => e.tableName === 'grade_alias' && e.recordId === 'DEMOMOVED')
        .map((e) => e.action);
    expect(await spellingEvents(d2)).toEqual(['delete', 'insert']);
    expect(await spellingEvents(en31)).toEqual(['insert']);
  });
});

describe('P04 / P05 — Equivalent grades, approved by an Owner on the version reviewed', () => {
  it('P04 — Sales proposes P20 = DEMO 2311: "by DIN"; the grade page suggests same-DIN grades until then', async () => {
    const p20 = await gradeId('P20');
    expect((await get(viewer, `/grades/${p20}`)).json().sameDin).toEqual([expect.objectContaining({ code: 'DEMO 2311' })]);
    expect((await post(stores, '/grade-equivalents', { gradeId: p20, other: 'DEMO 2311' })).statusCode).toBe(403);
    const res = await post(sales, '/grade-equivalents', { gradeId: p20, other: 'demo-2311', note: 'DEMO mill certificate' });
    expect(res.statusCode, res.body).toBe(201);
    const view = (await get(owner, `/grades/${p20}`)).json();
    expect(view.sameDin).toEqual([]);
    expect(view.equivalents[0]).toMatchObject({ other: 'DEMO 2311', basis: 'din', status: 'proposed' });
    expect((await post(sales, '/grade-equivalents', { gradeId: p20, other: 'DEMO 2311' })).json().fields.other).toMatch(/already waiting for an Owner/);
  });

  it('2B2-REVIEW / P04 — Equivalent grades: a grade changed after the Owner opened it, then Approve → refused; Sales cannot approve', async () => {
    const p20 = await gradeId('P20');
    const eq = (await get(owner, `/grades/${p20}`)).json().equivalents[0];
    expect((await post(sales, `/grade-equivalents/${eq.id}/approve`, { version: eq.version })).statusCode).toBe(403);
    const noVersion = await post(owner, `/grade-equivalents/${eq.id}/approve`, {});
    expect(noVersion.statusCode).toBe(409);
    expect(noVersion.json().code).toBe('changed_since_opened');
    expect((await put(owner, `/grades/${await gradeId('DEMO 2311')}`, { materialCode: 'TOOL', din: '1.2311', description: 'DEMO changed after opening' })).statusCode).toBe(200);
    const stale = await post(owner, `/grade-equivalents/${eq.id}/approve`, { version: eq.version });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'This was changed after you opened it — please review again.', code: 'changed_since_opened' });
    const fresh = (await get(owner, `/grades/${p20}`)).json().equivalents[0];
    expect((await post(owner, `/grade-equivalents/${eq.id}/approve`, { version: fresh.version })).statusCode).toBe(200);
    expect((await get(viewer, '/grades?q=P20')).json().grades[0].equivalents).toBe('DEMO 2311');
  });

  it('P05 — Withdrawing an equivalence needs a reason and the version reviewed', async () => {
    const p20 = await gradeId('P20');
    const eq = (await get(owner, `/grades/${p20}`)).json().equivalents[0];
    expect((await post(owner, `/grade-equivalents/${eq.id}/withdraw`, { reason: '', version: eq.version })).statusCode).toBe(400);
    expect((await post(owner, `/grade-equivalents/${eq.id}/withdraw`, { reason: 'DEMO wrong certificate', version: eq.version })).statusCode).toBe(200);
    expect((await get(viewer, `/grades/${p20}`)).json().equivalents[0]).toMatchObject({ status: 'withdrawn', withdrawReason: 'DEMO wrong certificate' });
  });
});

describe('P06 / P08 — The twelve shapes and the weight (worked examples, exact)', () => {
  it('P06 — Fifteen shapes (the three structural sections since Phase 4a1), each with its own size boxes and formula', async () => {
    const shapes = (await get(viewer, '/shapes')).json().shapes;
    expect(shapes.map((s: { code: string }) => s.code)).toEqual(['ROUND', 'FLAT', 'SQUARE', 'HEX', 'PLATE', 'BLOCK', 'RING', 'CIRCLE', 'ROUND_PIPE', 'SEAMLESS_TUBE', 'SQUARE_PIPE', 'RECT_PIPE', 'CHANNEL', 'ANGLE', 'BEAM']);
    expect(shapes.find((s: { code: string }) => s.code === 'RING').dims.map((d: { letter: string }) => d.letter)).toEqual(['OD', 'ID', 'H']);
  });

  const examples: [string, string, Record<string, string>, string | null, string, string][] = [
    ['EN31 Ø50 × 1 m', 'ROUND', { dia: '50' }, null, '15.413', 'π/4 × 50² × 1000 × 7.85 ÷ 1,000,000'],
    ['P20 flat 100 × 50 × 1 m', 'FLAT', { width: '100', thickness: '50' }, null, '39.250', '100 × 50 × 1000 × 7.85 ÷ 1,000,000'],
    ['Hex AF 20 × 1 m', 'HEX', { af: '20' }, null, '2.719', '0.866 × 20² × 1000 × 7.85 ÷ 1,000,000'],
    ['Inconel Ø40 × 1 m at 8.19', 'ROUND', { dia: '40' }, '8.19', '10.292', 'π/4 × 40² × 1000 × 8.19 ÷ 1,000,000'],
    ['Plate T 20, piece 1000 × 2000', 'PLATE', { thickness: '20', width: '1000', length: '2000' }, null, '314.000', '20 × 1000 × 2000 × 7.85 ÷ 1,000,000'],
    ['Block 200 × 100 × 1 m', 'BLOCK', { width: '200', thickness: '100' }, null, '157.000', '200 × 100 × 1000 × 7.85 ÷ 1,000,000'],
    ['Ring OD 200 × ID 100 × H 50', 'RING', { od: '200', id: '100', height: '50' }, null, '9.248', 'π/4 × (200² − 100²) × 50 × 7.85 ÷ 1,000,000'],
    ['Circle Ø300 × 25', 'CIRCLE', { dia: '300', thickness: '25' }, null, '13.872', 'π/4 × 300² × 25 × 7.85 ÷ 1,000,000'],
    ['Round pipe OD 60.3 × 3.91 × 1 m', 'ROUND_PIPE', { od: '60.3', wall: '3.91' }, null, '5.437', 'π × (60.3 − 3.91) × 3.91 × 1000 × 7.85 ÷ 1,000,000'],
    ['Seamless tube OD 50 × 5 × 1 m at 7.90', 'SEAMLESS_TUBE', { od: '50', wall: '5' }, '7.9', '5.584', 'π × (50 − 5) × 5 × 1000 × 7.9 ÷ 1,000,000'],
    ['Square pipe 50 × 3 × 1 m', 'SQUARE_PIPE', { side: '50', wall: '3' }, null, '4.427', '(50² − (50 − 2 × 3)²) × 1000 × 7.85 ÷ 1,000,000'],
    ['Rectangle pipe 80 × 40 × 4 × 1 m', 'RECT_PIPE', { width: '80', height: '40', wall: '4' }, null, '7.034', '(80 × 40 − (80 − 2 × 4) × (40 − 2 × 4)) × 1000 × 7.85 ÷ 1,000,000'],
    ['Channel 100 at a typed 9.56 kg/m (QM-STRUCT)', 'CHANNEL', { height: '100', kgm: '9.56' }, null, '9.560', '9.56 kg per metre × 1000 mm ÷ 1,000'],
  ];
  for (const [name, shapeCode, dims, density, kg, working] of examples) {
    it(`P06 / P08 — ${name} = ${kg} kg (live preview, exact, 3 decimals)`, async () => {
      const res = await post(viewer, '/products/weight', { grade: 'EN31', shapeCode, dims, density: density ?? undefined });
      expect(res.statusCode).toBe(200);
      expect(res.json(), res.body).toMatchObject({ weightKg: kg, working });
    });
  }

  it('P06 — An impossible size is refused in plain words (ring ID ≥ OD, pipe wall ≥ half the OD …)', async () => {
    const ring = await post(viewer, '/products/weight', { grade: 'EN31', shapeCode: 'RING', dims: { od: '100', id: '120', height: '30' } });
    expect(ring.json().problem).toBe('The inner diameter ID must be smaller than the outer diameter OD.');
    const pipe = await post(viewer, '/products/weight', { grade: 'EN31', shapeCode: 'ROUND_PIPE', dims: { od: '60', wall: '30' } });
    expect(pipe.json().problem).toBe('The wall thickness t must be less than half the outer diameter OD.');
    const rect = await post(viewer, '/products/weight', { grade: 'EN31', shapeCode: 'RECT_PIPE', dims: { width: '80', height: '40', wall: '20' } });
    expect(rect.json().problem).toMatch(/less than half the smaller side/);
    const many = await post(viewer, '/products/weight', { grade: 'EN31', shapeCode: 'ROUND', dims: { dia: '50.123' } });
    expect(many.json().problem).toMatch(/at most 2 decimals/);
    const num = await post(viewer, '/products/weight', { grade: 'EN31', shapeCode: 'ROUND', dims: { dia: 50 } });
    expect(num.json().problem).toMatch(/must be sent as text/);
  });

  it('P06 — A block piece of 50 mm weighs 7.850 kg: the preview shows per metre and, with a piece length, per piece', async () => {
    const res = (await post(viewer, '/products/weight', { grade: 'P20', shapeCode: 'BLOCK', dims: { width: '200', thickness: '100', length: '50' } })).json();
    expect(res).toMatchObject({ weightKg: '157.000', per: 'metre', piece: { lengthMm: '50', weightKg: '7.850', working: '200 × 100 × 50 × 7.85 ÷ 1,000,000' } });
    expect((await post(viewer, '/products/weight', { grade: 'P20', shapeCode: 'BLOCK', dims: { width: '200', thickness: '100' } })).json().piece).toBeNull();
  });

  it('RM02 — An Owner sets the minimum usable length per shape, and for plates a minimum width × length; Sales cannot', async () => {
    expect((await put(sales, '/shapes/ROUND/min-usable', { mm: '100' })).statusCode).toBe(403);
    expect((await put(owner, '/shapes/ROUND/min-usable', { mm: '100' })).statusCode).toBe(200);
    expect((await put(owner, '/shapes/PLATE/min-usable', { mm: '0', widthMm: '100' })).statusCode).toBe(400);
    expect(fieldsOf(await put(owner, '/shapes/PLATE/min-usable', { mm: '100' }))).toMatch(/give both, or neither/);
    expect(fieldsOf(await put(owner, '/shapes/ROUND/min-usable', { mm: '100', widthMm: '50' }))).toMatch(/Only plates have a minimum width/);
    expect((await put(owner, '/shapes/PLATE/min-usable', { mm: '100', widthMm: '100' })).statusCode).toBe(200);
    expect((await get(viewer, '/shapes')).json().shapes.find((x: { code: string }) => x.code === 'PLATE')).toMatchObject({ minUsableWidthMm: 100, minUsableMm: 100 });
    expect((await get(viewer, '/shapes')).json().shapes[0].minUsableMm).toBe(100);
  });
});

describe('P02, P06–P14 — Products', () => {
  it('P11 — Stores and View only cannot add a product', async () => {
    for (const u of [stores, viewer]) expect((await post(u, '/products', { grade: 'EN31', shapeCode: 'ROUND', dims: { dia: '50' } })).statusCode).toBe(403);
  });

  it('P02 / P09 / P11 — Sales adds EN31 Round Ø50 (mill lengths 5500, 6000); the Owners get an alert, no approval', async () => {
    const res = await round50();
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().code).toMatch(/^P-\d{5}$/);
    const view = (await get(viewer, `/products/${res.json().id}`)).json().product;
    expect(view).toMatchObject({ label: 'EN31 Round Ø50', weight: '15.413', density: '7.85', millLengths: '5500, 6000', buyUnit: 'kg', isActive: true });
    expect((await ownerAlerts(t)).map((a) => a.message)).toContain(`New product ${res.json().code}: EN31 Round Ø50 — added by DEMO Sales`);
  });

  it('P02 — The same product written another way (EN-31, Ø50.00) is refused, naming the product', async () => {
    const res = await round50({ grade: 'EN-31', dims: { dia: '50.00' } });
    expect(res.statusCode).toBe(400);
    expect(fieldsOf(res)).toMatch(/This product already exists: P-\d{5} EN31 Round Ø50/);
  });

  it('P09 — A bar needs a mill length; a block may have them; a plate, ring or circle has none', async () => {
    expect(fieldsOf(await round50({ dims: { dia: '60' }, millLengths: [] }))).toMatch(/at least one mill length/);
    const ring = await post(sales, '/products', { grade: 'P20', shapeCode: 'RING', dims: { od: '200', id: '100', height: '50' }, hsnId: await hsn('7224'), millLengths: ['3000'] });
    expect(fieldsOf(ring)).toMatch(/kept by the piece: it has no mill length/);
  });

  it('P10 / P06 — P20 Block 200 × 100 (owner, 28 Oct 2026: the grade + W × T, its length per piece) bought in kg, sold by the piece: 157.000 kg per metre', async () => {
    const withLength = await post(sales, '/products', { grade: 'P20', shapeCode: 'BLOCK', dims: { width: '200', thickness: '100', length: '50' }, hsnId: await hsn('7224') });
    expect(fieldsOf(withLength)).toMatch(/A block is one product whatever its length L: that is recorded per piece in stock/);
    const res = await post(sales, '/products', { grade: 'P20', shapeCode: 'BLOCK', dims: { width: '200', thickness: '100' }, hsnId: await hsn('7224'), buyUnit: 'kg', sellUnit: 'pcs' });
    expect(res.statusCode, res.body).toBe(201);
    expect((await get(viewer, `/products/${res.json().id}`)).json().product).toMatchObject({ label: 'P20 Block 200 × 100', weight: '157.000', sellUnit: 'pcs', per: 'length', millLengths: null });
    const withMill = await post(sales, '/products', { grade: 'P20', shapeCode: 'BLOCK', dims: { width: '300', thickness: '150' }, hsnId: await hsn('7224'), millLengths: ['3000'] });
    expect(withMill.statusCode, withMill.body).toBe(201);
  });

  it('CT12 / P06 — A D2 plate is the grade + its thickness, with Nesting (plates only; owner, 28 Oct 2026); Nesting is refused on a round', async () => {
    const plate = await post(sales, '/products', { grade: 'D2', shapeCode: 'PLATE', dims: { thickness: '20' }, hsnId: await hsn('7224'), nesting: true });
    expect(plate.statusCode, plate.body).toBe(201);
    const withWidth = await post(sales, '/products', { grade: 'D2', shapeCode: 'PLATE', dims: { thickness: '25', width: '1000' }, hsnId: await hsn('7224') });
    expect(fieldsOf(withWidth)).toMatch(/recorded per piece in stock/);
    expect(fieldsOf(await round50({ dims: { dia: '65' }, nesting: true }))).toMatch(/Nesting is only for plates \(CT12\)/);
  });

  it('P07 — "Other" needs a density; one equal to the material’s is left empty', async () => {
    const base = { grade: 'Inconel 718', shapeCode: 'ROUND', dims: { dia: '40' }, hsnId: await hsn('7228'), millLengths: ['3000'] };
    expect(fieldsOf(await post(sales, '/products', base))).toMatch(/enter the density/);
    const ok = await post(sales, '/products', { ...base, density: '8.19' });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await get(viewer, `/products/${ok.json().id}`)).json().product).toMatchObject({ weight: '10.292', density: '8.19', ownDensity: '8.19' });
    const same = await round50({ dims: { dia: '70' }, density: '7.850' });
    expect(same.statusCode).toBe(201);
    expect((await get(viewer, `/products/${same.json().id}`)).json().product.ownDensity).toBeNull();
  });

  it('G05 — A product needs a verified HSN code; a size sent as a number is refused', async () => {
    expect(fieldsOf(await round50({ dims: { dia: '80' }, hsnId: await hsn('7226') }))).toMatch(/still provisional/);
    expect(fieldsOf(await round50({ dims: { dia: 80 } }))).toMatch(/must be sent as text/);
  });

  it('P13 — The reorder unit is fixed by the shape (owner, 28 Oct 2026): mm for bars, pipes and blocks; pieces for rings and circles; kg for plates', async () => {
    const shapes = (await get(viewer, '/shapes')).json().shapes as { code: string; reorderUnit: string }[];
    expect(Object.fromEntries(shapes.map((x) => [x.code, x.reorderUnit]))).toMatchObject({ ROUND: 'mm', BLOCK: 'mm', SQUARE_PIPE: 'mm', RING: 'pcs', CIRCLE: 'pcs', PLATE: 'kg' });
    expect(fieldsOf(await round50({ dims: { dia: '90' }, reorderLevel: '300.5' }))).toMatch(/A reorder level in mm is a whole number/);
    const bar = await round50({ dims: { dia: '90' }, reorderLevel: '30000' });
    expect(bar.statusCode, bar.body).toBe(201);
    expect((await get(viewer, `/products/${bar.json().id}`)).json().product).toMatchObject({ reorderBasis: 'mm', reorderLevel: '30000' });
    expect(fieldsOf(await round50({ dims: { dia: '95' }, reorderBasis: 'kg', reorderLevel: '500' }))).toMatch(/The reorder level of a round bar is in mm/);
    const plate = await post(sales, '/products', { grade: 'D2', shapeCode: 'PLATE', dims: { thickness: '30' }, hsnId: await hsn('7224'), reorderLevel: '500.125' });
    expect(plate.statusCode, plate.body).toBe(201);
    expect((await get(viewer, `/products/${plate.json().id}`)).json().product).toMatchObject({ reorderBasis: 'kg', reorderLevel: '500.125' });
    const circle = { grade: 'D2', shapeCode: 'CIRCLE', dims: { dia: '300', thickness: '25' }, hsnId: await hsn('7224') };
    expect(fieldsOf(await post(sales, '/products', { ...circle, reorderLevel: '4.5' }))).toMatch(/A reorder level in pieces is a whole number/);
    const ok = await post(sales, '/products', { ...circle, reorderLevel: '4' });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await get(viewer, `/products/${ok.json().id}`)).json().product).toMatchObject({ reorderBasis: 'pcs', reorderLevel: '4' });
  });

  it('P13 — Removing a product’s reorder level (an empty level) clears it, unit and level', async () => {
    const id = await one<number>(`SELECT id::int AS v FROM erp.product WHERE erp.product_label(id) = 'D2 Plate 30 thick'`);
    const res = await put(sales, `/products/${id}`, { hsnId: await hsn('7224'), reorderLevel: '' });
    expect(res.json().changed).toEqual(['reorder level']);
    expect((await get(viewer, `/products/${id}`)).json().product).toMatchObject({ reorderBasis: null, reorderLevel: null });
  });

  it('P14 — Linking a Tally stock item with another HSN is refused; the matching one links', async () => {
    const wrong = await round50({ dims: { dia: '100' }, stockItemId: await item('DEMO Tool Steel Blocks 7224') });
    expect(fieldsOf(wrong)).toMatch(/has HSN 7224; this product has HSN 7228/);
    const ok = await round50({ dims: { dia: '100' }, stockItemId: await item('DEMO Alloy Steel Bars 7228') });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await get(viewer, `/products/${ok.json().id}`)).json().product.stockItem).toBe('DEMO Alloy Steel Bars 7228');
  });

  it('P14 / P11 — A change keeps the link matching (HSN and stock item together), and alerts the Owners', async () => {
    const id = await one<number>(`SELECT id::int AS v FROM erp.product WHERE erp.product_label(id) = 'EN31 Round Ø100'`);
    const body = { hsnId: await hsn('7224'), millLengths: ['5500'], stockItemId: await item('DEMO Alloy Steel Bars 7228') };
    expect(fieldsOf(await put(sales, `/products/${id}`, body))).toMatch(/has HSN 7228; this product has HSN 7224/);
    const ok = await put(sales, `/products/${id}`, { ...body, stockItemId: await item('DEMO Tool Steel Blocks 7224') });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().changed).toEqual(['HSN', 'mill lengths', 'Tally stock item']);
    expect((await ownerAlerts(t)).map((a) => a.message)).toContain(`Product ${(await get(viewer, `/products/${id}`)).json().product.code} EN31 Round Ø100 changed by DEMO Sales: HSN, mill lengths, Tally stock item`);
    expect((await put(stores, `/products/${id}`, body)).statusCode).toBe(403);
  });

  it('P11 / P13 — Saving a product unchanged alerts nobody (30000 mm is 30000.000 mm); a real change names what changed', async () => {
    const id = await one<number>(`SELECT id::int AS v FROM erp.product WHERE erp.product_label(id) = 'EN31 Round Ø50'`);
    const body = { hsnId: await hsn('7228'), millLengths: ['5500', '6000'], reorderLevel: '30000' };
    expect((await put(sales, `/products/${id}`, body)).json().changed).toEqual(['reorder level']);
    expect((await put(sales, `/products/${id}`, body)).json().changed).toEqual([]);
  });

  it('P02 — A product’s grade, shape and size never change: an edit cannot move it', async () => {
    const id = await one<number>(`SELECT id::int AS v FROM erp.product WHERE erp.product_label(id) = 'EN31 Round Ø70'`);
    const res = await put(sales, `/products/${id}`, { grade: 'P20', shapeCode: 'SQUARE', dims: { side: '10' }, hsnId: await hsn('7228'), millLengths: ['6000'] });
    expect(res.statusCode).toBe(200);
    expect((await get(viewer, `/products/${id}`)).json().product.label).toBe('EN31 Round Ø70');
  });

  it('P12 — An inactive product (reason required) is hidden from the pickers', async () => {
    const id = await one<number>(`SELECT id::int AS v FROM erp.product WHERE erp.product_label(id) = 'EN31 Round Ø70'`);
    expect((await post(sales, `/products/${id}/deactivate`, { reason: '' })).statusCode).toBe(400);
    expect((await post(sales, `/products/${id}/deactivate`, { reason: 'DEMO no longer stocked' })).statusCode).toBe(200);
    const choices = (await get(viewer, '/products/choices?q=EN31')).json().products.map((p: { label: string }) => p.label);
    expect(choices).toContain('EN31 Round Ø50');
    expect(choices).not.toContain('EN31 Round Ø70');
  });

  it('P04 — Products are found by any spelling of their grade', async () => {
    const res = (await get(viewer, '/products?q=535A99')).json();
    expect(res.total).toBeGreaterThan(0);
    expect(res.products.every((p: { grade: string }) => p.grade === 'EN31')).toBe(true);
  });

  it('History — A product’s History shows its mill lengths and Tally link in words', async () => {
    const id = await one<number>(`SELECT id::int AS v FROM erp.product WHERE erp.product_label(id) = 'EN31 Round Ø100'`);
    const entries = (await get(owner, `/products/${id}/history`)).json().entries as { recordLabel: string; changes: Record<string, { new?: string; old?: string }> }[];
    expect(entries.map((e) => e.recordLabel)).toEqual(expect.arrayContaining([expect.stringMatching(/^Product P-\d{5} EN31 Round Ø100$/), expect.stringMatching(/^Mill length of P-\d{5} EN31 Round Ø100$/), expect.stringMatching(/^Tally stock item of P-\d{5}/)]));
    expect(JSON.stringify(entries)).toContain('DEMO Tool Steel Blocks 7224');
  });
});

describe('C16 — Import grades and products (Check, then Import; Undo)', () => {
  async function xlsx(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(sheet);
    ws.addRow(headers);
    for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  }
  async function checkThenImport(u: DemoUser, kind: string, fileName: string, fileBase64: string) {
    const check = await post(u, `/imports/${kind}/check`, { fileName, fileBase64 });
    expect(check.statusCode, check.body).toBe(200);
    const commit = check.json().counts.ready > 0 ? await post(u, `/imports/${kind}/commit`, { fileName, fileBase64, checkToken: check.json().checkToken }) : null;
    return { checked: check.json(), commit };
  }
  const GRADE = ['Grade code', 'Material', 'DIN number', 'Other spellings (aliases)', 'Description'];
  const PRODUCT = ['Grade', 'Shape', 'Diameter D (mm)', 'Width W (mm)', 'Thickness T (mm)', 'Outer diameter OD (mm)', 'Inner diameter ID (mm)', 'Height H (mm)', 'Wall thickness t (mm)', 'HSN code', 'Mill lengths mm (first = default)', 'Tally stock item'];

  it('C16 — Grades are imported only by an Owner (grade.manage), even by someone with master.import', async () => {
    expect((await get(head, '/imports/grades/template.xlsx')).statusCode).toBe(403);
    expect((await get(owner, '/imports/grades/template.xlsx')).statusCode).toBe(200);
  });

  it('C16 / P03 — Grades file: a spelling of another grade, a spelling twice in the file and a bad DIN are problem rows; the rest import', async () => {
    const file = await xlsx('Grades', GRADE, [
      { 'Grade code': 'DEMO H13', Material: 'Tool steel', 'DIN number': '1.2344', 'Other spellings (aliases)': 'DEMO H-13 ESR' },
      { 'Grade code': 'DEMO H 13 ESR', Material: 'Tool', 'DIN number': '1.2344' },
      { 'Grade code': 'en-31', Material: 'Alloy steel' },
      { 'Grade code': '535A-99', Material: 'Alloy steel' },
      { 'Grade code': 'DEMO OHNS', Material: 'Tool steel', 'DIN number': '12510' },
      { 'Grade code': 'DEMO SS 304', Material: 'Stainless steel', 'Other spellings (aliases)': 'DEMO 304; DEMO SS-304L' },
    ]);
    const { checked, commit } = await checkThenImport(owner, 'grades', 'demo-grades.xlsx', file);
    const by = (n: number) => checked.rows.find((r: { rowNumber: number }) => r.rowNumber === n);
    expect(by(3)).toMatchObject({ status: 'problem', reasons: [expect.stringMatching(/Same grade as row 2/)] });
    expect(by(4)).toMatchObject({ status: 'exists' });
    expect(by(5).reasons.join(' ')).toMatch(/same grade as EN31/);
    expect(by(6).reasons.join(' ')).toMatch(/written like 1\.2311/);
    expect(checked.counts).toMatchObject({ ready: 2, problem: 3, exists: 1 });
    expect(commit!.statusCode, commit!.body).toBe(201);
    expect((await get(viewer, '/grades/choices?q=demo-304')).json().grades[0].code).toBe('DEMO SS 304');
  });

  it('C16 / P02 / P06 / P14 — Products file: an impossible ring, the same product twice, an existing one by alias and a wrong-HSN stock item are not imported', async () => {
    const file = await xlsx('Products', PRODUCT, [
      { Grade: 'DEMO H13', Shape: 'Round bar', 'Diameter D (mm)': '80', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000; 3000', 'Tally stock item': 'demo alloy steel bars 7228' },
      { Grade: 'DEMO H13', Shape: 'Ring', 'Outer diameter OD (mm)': '100', 'Inner diameter ID (mm)': '120', 'Height H (mm)': '30', 'HSN code': '7224' },
      { Grade: 'DEMO-H13', Shape: 'ROUND', 'Diameter D (mm)': '80.00', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
      { Grade: '535A99', Shape: 'Round', 'Diameter D (mm)': '50', 'HSN code': '7228', 'Mill lengths mm (first = default)': '5500' },
      { Grade: 'DEMO H13', Shape: 'Round pipe', 'Outer diameter OD (mm)': '60.3', 'Wall thickness t (mm)': '3.91', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000', 'Tally stock item': 'DEMO Pipes 7306' },
      { Grade: 'DEMO SS 304', Shape: 'Seamless tube', 'Outer diameter OD (mm)': '50', 'Wall thickness t (mm)': '5', 'HSN code': '7306', 'Mill lengths mm (first = default)': '6000', 'Tally stock item': 'DEMO Pipes 7306' },
      { Grade: 'DEMO H13', Shape: 'Circle (disc)', 'Diameter D (mm)': '300', 'Thickness T (mm)': '25', 'HSN code': '7224' },
    ]);
    const { checked, commit } = await checkThenImport(head, 'products', 'demo-products.xlsx', file);
    const by = (n: number) => checked.rows.find((r: { rowNumber: number }) => r.rowNumber === n);
    expect(by(3).reasons).toEqual(['The inner diameter ID must be smaller than the outer diameter OD.']);
    expect(by(4).reasons.join(' ')).toMatch(/Same product as row 2/);
    expect(by(5)).toMatchObject({ status: 'exists', note: expect.stringMatching(/Already in the ERP as P-\d{5} EN31 Round Ø50/) });
    expect(by(6).reasons.join(' ')).toMatch(/has HSN 7306; this product has HSN 7228/);
    expect(checked.counts).toMatchObject({ ready: 3, problem: 3, exists: 1 });
    expect(commit!.statusCode, commit!.body).toBe(201);
    const tube = (await get(viewer, '/products?q=DEMO SS 304')).json().products[0];
    expect(tube).toMatchObject({ label: 'DEMO SS 304 Seamless tube OD 50 × 5 wall', weight: '5.584', stockItem: 'DEMO Pipes 7306' });
  });

  it('C16 — An Owner undoes the products import (on the version reviewed); the grades import is then free to undo', async () => {
    const batches = (await get(owner, '/import-batches')).json().batches as { id: number; kind: string; version: string; inUse: string | null }[];
    const products = batches.find((b) => b.kind === 'product')!;
    const grades = batches.find((b) => b.kind === 'grade')!;
    expect(grades.inUse).toBe('one of its records is already used (product)');
    const undo = await post(owner, `/import-batches/${products.id}/undo`, { reason: 'DEMO wrong file', version: products.version });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json().removed.products).toBe(3);
    const again = (await get(owner, '/import-batches')).json().batches.find((b: { id: number }) => b.id === grades.id);
    expect(again.inUse).toBeNull();
    const g = await post(owner, `/import-batches/${grades.id}/undo`, { reason: 'DEMO wrong file', version: again.version });
    expect(g.json().removed.grades).toBe(2);
  });
});
