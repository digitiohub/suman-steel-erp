// Tax, GST and Tally masters (Phase 2b1): company settings (G01, G13), HSN/SAC
// codes and dated GST rates (G04–G06), charges and the CA's confirmation (G07,
// G08, G10, G11, Purchase F01), Tally ledgers (C14, TL04, TL05), the GST ledger
// mapping (G09, G12, G14) and Tally stock items (P14, TL06).
//
// Everyone signed in sees these masters (later forms pick from them). Changes:
//   tax.edit          Owners, Accounts head, Accounts, Sales (owner, 25 Oct 2026)
//   tax.approve       Owners, Accounts head — confirm the GST ledger mapping
//   company.settings  Owners — company settings; the CA's confirmation of a charge, and reopening it
// Nothing here is ever deleted: codes, charges and stock items are deactivated
// with a reason; rate lines and mappings are never removed.

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { companyId, FieldsError, likePattern, paging, rethrowDb } from '../parties/common.js';
import { sendWorkbook } from '../parties/excel.js';
import { clean, type FieldErrors } from '../parties/rules.js';
import {
  checkCharge,
  checkCode,
  checkRateLine,
  checkStockItem,
  dayLabel,
  GST_HEADS,
  GST_RATES,
  HEAD_LABELS,
  headClass,
  headSide,
  loadTaxLookups,
  lockedChanges,
  OTHER_HEADS,
  parseDay,
  parseRate,
  rateLabel,
  rateOrderProblem,
  UNITS,
  type TaxHead,
} from '../tax/rules.js';
import { addRateLine, approveRateLine, insertCharge, insertCode, insertStockItem, recordHistory, USABLE, withdrawRateLine } from '../tax/store.js';
import { may } from './customers.js';
import { changedSinceOpened, decisionBody, requireReviewed } from '../review.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 } } };
// A decision with a reason, on what the person saw (owner, 26 Oct 2026).
const reasonVersionBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 }, version: { type: 'string', maxLength: 100 } } };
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

