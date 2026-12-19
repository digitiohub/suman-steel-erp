// RP12 — the Owner downloads all data as one Excel workbook, one sheet per table, read in one moment so the sheets agree.
// Never in it: passwords, 2-step secrets, login sessions and the Tally connector's keys. Files (bills, certificates,
// cheques) stay in the ERP; the sheets say that they exist.

import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { todayIn } from './vendors.js';

export const NEVER_EXPORTED = ['user_session', 'totp_used', 'tally_connector_key'];
const SECRET_COLUMN = /password|totp|secret|token|key_hash/;
const CELL = 32_000;   // Excel holds 32,767 characters in a cell
const SHEET_ROWS = 1_000_000;

export function registerDataExportRoutes(app: FastifyInstance): void {
  app.get('/settings/all-data.xlsx', { config: { permission: 'owner' } }, async (request, reply) => {
    const u = request.user!;
    const tables = (await app.db.query<{ name: string; columns: { name: string; type: string }[] }>(
      `SELECT c.relname AS name, jsonb_agg(jsonb_build_object('name', a.attname, 'type', t.typname) ORDER BY a.attnum) AS columns
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped JOIN pg_type t ON t.oid = a.atttypid
        WHERE n.nspname = 'erp' AND c.relkind = 'r' AND NOT (c.relname = ANY($1)) AND has_table_privilege(c.oid, 'SELECT') GROUP BY c.relname ORDER BY c.relname`, [NEVER_EXPORTED])).rows;
    await app.db.query(`INSERT INTO erp.activity_log (user_id, ip, user_agent, table_name, record_id, action, changes, reason) VALUES ($1, $2, $3, 'company', '1', 'view', $4, 'All data downloaded to Excel')`,
      [u.id, request.ip, String(request.headers['user-agent'] ?? '').slice(0, 300), JSON.stringify({ tables: tables.length })]);
    const out = new PassThrough();
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out });
    const about = wb.addWorksheet('About');
    about.addRow(['All data of the ERP', todayIn(app)]).commit();
    about.addRow(['Not in this file', 'passwords, 2-step secrets, login sessions, the Tally connector’s keys, and the attached files themselves']).commit();
    about.commit();
    const write = async () => {
      const db = await app.db.connect();
      try {
        await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const names = new Set(['about']);
        for (const t of tables) {
          const cols = t.columns.filter((c) => !SECRET_COLUMN.test(c.name));
          let name = t.name.slice(0, 31);
          for (let i = 2; names.has(name); i++) name = `${t.name.slice(0, 28)}_${i}`;
          names.add(name);
          const ws = wb.addWorksheet(name);
          ws.addRow(cols.map((c) => c.name)).commit();
          const list = cols.map((c) => (c.type === 'bytea' ? `CASE WHEN "${c.name}" IS NOT NULL THEN '(file kept in the ERP)' END` : `left("${c.name}"::text, ${CELL})`)).join(', ');
          await db.query(`DECLARE c NO SCROLL CURSOR FOR SELECT ${list} FROM erp."${t.name}" LIMIT ${SHEET_ROWS}`);
          for (;;) {
            const { rows } = await db.query<unknown[]>({ text: 'FETCH 2000 FROM c', rowMode: 'array' });
            if (rows.length === 0) break;
            for (const r of rows) ws.addRow(r).commit();
            if (out.writableNeedDrain) await new Promise((resolve) => out.once('drain', resolve));
          }
          await db.query('CLOSE c');
          ws.commit();
        }
        await db.query('COMMIT');
        await wb.commit();
      } catch (err) {
        await db.query('ROLLBACK').catch(() => undefined);
        app.log.error({ err: (err as Error).message }, 'all-data export stopped');
        out.destroy(err as Error);   // the browser shows a failed download, never a short file that looks whole
      } finally {
        db.release();
      }
    };
    void write();
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="suman-erp-all-data-${todayIn(app)}.xlsx"`).send(out);
  });
}
