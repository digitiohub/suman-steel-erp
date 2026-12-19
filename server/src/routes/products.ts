// Grades and products (Phase 2b2): materials and their densities (P07), grades
// with their spellings and DIN numbers (P03, P04), equivalent grades approved
// by an Owner (P04, P05), the twelve shapes and the minimum usable length
// (P06, RM02), and products — grade + shape + size — with their weight, units,
// mill lengths, reorder level, Nesting tick and Tally stock item (P02,
// P06–P14, CT12).
//
// Seeing grades, shapes, materials and products needs product.view (every role
// has it today; an Owner may take it away on "What each role may do", and the
// server then refuses the reads too — review, Codex). Changes:
//   grade.manage      Owners (proposed, Q-2b2-1) — grades, spellings, materials; approve or withdraw equivalents
//   product.create    Owners, Accounts head, Accounts, Sales, Purchase — add a product; propose equivalent grades
//   product.edit      the same roles — change a product (density, HSN, units, mill lengths, reorder level, Tally link)
//   company.settings  Owners — the minimum usable length of each shape (RM02)
// Nothing here is ever deleted: grades and products are deactivated with a
// reason; an equivalence is rejected or withdrawn, and stays on record.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import {
  checkAlias,
  checkGrade,
  checkMaterial,
  checkProduct,
  DIM_KEYS,
  DIM_LABELS,
  DIM_LETTERS,
  dimUnit,
  gradeKey,
  loadProductLookups,
  materialCodeOf,
  parseDensity,
  parseDim,
  parseMm,
  sameDecimal,
  sizeKey,
  sizeProblems,
  TRADE_UNITS,
  workingText,
  type DimKey,
  type Product,
  type ProductLookups,
} from '../products/rules.js';
import { insertAlias, insertGrade, insertProduct, productHistory, setMillLengths, setStockItem } from '../products/store.js';
import { UNITS } from '../tax/rules.js';
import { requireReviewed } from '../review.js';
import { may } from './customers.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 } } };
const decisionBody = { type: 'object', properties: { note: { type: 'string', maxLength: 300 }, version: { type: 'string', maxLength: 100 } } };
const withdrawBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 300 }, version: { type: 'string', maxLength: 100 } } };
const listQuery = {
  type: 'object',
  properties: { q: { type: 'string', maxLength: 100 }, page: { type: 'integer', minimum: 1, maximum: 100000 }, pageSize: { type: 'integer', minimum: 5, maximum: 200 } },
  additionalProperties: true,
};

function needReason(reason: unknown, what: string): string {
  const r = clean(reason);
  if (!r) throw new FieldsError({ reason: `Give a reason for ${what}.` });
  return r;
}

