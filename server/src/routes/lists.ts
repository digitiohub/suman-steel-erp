// The editable lists (owner, 25 Oct 2026): customer categories, contact
// designations and vendor types. Everyone signed in reads them (the forms pick
// from them); only holders of master.list.manage (Owners, Accounts head) add,
// rename, deactivate or reactivate an entry. Entries are never deleted. Every
// change is in the activity log (010_owner_field_review.sql: enable_audit).

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { FieldsError, rethrowDb } from '../parties/common.js';
import { LIST_WORDS, LISTS, USE_WORDS, VENDOR_TYPE_USES, type ListKind } from '../parties/lists.js';
import { clean, type FieldErrors } from '../parties/rules.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const entryBody = {
  type: 'object',
  properties: {
    name: { type: 'string', maxLength: 200 },
    uses: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 40 } },
  },
};
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 } } };

function checkEntry(list: ListKind, body: { name?: string; uses?: string[] }): { name: string; uses: string[] } {
  const errors: FieldErrors = {};
  const name = clean(body.name);
  if (!name) errors.name = 'Enter the name.';
  else if (name.length > 80) errors.name = 'The name is too long (80 characters at most).';
  const uses = [...new Set(body.uses ?? [])];
  if (list === 'vendor_type') {
    if (uses.length === 0) errors.uses = 'Tick where this vendor type may be used: at least one.';
    else if (uses.some((u) => !(VENDOR_TYPE_USES as readonly string[]).includes(u))) errors.uses = 'Choose the uses from the list shown.';
  } else if (uses.length) errors.uses = `A ${LIST_WORDS[list].one} has no uses.`;
  if (Object.keys(errors).length) throw new FieldsError(errors);
  return { name, uses: list === 'vendor_type' ? VENDOR_TYPE_USES.filter((u) => uses.includes(u)) : [] };
}

async function sameName(app: FastifyInstance, list: ListKind, name: string, exceptId: number | null): Promise<string | null> {
  const { rows } = await app.db.query<{ name: string; is_active: boolean }>(
    'SELECT name, is_active FROM erp.list_entry WHERE list = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3',
    [list, name, exceptId],
  );
  const r = rows[0];
  if (!r) return null;
  return r.is_active ? `“${r.name}” is already in this list.` : `“${r.name}” is already in this list, deactivated: make it active again instead.`;
}

