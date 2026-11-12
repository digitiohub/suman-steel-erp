// Vendors and transporters (V01–V12, T01–T06): reading, the
// database-dependent checks, and saving. Used by the screens and the import.

import type { Db } from '../db.js';
import { exactChanges, readable } from '../humanize.js';
import { FieldsError, likePattern, linkTallyLedger, maskAccount, paging, tallyLedgerOwner } from './common.js';
import { atRow, insertAddress, insertContact, type Ctx } from './customers.js';
import { sameUnregistered } from './identity.js';
import { PENDING_NOT_DEFAULT, type BankAccountEntry, type DocumentFile, type FieldErrors, type Vendor } from './rules.js';

export interface ExistingVendor {
  id: number;
  code: string;
  legalName: string;
}

export async function vendorByGstin(db: Db, gstin: string): Promise<ExistingVendor | null> {
  const { rows } = await db.query<ExistingVendor>(`SELECT id, code, legal_name AS "legalName" FROM erp.vendor WHERE gstin = $1`, [gstin]);
  return rows[0] ?? null;
}

/** Same PAN, other GSTIN: one company's branches in other states, linked (V04). */
export async function samePanVendors(db: Db, pan: string | null, exceptId: number | null = null): Promise<(ExistingVendor & { stateName: string; gstin: string | null })[]> {
  if (!pan) return [];
  const { rows } = await db.query(
    `SELECT v.id, v.code, v.legal_name AS "legalName", v.gstin, s.name AS "stateName"
       FROM erp.vendor v JOIN erp.gst_state s ON s.code = v.state_code WHERE v.pan = $1 AND v.id IS DISTINCT FROM $2 ORDER BY v.code`,
    [pan, exceptId],
  );
  return rows;
}

export async function newVendorClashes(db: Db, v: Vendor): Promise<FieldErrors> {
  const errors: FieldErrors = {};
  if (v.gstin) {
    const other = await vendorByGstin(db, v.gstin);
    if (other) errors.gstin = `This GSTIN already belongs to ${other.legalName} (${other.code}).`;
  } else {
    // Owner 24 Oct 2026: the same unregistered party only when name + state + city (or PIN) match.
    const other = await sameUnregistered(db, 'vendor', v.legalName, v.stateCode, v.address ? [v.address] : [], null, v.countryCode);
    if (other) errors.legalName = `This ${v.overseas ? 'overseas' : 'unregistered'} vendor already exists in the same ${v.overseas ? 'country' : 'state'} and city: ${other.legalName} (${other.code}).`;
    if (v.pan) {
      const samePan = await db.query<ExistingVendor>(`SELECT id, code, legal_name AS "legalName" FROM erp.vendor WHERE gstin IS NULL AND pan = $1`, [v.pan]);
      if (samePan.rows[0]) errors.pan = `This PAN already belongs to ${samePan.rows[0].legalName} (${samePan.rows[0].code}).`;
    }
  }
  if (v.tallyLedger) {
    const owner = await tallyLedgerOwner(db, v.tallyLedger);
    if (owner) errors.tallyLedger = `The Tally ledger “${v.tallyLedger}” is already linked to ${owner.label}.`;
  }
  return errors;
}

export async function insertVendor(db: Db, v: Vendor, ctx: Ctx): Promise<{ id: number; code: string }> {
  const { rows } = await db.query<{ id: number; code: string }>(
    `INSERT INTO erp.vendor (legal_name, type_ids, is_unregistered, is_overseas, gstin, pan, state_code, country_code, credit_days,
                             msme_udyam, msme_size, msme_activity, created_by, import_batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id, code`,
    [v.legalName, v.typeIds, v.unregistered, v.overseas, v.gstin, v.pan, v.stateCode, v.countryCode, v.creditDays, v.msmeUdyam, v.msmeSize, v.msmeActivity, ctx.userId, ctx.batchId ?? null],
  );
  const vendor = rows[0]!;
  if (v.address) await insertAddress(db, { vendorId: vendor.id }, 'billing', v.address, true, ctx.batchId ?? null);
  for (const [i, c] of v.contacts.entries()) {
    await atRow(`Contact ${i + 1}`, () => insertContact(db, { vendorId: vendor.id }, c, i === 0, ctx.batchId ?? null));
  }
  await saveBankAccounts(db, vendor.id, v.bankAccounts, ctx);
  if (v.tallyLedger) {
    const ledgerId = await linkTallyLedger(db, { name: v.tallyLedger, group: 'Sundry Creditors', batchId: ctx.batchId ?? null });
    await db.query(`INSERT INTO erp.vendor_ledger (company_id, vendor_id, ledger_id) SELECT company_id, $1, id FROM erp.tally_ledger WHERE id = $2`, [vendor.id, ledgerId]);
  }
  return vendor;
}

