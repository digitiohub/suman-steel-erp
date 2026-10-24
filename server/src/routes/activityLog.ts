// The activity log (RP11): search, paging, export to Excel and PDF.

import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import type { Db } from '../db.js';
import { exactChanges, readable, tableWord } from '../humanize.js';

export interface LogFilter {
  from?: string;
  to?: string;
  userId?: number;
  table?: string;
  record?: string;
  q?: string;
}

interface Entry {
  id: number;
  at: Date;
  user_name: string | null;
  ip: string | null;
  user_agent: string | null;
  table_name: string;
  record_id: string;
  action: string;
  changes: Record<string, { old?: unknown; new?: unknown }>;
  reason: string | null;
  /** The record in words: "Customer C-00001 DEMO Pune Precision Dies Pvt Ltd". */
  recordLabel?: string;
  tableLabel?: string;
}

/** Masked, then in words (people by name, parties by code and name, India time, no internal ids). */
async function inWords(db: Db, rows: Entry[]): Promise<Entry[]> {
  const masked = rows.map((r) => redact(exactChanges(r)));
  const words = await readable(db, masked.map((e) => ({ table: e.table_name, record: e.record_id, changes: e.changes })));
  return masked.map((e, i) => ({ ...e, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel, tableLabel: tableWord(e.table_name) }));
}

function whereClause(f: LogFilter): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    parts.push(sql.replace('?', `$${params.length}`));
  };
  if (f.from) add(`l.at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`, f.from);
  if (f.to) add(`l.at < ((?::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`, f.to);
  if (f.userId) add('l.user_id = ?', f.userId);
  if (f.table) add('l.table_name = ?', f.table);
  if (f.record) add('l.record_id = ?', f.record);
  if (f.q) add(`(l.changes::text ILIKE ? OR coalesce(l.reason, '') ILIKE ? OR l.record_id ILIKE ?)`.replaceAll('?', `$${params.length + 1}`), `%${f.q}%`);
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

/** A bank account number never leaves the server in full in the activity log (V08): last 4 digits only. */
export function redact(e: Entry): Entry {
  if (e.table_name !== 'vendor_bank_account' || !e.changes?.account_number) return e;
  const mask = (v: unknown) => (v === undefined || v === null ? v : `•••• ${String(v).slice(-4)}`);
  const a = e.changes.account_number;
  return { ...e, changes: { ...e.changes, account_number: { ...(a.old !== undefined ? { old: mask(a.old) } : {}), ...(a.new !== undefined ? { new: mask(a.new) } : {}) } } };
}

const SELECT = `SELECT l.id, l.at, u.full_name AS user_name, host(l.ip) AS ip, l.user_agent, l.table_name, l.record_id, l.action, l.changes::text AS changes, l.reason
                FROM erp.activity_log l LEFT JOIN erp.app_user u ON u.id = l.user_id`;

export async function queryLog(db: Db, f: LogFilter, page: number, pageSize: number): Promise<{ entries: Entry[]; total: number }> {
  const w = whereClause(f);
  const total = await db.query<{ n: string }>(`SELECT count(*) AS n FROM erp.activity_log l ${w.sql}`, w.params);
  const { rows } = await db.query<Entry>(`${SELECT} ${w.sql} ORDER BY l.id DESC LIMIT $${w.params.length + 1} OFFSET $${w.params.length + 2}`, [
    ...w.params,
    pageSize,
    (page - 1) * pageSize,
  ]);
  return { entries: await inWords(db, rows), total: Number(total.rows[0]?.n ?? 0) };
}

/** Every matching row, newest first, in batches: exports have no row limit. */
async function* allRows(db: Db, f: LogFilter): AsyncGenerator<Entry> {
  const w = whereClause(f);
  let lastId = Number.MAX_SAFE_INTEGER;
  for (;;) {
    const { rows } = await db.query<Entry>(
      `${SELECT} ${w.sql ? `${w.sql} AND` : 'WHERE'} l.id < $${w.params.length + 1} ORDER BY l.id DESC LIMIT 1000`,
      [...w.params, lastId],
    );
    if (rows.length === 0) return;
    for (const r of await inWords(db, rows)) yield r;
    lastId = rows[rows.length - 1]!.id;
  }
}

const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function changesText(changes: Entry['changes']): string {
  return Object.entries(changes)
    .map(([k, v]) => (v.old === undefined ? `${k}: ${String(v.new)}` : v.new === undefined ? `${k}: ${String(v.old)} (removed)` : `${k}: ${String(v.old)} → ${String(v.new)}`))
    .join('\n');
}

