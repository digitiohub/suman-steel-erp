// Customers and their plants (C01–C17). Every route declares its permission;
// the database repeats the checks it can (005_parties.sql).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, withActor } from '../audit.js';
import { FlowError } from '../auth/flows.js';
import { assertDifferentPerson } from '../auth/makerChecker.js';
import { FieldsError, linkTallyLedger, loadStates, rethrowDb, ruleContext, savedDesignations, stateCodes, tallyLedgerOwner } from '../parties/common.js';
import { atRow, createCustomer, customerHistory, replacedMatches, exportCustomers, getCustomer, insertAddress, insertContact, insertPlant, updateContact, isActiveTransporter, listCustomers, nextSiteNo, customerByGstin, gstinClashMessage, type CustomerListFilter } from '../parties/customers.js';
import { checkAddress, checkChoice, checkContact, checkContacts, checkCredit, checkCustomer, checkExtraAddresses, checkPlant, checkSalesPerson, clean, gstinProblem, isPartyId, MAX_PLANTS, normaliseGstin, type Contact, type CustomerInput, type ExtraAddress, type FieldErrors, type Plant, type PlantInput } from '../parties/rules.js';
import { sendWorkbook } from '../parties/excel.js';
import { twinMessage, unregisteredTwinAfterChange } from '../parties/identity.js';
import { decisionBody, lockRequestTarget, requireReviewed } from '../review.js';

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 1, maxLength: 500 } } };
const listQuery = {
  type: 'object',
  properties: {
    q: { type: 'string', maxLength: 100 },
    status: { type: 'string', enum: ['active', 'inactive', 'blocked', 'hold', 'all'] },
    type: { type: 'string', enum: ['registered', 'unregistered', 'overseas', 'all'] },
    category: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    sort: { type: 'string', enum: ['name', 'code', 'state', 'created'] },
    dir: { type: 'string', enum: ['asc', 'desc'] },
    page: { type: 'integer', minimum: 1, maximum: 100000 },
    pageSize: { type: 'integer', minimum: 5, maximum: 200 },
    forPicker: { type: 'boolean' },
  },
};
// Form bodies are checked by rules.ts so the messages are per field; the schema only bounds the size.
const anyObject = { type: 'object', maxProperties: 40 };

export function may(request: FastifyRequest, permission: string): boolean {
  const u = request.user!;
  return u.isOwner || u.permissions.has(permission);
}

function reasonOf(body: { reason: string }): string {
  const r = clean(body.reason);
  if (!r) throw new FlowError(400, 'Give a reason.');
  return r;
}

async function loadSite(app: FastifyInstance, customerId: number, siteId: number): Promise<{ id: number; plant_name: string; customer_status: string; state_code: string; abroad: string | null }> {
  const { rows } = await app.db.query(
    `SELECT s.id, s.plant_name, c.status AS customer_status, c.state_code, c.country_code AS abroad
       FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = $1 AND s.customer_id = $2`,
    [siteId, customerId],
  );
  if (!rows[0]) throw new FlowError(404, 'No such plant for this customer.');
  return rows[0];
}

