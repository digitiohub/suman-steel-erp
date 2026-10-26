// Owner's changes of 24 Oct 2026 for customers and vendors alike:
//   - "Replaced by": the old record becomes inactive and points to the new one (2A-REPL)
//   - correcting a GSTIN typed wrongly, before the party is used on any document (2A-REPL)
//   - a similar name is a warning for customers too (C06, V04 style)
//   - a vendor made active again is approved by an Owner or the Accounts head (V06)

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { assertDifferentPerson } from '../auth/makerChecker.js';
import { decisionBody, lockRequestTarget, requireReviewed } from '../review.js';
import { FieldsError, loadStates, rethrowDb } from '../parties/common.js';
import { similarParties } from '../parties/identity.js';
import { clean, gstinProblem, normaliseGstin } from '../parties/rules.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
type Kind = 'customer' | 'vendor';
const TABLE: Record<Kind, string> = { customer: 'erp.customer', vendor: 'erp.vendor' };
const NOUN: Record<Kind, string> = { customer: 'customer', vendor: 'vendor' };

export function registerPartyChangeRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { name: string; except?: number } }>(
    '/customers/check',
    { config: { permission: 'customer.view' }, schema: { querystring: { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 200 }, except: id } } } },
    async (request) => ({ similar: await similarParties(app.db, 'customer', request.query.name, request.query.except ?? null) }),
  );

  for (const kind of ['customer', 'vendor'] as const) {
    const base = `/${kind}s/:id`;

    // "Replaced by → new code", with a reason. Only an Owner or the Accounts head marks it (owner, 24 Oct 2026);
    // the old record becomes inactive at once. An unregistered party that later registers is handled this way too.
    app.post<{ Params: { id: number }; Body: { replacedById: number; reason: string } }>(
      `${base}/replace`,
      {
        config: { permission: 'master.approve' },
        schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['replacedById', 'reason'], properties: { replacedById: id, reason: { type: 'string', maxLength: 500 } } } },
      },
      async (request) => {
        const reason = clean(request.body.reason);
        if (!reason) throw new FieldsError({ reason: 'Give the reason, for example “GSTIN changed from 27… to 27…”.' });
        const { id: oldId } = request.params;
        const newId = request.body.replacedById;
        if (oldId === newId) throw new FieldsError({ replacedById: `A ${NOUN[kind]} cannot replace itself.` });
        await withActor(app.db, actorOf(request, `Replaced: ${reason}`), async (db) => {
          const rows = await db.query<{ id: number; code: string; status: string; replaced_by_id: number | null }>(
            `SELECT id, code, status, replaced_by_id FROM ${TABLE[kind]} WHERE id = ANY ($1) FOR UPDATE`,
            [[oldId, newId]],
          );
          const old = rows.rows.find((r) => r.id === oldId);
          const repl = rows.rows.find((r) => r.id === newId);
          if (!old) throw new FlowError(404, `No such ${NOUN[kind]}.`);
          if (old.replaced_by_id) throw new FlowError(409, `This ${NOUN[kind]} is already marked as replaced.`);
          if (!repl) throw new FieldsError({ replacedById: `Choose the new ${NOUN[kind]} that replaces this one.` });
          if (repl.status !== 'active' || repl.replaced_by_id) throw new FieldsError({ replacedById: `${repl.code} is not active, so it cannot replace this one.` });
          await db.query(`UPDATE ${TABLE[kind]} SET status = 'inactive', status_reason = $2, replaced_by_id = $3 WHERE id = $1`, [oldId, `Replaced by ${repl.code}: ${reason}`, newId]);
        }).catch(rethrowDb);
        return { ok: true };
      },
    );

    // A GSTIN typed wrongly: corrected by an Owner or the Accounts head, with a reason, only before first use.
    app.post<{ Params: { id: number }; Body: { gstin: string; reason: string } }>(
      `${base}/correct-gstin`,
      {
        config: { permission: 'master.approve' },
        schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['gstin', 'reason'], properties: { gstin: { type: 'string', maxLength: 30 }, reason: { type: 'string', maxLength: 500 } } } },
      },
      async (request) => {
        const gstin = normaliseGstin(request.body.gstin);
        const reason = clean(request.body.reason);
        const errors: Record<string, string> = {};
        const states = await loadStates(app.db);
        const problem = gstinProblem(gstin, new Set(states.map((s) => s.code)));
        if (problem) errors.gstin = problem;
        if (!reason) errors.reason = 'Give a reason for the correction.';
        if (Object.keys(errors).length) throw new FieldsError(errors);
        await withActor(app.db, actorOf(request, `GSTIN corrected: ${reason}`), async (db) => {
          const cur = await db.query<{ gstin: string | null }>(`SELECT gstin FROM ${TABLE[kind]} WHERE id = $1 FOR UPDATE`, [request.params.id]);
          if (!cur.rows[0]) throw new FlowError(404, `No such ${NOUN[kind]}.`);
          if (!cur.rows[0].gstin) throw new FlowError(409, `This ${NOUN[kind]} is unregistered; a GSTIN typo can only be corrected on a registered one.`);
          if (cur.rows[0].gstin === gstin) throw new FieldsError({ gstin: 'This is the GSTIN it already has.' });
          const other = await db.query<{ code: string; legal_name: string }>(`SELECT code, legal_name FROM ${TABLE[kind]} WHERE gstin = $1`, [gstin]);
          if (other.rows[0]) throw new FieldsError({ gstin: `This GSTIN already belongs to ${other.rows[0].legal_name} (${other.rows[0].code}).` });
          const used = await db.query<{ why: string | null }>('SELECT erp.party_in_use($1, $2) AS why', [kind, request.params.id]);
          if (used.rows[0]!.why) throw new FlowError(409, `The GSTIN cannot be corrected: ${used.rows[0]!.why}. Add the new ${NOUN[kind]} and mark this one “Replaced by”.`);
          await db.query(`SELECT set_config('erp.gstin_correction', $1, true)`, [`${kind}:${request.params.id}`]);
          await db.query(`UPDATE ${TABLE[kind]} SET gstin = $2, pan = $3, state_code = $4 WHERE id = $1`, [request.params.id, gstin, gstin.slice(2, 12), gstin.slice(0, 2)]);
          await db.query(`SELECT set_config('erp.gstin_correction', '', true)`);
        }).catch(rethrowDb);
        return { ok: true };
      },
    );
  }

  // V06 (owner, 24 Oct 2026): a request to make a vendor active again, decided by an Owner or the Accounts head.
  for (const decision of ['approve', 'reject'] as const) {
    app.post<{ Params: { id: number }; Body: { note?: string; version?: string } }>(
      `/vendor-requests/:id/${decision}`,
      { config: { permission: 'master.approve' }, schema: { params: { type: 'object', properties: { id } }, body: decisionBody } },
      async (request) => {
        const user = request.user!;
        const note = clean(request.body?.note) || null;
        if (decision === 'reject' && !note) throw new FieldsError({ note: 'Say why the request is rejected.' });
        await withActor(app.db, actorOf(request, note ? `${decision === 'approve' ? 'Approved' : 'Rejected'}: ${note}` : 'Approved'), async (db) => {
          const r = await db.query<{ entity: string; entity_id: number; kind: string; requested_by: number; status: string }>(
            'SELECT entity, entity_id, kind, requested_by, status FROM erp.change_request WHERE id = $1 FOR UPDATE',
            [request.params.id],
          );
          const cr = r.rows[0];
          if (!cr || cr.entity !== 'vendor') throw new FlowError(404, 'No such request.');
          if (cr.status !== 'pending') throw new FlowError(409, 'This request was already decided.');
          assertDifferentPerson(cr.requested_by, user);
          await lockRequestTarget(db, cr);
          await requireReviewed(db, 'change_request', request.params.id, request.body?.version);
          await db.query('UPDATE erp.change_request SET status = $2, decided_by = $3, decided_at = $4, decision_note = $5 WHERE id = $1', [
            request.params.id,
            decision === 'approve' ? 'approved' : 'rejected',
            user.id,
            app.clock.now(),
            note,
          ]);
          if (decision === 'approve' && cr.kind === 'reactivate') {
            await db.query(`UPDATE erp.vendor SET status = 'active', status_reason = NULL WHERE id = $1`, [cr.entity_id]);
          }
        }).catch(rethrowDb);
        return { ok: true };
      },
    );
  }
}
