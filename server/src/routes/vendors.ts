// Vendors and transporters (V01–V12, T01–T06), bank accounts (V08) and
// freight rate contracts (T05, T06).

import type { FastifyInstance } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { MakerCheckerError } from '../auth/makerChecker.js';
import { FieldsError, linkTallyLedger, loadStates, maskAccount, rethrowDb, ruleContext, savedDesignations, stateCodes, tallyLedgerOwner } from '../parties/common.js';
import { atRow, insertAddress, insertContact, updateContact } from '../parties/customers.js';
import { sendWorkbook } from '../parties/excel.js';
import { twinMessage, unregisteredTwinAfterChange } from '../parties/identity.js';
import { checkAddress, checkBankAccount, checkContact, checkDocument, checkFreight, checkVehicle, checkVendor, clean, gstinProblem, MAX_COPIES_PER_SAVE, MAX_DOCUMENT_BYTES, normaliseGstin, type FieldErrors, type VendorInput } from '../parties/rules.js';
import { bankDocuments, createVendor, exportVendors, getVendor, insertDocument, listVendors, samePanVendors, saveBankAccounts, vendorByGstin, vendorHistory, type VendorListFilter } from '../parties/vendors.js';
import { may } from './customers.js';
import { replacedMatches } from '../parties/customers.js';
import { similarParties } from '../parties/identity.js';
import { decisionBody, requireReviewed } from '../review.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 1, maxLength: 500 } } };
const anyObject = { type: 'object', maxProperties: 40 };
const listQuery = {
  type: 'object',
  properties: {
    q: { type: 'string', maxLength: 100 },
    status: { type: 'string', enum: ['active', 'inactive', 'blocked', 'hold', 'all'] },
    // "transporter" (the Transporters list), the id of a vendor type, or all.
    type: { type: 'string', pattern: '^(all|transporter|[0-9]{1,15})$' },
    sort: { type: 'string', enum: ['name', 'code', 'state', 'created'] },
    dir: { type: 'string', enum: ['asc', 'desc'] },
    page: { type: 'integer', minimum: 1, maximum: 100000 },
    pageSize: { type: 'integer', minimum: 5, maximum: 200 },
    forPicker: { type: 'boolean' },
  },
};

export function todayIn(app: FastifyInstance): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(app.clock.now());
}

function reasonOf(body: { reason: string }): string {
  const r = clean(body.reason);
  if (!r) throw new FlowError(400, 'Give a reason.');
  return r;
}

// 5 MB of file is about 6.7 MB of base64, plus the account's own fields.
const DOCUMENT_BODY_LIMIT = Math.ceil((MAX_DOCUMENT_BYTES * 4) / 3) + 64 * 1024;
/** The vendor form with its bank accounts: up to MAX_COPIES_PER_SAVE cheque copies in one save (step 2r1). */
const FORM_BODY_LIMIT = DOCUMENT_BODY_LIMIT * MAX_COPIES_PER_SAVE + 256 * 1024;


async function vendorExists(app: FastifyInstance, vendorId: number): Promise<{ isTransporter: boolean; state_code: string; abroad: string | null }> {
  const { rows } = await app.db.query<{ isTransporter: boolean; state_code: string; abroad: string | null }>(
    'SELECT erp.transporter_type_id() = ANY (type_ids) AS "isTransporter", state_code, country_code AS abroad FROM erp.vendor WHERE id = $1',
    [vendorId],
  );
  if (!rows[0]) throw new FlowError(404, 'No such vendor.');
  return rows[0];
}

