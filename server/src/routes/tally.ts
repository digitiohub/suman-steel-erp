// Phase 6, first slice — the Tally link (TL01–TL03, TL07, TL10, TL11). TallyPrime stays the books of account: this file
// holds the connection and its settings, the Owner-issued connector keys, the queue of vouchers (purchase bills and
// debit notes) waiting for or taken by Tally, the connector's own routes, and the ERP-against-Tally check.
//
//   owner                   the connection, the purchase ledgers, the connector keys, TEST → Live
//   tally.export            see the queue and the check; retry a failed voucher; settle one the connector never answered for
//   connector (a key)       heartbeat, claim vouchers, report each result, send Tally's ledgers and balances
// The connector sits on the office computer next to Tally; the cloud never reaches into the office.

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { fromPaise, paise, parseRupees } from '../decimal.js';
import { likePattern, paging, rethrowDb } from '../parties/common.js';
import { clean } from '../parties/rules.js';
import { idOf, needReason, notFound } from '../purchase/lines.js';
import { newConnectorKey } from '../tally/connectorAuth.js';
import { loadVoucher, voucherXml, type Queued } from '../tally/voucherXml.js';

export const READ_TALLY = 'any:tally.export|company.settings';
const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const idParams = { type: 'object', properties: { id } };
const anyObject = { type: 'object' };
const ONLINE_MINUTES = 3;
const STALE_MINUTES = 10;
const CONNECTOR_LIMIT = { max: 240, timeWindow: '1 minute' };
export const VOUCHER_WORDS: Record<string, string> = { pending: 'Waiting for the connector', claimed: 'With the connector', sent: 'In Tally', failed: 'Tally refused it' };

