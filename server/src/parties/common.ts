// Shared pieces for the customer, vendor and import code.

import pg from 'pg';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { loadLookups } from './lists.js';
import { FOREIGN_STATE, type FieldErrors, type RuleContext } from './rules.js';

/** A form that cannot be saved: one plain message per field. */
export class FieldsError extends FlowError {
  constructor(
    readonly fields: FieldErrors,
    message = fieldsMessage(fields),
  ) {
    super(400, message);
  }
}

const ROW_WORDS: Record<string, string> = { plants: 'Plant', contacts: 'contact', addresses: 'address', bankAccounts: 'Bank account' };
const FIELD_WORDS: Record<string, string> = {
  name: 'name', mobile: 'mobile', whatsapp: 'WhatsApp', email: 'email', designationId: 'designation', forInvoice: 'Invoice & DC tick', isDefault: 'default account', forPurchaseOrders: 'Purchase orders tick',
  line1: 'address line 1', line2: 'address line 2', city: 'city', pincode: 'PIN code', stateCode: 'state', countryCode: 'country', postalCode: 'postal code', kind: 'billing or delivery',
  plantName: 'plant name', creditBasis: 'payment', creditDays: 'credit days', creditLimit: 'credit limit', noLimit: 'no limit', tallyLedger: 'Tally ledger',
  bankName: 'bank name', branch: 'branch', accountName: 'name on the account', accountNumber: 'account number', accountNumberConfirm: 'account number typed again', ifsc: 'IFSC', document: 'cheque copy',
  billing: 'billing address', delivery: 'delivery address', address: 'address',
};

/** "plants.1.contacts.2.mobile" → "Plant 2 › contact 3 › mobile" (step 2r1: a refusal names the exact row and field). */
export function rowPath(key: string): string | null {
  const parts = key.split('.');
  if (!parts.some((p) => /^\d+$/.test(p))) return null;
  const words: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const next = parts[i + 1];
    if (ROW_WORDS[p] && next !== undefined && /^\d+$/.test(next)) {
      words.push(`${ROW_WORDS[p]} ${Number(next) + 1}`);
      i++;
    } else words.push(FIELD_WORDS[p] ?? p);
  }
  return words.join(' › ');
}

/** The form's refusal in one sentence: rows by number, at most three, then "and N more". */
export function fieldsMessage(fields: FieldErrors): string {
  const rows = Object.entries(fields).map(([k, m]) => [rowPath(k), m] as const).filter((x): x is readonly [string, string] => x[0] !== null);
  if (rows.length === 0) return 'Some details need correcting. They are marked next to each field.';
  const shown = rows.slice(0, 3).map(([where, m]) => `${where}: ${m.replace(/\.$/, '')}`);
  return `Some details need correcting — ${shown.join('; ')}${rows.length > 3 ? `; and ${rows.length - 3} more` : ''}. They are marked next to each field.`;
}

export interface State {
  code: string;
  name: string;
}

export async function loadStates(db: Db): Promise<State[]> {
  const { rows } = await db.query<State>('SELECT code, name FROM erp.gst_state ORDER BY name');
  return rows;
}

/** The Indian state codes: every GST state code except 96, which is for an overseas customer only. */
export async function stateCodes(db: Db): Promise<Set<string>> {
  return new Set((await loadStates(db)).map((s) => s.code).filter((c) => c !== FOREIGN_STATE));
}

/** Everything the shared rules need from the database, for one request (forms and import alike). */
export async function ruleContext(db: Db): Promise<RuleContext> {
  const [states, lookups] = await Promise.all([stateCodes(db), loadLookups(db)]);
  return { states, lookups };
}

/**
 * The designations the saved contacts of one customer or vendor have now, so that the edit form may keep a
 * designation deactivated since (step 2r1, Codex review). Only this record's contacts are listed.
 */
export async function savedDesignations(db: Db, of: { customerId: number } | { vendorId: number }): Promise<Map<number, number>> {
  const { rows } = await db.query<{ id: number; d: number }>(
    'customerId' in of
      ? 'SELECT k.id::int AS id, k.designation_id::int AS d FROM erp.contact k JOIN erp.customer_site s ON s.id = k.customer_site_id WHERE s.customer_id = $1 AND k.designation_id IS NOT NULL'
      : 'SELECT k.id::int AS id, k.designation_id::int AS d FROM erp.contact k WHERE k.vendor_id = $1 AND k.designation_id IS NOT NULL',
    ['customerId' in of ? of.customerId : of.vendorId],
  );
  return new Map(rows.map((r) => [r.id, r.d]));
}