/** Stores a copy of the cancelled cheque or bank letter, in the database (it is in every backup). */
export async function insertDocument(db: Db, bankAccountId: number, doc: DocumentFile, userId: number, at: Date = new Date()): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    'INSERT INTO erp.vendor_bank_document (bank_account_id, file_name, content_type, content, uploaded_by, uploaded_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [bankAccountId, doc.fileName, doc.contentType, doc.content, userId, at],
  );
  return rows[0]!.id;
}

/**
 * The bank-account rows of the vendor form or an imported row (step 2r1, V08). A new account is always pending, entered
 * by this person; an approved account is never edited — a new number or IFSC is a new pending account that replaces it
 * once an Owner approves it. One account is the default: the one ticked, else the vendor's first account.
 */
export async function saveBankAccounts(db: Db, vendorId: number, entries: BankAccountEntry[], ctx: Ctx): Promise<void> {
  if (entries.length === 0) return;
  const { rows: live } = await db.query<{ id: number; status: string; is_default: boolean; account_number: string; ifsc: string; replaces_id: number | null }>(
    `SELECT id, status, is_default, account_number, ifsc, replaces_id::int AS replaces_id FROM erp.vendor_bank_account WHERE vendor_id = $1 AND status IN ('pending', 'approved') FOR UPDATE`,
    [vendorId],
  );
  // Owner, 13 Nov 2026 (Codex review, V08): only an APPROVED account is ever the default. An account waiting for
  // approval — new or a replacement — is refused, so an approved default is never cleared in favour of a pending one.
  // The default moves to a pending account only through an Owner's approval (bank_replacement_approved, 019).
  // Checked before anything is changed.
  for (const [j, e] of entries.entries()) {
    if (!e.isDefault) continue;
    const saved = e.kind === 'existing' ? live.find((b) => b.id === e.id) : undefined;
    if (e.kind === 'new' || (saved && saved.status !== 'approved')) throw new FieldsError({ [`bankAccounts.${j}.isDefault`]: PENDING_NOT_DEFAULT });
  }
  const wantsDefault = entries.some((e) => e.isDefault);
  if (wantsDefault) await db.query('UPDATE erp.vendor_bank_account SET is_default = false WHERE vendor_id = $1 AND is_default', [vendorId]);
  for (const [j, e] of entries.entries()) {
    const label = `Bank account ${j + 1}`;
    if (e.kind === 'existing') {
      if (!live.some((b) => b.id === e.id)) throw new FieldsError({ [`bankAccounts.${j}.accountNumber`]: 'This account is no longer in use for the vendor: open the form again.' });
      if (e.isDefault) await atRow(label, () => db.query('UPDATE erp.vendor_bank_account SET is_default = true WHERE id = $1', [e.id]));
      continue;
    }
    if (e.replacesId !== null && !live.some((b) => b.id === e.replacesId && b.status === 'approved')) {
      throw new FieldsError({ [`bankAccounts.${j}.accountNumber`]: 'Only an approved account of this vendor is replaced by a new one (V08): open the form again.' });
    }
    if (live.some((b) => b.account_number === e.value.accountNumber && b.ifsc === e.value.ifsc)) {
      throw new FieldsError({ [`bankAccounts.${j}.accountNumber`]: 'This account is already recorded for this vendor (waiting for approval or approved).' });
    }
    const makeDefault = false; // pending until an Owner approves it; the approval makes it the default if there is none
    const id = await atRow(label, async () => {
      const r = await db.query<{ id: number }>(
        `INSERT INTO erp.vendor_bank_account (vendor_id, bank_name, branch, account_name, account_number, ifsc, requested_by, is_default, replaces_id, import_batch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [vendorId, e.value.bankName, e.value.branch, e.value.accountName, e.value.accountNumber, e.value.ifsc, ctx.userId, makeDefault, e.replacesId, ctx.batchId ?? null],
      );
      return r.rows[0]!.id;
    });
    if (e.document) await insertDocument(db, id, e.document, ctx.userId);
  }
}

export async function createVendor(db: Db, v: Vendor, ctx: Ctx): Promise<{ id: number; code: string }> {
  const clashes = await newVendorClashes(db, v);
  if (Object.keys(clashes).length) throw new FieldsError(clashes);
  return insertVendor(db, v, ctx);
}

// ---------- reading ----------

export interface VendorListFilter {
  q?: string;
  status?: 'active' | 'inactive' | 'blocked' | 'hold' | 'all';
  /** "transporter" (the Transporters list), or the id of a vendor type. */
  type?: string;
  sort?: 'name' | 'code' | 'state' | 'created';
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  forPicker?: boolean;
}

const VENDOR_SORT: Record<string, string> = { name: 'lower(v.legal_name)', code: 'v.code', state: 's.name', created: 'v.created_at' };

function vendorWhere(f: VendorListFilter): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const parts: string[] = [];
  const q = (f.q ?? '').trim();
  if (q) {
    params.push(likePattern(q));
    const p = `$${params.length}`;
    params.push(likePattern(q.replace(/[\s-]/g, '')));
    const digits = `$${params.length}`;
    parts.push(`(v.legal_name ILIKE ${p} OR v.code ILIKE ${p} OR v.gstin ILIKE ${digits} OR v.pan ILIKE ${digits} OR v.msme_udyam ILIKE ${p}
      OR EXISTS (SELECT 1 FROM erp.address a WHERE a.vendor_id = v.id AND a.city ILIKE ${p})
      OR EXISTS (SELECT 1 FROM erp.contact ct WHERE ct.vendor_id = v.id AND (ct.mobile ILIKE ${digits} OR ct.whatsapp ILIKE ${digits} OR ct.name ILIKE ${p})))`);
  }
  if (f.forPicker) parts.push(`v.status = 'active'`);
  else if (f.status === 'hold') parts.push('(v.purchase_hold OR v.payment_hold)');
  else if (f.status && f.status !== 'all') {
    params.push(f.status);
    parts.push(`v.status = $${params.length}`);
  }
  if (f.type === 'transporter') parts.push('erp.transporter_type_id() = ANY (v.type_ids)');
  else if (f.type && /^\d{1,15}$/.test(f.type)) {
    params.push(Number(f.type));
    parts.push(`$${params.length}::bigint = ANY (v.type_ids)`);
  }
  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

const VENDOR_ROW = `
  v.id, v.code, v.legal_name AS "legalName", v.type_ids::int[] AS "typeIds",
  ARRAY(SELECT e.name FROM erp.list_entry e WHERE e.id = ANY (v.type_ids) ORDER BY e.sort_order, e.name) AS types,
  erp.transporter_type_id() = ANY (v.type_ids) AS "isTransporter", v.gstin,
  v.is_overseas AS overseas, v.country_code AS "countryCode", (SELECT k.name FROM erp.country k WHERE k.code = v.country_code) AS "countryName", v.pan, v.state_code AS "stateCode", s.name AS "stateName",
  v.status, v.status_reason AS "statusReason", v.credit_days AS "creditDays",
  v.purchase_hold AS "purchaseHold", v.purchase_hold_reason AS "purchaseHoldReason", v.payment_hold AS "paymentHold", v.payment_hold_reason AS "paymentHoldReason",
  v.msme_udyam AS "msmeUdyam", v.msme_size AS "msmeSize", v.msme_activity AS "msmeActivity",
  (SELECT count(*)::int FROM erp.vendor_vehicle vv WHERE vv.vendor_id = v.id AND vv.is_active) AS vehicles,
  (SELECT a.city FROM erp.address a WHERE a.vendor_id = v.id AND a.is_active ORDER BY a.is_default DESC, a.id LIMIT 1) AS city,
  (SELECT ct.mobile FROM erp.contact ct WHERE ct.vendor_id = v.id AND ct.is_active ORDER BY ct.is_primary DESC, ct.id LIMIT 1) AS phone,
  (SELECT b.account_number FROM erp.vendor_bank_account b WHERE b.vendor_id = v.id AND b.status = 'approved' ORDER BY b.id DESC LIMIT 1) AS "bankAccount",
  (SELECT count(*)::int FROM erp.vendor_bank_account b WHERE b.vendor_id = v.id AND b.status = 'pending') AS "bankPending",
  (SELECT count(*)::int FROM erp.vendor o WHERE o.pan = v.pan AND o.id <> v.id) AS "linkedByPan",
  (SELECT json_build_object('id', r.id, 'code', r.code, 'legalName', r.legal_name) FROM erp.vendor r WHERE r.id = v.replaced_by_id) AS "replacedBy"`;

function present(row: Record<string, unknown>): Record<string, unknown> {
  // Lists show the last 4 digits of a bank account only (V08).
  return { ...row, bankAccount: row.bankAccount ? maskAccount(String(row.bankAccount)) : null };
}

export async function listVendors(db: Db, f: VendorListFilter): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const { where, params } = vendorWhere(f);
  const { page, pageSize } = paging(f);
  // The sort column comes from a fixed list (never from the request text); every value is a parameter.
  const order = `${VENDOR_SORT[f.sort ?? 'name'] ?? VENDOR_SORT.name} ${f.dir === 'desc' ? 'DESC' : 'ASC'}, v.id`;
  const total = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM erp.vendor v ${where}`, params);
  const { rows } = await db.query(
    `SELECT ${VENDOR_ROW} FROM erp.vendor v JOIN erp.gst_state s ON s.code = v.state_code ${where}
     ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  return { rows: rows.map(present), total: total.rows[0]!.n };
}

export async function exportVendors(db: Db, f: VendorListFilter): Promise<Record<string, unknown>[]> {
  const { where, params } = vendorWhere(f);
  const order = `${VENDOR_SORT[f.sort ?? 'name'] ?? VENDOR_SORT.name} ${f.dir === 'desc' ? 'DESC' : 'ASC'}, v.id`;
  const { rows } = await db.query(`SELECT ${VENDOR_ROW} FROM erp.vendor v JOIN erp.gst_state s ON s.code = v.state_code ${where} ORDER BY ${order}`, params);
  return rows.map(present);
}

export async function getVendor(db: Db, id: number, canSeeFullAccount: boolean, me: number): Promise<Record<string, unknown> | null> {
  const { rows } = await db.query(
    `SELECT ${VENDOR_ROW}, v.is_unregistered AS unregistered, v.created_at AS "createdAt", u.full_name AS "createdBy", v.import_batch_id AS "importBatchId",
            (SELECT t.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger t ON t.id = vl.ledger_id WHERE vl.vendor_id = v.id LIMIT 1) AS "tallyLedger"
       FROM erp.vendor v JOIN erp.gst_state s ON s.code = v.state_code LEFT JOIN erp.app_user u ON u.id = v.created_by WHERE v.id = $1`,
    [id],
  );
  const vendor = rows[0];
  if (!vendor) return null;
  const addresses = await db.query(
    `SELECT a.id, a.kind, a.is_default AS "isDefault", a.line1, a.line2, a.city, a.state_code AS "stateCode",
            CASE WHEN a.country_code IS NULL THEN s.name END AS "stateName", a.pincode, a.country_code AS "countryCode", k.name AS "countryName",
            a.postal_code AS "postalCode", a.is_active AS "isActive"
       FROM erp.address a JOIN erp.gst_state s ON s.code = a.state_code LEFT JOIN erp.country k ON k.code = a.country_code
      WHERE a.vendor_id = $1 ORDER BY a.is_default DESC, a.id`,
    [id],
  );
  const contacts = await db.query(
    `SELECT ct.id, ct.name, ct.designation_id AS "designationId", d.name AS designation, ct.mobile, ct.whatsapp, ct.email::text, ct.is_primary AS "isPrimary", ct.is_active AS "isActive",
            ct.for_purchase_orders AS "forPurchaseOrders", ct.for_payments AS "forPayments"
       FROM erp.contact ct LEFT JOIN erp.list_entry d ON d.id = ct.designation_id WHERE ct.vendor_id = $1 ORDER BY ct.is_primary DESC, ct.id`,
    [id],
  );
  const banks = await db.query(
    `SELECT b.id, b.bank_name AS "bankName", b.branch, b.account_name AS "accountName", b.account_number AS "accountNumber", b.ifsc, b.status,
            b.requested_at AS "requestedAt", ru.full_name AS "requestedBy", b.requested_by AS "requestedById",
            b.decided_at AS "decidedAt", du.full_name AS "decidedBy", b.decision_note AS "decisionNote",
            b.retired_at AS "retiredAt", tu.full_name AS "retiredBy", b.retire_reason AS "retireReason",
            b.is_default AS "isDefault", b.replaces_id AS "replacesId",
            (SELECT right(x.account_number, 4) FROM erp.vendor_bank_account x WHERE x.id = b.replaces_id) AS "replacesEnding",
            erp.review_version('bank_account', b.id) AS version
       FROM erp.vendor_bank_account b JOIN erp.app_user ru ON ru.id = b.requested_by
       LEFT JOIN erp.app_user du ON du.id = b.decided_by LEFT JOIN erp.app_user tu ON tu.id = b.retired_by
      WHERE b.vendor_id = $1 ORDER BY b.id DESC`,
    [id],
  );
  const contracts = await db.query(
    `SELECT f.id, f.from_city AS "fromCity", f.to_city AS "toCity", f.vehicle_type AS "vehicleType", f.rate_basis AS "rateBasis",
            f.rate::text AS rate, f.minimum_charge::text AS "minimumCharge",
            to_char(lower(f.effective), 'YYYY-MM-DD') AS "effectiveFrom",
            to_char(upper(f.effective) - 1, 'YYYY-MM-DD') AS "effectiveTo",
            f.status, fu.full_name AS "finalizedBy", f.finalized_at AS "finalizedAt", erp.review_version('freight_contract', f.id) AS version
       FROM erp.freight_contract f LEFT JOIN erp.app_user fu ON fu.id = f.finalized_by
      WHERE f.transporter_id = $1 ORDER BY lower(f.effective) DESC, f.from_city, f.to_city`,
    [id],
  );
  const documents = await bankDocuments(db, banks.rows.map((b) => b.id as number), canSeeFullAccount, me);
  const vehicles = await db.query(
    `SELECT vv.id, vv.vehicle_no AS "vehicleNo", vv.vehicle_type_id AS "vehicleTypeId", t.name AS "vehicleType", vv.is_active AS "isActive",
            vv.deactivated_reason AS "deactivatedReason", u.full_name AS "createdBy", vv.created_at AS "createdAt"
       FROM erp.vendor_vehicle vv JOIN erp.list_entry t ON t.id = vv.vehicle_type_id LEFT JOIN erp.app_user u ON u.id = vv.created_by WHERE vv.vendor_id = $1 ORDER BY vv.is_active DESC, vv.vehicle_no`,
    [id],
  );
  return {
    ...present(vendor),
    addresses: addresses.rows,
    contacts: contacts.rows,
    purposeWarnings: vendorPurposeWarnings(contacts.rows as { isActive: boolean; forPurchaseOrders: boolean; forPayments: boolean }[]),
    bankAccounts: banks.rows.map((b) => ({
      ...b,
      accountNumber: canSeeFullAccount && b.status === 'pending' ? b.accountNumber : maskAccount(b.accountNumber as string),
      documents: documents.filter((d) => d.bankAccountId === b.id),
    })),
    vehicles: vehicles.rows,
    freightContracts: contracts.rows,
    linked: await samePanVendors(db, vendor.pan as string | null, id),
    replaces: (await db.query(`SELECT id, code, legal_name AS "legalName" FROM erp.vendor WHERE replaced_by_id = $1 ORDER BY code`, [id])).rows,
    inUse: (await db.query<{ why: string | null }>(`SELECT erp.party_in_use('vendor', $1) AS why`, [id])).rows[0]!.why,
    requests: (
      await db.query(
        `SELECT r.id, r.entity, r.entity_id AS "entityId", r.kind, r.proposed, r.reason, r.status, r.requested_at AS "requestedAt",
                ru.full_name AS "requestedBy", r.requested_by AS "requestedById", r.decided_at AS "decidedAt", du.full_name AS "decidedBy", r.decision_note AS "decisionNote",
                erp.review_version('change_request', r.id) AS version
           FROM erp.change_request r JOIN erp.app_user ru ON ru.id = r.requested_by LEFT JOIN erp.app_user du ON du.id = r.decided_by
          WHERE r.entity = 'vendor' AND r.entity_id = $1 ORDER BY r.id DESC LIMIT 50`,
        [id],
      )
    ).rows,
  };
}

export async function vendorHistory(db: Db, id: number): Promise<Record<string, unknown>[]> {
  const { rows } = await db.query(
    `WITH keys AS (
        SELECT 'vendor' AS t, $1::text AS r
        UNION ALL SELECT 'address', id::text FROM erp.address WHERE vendor_id = $1::bigint
        UNION ALL SELECT 'contact', id::text FROM erp.contact WHERE vendor_id = $1::bigint
        UNION ALL SELECT 'vendor_bank_account', id::text FROM erp.vendor_bank_account WHERE vendor_id = $1::bigint
        UNION ALL SELECT 'vendor_bank_document', d.id::text FROM erp.vendor_bank_document d JOIN erp.vendor_bank_account b ON b.id = d.bank_account_id WHERE b.vendor_id = $1::bigint
        UNION ALL SELECT 'vendor_vehicle', id::text FROM erp.vendor_vehicle WHERE vendor_id = $1::bigint
        UNION ALL SELECT 'freight_contract', id::text FROM erp.freight_contract WHERE transporter_id = $1::bigint
        UNION ALL SELECT 'change_request', id::text FROM erp.change_request WHERE entity = 'vendor' AND entity_id = $1::bigint)
     SELECT l.id, l.at, u.full_name AS "userName", host(l.ip) AS ip, l.table_name AS "tableName", l.record_id AS "recordId", l.action, l.changes::text AS changes, l.reason
       FROM erp.activity_log l JOIN keys k ON k.t = l.table_name AND k.r = l.record_id
       LEFT JOIN erp.app_user u ON u.id = l.user_id
      ORDER BY l.id DESC LIMIT 500`,
    [id],
  );
  // Never show a full bank account number in the history either; then in words.
  const masked = rows.map(exactChanges).map((r) => {
    if (r.tableName !== 'vendor_bank_account' || !r.changes?.account_number) return r;
    const c = { ...r.changes, account_number: { ...r.changes.account_number } };
    for (const k of ['old', 'new'] as const) if (c.account_number[k]) c.account_number[k] = maskAccount(String(c.account_number[k]));
    return { ...r, changes: c };
  });
  const words = await readable(db, masked.map((r) => ({ table: r.tableName, record: r.recordId, changes: r.changes })));
  return masked.map((r, i) => ({ ...r, changes: words[i]!.changes, recordLabel: words[i]!.recordLabel }));
}

export interface BankDocument {
  id: number;
  bankAccountId: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string;
  uploadedById: number;
  uploadedAt: string;
  /** Holders of vendor.bank.approve and the person who uploaded it may open it (owner, 25 Oct 2026). */
  canOpen: boolean;
}

/** The cheque copies of these bank accounts, newest first — never their bytes. */
export async function bankDocuments(db: Db, accountIds: number[], mayApprove: boolean, me: number): Promise<BankDocument[]> {
  if (accountIds.length === 0) return [];
  const { rows } = await db.query<Omit<BankDocument, 'canOpen'>>(
    `SELECT d.id, d.bank_account_id AS "bankAccountId", d.file_name AS "fileName", d.content_type AS "contentType", d.size_bytes AS "sizeBytes",
            u.full_name AS "uploadedBy", d.uploaded_by AS "uploadedById", d.uploaded_at AS "uploadedAt"
       FROM erp.vendor_bank_document d JOIN erp.app_user u ON u.id = d.uploaded_by
      WHERE d.bank_account_id = ANY ($1) ORDER BY d.id DESC`,
    [accountIds],
  );
  return rows.map((d) => ({ ...d, canOpen: mayApprove || d.uploadedById === me }));
}

/**
 * Soft warnings on a vendor's contacts (owner, 13 Nov 2026), never a block: nobody active is ticked for Purchase
 * orders, or for Payments & ledger. The same words on the form (web/src/masters/purposes.ts).
 */
export function vendorPurposeWarnings(contacts: { isActive?: boolean; forPurchaseOrders: boolean; forPayments: boolean }[]): string[] {
  const active = contacts.filter((c) => c.isActive !== false);
  const out: string[] = [];
  if (!active.some((c) => c.forPurchaseOrders)) out.push('No contact of this vendor is ticked for Purchase orders.');
  if (!active.some((c) => c.forPayments)) out.push('No contact of this vendor is ticked for Payments & ledger.');
  return out;
}
