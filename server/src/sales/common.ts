// What the sales, money and workshop modules share: the schemas, a list with its Excel copy from one definition, the
// "one step of a document" route, and the check of a sales line. Amounts and weights travel as text (CLAUDE.md).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook, type Column } from '../parties/excel.js';
import { clean } from '../parties/rules.js';
import { idOf, isoDate, needReason } from '../purchase/lines.js';
import { decimalField } from '../routes/purchaseBills.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
export const idParams = { type: 'object', properties: { id } };
export const anyObject = { type: 'object', maxProperties: 60 };
const listQuery = {
  type: 'object',
  properties: { q: { type: 'string', maxLength: 100 }, page: { type: 'integer', minimum: 1, maximum: 100000 }, pageSize: { type: 'integer', minimum: 5, maximum: 200 } },
  additionalProperties: true,
};

export type Errors = Record<string, string>;
export type Body = Record<string, unknown>;

export function throwIfAny(errors: Errors): void {
  if (Object.keys(errors).length > 0) throw new FieldsError(errors, `Some details need correcting — ${Object.values(errors).slice(0, 3).join(' ')}`);
}
/** Text of at most `max` characters, or null. */
export function textField(v: unknown, max: number, label: string, errors: Errors, key: string, required = false): string | null {
  const t = clean(v) || null;
  if (!t && required) errors[key] = `Enter the ${label}.`;
  if (t && t.length > max) errors[key] = `The ${label} is longer than ${max} characters.`;
  return t;
}
export function dateField(v: unknown, label: string, errors: Errors, key: string, required = false): string | null {
  if (v === null || v === undefined || v === '') {
    if (required) errors[key] = `Enter the ${label}.`;
    return null;
  }
  const d = isoDate(v);
  if (!d) errors[key] = `The ${label} is not a date.`;
  return d;
}
export const rupeesField = (v: unknown, label: string, errors: Errors, key: string, required = false) => decimalField(v, 2, label, errors, key, required);
export const kgField = (v: unknown, label: string, errors: Errors, key: string, required = false) => decimalField(v, 3, label, errors, key, required);
export function oneOf<T extends string>(v: unknown, of: readonly T[], label: string, errors: Errors, key: string, required = false): T | null {
  const t = clean(v);
  if (!t) {
    if (required) errors[key] = `Choose the ${label}.`;
    return null;
  }
  if (!of.includes(t as T)) errors[key] = `Choose the ${label} from the list.`;
  return t as T;
}
export function idField(v: unknown, label: string, errors: Errors, key: string, required = false): number | null {
  if (v === null || v === undefined || v === '') {
    if (required) errors[key] = `Choose the ${label}.`;
    return null;
  }
  const n = idOf(v);
  if (!n) errors[key] = `Choose the ${label} from the list.`;
  return n;
}