/** One company for now (owner, 3 Oct 2026: "Mostly 1 company"). */
export async function companyId(db: Db): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM erp.company ORDER BY id LIMIT 1');
  if (!rows[0]) throw new FlowError(500, 'The company is not set up.');
  return rows[0].id;
}

/** Friendly words for the database's own refusals (the server normally checks first), by constraint or index name. Every name here exists in the schema (tested). */
export const CONSTRAINT_MESSAGES: Record<string, string> = {
  delivery_point_name_uq: 'This delivery point is already in the list.',
  rfq_vendor_uq: 'This vendor is already asked on this RFQ.',
  customer_code_key: 'Two customers were given the same code at the same moment. Please save again.',
  vendor_code_key: 'Two vendors were given the same code at the same moment. Please save again.',
  customer_site_customer_id_site_no_key: 'Another plant was added to this customer at the same moment. Please save again.',
  customer_ledger_uq: 'This customer is already linked to a Tally ledger.',
  vendor_ledger_ledger_id_key: 'This Tally ledger is already linked to another vendor.',
  customer_gstin_uq: 'This GSTIN already belongs to another customer.',
  customer_site_name_uq: 'This customer already has a plant with that name.',
  vendor_gstin_uq: 'This GSTIN already belongs to another vendor.',
  vendor_pan_unregistered_uq: 'An unregistered vendor with this PAN already exists.',
  tally_ledger_name_uq: 'A Tally ledger with this name already exists.',
  customer_ledger_one_party: 'This Tally ledger is already linked to another customer.',
  vendor_bank_account_live_uq: 'This bank account is already waiting for approval or approved for this vendor.',
  address_default_site_uq: 'This plant already has a default address of that kind.',
  contact_primary_site_uq: 'This plant already has a main contact.',
  freight_contract_transporter_id_lower_lower1_lower2_effect_excl: 'Another contract for this route and vehicle covers some of the same dates.',
  list_entry_name_uq: 'This list already has an entry with that name.',
  vendor_vehicle_active_uq: 'This vehicle number is already recorded for a transporter. Deactivate it there first if it was sold.',
  customer_registration: 'A customer is either registered (GSTIN), unregistered or overseas — one of the three.',
  customer_overseas: 'An overseas customer has a country and no GSTIN or PAN; a customer in India has a state and no country.',
  address_india_or_abroad: 'An address in India has a state and a 6-digit PIN; an address abroad has a country and, if any, a postal code.',
  vendor_bank_default_uq: 'Another account of this vendor was made the default at the same moment. Please save again.',
  vendor_bank_replacement_uq: 'This account is already being replaced by a new one that waits for approval.',
  public_holiday_date_uq: 'This day is already on the holiday list.',
  bank_document_content: 'Only a PDF, JPG or PNG file can be attached.',
  bank_document_size: 'The file is larger than 5 MB.',
  hsn_code_code_key: 'This HSN or SAC code is already in the ERP.',
  hsn_rate_no_overlap: 'Another GST rate line of this code covers some of the same dates.',
  charge_code_key: 'Another charge already has this code.',
  charge_name_uq: 'Another charge already has this name.',
  tally_stock_item_name_uq: 'A Tally stock item with this name already exists.',
  tax_ledger_map_uq: 'This head already has a Tally ledger.',
  grade_code_uq: 'This grade is already in the ERP (the same spelling — P03).',
  grade_alias_pkey: 'This spelling already belongs to a grade: a spelling belongs to one grade only (P03).',
  grade_equivalent_pair_uq: 'These two grades are already equivalent, or waiting for an Owner.',
  product_grade_size_uq: 'This product already exists: the same grade, shape and size (P02).',
  rack_code_uq: 'This rack code is already in the rack list (Q11).',
  grn_challan_fy_uq: 'This vendor’s challan number is already on another GRN of the same financial year (N02).',
  stock_piece_number_key: 'Two pieces were given the same bar number at the same moment. Please try again.',
  bar_number_pkey: 'That bar number is already given: numbers are never given twice. Please add the bar again.',
  grn_document_content: 'Only a PDF, JPG or PNG file can be attached.',
  grn_document_size: 'The file is larger than 5 MB.',
  product_code_key: 'Two products were given the same code at the same moment. Please save again.',
  product_mill_length_product_id_length_mm_key: 'The same mill length is given twice.',
  purchase_bill_invoice_uq: 'This vendor’s invoice number is already on another bill in the same financial year (B08).',
  purchase_bill_grn_held_uq: 'This GRN is already on another bill: one GRN is never split across two bills (B11).',
  transporter_bill_uq: 'This transporter’s bill number is already entered for the same financial year (F05).',
  mg_process_name_uq: 'Another process already has this name.',
  customer_mg_rate_uq: 'This customer already has a special rate for this process.',
  sales_order_quotation_uq: 'This quotation is already an order (E14).',
  stock_reservation_piece_uq: 'One of these bars is already kept for an order: release it there first (N10).',
  sales_order_purchase_uq: 'A purchase order to this vendor is already made for this order.',
  material_name_key: 'A material with this name is already in the list.',
};

