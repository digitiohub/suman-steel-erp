// Import customers and vendors (C16, V12): Owners and the Accounts head
// (master.import). Undo of an import: Owners only.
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

const kindParam = { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['customers', 'vendors'] } } };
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
function checkToken(kind: Kind, fileName: string, fileBase64: string, mapping: unknown): string {
  const file = createHash('sha256').update(fileBase64).digest('hex');
  return createHash('sha256').update(JSON.stringify([kind, fileName, file, mapping])).digest('hex');
}

export const CHANGED_AFTER_CHECK = 'The file or the choices changed after Check — press Check the file again.';

function kindOf(p: { kind: 'customers' | 'vendors' }): Kind {
  return p.kind === 'customers' ? 'customer' : 'vendor';
}

async function sheetOf(request: FastifyRequest<{ Body: FileBody }>, kind: Kind): Promise<{ sheet: Sheet; fileName: string }> {
  const fileName = clean(request.body.fileName).replace(/[\\/]/g, '_');
  if (!/^[A-Za-z0-9+/=\s]*$/.test(request.body.fileBase64)) throw new FlowError(400, 'The file did not arrive in one piece. Choose it again.');
  const data = Buffer.from(request.body.fileBase64, 'base64');
  return { sheet: await readFile(fileName, data, kind), fileName };
}

export function registerImportRoutes(app: FastifyInstance): void {
  app.get<{ Params: { kind: 'customers' | 'vendors' } }>(
    '/imports/:kind/template.xlsx',
    { config: { permission: 'master.import' }, schema: { params: kindParam } },
    async (request, reply) => sendBuffer(reply, `${request.params.kind}-template.xlsx`, await templateWorkbook(kindOf(request.params), await loadLookups(app.db))),
  );

  // Step 0: what is in the file, and which column we think feeds which field.
  app.post<{ Params: { kind: 'customers' | 'vendors' }; Body: FileBody }>(
    '/imports/:kind/read',
    { config: { permission: 'master.import' }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request) => {
      const kind = kindOf(request.params);
      const { sheet } = await sheetOf(request, kind);
      return {
        source: sheet.source,
        headers: sheet.headers,
        rowCount: sheet.rows.length,
        sample: sheet.rows.slice(0, 5).map((r) => r.cells),
        fields: fieldsFor(kind).map((f) => ({ key: f.key, label: f.label, required: f.required, help: f.help, tallyOnly: Boolean(f.tallyOnly) })),
        mapping: proposeMapping(kind, sheet),
      };
    },
  );

  // Step 1: check every row with the same rules as the form. Nothing is saved.
  app.post<{ Params: { kind: 'customers' | 'vendors' }; Body: FileBody }>(
    '/imports/:kind/check',
    { config: { permission: 'master.import' }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request) => {
      const kind = kindOf(request.params);
      const { sheet } = await sheetOf(request, kind);
      const mapping = cleanMapping(kind, sheet, request.body.mapping ?? proposeMapping(kind, sheet));
      const user = request.user!;
      const outcome = await checkSheet(app.db, kind, sheet, mapping, { userId: user.id, isOwner: user.isOwner });
      return {
        checkToken: checkToken(kind, clean(request.body.fileName), request.body.fileBase64, mapping),
        source: sheet.source,
        counts: outcome.counts,
        rows: outcome.results.map((r) => ({ rowNumber: r.rowNumber, status: r.status, label: r.label, gstin: r.gstin, reasons: r.reasons, note: r.note })),
      };
    },
  );

  // The red rows, in the template's columns with a Reason column, to fix and upload again.
  app.post<{ Params: { kind: 'customers' | 'vendors' }; Body: FileBody }>(
    '/imports/:kind/problems.xlsx',
    { config: { permission: 'master.import' }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request, reply) => {
      const kind = kindOf(request.params);
      const { sheet, fileName } = await sheetOf(request, kind);
      const mapping = cleanMapping(kind, sheet, request.body.mapping ?? proposeMapping(kind, sheet));
      const user = request.user!;
      const outcome = await checkSheet(app.db, kind, sheet, mapping, { userId: user.id, isOwner: user.isOwner });
      const base = fileName.replace(/\.(xlsx|xml)$/i, '');
      return sendBuffer(reply, `${base}-problem-rows.xlsx`, await problemsWorkbook(kind, outcome.results));
    },
  );

  // Step 2: the ready rows in one transaction — all or none — as one import batch.
  app.post<{ Params: { kind: 'customers' | 'vendors' }; Body: FileBody }>(
    '/imports/:kind/commit',
    { config: { permission: 'master.import' }, bodyLimit: BODY_LIMIT, schema: { params: kindParam, body: fileBody } },
    async (request, reply) => {
      const kind = kindOf(request.params);
      const { sheet, fileName } = await sheetOf(request, kind);
      const mapping = cleanMapping(kind, sheet, request.body.mapping ?? proposeMapping(kind, sheet));
      if (request.body.checkToken !== checkToken(kind, clean(request.body.fileName), request.body.fileBase64, mapping)) throw new FlowError(409, CHANGED_AFTER_CHECK);
      const user = request.user!;
      const result = await withActor(app.db, actorOf(request), (db) => commitImport(db, kind, sheet, mapping, { userId: user.id, isOwner: user.isOwner }, fileName)).catch(rethrowDb);
      return reply.code(201).send(result);
    },
  );

  app.get('/import-batches', { config: { permission: 'master.import' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT b.id, b.kind, b.source, b.file_name AS "fileName", b.rows_in_file AS "rowsInFile", b.imported, b.already_existed AS "alreadyExisted", b.problems,
              b.created_at AS "createdAt", u.full_name AS "createdBy", b.undone_at AS "undoneAt", du.full_name AS "undoneBy", b.undo_reason AS "undoReason",
              CASE WHEN b.undone_at IS NULL THEN erp.import_batch_in_use(b.id) END AS "inUse"
         FROM erp.import_batch b JOIN erp.app_user u ON u.id = b.created_by LEFT JOIN erp.app_user du ON du.id = b.undone_by
        ORDER BY b.id DESC LIMIT 100`,
    );
    return { batches: rows, mayUndo: request.user!.isOwner };
  });

  // "Undo this import": Owner only, while none of its records is used. The only removal the system allows.
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/import-batches/:id/undo',
    {
      config: { permission: 'owner' },
      schema: { params: { type: 'object', properties: { id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } } }, body: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 } } } },
    },
    async (request) => {
      const reason = clean(request.body.reason);
      if (!reason) throw new FlowError(400, 'Give a reason for undoing the import.');
      const user = request.user!;
      const removed = await withActor(app.db, actorOf(request, `Import #${request.params.id} undone: ${reason}`), async (db) => {
        const r = await db.query<{ result: Record<string, number> }>('SELECT erp.undo_import_batch($1, $2, $3) AS result', [request.params.id, user.id, reason]);
        return r.rows[0]!.result;
      }).catch(rethrowDb);
      return { ok: true, removed };
    },
  );

  // The template's columns, in order, for the guide on the import screen.
  app.get<{ Params: { kind: 'customers' | 'vendors' } }>('/imports/:kind/fields', { config: { permission: 'master.import' }, schema: { params: kindParam } }, async (request) => ({
    fields: templateFields(kindOf(request.params)).map((f) => ({ key: f.key, label: f.label, required: f.required, help: f.help })),
  }));
}