export function registerActivityLogRoutes(app: FastifyInstance): void {
  const filterSchema = {
    type: 'object',
    properties: {
      from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      userId: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      table: { type: 'string', maxLength: 64 },
      record: { type: 'string', maxLength: 200 },
      q: { type: 'string', maxLength: 200 },
      page: { type: 'integer', minimum: 1, maximum: 100000 },
      pageSize: { type: 'integer', minimum: 10, maximum: 500 },
    },
  };

  app.get<{ Querystring: LogFilter & { page?: number; pageSize?: number } }>(
    '/activity-log',
    { config: { permission: 'activity.log.view' }, schema: { querystring: filterSchema } },
    async (request) => {
      const { page = 1, pageSize = 50, ...filter } = request.query;
      const result = await queryLog(app.db, filter, page, pageSize);
      return { ...result, page, pageSize };
    },
  );

  app.get('/activity-log/tables', { config: { permission: 'activity.log.view' } }, async () => {
    const { rows } = await app.db.query<{ tgrelid: string }>(
      `SELECT c.relname AS tgrelid FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE t.tgname LIKE '%\\_audit' AND NOT t.tgisinternal ORDER BY 1`,
    );
    return { tables: rows.map((r) => r.tgrelid) };
  });

  app.get<{ Querystring: LogFilter }>(
    '/activity-log/export.xlsx',
    { config: { permission: 'activity.log.view' }, schema: { querystring: filterSchema } },
    async (request, reply) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Activity log');
      ws.columns = [
        { header: 'When (IST)', key: 'at', width: 22 },
        { header: 'Who', key: 'who', width: 20 },
        { header: 'Address', key: 'ip', width: 16 },
        { header: 'Device', key: 'ua', width: 30 },
        { header: 'What', key: 'table', width: 18 },
        { header: 'Record', key: 'record', width: 40 },
        { header: 'Action', key: 'action', width: 10 },
        { header: 'Old → new', key: 'changes', width: 60 },
        { header: 'Reason', key: 'reason', width: 30 },
      ];
      ws.getRow(1).font = { bold: true };
      for await (const r of allRows(app.db, request.query)) {
        ws.addRow({ at: IST.format(r.at), who: r.user_name ?? '', ip: r.ip ?? '', ua: r.user_agent ?? '', table: r.tableLabel ?? r.table_name, record: r.recordLabel ?? r.record_id, action: r.action, changes: changesText(r.changes), reason: r.reason ?? '' });
      }
      const buffer = await wb.xlsx.writeBuffer();
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', 'attachment; filename="activity-log.xlsx"')
        .send(Buffer.from(buffer));
    },
  );

  app.get<{ Querystring: LogFilter }>(
    '/activity-log/export.pdf',
    { config: { permission: 'activity.log.view' }, schema: { querystring: filterSchema } },
    async (request, reply) => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, info: { Title: 'Activity log' } });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

      doc.fontSize(14).text('SUMAN STEELS ERP — Activity log', { continued: false });
      doc.fontSize(9).fillColor('#555').text(`Made ${IST.format(app.clock.now())} (IST). Newest first.`).fillColor('#000').moveDown(0.5);
      const cols = [
        { label: 'When (IST)', w: 100 },
        { label: 'Who', w: 80 },
        { label: 'Record', w: 100 },
        { label: 'Action', w: 45 },
        { label: 'Old → new', w: 330 },
        { label: 'Reason', w: 110 },
      ];
      const x0 = doc.page.margins.left;
      const header = () => {
        let x = x0;
        doc.font('Helvetica-Bold').fontSize(8);
        for (const c of cols) {
          doc.text(c.label, x, doc.y, { width: c.w, continued: false, lineBreak: false });
          x += c.w;
        }
        doc.moveDown(0.8);
        doc.font('Helvetica').fontSize(8);
      };
      header();
      for await (const r of allRows(app.db, request.query)) {
        const cells = [IST.format(r.at), r.user_name ?? '', r.recordLabel ?? `${r.table_name} ${r.record_id}`, r.action, changesText(r.changes), r.reason ?? ''];
        const height = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: cols[i]!.w - 4 })));
        if (doc.y + height > doc.page.height - doc.page.margins.bottom) {
          doc.addPage();
          header();
        }
        const y = doc.y;
        let x = x0;
        cells.forEach((t, i) => {
          doc.text(t, x, y, { width: cols[i]!.w - 4 });
          x += cols[i]!.w;
        });
        doc.y = y + height + 4;
      }
      doc.end();
      return reply.header('content-type', 'application/pdf').header('content-disposition', 'attachment; filename="activity-log.pdf"').send(await done);
    },
  );
}
