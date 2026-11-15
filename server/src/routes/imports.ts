// Import customers and vendors (C16, V12), and since Phase 2b1 HSN/SAC codes,
// charges, Tally ledgers and Tally stock items (G04, G08, TL05, TL06): Owners
// and the Accounts head (master.import). Undo of an import: Owners only.
//
// The file travels in the request body (base64 inside JSON), is read in
// memory, and is never written to disk. The browser keeps it between the
// steps, so nothing of it stays on the server.

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { rethrowDb } from '../parties/common.js';
import { sendBuffer } from '../parties/excel.js';
import { checkSheet, cleanMapping, commitImport, fieldsFor, MAX_FILE_BYTES, problemsWorkbook, proposeMapping, readFile, templateFields, templateWorkbook, type Kind, type Sheet } from '../parties/importer.js';
import { loadLookups } from '../parties/lists.js';
import { clean } from '../parties/rules.js';
import {
  checkTaxSheet,
  cleanTaxMapping,
  commitTaxImport,
  proposeTaxMapping,
  readTaxFile,
  TAX_FIELDS,
  TAX_KIND_PATHS,
  TAX_TEMPLATES,
  taxProblemsWorkbook,
  taxTemplateFields,
  taxTemplateWorkbook,
  type TaxKind,
} from '../tax/taxImport.js';
import { may } from './customers.js';
import { requireReviewed } from '../review.js';
import {
  checkProductSheet,
  cleanProductMapping,
  commitProductImport,
  PRODUCT_FIELDS,
  PRODUCT_KIND_PATHS,
  productProblemsWorkbook,
  productTemplateWorkbook,
  proposeProductMapping,
  readProductFile,
  type ProductKind,
} from '../products/productImport.js';
import {
  checkOpeningSheet,
  cleanOpeningMapping,
  commitOpeningImport,
  OPENING_FIELDS,
  OPENING_KIND_PATHS,
  openingProblemsWorkbook,
  openingTemplateWorkbook,
  proposeOpeningMapping,
  readOpeningFile,
  type OpeningKind,
} from '../stock/openingImport.js';

/** The import routes: master.import, or (opening stock only) opening_stock.approve — checked per kind in every route. */
const IMPORT_ANY = 'any:master.import|opening_stock.approve';
type KindPath = 'customers' | 'vendors' | 'hsn-codes' | 'charges' | 'tally-ledgers' | 'stock-items' | 'grades' | 'products' | 'opening-stock';
const kindParam = { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['customers', 'vendors', ...Object.keys(TAX_KIND_PATHS), ...Object.keys(PRODUCT_KIND_PATHS), ...Object.keys(OPENING_KIND_PATHS)] } } };
// 5 MB of file is about 6.7 MB of base64.
const BODY_LIMIT = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 64 * 1024;
const fileBody = {
  type: 'object',
  required: ['fileName', 'fileBase64'],
  properties: {
    fileName: { type: 'string', minLength: 1, maxLength: 255 },
    fileBase64: { type: 'string', maxLength: BODY_LIMIT },
    mapping: { type: 'object', maxProperties: 40 },
    checkToken: { type: 'string', maxLength: 128 },
  },
};

interface FileBody {
  fileName: string;
  fileBase64: string;
  mapping?: unknown;
  checkToken?: string;
}

/**
 * Import saves exactly what was checked: Check returns this token, made from the kind, the file name, the
 * file itself and the cleaned column choices (shared values included), and Import is refused unless the
 * token it brings is the one its own inputs give.
 */
function checkToken(kind: Kind | TaxKind | ProductKind | OpeningKind, fileName: string, fileBase64: string, mapping: unknown): string {
  const file = createHash('sha256').update(fileBase64).digest('hex');
  return createHash('sha256').update(JSON.stringify([kind, fileName, file, mapping])).digest('hex');
}

export const CHANGED_AFTER_CHECK = 'The file or the choices changed after Check — press Check the file again.';

