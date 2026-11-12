// Customers and their plants (C01–C17): reading, the database-dependent
// checks, and saving. Used by the customer screens and by the import.

import type { Db } from '../db.js';
import { exactChanges, readable } from '../humanize.js';
import { FlowError } from '../auth/flows.js';
import { dbRefusalMessage, FieldsError, likePattern, linkTallyLedger, paging, tallyLedgerOwner } from './common.js';
import { sameUnregistered } from './identity.js';
import type { Address, Contact, Customer, FieldErrors, Plant } from './rules.js';

export interface Ctx {
  userId: number;
  isOwner: boolean;
  batchId?: number | null;
  /** How the row being saved is named in a refusal: "Plant 2" (step 2r1). */
  rowLabel?: string;
}

// ---------- checks that need the database ----------

export interface ExistingCustomer {
  id: number;
  code: string;
  legalName: string;
}

export async function customerByGstin(db: Db, gstin: string): Promise<ExistingCustomer | null> {
  const { rows } = await db.query<ExistingCustomer>(`SELECT id, code, legal_name AS "legalName" FROM erp.customer WHERE gstin = $1`, [gstin]);
  return rows[0] ?? null;
}

export function gstinClashMessage(c: ExistingCustomer): string {
  return `This GSTIN already belongs to ${c.legalName} (${c.code}). To add a plant, open that customer and choose “Add a plant”.`;
}