export function registerTaxRoutes(app: FastifyInstance): void {
  // ---------- company settings (G01, G13) ----------

  app.get('/company', { config: { permission: 'signed_in' } }, async (request) => {
    const { rows } = await app.db.query(
      `SELECT c.name, c.gstin, c.state_code AS "stateCode", s.name AS "stateName", c.round_off_ledger_id::int AS "roundOffLedgerId",
              t.name AS "roundOffLedger", c.gst_ledgers_rate_wise AS "gstLedgersRateWise"
         FROM erp.company c JOIN erp.gst_state s ON s.code = c.state_code LEFT JOIN erp.tally_ledger t ON t.id = c.round_off_ledger_id
        ORDER BY c.id LIMIT 1`,
    );
    return { company: rows[0], may: { edit: may(request, 'company.settings'), history: may(request, 'activity.log.view') } };
  });

  app.get('/company/history', { config: { permission: 'activity.log.view' } }, async () => ({
    entries: await recordHistory(app.db, 'company', await companyId(app.db)),
  }));

  // The GSTIN is never sent or changed here: it comes from setup (G01).
  app.put<{ Body: { name?: unknown; roundOffLedgerId?: unknown; gstLedgersRateWise?: unknown } }>(
    '/company',
    { config: { permission: 'company.settings' }, schema: { body: anyObject } },
    async (request) => {
      const errors: FieldErrors = {};
      const name = clean(request.body.name);
      if (!name) errors.name = 'Enter the company name.';
      else if (name.length > 200) errors.name = 'The name is too long (200 characters at most).';
      const ledgerId = request.body.roundOffLedgerId ?? null;
      if (ledgerId !== null) {
        const l = Number.isSafeInteger(ledgerId) ? (await loadTaxLookups(app.db)).ledgers.get(ledgerId as number) : undefined;
        if (!l) errors.roundOffLedgerId = 'Choose the round-off ledger from the Tally ledgers.';
        else if (l.party) errors.roundOffLedgerId = `“${l.name}” belongs to the ${l.party}: pick your round-off ledger instead (TL04).`;
      }
      if (typeof request.body.gstLedgersRateWise !== 'boolean') errors.gstLedgersRateWise = 'Say whether your GST ledgers are kept rate-wise.';
      if ('gstin' in (request.body as object)) errors.gstin = 'Our GSTIN is set when the system is set up and is never typed here (G01).';
      if (Object.keys(errors).length) throw new FieldsError(errors);
      const company = await companyId(app.db);
      await withActor(app.db, actorOf(request), (db) =>
        db.query('UPDATE erp.company SET name = $2, round_off_ledger_id = $3, gst_ledgers_rate_wise = $4 WHERE id = $1', [company, name, ledgerId, request.body.gstLedgersRateWise]),
      ).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- HSN / SAC codes and their GST rates (G04–G06) ----------

  // The list, and the same list in Excel ("Export to Excel": every matching row).
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; kind?: string; status?: string; page?: number; pageSize?: number } }>(
      all ? '/hsn-codes/export.xlsx' : '/hsn-codes',
      { config: { permission: 'signed_in' }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const kind = request.query.kind === 'HSN' || request.query.kind === 'SAC' ? request.query.kind : null;
        const status = ['provisional', 'verified', 'inactive'].includes(request.query.status ?? '') ? request.query.status! : null;
        const where = `($1 = '' OR h.code LIKE $2 OR h.description ILIKE $2) AND ($3::text IS NULL OR h.kind = $3)
                       AND ($4::text IS NULL OR ($4 = 'inactive' AND NOT h.is_active) OR (h.is_active AND h.status = $4))`;
        const args = [q, likePattern(q), kind, status];
        const [list, total] = await Promise.all([
          app.db.query(
            `SELECT h.id::int AS id, h.code, h.kind, h.description, h.status, h.is_active AS "isActive", h.status_reason AS "statusReason",
                    (SELECT r.gst_rate::text FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.effective @> current_date AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL) AS "rateToday",
                    (SELECT count(*)::int FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.withdrawn_at IS NULL) AS "rateLines",
                    EXISTS (SELECT 1 FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.approved_at IS NULL AND r.withdrawn_at IS NULL) AS "rateWaiting",
                    (SELECT count(*)::int FROM erp.charge c WHERE c.sac_id = h.id) + (SELECT count(*)::int FROM erp.tally_stock_item s WHERE s.hsn_id = h.id) AS "usedBy"
               FROM erp.hsn_code h WHERE ${where}
              ORDER BY h.kind, h.code LIMIT $5 OFFSET $6`,
            [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize],
          ),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.hsn_code h WHERE ${where}`, args),
        ]);
        if (all) return sendWorkbook(reply, 'hsn-sac-codes.xlsx', 'HSN SAC codes', [['Code', 'code'], ['HSN or SAC', 'kind'], ['Description', 'description'], ['GST rate today %', 'rateToday'], ['Status', 'status'], ['Active', 'isActive'], ['Reason', 'statusReason'], ['Rate lines', 'rateLines']], list.rows);
        return { codes: list.rows, total: total.rows[0]!.n, page, pageSize, may: { edit: may(request, 'tax.edit'), import: may(request, 'master.import') } };
      },
    );
  }

  app.get<{ Params: { id: number } }>('/hsn-codes/:id', { config: { permission: 'signed_in' }, schema: { params: idParams } }, async (request) => {
    const code = await app.db.query(
      `SELECT h.id::int AS id, h.code, h.kind, h.description, h.status, h.is_active AS "isActive", h.status_reason AS "statusReason",
              vu.full_name AS "verifiedBy", h.verified_at AS "verifiedAt", cu.full_name AS "createdBy", h.created_at AS "createdAt", h.import_batch_id::int AS "importBatchId",
              erp.review_version('hsn_code', h.id) AS version
         FROM erp.hsn_code h LEFT JOIN erp.app_user vu ON vu.id = h.verified_by LEFT JOIN erp.app_user cu ON cu.id = h.created_by
        WHERE h.id = $1`,
      [request.params.id],
    );
    if (!code.rows[0]) throw new FlowError(404, 'No such HSN or SAC code.');
    const rates = await app.db.query(
      `SELECT r.id::int AS id, r.gst_rate::text AS rate, to_char(lower(r.effective), 'YYYY-MM-DD') AS "from",
              to_char(upper(r.effective) - 1, 'YYYY-MM-DD') AS "to", u.full_name AS "createdBy", r.created_at AS "createdAt",
              CASE WHEN r.withdrawn_at IS NOT NULL THEN 'withdrawn' WHEN r.approved_at IS NULL THEN 'proposed' ELSE 'usable' END AS status,
              au.full_name AS "approvedBy", r.approved_at AS "approvedAt", wu.full_name AS "withdrawnBy", r.withdrawn_at AS "withdrawnAt", r.withdraw_reason AS "withdrawReason",
              erp.rate_line_in_use(r.id) AS "usedBy"
         FROM erp.hsn_rate r LEFT JOIN erp.app_user u ON u.id = r.created_by LEFT JOIN erp.app_user au ON au.id = r.approved_by
         LEFT JOIN erp.app_user wu ON wu.id = r.withdrawn_by
        WHERE r.hsn_id = $1 ORDER BY r.withdrawn_at IS NOT NULL, lower(r.effective) DESC, r.id DESC`,
      [request.params.id],
    );
    return {
      code: code.rows[0],
      rates: rates.rows,
      rateChoices: GST_RATES,
      may: { edit: may(request, 'tax.edit'), approve: may(request, 'tax.approve'), withdraw: request.user!.isOwner, history: may(request, 'activity.log.view') },
    };
  });

  app.get<{ Params: { id: number } }>('/hsn-codes/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await recordHistory(app.db, 'hsn_code', request.params.id),
  }));

  // "Rate on a date" (G05, G06): exactly what a document of that date will get — nothing for a provisional code.
  app.get<{ Params: { id: number }; Querystring: { date?: string } }>(
    '/hsn-codes/:id/rate-on',
    { config: { permission: 'signed_in' }, schema: { params: idParams, querystring: { type: 'object', properties: { date: { type: 'string', maxLength: 20 } } } } },
    async (request) => {
      const day = parseDay(request.query.date ?? '');
      if (!day) throw new FieldsError({ date: 'Choose a date.' });
      const { rows } = await app.db.query<{ rate: string | null; status: string; line: string | null; proposal: string | null }>(
        `SELECT erp.gst_rate_on(h.id, $2::date)::text AS rate, h.status,
                (SELECT r.gst_rate::text FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.effective @> $2::date AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL) AS line,
                (SELECT to_char(lower(r.effective), 'YYYY-MM-DD') FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND lower(r.effective) <= $2::date AND r.approved_at IS NULL AND r.withdrawn_at IS NULL) AS proposal
           FROM erp.hsn_code h WHERE h.id = $1`,
        [request.params.id, day],
      );
      const r = rows[0];
      if (!r) throw new FlowError(404, 'No such HSN or SAC code.');
      const waiting = r.proposal ? ` A rate change from ${dayLabel(r.proposal)} is waiting for approval.` : '';
      const why =
        r.rate !== null
          ? waiting.trim() || null
          : r.line !== null
            ? `The code is provisional: no usable rate until it is verified (a document of ${dayLabel(day)} would be refused).${waiting}`
            : `No usable rate line covers ${dayLabel(day)}.${waiting}`;
      return { date: day, rate: r.rate, label: r.rate === null ? null : rateLabel(r.rate), why };
    },
  );

  app.post<{ Body: Record<string, unknown> }>('/hsn-codes', { config: { permission: 'tax.edit' }, schema: { body: anyObject } }, async (request, reply) => {
    const { errors, value } = checkCode(request.body);
    if (!value) throw new FieldsError(errors);
    const same = await app.db.query<{ kind: string }>('SELECT kind FROM erp.hsn_code WHERE code = $1', [value.code]);
    if (same.rows[0]) throw new FieldsError({ code: `${same.rows[0].kind} ${value.code} is already in the ERP.` });
    // The first rate is usable at once only when the person may approve rates (tax.approve); otherwise it is proposed.
    const newId = await withActor(app.db, actorOf(request), (db) =>
      insertCode(db, value, value.rate ? [value.rate] : [], false, may(request, 'tax.approve'), { userId: request.user!.id }, app.clock.now()),
    ).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: { description?: unknown } }>(
    '/hsn-codes/:id',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const description = clean(request.body.description);
      if (!description) throw new FieldsError({ description: 'Enter the description.' });
      if (description.length > 300) throw new FieldsError({ description: 'The description is too long (300 characters at most).' });
      await withActor(app.db, actorOf(request), async (db) => {
        const r = await db.query('UPDATE erp.hsn_code SET description = $2 WHERE id = $1', [request.params.id, description]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such HSN or SAC code.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // Verifying makes a code's usable rates count on documents: tax.approve (Owners, Accounts head — owner, 26 Oct 2026).
  // Verified as the person saw it: the code and its rate lines (owner, 26 Oct 2026).
  app.post<{ Params: { id: number }; Body: { version?: string } }>('/hsn-codes/:id/verify', { config: { permission: 'tax.approve' }, schema: { params: idParams, body: decisionBody } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await db.query<{ status: string; is_active: boolean }>('SELECT status, is_active FROM erp.hsn_code WHERE id = $1 FOR UPDATE', [request.params.id]);
      const c = cur.rows[0];
      if (!c) throw new FlowError(404, 'No such HSN or SAC code.');
      if (c.status === 'verified') throw new FlowError(409, 'This code is already verified.');
      if (!c.is_active) throw new FlowError(409, 'A deactivated code cannot be verified.');
      await requireReviewed(db, 'hsn_code', request.params.id, request.body?.version);
      await db.query(`UPDATE erp.hsn_code SET status = 'verified', verified_by = $2, verified_at = $3 WHERE id = $1`, [request.params.id, request.user!.id, app.clock.now()]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/hsn-codes/:id/deactivate',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: reasonBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'deactivating it');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.hsn_code SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
        if (r.rowCount === 0) throw new FlowError(409, 'This code is already deactivated, or does not exist.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number } }>('/hsn-codes/:id/activate', { config: { permission: 'tax.edit' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query('UPDATE erp.hsn_code SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active', [request.params.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'This code is already active, or does not exist.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  /** The code's state for a rate change, with the code locked so two changes of one code never cross. */
  async function rateState(db: pg.PoolClient, hsnId: number) {
    await db.query('SELECT 1 FROM erp.hsn_code WHERE id = $1 FOR UPDATE', [hsnId]);
    const { rows } = await db.query<{ is_active: boolean; latest: string | null; latest_rate: string | null; proposal: string | null }>(
      `SELECT h.is_active,
              (SELECT to_char(lower(r.effective), 'YYYY-MM-DD') FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND ${USABLE} ORDER BY lower(r.effective) DESC LIMIT 1) AS latest,
              (SELECT r.gst_rate::text FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND ${USABLE} ORDER BY lower(r.effective) DESC LIMIT 1) AS latest_rate,
              (SELECT to_char(lower(r.effective), 'YYYY-MM-DD') FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.approved_at IS NULL AND r.withdrawn_at IS NULL) AS proposal
         FROM erp.hsn_code h WHERE h.id = $1`,
      [hsnId],
    );
    if (!rows[0]) throw new FlowError(404, 'No such HSN or SAC code.');
    return rows[0];
  }
  const keepFields = (err: unknown) => (err instanceof FieldsError ? Promise.reject(err) : rethrowDb(err));

  // A rate change (G04, G05): a new line from its date, never an edit. Proposed by tax.edit; usable at once when
  // the person may approve rates (tax.approve), the line before then ending the day before (owner, 26 Oct 2026).
  app.post<{ Params: { id: number }; Body: { rate?: unknown; from?: unknown } }>(
    '/hsn-codes/:id/rates',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: anyObject } },
    async (request, reply) => {
      const errors: FieldErrors = {};
      const line = checkRateLine(request.body.rate, request.body.from, errors);
      if (!line) throw new FieldsError(errors);
      const approve = may(request, 'tax.approve');
      const usable = await withActor(app.db, actorOf(request), async (db) => {
        const c = await rateState(db, request.params.id);
        if (!c.is_active) throw new FieldsError({ rate: 'This code is deactivated: it gets no new rate.' });
        const order = rateOrderProblem(line.from, c.latest);
        if (order) throw new FieldsError({ from: order });
        if (c.latest_rate === line.rate) throw new FieldsError({ rate: `The rate is already ${rateLabel(line.rate)} from ${dayLabel(c.latest!)}: a rate change needs another rate.` });
        if (!approve && c.proposal) throw new FieldsError({ from: `A rate change from ${dayLabel(c.proposal)} is already waiting for approval: one proposal at a time.` });
        await addRateLine(db, request.params.id, line.rate, line.from, { userId: request.user!.id }, approve, app.clock.now());
        return approve;
      }).catch(keepFields);
      return reply.code(201).send({ ok: true, usable });
    },
  );

  // A proposal made usable: Owners and the Accounts head (tax.approve); the usable line before it ends the day before.
  app.post<{ Params: { id: number; rateId: number }; Body: { version?: string } }>(
    '/hsn-codes/:id/rates/:rateId/approve',
    { config: { permission: 'tax.approve' }, schema: { params: { type: 'object', properties: { id, rateId: id } }, body: decisionBody } },
    async (request) => {
      await withActor(app.db, actorOf(request), async (db) => {
        const c = await rateState(db, request.params.id);
        const { rows } = await db.query<{ from: string; rate: string; pending: boolean }>(
          `SELECT to_char(lower(effective), 'YYYY-MM-DD') AS from, gst_rate::text AS rate, approved_at IS NULL AND withdrawn_at IS NULL AS pending FROM erp.hsn_rate WHERE id = $1 AND hsn_id = $2`,
          [request.params.rateId, request.params.id],
        );
        const p = rows[0];
        if (!p) throw new FlowError(404, 'No such rate line.');
        if (!p.pending) throw new FlowError(409, 'This rate line is not waiting for approval.');
        if (!c.is_active) throw new FlowError(409, 'This code is deactivated: it gets no new rate.');
        const order = rateOrderProblem(p.from, c.latest);
        if (order) throw new FlowError(409, `${order} An Owner can withdraw this proposal.`);
        if (c.latest_rate === p.rate) throw new FlowError(409, `The rate is already ${rateLabel(p.rate)} from ${dayLabel(c.latest!)}: this proposal changes nothing. An Owner can withdraw it.`);
        await requireReviewed(db, 'hsn_code', request.params.id, request.body?.version);
        await approveRateLine(db, request.params.rateId, { userId: request.user!.id }, app.clock.now());
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // Withdrawn by an Owner, with a reason, while no document uses it (owner, 26 Oct 2026). The line is kept, marked
  // withdrawn; a usable line hands back to the one before it, which runs on until changed.
  app.post<{ Params: { id: number; rateId: number }; Body: { reason: string; version?: string } }>(
    '/hsn-codes/:id/rates/:rateId/withdraw',
    { config: { permission: 'owner' }, schema: { params: { type: 'object', properties: { id, rateId: id } }, body: reasonVersionBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'withdrawing a rate line');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        await rateState(db, request.params.id);
        const { rows } = await db.query<{ withdrawn: boolean; usable: boolean; open: boolean; used: string | null }>(
          `SELECT r.withdrawn_at IS NOT NULL AS withdrawn, ${USABLE} AS usable, upper_inf(r.effective) AS open, erp.rate_line_in_use(r.id) AS used
             FROM erp.hsn_rate r WHERE r.id = $1 AND r.hsn_id = $2`,
          [request.params.rateId, request.params.id],
        );
        const l = rows[0];
        if (!l) throw new FlowError(404, 'No such rate line.');
        if (l.withdrawn) throw new FlowError(409, 'This rate line is already withdrawn.');
        if (l.used) throw new FlowError(409, `This rate line is used by a document (${l.used}): it cannot be withdrawn.`);
        if (l.usable && !l.open) throw new FlowError(409, 'Only the latest rate line can be withdrawn: a later rate starts after it. Withdraw the later one first.');
        await requireReviewed(db, 'hsn_code', request.params.id, request.body.version);
        await withdrawRateLine(db, request.params.rateId, { userId: request.user!.id }, reason, app.clock.now());
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- charges (G07, G08, G10, G11, Purchase F01) ----------

  const CHARGE_COLUMNS = `ch.id::int AS id, ch.code, ch.name, ch.sac_id::int AS "sacId", h.code AS "sacCode", h.description AS "sacDescription",
         (SELECT r.gst_rate::text FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.effective @> current_date AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL) AS "rateToday",
         ch.applies_to AS "appliesTo", ch.add_to_landed_cost AS "addToLandedCost", ch.itc_blocked AS "itcBlocked", ch.reverse_charge AS "reverseCharge",
         ch.purchase_ledger_id::int AS "purchaseLedgerId", pl.name AS "purchaseLedger", ch.sales_ledger_id::int AS "salesLedgerId", sl.name AS "salesLedger",
         ch.is_active AS "isActive", ch.status_reason AS "statusReason",
         ch.confirmed_at AS "confirmedAt", cu.full_name AS "confirmedBy", ch.ca_note AS "caNote", to_char(ch.ca_date, 'YYYY-MM-DD') AS "caDate",
         erp.review_version('charge', ch.id) AS version`;
  const CHARGE_FROM = `erp.charge ch JOIN erp.hsn_code h ON h.id = ch.sac_id LEFT JOIN erp.tally_ledger pl ON pl.id = ch.purchase_ledger_id
         LEFT JOIN erp.tally_ledger sl ON sl.id = ch.sales_ledger_id LEFT JOIN erp.app_user cu ON cu.id = ch.confirmed_by`;

  // The list, and the same list in Excel ("Export to Excel": every matching row).
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; waiting?: string; page?: number; pageSize?: number } }>(
      all ? '/charges/export.xlsx' : '/charges',
      { config: { permission: 'signed_in' }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const waiting = request.query.waiting === 'yes' ? true : request.query.waiting === 'no' ? false : null;
        const where = `($1 = '' OR ch.code ILIKE $2 OR ch.name ILIKE $2 OR h.code LIKE $2) AND ($3::boolean IS NULL OR (ch.confirmed_at IS NULL) = $3)`;
        const args = [q, likePattern(q), waiting];
        const [list, total, counts] = await Promise.all([
          app.db.query(`SELECT ${CHARGE_COLUMNS} FROM ${CHARGE_FROM} WHERE ${where} ORDER BY ch.confirmed_at IS NOT NULL, ch.code LIMIT $4 OFFSET $5`, [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${CHARGE_FROM} WHERE ${where}`, args),
          app.db.query<{ waiting: number }>(`SELECT count(*) FILTER (WHERE confirmed_at IS NULL AND is_active)::int AS waiting FROM erp.charge`),
        ]);
        if (all) return sendWorkbook(reply, 'charges.xlsx', 'Charges', [['Code', 'code'], ['Name', 'name'], ['SAC', 'sacCode'], ['GST rate today %', 'rateToday'], ['Used on', 'appliesTo'], ['Add to landed cost', 'addToLandedCost'], ['GST not claimable', 'itcBlocked'], ['Reverse charge', 'reverseCharge'], ['Purchase ledger', 'purchaseLedger'], ['Sales ledger', 'salesLedger'], ['Active', 'isActive'], ['Confirmed by', 'confirmedBy'], ['CA note', 'caNote'], ['CA date', 'caDate']], list.rows);
        return {
          charges: list.rows,
          total: total.rows[0]!.n,
          waitingForCa: counts.rows[0]!.waiting,
          page,
          pageSize,
          may: { edit: may(request, 'tax.edit'), confirm: may(request, 'company.settings'), import: may(request, 'master.import') },
        };
      },
    );
  }

  app.get<{ Params: { id: number } }>('/charges/:id', { config: { permission: 'signed_in' }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(`SELECT ${CHARGE_COLUMNS} FROM ${CHARGE_FROM} WHERE ch.id = $1`, [request.params.id]);
    if (!rows[0]) throw new FlowError(404, 'No such charge.');
    return { charge: rows[0], may: { edit: may(request, 'tax.edit'), confirm: may(request, 'company.settings'), history: may(request, 'activity.log.view') } };
  });

  app.get<{ Params: { id: number } }>('/charges/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await recordHistory(app.db, 'charge', request.params.id),
  }));

  async function chargeClash(code: string | null, name: string, exceptId: number | null): Promise<FieldErrors> {
    const errors: FieldErrors = {};
    const { rows } = await app.db.query<{ code: string; name: string; same_code: boolean }>(
      `SELECT code, name, code = $1 AS same_code FROM erp.charge WHERE (code = $1 OR lower(name) = lower($2)) AND id IS DISTINCT FROM $3`,
      [code, name, exceptId],
    );
    for (const r of rows) {
      if (r.same_code) errors.code = `The code ${r.code} is already used by “${r.name}”.`;
      else errors.name = `“${r.name}” (${r.code}) already has this name.`;
    }
    return errors;
  }

  app.post<{ Body: Record<string, unknown> }>('/charges', { config: { permission: 'tax.edit' }, schema: { body: anyObject } }, async (request, reply) => {
    const { errors, value } = checkCharge(request.body, await loadTaxLookups(app.db));
    if (!value) throw new FieldsError(errors);
    const clash = await chargeClash(value.code, value.name, null);
    if (Object.keys(clash).length) throw new FieldsError(clash);
    const newId = await withActor(app.db, actorOf(request), (db) => insertCharge(db, value, { userId: request.user!.id }, app.clock.now())).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  // The code never changes (it is how documents name the charge); everything else may, except what the CA locked.
  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/charges/:id',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const cur = await app.db.query<{ code: string; sac_id: number; applies_to: 'purchase' | 'sales' | 'both'; itc_blocked: boolean; reverse_charge: boolean; confirmed: boolean }>(
        'SELECT code, sac_id::int, applies_to, itc_blocked, reverse_charge, confirmed_at IS NOT NULL AS confirmed FROM erp.charge WHERE id = $1',
        [request.params.id],
      );
      const c = cur.rows[0];
      if (!c) throw new FlowError(404, 'No such charge.');
      const { errors, value } = checkCharge({ ...request.body, code: c.code }, await loadTaxLookups(app.db), undefined, c.sac_id);
      if (!value) throw new FieldsError(errors);
      if (c.confirmed) {
        const locked = lockedChanges({ sacId: c.sac_id, appliesTo: c.applies_to, itcBlocked: c.itc_blocked, reverseCharge: c.reverse_charge }, value);
        if (locked.length) throw new FieldsError({}, `This charge is confirmed by the CA: ${locked.join(', ')} cannot change until an Owner reopens it with a reason (G08).`);
      }
      const clash = await chargeClash(null, value.name, request.params.id);
      if (Object.keys(clash).length) throw new FieldsError(clash);
      await withActor(app.db, actorOf(request), (db) =>
        db.query(
          `UPDATE erp.charge SET name = $2, sac_id = $3, applies_to = $4, add_to_landed_cost = $5, itc_blocked = $6, reverse_charge = $7,
                  purchase_ledger_id = $8, sales_ledger_id = $9 WHERE id = $1`,
          [request.params.id, value.name, value.sacId, value.appliesTo, value.addToLandedCost, value.itcBlocked, value.reverseCharge, value.purchaseLedgerId, value.salesLedgerId],
        ),
      ).catch(rethrowDb);
      return { ok: true };
    },
  );

  // "Confirmed by the CA" (G08): an Owner records the CA's name or note and the date; the tax settings lock.
  app.post<{ Params: { id: number }; Body: { caNote?: unknown; caDate?: unknown; version?: unknown } }>(
    '/charges/:id/confirm',
    { config: { permission: 'company.settings' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const errors: FieldErrors = {};
      const caNote = clean(request.body.caNote);
      if (!caNote) errors.caNote = 'Write the CA’s name or a note (for example “CA R. Mehta, email of 20 Oct”).';
      else if (caNote.length > 300) errors.caNote = 'The note is too long (300 characters at most).';
      const caDate = parseDay(clean(request.body.caDate));
      const today = app.clock.now().toISOString().slice(0, 10);
      if (!caDate) errors.caDate = 'Enter the date the CA confirmed it.';
      else if (caDate > today) errors.caDate = 'The CA’s date cannot be in the future.';
      if (Object.keys(errors).length) throw new FieldsError(errors);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await db.query<{ confirmed: boolean }>('SELECT confirmed_at IS NOT NULL AS confirmed FROM erp.charge WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0] || cur.rows[0].confirmed) throw new FlowError(409, 'This charge is already confirmed, or does not exist.');
        await requireReviewed(db, 'charge', request.params.id, request.body.version);
        await db.query(`UPDATE erp.charge SET confirmed_by = $2, confirmed_at = $3, ca_note = $4, ca_date = $5 WHERE id = $1`, [
          request.params.id,
          request.user!.id,
          app.clock.now(),
          caNote,
          caDate,
        ]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { reason: string; version?: string } }>(
    '/charges/:id/reopen',
    { config: { permission: 'company.settings' }, schema: { params: idParams, body: reasonVersionBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'reopening a charge confirmed by the CA');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await db.query<{ confirmed: boolean }>('SELECT confirmed_at IS NOT NULL AS confirmed FROM erp.charge WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0]?.confirmed) throw new FlowError(409, 'This charge is not confirmed, or does not exist.');
        await requireReviewed(db, 'charge', request.params.id, request.body.version);
        await db.query(`UPDATE erp.charge SET confirmed_by = NULL, confirmed_at = NULL, ca_note = NULL, ca_date = NULL WHERE id = $1`, [request.params.id]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/charges/:id/deactivate',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: reasonBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'deactivating it');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.charge SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
        if (r.rowCount === 0) throw new FlowError(409, 'This charge is already deactivated, or does not exist.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number } }>('/charges/:id/activate', { config: { permission: 'tax.edit' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query('UPDATE erp.charge SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active', [request.params.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'This charge is already active, or does not exist.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- Tally ledgers (C14, TL04, TL05) ----------

  // Every ledger with what it is linked to: customers, vendors, GST heads, round-off, charges — or "not linked".
  // The list, and the same list in Excel ("Export to Excel": every matching row).
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; group?: string; linked?: string; page?: number; pageSize?: number } }>(
      all ? '/tally-ledgers/export.xlsx' : '/tally-ledgers',
      { config: { permission: 'signed_in' }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const group = clean(request.query.group) || null;
        const linked = request.query.linked === 'yes' ? true : request.query.linked === 'no' ? false : null;
        const base = `WITH links AS (
            SELECT t.id, t.name, t.tally_group,
                   array_remove(ARRAY(
                     SELECT 'Customer ' || c.code || ' ' || c.legal_name || coalesce(' — ' || s.plant_name, '')
                       FROM erp.customer_ledger cl JOIN erp.customer c ON c.id = cl.customer_id LEFT JOIN erp.customer_site s ON s.id = cl.customer_site_id WHERE cl.ledger_id = t.id
                     UNION ALL SELECT 'Vendor ' || v.code || ' ' || v.legal_name FROM erp.vendor_ledger vl JOIN erp.vendor v ON v.id = vl.vendor_id WHERE vl.ledger_id = t.id
                     UNION ALL SELECT 'GST head: ' || erp.tax_head_label(m.tax_head) || coalesce(' at ' || trim_scale(m.gst_rate) || '%', '') FROM erp.tax_ledger_map m WHERE m.ledger_id = t.id
                     UNION ALL SELECT 'Round-off' FROM erp.company co WHERE co.round_off_ledger_id = t.id
                     UNION ALL SELECT 'Charge ' || ch.code || ' (purchase)' FROM erp.charge ch WHERE ch.purchase_ledger_id = t.id
                     UNION ALL SELECT 'Charge ' || ch.code || ' (sales)' FROM erp.charge ch WHERE ch.sales_ledger_id = t.id), NULL) AS links
              FROM erp.tally_ledger t)
          SELECT * FROM links WHERE ($1 = '' OR name ILIKE $2) AND ($3::text IS NULL OR tally_group = $3) AND ($4::boolean IS NULL OR (cardinality(links) > 0) = $4)`;
        const args = [q, likePattern(q), group, linked];
        const [list, total, groups] = await Promise.all([
          app.db.query(`SELECT id::int AS id, name, tally_group AS "group", links FROM (${base}) x ORDER BY lower(name) LIMIT $5 OFFSET $6`, [...args, all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${base}) x`, args),
          app.db.query<{ g: string; n: number }>(`SELECT tally_group AS g, count(*)::int AS n FROM erp.tally_ledger GROUP BY tally_group ORDER BY lower(tally_group)`),
        ]);
        if (all) return sendWorkbook(reply, 'tally-ledgers.xlsx', 'Tally ledgers', [['Ledger', 'name'], ['Group', 'group'], ['Linked to', 'links']], list.rows);
        return { ledgers: list.rows, total: total.rows[0]!.n, groups: groups.rows.map((g) => ({ name: g.g, count: g.n })), page, pageSize, may: { import: may(request, 'master.import') } };
      },
    );
  }

  // Ledgers a GST head, round-off or charge may pick: every ledger that is not a customer's or vendor's (TL04).
  app.get('/tally-ledgers/choices', { config: { permission: 'signed_in' } }, async () => {
    const { rows } = await app.db.query(
      `SELECT id::int AS id, name, tally_group AS "group" FROM erp.tally_ledger t WHERE erp.ledger_party(t.id) IS NULL ORDER BY lower(tally_group), lower(name)`,
    );
    return { ledgers: rows };
  });

  // ---------- GST ledger mapping (G09, G12, G14) ----------

  async function mappingRows(): Promise<{ rateWise: boolean; rows: Record<string, unknown>[] }> {
    const company = await companyId(app.db);
    const [co, existing, rates] = await Promise.all([
      app.db.query<{ rate_wise: boolean }>('SELECT gst_ledgers_rate_wise AS rate_wise FROM erp.company WHERE id = $1', [company]),
      app.db.query<{ head: TaxHead; rate: string | null; ledgerId: number; ledger: string; group: string; mappedBy: string | null; mappedAt: string | null; confirmedBy: string | null; confirmedAt: string | null; version: string }>(
        `SELECT m.tax_head AS head, m.gst_rate::text AS rate, m.ledger_id::int AS "ledgerId", t.name AS ledger, t.tally_group AS "group",
                mu.full_name AS "mappedBy", m.mapped_at AS "mappedAt", cu.full_name AS "confirmedBy", m.confirmed_at AS "confirmedAt",
                erp.review_version('gst_ledger', m.id) AS version
           FROM erp.tax_ledger_map m JOIN erp.tally_ledger t ON t.id = m.ledger_id
           LEFT JOIN erp.app_user mu ON mu.id = m.mapped_by LEFT JOIN erp.app_user cu ON cu.id = m.confirmed_by
          WHERE m.company_id = $1`,
        [company],
      ),
      app.db.query<{ r: string }>('SELECT r::text AS r FROM erp.gst_rates_in_use() r'),
    ]);
    const rateWise = co.rows[0]!.rate_wise;
    const key = (h: string, r: string | null) => `${h}|${r ?? ''}`;
    const byKey = new Map(existing.rows.map((m) => [key(m.head, m.rate), m]));
    const wanted: { head: TaxHead; rate: string | null }[] = [];
    for (const h of GST_HEADS) {
      if (!rateWise) wanted.push({ head: h, rate: null });
      else {
        const rs = new Set([...rates.rows.map((r) => r.r), ...existing.rows.filter((m) => m.head === h && m.rate).map((m) => m.rate!)]);
        for (const r of [...rs].sort((a, b) => GST_RATES.indexOf(a as (typeof GST_RATES)[number]) - GST_RATES.indexOf(b as (typeof GST_RATES)[number]))) wanted.push({ head: h, rate: r });
      }
    }
    for (const h of OTHER_HEADS) wanted.push({ head: h, rate: null });
    return {
      rateWise,
      rows: wanted.map((w) => {
        const m = byKey.get(key(w.head, w.rate));
        return {
          head: w.head,
          label: HEAD_LABELS[w.head] + (w.rate ? ` at ${rateLabel(w.rate)}` : ''),
          side: headSide(w.head),
          rate: w.rate,
          ledgerId: m?.ledgerId ?? null,
          ledger: m?.ledger ?? null,
          group: m?.group ?? null,
          mappedBy: m?.mappedBy ?? null,
          mappedAt: m?.mappedAt ?? null,
          confirmedBy: m?.confirmedBy ?? null,
          confirmedAt: m?.confirmedAt ?? null,
          version: m?.version ?? null,
        };
      }),
    };
  }

  app.get('/gst-ledgers', { config: { permission: 'signed_in' } }, async (request) => {
    const { rateWise, rows } = await mappingRows();
    const co = await app.db.query<{ ledger: string | null }>('SELECT t.name AS ledger FROM erp.company c LEFT JOIN erp.tally_ledger t ON t.id = c.round_off_ledger_id ORDER BY c.id LIMIT 1');
    const roundOff = co.rows[0]!.ledger;
    return {
      rateWise,
      heads: rows,
      roundOff,
      waiting: rows.filter((r) => !r.confirmedAt).length + (roundOff ? 0 : 1),
      may: { pick: may(request, 'tax.edit'), confirm: may(request, 'tax.approve'), settings: may(request, 'company.settings'), history: may(request, 'activity.log.view') },
    };
  });

  app.get('/gst-ledgers/history', { config: { permission: 'activity.log.view' } }, async () => ({ entries: await recordHistory(app.db, 'tax_ledger_map', null) }));

  function headOf(body: { head?: unknown; rate?: unknown }, rateWise: boolean): { head: TaxHead; rate: string | null } {
    const head = String(body.head ?? '') as TaxHead;
    if (!(GST_HEADS as readonly string[]).includes(head) && !(OTHER_HEADS as readonly string[]).includes(head)) throw new FieldsError({ head: 'Choose a head from the list.' });
    const rate = parseRate(body.rate);
    if (rate && 'error' in rate) throw new FieldsError({ rate: rate.error });
    const isGst = (GST_HEADS as readonly string[]).includes(head);
    if (rate && (!isGst || !rateWise)) throw new FieldsError({ rate: 'Only the GST heads have a line per rate, and only when your GST ledgers are rate-wise.' });
    if (!rate && isGst && rateWise) throw new FieldsError({ rate: 'Your GST ledgers are rate-wise: say which rate this ledger is for.' });
    if (rate && rate.value === '0.00') throw new FieldsError({ rate: 'A 0% rate has no GST ledger.' });
    return { head, rate: rate ? rate.value : null };
  }

  // Pick (or change) the Tally ledger of a head. A changed ledger waits for confirmation again (G12).
  app.put<{ Body: { head?: unknown; rate?: unknown; ledgerId?: unknown } }>('/gst-ledgers', { config: { permission: 'tax.edit' }, schema: { body: anyObject } }, async (request) => {
    const company = await companyId(app.db);
    const rw = await app.db.query<{ rw: boolean }>('SELECT gst_ledgers_rate_wise AS rw FROM erp.company WHERE id = $1', [company]);
    const { head, rate } = headOf(request.body, rw.rows[0]!.rw);
    const l = Number.isSafeInteger(request.body.ledgerId) ? (await loadTaxLookups(app.db)).ledgers.get(request.body.ledgerId as number) : undefined;
    if (!l) throw new FieldsError({ ledgerId: 'Choose the Tally ledger.' });
    if (l.party) throw new FieldsError({ ledgerId: `“${l.name}” belongs to the ${l.party}: pick a GST ledger (TL04).` });
    // Input, output and reverse-charge GST each keep their own ledgers (G12; owner, 26 Oct 2026).
    const kind = headClass(head);
    if (kind) {
      const other = await app.db.query<{ head: TaxHead; rate: string | null }>(
        `SELECT tax_head AS head, gst_rate::text AS rate FROM erp.tax_ledger_map WHERE ledger_id = $1 AND erp.tax_head_class(tax_head) IS NOT NULL AND erp.tax_head_class(tax_head) <> $2 LIMIT 1`,
        [l.id, kind],
      );
      const o = other.rows[0];
      if (o) throw new FieldsError({ ledgerId: `Input, output and reverse-charge GST never share a ledger: “${l.name}” is already picked for ${HEAD_LABELS[o.head]}${o.rate ? ` at ${rateLabel(o.rate)}` : ''} (G12).` });
    }
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await db.query<{ id: number; ledger_id: number }>(
        'SELECT id::int, ledger_id::int FROM erp.tax_ledger_map WHERE company_id = $1 AND tax_head = $2 AND gst_rate IS NOT DISTINCT FROM $3::numeric FOR UPDATE',
        [company, head, rate],
      );
      const now = app.clock.now();
      if (!cur.rows[0]) {
        await db.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, gst_rate, ledger_id, mapped_by, mapped_at) VALUES ($1, $2, $3::numeric, $4, $5, $6)`, [company, head, rate, l.id, request.user!.id, now]);
      } else if (cur.rows[0].ledger_id !== l.id) {
        await db.query(`UPDATE erp.tax_ledger_map SET ledger_id = $2, mapped_by = $3, mapped_at = $4, confirmed_by = NULL, confirmed_at = NULL WHERE id = $1`, [cur.rows[0].id, l.id, request.user!.id, now]);
      }
    }).catch(rethrowDb);
    return { ok: true };
  });

  // The confirmation names the ledger the approver saw and the mapping's version: if the head was picked again
  // after the screen was opened, it is refused (G12; review, Codex; owner, 26 Oct 2026). Never confirmed unseen.
  app.post<{ Body: { head?: unknown; rate?: unknown; ledgerId?: unknown; version?: unknown } }>('/gst-ledgers/confirm', { config: { permission: 'tax.approve' }, schema: { body: anyObject } }, async (request) => {
    const company = await companyId(app.db);
    const rw = await app.db.query<{ rw: boolean }>('SELECT gst_ledgers_rate_wise AS rw FROM erp.company WHERE id = $1', [company]);
    const { head, rate } = headOf(request.body, rw.rows[0]!.rw);
    const seen = request.body.ledgerId;
    if (!Number.isSafeInteger(seen)) throw new FieldsError({ ledgerId: 'Say which ledger you are confirming.' });
    await withActor(app.db, actorOf(request), async (db) => {
      const cur = await db.query<{ id: number; ledger_id: number; confirmed: boolean }>(
        `SELECT id::int, ledger_id::int, confirmed_at IS NOT NULL AS confirmed FROM erp.tax_ledger_map
          WHERE company_id = $1 AND tax_head = $2 AND gst_rate IS NOT DISTINCT FROM $3::numeric FOR UPDATE`,
        [company, head, rate],
      );
      const m = cur.rows[0];
      if (!m) throw new FlowError(409, 'Pick a ledger for this head first.');
      if (m.confirmed) throw new FlowError(409, 'This head is already confirmed.');
      if (m.ledger_id !== seen) throw changedSinceOpened();
      await requireReviewed(db, 'gst_ledger', m.id, request.body.version);
      await db.query('UPDATE erp.tax_ledger_map SET confirmed_by = $2, confirmed_at = $3 WHERE id = $1', [m.id, request.user!.id, app.clock.now()]);
    }).catch(rethrowDb);
    return { ok: true };
  });

  // ---------- Tally stock items (P14, TL06) ----------

  const ITEM_COLUMNS = `s.id::int AS id, s.name, s.unit, s.hsn_id::int AS "hsnId", h.code AS "hsnCode", h.description AS "hsnDescription",
         (SELECT r.gst_rate::text FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.effective @> current_date AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL AND h.status = 'verified') AS "rateToday",
         s.is_active AS "isActive", s.status_reason AS "statusReason",
         (SELECT count(*)::int FROM erp.product_tally_item p WHERE p.stock_item_id = s.id) AS "products"`;

  // The list, and the same list in Excel ("Export to Excel": every matching row).
  for (const all of [false, true]) {
    app.get<{ Querystring: { q?: string; page?: number; pageSize?: number } }>(
      all ? '/stock-items/export.xlsx' : '/stock-items',
      { config: { permission: 'signed_in' }, schema: { querystring: listQuery } },
      async (request, reply) => {
        const { page, pageSize } = paging(request.query);
        const q = clean(request.query.q);
        const where = `($1 = '' OR s.name ILIKE $2 OR h.code LIKE $2)`;
        const [list, total] = await Promise.all([
          app.db.query(`SELECT ${ITEM_COLUMNS} FROM erp.tally_stock_item s JOIN erp.hsn_code h ON h.id = s.hsn_id WHERE ${where} ORDER BY lower(s.name) LIMIT $3 OFFSET $4`, [q, likePattern(q), all ? null : pageSize, all ? 0 : (page - 1) * pageSize]),
          app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.tally_stock_item s JOIN erp.hsn_code h ON h.id = s.hsn_id WHERE ${where}`, [q, likePattern(q)]),
        ]);
        if (all) return sendWorkbook(reply, 'tally-stock-items.xlsx', 'Stock items', [['Stock item', 'name'], ['HSN', 'hsnCode'], ['Unit', 'unit'], ['GST rate today %', 'rateToday'], ['Active', 'isActive'], ['Reason', 'statusReason'], ['Products linked', 'products']], list.rows);
        return { items: list.rows, total: total.rows[0]!.n, units: UNITS, page, pageSize, may: { edit: may(request, 'tax.edit'), import: may(request, 'master.import'), history: may(request, 'activity.log.view') } };
      },
    );
  }

  app.get<{ Params: { id: number } }>('/stock-items/:id', { config: { permission: 'signed_in' }, schema: { params: idParams } }, async (request) => {
    const { rows } = await app.db.query(`SELECT ${ITEM_COLUMNS} FROM erp.tally_stock_item s JOIN erp.hsn_code h ON h.id = s.hsn_id WHERE s.id = $1`, [request.params.id]);
    if (!rows[0]) throw new FlowError(404, 'No such stock item.');
    return { item: rows[0], may: { edit: may(request, 'tax.edit'), history: may(request, 'activity.log.view') } };
  });

  app.get<{ Params: { id: number } }>('/stock-items/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: idParams } }, async (request) => ({
    entries: await recordHistory(app.db, 'tally_stock_item', request.params.id),
  }));

  async function itemClash(name: string, exceptId: number | null): Promise<void> {
    const { rows } = await app.db.query<{ name: string }>('SELECT name FROM erp.tally_stock_item WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2', [name, exceptId]);
    if (rows[0]) throw new FieldsError({ name: `The stock item “${rows[0].name}” already exists.` });
  }

  app.post<{ Body: Record<string, unknown> }>('/stock-items', { config: { permission: 'tax.edit' }, schema: { body: anyObject } }, async (request, reply) => {
    const { errors, value } = checkStockItem(request.body, await loadTaxLookups(app.db));
    if (!value) throw new FieldsError(errors);
    await itemClash(value.name, null);
    const newId = await withActor(app.db, actorOf(request), (db) => insertStockItem(db, value, { userId: request.user!.id }, app.clock.now())).catch(rethrowDb);
    return reply.code(201).send({ id: newId });
  });

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/stock-items/:id',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: anyObject } },
    async (request) => {
      const cur = await app.db.query<{ hsn_id: number; unit: string; products: number }>(
        'SELECT hsn_id::int, unit, (SELECT count(*)::int FROM erp.product_tally_item p WHERE p.stock_item_id = s.id) AS products FROM erp.tally_stock_item s WHERE id = $1',
        [request.params.id],
      );
      const c = cur.rows[0];
      if (!c) throw new FlowError(404, 'No such stock item.');
      const { errors, value } = checkStockItem(request.body, await loadTaxLookups(app.db), c.hsn_id);
      if (!value) throw new FieldsError(errors);
      if (c.products > 0 && (value.hsnId !== c.hsn_id || value.unit !== c.unit)) throw new FieldsError({ hsnId: 'Products are linked to this stock item: its HSN and unit stay as they are (P14).' });
      await itemClash(value.name, request.params.id);
      await withActor(app.db, actorOf(request), (db) => db.query('UPDATE erp.tally_stock_item SET name = $2, hsn_id = $3, unit = $4 WHERE id = $1', [request.params.id, value.name, value.hsnId, value.unit])).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/stock-items/:id/deactivate',
    { config: { permission: 'tax.edit' }, schema: { params: idParams, body: reasonBody } },
    async (request) => {
      const reason = needReason(request.body.reason, 'deactivating it');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.tally_stock_item SET is_active = false, status_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
        if (r.rowCount === 0) throw new FlowError(409, 'This stock item is already deactivated, or does not exist.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number } }>('/stock-items/:id/activate', { config: { permission: 'tax.edit' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query('UPDATE erp.tally_stock_item SET is_active = true, status_reason = NULL WHERE id = $1 AND NOT is_active', [request.params.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'This stock item is already active, or does not exist.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // The verified, active codes the forms may pick (a charge needs a SAC, a stock item an HSN).
  app.get<{ Querystring: { kind?: string } }>(
    '/hsn-codes/choices',
    { config: { permission: 'signed_in' }, schema: { querystring: { type: 'object', properties: { kind: { type: 'string', enum: ['HSN', 'SAC'] } } } } },
    async (request) => {
      const { rows } = await app.db.query(
        `SELECT h.id::int AS id, h.code, h.description,
                (SELECT r.gst_rate::text FROM erp.hsn_rate r WHERE r.hsn_id = h.id AND r.effective @> current_date AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL) AS "rateToday"
           FROM erp.hsn_code h WHERE h.kind = $1 AND h.status = 'verified' AND h.is_active ORDER BY h.code`,
        [request.query.kind ?? 'HSN'],
      );
      return { codes: rows };
    },
  );
}