/** "7.850" → "7.85": a density or size as people write it (text only, never a number). */
const trimZeros = (s: string | null) => (s === null ? null : s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/** The shapes for the screens: each size box with its label and letter. */
function shapeList(l: ProductLookups) {
  return [...l.shapes.values()].map((s) => ({
    code: s.code,
    name: s.name,
    formula: s.formula,
    per: s.per,
    nestingAllowed: s.nestingAllowed,
    minUsableMm: s.minUsableMm,
    minUsableWidthMm: s.minUsableWidthMm,
    millLengths: s.millLengths,
    reorderUnit: s.reorderUnit,
    dims: (s.dims as DimKey[]).map((k) => ({ key: k, label: DIM_LABELS[k], letter: DIM_LETTERS[k], unit: dimUnit(k) })),
    pieceDims: (s.pieceDims as DimKey[]).map((k) => ({ key: k, label: DIM_LABELS[k], letter: DIM_LETTERS[k], unit: dimUnit(k) })),
  }));
}

export function registerProductRoutes(app: FastifyInstance): void {
  // ---------- materials (P07) ----------

  app.get('/materials', { config: { permission: 'product.view' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT m.code, m.name, m.default_density::text AS density, (SELECT count(*)::int FROM erp.grade g WHERE g.material_code = m.code) AS grades
         FROM erp.material m ORDER BY m.default_density IS NULL, m.name`,
    );
    return { materials: rows.map((m) => ({ ...m, density: trimZeros(m.density) })), may: { manage: may(request, 'grade.manage') } };
  });

  app.post<{ Body: { name?: unknown; density?: unknown } }>('/materials', { config: { permission: 'grade.manage' }, schema: { body: anyObject } }, async (request, reply) => {
    const { errors, value } = checkMaterial(request.body);
    if (!value) throw new FieldsError(errors);
    const code = materialCodeOf(value.name);
    const clash = await app.db.query<{ name: string }>('SELECT name FROM erp.material WHERE code = $1 OR lower(name) = lower($2)', [code, value.name]);
    if (clash.rows[0]) throw new FieldsError({ name: `The material “${clash.rows[0].name}” is already in the list.` });
    await withActor(app.db, actorOf(request), (db) =>
      db.query('INSERT INTO erp.material (code, name, default_density, created_by) VALUES ($1, $2, $3::numeric, $4)', [code, value.name, value.density, request.user!.id]),
    ).catch(rethrowDb);
    return reply.code(201).send({ code });
  });

  app.put<{ Params: { code: string }; Body: { name?: unknown; density?: unknown } }>(
    '/materials/:code',
    { config: { permission: 'grade.manage' }, schema: { params: { type: 'object', properties: { code: { type: 'string', maxLength: 20 } } }, body: anyObject } },
    async (request) => {
      const { errors, value } = checkMaterial(request.body);
      if (!value) throw new FieldsError(errors);
      const cur = await app.db.query<{ density: string | null; grades: number }>(
        'SELECT default_density::text AS density, (SELECT count(*)::int FROM erp.grade g WHERE g.material_code = m.code) AS grades FROM erp.material m WHERE code = $1',
        [request.params.code],
      );
      const c = cur.rows[0];
      if (!c) throw new FlowError(404, 'No such material.');
      if (c.grades > 0 && (c.density ?? '') !== (value.density ?? '')) throw new FieldsError({ density: 'Grades use this material: its density stays as it is (P07).' });
      const clash = await app.db.query<{ name: string }>('SELECT name FROM erp.material WHERE lower(name) = lower($1) AND code <> $2', [value.name, request.params.code]);
      if (clash.rows[0]) throw new FieldsError({ name: `The material “${clash.rows[0].name}” is already in the list.` });
      await withActor(app.db, actorOf(request), (db) =>
        db.query('UPDATE erp.material SET name = $2, default_density = $3::numeric WHERE code = $1', [request.params.code, value.name, value.density]),
      ).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- shapes (P06) and the minimum usable size (RM02) ----------

  app.get('/shapes', { config: { permission: 'product.view' } }, async (request) => {
    const l = await loadProductLookups(app.db);
    return { shapes: shapeList(l), units: { trade: TRADE_UNITS, stock: UNITS }, may: { settings: may(request, 'company.settings') } };
  });

  /** A whole number of mm from 1 to 20000, as text, or null for "not set". */
  function minMm(v: unknown, field: string, label: string): string | null {
    if (typeof v === 'number') throw new FieldsError({ [field]: `Send the ${label} as text.` });
    const t = clean(v);
    if (!t) return null;
    if (!/^\d{1,5}$/.test(t) || Number(t) < 1 || Number(t) > 20000) throw new FieldsError({ [field]: `The ${label}: a whole number of mm from 1 to 20000, for example 100.` });
    return t;
  }

  // RM02: one minimum length per shape; for plates a minimum width × length (owner, 28 Oct 2026). Owners only, logged.
  app.put<{ Params: { code: string }; Body: { mm?: unknown; widthMm?: unknown } }>(
    '/shapes/:code/min-usable',
    { config: { permission: 'company.settings' }, schema: { params: { type: 'object', properties: { code: { type: 'string', maxLength: 20 } } }, body: anyObject } },
    async (request) => {
      const isPlate = request.params.code === 'PLATE';
      const mm = minMm(request.body.mm, 'mm', isPlate ? 'minimum length' : 'minimum usable length');
      const width = minMm(request.body.widthMm, 'widthMm', 'minimum width');
      if (width !== null && !isPlate) throw new FieldsError({ widthMm: 'Only plates have a minimum width (RM02).' });
      if (isPlate && (width === null) !== (mm === null)) throw new FieldsError({ widthMm: 'A plate’s minimum usable size is a width × a length: give both, or neither.' });
      await withActor(app.db, actorOf(request), async (db) => {
        const r = await db.query('UPDATE erp.shape SET min_usable_mm = $2::int, min_usable_width_mm = $3::int WHERE code = $1', [request.params.code, mm, width]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such shape.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.get('/shapes/history', { config: { permission: 'activity.log.view' } }, async () => {
    const { rows } = await app.db.query<{ code: string }>('SELECT code FROM erp.shape');
    const all = (await Promise.all(rows.map((r) => productHistory(app.db, 'shape', r.code)))).flat();
    return { entries: all.sort((a, b) => Number(b.id) - Number(a.id)) };
  });

  // ---------- grades (P03, P04) ----------

  const GRADE_COLUMNS = `g.id::int AS id, g.code, g.material_code AS "materialCode", m.name AS material, m.default_density::text AS density,
         g.din_number AS din, g.description, g.is_active AS "isActive", g.status_reason AS "statusReason",
         (SELECT string_agg(a.alias, ', ' ORDER BY a.alias) FROM erp.grade_alias a WHERE a.grade_id = g.id AND NOT a.is_code) AS aliases,
         (SELECT count(*)::int FROM erp.product p WHERE p.grade_id = g.id) AS products,
         (SELECT string_agg(o.code, ', ' ORDER BY o.code) FROM erp.grade_equivalent e JOIN erp.grade o ON o.id = CASE WHEN e.grade_a = g.id THEN e.grade_b ELSE e.grade_a END
           WHERE e.status = 'approved' AND g.id IN (e.grade_a, e.grade_b)) AS equivalents,
         EXISTS (SELECT 1 FROM erp.grade_equivalent e WHERE e.status = 'proposed' AND g.id IN (e.grade_a, e.grade_b)) AS "equivalentWaiting"`;

  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; material?: string; status?: string; page?: number; pageSize?: number } }>(
      all ? '/grades/export.xlsx' : '/grades',
      { config: { permission: 'product.view' }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const status = ['active', 'inactive', 'waiting'].includes(request.query.status ?? '') ? request.query.status! : null;
        const where = `($1 = '' OR ($3 <> '' AND EXISTS (SELECT 1 FROM erp.grade_alias a WHERE a.grade_id = g.id AND position($3 IN a.alias_key) > 0))
                         OR g.din_number LIKE $2 OR g.description ILIKE $2 OR m.name ILIKE $2)
                       AND ($4::text IS NULL OR g.material_code = $4)
                       AND ($5::text IS NULL OR ($5 = 'active' AND g.is_active) OR ($5 = 'inactive' AND NOT g.is_active)
                            OR ($5 = 'waiting' AND EXISTS (SELECT 1 FROM erp.grade_equivalent e WHERE e.status = 'proposed' AND g.id IN (e.grade_a, e.grade_b))))`;
        const args = [q, likePattern(q), gradeKey(q), clean(request.query.material) || null, status];
        const [list, total] = await Promise.all([
          app.db.query(`SELECT ${GRADE_COLUMNS} FROM erp.grade g JOIN erp.material m ON m.code = g.material_code WHERE ${where} ORDER BY upper(g.code) LIMIT $6 OFFSET $7`, [
            ...args,
            all ? null : pageSize,
            all ? 0 : (page - 1) * pageSize,
          ]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.grade g JOIN erp.material m ON m.code = g.material_code WHERE ${where}`, args),
        ]);
        const rows = list.rows.map((r) => ({ ...r, density: trimZeros(r.density) }));
        if (all) {
          return sendWorkbook(reply, 'grades.xlsx', 'Grades', [['Grade', 'code'], ['Material', 'material'], ['Density g/cm³', 'density'], ['DIN number', 'din'], ['Other spellings', 'aliases'], ['Description', 'description'], ['Equivalent grades', 'equivalents'], ['Products', 'products'], ['Active', 'isActive'], ['Reason', 'statusReason']], rows);
        }
        return { grades: rows, total: total.rows[0]!.n, page, pageSize, may: { manage: may(request, 'grade.manage'), import: may(request, 'master.import') && may(request, 'grade.manage') } };
      },
    );
  }

  // The active grades a product form may pick, found by any spelling, DIN number or description.
  app.get<{ Querystring: { q?: string } }>(
    '/grades/choices',
    { config: { permission: 'product.view' }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 } } } } },
    async (request) => {
      const q = clean(request.query.q);
      const { rows } = await app.db.query(
        `SELECT g.id::int AS id, g.code, m.name AS material, m.default_density::text AS density, g.din_number AS din, g.description,
                (SELECT a.alias FROM erp.grade_alias a WHERE a.grade_id = g.id AND NOT a.is_code AND $3 <> '' AND position($3 IN a.alias_key) > 0 ORDER BY a.alias LIMIT 1) AS "matchedSpelling"
           FROM erp.grade g JOIN erp.material m ON m.code = g.material_code
          WHERE g.is_active AND ($1 = '' OR ($3 <> '' AND EXISTS (SELECT 1 FROM erp.grade_alias a WHERE a.grade_id = g.id AND position($3 IN a.alias_key) > 0))
                OR g.din_number LIKE $2 OR g.description ILIKE $2)
          ORDER BY upper(g.code) LIMIT 50`,
        [q, likePattern(q), gradeKey(q)],
      );
      return { grades: rows.map((r) => ({ ...r, density: trimZeros(r.density) })) };
    },
  );

  async function gradeBody(gradeId: number, request: FastifyRequest) {
    const g = await app.db.query(`SELECT ${GRADE_COLUMNS}, g.created_at AS "createdAt", cu.full_name AS "createdBy", g.import_batch_id::int AS "importBatchId"
                                    FROM erp.grade g JOIN erp.material m ON m.code = g.material_code LEFT JOIN erp.app_user cu ON cu.id = g.created_by WHERE g.id = $1`, [gradeId]);
    if (!g.rows[0]) throw new FlowError(404, 'No such grade.');
    const [spellings, equivalents, sameDin] = await Promise.all([
      app.db.query(`SELECT alias, alias_key AS key, is_code AS "isCode" FROM erp.grade_alias WHERE grade_id = $1 ORDER BY is_code DESC, alias`, [gradeId]),
      app.db.query(
        `SELECT e.id::int AS id, o.id::int AS "otherId", o.code AS other, o.din_number AS "otherDin", e.basis, e.status, e.note,
                pu.full_name AS "proposedBy", e.proposed_at AS "proposedAt", du.full_name AS "decidedBy", e.decided_at AS "decidedAt", e.decision_note AS "decisionNote",
                wu.full_name AS "withdrawnBy", e.withdrawn_at AS "withdrawnAt", e.withdraw_reason AS "withdrawReason",
                e.proposed_by = $2 AS "mine", erp.review_version('grade_equivalent', e.id) AS version
           FROM erp.grade_equivalent e JOIN erp.grade o ON o.id = CASE WHEN e.grade_a = $1 THEN e.grade_b ELSE e.grade_a END
           LEFT JOIN erp.app_user pu ON pu.id = e.proposed_by LEFT JOIN erp.app_user du ON du.id = e.decided_by LEFT JOIN erp.app_user wu ON wu.id = e.withdrawn_by
          WHERE $1 IN (e.grade_a, e.grade_b)
          ORDER BY e.status = 'proposed' DESC, e.status = 'approved' DESC, e.id DESC`,
        [gradeId, request.user!.id],
      ),
      // P04: the grades with the same DIN number, not yet proposed or approved as equivalents.
      app.db.query(
        `SELECT o.id::int AS id, o.code FROM erp.grade g JOIN erp.grade o ON o.din_number = g.din_number AND o.id <> g.id AND o.is_active
          WHERE g.id = $1 AND NOT EXISTS (SELECT 1 FROM erp.grade_equivalent e WHERE e.grade_a = least(g.id, o.id) AND e.grade_b = greatest(g.id, o.id) AND e.status IN ('proposed', 'approved'))
          ORDER BY o.code`,
        [gradeId],
      ),
    ]);
    return {
      grade: { ...g.rows[0], density: trimZeros(g.rows[0].density) },
      spellings: spellings.rows,
      equivalents: equivalents.rows,
      sameDin: sameDin.rows,
      may: { manage: may(request, 'grade.manage'), propose: may(request, 'product.create'), history: may(request, 'activity.log.view'), isOwner: request.user!.isOwner },
    };
  }

  app.get<{ Params: { id: number } }>('/grades/:id', { config: { permission: 'product.view' }, schema: { params: idParams } }, async (request) => gradeBody(request.params.id, request));

  app.get<{ Params: { id: number } }>('/grades/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await productHistory(app.db, 'grade', String(request.params.id)),
  }));

  /** A spelling (the code or an alias) another grade already has, in words. */
  function spellingClash(key: string, l: ProductLookups, field: string, written: string): FieldErrors | null {
    const g = l.gradeBySpelling.get(key);
    if (!g) return null;
    return { [field]: g.code.toUpperCase() === written.toUpperCase() ? `${g.code} is already in the ERP.` : `“${written}” is the same grade as ${g.code} (it is one of its spellings; P03).` };
  }

  // Only an Owner adds grades (P03; grade.manage).
  app.post<{ Body: Record<string, unknown> }>('/grades', { config: { permission: 'grade.manage' }, schema: { body: anyObject } }, async (request, reply) => {
    const l = await loadProductLookups(app.db);
    const { errors, value } = checkGrade(request.body, l);
    if (!value) throw new FieldsError(errors);
    const clash = spellingClash(gradeKey(value.code), l, 'code', value.code);
    if (clash) throw new FieldsError(clash);
    for (const a of value.aliases) {
      const c = spellingClash(a.key, l, 'aliases', a.alias);
      if (c) throw new FieldsError(c);
    }
    const newId = await withActor(app.db, actorOf(request), (db) => insertGrade(db, value, { userId: request.user!.id })).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/grades/:id', { config: { permission: 'grade.manage' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const l = await loadProductLookups(app.db);
    const cur = l.grades.get(request.params.id);
    if (!cur) throw new FlowError(404, 'No such grade.');
    // The code never changes; the form sends the rest.
    const { errors, value } = checkGrade({ ...request.body, code: cur.code, aliases: [] }, l);
    if (!value) throw new FieldsError(errors);
    if (value.materialCode !== cur.materialCode) {
      const used = await app.db.query<{ n: number }>('SELECT count(*)::int AS n FROM erp.product WHERE grade_id = $1', [cur.id]);
      if (used.rows[0]!.n > 0) throw new FieldsError({ materialCode: `${used.rows[0]!.n} products use this grade: its material (and so their density) stays as it is (P07).` });
    }
    await withActor(app.db, actorOf(request), (db) =>
      db.query('UPDATE erp.grade SET material_code = $2, din_number = $3, description = $4 WHERE id = $1', [cur.id, value.materialCode, value.din, value.description]),
    ).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { alias?: unknown } }>('/grades/:id/aliases', { config: { permission: 'grade.manage' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const l = await loadProductLookups(app.db);
    const g = l.grades.get(request.params.id);
    if (!g) throw new FlowError(404, 'No such grade.');
    const alias = clean(request.body.alias);
    if (!alias) throw new FieldsError({ alias: 'Type the other spelling, for example EN-31.' });
    const p = checkAlias(alias, gradeKey(g.code));
    if (p) throw new FieldsError({ alias: p });
    const key = gradeKey(alias);
    const other = l.gradeBySpelling.get(key);
    if (other) throw new FieldsError({ alias: other.id === g.id ? `“${alias}” already finds ${g.code}.` : `“${alias}” is a spelling of ${other.code}: a spelling belongs to one grade only (P03).` });
    await withActor(app.db, actorOf(request), (db) => insertAlias(db, g.id, { alias, key }, { userId: request.user!.id })).catch(rethrowDb);
    return { ok: true };
  });

  // POST, not DELETE: the screens send every change as POST or PUT. A spelling is a word, not a master: removing it is logged.
  app.post<{ Params: { id: number }; Body: { alias?: unknown } }>('/grades/:id/aliases/remove', { config: { permission: 'grade.manage' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const key = gradeKey(request.body.alias);
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query('DELETE FROM erp.grade_alias WHERE grade_id = $1 AND alias_key = $2 AND NOT is_code', [request.params.id, key]);
      if (r.rowCount === 0) throw new FlowError(409, 'This spelling is not an alias of this grade (a grade’s own code always stays).');
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { reason: string } }>('/grades/:id/deactivate', { config: { permission: 'grade.manage' }, schema: { params: idParams, body: reasonBody } }, async (request) => {
    const reason = needReason(request.body.reason, 'deactivating it');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const r = await db.query('UPDATE erp.grade SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
      if (r.rowCount === 0) throw new FlowError(409, 'This grade is already deactivated, or does not exist.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number } }>('/grades/:id/activate', { config: { permission: 'grade.manage' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query('UPDATE erp.grade SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active', [request.params.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'This grade is already active, or does not exist.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- equivalent grades (P04, P05) ----------

  // Proposed by anyone who adds products: by DIN number (both grades carry it) or as a chosen pair.
  app.post<{ Body: { gradeId?: unknown; other?: unknown; otherId?: unknown; note?: unknown } }>(
    '/grade-equivalents',
    { config: { permission: 'product.create' }, schema: { body: anyObject } },
    async (request, reply) => {
      const l = await loadProductLookups(app.db);
      const a = Number.isSafeInteger(request.body.gradeId) ? l.grades.get(request.body.gradeId as number) : undefined;
      if (!a) throw new FieldsError({ other: 'Open the grade first.' });
      const written = clean(request.body.other);
      const b = Number.isSafeInteger(request.body.otherId) ? l.grades.get(request.body.otherId as number) : written ? l.gradeBySpelling.get(gradeKey(written)) : undefined;
      if (!b) throw new FieldsError({ other: written ? `There is no grade “${written}” in the ERP.` : 'Choose the equivalent grade.' });
      if (b.id === a.id) throw new FieldsError({ other: `“${written || b.code}” is ${a.code} itself.` });
      if (!a.isActive || !b.isActive) throw new FieldsError({ other: 'Both grades must be active.' });
      const note = clean(request.body.note) || null;
      if (note && note.length > 300) throw new FieldsError({ note: 'The note is too long (300 characters at most).' });
      const live = await app.db.query<{ status: string }>(
        `SELECT status FROM erp.grade_equivalent WHERE grade_a = least($1::bigint, $2::bigint) AND grade_b = greatest($1::bigint, $2::bigint) AND status IN ('proposed', 'approved')`,
        [a.id, b.id],
      );
      if (live.rows[0]) throw new FieldsError({ other: live.rows[0].status === 'approved' ? `${a.code} and ${b.code} are already equivalent.` : `${a.code} = ${b.code} is already waiting for an Owner.` });
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO erp.grade_equivalent (grade_a, grade_b, note, proposed_by) VALUES (least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), $3, $4) RETURNING id::int`,
          [a.id, b.id, note, request.user!.id],
        );
        return rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  // What is waiting for an Owner (the Approvals screen).
  app.get('/grade-equivalents/waiting', { config: { permission: 'grade.manage' } }, async () => {
    const { rows } = await app.db.query(
      `SELECT e.id::int AS id, a.id::int AS "gradeAId", a.code AS "gradeA", a.din_number AS "dinA", b.id::int AS "gradeBId", b.code AS "gradeB", b.din_number AS "dinB",
              e.basis, e.note, pu.full_name AS "proposedBy", e.proposed_at AS "proposedAt", erp.review_version('grade_equivalent', e.id) AS version
         FROM erp.grade_equivalent e JOIN erp.grade a ON a.id = e.grade_a JOIN erp.grade b ON b.id = e.grade_b LEFT JOIN erp.app_user pu ON pu.id = e.proposed_by
        WHERE e.status = 'proposed' ORDER BY e.id`,
    );
    return { equivalents: rows };
  });

  /** Lock the pair and its two grades (in id order), then check what the Owner saw (013) — then decide. */
  async function lockPair(db: pg.PoolClient, eqId: number): Promise<{ status: string; proposedBy: number }> {
    const e = await db.query<{ status: string; proposed_by: number; grade_a: number; grade_b: number }>(
      'SELECT status, proposed_by::int, grade_a::int, grade_b::int FROM erp.grade_equivalent WHERE id = $1 FOR UPDATE',
      [eqId],
    );
    const row = e.rows[0];
    if (!row) throw new FlowError(404, 'No such equivalence.');
    await db.query('SELECT 1 FROM erp.grade WHERE id IN ($1, $2) ORDER BY id FOR UPDATE', [row.grade_a, row.grade_b]);
    return { status: row.status, proposedBy: row.proposed_by };
  }

  for (const decision of ['approve', 'reject'] as const) {
    app.post<{ Params: { id: number }; Body: { note?: string; version?: string } }>(
      `/grade-equivalents/:id/${decision}`,
      { config: { permission: 'grade.manage' }, schema: { params: idParams, body: decisionBody } },
      async (request) => {
        const note = clean(request.body?.note) || null;
        await withActor(app.db, actorOf(request, note), async (db) => {
          const cur = await lockPair(db, request.params.id);
          if (cur.status !== 'proposed') throw new FlowError(409, 'This equivalence was already decided.');
          if (cur.proposedBy === request.user!.id && !request.user!.isOwner) throw new FlowError(403, 'An equivalence is decided by someone other than the person who proposed it.');
          await requireReviewed(db, 'grade_equivalent', request.params.id, request.body?.version);
          await db.query('UPDATE erp.grade_equivalent SET status = $2, decided_by = $3, decided_at = $4, decision_note = $5 WHERE id = $1', [
            request.params.id,
            decision === 'approve' ? 'approved' : 'rejected',
            request.user!.id,
            app.clock.now(),
            note,
          ]);
        }).catch(rethrowDb);
        return { ok: true };
      },
    );
  }

  // A wrong equivalence is withdrawn by an Owner with a reason; it stays on record (P05: never offered again when cutting).
  app.post<{ Params: { id: number }; Body: { reason: string; version?: string } }>(
    '/grade-equivalents/:id/withdraw',
    { config: { permission: 'grade.manage' }, schema: { params: idParams, body: withdrawBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'withdrawing it');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await lockPair(db, request.params.id);
        if (cur.status !== 'approved') throw new FlowError(409, 'Only an approved equivalence can be withdrawn.');
        await requireReviewed(db, 'grade_equivalent', request.params.id, request.body.version);
        await db.query(`UPDATE erp.grade_equivalent SET status = 'withdrawn', withdrawn_by = $2, withdrawn_at = $3, withdraw_reason = $4 WHERE id = $1`, [
          request.params.id,
          request.user!.id,
          app.clock.now(),
          reason,
        ]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- products (P02, P06–P14, CT12) ----------

  const PRODUCT_COLUMNS = `p.id::int AS id, p.code, erp.product_label(p.id) AS label, erp.size_label(p.shape_code, erp.product_dims(p)) AS size,
         g.id::int AS "gradeId", g.code AS grade, p.shape_code AS "shapeCode", s.name AS shape, s.per, m.name AS material,
         p.density::text AS "ownDensity", erp.product_density(p.id)::text AS density,
         p.hsn_id::int AS "hsnId", h.code AS "hsnCode", h.description AS "hsnDescription",
         p.buy_unit AS "buyUnit", p.sell_unit AS "sellUnit", p.stock_unit AS "stockUnit",
         p.reorder_basis AS "reorderBasis", p.reorder_level::text AS "reorderLevel", p.nesting,
         CASE WHEN s.per = 'length' THEN erp.calc_weight_kg(p.id, 1000) ELSE erp.calc_weight_kg(p.id, NULL) END::text AS weight,
         (SELECT string_agg(ml.length_mm::text, ', ' ORDER BY ml.seq) FROM erp.product_mill_length ml WHERE ml.product_id = p.id) AS "millLengths",
         pt.stock_item_id::int AS "stockItemId", ti.name AS "stockItem",
         p.is_active AS "isActive", p.status_reason AS "statusReason"`;
  const PRODUCT_FROM = `erp.product p JOIN erp.grade g ON g.id = p.grade_id JOIN erp.shape s ON s.code = p.shape_code JOIN erp.material m ON m.code = g.material_code
         JOIN erp.hsn_code h ON h.id = p.hsn_id
         LEFT JOIN erp.product_tally_item pt ON pt.product_id = p.id AND pt.company_id = (SELECT min(id) FROM erp.company)
         LEFT JOIN erp.tally_stock_item ti ON ti.id = pt.stock_item_id`;
  const tidy = (r: Record<string, unknown>) => ({ ...r, density: trimZeros(r.density as string | null), ownDensity: trimZeros(r.ownDensity as string | null), reorderLevel: trimZeros(r.reorderLevel as string | null) });

  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; shape?: string; status?: string; page?: number; pageSize?: number } }>(
      all ? '/products/export.xlsx' : '/products',
      { config: { permission: 'product.view' }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const status = ['active', 'inactive', 'unlinked'].includes(request.query.status ?? '') ? request.query.status! : null;
        const where = `($1 = '' OR p.code ILIKE $2 OR erp.product_label(p.id) ILIKE $2
                         OR ($3 <> '' AND EXISTS (SELECT 1 FROM erp.grade_alias a WHERE a.grade_id = g.id AND position($3 IN a.alias_key) > 0)))
                       AND ($4::text IS NULL OR p.shape_code = $4)
                       AND ($5::text IS NULL OR ($5 = 'active' AND p.is_active) OR ($5 = 'inactive' AND NOT p.is_active) OR ($5 = 'unlinked' AND pt.stock_item_id IS NULL))`;
        const args = [q, likePattern(q), gradeKey(q), clean(request.query.shape) || null, status];
        const [list, total] = await Promise.all([
          app.db.query(`SELECT ${PRODUCT_COLUMNS} FROM ${PRODUCT_FROM} WHERE ${where} ORDER BY p.code LIMIT $6 OFFSET $7`, [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${PRODUCT_FROM} WHERE ${where}`, args),
        ]);
        const rows = list.rows.map(tidy);
        if (all) {
          return sendWorkbook(reply, 'products.xlsx', 'Products', [
            ['Code', 'code'], ['Grade', 'grade'], ['Shape', 'shape'], ['Size', 'size'], ['Material', 'material'], ['Density g/cm³', 'density'],
            ['Weight kg (per metre or per piece)', 'weight'], ['HSN', 'hsnCode'], ['Buying unit', 'buyUnit'], ['Selling unit', 'sellUnit'], ['Stock unit', 'stockUnit'],
            ['Mill lengths mm', 'millLengths'], ['Reorder level', 'reorderLevel'], ['Reorder level in (mm, pcs or kg)', 'reorderBasis'], ['Nesting', 'nesting'],
            ['Tally stock item', 'stockItem'], ['Active', 'isActive'], ['Reason', 'statusReason'],
          ], rows);
        }
        return { products: rows, total: total.rows[0]!.n, page, pageSize, may: { create: may(request, 'product.create'), import: may(request, 'master.import') && may(request, 'product.create') } };
      },
    );
  }

  // The active products a document may pick (P12: inactive products are hidden everywhere).
  app.get<{ Querystring: { q?: string } }>(
    '/products/choices',
    { config: { permission: 'product.view' }, schema: { querystring: { type: 'object', properties: { q: { type: 'string', maxLength: 100 } } } } },
    async (request) => {
      const q = clean(request.query.q);
      const { rows } = await app.db.query(
        `SELECT p.id::int AS id, p.code, erp.product_label(p.id) AS label,
                CASE WHEN s.per = 'length' THEN 'length' WHEN p.shape_code = 'PLATE' THEN 'plate' ELSE 'fixed' END AS "sizeKind",
                (SELECT trim_scale(m.length_mm)::text FROM erp.product_mill_length m WHERE m.product_id = p.id ORDER BY m.seq LIMIT 1) AS "millLength"
           FROM erp.product p JOIN erp.grade g ON g.id = p.grade_id JOIN erp.shape s ON s.code = p.shape_code
          WHERE p.is_active AND ($1 = '' OR p.code ILIKE $2 OR erp.product_label(p.id) ILIKE $2
                OR ($3 <> '' AND EXISTS (SELECT 1 FROM erp.grade_alias a WHERE a.grade_id = g.id AND position($3 IN a.alias_key) > 0)))
          ORDER BY p.code LIMIT 50`,
        [q, likePattern(q), gradeKey(q)],
      );
      return { products: rows };
    },
  );

  // The live weight preview while typing (P06–P08): the database's own formula, exact; the working in words.
  app.post<{ Body: { gradeId?: unknown; grade?: unknown; shapeCode?: unknown; dims?: unknown; density?: unknown } }>(
    '/products/weight',
    { config: { permission: 'product.view' }, schema: { body: anyObject } },
    async (request) => {
      const l = await loadProductLookups(app.db);
      const shape = l.shapes.get(clean(request.body.shapeCode));
      if (!shape) return { problem: 'Choose the shape.' };
      const given = (request.body.dims && typeof request.body.dims === 'object' ? request.body.dims : {}) as Record<string, unknown>;
      // A plate's width × length are needed for its weight (per piece); a block's piece length is optional
      // (owner, 28 Oct 2026): the block is weighed per metre, and per piece when a length is typed.
      const dims: Record<string, string> = {};
      const needed = (shape.per === 'piece' ? [...shape.dims, ...shape.pieceDims] : shape.dims) as DimKey[];
      for (const k of needed) {
        const d = parseDim(k, given[k]);
        if (!d) return { problem: `Enter the ${DIM_LABELS[k].replace(/^./, (c) => c.toLowerCase())} to see the weight.` };
        if ('error' in d) return { problem: d.error };
        dims[k] = d.value;
      }
      let pieceLength: string | null = null;
      if (shape.per === 'length' && shape.pieceDims.includes('length')) {
        const d = parseMm(given.length, `Piece ${DIM_LABELS.length.toLowerCase()}`);
        if (d && 'error' in d) return { problem: d.error };
        pieceLength = d?.value ?? null;
      }
      const grade = Number.isSafeInteger(request.body.gradeId) ? l.grades.get(request.body.gradeId as number) : l.gradeBySpelling.get(gradeKey(request.body.grade));
      const material = grade ? l.materials.get(grade.materialCode) : undefined;
      const own = parseDensity(request.body.density);
      if (own && 'error' in own) return { problem: own.error };
      const density = own?.value ?? material?.density ?? null;
      if (!density) return { problem: grade ? `${material?.name ?? 'This material'}: enter the density to see the weight.` : 'Choose the grade to see the weight (its material gives the density).' };
      const [size] = await sizeProblems(app.db, [{ shapeCode: shape.code, dims }], shape.per === 'piece');
      if (size) return { problem: size.message };
      const length = shape.per === 'length' ? '1000' : null;
      const { rows } = await app.db.query<{ kg: string; label: string; piece: string | null }>(
        `SELECT erp.shape_weight_kg($1, $2::jsonb, $3::numeric, $4::numeric)::text AS kg, erp.size_label($1, $2::jsonb) AS label,
                erp.shape_weight_kg($1, $2::jsonb, $5::numeric, $4::numeric)::text AS piece`,
        [shape.code, JSON.stringify(dims), length, density, pieceLength],
      );
      return {
        weightKg: rows[0]!.kg,
        per: shape.per === 'length' ? 'metre' : 'piece',
        label: rows[0]!.label,
        density: trimZeros(density),
        densityFrom: own ? 'product' : 'material',
        material: material?.name ?? null,
        formula: shape.dims.includes('kgm') ? shape.formula : `${shape.formula} × density ÷ 1,000,000`,
        working: workingText(shape, dims, length, density),
        // A block piece of the length typed (it is recorded per piece in stock).
        piece: pieceLength ? { lengthMm: trimZeros(pieceLength), weightKg: rows[0]!.piece, working: workingText(shape, dims, pieceLength, density) } : null,
      };
    },
  );

  async function productBody(productId: number, request: FastifyRequest) {
    const { rows } = await app.db.query(
      `SELECT ${PRODUCT_COLUMNS}, erp.product_dims(p)::text AS dims, cu.full_name AS "createdBy", p.created_at AS "createdAt", p.import_batch_id::int AS "importBatchId",
              m.default_density::text AS "materialDensity"
         FROM ${PRODUCT_FROM} LEFT JOIN erp.app_user cu ON cu.id = p.created_by WHERE p.id = $1`,
      [productId],
    );
    const r = rows[0];
    if (!r) throw new FlowError(404, 'No such product.');
    // The sizes as exact text, never through a floating-point number.
    const raw = JSON.parse(r.dims as string, (_k, v, ctx?: { source?: string }) => (typeof v === 'number' && ctx?.source !== undefined ? ctx.source : v)) as Record<string, string>;
    const dims = Object.fromEntries(DIM_KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, trimZeros(String(raw[k]))]));
    return {
      product: { ...tidy(r), dims, materialDensity: trimZeros(r.materialDensity as string | null) },
      may: { edit: may(request, 'product.edit'), history: may(request, 'activity.log.view') },
    };
  }

  app.get<{ Params: { id: number } }>('/products/:id', { config: { permission: 'product.view' }, schema: { params: idParams } }, async (request) => productBody(request.params.id, request));

  app.get<{ Params: { id: number } }>('/products/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await productHistory(app.db, 'product', String(request.params.id)),
  }));

  /** The same grade + shape + size, by any spelling of the grade (P02), in words, or null. */
  async function duplicateOf(db: pg.Pool | pg.PoolClient, p: Product): Promise<string | null> {
    const { rows } = await db.query<{ code: string; label: string }>(
      'SELECT code, erp.product_label(id) AS label FROM erp.product WHERE grade_id = $1 AND size_key = $2',
      [p.gradeId, sizeKey(p.shapeCode, p.dims)],
    );
    const d = rows[0];
    if (!d) return null;
    return `This product already exists: ${d.code} ${d.label} (the same grade, shape and size — P02).`;
  }

  async function checkSize(p: Product): Promise<void> {
    const [problem] = await sizeProblems(app.db, [{ shapeCode: p.shapeCode, dims: p.dims as Record<string, string> }]);
    if (problem) throw new FieldsError({ [`dims.${problem.dim}`]: problem.message });
  }

  // No approval: a new product only alerts the Owners (P11, in the database: product_alert).
  app.post<{ Body: Record<string, unknown> }>('/products', { config: { permission: 'product.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const l = await loadProductLookups(app.db);
    const { errors, value } = checkProduct(request.body, l);
    if (!value) throw new FieldsError(errors);
    await checkSize(value);
    const dup = await duplicateOf(app.db, value);
    if (dup) throw new FieldsError({ grade: dup });
    const created = await withActor(app.db, actorOf(request), (db) => insertProduct(db, value, { userId: request.user!.id })).catch(rethrowDb);
    return reply.code(201).send(created);
  });

  // What a product's change says to the Owners (role permissions, product.edit: "every change alerts the Owners").
  const CHANGE_WORDS: [keyof Product, string][] = [
    ['density', 'density'], ['hsnId', 'HSN'], ['buyUnit', 'buying unit'], ['sellUnit', 'selling unit'], ['stockUnit', 'stock unit'],
    ['reorderBasis', 'reorder level'], ['reorderLevel', 'reorder level'], ['nesting', 'Nesting'],
  ];

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>('/products/:id', { config: { permission: 'product.edit' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const l = await loadProductLookups(app.db);
    const cur = await app.db.query<{ grade_id: number; shape_code: string; dims: string; density: string | null; kg_per_m: string | null; hsn_id: number; buy_unit: string; sell_unit: string; stock_unit: string; reorder_basis: string | null; reorder_level: string | null; nesting: boolean; stock_item_id: number | null; code: string }>(
      `SELECT p.code, p.grade_id::int, p.shape_code, erp.product_dims(p)::text AS dims, p.density::text, p.kg_per_m::text, p.hsn_id::int, p.buy_unit, p.sell_unit, p.stock_unit,
              p.reorder_basis, p.reorder_level::text, p.nesting, pt.stock_item_id::int
         FROM erp.product p LEFT JOIN erp.product_tally_item pt ON pt.product_id = p.id WHERE p.id = $1`,
      [request.params.id],
    );
    const c = cur.rows[0];
    if (!c) throw new FlowError(404, 'No such product.');
    // A product's grade, shape and size never change (P02): they are taken from the record, not the form.
    const raw = JSON.parse(c.dims, (_k, v, ctx?: { source?: string }) => (typeof v === 'number' && ctx?.source !== undefined ? ctx.source : v)) as Record<string, string>;
    // A section's weight per metre is not its size: a typing mistake in it is corrected here (025).
    const kgmGiven = (request.body.dims as Record<string, unknown> | undefined)?.kgm;
    if (raw.kgm !== undefined && kgmGiven !== undefined) raw.kgm = kgmGiven as string;
    const { errors, value } = checkProduct({ ...request.body, gradeId: c.grade_id, grade: undefined, shapeCode: c.shape_code, shape: undefined, dims: raw }, l, {
      gradeId: c.grade_id,
      hsnId: c.hsn_id,
      stockItemId: c.stock_item_id,
    });
    if (!value) throw new FieldsError(errors);
    const before: Partial<Record<keyof Product, unknown>> = {
      density: c.density, hsnId: c.hsn_id, buyUnit: c.buy_unit, sellUnit: c.sell_unit, stockUnit: c.stock_unit,
      reorderBasis: c.reorder_basis, reorderLevel: c.reorder_level, nesting: c.nesting,
    };
    // Decimals compared by value ("30000" = "30000.000"), never as floating-point numbers.
    const same = (k: keyof Product, a: unknown, b: unknown) =>
      k === 'density' || k === 'reorderLevel' ? sameDecimal(a === null || a === undefined ? null : String(a), b === null || b === undefined ? null : String(b)) : String(a ?? '') === String(b ?? '');
    const changed = [...new Set(CHANGE_WORDS.filter(([k]) => !same(k, before[k], value[k])).map(([, w]) => w))];
    if (!sameDecimal(c.kg_per_m, value.dims.kgm ?? null)) changed.push('weight per metre');
    await withActor(app.db, actorOf(request), async (db) => {
      await db.query(
        `UPDATE erp.product SET density = $2::numeric, hsn_id = $3, buy_unit = $4, sell_unit = $5, stock_unit = $6, reorder_basis = $7, reorder_level = $8::numeric, nesting = $9, kg_per_m = $10::numeric WHERE id = $1`,
        [request.params.id, value.density, value.hsnId, value.buyUnit, value.sellUnit, value.stockUnit, value.reorderBasis, value.reorderLevel, value.nesting, value.dims.kgm ?? null],
      );
      if (await setMillLengths(db, request.params.id, value.millLengths)) changed.push('mill lengths');
      if (await setStockItem(db, request.params.id, value.stockItemId)) changed.push('Tally stock item');
      if (changed.length) {
        await db.query(
          `INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
           VALUES ('product_changed', 'product', $1, 'Product ' || $2 || ' ' || erp.product_label($1) || ' changed by ' || (SELECT full_name FROM erp.app_user WHERE id = $3) || ': ' || $4)`,
          [request.params.id, c.code, request.user!.id, changed.join(', ')],
        );
      }
    }).catch(rethrowDb);
    return { ok: true, changed };
  });

  app.post<{ Params: { id: number }; Body: { reason: string } }>('/products/:id/deactivate', { config: { permission: 'product.edit' }, schema: { params: idParams, body: reasonBody } }, async (request) => {
    const reason = needReason(request.body.reason, 'deactivating it');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const r = await db.query('UPDATE erp.product SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active RETURNING code', [request.params.id, reason]);
      if (r.rowCount === 0) throw new FlowError(409, 'This product is already deactivated, or does not exist.');
      await db.query(
        `INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
         VALUES ('product_changed', 'product', $1, 'Product ' || $2 || ' ' || erp.product_label($1) || ' deactivated by ' || (SELECT full_name FROM erp.app_user WHERE id = $3) || ': ' || $4)`,
        [request.params.id, r.rows[0].code, request.user!.id, reason],
      );
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number } }>('/products/:id/activate', { config: { permission: 'product.edit' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query('UPDATE erp.product SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active RETURNING code', [request.params.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'This product is already active, or does not exist.');
      await db.query(
        `INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
         VALUES ('product_changed', 'product', $1, 'Product ' || $2 || ' ' || erp.product_label($1) || ' made active again by ' || (SELECT full_name FROM erp.app_user WHERE id = $3))`,
        [request.params.id, r.rows[0].code, request.user!.id],
      );
    }).catch(rethrowDb);
    return { ok: true };
  });

  // The Tally stock items a product may link (P14): active ones, with their HSN and unit, so the form can say which match.
  app.get('/stock-items/choices', { config: { permission: 'signed_in' } }, async () => {
    const { rows } = await app.db.query(
      `SELECT s.id::int AS id, s.name, s.hsn_id::int AS "hsnId", h.code AS "hsnCode", s.unit FROM erp.tally_stock_item s JOIN erp.hsn_code h ON h.id = s.hsn_id WHERE s.is_active ORDER BY lower(s.name)`,
    );
    return { items: rows };
  });

}