export interface ListSpec {
  path: string;
  permission: string;
  /** The name of the rows in the reply: "orders". */
  key: string;
  /** The columns, as a SELECT list; dates and decimals already as text. */
  columns: string;
  from: string;
  /** Columns searched by the search box (SQL). */
  search: string[];
  /** Each status filter → its SQL condition. */
  statuses?: Record<string, string>;
  /** Other filters by id: query key → SQL column. */
  ids?: Record<string, string>;
  /** The date the "from"/"to" filters look at (SQL). */
  date?: string;
  order: string;
  excel: Column[];
  file: string;
  finish?: (rows: Record<string, unknown>[], request: FastifyRequest) => Record<string, unknown>[];
  extra?: (request: FastifyRequest) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

/** GET <path> (a page of rows) and GET <path>/export.xlsx (every row), from one definition, so they always agree. */
export function registerList(app: FastifyInstance, s: ListSpec): void {
  function where(q: Record<string, string | undefined>): { sql: string; params: unknown[] } {
    const params: unknown[] = [];
    const parts: string[] = [];
    const text = clean(q.q);
    if (text) {
      params.push(likePattern(text));
      parts.push(`(${s.search.map((c) => `${c} ILIKE $${params.length}`).join(' OR ')})`);
    }
    if (q.status && s.statuses?.[q.status]) parts.push(`(${s.statuses[q.status]})`);
    for (const [k, col] of Object.entries(s.ids ?? {})) {
      const n = idOf(q[k]);
      if (n) {
        params.push(n);
        parts.push(`${col} = $${params.length}`);
      }
    }
    for (const [k, op] of [['from', '>='], ['to', '<=']] as const) {
      const d = s.date ? isoDate(q[k]) : null;
      if (d) {
        params.push(d);
        parts.push(`${s.date} ${op} $${params.length}::date`);
      }
    }
    return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
  }
  app.get<{ Querystring: Record<string, string> & { page?: number; pageSize?: number } }>(s.path, { config: { permission: s.permission }, schema: { querystring: listQuery } }, async (request) => {
    const { page, pageSize } = paging(request.query);
    const w = where(request.query);
    const [rows, total, extra] = await Promise.all([
      app.db.query(`SELECT ${s.columns} FROM ${s.from} ${w.sql} ORDER BY ${s.order} LIMIT $${w.params.length + 1} OFFSET $${w.params.length + 2}`, [...w.params, pageSize, (page - 1) * pageSize]),
      app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${s.from} ${w.sql}`, w.params),
      s.extra?.(request) ?? {},
    ]);
    return { [s.key]: s.finish ? s.finish(rows.rows, request) : rows.rows, total: total.rows[0]!.n, page, pageSize, ...extra };
  });
  app.get<{ Querystring: Record<string, string> }>(`${s.path}/export.xlsx`, { config: { permission: s.permission }, schema: { querystring: listQuery } }, async (request, reply) => {
    const w = where(request.query);
    const { rows } = await app.db.query(`SELECT ${s.columns} FROM ${s.from} ${w.sql} ORDER BY ${s.order}`, w.params);
    return sendWorkbook(reply, `${s.file}.xlsx`, s.file.replaceAll('-', ' '), s.excel, s.finish ? s.finish(rows, request) : rows);
  });
}

/** One step of a document: POST <base>/:id/<step>, in one transaction with the person and the reason recorded. */
export function stepsOf(app: FastifyInstance, base: string) {
  return (path: string, permission: string, work: (db: pg.PoolClient, docId: number, request: FastifyRequest<{ Params: { id: number }; Body: Body }>, reason: string) => Promise<unknown>, reasonFor?: string) =>
    app.post<{ Params: { id: number }; Body: Body }>(`${base}/:id/${path}`, { config: { permission }, schema: { params: idParams } }, async (request) => {
      const reason = reasonFor ? needReason(request.body?.reason, reasonFor) : null;
      if (reason && reason.length > 300) throw new FieldsError({ reason: 'The reason is longer than 300 characters.' });
      return (await withActor(app.db, actorOf(request, reason), (db) => work(db, request.params.id, request, reason ?? '')).catch(rethrowDb)) ?? { ok: true };
    });
}

/** An UPDATE that must find its row, else a plain refusal. */
export async function must(db: pg.PoolClient | Db, sql: string, params: unknown[], refusal: string): Promise<pg.QueryResult> {
  const r = await db.query(sql, params);
  if (r.rowCount === 0) throw new FlowError(409, refusal);
  return r;
}

export async function alertOwner(db: pg.PoolClient, kind: string, table: string, ref: number, text: string): Promise<void> {
  await db.query(`INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ($1, $2, $3, $4)`, [kind, table, ref, text.slice(0, 2000)]);
}

export const FREIGHT = ['paid', 'to_pay', 'ex_works', 'door'] as const;
export const FREIGHT_LABELS: Record<string, string> = { paid: 'Paid', to_pay: 'To-Pay', ex_works: 'Ex-works', door: 'Door delivery' };