/** A party import (customers, vendors), a tax / Tally import (Phase 2b1), a grades / products import (Phase 2b2) or opening stock (Phase 3b1). */
type Which =
  | { party: Kind; tax?: never; product?: never; opening?: never }
  | { tax: TaxKind; party?: never; product?: never; opening?: never }
  | { product: ProductKind; party?: never; tax?: never; opening?: never }
  | { opening: OpeningKind; party?: never; tax?: never; product?: never };
function whichOf(p: { kind: KindPath }): Which {
  if (p.kind === 'customers') return { party: 'customer' };
  if (p.kind === 'vendors') return { party: 'vendor' };
  if (OPENING_KIND_PATHS[p.kind]) return { opening: OPENING_KIND_PATHS[p.kind]! };
  if (PRODUCT_KIND_PATHS[p.kind]) return { product: PRODUCT_KIND_PATHS[p.kind]! };
  return { tax: TAX_KIND_PATHS[p.kind]! };
}
const kindKey = (w: Which): Kind | TaxKind | ProductKind | OpeningKind => (w.party ?? w.tax ?? w.product ?? w.opening)!;

/**
 * Besides master.import: only an Owner adds grades (grade.manage, P03), and products are added by product.create
 * holders (P11) — whether on the screen or from a file.
 */
function requireKindPermission(request: FastifyRequest, w: Which): void {
  if (w.product === 'grade' && !may(request, 'grade.manage')) throw new FlowError(403, 'Only an Owner adds grades (P03), so only an Owner imports them.');
  if (w.product === 'product' && !may(request, 'product.create')) throw new FlowError(403, 'You do not have permission to add products.');
  // Owner, 13 Nov 2026: Stores imports the physical opening stock (opening_stock.approve) without master.import;
  // every other import needs master.import.
  if (w.opening) {
    if (!may(request, 'opening_stock.approve')) throw new FlowError(403, 'You do not have permission to enter opening stock (N11).');
  } else if (!may(request, 'master.import')) throw new FlowError(403, 'You do not have permission to import.');
}

async function sheetOf(request: FastifyRequest<{ Body: FileBody }>, w: Which): Promise<{ sheet: Sheet; fileName: string }> {
  const fileName = clean(request.body.fileName).replace(/[\\/]/g, '_');
  if (!/^[A-Za-z0-9+/=\s]*$/.test(request.body.fileBase64)) throw new FlowError(400, 'The file did not arrive in one piece. Choose it again.');
  const data = Buffer.from(request.body.fileBase64, 'base64');
  requireKindPermission(request, w);
  if (w.product) return { sheet: await readProductFile(fileName, data, w.product), fileName };
  if (w.opening) return { sheet: await readOpeningFile(fileName, data), fileName };
  return { sheet: w.party ? await readFile(fileName, data, w.party) : await readTaxFile(fileName, data, w.tax!), fileName };
}

function mappingOf(w: Which, sheet: Sheet, raw: unknown): ReturnType<typeof cleanMapping> {
  if (w.party) return cleanMapping(w.party, sheet, raw ?? proposeMapping(w.party, sheet));
  if (w.product) return cleanProductMapping(w.product, sheet, raw ?? proposeProductMapping(w.product, sheet));
  if (w.opening) return cleanOpeningMapping(sheet, raw ?? proposeOpeningMapping(sheet));
  return cleanTaxMapping(w.tax!, sheet, raw ?? proposeTaxMapping(w.tax!, sheet));
}

async function checkOf(app: FastifyInstance, request: FastifyRequest, w: Which, sheet: Sheet, mapping: ReturnType<typeof cleanMapping>, fileName: string) {
  const user = request.user!;
  if (w.party) return checkSheet(app.db, w.party, sheet, mapping, { userId: user.id, isOwner: user.isOwner });
  if (w.product) return checkProductSheet(app.db, w.product, sheet, mapping);
  if (w.opening) return checkOpeningSheet(app.db, sheet, mapping, fileName);
  return checkTaxSheet(app.db, w.tax!, sheet, mapping, { userId: user.id, mayApprove: may(request, 'tax.approve'), mayConfirmCa: may(request, 'company.settings'), today: app.clock.now().toISOString().slice(0, 10) });
}