export function registerTallyRoutes(app: FastifyInstance): void {
  // ---------- for the screens ----------
  app.get('/tally/status', { config: { permission: READ_TALLY } }, async () => {
    const [conn, keys, counts, seen, ledgers] = await Promise.all([
      app.db.query(
        `SELECT c.tally_company_name AS "tallyCompany", c.enabled, c.mode, c.proven_at IS NOT NULL AS proven, to_char(c.proven_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "provenOn",
                pu.full_name AS "provenBy", c.proven_note AS "provenNote", c.purchase_ledger_id::int AS "purchaseLedgerId", c.purchase_return_ledger_id::int AS "purchaseReturnLedgerId", c.sales_ledger_id::int AS "salesLedgerId", c.sales_return_ledger_id::int AS "salesReturnLedgerId", c.bank_ledger_id::int AS "bankLedgerId", c.cash_ledger_id::int AS "cashLedgerId", c.tds_receivable_ledger_id::int AS "tdsReceivableLedgerId", c.writeoff_ledger_id::int AS "writeoffLedgerId"
           FROM erp.tally_connection c LEFT JOIN erp.app_user pu ON pu.id = c.proven_by ORDER BY c.company_id LIMIT 1`,
      ),
      app.db.query(
        `SELECT k.id::int AS id, k.label, k.key_prefix AS prefix, to_char(k.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "createdOn", u.full_name AS "createdBy",
                k.revoked_at IS NOT NULL AS revoked, k.revoke_reason AS "revokeReason"
           FROM erp.tally_connector_key k JOIN erp.app_user u ON u.id = k.created_by ORDER BY k.id DESC`,
      ),
      app.db.query<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM erp.tally_voucher GROUP BY status`),
      app.db.query<{ at: string | null; online: boolean; connector: string | null; tally: string | null; company: string | null }>(
        `SELECT to_char(last_seen_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at, last_seen_at > now() - make_interval(mins => $1) AS online,
                connector_version AS connector, tally_version AS tally, tally_company AS company FROM erp.tally_connector_status ORDER BY company_id LIMIT 1`,
        [ONLINE_MINUTES],
      ),
      app.db.query(`SELECT l.id::int AS id, l.name FROM erp.tally_ledger l WHERE l.tally_group ILIKE '%purchase%' OR l.tally_group ILIKE '%expense%' ORDER BY l.name LIMIT 300`),
    ]);
    const c = conn.rows[0]!;
    const by = Object.fromEntries(counts.rows.map((r) => [r.status, r.n]));
    const stale = await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.tally_voucher WHERE status = 'claimed' AND claimed_at < now() - make_interval(mins => $1)`, [STALE_MINUTES]);
    return {
      connection: c,
      connector: seen.rows[0] ? { lastSeen: seen.rows[0].at, online: seen.rows[0].online, version: seen.rows[0].connector, tallyVersion: seen.rows[0].tally, tallyCompany: seen.rows[0].company } : null,
      keys: keys.rows,
      counts: { pending: by.pending ?? 0, claimed: by.claimed ?? 0, sent: by.sent ?? 0, failed: by.failed ?? 0, needsLook: stale.rows[0]!.n },
      ledgers: ledgers.rows,
    };
  });

  app.put<{ Body: Record<string, unknown> & { tallyCompany?: unknown; enabled?: unknown; purchaseLedgerId?: unknown; purchaseReturnLedgerId?: unknown } }>(
    '/tally/connection',
    { config: { permission: 'owner' }, schema: { body: anyObject } },
    async (request) => {
      const b = request.body;
      const name = clean(b.tallyCompany) || null;
      if (name && name.length > 200) throw new FlowError(400, 'The Tally company name is longer than 200 characters.');
      if (b.enabled === true && !name) throw new FlowError(400, 'Type the exact name of the Tally company before switching the link on.');
      await withActor(app.db, actorOf(request), (db) =>
        db.query(
          `UPDATE erp.tally_connection SET tally_company_name = $1, enabled = $2, purchase_ledger_id = $3, purchase_return_ledger_id = $4, sales_ledger_id = $5, sales_return_ledger_id = $6,
                  bank_ledger_id = $7, cash_ledger_id = $8, tds_receivable_ledger_id = $9, writeoff_ledger_id = $10`,
          [name, b.enabled === true, ...['purchaseLedgerId', 'purchaseReturnLedgerId', 'salesLedgerId', 'salesReturnLedgerId', 'bankLedgerId', 'cashLedgerId', 'tdsReceivableLedgerId', 'writeoffLedgerId'].map((k) => (b[k] ? idOf(b[k]) : null))],
        ),
      ).catch(rethrowDb);
      return { ok: true };
    },
  );

  // TL03: an Owner says the TEST copy matched the real books; only then can the link go Live.
  app.post<{ Body: { note?: unknown } }>('/tally/prove', { config: { permission: 'owner' }, schema: { body: anyObject } }, async (request) => {
    const note = needReason(request.body.note, 'the proof (what you compared on the TEST copy)');
    await withActor(app.db, actorOf(request, note), (db) =>
      db.query(`UPDATE erp.tally_connection SET proven_by = $1, proven_at = now(), proven_note = $2`, [request.user!.id, note.slice(0, 300)]),
    ).catch(rethrowDb);
    return { ok: true };
  });
  app.post<{ Body: { mode?: unknown } }>('/tally/mode', { config: { permission: 'owner' }, schema: { body: anyObject } }, async (request) => {
    const mode = request.body.mode === 'live' ? 'live' : 'test';
    await withActor(app.db, actorOf(request), (db) => db.query(`UPDATE erp.tally_connection SET mode = $1`, [mode])).catch((err) => {
      if (String((err as Error).message).includes('tally_connection_live_needs_proof')) throw new FlowError(409, 'It cannot go Live before an Owner has recorded that the TEST copy matched (TL03).');
      return rethrowDb(err);
    });
    return { ok: true };
  });

  app.post<{ Body: { label?: unknown } }>('/tally/keys', { config: { permission: 'owner' }, schema: { body: anyObject } }, async (request, reply) => {
    const label = clean(request.body.label);
    if (!label || label.length > 60) throw new FlowError(400, 'Name the computer this key is for, in up to 60 characters (for example “Office PC”).');
    const k = newConnectorKey();
    await withActor(app.db, actorOf(request), (db) =>
      db.query(`INSERT INTO erp.tally_connector_key (company_id, label, key_prefix, key_hash, created_by) SELECT min(id), $1, $2, $3, $4 FROM erp.company`, [label, k.prefix, k.hash, request.user!.id]),
    ).catch(rethrowDb);
    // The only time the key is ever shown.
    return reply.code(201).send({ key: k.key, prefix: k.prefix });
  });
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/tally/keys/:id/revoke',
    { config: { permission: 'owner' }, schema: { params: idParams, body: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 300 } } } } },
    async (request) => {
      const reason = needReason(request.body.reason, 'revoking the key');
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(`UPDATE erp.tally_connector_key SET revoked_by = $2, revoked_at = now(), revoke_reason = $3 WHERE id = $1 AND revoked_at IS NULL`, [request.params.id, request.user!.id, reason]);
        if (r.rowCount === 0) throw notFound('key');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.get<{ Querystring: { q?: string; status?: string; page?: number; pageSize?: number } }>(
    '/tally/vouchers',
    { config: { permission: READ_TALLY }, schema: { querystring: { type: 'object', additionalProperties: true } } },
    async (request) => {
      const { page, pageSize } = paging(request.query);
      const q = clean(request.query.q);
      const wanted = request.query.status ?? '';
      const status = wanted === 'needs_look' ? null : Object.keys(VOUCHER_WORDS).includes(wanted) ? wanted : null;
      const where = `($1 = '' OR v.voucher_number ILIKE $2 OR v.party ILIKE $2) AND ($3::text IS NULL OR v.status = $3)
                     AND ($4::boolean IS NOT TRUE OR (v.status = 'claimed' AND v.claimed_at < now() - make_interval(mins => $5)))`;
      const args = [q, likePattern(q), status, wanted === 'needs_look', STALE_MINUTES];
      const [list, total] = await Promise.all([
        app.db.query(
          `SELECT v.id::int AS id, v.voucher_type AS "voucherType", v.voucher_number AS "voucherNumber", to_char(v.voucher_date, 'YYYY-MM-DD') AS date, v.party, v.amount::text AS amount, v.status,
                  v.attempts, v.last_error AS "lastError", v.tally_ref AS "tallyRef", v.sent_mode AS "sentMode",
                  to_char(v.sent_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "sentAt",
                  (v.status = 'claimed' AND v.claimed_at < now() - make_interval(mins => $5)) AS "needsLook", v.source_type AS "sourceType", v.source_id::int AS "sourceId"
             FROM erp.tally_voucher v WHERE ${where} ORDER BY v.id DESC LIMIT $6 OFFSET $7`,
          [...args, pageSize, (page - 1) * pageSize],
        ),
        app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.tally_voucher v WHERE ${where}`, args),
      ]);
      return { vouchers: list.rows.map((r) => ({ ...r, statusLabel: VOUCHER_WORDS[r.status as string] })), total: total.rows[0]!.n, page, pageSize };
    },
  );

  // A failed voucher goes round again (after its cause is fixed); one the connector never answered for is settled by a person who looked in Tally.
  app.post<{ Params: { id: number } }>('/tally/vouchers/:id/retry', { config: { permission: 'tally.export' }, schema: { params: idParams } }, async (request) => {
    await withActor(app.db, actorOf(request), async (db) => {
      const r = await db.query(`UPDATE erp.tally_voucher SET status = 'pending' WHERE id = $1 AND status = 'failed'`, [request.params.id]);
      if (r.rowCount === 0) throw new FlowError(409, 'Only a voucher Tally refused can be sent again.');
    }).catch(rethrowDb);
    return { ok: true };
  });
  app.post<{ Params: { id: number }; Body: { inTally?: unknown; reason?: unknown } }>('/tally/vouchers/:id/settle', { config: { permission: 'tally.export' }, schema: { params: idParams, body: anyObject } }, async (request) => {
    const reason = needReason(request.body.reason, 'what you saw in Tally');
    await withActor(app.db, actorOf(request, reason), async (db) => {
      const inTally = request.body.inTally === true;
      const r = await db.query(
        inTally
          ? `UPDATE erp.tally_voucher t SET status = 'sent', sent_at = now(), sent_mode = c.mode, tally_ref = 'settled by a person' FROM erp.tally_connection c WHERE t.id = $1 AND t.status = 'claimed' AND c.company_id = t.company_id`
          : `UPDATE erp.tally_voucher SET status = 'pending' WHERE id = $1 AND status = 'claimed'`,
        [request.params.id],
      );
      if (r.rowCount === 0) throw new FlowError(409, 'Only a voucher with the connector can be settled.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // TL11: what we owe each vendor in the ERP against what Tally says on that vendor's ledger.
  app.get('/tally/reconciliation', { config: { permission: READ_TALLY } }, async () => {
    const { rows } = await app.db.query<{ id: number; code: string; vendor: string; ledger: string; erp: string; tally: string | null; as_of: string | null }>(
      `SELECT v.id::int AS id, v.code, v.legal_name AS vendor, l.name AS ledger,
              (coalesce((SELECT sum(erp.bill_balance(b.id)) FROM erp.purchase_bill b WHERE b.vendor_id = v.id AND b.status = 'posted'), 0)
               - coalesce((SELECT sum((erp.debit_note_totals(n.id)).grand_total) FROM erp.purchase_debit_note n WHERE n.vendor_id = v.id AND n.status = 'posted' AND n.bill_id IS NULL), 0))::text AS erp,
              tb.balance::text AS tally, to_char(tb.as_of AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS as_of
         FROM erp.vendor v JOIN erp.vendor_ledger vl ON vl.vendor_id = v.id JOIN erp.tally_ledger l ON l.id = vl.ledger_id
         LEFT JOIN erp.tally_balance tb ON tb.company_id = vl.company_id AND lower(tb.ledger_name) = lower(l.name)
        ORDER BY v.legal_name`,
    );
    const out = rows.map((r) => {
      const diff = r.tally === null ? null : fromPaise(paise(r.erp) - paise(r.tally));
      return { vendorId: r.id, code: r.code, vendor: r.vendor, ledger: r.ledger, erpBalance: r.erp, tallyBalance: r.tally, difference: diff, asOf: r.as_of, matches: diff !== null && paise(diff) === 0n };
    });
    return { rows: out, matched: out.filter((r) => r.matches).length, different: out.filter((r) => r.difference !== null && !r.matches).length, unknown: out.filter((r) => r.difference === null).length };
  });

  // ---------- for the connector ----------
  const asConnector = { permission: 'connector' as const, rateLimit: CONNECTOR_LIMIT };
  const callerAt = (request: { ip: string; headers: Record<string, unknown> }) => ({ userId: null, ip: request.ip, userAgent: String(request.headers['user-agent'] ?? '') || null });

  app.post<{ Body: { connectorVersion?: unknown; tallyVersion?: unknown; tallyCompany?: unknown } }>('/tally/connector/heartbeat', { config: asConnector, schema: { body: anyObject } }, async (request) => {
    const b = request.body ?? {};
    const text = (v: unknown, n: number) => clean(v).slice(0, n) || null;
    await app.db.query(
      `INSERT INTO erp.tally_connector_status (company_id, last_seen_at, connector_version, tally_version, tally_company, key_id) VALUES ($1, now(), $2, $3, $4, $5)
       ON CONFLICT (company_id) DO UPDATE SET last_seen_at = now(), connector_version = $2, tally_version = $3, tally_company = $4, key_id = $5`,
      [request.connector!.companyId, text(b.connectorVersion, 40), text(b.tallyVersion, 60), text(b.tallyCompany, 200), request.connector!.keyId],
    );
    const c = await app.db.query<{ enabled: boolean; mode: string; company: string | null }>(`SELECT enabled, mode, tally_company_name AS company FROM erp.tally_connection WHERE company_id = $1`, [request.connector!.companyId]);
    return { enabled: c.rows[0]!.enabled, mode: c.rows[0]!.mode, tallyCompany: c.rows[0]!.company };
  });

  // The connector asks for work. The voucher's XML is made here and kept exactly as handed over. A company name that is not the
  // configured one gets nothing: a voucher must never land in the wrong set of books.
  app.post<{ Body: { tallyCompany?: unknown; limit?: unknown } }>('/tally/connector/claim', { config: asConnector, schema: { body: anyObject } }, async (request) => {
    const limit = Math.min(Math.max(Number(request.body?.limit) || 10, 1), 25);
    const reported = clean(request.body?.tallyCompany);
    return withActor(app.db, callerAt(request), async (db) => {
      const c = await db.query<{ enabled: boolean; mode: string; company: string | null }>(`SELECT enabled, mode, tally_company_name AS company FROM erp.tally_connection WHERE company_id = $1 FOR UPDATE`, [request.connector!.companyId]);
      const conn = c.rows[0]!;
      if (!conn.enabled || !conn.company) return { vouchers: [], note: 'The Tally link is switched off in the ERP.' };
      if (reported !== conn.company) throw new FlowError(409, `The connector is on the Tally company “${reported || 'unknown'}” but the ERP is set to “${conn.company}”. Nothing was handed over.`);
      const due = await db.query<Queued & { id: number }>(
        `SELECT id::int AS id, company_id::int AS company_id, source_type, source_id::int AS source_id, change_no, voucher_number, voucher_date::text AS voucher_date FROM erp.tally_voucher WHERE status = 'pending' AND company_id = $1 ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [request.connector!.companyId, limit],
      );
      const out: { id: number; voucherNumber: string; voucherType: string; xml: string }[] = [];
      for (const v of due.rows) {
        await db.query(`UPDATE erp.tally_voucher SET status = 'claimed', claimed_at = now(), attempts = attempts + 1 WHERE id = $1`, [v.id]);
        const built = await loadVoucher(db, v);
        if ('problems' in built) {
          await db.query(`UPDATE erp.tally_voucher SET status = 'failed', last_error = $2 WHERE id = $1`, [v.id, built.problems.join(' ').slice(0, 1000)]);
          continue;
        }
        let xml: string;
        try {
          xml = voucherXml(conn.company, built.data);
        } catch (err) {
          await db.query(`UPDATE erp.tally_voucher SET status = 'failed', last_error = $2 WHERE id = $1`, [v.id, (err as Error).message.slice(0, 1000)]);
          continue;
        }
        await db.query(`UPDATE erp.tally_voucher SET xml = $2 WHERE id = $1`, [v.id, xml]);
        out.push({ id: v.id, voucherNumber: built.data.number, voucherType: built.data.type, xml });
      }
      return { vouchers: out, mode: conn.mode };
    }).catch(rethrowDb);
  });

  app.post<{ Body: { id?: unknown; ok?: unknown; tallyRef?: unknown; error?: unknown } }>('/tally/connector/result', { config: asConnector, schema: { body: anyObject } }, async (request) => {
    const voucherId = idOf(request.body?.id);
    if (!voucherId) throw new FlowError(400, 'Say which voucher the result is for.');
    await withActor(app.db, callerAt(request), async (db) => {
      const r =
        request.body.ok === true
          ? await db.query(
              `UPDATE erp.tally_voucher t SET status = 'sent', sent_at = now(), sent_mode = c.mode, tally_ref = $2, last_error = NULL FROM erp.tally_connection c
                WHERE t.id = $1 AND t.status = 'claimed' AND c.company_id = t.company_id AND t.company_id = $3`,
              [voucherId, clean(request.body.tallyRef).slice(0, 100) || null, request.connector!.companyId],
            )
          : await db.query(`UPDATE erp.tally_voucher SET status = 'failed', last_error = $2 WHERE id = $1 AND status = 'claimed' AND company_id = $3`, [voucherId, (clean(request.body.error) || 'Tally refused it without saying why.').slice(0, 1000), request.connector!.companyId]);
      if (r.rowCount === 0) throw new FlowError(409, 'That voucher is not with the connector.');
    }).catch(rethrowDb);
    return { ok: true };
  });

  // Tally's own ledgers and balances. New ledgers are added to the ERP's list (never overwritten, never linked by guess); balances
  // are kept apart for the check (credit positive: what we owe).
  app.post<{ Body: { ledgers?: unknown } }>('/tally/connector/masters', { config: asConnector, bodyLimit: 5_000_000, schema: { body: anyObject } }, async (request) => {
    const rows = Array.isArray(request.body?.ledgers) ? (request.body.ledgers as Record<string, unknown>[]) : [];
    if (rows.length > 20000) throw new FlowError(400, 'Send the ledgers in parts of at most 20,000.');
    const clean2: { name: string; parent: string; balance: string | null }[] = [];
    for (const r of rows) {
      const name = clean(r.name);
      const parent = clean(r.parent);
      if (!name || name.length > 200 || !parent || parent.length > 200) continue;
      const bal = r.balance == null || r.balance === '' ? null : parseRupees(String(r.balance).replace(/^-/, ''));
      if (r.balance != null && r.balance !== '' && (typeof r.balance !== 'string' || !bal || !bal.ok)) throw new FlowError(400, `The balance of “${name}” must be sent as text with at most 2 decimals.`);
      clean2.push({ name, parent, balance: bal && bal.ok ? `${String(r.balance).startsWith('-') ? '-' : ''}${bal.value}` : null });
    }
    const company = request.connector!.companyId;
    let added = 0;
    await withActor(app.db, callerAt(request), async (db) => {
      for (const l of clean2) {
        const r = await db.query(`INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES ($1, $2, $3) ON CONFLICT (company_id, lower(name)) DO NOTHING`, [company, l.name, l.parent]);
        added += r.rowCount ?? 0;
        if (l.balance !== null) {
          await db.query(
            `INSERT INTO erp.tally_balance (company_id, ledger_name, balance, as_of) VALUES ($1, $2, $3::numeric, now())
             ON CONFLICT (company_id, ledger_name) DO UPDATE SET balance = $3::numeric, as_of = now()`,
            [company, l.name, l.balance],
          );
        }
      }
    }).catch(rethrowDb);
    return { received: clean2.length, ledgersAdded: added };
  });
}
