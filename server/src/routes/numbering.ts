// Numbering and financial years (Owner only) and session limits (Owner only).

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { logSecurity, requestInfo } from '../auth/log.js';
import { isDbRefusal } from '../db.js';
import { listSeries } from '../numbering.js';

export const SESSION_LIMITS = { idleMinutes: { min: 15, max: 240, default: 60 }, absoluteHours: { min: 4, max: 24, default: 12 } };

function today(app: FastifyInstance): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(app.clock.now());
}

export function registerNumberingRoutes(app: FastifyInstance): void {
  app.get('/numbering', { config: { permission: 'owner' } }, async () => {
    const series = await listSeries(app.db, today(app));
    const years = await app.db.query<{ label: string; starts_on: string; ends_on: string; status: string; closed_by_name: string | null; closed_at: Date | null; reopened_by_name: string | null; reopened_at: Date | null; reopen_reason: string | null }>(
      `SELECT y.label, to_char(y.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(y.ends_on, 'YYYY-MM-DD') AS ends_on, y.status,
              u.full_name AS closed_by_name, y.closed_at, r.full_name AS reopened_by_name, y.reopened_at, y.reopen_reason
       FROM erp.financial_year y LEFT JOIN erp.app_user u ON u.id = y.closed_by LEFT JOIN erp.app_user r ON r.id = y.reopened_by
       ORDER BY y.starts_on DESC`,
    );
    return { series, years: years.rows, today: today(app), currentYear: await currentYearLabel(app) };
  });

  // The go-live starting number of a continuing series: once, then locked.
  app.put<{ Params: { key: string }; Body: { lastUsed: number } }>(
    '/numbering/:key/start',
    {
      config: { permission: 'owner' },
      schema: {
        params: { type: 'object', required: ['key'], properties: { key: { type: 'string', maxLength: 40 } } },
        body: { type: 'object', required: ['lastUsed'], properties: { lastUsed: { type: 'integer', minimum: 0, maximum: 999999999 } } },
      },
    },
    async (request) => {
      await withActor(app.db, actorOf(request, `Go-live start of ${request.params.key} set to ${request.body.lastUsed}`), async (db) => {
        await db.query('SELECT erp.set_series_start($1, $2)', [request.params.key, request.body.lastUsed]);
      }).catch(rethrow);
      return { ok: true };
    },
  );

  // Only an Owner closes a year. Reopening needs a reason and alerts every Owner (owner decision, 12 Oct 2026).
  app.post<{ Params: { label: string }; Body: { status: 'open' | 'closed'; reason?: string } }>(
    '/financial-years/:label/status',
    {
      config: { permission: 'owner' },
      schema: {
        params: { type: 'object', required: ['label'], properties: { label: { type: 'string', pattern: '^\\d{2}-\\d{2}$' } } },
        body: {
          type: 'object',
          required: ['status'],
          properties: { status: { type: 'string', enum: ['open', 'closed'] }, reason: { type: 'string', maxLength: 500 } },
        },
      },
    },
    async (request) => {
      const actor = request.user!;
      const { label } = request.params;
      const { status } = request.body;
      const reason = request.body.reason?.trim() ?? '';
      if (status === 'open' && !reason) throw new FlowError(400, 'Give a reason for reopening the year.');
      const { rowCount } = await withActor(app.db, actorOf(request, status === 'closed' ? `Financial year ${label} closed` : `Financial year ${label} reopened: ${reason}`), (db) =>
        status === 'closed'
          ? db.query(`UPDATE erp.financial_year SET status = 'closed', closed_by = $2 WHERE label = $1 AND status = 'open'`, [label, actor.id])
          : db.query(`UPDATE erp.financial_year SET status = 'open', reopened_by = $2, reopen_reason = $3 WHERE label = $1 AND status = 'closed'`, [label, actor.id, reason]),
      ).catch(rethrow);
      if (rowCount === 0) throw new FlowError(404, `No financial year ${label} is ${status === 'closed' ? 'open' : 'closed'}.`);
      return { ok: true };
    },
  );

  app.get('/settings/session-limits', { config: { permission: 'owner' } }, async () => {
    const { rows } = await app.db.query<{ key: string; value: number }>(`SELECT key, value FROM erp.app_setting WHERE key IN ('session_idle_minutes', 'session_absolute_hours')`);
    return {
      idleMinutes: rows.find((r) => r.key === 'session_idle_minutes')?.value ?? SESSION_LIMITS.idleMinutes.default,
      absoluteHours: rows.find((r) => r.key === 'session_absolute_hours')?.value ?? SESSION_LIMITS.absoluteHours.default,
      limits: SESSION_LIMITS,
    };
  });

  app.put<{ Body: { idleMinutes: number; absoluteHours: number } }>(
    '/settings/session-limits',
    {
      config: { permission: 'owner' },
      schema: { body: { type: 'object', required: ['idleMinutes', 'absoluteHours'], properties: { idleMinutes: { type: 'integer' }, absoluteHours: { type: 'integer' } } } },
    },
    async (request) => {
      const { idleMinutes, absoluteHours } = request.body;
      if (idleMinutes < SESSION_LIMITS.idleMinutes.min || idleMinutes > SESSION_LIMITS.idleMinutes.max) {
        throw new FlowError(400, `Idle minutes must be between ${SESSION_LIMITS.idleMinutes.min} and ${SESSION_LIMITS.idleMinutes.max}.`);
      }
      if (absoluteHours < SESSION_LIMITS.absoluteHours.min || absoluteHours > SESSION_LIMITS.absoluteHours.max) {
        throw new FlowError(400, `Absolute hours must be between ${SESSION_LIMITS.absoluteHours.min} and ${SESSION_LIMITS.absoluteHours.max}.`);
      }
      const actor = request.user!;
      const now = app.clock.now();
      await withActor(app.db, actorOf(request, 'Session limits changed'), async (db) => {
        const before = await db.query<{ key: string; value: number }>(`SELECT key, value FROM erp.app_setting WHERE key IN ('session_idle_minutes', 'session_absolute_hours')`);
        await db.query(`UPDATE erp.app_setting SET value = $1::jsonb, updated_at = $2, updated_by = $3 WHERE key = 'session_idle_minutes'`, [String(idleMinutes), now, actor.id]);
        await db.query(`UPDATE erp.app_setting SET value = $1::jsonb, updated_at = $2, updated_by = $3 WHERE key = 'session_absolute_hours'`, [String(absoluteHours), now, actor.id]);
        await logSecurity(db, {
          event: 'session_limits_changed',
          at: now,
          actorId: actor.id,
          ...requestInfo(request),
          detail: { from: Object.fromEntries(before.rows.map((r) => [r.key, r.value])), to: { session_idle_minutes: idleMinutes, session_absolute_hours: absoluteHours } },
        });
      }).catch(rethrow);
      return { ok: true };
    },
  );
}

async function currentYearLabel(app: FastifyInstance): Promise<string> {
  const { rows } = await app.db.query<{ label: string }>('SELECT erp.financial_year_label($1::date) AS label', [today(app)]);
  return rows[0]!.label;
}

function rethrow(err: unknown): never {
  if (isDbRefusal(err) || (err instanceof Error && /locked|closed|Only an Owner|needs a reason|already been issued|no go-live/.test(err.message))) {
    throw new FlowError(409, (err as Error).message.replace(/^.*?:\s*/, '').trim() || 'The database refused this change.');
  }
  throw err;
}
