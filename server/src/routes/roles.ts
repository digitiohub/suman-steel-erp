// "What each role may do" (Owner only; every change in the security log)
// and the Owner's alerts.

import type { FastifyInstance } from 'fastify';
import { FlowError } from '../auth/flows.js';
import { logSecurity, requestInfo } from '../auth/log.js';
import { actorOf, withActor } from '../audit.js';

interface PermissionRow {
  key: string;
  description: string;
  group: string;
  sort_order: number;
}

export interface RoleGrid {
  groups: { name: string; permissions: { key: string; description: string }[] }[];
  roles: { key: string; name: string; isOwner: boolean; permissions: string[] }[];
}

export async function loadRoleGrid(app: FastifyInstance): Promise<RoleGrid> {
  const perms = await app.db.query<PermissionRow>('SELECT key, description, "group", sort_order FROM erp.permission ORDER BY sort_order');
  const roles = await app.db.query<{ key: string; name: string; is_owner: boolean; permissions: string[] }>(
    `SELECT r.key, r.name, r.is_owner,
            coalesce(array_agg(rp.permission_key ORDER BY rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}') AS permissions
     FROM erp.role r LEFT JOIN erp.role_permission rp ON rp.role_id = r.id
     GROUP BY r.id ORDER BY r.id`,
  );
  const groups: RoleGrid['groups'] = [];
  for (const p of perms.rows) {
    let g = groups.at(-1);
    if (!g || g.name !== p.group) {
      g = { name: p.group, permissions: [] };
      groups.push(g);
    }
    g.permissions.push({ key: p.key, description: p.description });
  }
  return { groups, roles: roles.rows.map((r) => ({ key: r.key, name: r.name, isOwner: r.is_owner, permissions: r.permissions })) };
}

export function registerRoleRoutes(app: FastifyInstance): void {
  app.get('/roles/permissions', { config: { permission: 'role.manage' } }, async () => loadRoleGrid(app));

  app.put<{ Params: { key: string }; Body: { permissions: string[] } }>(
    '/roles/:key/permissions',
    {
      config: { permission: 'role.manage' },
      schema: {
        params: { type: 'object', required: ['key'], properties: { key: { type: 'string', maxLength: 40 } } },
        body: { type: 'object', required: ['permissions'], properties: { permissions: { type: 'array', items: { type: 'string', maxLength: 60 }, maxItems: 200 } } },
      },
    },
    async (request) => {
      const actor = request.user!;
      const { rows } = await app.db.query<{ id: number; is_owner: boolean }>('SELECT id, is_owner FROM erp.role WHERE key = $1', [request.params.key]);
      const role = rows[0];
      if (!role) throw new FlowError(404, 'No such role.');
      if (role.is_owner) throw new FlowError(400, 'The Owner role always has every permission and cannot be changed.');

      const wanted = [...new Set(request.body.permissions)];
      const known = await app.db.query<{ key: string }>('SELECT key FROM erp.permission WHERE key = ANY($1)', [wanted]);
      const unknown = wanted.filter((k) => !known.rows.some((r) => r.key === k));
      if (unknown.length > 0) throw new FlowError(400, `Unknown permission: ${unknown.join(', ')}`);

      const before = await app.db.query<{ permission_key: string }>('SELECT permission_key FROM erp.role_permission WHERE role_id = $1 ORDER BY 1', [role.id]);
      const now = app.clock.now();
      await withActor(app.db, actorOf(request), async (db) => {
        await db.query('DELETE FROM erp.role_permission WHERE role_id = $1', [role.id]);
        for (const key of wanted) await db.query('INSERT INTO erp.role_permission (role_id, permission_key) VALUES ($1, $2)', [role.id, key]);
        await logSecurity(db, {
          event: 'role_permissions_changed',
          at: now,
          actorId: actor.id,
          ...requestInfo(request),
          detail: { role: request.params.key, from: before.rows.map((r) => r.permission_key), to: [...wanted].sort() },
        });
      });
      return { ok: true };
    },
  );

  // Owner alerts (table from 001_masters.sql). All Owners see the same list.
  app.get<{ Querystring: { all?: boolean } }>(
    '/alerts',
    { config: { permission: 'alerts.view' }, schema: { querystring: { type: 'object', properties: { all: { type: 'boolean' } } } } },
    async (request) => {
      const { rows } = await app.db.query(
        `SELECT id, kind, ref_table, ref_id, message, created_at, seen_at FROM erp.owner_alert
         WHERE $1::boolean OR seen_at IS NULL ORDER BY id DESC LIMIT 200`,
        [request.query.all ?? false],
      );
      return { alerts: rows };
    },
  );

  app.put<{ Params: { id: number } }>(
    '/alerts/:id/seen',
    { config: { permission: 'alerts.view' }, schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } } } } },
    async (request) => {
      const { rowCount } = await app.db.query('UPDATE erp.owner_alert SET seen_at = $2 WHERE id = $1 AND seen_at IS NULL', [request.params.id, app.clock.now()]);
      if (rowCount === 0) throw new FlowError(404, 'No such open alert.');
      return { ok: true };
    },
  );
}