export function registerListRoutes(app: FastifyInstance): void {
  // Every list with its entries, and how many records use each entry.
  app.get('/lists', { config: { permission: 'signed_in' } }, async () => {
    const { rows } = await app.db.query(
      `SELECT e.id, e.list, e.name, e.uses, e.system_key AS "systemKey", e.is_active AS "isActive", e.status_reason AS "statusReason", e.sort_order AS "sortOrder",
              CASE e.list
                WHEN 'customer_category' THEN (SELECT count(*)::int FROM erp.customer c WHERE c.category_id = e.id)
                WHEN 'contact_designation' THEN (SELECT count(*)::int FROM erp.contact c WHERE c.designation_id = e.id)
                WHEN 'vehicle_type' THEN (SELECT count(*)::int FROM erp.vendor_vehicle v WHERE v.vehicle_type_id = e.id)
                WHEN 'enquiry_source' THEN (SELECT count(*)::int FROM erp.enquiry q WHERE q.source_id = e.id)
                WHEN 'lost_reason' THEN (SELECT count(*)::int FROM erp.enquiry q WHERE q.lost_reason_id = e.id)
                WHEN 'steel_condition' THEN (SELECT count(*)::int FROM erp.rfq_line q WHERE q.condition_wanted = e.name)
                ELSE (SELECT count(*)::int FROM erp.vendor v WHERE e.id = ANY (v.type_ids)) END AS "usedBy"
         FROM erp.list_entry e ORDER BY e.list, e.sort_order, lower(e.name)`,
    );
    return {
      lists: LISTS.map((key) => ({ key, title: LIST_WORDS[key].title, one: LIST_WORDS[key].one, entries: rows.filter((r) => r.list === key) })),
      uses: VENDOR_TYPE_USES.map((key) => ({ key, label: USE_WORDS[key] })),
    };
  });

  // The people who can be chosen as a customer's sales person: active ERP users (owner, 25 Oct 2026).
  app.get('/lists/sales-people', { config: { permission: 'customer.view' } }, async () => {
    const { rows } = await app.db.query(`SELECT id, full_name AS name FROM erp.app_user WHERE is_active ORDER BY full_name`);
    return { people: rows };
  });

  app.get('/lists/countries', { config: { permission: 'signed_in' } }, async () => {
    const { rows } = await app.db.query(`SELECT code, name FROM erp.country ORDER BY name`);
    return { countries: rows };
  });

  app.post<{ Params: { list: ListKind }; Body: { name?: string; uses?: string[] } }>(
    '/lists/:list',
    { config: { permission: 'master.list.manage' }, schema: { params: { type: 'object', required: ['list'], properties: { list: { type: 'string', enum: [...LISTS] } } }, body: entryBody } },
    async (request, reply) => {
      const { list } = request.params;
      const entry = checkEntry(list, request.body);
      const clash = await sameName(app, list, entry.name, null);
      if (clash) throw new FieldsError({ name: clash });
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.list_entry (list, name, uses, sort_order, created_by, created_at)
           SELECT $1, $2, $3, coalesce(max(sort_order), 0) + 1, $4, $5 FROM erp.list_entry WHERE list = $1 RETURNING id`,
          [list, entry.name, entry.uses, request.user!.id, app.clock.now()],
        );
        return r.rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  // Rename (and, for a vendor type, change where it may be used). Records keep pointing to the same entry.
  app.put<{ Params: { id: number }; Body: { name?: string; uses?: string[] } }>(
    '/list-entries/:id',
    { config: { permission: 'master.list.manage' }, schema: { params: { type: 'object', properties: { id } }, body: entryBody } },
    async (request) => {
      const cur = await app.db.query<{ list: ListKind; system_key: string | null; uses: string[] }>('SELECT list, system_key, uses FROM erp.list_entry WHERE id = $1', [request.params.id]);
      const row = cur.rows[0];
      if (!row) throw new FlowError(404, 'No such list entry.');
      const entry = checkEntry(row.list, { name: request.body.name, uses: request.body.uses ?? row.uses });
      if (row.system_key === 'transporter' && !entry.uses.includes('freight')) {
        throw new FieldsError({ uses: 'The Transporter type runs the Transporters list, freight contracts and vehicles: it stays used for freight.' });
      }
      const clash = await sameName(app, row.list, entry.name, request.params.id);
      if (clash) throw new FieldsError({ name: clash });
      await withActor(app.db, actorOf(request), (db) => db.query('UPDATE erp.list_entry SET name = $2, uses = $3 WHERE id = $1', [request.params.id, entry.name, entry.uses])).catch(rethrowDb);
      return { ok: true };
    },
  );

  // Deactivated: no longer offered for a new choice; the records that carry it keep it. Never deleted.
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/list-entries/:id/deactivate',
    { config: { permission: 'master.list.manage' }, schema: { params: { type: 'object', properties: { id } }, body: reasonBody } },
    async (request) => {
      const reason = clean(request.body.reason);
      if (!reason) throw new FieldsError({ reason: 'Give a reason for deactivating it.' });
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await db.query<{ system_key: string | null; is_active: boolean }>('SELECT system_key, is_active FROM erp.list_entry WHERE id = $1 FOR UPDATE', [request.params.id]);
        const row = cur.rows[0];
        if (!row) throw new FlowError(404, 'No such list entry.');
        if (!row.is_active) throw new FlowError(409, 'This entry is already deactivated.');
        if (row.system_key === 'transporter') throw new FlowError(409, 'The Transporter type runs the Transporters list, freight contracts and vehicles: it can be renamed, but never deactivated.');
        await db.query('UPDATE erp.list_entry SET is_active = false, status_reason = $2 WHERE id = $1', [request.params.id, reason]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { reason?: string } }>(
    '/list-entries/:id/activate',
    { config: { permission: 'master.list.manage' }, schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', properties: { reason: { type: 'string', maxLength: 500 } } } } },
    async (request) => {
      const reason = clean(request.body?.reason) || null;
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.list_entry SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active', [request.params.id]);
        if (r.rowCount === 0) throw new FlowError(409, 'This entry is already active, or does not exist.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );
}