export function registerVendorRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: VendorListFilter }>('/vendors', { config: { permission: 'vendor.view' }, schema: { querystring: listQuery } }, async (request) => {
    const r = await listVendors(app.db, request.query);
    const replaced = request.query.forPicker && request.query.q ? await replacedMatches(app.db, 'vendor', request.query.q) : undefined;
    return { vendors: r.rows, total: r.total, ...(replaced ? { replaced } : {}) };
  });

  app.get<{ Querystring: VendorListFilter }>('/vendors/export.xlsx', { config: { permission: 'vendor.view' }, schema: { querystring: listQuery } }, async (request, reply) => {
    const rows = await exportVendors(app.db, request.query);
    return sendWorkbook(reply, request.query.type === 'transporter' ? 'transporters.xlsx' : 'vendors.xlsx', 'Vendors', [
      ['Code', 'code'], ['Vendor', 'legalName'], ['Types', 'types'], ['GSTIN', 'gstin'], ['PAN', 'pan'], ['State', 'stateName'], ['City', 'city'], ['Mobile', 'phone'],
      ['Status', 'status'], ['Status reason', 'statusReason'], ['Credit days', 'creditDays'], ['Purchase hold', 'purchaseHold'], ['Payment hold', 'paymentHold'],
      ['Udyam', 'msmeUdyam'], ['MSME size', 'msmeSize'], ['MSME activity', 'msmeActivity'], ['Vehicles', 'vehicles'], ['Bank account', 'bankAccount'],
    ], rows);
  });

  app.get<{ Querystring: { gstin?: string; name?: string } }>(
    '/vendors/check',
    { config: { permission: 'vendor.view' }, schema: { querystring: { type: 'object', properties: { gstin: { type: 'string', maxLength: 30 }, name: { type: 'string', maxLength: 200 } } } } },
    async (request) => {
      const out: Record<string, unknown> = { similar: request.query.name ? await similarParties(app.db, 'vendor', request.query.name) : [] };
      if (request.query.gstin) {
        const gstin = normaliseGstin(request.query.gstin);
        const states = await loadStates(app.db);
        const problem = gstinProblem(gstin, await stateCodes(app.db));
        out.gstin = gstin;
        out.problem = problem;
        if (!problem) {
          const existing = await vendorByGstin(app.db, gstin);
          Object.assign(out, {
            stateCode: gstin.slice(0, 2),
            stateName: states.find((s) => s.code === gstin.slice(0, 2))?.name ?? null,
            pan: gstin.slice(2, 12),
            existing: existing ? { ...existing, message: `This GSTIN already belongs to ${existing.legalName} (${existing.code}).` } : null,
            samePan: (await samePanVendors(app.db, gstin.slice(2, 12))).filter((v) => v.gstin !== gstin),
          });
        }
      }
      return out;
    },
  );

  app.get<{ Params: { id: number } }>('/vendors/:id', { config: { permission: 'vendor.view' }, schema: { params: { type: 'object', properties: { id } } } }, async (request) => {
    const v = await getVendor(app.db, request.params.id, may(request, 'vendor.bank.approve'), request.user!.id);
    if (!v) throw new FlowError(404, 'No such vendor.');
    return {
      vendor: v,
      may: {
        edit: may(request, 'vendor.edit'),
        approveBank: may(request, 'vendor.bank.approve'),
        approve: may(request, 'master.approve'),
        correctGstin: may(request, 'master.approve'),
        replace: may(request, 'master.approve'),
        history: may(request, 'activity.log.view'),
        finalize: request.user!.isOwner,
        reactivateDirectly: request.user!.isOwner,
      },
      me: request.user!.id,
    };
  });

  app.get<{ Params: { id: number } }>('/vendors/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: { type: 'object', properties: { id } } } }, async (request) => ({
    entries: await vendorHistory(app.db, request.params.id),
  }));

  // Step 2r1: the form brings every contact and bank account at once (each account with its optional cheque copy).
  app.post<{ Body: VendorInput }>('/vendors', { config: { permission: 'vendor.create' }, bodyLimit: FORM_BODY_LIMIT, schema: { body: anyObject } }, async (request, reply) => {
    const { errors, value } = checkVendor(request.body, await ruleContext(app.db), [], { form: true });
    if (!value) throw new FieldsError(errors);
    const user = request.user!;
    const created = await withActor(app.db, actorOf(request), (db) => createVendor(db, value, { userId: user.id, isOwner: user.isOwner })).catch(rethrowDb);
    return reply.code(201).send(created);
  });

  // Everything except the GSTIN, which identifies the vendor (V04).
  app.put<{ Params: { id: number }; Body: VendorInput }>('/vendors/:id', { config: { permission: 'vendor.edit' }, bodyLimit: FORM_BODY_LIMIT, schema: { params: { type: 'object', properties: { id } }, body: anyObject } }, async (request) => {
    const current = await app.db.query<{ is_unregistered: boolean; is_overseas: boolean; country_code: string | null; gstin: string | null; state_code: string; pan: string | null; type_ids: number[] }>(
      'SELECT is_unregistered, is_overseas, country_code, gstin, state_code, pan, type_ids::int[] AS type_ids FROM erp.vendor WHERE id = $1',
      [request.params.id],
    );
    const cur = current.rows[0];
    if (!cur) throw new FlowError(404, 'No such vendor.');
    const input: VendorInput = { ...request.body, unregistered: cur.is_unregistered, overseas: cur.is_overseas, countryCode: cur.country_code, gstin: cur.gstin, stateCode: cur.state_code, pan: cur.is_unregistered ? request.body.pan : null, address: null, contact: null };
    const ctx = await ruleContext(app.db);
    ctx.lookups.savedDesignations = await savedDesignations(app.db, { vendorId: request.params.id });
    const { errors, value } = checkVendor(input, ctx, cur.type_ids, { form: true });
    if (!value) throw new FieldsError(errors);
    if (value.tallyLedger) {
      const owner = await tallyLedgerOwner(app.db, value.tallyLedger);
      if (owner && !(owner.kind === 'vendor' && owner.id === request.params.id)) throw new FieldsError({ tallyLedger: `The Tally ledger “${value.tallyLedger}” is already linked to ${owner.label}.` });
    }
    await withActor(app.db, actorOf(request), async (db) => {
      await db.query(
        `UPDATE erp.vendor SET legal_name = $2, type_ids = $3, pan = CASE WHEN gstin IS NULL THEN $4 ELSE pan END, credit_days = $5,
                msme_udyam = $6, msme_size = $7, msme_activity = $8
          WHERE id = $1`,
        [request.params.id, value.legalName, value.typeIds, value.pan, value.creditDays, value.msmeUdyam, value.msmeSize, value.msmeActivity],
      );
      const twin = await unregisteredTwinAfterChange(db, 'vendor', request.params.id);
      if (twin) throw new FieldsError({ legalName: twinMessage('vendor', twin) });
      // Step 2r1: contacts changed or added, and bank accounts added, made the default or replaced — in this one save.
      const hasPrimary = (await db.query('SELECT 1 FROM erp.contact WHERE vendor_id = $1 AND is_primary AND is_active', [request.params.id])).rows.length > 0;
      for (const [i, c] of value.contacts.entries()) {
        const label = `Contact ${i + 1}`;
        if (c.id !== null) await atRow(label, () => updateContact(db, { vendorId: request.params.id }, { ...c, id: c.id! }));
        else await atRow(label, () => insertContact(db, { vendorId: request.params.id }, c, !hasPrimary && i === 0));
      }
      await saveBankAccounts(db, request.params.id, value.bankAccounts, { userId: request.user!.id, isOwner: request.user!.isOwner });
      const now = await db.query<{ name: string }>('SELECT t.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger t ON t.id = vl.ledger_id WHERE vl.vendor_id = $1', [request.params.id]);
      const linked = now.rows[0];
      if (linked && (!value.tallyLedger || linked.name.toLowerCase() !== value.tallyLedger.toLowerCase())) {
        throw new FlowError(409, `This vendor is already linked to the Tally ledger “${linked.name}”. A Tally link is made once (C14); ask the Owner if it is wrong.`);
      }
      if (!linked && value.tallyLedger) {
        const ledgerId = await linkTallyLedger(db, { name: value.tallyLedger, group: 'Sundry Creditors', batchId: null });
        await db.query('INSERT INTO erp.vendor_ledger (company_id, vendor_id, ledger_id) SELECT company_id, $1, id FROM erp.tally_ledger WHERE id = $2', [request.params.id, ledgerId]);
      }
    }).catch(rethrowDb);
    return { ok: true };
  });

  // V06: status with a reason for Inactive and Blocked. Making it active again (owner, 24 Oct 2026):
  // approved by an Owner or the Accounts head, never by the person who asked; an Owner's own change applies at once.
  app.post<{ Params: { id: number }; Body: { status: 'active' | 'inactive' | 'blocked'; reason: string } }>(
    '/vendors/:id/status',
    {
      config: { permission: 'vendor.edit' },
      schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['status', 'reason'], properties: { status: { type: 'string', enum: ['active', 'inactive', 'blocked'] }, reason: { type: 'string', maxLength: 500 } } } },
    },
    async (request, reply) => {
      const reason = reasonOf(request.body);
      const user = request.user!;
      const result = await withActor(app.db, actorOf(request, reason), async (db) => {
        const cur = await db.query<{ status: string; replaced_by_id: number | null }>('SELECT status, replaced_by_id FROM erp.vendor WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0]) throw new FlowError(404, 'No such vendor.');
        if (request.body.status !== 'active') {
          await db.query('UPDATE erp.vendor SET status = $2, status_reason = $3 WHERE id = $1', [request.params.id, request.body.status, reason]);
          return { applied: true };
        }
        if (cur.rows[0].status === 'active') throw new FlowError(409, 'This vendor is already active.');
        if (cur.rows[0].replaced_by_id) throw new FlowError(409, 'This vendor was replaced by another one and stays inactive.');
        if (user.isOwner) {
          await db.query(`UPDATE erp.vendor SET status = 'active', status_reason = NULL WHERE id = $1`, [request.params.id]);
          return { applied: true };
        }
        const open = await db.query(`SELECT 1 FROM erp.change_request WHERE entity = 'vendor' AND entity_id = $1 AND kind = 'reactivate' AND status = 'pending'`, [request.params.id]);
        if (open.rows.length) throw new FlowError(409, 'A request to make this vendor active again is already waiting for approval.');
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.change_request (entity, entity_id, kind, proposed, reason, requested_by) VALUES ('vendor', $1, 'reactivate', '{"status":"active"}', $2, $3) RETURNING id`,
          [request.params.id, reason, user.id],
        );
        return { applied: false, requestId: r.rows[0]!.id };
      }).catch(rethrowDb);
      return reply.code(result.applied ? 200 : 202).send(result);
    },
  );

  // V09: purchase hold stops new POs; payment hold stops payments. Each with a reason.
  app.post<{ Params: { id: number }; Body: { hold: 'purchase' | 'payment'; on: boolean; reason: string } }>(
    '/vendors/:id/hold',
    {
      config: { permission: 'vendor.edit' },
      schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['hold', 'on', 'reason'], properties: { hold: { type: 'string', enum: ['purchase', 'payment'] }, on: { type: 'boolean' }, reason: { type: 'string', maxLength: 500 } } } },
    },
    async (request) => {
      const reason = reasonOf(request.body);
      const sql =
        request.body.hold === 'purchase'
          ? 'UPDATE erp.vendor SET purchase_hold = $2, purchase_hold_reason = CASE WHEN $2 THEN $3 END WHERE id = $1'
          : 'UPDATE erp.vendor SET payment_hold = $2, payment_hold_reason = CASE WHEN $2 THEN $3 END WHERE id = $1';
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(sql, [request.params.id, request.body.on, reason]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such vendor.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- addresses and contacts ----------

  app.post<{ Params: { id: number }; Body: { address: Record<string, string>; isDefault?: boolean } }>(
    '/vendors/:id/addresses',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['address'], properties: { address: anyObject, isDefault: { type: 'boolean' } } } } },
    async (request, reply) => {
      const v = await vendorExists(app, request.params.id);
      const errors: FieldErrors = {};
      const a = checkAddress(request.body.address, 'address', errors, await ruleContext(app.db), v.state_code, v.abroad);
      if (!a) throw new FieldsError(errors);
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const has = await db.query(`SELECT 1 FROM erp.address WHERE vendor_id = $1 AND kind = 'billing' AND is_default AND is_active`, [request.params.id]);
        if (request.body.isDefault) await db.query(`UPDATE erp.address SET is_default = false WHERE vendor_id = $1 AND kind = 'billing' AND is_default`, [request.params.id]);
        const addressId = await insertAddress(db, { vendorId: request.params.id }, 'billing', a, Boolean(request.body.isDefault) || has.rows.length === 0);
        const twin = await unregisteredTwinAfterChange(db, 'vendor', request.params.id);
        if (twin) throw new FieldsError({ 'address.city': twinMessage('vendor', twin) });
        return addressId;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.post<{ Params: { id: number; addressId: number }; Body: { reason: string } }>(
    '/vendors/:id/addresses/:addressId/deactivate',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id, addressId: id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.address SET is_active = false, is_default = false WHERE id = $1 AND vendor_id = $2 AND is_active', [request.params.addressId, request.params.id]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such active address for this vendor.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { contact: Record<string, string>; isPrimary?: boolean } }>(
    '/vendors/:id/contacts',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['contact'], properties: { contact: anyObject, isPrimary: { type: 'boolean' } } } } },
    async (request, reply) => {
      const v = await vendorExists(app, request.params.id);
      const errors: FieldErrors = {};
      const c = checkContact(request.body.contact, 'contact', errors, (await ruleContext(app.db)).lookups, v.abroad !== null, 'vendor');
      if (!c) throw new FieldsError(errors);
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const has = await db.query('SELECT 1 FROM erp.contact WHERE vendor_id = $1 AND is_primary AND is_active', [request.params.id]);
        if (request.body.isPrimary) await db.query('UPDATE erp.contact SET is_primary = false WHERE vendor_id = $1 AND is_primary', [request.params.id]);
        return insertContact(db, { vendorId: request.params.id }, c, Boolean(request.body.isPrimary) || has.rows.length === 0);
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.post<{ Params: { id: number; contactId: number }; Body: { reason: string } }>(
    '/vendors/:id/contacts/:contactId/deactivate',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id, contactId: id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.contact SET is_active = false, is_primary = false WHERE id = $1 AND vendor_id = $2 AND is_active', [request.params.contactId, request.params.id]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such active contact for this vendor.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- bank accounts (V08) ----------

  // V08: a new account waits for an Owner's approval. Bank name and branch are required; a copy of the
  // cancelled cheque or bank letter is optional and may be attached now or later (owner, 25 Oct 2026).
  app.post<{ Params: { id: number }; Body: { bankName: string; branch: string; accountName: string; accountNumber: string; ifsc: string; document?: { fileName: string; fileBase64: string } | null } }>(
    '/vendors/:id/bank-accounts',
    { config: { permission: 'vendor.edit' }, bodyLimit: DOCUMENT_BODY_LIMIT, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request, reply) => {
      await vendorExists(app, request.params.id);
      const { errors, value } = checkBankAccount(request.body);
      const doc = request.body.document ? checkDocument(request.body.document, 'document', errors) : null;
      if (!value || Object.keys(errors).length) throw new FieldsError(errors);
      const user = request.user!;
      const newId = await withActor(app.db, actorOf(request, 'New bank account, waiting for approval'), async (db) => {
        // A rejected or retired account may be entered again (e.g. with the holder's name corrected): it is a new
        // record that waits for a fresh approval; the old one keeps its history.
        const dup = await db.query(
          `SELECT status FROM erp.vendor_bank_account WHERE vendor_id = $1 AND account_number = $2 AND ifsc = $3 AND status IN ('pending', 'approved')`,
          [request.params.id, value.accountNumber, value.ifsc],
        );
        if (dup.rows[0]) throw new FieldsError({ accountNumber: `This account is already recorded for this vendor (${dup.rows[0].status === 'pending' ? 'waiting for approval' : 'approved'}).` });
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.vendor_bank_account (vendor_id, bank_name, branch, account_name, account_number, ifsc, requested_by, requested_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [request.params.id, value.bankName, value.branch, value.accountName, value.accountNumber, value.ifsc, user.id, app.clock.now()],
        );
        if (doc) await insertDocument(db, r.rows[0]!.id, doc, user.id, app.clock.now());
        return r.rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId, status: 'pending' });
    },
  );

  // A copy attached later, to any account of the vendor. A wrong copy stays in the history; the newest is shown first.
  app.post<{ Params: { id: number }; Body: { fileName: string; fileBase64: string } }>(
    '/bank-accounts/:id/documents',
    { config: { permission: 'vendor.edit' }, bodyLimit: DOCUMENT_BODY_LIMIT, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request, reply) => {
      const errors: FieldErrors = {};
      const doc = checkDocument(request.body, 'document', errors);
      if (!doc) throw new FieldsError(errors);
      const user = request.user!;
      const newId = await withActor(app.db, actorOf(request, 'Copy of the cancelled cheque or bank letter attached'), async (db) => {
        const b = await db.query('SELECT 1 FROM erp.vendor_bank_account WHERE id = $1', [request.params.id]);
        if (!b.rows[0]) throw new FlowError(404, 'No such bank account.');
        return insertDocument(db, request.params.id, doc, user.id, app.clock.now());
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  // Opened only by holders of vendor.bank.approve and by the person who uploaded it; every opening is logged.
  // The address ends with the file's name (…/7/cheque.pdf), so the browser opens it as a file.
  app.get<{ Params: { id: number; fileName: string } }>(
    '/bank-documents/:id/:fileName',
    { config: { permission: 'any:vendor.bank.approve|vendor.edit' }, schema: { params: { type: 'object', properties: { id, fileName: { type: 'string', maxLength: 300 } } } } },
    async (request, reply) => {
    const user = request.user!;
    const { rows } = await app.db.query<{ file_name: string; content_type: string; content: Buffer; uploaded_by: number; bank_account_id: number }>(
      'SELECT file_name, content_type, content, uploaded_by, bank_account_id FROM erp.vendor_bank_document WHERE id = $1',
      [request.params.id],
    );
    const d = rows[0];
    if (!d) throw new FlowError(404, 'No such file.');
    if (!may(request, 'vendor.bank.approve') && d.uploaded_by !== user.id) {
      throw new FlowError(403, 'Only an approver of bank accounts or the person who attached it may open this file.');
    }
    await withActor(app.db, actorOf(request, 'Copy of the cancelled cheque or bank letter opened'), (db) =>
      db.query(
        `INSERT INTO erp.activity_log (user_id, ip, user_agent, table_name, record_id, action, changes, reason)
         VALUES ($1, $2, $3, 'vendor_bank_document', $4, 'view', $5, 'Copy of the cancelled cheque or bank letter opened')`,
        [user.id, request.ip, request.headers['user-agent'] ?? null, String(request.params.id), JSON.stringify({ file_name: { old: d.file_name } })],
      ),
    );
    const safeName = d.file_name.replace(/[^A-Za-z0-9._ -]/g, '_');
    return reply
      .header('content-type', d.content_type)
      .header('content-disposition', `inline; filename="${safeName}"`)
      .header('cache-control', 'no-store')
      // Only the file itself: no scripts, no other content. (No "sandbox": it stops the browser's own PDF viewer.)
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'")
      .send(d.content);
    },
  );

  // Approved or rejected by someone other than the person who entered it — Owners included,
  // because this protects against fake "we have changed our bank" requests (V08).
  for (const decision of ['approve', 'reject'] as const) {
    app.post<{ Params: { id: number }; Body: { note?: string; version?: string } }>(
      `/bank-accounts/:id/${decision}`,
      { config: { permission: 'vendor.bank.approve' }, schema: { params: { type: 'object', properties: { id } }, body: decisionBody } },
      async (request) => {
        const user = request.user!;
        const note = clean(request.body?.note) || null;
        if (decision === 'reject' && !note) throw new FieldsError({ note: 'Say why the account is rejected.' });
        await withActor(app.db, actorOf(request, note), async (db) => {
          const r = await db.query<{ requested_by: number; status: string }>('SELECT requested_by, status FROM erp.vendor_bank_account WHERE id = $1 FOR UPDATE', [request.params.id]);
          const b = r.rows[0];
          if (!b) throw new FlowError(404, 'No such bank account.');
          if (b.status !== 'pending') throw new FlowError(409, 'This bank account was already decided.');
          if (b.requested_by === user.id) throw new MakerCheckerError();
          await requireReviewed(db, 'bank_account', request.params.id, request.body?.version);
          await db.query('UPDATE erp.vendor_bank_account SET status = $2, decided_by = $3, decided_at = $4, decision_note = $5 WHERE id = $1', [
            request.params.id,
            decision === 'approve' ? 'approved' : 'rejected',
            user.id,
            app.clock.now(),
            note,
          ]);
        }).catch(rethrowDb);
        return { ok: true };
      },
    );
  }

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/bank-accounts/:id/retire',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(
          `UPDATE erp.vendor_bank_account SET status = 'retired', retired_by = $2, retired_at = $3, retire_reason = $4 WHERE id = $1 AND status = 'approved'`,
          [request.params.id, request.user!.id, app.clock.now(), reason],
        );
        if (r.rowCount === 0) throw new FlowError(409, 'Only an approved account can be retired; a pending one is rejected by an approver.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- vehicles of a transporter (owner, 25 Oct 2026) ----------

  app.post<{ Params: { id: number }; Body: { vehicleNo: string; vehicleTypeId: number } }>(
    '/vendors/:id/vehicles',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request, reply) => {
      const v = await vendorExists(app, request.params.id);
      if (!v.isTransporter) throw new FlowError(409, 'Vehicles are only for a vendor with the Transporter type.');
      const { errors, value } = checkVehicle(request.body, (await ruleContext(app.db)).lookups);
      if (!value) throw new FieldsError(errors);
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const taken = await db.query<{ code: string; legal_name: string }>(
          `SELECT v.code, v.legal_name FROM erp.vendor_vehicle vv JOIN erp.vendor v ON v.id = vv.vendor_id WHERE vv.vehicle_no = $1 AND vv.is_active`,
          [value.vehicleNo],
        );
        if (taken.rows[0]) throw new FieldsError({ vehicleNo: `${value.vehicleNo} is already recorded for ${taken.rows[0].legal_name} (${taken.rows[0].code}). If it was sold, deactivate it there first.` });
        const r = await db.query<{ id: number }>(
          'INSERT INTO erp.vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id, created_by, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [request.params.id, value.vehicleNo, value.vehicleTypeId, request.user!.id, app.clock.now()],
        );
        return r.rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/vehicles/:id/deactivate',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.vendor_vehicle SET is_active = false, deactivated_reason = $2 WHERE id = $1 AND is_active', [request.params.id, reason]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such active vehicle.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- freight rate contracts (T05, T06) ----------

  app.post<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/vendors/:id/freight-contracts',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request, reply) => {
      const v = await vendorExists(app, request.params.id);
      if (!v.isTransporter) throw new FlowError(409, 'Freight contracts are only for transporters (V05).');
      const { errors, value } = checkFreight(request.body);
      if (!value) throw new FieldsError(errors);
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.freight_contract (transporter_id, from_city, to_city, vehicle_type, rate_basis, rate, minimum_charge, effective, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, daterange($8::date, $9::date, '[]'), $10) RETURNING id`,
          [request.params.id, value.fromCity, value.toCity, value.vehicleType, value.rateBasis, value.rate, value.minimumCharge, value.effectiveFrom, value.effectiveTo, request.user!.id],
        );
        return r.rows[0]!.id;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.put<{ Params: { id: number }; Body: Record<string, unknown> }>(
    '/freight-contracts/:id',
    { config: { permission: 'vendor.edit' }, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request) => {
      const { errors, value } = checkFreight(request.body);
      if (!value) throw new FieldsError(errors);
      await withActor(app.db, actorOf(request), async (db) => {
        const cur = await db.query<{ status: string }>('SELECT status FROM erp.freight_contract WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!cur.rows[0]) throw new FlowError(404, 'No such contract.');
        if (cur.rows[0].status === 'finalized') throw new FlowError(409, 'This contract is finalized. Only an Owner can reopen it before it is changed (T06).');
        await db.query(
          `UPDATE erp.freight_contract SET from_city = $2, to_city = $3, vehicle_type = $4, rate_basis = $5, rate = $6, minimum_charge = $7, effective = daterange($8::date, $9::date, '[]') WHERE id = $1`,
          [request.params.id, value.fromCity, value.toCity, value.vehicleType, value.rateBasis, value.rate, value.minimumCharge, value.effectiveFrom, value.effectiveTo],
        );
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // Finalized as the Owner saw it: a contract changed after it was opened is refused (owner, 26 Oct 2026).
  app.post<{ Params: { id: number }; Body: { version?: string } }>(
    '/freight-contracts/:id/finalize',
    { config: { permission: 'owner' }, schema: { params: { type: 'object', properties: { id } }, body: decisionBody } },
    async (request) => {
      await withActor(app.db, actorOf(request, 'Contract finalized'), async (db) => {
        const cur = await db.query<{ status: string }>('SELECT status FROM erp.freight_contract WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (cur.rows[0]?.status !== 'draft') throw new FlowError(409, 'No such draft contract.');
        await requireReviewed(db, 'freight_contract', request.params.id, request.body?.version);
        await db.query(`UPDATE erp.freight_contract SET status = 'finalized', finalized_by = $2, finalized_at = $3 WHERE id = $1`, [request.params.id, request.user!.id, app.clock.now()]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // Reopened as the Owner saw it, like Finalize (Codex P1): a contract reopened and finalized again since is refused.
  app.post<{ Params: { id: number }; Body: { reason: string; version?: string } }>(
    '/freight-contracts/:id/reopen',
    {
      config: { permission: 'owner' },
      schema: { params: { type: 'object', properties: { id } }, body: { ...reasonBody, properties: { ...reasonBody.properties, version: { type: 'string', maxLength: 100 } } } },
    },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, `Contract reopened: ${reason}`), async (db) => {
        const cur = await db.query<{ status: string }>('SELECT status FROM erp.freight_contract WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (cur.rows[0]?.status !== 'finalized') throw new FlowError(409, 'No such finalized contract.');
        await requireReviewed(db, 'freight_contract', request.params.id, request.body.version);
        await db.query(`UPDATE erp.freight_contract SET status = 'draft', finalized_by = NULL, finalized_at = NULL WHERE id = $1`, [request.params.id]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- one place for everything waiting for approval ----------

  // Only someone who approves something sees this screen (the same permissions as its menu entry).
  app.get('/approvals', { config: { permission: 'any:customer.credit.override|vendor.bank.approve|master.approve|grade.manage' } }, async (request) => {
    const user = request.user!;
    const out: Record<string, unknown> = { me: user.id };
    if (may(request, 'customer.credit.override')) {
      const { rows } = await app.db.query(
        `SELECT r.id, r.kind, r.proposed, r.reason, r.requested_at AS "requestedAt", ru.full_name AS "requestedBy", r.requested_by AS "requestedById",
                c.id AS "customerId", c.code, c.legal_name AS "legalName", s.plant_name AS "plantName",
                s.credit_basis AS "currentBasis", s.credit_days AS "currentDays", s.credit_limit::text AS "currentLimit", s.no_limit AS "currentNoLimit",
                c.status AS "currentStatus", c.status_reason AS "currentStatusReason", erp.review_version('change_request', r.id) AS version
           FROM erp.change_request r JOIN erp.app_user ru ON ru.id = r.requested_by
           LEFT JOIN erp.customer_site s ON r.entity = 'customer_site' AND s.id = r.entity_id
           JOIN erp.customer c ON c.id = CASE WHEN r.entity = 'customer' THEN r.entity_id ELSE s.customer_id END
          WHERE r.status = 'pending' AND r.entity IN ('customer', 'customer_site') ORDER BY r.id`,
      );
      out.customerRequests = rows;
    }
    if (may(request, 'master.approve')) {
      const { rows } = await app.db.query(
        `SELECT r.id, r.kind, r.reason, r.requested_at AS "requestedAt", ru.full_name AS "requestedBy", r.requested_by AS "requestedById",
                v.id AS "vendorId", v.code, v.legal_name AS "legalName", v.status AS "currentStatus", v.status_reason AS "currentStatusReason",
                erp.review_version('change_request', r.id) AS version
           FROM erp.change_request r JOIN erp.app_user ru ON ru.id = r.requested_by JOIN erp.vendor v ON v.id = r.entity_id
          WHERE r.status = 'pending' AND r.entity = 'vendor' ORDER BY r.id`,
      );
      out.vendorRequests = rows;
    }
    if (may(request, 'vendor.bank.approve')) {
      const { rows } = await app.db.query(
        `SELECT b.id, b.bank_name AS "bankName", b.branch, b.account_name AS "accountName", b.account_number AS "accountNumber", b.ifsc, b.requested_at AS "requestedAt",
                ru.full_name AS "requestedBy", b.requested_by AS "requestedById", v.id AS "vendorId", v.code, v.legal_name AS "legalName",
                (SELECT o.account_number FROM erp.vendor_bank_account o WHERE o.vendor_id = v.id AND o.status = 'approved' ORDER BY o.id DESC LIMIT 1) AS "currentAccount",
                erp.review_version('bank_account', b.id) AS version
           FROM erp.vendor_bank_account b JOIN erp.vendor v ON v.id = b.vendor_id JOIN erp.app_user ru ON ru.id = b.requested_by
          WHERE b.status = 'pending' ORDER BY b.id`,
      );
      const docs = await bankDocuments(app.db, rows.map((r) => r.id as number), true, user.id);
      out.bankAccounts = rows.map((r) => ({ ...r, currentAccount: r.currentAccount ? maskAccount(r.currentAccount) : null, documents: docs.filter((d) => d.bankAccountId === r.id) }));
    }
    return out;
  });
}