export function registerImportRoutes(app: FastifyInstance): void {
  app.get<{ Params: { kind: KindPath } }>(
    '/imports/:kind/template.xlsx',
    { config: { permission: IMPORT_ANY }, schema: { params: kindParam } },
    async (request, reply) => {
      const w = whichOf(request.params);
      requireKindPermission(request, w);
      const buffer = w.opening ? await openingTemplateWorkbook(app.db) : w.party ? await templateWorkbook(w.party, await loadLookups(app.db)) : w.product ? await productTemplateWorkbook(w.product, app.db) : await taxTemplateWorkbook(w.tax!, app.db);
      return sendBuffer(reply, `${request.params.kind}-template.xlsx`, buffer);
    },
  );

  // Step 0: what is in the file, and which column we think feeds which field.
  app.post<{ Params: { kind: KindPath }; Body: FileBody }>(
    '/imports/:kind/read',
    { config: { permission: IMPORT_ANY }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request) => {
      const w = whichOf(request.params);
      const { sheet } = await sheetOf(request, w);
      const fields = w.opening ? OPENING_FIELDS : w.party ? fieldsFor(w.party) : w.product ? PRODUCT_FIELDS[w.product] : TAX_FIELDS[w.tax!];
      return {
        source: sheet.source,
        headers: sheet.headers,
        rowCount: sheet.rows.length,
        sample: sheet.rows.slice(0, 5).map((r) => r.cells),
        fields: fields.map((f) => ({ key: f.key, label: f.label, required: f.required, help: f.help, tallyOnly: Boolean(f.tallyOnly) })),
        mapping: w.opening ? proposeOpeningMapping(sheet) : w.party ? proposeMapping(w.party, sheet) : w.product ? proposeProductMapping(w.product, sheet) : proposeTaxMapping(w.tax!, sheet),
      };
    },
  );

  // Step 1: check every row with the same rules as the form. Nothing is saved.
  app.post<{ Params: { kind: KindPath }; Body: FileBody }>(
    '/imports/:kind/check',
    { config: { permission: IMPORT_ANY }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request) => {
      const w = whichOf(request.params);
      const { sheet, fileName } = await sheetOf(request, w);
      const mapping = mappingOf(w, sheet, request.body.mapping);
      const outcome = await checkOf(app, request, w, sheet, mapping, fileName);
      return {
        checkToken: checkToken(kindKey(w), clean(request.body.fileName), request.body.fileBase64, mapping),
        source: sheet.source,
        counts: outcome.counts,
        rows: outcome.results.map((r) => ({ rowNumber: r.rowNumber, status: r.status, label: r.label, gstin: r.gstin, reasons: r.reasons, note: r.note })),
      };
    },
  );

  // The red rows, in the template's columns with a Reason column, to fix and upload again.
  app.post<{ Params: { kind: KindPath }; Body: FileBody }>(
    '/imports/:kind/problems.xlsx',
    { config: { permission: IMPORT_ANY }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request, reply) => {
      const w = whichOf(request.params);
      const { sheet, fileName } = await sheetOf(request, w);
      const mapping = mappingOf(w, sheet, request.body.mapping);
      const outcome = await checkOf(app, request, w, sheet, mapping, fileName);
      const base = fileName.replace(/\.(xlsx|xml)$/i, '');
      const buffer = w.opening ? await openingProblemsWorkbook(outcome.results) : w.party ? await problemsWorkbook(w.party, outcome.results) : w.product ? await productProblemsWorkbook(w.product, outcome.results) : await taxProblemsWorkbook(w.tax!, outcome.results);
      return sendBuffer(reply, `${base}-problem-rows.xlsx`, buffer);
    },
  );

  // Step 2: the ready rows in one transaction — all or none — as one import batch.
  app.post<{ Params: { kind: KindPath }; Body: FileBody }>(
    '/imports/:kind/commit',
    { config: { permission: IMPORT_ANY }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request, reply) => {
      const w = whichOf(request.params);
      const { sheet, fileName } = await sheetOf(request, w);
      const mapping = mappingOf(w, sheet, request.body.mapping);
      if (request.body.checkToken !== checkToken(kindKey(w), clean(request.body.fileName), request.body.fileBase64, mapping)) throw new FlowError(409, CHANGED_AFTER_CHECK);
      const user = request.user!;
      const result = await withActor(app.db, actorOf(request), (db): Promise<Record<string, unknown>> =>
        w.opening
          ? commitOpeningImport(db, sheet, mapping, { userId: user.id }, fileName)
          : w.party
          ? commitImport(db, w.party, sheet, mapping, { userId: user.id, isOwner: user.isOwner }, fileName)
          : w.product
            ? commitProductImport(db, w.product, sheet, mapping, { userId: user.id }, fileName)
            : commitTaxImport(db, w.tax!, sheet, mapping, { userId: user.id, mayApprove: may(request, 'tax.approve'), mayConfirmCa: may(request, 'company.settings'), today: app.clock.now().toISOString().slice(0, 10) }, fileName, app.clock.now()),
      ).catch(rethrowDb);
      return reply.code(201).send(result);
    },
  );

  app.get('/import-batches', { config: { permission: 'master.import' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT b.id, b.kind, b.source, b.file_name AS "fileName", b.rows_in_file AS "rowsInFile", b.imported, b.already_existed AS "alreadyExisted", b.problems,
              b.created_at AS "createdAt", u.full_name AS "createdBy", b.undone_at AS "undoneAt", du.full_name AS "undoneBy", b.undo_reason AS "undoReason",
              CASE WHEN b.undone_at IS NULL THEN erp.import_batch_in_use(b.id) END AS "inUse",
              CASE WHEN b.undone_at IS NULL THEN erp.review_version('import_batch', b.id) END AS version
         FROM erp.import_batch b JOIN erp.app_user u ON u.id = b.created_by LEFT JOIN erp.app_user du ON du.id = b.undone_by
        ORDER BY b.id DESC LIMIT 100`,
    );
    return { batches: rows, mayUndo: request.user!.isOwner };
  });

  // "Undo this import": Owner only, while none of its records is used. The only removal the system allows.
  // Undone as the Owner saw it: a record of the import changed after the list was opened is refused (owner, 26 Oct 2026).
  app.post<{ Params: { id: number }; Body: { reason: string; version?: string } }>(
    '/import-batches/:id/undo',
    {
      config: { permission: 'owner' },
      schema: { params: { type: 'object', properties: { id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } } }, body: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 }, version: { type: 'string', maxLength: 100 } } } },
    },
    async (request) => {
      const reason = clean(request.body.reason);
      if (!reason) throw new FlowError(400, 'Give a reason for undoing the import.');
      const user = request.user!;
      const removed = await withActor(app.db, actorOf(request, `Import #${request.params.id} undone: ${reason}`), async (db) => {
        const b = await db.query<{ undone: boolean }>('SELECT undone_at IS NOT NULL AS undone FROM erp.import_batch WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!b.rows[0]) throw new FlowError(404, 'No such import.');
        if (b.rows[0].undone) throw new FlowError(409, 'This import was already undone.');
        // Every record of the import, locked before its version is compared: an edit in progress is waited for (Codex P1).
        await db.query('SELECT erp.lock_import_batch($1)', [request.params.id]);
        await requireReviewed(db, 'import_batch', request.params.id, request.body.version);
        const r = await db.query<{ result: Record<string, number> }>('SELECT erp.undo_import_batch($1, $2, $3) AS result', [request.params.id, user.id, reason]);
        return r.rows[0]!.result;
      }).catch(rethrowDb);
      return { ok: true, removed };
    },
  );

  // The template's columns, in order, for the guide on the import screen.
  app.get<{ Params: { kind: KindPath } }>('/imports/:kind/fields', { config: { permission: IMPORT_ANY }, schema: { params: kindParam } }, async (request) => {
    const w = whichOf(request.params);
    requireKindPermission(request, w);
    const fields = w.opening ? OPENING_FIELDS : w.party ? templateFields(w.party) : w.product ? PRODUCT_FIELDS[w.product] : taxTemplateFields(w.tax!);
    return {
      fields: fields.map((f) => ({ key: f.key, label: f.label, required: f.required, help: f.help })),
      template: w.party || w.product || w.opening ? true : TAX_TEMPLATES.includes(w.tax!),
    };
  });
}