export function dbRefusalMessage(err: unknown): string | null {
  if (!(err instanceof pg.DatabaseError)) return null;
  if (err.constraint && CONSTRAINT_MESSAGES[err.constraint]) return CONSTRAINT_MESSAGES[err.constraint]!;
  if (err.code === '23001' || err.code === 'P0001') return err.message; // our own RAISE messages are already plain words
  if (err.code === '23505') return 'This would duplicate a record that already exists.';
  if (err.code === '23514' || err.code === '23502' || err.code === '23503') return 'The database refused this change because a detail is not valid.';
  return null;
}

/** Re-throws a database refusal as a 409 with plain words; anything else unchanged. */
export function rethrowDb(err: unknown): never {
  const message = dbRefusalMessage(err);
  if (message) throw new FlowError(409, message);
  throw err;
}

/** Link a party to its Tally ledger, creating the ledger record when new (C14). */
export async function linkTallyLedger(
  db: Db,
  input: { name: string; group: 'Sundry Debtors' | 'Sundry Creditors'; batchId: number | null },
): Promise<number> {
  const company = await companyId(db);
  const existing = await db.query<{ id: number }>('SELECT id FROM erp.tally_ledger WHERE company_id = $1 AND lower(name) = lower($2)', [company, input.name]);
  if (existing.rows[0]) return existing.rows[0].id;
  const { rows } = await db.query<{ id: number }>(
    'INSERT INTO erp.tally_ledger (company_id, name, tally_group, import_batch_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [company, input.name, input.group, input.batchId],
  );
  return rows[0]!.id;
}

/**
 * Who already uses a Tally ledger name, if anyone: "DEMO X (C-00001)", or a GST head, the round-off
 * ledger or a charge (TL04: a party's ledger is its own; erp.party_ledger_not_tax repeats it).
 */
export async function tallyLedgerOwner(db: Db, name: string): Promise<{ kind: 'customer' | 'vendor' | 'tax'; id: number; label: string } | null> {
  const { rows } = await db.query<{ kind: 'customer' | 'vendor' | 'tax'; id: number; label: string }>(
    `SELECT 'customer' AS kind, c.id, c.legal_name || ' (' || c.code || ')' AS label
       FROM erp.tally_ledger t JOIN erp.customer_ledger cl ON cl.ledger_id = t.id JOIN erp.customer c ON c.id = cl.customer_id
      WHERE lower(t.name) = lower($1)
     UNION ALL
     SELECT 'vendor', v.id, v.legal_name || ' (' || v.code || ')'
       FROM erp.tally_ledger t JOIN erp.vendor_ledger vl ON vl.ledger_id = t.id JOIN erp.vendor v ON v.id = vl.vendor_id
      WHERE lower(t.name) = lower($1)
     UNION ALL
     SELECT 'tax', t.id::int, erp.ledger_tax_use(t.id)
       FROM erp.tally_ledger t WHERE lower(t.name) = lower($1) AND erp.ledger_tax_use(t.id) IS NOT NULL
     LIMIT 1`,
    [name],
  );
  return rows[0] ?? null;
}

export interface Paging {
  page: number;
  pageSize: number;
}

export function paging(q: { page?: number; pageSize?: number }): Paging {
  const page = Math.max(1, Math.floor(q.page ?? 1));
  const pageSize = Math.min(200, Math.max(5, Math.floor(q.pageSize ?? 25)));
  return { page, pageSize };
}

/** "Search" text → a LIKE pattern with the special characters escaped. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function maskAccount(n: string): string {
  return `•••• ${n.slice(-4)}`;
}