export async function isActiveTransporter(db: Db, vendorId: number): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM erp.vendor WHERE id = $1 AND status = 'active' AND erp.transporter_type_id() = ANY (type_ids)`, [vendorId]);
  return rows.length > 0;
}

/** Errors for a new customer that only the database can know about (C06, C14, C17). */
export async function newCustomerClashes(db: Db, c: Customer, ctx: Ctx): Promise<FieldErrors> {
  const errors: FieldErrors = {};
  if (c.gstin) {
    const other = await customerByGstin(db, c.gstin);
    if (other) errors.gstin = gstinClashMessage(other);
  } else {
    // Owner 24 Oct 2026: the same unregistered party only when name + state + city (or PIN) match.
    // An overseas customer has no GSTIN either: the same name in the same country's city is the same party.
    // Overseas: the country decides as well — London (UK) and London (Canada) are two parties (review, 25 Oct 2026).
    const other = await sameUnregistered(db, 'customer', c.legalName, c.stateCode, c.plants.flatMap((p) => [p.billing, p.delivery]), null, c.countryCode);
    if (other) errors.legalName = `This ${c.overseas ? 'overseas' : 'unregistered'} customer already exists in the same ${c.overseas ? 'country' : 'state'} and city: ${other.legalName} (${other.code}). To add a plant, open that customer.`;
  }
  if (c.preferredTransporterId !== null && !(await isActiveTransporter(db, c.preferredTransporterId))) {
    errors.preferredTransporterId = 'Choose an active transporter.';
  }
  if (c.tallyLedger) {
    const owner = await tallyLedgerOwner(db, c.tallyLedger);
    if (owner) errors.tallyLedger = `The Tally ledger “${c.tallyLedger}” is already linked to ${owner.label}.`;
  }
  for (const [i, p] of c.plants.entries()) {
    if (p.noLimit && !ctx.isOwner) errors[`plants.${i}.noLimit`] = 'Only an Owner can set “No limit”.';
    if (p.tallyLedger) {
      const owner = await tallyLedgerOwner(db, p.tallyLedger);
      if (owner) errors[`plants.${i}.tallyLedger`] = `The Tally ledger “${p.tallyLedger}” is already linked to ${owner.label}.`;
      else if (c.tallyLedger && p.tallyLedger.toLowerCase() === c.tallyLedger.toLowerCase()) {
        errors[`plants.${i}.tallyLedger`] = 'This is the customer’s own ledger; leave the plant’s ledger empty to use it.';
      }
    }
  }
  return errors;
}

// ---------- saving ----------

async function insertAddress(db: Db, owner: { siteId?: number; vendorId?: number }, kind: 'billing' | 'delivery', a: Address, isDefault: boolean, batchId: number | null = null): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.address (customer_site_id, vendor_id, kind, is_default, line1, line2, city, state_code, pincode, country_code, postal_code, import_batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [owner.siteId ?? null, owner.vendorId ?? null, kind, isDefault, a.line1, a.line2, a.city, a.stateCode, a.pincode, a.countryCode, a.postalCode, batchId],
  );
  return rows[0]!.id;
}
export { insertAddress };

export async function insertContact(db: Db, owner: { siteId?: number; vendorId?: number }, c: Contact, isPrimary: boolean, batchId: number | null = null): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.contact (customer_site_id, vendor_id, name, designation_id, mobile, whatsapp, email, is_primary, import_batch_id, for_invoice_dc, for_outstanding, for_purchase_orders, for_payments)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [owner.siteId ?? null, owner.vendorId ?? null, c.name, c.designationId, c.mobile, c.whatsapp, c.email, isPrimary, batchId, c.forInvoice, c.forOutstanding, c.forPurchaseOrders, c.forPayments],
  );
  return rows[0]!.id;
}

/** An existing contact changed on the edit form (step 2r1): its name, designation, numbers, email and purposes. */
export async function updateContact(db: Db, owner: { siteId?: number; vendorId?: number }, c: Contact & { id: number }): Promise<void> {
  const r = await db.query(
    `UPDATE erp.contact SET name = $3, designation_id = $4, mobile = $5, whatsapp = $6, email = $7, for_invoice_dc = $8, for_outstanding = $9,
            for_purchase_orders = $11, for_payments = $12
      WHERE id = $1 AND is_active AND (customer_site_id = $2 OR vendor_id = $10)`,
    [c.id, owner.siteId ?? null, c.name, c.designationId, c.mobile, c.whatsapp, c.email, c.forInvoice, c.forOutstanding, owner.vendorId ?? null, c.forPurchaseOrders, c.forPayments],
  );
  if (r.rowCount === 0) throw new FieldsError({}, 'A contact on the form was removed or changed by someone else meanwhile: open the record again.');
}

/**
 * Runs one row's save and, when the database refuses it, says which row it was: "Plant 2, contact 3: …".
 * The whole save is one transaction, so nothing of it is kept (step 2r1).
 */
export async function atRow<T>(label: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const m = dbRefusalMessage(err);
    if (m) throw new FlowError(409, `${label}: ${m} Nothing was saved.`);
    throw err;
  }
}

export async function insertPlant(db: Db, customerId: number, siteNo: number, p: Plant, ctx: Ctx): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, credit_limit, no_limit, no_limit_approved_by, import_batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [customerId, siteNo, p.plantName, p.creditBasis, p.creditDays, p.creditLimit, p.noLimit, p.noLimit ? ctx.userId : null, ctx.batchId ?? null],
  );
  const siteId = rows[0]!.id;
  await insertAddress(db, { siteId }, 'billing', p.billing, true, ctx.batchId ?? null);
  await insertAddress(db, { siteId }, 'delivery', p.delivery, true, ctx.batchId ?? null);
  for (const [i, x] of p.extraAddresses.entries()) {
    await atRow(`${ctx.rowLabel ?? 'Plant'}, address ${i + 1}`, () => insertAddress(db, { siteId }, x.kind, x.address, false, ctx.batchId ?? null));
  }
  for (const [i, c] of p.contacts.entries()) {
    await atRow(`${ctx.rowLabel ?? 'Plant'}, contact ${i + 1}`, () => insertContact(db, { siteId }, c, i === 0, ctx.batchId ?? null));
  }
  if (p.tallyLedger) {
    const ledgerId = await linkTallyLedger(db, { name: p.tallyLedger, group: 'Sundry Debtors', batchId: ctx.batchId ?? null });
    await db.query(`INSERT INTO erp.customer_ledger (company_id, customer_id, customer_site_id, ledger_id) SELECT company_id, $1, $2, id FROM erp.tally_ledger WHERE id = $3`, [customerId, siteId, ledgerId]);
  }
  return siteId;
}

export async function nextSiteNo(db: Db, customerId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>('SELECT coalesce(max(site_no), 0)::int + 1 AS n FROM erp.customer_site WHERE customer_id = $1', [customerId]);
  return rows[0]!.n;
}

/** Saves a checked customer with its plants. The caller runs it inside withActor(). */
export async function insertCustomer(db: Db, c: Customer, ctx: Ctx): Promise<{ id: number; code: string }> {
  const { rows } = await db.query<{ id: number; code: string }>(
    `INSERT INTO erp.customer (legal_name, is_unregistered, is_overseas, gstin, pan, state_code, country_code, category_id, sales_person_id,
                               preferred_transporter_id, created_by, import_batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id, code`,
    [c.legalName, c.unregistered, c.overseas, c.gstin, c.pan, c.stateCode, c.countryCode, c.categoryId, c.salesPersonId, c.preferredTransporterId, ctx.userId, ctx.batchId ?? null],
  );
  const customer = rows[0]!;
  for (const [i, p] of c.plants.entries()) await insertPlant(db, customer.id, i + 1, p, { ...ctx, rowLabel: `Plant ${i + 1}` });
  if (c.tallyLedger) {
    const ledgerId = await linkTallyLedger(db, { name: c.tallyLedger, group: 'Sundry Debtors', batchId: ctx.batchId ?? null });
    await db.query(`INSERT INTO erp.customer_ledger (company_id, customer_id, ledger_id) SELECT company_id, $1, id FROM erp.tally_ledger WHERE id = $2`, [customer.id, ledgerId]);
  }
  return customer;
}

export async function createCustomer(db: Db, c: Customer, ctx: Ctx): Promise<{ id: number; code: string }> {
  const clashes = await newCustomerClashes(db, c, ctx);
  if (Object.keys(clashes).length) throw new FieldsError(clashes);
  return insertCustomer(db, c, ctx);
}

// ---------- reading ----------

export interface CustomerListFilter {
  q?: string;
  status?: 'active' | 'inactive' | 'blocked' | 'hold' | 'all';
  type?: 'registered' | 'unregistered' | 'overseas' | 'all';
  category?: number;
  sort?: 'name' | 'code' | 'state' | 'created';
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  /** For document pickers: only active customers (C07). */
  forPicker?: boolean;
}

const CUSTOMER_SORT: Record<string, string> = { name: 'lower(c.legal_name)', code: 'c.code', state: 's.name', created: 'c.created_at' };

function customerWhere(f: CustomerListFilter): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const parts: string[] = [];
  const q = (f.q ?? '').trim();
  if (q) {
    params.push(likePattern(q));
    const p = `$${params.length}`;
    params.push(likePattern(q.replace(/[\s-]/g, '')));
    const digits = `$${params.length}`;
    parts.push(`(c.legal_name ILIKE ${p} OR c.code ILIKE ${p} OR c.gstin ILIKE ${digits} OR c.pan ILIKE ${digits}
      OR EXISTS (SELECT 1 FROM erp.customer_site cs LEFT JOIN erp.address a ON a.customer_site_id = cs.id LEFT JOIN erp.contact ct ON ct.customer_site_id = cs.id
                  WHERE cs.customer_id = c.id AND (cs.plant_name ILIKE ${p} OR a.city ILIKE ${p} OR ct.mobile ILIKE ${digits} OR ct.whatsapp ILIKE ${digits} OR ct.name ILIKE ${p})))`);
  }
  if (f.forPicker) parts.push(`c.status = 'active'`);
  else if (f.status === 'hold') parts.push('c.credit_hold');
  else if (f.status && f.status !== 'all') {
    params.push(f.status);
    parts.push(`c.status = $${params.length}`);
  }
  if (f.type === 'registered') parts.push('c.gstin IS NOT NULL');
  if (f.type === 'unregistered') parts.push('c.is_unregistered');
  if (f.type === 'overseas') parts.push('c.is_overseas');
  if (f.category) {
    params.push(f.category);
    parts.push(`c.category_id = $${params.length}`);
  }
  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

const CUSTOMER_ROW = `
  c.id, c.code, c.legal_name AS "legalName", c.gstin, c.pan, c.state_code AS "stateCode", s.name AS "stateName",
  c.is_overseas AS overseas, c.country_code AS "countryCode", (SELECT k.name FROM erp.country k WHERE k.code = c.country_code) AS "countryName",
  (c.is_overseas AND EXISTS (SELECT 1 FROM erp.customer_site cs JOIN erp.address a ON a.customer_site_id = cs.id
                              WHERE cs.customer_id = c.id AND a.is_active AND a.country_code IS NULL)) AS "consigneeInIndia",
  c.category_id AS "categoryId", (SELECT e.name FROM erp.list_entry e WHERE e.id = c.category_id) AS "categoryName",
  c.sales_person_id AS "salesPersonId", (SELECT u.full_name FROM erp.app_user u WHERE u.id = c.sales_person_id) AS "salesPersonName",
  c.status, c.status_reason AS "statusReason", c.credit_hold AS "creditHold", c.credit_hold_reason AS "creditHoldReason",
  (SELECT count(*)::int FROM erp.customer_site cs WHERE cs.customer_id = c.id) AS plants,
  (SELECT a.city FROM erp.customer_site cs JOIN erp.address a ON a.customer_site_id = cs.id
    WHERE cs.customer_id = c.id AND a.kind = 'billing' AND a.is_active ORDER BY cs.site_no, a.is_default DESC, a.id LIMIT 1) AS city,
  (SELECT ct.mobile FROM erp.customer_site cs JOIN erp.contact ct ON ct.customer_site_id = cs.id
    WHERE cs.customer_id = c.id AND ct.is_active ORDER BY cs.site_no, ct.is_primary DESC, ct.id LIMIT 1) AS phone,
  (SELECT CASE WHEN count(*) = 0 THEN NULL
               WHEN bool_and(cs.credit_basis = 'advance') THEN 'Advance'
               WHEN count(*) = 1 THEN max(CASE WHEN cs.credit_basis = 'advance' THEN 'Advance' ELSE cs.credit_days || ' days' END)
               ELSE 'per plant' END
     FROM erp.customer_site cs WHERE cs.customer_id = c.id) AS credit,
  EXISTS (SELECT 1 FROM erp.customer_site cs WHERE cs.customer_id = c.id AND cs.is_active
           AND cs.credit_basis = 'credit' AND cs.credit_limit IS NULL AND NOT cs.no_limit) AS "limitNeeded",
  (SELECT count(*)::int FROM erp.customer o WHERE o.pan = c.pan AND o.id <> c.id) AS "linkedByPan",
  EXISTS (SELECT 1 FROM erp.customer_site cs WHERE cs.customer_id = c.id AND cs.is_active AND cs.no_limit) AS "noLimit",
  (SELECT json_build_object('id', r.id, 'code', r.code, 'legalName', r.legal_name) FROM erp.customer r WHERE r.id = c.replaced_by_id) AS "replacedBy"`;

export async function listCustomers(db: Db, f: CustomerListFilter): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const { where, params } = customerWhere(f);
  const { page, pageSize } = paging(f);
  // The sort column comes from a fixed list (never from the request text); every value is a parameter.
  const order = `${CUSTOMER_SORT[f.sort ?? 'name'] ?? CUSTOMER_SORT.name} ${f.dir === 'desc' ? 'DESC' : 'ASC'}, c.id`;
  const total = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.customer c ${where}`, params);
  const { rows } = await db.query(
    `SELECT ${CUSTOMER_ROW} FROM erp.customer c JOIN erp.gst_state s ON s.code = c.state_code ${where}
     ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  return { rows, total: total.rows[0]!.n };
}

/** Every plant of every matching customer, for the Excel export. */
export async function exportCustomers(db: Db, f: CustomerListFilter): Promise<Record<string, unknown>[]> {
  const { where, params } = customerWhere(f);
  const order = `${CUSTOMER_SORT[f.sort ?? 'name'] ?? CUSTOMER_SORT.name} ${f.dir === 'desc' ? 'DESC' : 'ASC'}, c.id, cs.site_no`;
  const { rows } = await db.query(
    `SELECT c.code, c.legal_name, c.gstin, c.pan, st.name AS state, k.name AS country, cat.name AS category, sp.full_name AS sales_person,
            c.status, c.status_reason, c.credit_hold, c.credit_hold_reason,
            cs.site_no, cs.plant_name, cs.is_active AS plant_active, cs.credit_basis, cs.credit_days, cs.credit_limit::text AS credit_limit, cs.no_limit,
            a.line1, a.line2, a.city, coalesce(a.pincode, a.postal_code) AS pincode, ct.name AS contact, ct.mobile, ct.whatsapp, ct.email
       FROM erp.customer c JOIN erp.gst_state st ON st.code = c.state_code
       LEFT JOIN erp.country k ON k.code = c.country_code
       LEFT JOIN erp.list_entry cat ON cat.id = c.category_id
       LEFT JOIN erp.app_user sp ON sp.id = c.sales_person_id
       JOIN erp.customer_site cs ON cs.customer_id = c.id
       LEFT JOIN LATERAL (SELECT * FROM erp.address WHERE customer_site_id = cs.id AND kind = 'billing' AND is_active ORDER BY is_default DESC, id LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT * FROM erp.contact WHERE customer_site_id = cs.id AND is_active ORDER BY is_primary DESC, id LIMIT 1) ct ON true
       ${where.replace(/\bs\.name\b/g, 'st.name')}
      ORDER BY ${order.replace(/\bs\.name\b/g, 'st.name')}`,
    params,
  );
  return rows;
}

/**
 * For a picker on a new document (2A-REPL): inactive or blocked customers that
 * match the search and were replaced, each with the record that replaces it
 * (followed to the end of the chain). Shown as one greyed line, never picked.
 */
export async function replacedMatches(db: Db, kind: 'customer' | 'vendor', q: string): Promise<Record<string, unknown>[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  const table = kind === 'customer' ? 'erp.customer' : 'erp.vendor';
  const { rows } = await db.query(
    `WITH RECURSIVE hit AS (
        SELECT p.id, p.code, p.legal_name, p.status, p.replaced_by_id FROM ${table} p
         WHERE p.status <> 'active' AND p.replaced_by_id IS NOT NULL
           AND (p.legal_name ILIKE $1 OR p.code ILIKE $1 OR erp.name_key(p.legal_name) LIKE '%' || erp.name_key($2) || '%')
         LIMIT 10),
      chain AS (
        SELECT h.id AS start, r.id, r.code, r.legal_name, r.status, r.replaced_by_id, 1 AS depth FROM hit h JOIN ${table} r ON r.id = h.replaced_by_id
        UNION ALL
        SELECT c.start, r.id, r.code, r.legal_name, r.status, r.replaced_by_id, c.depth + 1 FROM chain c JOIN ${table} r ON r.id = c.replaced_by_id WHERE c.depth < 10)
     SELECT h.id, h.code, h.legal_name AS "legalName", h.status,
            (SELECT json_build_object('id', c.id, 'code', c.code, 'legalName', c.legal_name, 'status', c.status)
               FROM chain c WHERE c.start = h.id ORDER BY c.depth DESC LIMIT 1) AS "replacedBy"
       FROM hit h ORDER BY h.code`,
    [likePattern(term), term],
  );
  return rows;
}

export async function getCustomer(db: Db, id: number): Promise<Record<string, unknown> | null> {
  const { rows } = await db.query(
    `SELECT ${CUSTOMER_ROW}, c.is_unregistered AS unregistered, c.created_at AS "createdAt", u.full_name AS "createdBy",
            c.credit_hold_at AS "creditHoldAt", hu.full_name AS "creditHoldBy", c.import_batch_id AS "importBatchId",
            c.preferred_transporter_id AS "preferredTransporterId", pt.legal_name AS "preferredTransporterName", pt.code AS "preferredTransporterCode",
            (SELECT t.name FROM erp.customer_ledger cl JOIN erp.tally_ledger t ON t.id = cl.ledger_id WHERE cl.customer_id = c.id AND cl.customer_site_id IS NULL LIMIT 1) AS "tallyLedger"
       FROM erp.customer c JOIN erp.gst_state s ON s.code = c.state_code
       LEFT JOIN erp.app_user u ON u.id = c.created_by
       LEFT JOIN erp.app_user hu ON hu.id = c.credit_hold_by
       LEFT JOIN erp.vendor pt ON pt.id = c.preferred_transporter_id
      WHERE c.id = $1`,
    [id],
  );
  const customer = rows[0];
  if (!customer) return null;
  const plants = await db.query(
    `SELECT cs.id, cs.site_no AS "siteNo", cs.plant_name AS "plantName", cs.is_active AS "isActive",
            cs.credit_basis AS "creditBasis", cs.credit_days AS "creditDays", cs.credit_limit::text AS "creditLimit", cs.no_limit AS "noLimit",
            nu.full_name AS "noLimitApprovedBy",
            (SELECT t.name FROM erp.customer_ledger cl JOIN erp.tally_ledger t ON t.id = cl.ledger_id WHERE cl.customer_site_id = cs.id LIMIT 1) AS "tallyLedger"
       FROM erp.customer_site cs LEFT JOIN erp.app_user nu ON nu.id = cs.no_limit_approved_by
      WHERE cs.customer_id = $1 ORDER BY cs.site_no`,
    [id],
  );
  const siteIds = plants.rows.map((p) => p.id as number);
  const addresses = await db.query(
    `SELECT a.id, a.customer_site_id AS "siteId", a.kind, a.is_default AS "isDefault", a.line1, a.line2, a.city, a.state_code AS "stateCode",
            CASE WHEN a.country_code IS NULL THEN s.name END AS "stateName", a.pincode, a.country_code AS "countryCode", k.name AS "countryName",
            a.postal_code AS "postalCode", a.is_active AS "isActive",
            (c.is_overseas AND a.country_code IS NULL) AS "consigneeInIndia"
       FROM erp.address a JOIN erp.gst_state s ON s.code = a.state_code LEFT JOIN erp.country k ON k.code = a.country_code
       JOIN erp.customer_site cs ON cs.id = a.customer_site_id JOIN erp.customer c ON c.id = cs.customer_id
      WHERE a.customer_site_id = ANY ($1) ORDER BY a.kind, a.is_default DESC, a.id`,
    [siteIds],
  );
  const contacts = await db.query(
    `SELECT ct.id, ct.customer_site_id AS "siteId", ct.name, ct.designation_id AS "designationId", d.name AS designation, ct.mobile, ct.whatsapp, ct.email::text,
            ct.is_primary AS "isPrimary", ct.is_active AS "isActive", ct.for_invoice_dc AS "forInvoice", ct.for_outstanding AS "forOutstanding"
       FROM erp.contact ct LEFT JOIN erp.list_entry d ON d.id = ct.designation_id WHERE ct.customer_site_id = ANY ($1) ORDER BY ct.is_primary DESC, ct.id`,
    [siteIds],
  );
  const requests = await db.query(
    `SELECT r.id, r.entity, r.entity_id AS "entityId", r.kind, r.proposed, r.reason, r.status, r.requested_at AS "requestedAt",
            ru.full_name AS "requestedBy", r.requested_by AS "requestedById", r.decided_at AS "decidedAt", du.full_name AS "decidedBy", r.decision_note AS "decisionNote",
            erp.review_version('change_request', r.id) AS version
       FROM erp.change_request r JOIN erp.app_user ru ON ru.id = r.requested_by LEFT JOIN erp.app_user du ON du.id = r.decided_by
      WHERE (r.entity = 'customer' AND r.entity_id = $1) OR (r.entity = 'customer_site' AND r.entity_id = ANY ($2))
      ORDER BY r.id DESC LIMIT 50`,
    [id, siteIds],
  );
  const linked = await db.query(
    `SELECT o.id, o.code, o.legal_name AS "legalName", o.gstin, s.name AS "stateName", o.status
       FROM erp.customer o JOIN erp.gst_state s ON s.code = o.state_code WHERE o.pan = $1 AND o.id <> $2 ORDER BY o.code`,
    [customer.pan, id],
  );
  const plantList = plants.rows.map((p) => ({ ...p, contacts: contacts.rows.filter((c) => c.siteId === p.id) }));
  return {
    ...customer,
    purposeWarnings: purposeWarnings(plantList as PlantPurposes[]),
    plants: plants.rows.map((p) => ({
      ...p,
      addresses: addresses.rows.filter((a) => a.siteId === p.id),
      contacts: contacts.rows.filter((c) => c.siteId === p.id),
    })),
    requests: requests.rows,
    linked: linked.rows,
    replaces: (await db.query(`SELECT id, code, legal_name AS "legalName" FROM erp.customer WHERE replaced_by_id = $1 ORDER BY code`, [id])).rows,
    inUse: (await db.query<{ why: string | null }>(`SELECT erp.party_in_use('customer', $1) AS why`, [id])).rows[0]!.why,
  };
}

export interface PlantPurposes {
  plantName: string;
  isActive: boolean;
  contacts: { isActive: boolean; forInvoice: boolean; forOutstanding: boolean }[];
}

/**
 * Step 2r1 (soft warnings, never a block): an active plant with no active "Invoice & DC" contact, and a customer
 * with no active "Outstanding & Ledger" contact on any plant. The form shows the same (web/src/masters/purposes.ts).
 */
export function purposeWarnings(plants: PlantPurposes[]): string[] {
  const out: string[] = [];
  const active = plants.filter((p) => p.isActive);
  for (const p of active) {
    if (!p.contacts.some((c) => c.isActive && c.forInvoice)) out.push(`${p.plantName}: no contact is ticked for Invoice & DC.`);
  }
  if (active.length && !active.some((p) => p.contacts.some((c) => c.isActive && c.forOutstanding))) out.push('No contact of this customer is ticked for Outstanding & Ledger.');
  return out;
}

/** The customer's history from the activity log: the customer, its plants, addresses, contacts and requests. */
export async function customerHistory(db: Db, id: number): Promise<Record<string, unknown>[]> {
  const { rows } = await db.query(
    `WITH sites AS (SELECT id FROM erp.customer_site WHERE customer_id = $1),
          keys AS (
            SELECT 'customer' AS t, $1::text AS r
            UNION ALL SELECT 'customer_site', id::text FROM sites
            UNION ALL SELECT 'address', id::text FROM erp.address WHERE customer_site_id IN (SELECT id FROM sites)
            UNION ALL SELECT 'contact', id::text FROM erp.contact WHERE customer_site_id IN (SELECT id FROM sites)
            UNION ALL SELECT 'change_request', id::text FROM erp.change_request
                       WHERE (entity = 'customer' AND entity_id = $1) OR (entity = 'customer_site' AND entity_id IN (SELECT id FROM sites)))
     SELECT l.id, l.at, u.full_name AS "userName", host(l.ip) AS ip, l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
       FROM erp.activity_log l JOIN keys k ON k.t = l.table_name AND k.r = l.record_id
       LEFT JOIN erp.app_user u ON u.id = l.user_id
      ORDER BY l.id DESC LIMIT 500`,
    [id],
  );
  const exact = rows.map(exactChanges);
  const words = await readable(db, exact.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
  return exact.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel }));
}