export function registerCustomerRoutes(app: FastifyInstance): void {
  app.get('/parties/states', { config: { permission: 'signed_in' } }, async () => ({ states: await loadStates(app.db) }));

  app.get<{ Querystring: CustomerListFilter }>('/customers', { config: { permission: 'customer.view' }, schema: { querystring: listQuery } }, async (request) => {
    const r = await listCustomers(app.db, request.query);
    // In a picker, a replaced customer is never offered; typing its old name shows its replacement (2A-REPL).
    const replaced = request.query.forPicker && request.query.q ? await replacedMatches(app.db, 'customer', request.query.q) : undefined;
    return { customers: r.rows, total: r.total, ...(replaced ? { replaced } : {}) };
  });

  app.get<{ Querystring: CustomerListFilter }>('/customers/export.xlsx', { config: { permission: 'customer.view' }, schema: { querystring: listQuery } }, async (request, reply) => {
    const rows = await exportCustomers(app.db, request.query);
    return sendWorkbook(reply, 'customers.xlsx', 'Customers', [
      ['Code', 'code'], ['Customer', 'legal_name'], ['GSTIN', 'gstin'], ['PAN', 'pan'], ['State', 'state'], ['Country (overseas)', 'country'],
      ['Category', 'category'], ['Sales person', 'sales_person'], ['Status', 'status'], ['Status reason', 'status_reason'],
      ['Credit hold', 'credit_hold'], ['Hold reason', 'credit_hold_reason'], ['Plant no.', 'site_no'], ['Plant', 'plant_name'], ['Plant active', 'plant_active'],
      ['Credit basis', 'credit_basis'], ['Credit days', 'credit_days'], ['Credit limit', 'credit_limit'], ['No limit', 'no_limit'],
      ['Billing address', 'line1'], ['Address line 2', 'line2'], ['City', 'city'], ['PIN / postal code', 'pincode'], ['Contact', 'contact'], ['Mobile', 'mobile'], ['WhatsApp', 'whatsapp'], ['Email', 'email'],
    ], rows);
  });

  // Typing a GSTIN: is it right, which state and PAN, does it already belong to someone (C05, C06).
  app.get<{ Querystring: { gstin: string } }>(
    '/customers/gstin-check',
    { config: { permission: 'customer.view' }, schema: { querystring: { type: 'object', required: ['gstin'], properties: { gstin: { type: 'string', maxLength: 30 } } } } },
    async (request) => {
      const gstin = normaliseGstin(request.query.gstin);
      const states = await loadStates(app.db);
      const problem = gstinProblem(gstin, await stateCodes(app.db));
      if (problem) return { gstin, problem };
      const existing = await customerByGstin(app.db, gstin);
      const pan = gstin.slice(2, 12);
      const samePan = await app.db.query(
        `SELECT c.id, c.code, c.legal_name AS "legalName", c.gstin, s.name AS "stateName" FROM erp.customer c JOIN erp.gst_state s ON s.code = c.state_code WHERE c.pan = $1 AND c.gstin <> $2 ORDER BY c.code`,
        [pan, gstin],
      );
      return {
        gstin,
        problem: null,
        stateCode: gstin.slice(0, 2),
        stateName: states.find((s) => s.code === gstin.slice(0, 2))?.name ?? null,
        pan,
        existing: existing ? { ...existing, message: gstinClashMessage(existing) } : null,
        samePan: samePan.rows,
      };
    },
  );

  app.get<{ Params: { id: number } }>('/customers/:id', { config: { permission: 'customer.view' }, schema: { params: { type: 'object', properties: { id } } } }, async (request) => {
    const c = await getCustomer(app.db, request.params.id);
    if (!c) throw new FlowError(404, 'No such customer.');
    return {
      customer: c,
      may: {
        edit: may(request, 'customer.edit'),
        approve: may(request, 'customer.credit.override'),
        releaseHold: may(request, 'customer.credit.override'),
        correctGstin: may(request, 'master.approve'),
        replace: may(request, 'master.approve'),
        history: may(request, 'activity.log.view'),
        noLimit: request.user!.isOwner,
      },
      me: request.user!.id,
    };
  });

  app.get<{ Params: { id: number } }>('/customers/:id/history', { config: { permission: 'activity.log.view' }, schema: { params: { type: 'object', properties: { id } } } }, async (request) => ({
    entries: await customerHistory(app.db, request.params.id),
  }));

  app.post<{ Body: CustomerInput }>('/customers', { config: { permission: 'customer.create' }, schema: { body: anyObject } }, async (request, reply) => {
    const { errors, value } = checkCustomer(request.body, await ruleContext(app.db));
    if (!value) throw new FieldsError(errors);
    const user = request.user!;
    const created = await withActor(app.db, actorOf(request), (db) => createCustomer(db, value, { userId: user.id, isOwner: user.isOwner })).catch(rethrowDb);
    return reply.code(201).send(created);
  });

  // Name, category and sales person (owner, 25 Oct 2026), preferred transporter (C17) and the customer's Tally
  // ledger (C14). The GSTIN — or, for an overseas customer, the country — never changes (C06).
  app.put<{ Params: { id: number }; Body: { legalName?: string; categoryId?: number | null; salesPersonId?: number | null; preferredTransporterId?: number | null; tallyLedger?: string | null; plants?: unknown } }>(
    '/customers/:id',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request) => {
      const errors: FieldErrors = {};
      const legalName = clean(request.body.legalName);
      if (!legalName) errors.legalName = 'Enter the customer’s name.';
      const cur = await app.db.query<{ category_id: number | null; sales_person_id: number | null }>('SELECT category_id, sales_person_id FROM erp.customer WHERE id = $1', [request.params.id]);
      if (!cur.rows[0]) throw new FlowError(404, 'No such customer.');
      const { lookups } = await ruleContext(app.db);
      // Not sent: unchanged. Sent empty: cleared.
      const categoryId = request.body.categoryId === undefined ? cur.rows[0].category_id : checkChoice(request.body.categoryId, 'customer_category', 'categoryId', errors, lookups, cur.rows[0].category_id);
      const salesPersonId = request.body.salesPersonId === undefined ? cur.rows[0].sales_person_id : checkSalesPerson(request.body.salesPersonId, errors, lookups, cur.rows[0].sales_person_id);
      const transporter = request.body.preferredTransporterId ?? null;
      if (!isPartyId(transporter) || (transporter !== null && !(await isActiveTransporter(app.db, transporter)))) errors.preferredTransporterId = 'Choose an active transporter.';
      const ledger = clean(request.body.tallyLedger) || null;
      if (ledger) {
        const owner = await tallyLedgerOwner(app.db, ledger);
        if (owner && !(owner.kind === 'customer' && owner.id === request.params.id)) errors.tallyLedger = `The Tally ledger “${ledger}” is already linked to ${owner.label}.`;
      }
      const plantChanges = await checkPlantChanges(request.params.id, request.body.plants, errors, request.user!.isOwner);
      if (Object.keys(errors).length) throw new FieldsError(errors);
      await withActor(app.db, actorOf(request), async (db) => {
        await savePlantChanges(db, request.params.id, plantChanges, { userId: request.user!.id, isOwner: request.user!.isOwner });
        const r = await db.query('UPDATE erp.customer SET legal_name = $2, preferred_transporter_id = $3, category_id = $4, sales_person_id = $5 WHERE id = $1', [
          request.params.id,
          legalName,
          transporter,
          categoryId,
          salesPersonId,
        ]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such customer.');
        const twin = await unregisteredTwinAfterChange(db, 'customer', request.params.id);
        if (twin) throw new FieldsError({ legalName: twinMessage('customer', twin) });
        const current = await db.query<{ id: number; name: string }>(
          `SELECT cl.id, t.name FROM erp.customer_ledger cl JOIN erp.tally_ledger t ON t.id = cl.ledger_id WHERE cl.customer_id = $1 AND cl.customer_site_id IS NULL`,
          [request.params.id],
        );
        const now = current.rows[0];
        if (now && (!ledger || now.name.toLowerCase() !== ledger.toLowerCase())) {
          throw new FlowError(409, `This customer is already linked to the Tally ledger “${now.name}”. A Tally link is made once (C14); ask the Owner if it is wrong.`);
        }
        if (!now && ledger) {
          const ledgerId = await linkTallyLedger(db, { name: ledger, group: 'Sundry Debtors', batchId: null });
          await db.query('INSERT INTO erp.customer_ledger (company_id, customer_id, ledger_id) SELECT company_id, $1, id FROM erp.tally_ledger WHERE id = $2', [request.params.id, ledgerId]);
        }
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- step 2r1: plants, contacts and addresses changed on the edit form, in one save ----------

  type PlantChange = { kind: 'existing'; siteId: number; label: string; contacts: Contact[]; addresses: ExtraAddress[] } | { kind: 'new'; label: string; plant: Plant };

  /** Each "plants" row of the edit form: an existing plant (id) with its contacts and new addresses, or a new plant. */
  async function checkPlantChanges(customerId: number, raw: unknown, errors: FieldErrors, isOwner: boolean): Promise<PlantChange[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      errors.plants = 'The plants could not be read: open the form again.';
      return [];
    }
    const c = await app.db.query<{ state_code: string; country_code: string | null }>('SELECT state_code, country_code FROM erp.customer WHERE id = $1', [customerId]);
    if (!c.rows[0]) throw new FlowError(404, 'No such customer.');
    const ctx = await ruleContext(app.db);
    ctx.lookups.savedDesignations = await savedDesignations(app.db, { customerId });
    const { rows: sites } = await app.db.query<{ id: number; site_no: number; plant_name: string }>('SELECT id, site_no, plant_name FROM erp.customer_site WHERE customer_id = $1', [customerId]);
    const names = new Set(sites.map((x) => x.plant_name.trim().toLowerCase()));
    let nextNo = Math.max(0, ...sites.map((x) => x.site_no)) + 1;
    const out: PlantChange[] = [];
    (raw as (PlantInput & { id?: unknown })[]).forEach((p, i) => {
      const at = `plants.${i}`;
      if (p?.id !== undefined && p?.id !== null) {
        const site = sites.find((x) => x.id === p.id);
        if (!site) {
          errors[`${at}.plantName`] = 'This plant is not one of the customer’s: open the form again.';
          return;
        }
        const label = `Plant ${String(site.site_no).padStart(2, '0')} (${site.plant_name})`;
        const contacts = checkContacts(null, p.contacts ?? [], at, errors, ctx.lookups, c.rows[0]!.country_code !== null, true);
        const addresses = checkExtraAddresses(p.addresses, at, errors, ctx, c.rows[0]!.state_code, c.rows[0]!.country_code);
        if (contacts && addresses) out.push({ kind: 'existing', siteId: site.id, label, contacts, addresses });
        return;
      }
      const plant = checkPlant(p, at, errors, ctx, c.rows[0]!.state_code, '', c.rows[0]!.country_code);
      if (!plant) return;
      const key = plant.plantName.trim().toLowerCase();
      if (names.has(key)) errors[`${at}.plantName`] = `This customer already has a plant called “${plant.plantName}”. Give the new plant its own name.`;
      names.add(key);
      if (plant.noLimit && !isOwner) errors[`${at}.noLimit`] = 'Only an Owner can set “No limit”.';
      if (nextNo > MAX_PLANTS) errors[`${at}.plantName`] = `This customer already has ${MAX_PLANTS} plants, the most it can have.`;
      out.push({ kind: 'new', label: `New plant ${i + 1} (${plant.plantName})`, plant });
      nextNo += 1;
    });
    for (const [i, ch] of out.entries()) {
      if (ch.kind === 'new' && ch.plant.tallyLedger) {
        const owner = await tallyLedgerOwner(app.db, ch.plant.tallyLedger);
        if (owner) errors[`plants.${i}.tallyLedger`] = `The Tally ledger “${ch.plant.tallyLedger}” is already linked to ${owner.label}.`;
      }
    }
    return out;
  }

  async function savePlantChanges(db: import('pg').PoolClient, customerId: number, changes: PlantChange[], who: { userId: number; isOwner: boolean }): Promise<void> {
    for (const ch of changes) {
      if (ch.kind === 'new') {
        await insertPlant(db, customerId, await nextSiteNo(db, customerId), ch.plant, { ...who, rowLabel: ch.label });
        continue;
      }
      const hasPrimary = (await db.query('SELECT 1 FROM erp.contact WHERE customer_site_id = $1 AND is_primary AND is_active', [ch.siteId])).rows.length > 0;
      for (const [j, x] of ch.addresses.entries()) {
        await atRow(`${ch.label}, new address ${j + 1}`, () => insertAddress(db, { siteId: ch.siteId }, x.kind, x.address, false));
      }
      for (const [j, k] of ch.contacts.entries()) {
        const label = `${ch.label}, contact ${j + 1}`;
        if (k.id !== null) await atRow(label, () => updateContact(db, { siteId: ch.siteId }, { ...k, id: k.id! }));
        else await atRow(label, () => insertContact(db, { siteId: ch.siteId }, k, !hasPrimary && j === 0));
      }
    }
    const twin = await unregisteredTwinAfterChange(db, 'customer', customerId);
    if (twin) throw new FieldsError({ legalName: twinMessage('customer', twin) });
  }

  // C07: Blocked or Inactive, with a reason. Nobody can pick it on a new document.
  app.post<{ Params: { id: number }; Body: { status: 'inactive' | 'blocked'; reason: string } }>(
    '/customers/:id/status',
    {
      config: { permission: 'customer.edit' },
      schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['status', 'reason'], properties: { status: { type: 'string', enum: ['inactive', 'blocked'] }, reason: { type: 'string', maxLength: 500 } } } },
    },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query('UPDATE erp.customer SET status = $2, status_reason = $3 WHERE id = $1', [request.params.id, request.body.status, reason]);
        if (r.rowCount === 0) throw new FlowError(404, 'No such customer.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // C07: making it Active again needs the Owner or the Accounts head. An Owner's own request applies at once.
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/customers/:id/reactivate',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id } }, body: reasonBody } },
    async (request, reply) => {
      const reason = reasonOf(request.body);
      const user = request.user!;
      const result = await withActor(app.db, actorOf(request, reason), async (db) => {
        const c = await db.query<{ status: string }>('SELECT status FROM erp.customer WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!c.rows[0]) throw new FlowError(404, 'No such customer.');
        if (c.rows[0].status === 'active') throw new FlowError(409, 'This customer is already active.');
        if (user.isOwner) {
          await db.query(`UPDATE erp.customer SET status = 'active', status_reason = NULL WHERE id = $1`, [request.params.id]);
          return { applied: true };
        }
        const open = await db.query(`SELECT 1 FROM erp.change_request WHERE entity = 'customer' AND entity_id = $1 AND kind = 'reactivate' AND status = 'pending'`, [request.params.id]);
        if (open.rows.length) throw new FlowError(409, 'A request to make this customer active again is already waiting for approval.');
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.change_request (entity, entity_id, kind, proposed, reason, requested_by) VALUES ('customer', $1, 'reactivate', '{"status":"active"}', $2, $3) RETURNING id`,
          [request.params.id, reason, user.id],
        );
        return { applied: false, requestId: r.rows[0]!.id };
      }).catch(rethrowDb);
      return reply.code(result.applied ? 200 : 202).send(result);
    },
  );

  // C08: one credit hold, with a reason, seen everywhere. Released by an Owner or the Accounts head, with a reason.
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/customers/:id/hold',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      const user = request.user!;
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(
          'UPDATE erp.customer SET credit_hold = true, credit_hold_reason = $2, credit_hold_by = $3, credit_hold_at = $4 WHERE id = $1 AND NOT credit_hold',
          [request.params.id, reason, user.id, app.clock.now()],
        );
        if (r.rowCount === 0) throw new FlowError(409, 'This customer is already on credit hold, or does not exist.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // C08: released by an Owner or the Accounts head (customer.credit.override, owner 24 Oct 2026), with a reason.
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/customers/:id/release-hold',
    { config: { permission: 'customer.credit.override' }, schema: { params: { type: 'object', properties: { id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, `Credit hold released: ${reason}`), async (db) => {
        const r = await db.query(
          'UPDATE erp.customer SET credit_hold = false, credit_hold_reason = NULL, credit_hold_by = NULL, credit_hold_at = NULL WHERE id = $1 AND credit_hold',
          [request.params.id],
        );
        if (r.rowCount === 0) throw new FlowError(409, 'This customer is not on credit hold.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- plants (C06) ----------

  app.post<{ Params: { id: number }; Body: PlantInput }>(
    '/customers/:id/plants',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id } }, body: anyObject } },
    async (request, reply) => {
      const user = request.user!;
      const c = await app.db.query<{ state_code: string; country_code: string | null }>('SELECT state_code, country_code FROM erp.customer WHERE id = $1', [request.params.id]);
      if (!c.rows[0]) throw new FlowError(404, 'No such customer.');
      const errors: FieldErrors = {};
      const plant = checkPlant(request.body, 'plant', errors, await ruleContext(app.db), c.rows[0].state_code, '', c.rows[0].country_code);
      if (plant) {
        const same = await app.db.query<{ plant_name: string }>(
          'SELECT plant_name FROM erp.customer_site WHERE customer_id = $1 AND lower(btrim(plant_name)) = lower($2)',
          [request.params.id, plant.plantName],
        );
        if (same.rows[0]) errors['plant.plantName'] = `This customer already has a plant called “${same.rows[0].plant_name}”. Give the new plant its own name.`;
        if (plant.noLimit && !user.isOwner) errors['plant.noLimit'] = 'Only an Owner can set “No limit”.';
        if ((await nextSiteNo(app.db, request.params.id)) > MAX_PLANTS) errors['plant.plantName'] = `This customer already has ${MAX_PLANTS} plants, the most it can have.`;
        if (plant.tallyLedger) {
          const owner = await tallyLedgerOwner(app.db, plant.tallyLedger);
          if (owner) errors['plant.tallyLedger'] = `The Tally ledger “${plant.tallyLedger}” is already linked to ${owner.label}.`;
        }
      }
      if (!plant || Object.keys(errors).length) throw new FieldsError(errors);
      const siteId = await withActor(app.db, actorOf(request), async (db) => {
        const newId = await insertPlant(db, request.params.id, await nextSiteNo(db, request.params.id), plant, { userId: user.id, isOwner: user.isOwner });
        const twin = await unregisteredTwinAfterChange(db, 'customer', request.params.id);
        if (twin) throw new FieldsError({ 'plant.billing.city': twinMessage('customer', twin) });
        return newId;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: siteId });
    },
  );

  app.put<{ Params: { id: number; siteId: number }; Body: { plantName: string; isActive: boolean; reason?: string } }>(
    '/customers/:id/plants/:siteId',
    {
      config: { permission: 'customer.edit' },
      schema: { params: { type: 'object', properties: { id, siteId: id } }, body: { type: 'object', required: ['plantName', 'isActive'], properties: { plantName: { type: 'string', maxLength: 200 }, isActive: { type: 'boolean' }, reason: { type: 'string', maxLength: 500 } } } },
    },
    async (request) => {
      const site = await loadSite(app, request.params.id, request.params.siteId);
      const plantName = clean(request.body.plantName);
      if (!plantName) throw new FieldsError({ plantName: 'Enter the plant’s name heading.' });
      const reason = clean(request.body.reason);
      const current = await app.db.query<{ is_active: boolean }>('SELECT is_active FROM erp.customer_site WHERE id = $1', [site.id]);
      if (current.rows[0]!.is_active && !request.body.isActive && !reason) throw new FieldsError({ reason: 'Give a reason for deactivating the plant.' });
      const same = await app.db.query('SELECT 1 FROM erp.customer_site WHERE customer_id = $1 AND id <> $2 AND lower(btrim(plant_name)) = lower($3)', [request.params.id, site.id, plantName]);
      if (same.rows.length) throw new FieldsError({ plantName: 'This customer already has a plant with that name.' });
      await withActor(app.db, actorOf(request, reason || null), (db) =>
        db.query('UPDATE erp.customer_site SET plant_name = $2, is_active = $3 WHERE id = $1', [site.id, plantName, request.body.isActive]),
      ).catch(rethrowDb);
      return { ok: true };
    },
  );

  // C11: credit terms of a plant. An Owner's change applies at once; anyone else's waits for the Owner or the Accounts head.
  app.post<{ Params: { id: number; siteId: number }; Body: { creditBasis: string; creditDays?: number | null; creditLimit?: number | string | null; noLimit?: boolean; reason: string } }>(
    '/customers/:id/plants/:siteId/credit-terms',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id, siteId: id } }, body: anyObject } },
    async (request, reply) => {
      const user = request.user!;
      const site = await loadSite(app, request.params.id, request.params.siteId);
      const errors: FieldErrors = {};
      const credit = checkCredit(request.body, 'terms', errors);
      const reason = clean(request.body.reason);
      if (!reason) errors['terms.reason'] = 'Give a reason for the change.';
      if (credit?.noLimit && !user.isOwner) errors['terms.noLimit'] = 'Only an Owner can set “No limit”.';
      if (!credit || Object.keys(errors).length) throw new FieldsError(errors);
      const result = await withActor(app.db, actorOf(request, reason), async (db) => {
        if (user.isOwner) {
          await db.query(
            `UPDATE erp.customer_site SET credit_basis = $2, credit_days = $3, credit_limit = $4, no_limit = $5, no_limit_approved_by = CASE WHEN $5 THEN $6::bigint END WHERE id = $1`,
            [site.id, credit.creditBasis, credit.creditDays, credit.creditLimit, credit.noLimit, user.id],
          );
          return { applied: true };
        }
        const open = await db.query(`SELECT 1 FROM erp.change_request WHERE entity = 'customer_site' AND entity_id = $1 AND kind = 'credit_terms' AND status = 'pending'`, [site.id]);
        if (open.rows.length) throw new FlowError(409, 'A change to this plant’s credit terms is already waiting for approval.');
        const r = await db.query<{ id: number }>(
          `INSERT INTO erp.change_request (entity, entity_id, kind, proposed, reason, requested_by) VALUES ('customer_site', $1, 'credit_terms', $2, $3, $4) RETURNING id`,
          [site.id, JSON.stringify(credit), reason, user.id],
        );
        return { applied: false, requestId: r.rows[0]!.id };
      }).catch(rethrowDb);
      return reply.code(result.applied ? 200 : 202).send(result);
    },
  );

  // ---------- addresses and contacts (C04, C12, C13) ----------

  app.post<{ Params: { id: number; siteId: number }; Body: { kind: 'billing' | 'delivery'; isDefault?: boolean; address: Record<string, string> } }>(
    '/customers/:id/plants/:siteId/addresses',
    {
      config: { permission: 'customer.edit' },
      schema: { params: { type: 'object', properties: { id, siteId: id } }, body: { type: 'object', required: ['kind', 'address'], properties: { kind: { type: 'string', enum: ['billing', 'delivery'] }, isDefault: { type: 'boolean' }, address: anyObject } } },
    },
    async (request, reply) => {
      const site = await loadSite(app, request.params.id, request.params.siteId);
      const errors: FieldErrors = {};
      // An overseas customer's delivery address may be in India: "Consignee in India" (owner, 25 Oct 2026).
      const a = checkAddress(request.body.address, 'address', errors, await ruleContext(app.db), site.state_code, site.abroad, request.body.kind === 'delivery');
      if (!a) throw new FieldsError(errors);
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        if (request.body.isDefault) await db.query('UPDATE erp.address SET is_default = false WHERE customer_site_id = $1 AND kind = $2 AND is_default', [site.id, request.body.kind]);
        const hasDefault = await db.query('SELECT 1 FROM erp.address WHERE customer_site_id = $1 AND kind = $2 AND is_default AND is_active', [site.id, request.body.kind]);
        const addressId = await insertAddress(db, { siteId: site.id }, request.body.kind, a, Boolean(request.body.isDefault) || hasDefault.rows.length === 0);
        const twin = await unregisteredTwinAfterChange(db, 'customer', request.params.id);
        if (twin) throw new FieldsError({ 'address.city': twinMessage('customer', twin) });
        return addressId;
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.post<{ Params: { id: number; addressId: number } }>(
    '/customers/:id/addresses/:addressId/default',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id, addressId: id } } } },
    async (request) => {
      await withActor(app.db, actorOf(request), async (db) => {
        const a = await db.query<{ customer_site_id: number; kind: string; is_active: boolean }>(
          'SELECT a.customer_site_id, a.kind, a.is_active FROM erp.address a JOIN erp.customer_site s ON s.id = a.customer_site_id WHERE a.id = $1 AND s.customer_id = $2',
          [request.params.addressId, request.params.id],
        );
        const row = a.rows[0];
        if (!row) throw new FlowError(404, 'No such address for this customer.');
        if (!row.is_active) throw new FlowError(409, 'A deactivated address cannot be the default.');
        await db.query('UPDATE erp.address SET is_default = false WHERE customer_site_id = $1 AND kind = $2 AND is_default', [row.customer_site_id, row.kind]);
        await db.query('UPDATE erp.address SET is_default = true WHERE id = $1', [request.params.addressId]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number; addressId: number }; Body: { reason: string } }>(
    '/customers/:id/addresses/:addressId/deactivate',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id, addressId: id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const a = await db.query<{ customer_site_id: number; kind: string; is_default: boolean }>(
          'SELECT a.customer_site_id, a.kind, a.is_default FROM erp.address a JOIN erp.customer_site s ON s.id = a.customer_site_id WHERE a.id = $1 AND s.customer_id = $2 AND a.is_active',
          [request.params.addressId, request.params.id],
        );
        const row = a.rows[0];
        if (!row) throw new FlowError(404, 'No such active address for this customer.');
        if (row.is_default) throw new FlowError(409, 'This is the default address. Make another address the default first.');
        await db.query('UPDATE erp.address SET is_active = false WHERE id = $1', [request.params.addressId]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number; siteId: number }; Body: { contact: Record<string, string>; isPrimary?: boolean } }>(
    '/customers/:id/plants/:siteId/contacts',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id, siteId: id } }, body: { type: 'object', required: ['contact'], properties: { contact: anyObject, isPrimary: { type: 'boolean' } } } } },
    async (request, reply) => {
      const site = await loadSite(app, request.params.id, request.params.siteId);
      const errors: FieldErrors = {};
      const contact = checkContact(request.body.contact, 'contact', errors, (await ruleContext(app.db)).lookups, site.abroad !== null, true);
      if (!contact) throw new FieldsError(errors);
      const newId = await withActor(app.db, actorOf(request), async (db) => {
        const hasPrimary = await db.query('SELECT 1 FROM erp.contact WHERE customer_site_id = $1 AND is_primary AND is_active', [site.id]);
        if (request.body.isPrimary) await db.query('UPDATE erp.contact SET is_primary = false WHERE customer_site_id = $1 AND is_primary', [site.id]);
        return insertContact(db, { siteId: site.id }, contact, Boolean(request.body.isPrimary) || hasPrimary.rows.length === 0);
      }).catch(rethrowDb);
      return reply.code(201).send({ id: newId });
    },
  );

  app.post<{ Params: { id: number; contactId: number }; Body: { reason: string } }>(
    '/customers/:id/contacts/:contactId/deactivate',
    { config: { permission: 'customer.edit' }, schema: { params: { type: 'object', properties: { id, contactId: id } }, body: reasonBody } },
    async (request) => {
      const reason = reasonOf(request.body);
      await withActor(app.db, actorOf(request, reason), async (db) => {
        const r = await db.query(
          `UPDATE erp.contact ct SET is_active = false, is_primary = false FROM erp.customer_site s
            WHERE ct.id = $1 AND s.id = ct.customer_site_id AND s.customer_id = $2 AND ct.is_active`,
          [request.params.contactId, request.params.id],
        );
        if (r.rowCount === 0) throw new FlowError(404, 'No such active contact for this customer.');
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  // ---------- approvals (C07, C11) ----------

  app.post<{ Params: { id: number }; Body: { note?: string; version?: string } }>(
    '/change-requests/:id/approve',
    { config: { permission: 'customer.credit.override' }, schema: { params: { type: 'object', properties: { id } }, body: decisionBody } },
    async (request) => {
      const user = request.user!;
      const note = clean(request.body?.note) || null;
      await withActor(app.db, actorOf(request, note ? `Approved: ${note}` : 'Approved'), async (db) => {
        const r = await db.query<{ id: number; entity: string; entity_id: number; kind: string; proposed: Record<string, unknown>; requested_by: number; status: string }>(
          'SELECT id, entity, entity_id, kind, proposed, requested_by, status FROM erp.change_request WHERE id = $1 FOR UPDATE',
          [request.params.id],
        );
        const cr = r.rows[0];
        if (!cr || !['customer', 'customer_site'].includes(cr.entity)) throw new FlowError(404, 'No such request.');
        if (cr.status !== 'pending') throw new FlowError(409, 'This request was already decided.');
        assertDifferentPerson(cr.requested_by, user);
        await lockRequestTarget(db, cr);
        await requireReviewed(db, 'change_request', cr.id, request.body?.version);
        await db.query(`UPDATE erp.change_request SET status = 'approved', decided_by = $2, decided_at = $3, decision_note = $4 WHERE id = $1`, [cr.id, user.id, app.clock.now(), note]);
        if (cr.kind === 'reactivate') {
          await db.query(`UPDATE erp.customer SET status = 'active', status_reason = NULL WHERE id = $1`, [cr.entity_id]);
        } else if (cr.kind === 'credit_terms') {
          const p = cr.proposed as { creditBasis: string; creditDays: number | null; creditLimit: string | number | null; noLimit: boolean };
          if (p.noLimit && !user.isOwner) throw new FlowError(403, 'Only an Owner can approve “No limit”.');
          await db.query(
            `UPDATE erp.customer_site SET credit_basis = $2, credit_days = $3, credit_limit = $4, no_limit = $5, no_limit_approved_by = CASE WHEN $5 THEN $6::bigint END WHERE id = $1`,
            [cr.entity_id, p.creditBasis, p.creditDays, p.creditLimit, p.noLimit, user.id],
          );
        }
      }).catch(rethrowDb);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { note: string; version?: string } }>(
    '/change-requests/:id/reject',
    { config: { permission: 'customer.credit.override' }, schema: { params: { type: 'object', properties: { id } }, body: { ...decisionBody, required: ['note'] } } },
    async (request) => {
      const user = request.user!;
      const note = clean(request.body.note);
      if (!note) throw new FieldsError({ note: 'Say why the request is rejected.' });
      await withActor(app.db, actorOf(request, `Rejected: ${note}`), async (db) => {
        const r = await db.query<{ requested_by: number; status: string; entity: string; entity_id: number }>(
          'SELECT requested_by, status, entity, entity_id FROM erp.change_request WHERE id = $1 FOR UPDATE',
          [request.params.id],
        );
        const cr = r.rows[0];
        if (!cr || !['customer', 'customer_site'].includes(cr.entity)) throw new FlowError(404, 'No such request.');
        if (cr.status !== 'pending') throw new FlowError(409, 'This request was already decided.');
        if (cr.requested_by === user.id) throw new FlowError(403, 'You cannot decide your own request. Ask someone else to check it.');
        await lockRequestTarget(db, cr);
        await requireReviewed(db, 'change_request', request.params.id, request.body.version);
        await db.query(`UPDATE erp.change_request SET status = 'rejected', decided_by = $2, decided_at = $3, decision_note = $4 WHERE id = $1`, [request.params.id, user.id, app.clock.now(), note]);
      }).catch(rethrowDb);
      return { ok: true };
    },
  );
}
