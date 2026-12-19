// The editable lists (owner, 25 Oct 2026): customer categories, contact
// designations and vendor types, plus the countries and the ERP users who can
// be a sales person. Loaded once per request and handed to the shared rules in
// rules.ts, so the forms and the import look names and ids up the same way.

import type { Db } from '../db.js';

export const LISTS = ['customer_category', 'contact_designation', 'vendor_type', 'vehicle_type', 'enquiry_source', 'lost_reason', 'steel_condition'] as const;
export type ListKind = (typeof LISTS)[number];

export const LIST_WORDS: Record<ListKind, { title: string; one: string }> = {
  customer_category: { title: 'Customer categories', one: 'customer category' },
  contact_designation: { title: 'Contact designations', one: 'designation' },
  vendor_type: { title: 'Vendor types', one: 'vendor type' },
  vehicle_type: { title: 'Vehicle types', one: 'vehicle type' },
  enquiry_source: { title: 'Enquiry sources', one: 'enquiry source' },
  lost_reason: { title: 'Reasons an enquiry is lost', one: 'lost reason' },
  steel_condition: { title: 'Steel conditions and routes (Vendor RFQ)', one: 'condition' },
};

/** Where a vendor type may be used once those documents exist (Phases 3–5). */
export const VENDOR_TYPE_USES = ['material_purchase', 'job_work', 'freight', 'broker', 'expense'] as const;
export const USE_WORDS: Record<(typeof VENDOR_TYPE_USES)[number], string> = {
  material_purchase: 'Material purchase (PO, GRN, purchase bill)',
  job_work: 'Job work',
  freight: 'Freight',
  broker: 'Broker',
  expense: 'Expense bills',
};

export interface ListEntry {
  id: number;
  list: ListKind;
  name: string;
  uses: string[];
  systemKey: string | null;
  isActive: boolean;
  sortOrder: number;
}

export interface Person {
  id: number;
  name: string;
  isActive: boolean;
}

export interface Lookups {
  entries: Map<number, ListEntry>;
  /** Country code → name; India included, for addresses at home. */
  countries: Map<string, string>;
  users: Map<number, Person>;
  /**
   * The designation each saved contact of the record being edited has now (contact id → list entry). A contact may
   * keep a designation that was deactivated later, as the database's contact_designation_guard allows (Codex review
   * of step 2r1); a new choice must still be an active one.
   */
  savedDesignations?: Map<number, number>;
}

/** Names are compared without case and with spaces tidied, as the database's unique index does (lower()). */
export function nameKey(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

export async function loadLookups(db: Db): Promise<Lookups> {
  const [entries, countries, users] = await Promise.all([
    db.query<ListEntry>(
      `SELECT id::int AS id, list, name, uses, system_key AS "systemKey", is_active AS "isActive", sort_order AS "sortOrder" FROM erp.list_entry ORDER BY list, sort_order, lower(name)`,
    ),
    db.query<{ code: string; name: string }>('SELECT code, name FROM erp.country ORDER BY name'),
    db.query<Person>('SELECT id::int AS id, full_name AS name, is_active AS "isActive" FROM erp.app_user ORDER BY full_name'),
  ]);
  return {
    entries: new Map(entries.rows.map((e) => [e.id, e])),
    countries: new Map(countries.rows.map((c) => [c.code, c.name])),
    users: new Map(users.rows.map((u) => [u.id, u])),
  };
}

export function entriesOf(l: Lookups, list: ListKind): ListEntry[] {
  return [...l.entries.values()].filter((e) => e.list === list);
}

/** The entry of a list with this name (any case), active or not. */
export function entryByName(l: Lookups, list: ListKind, name: string): ListEntry | undefined {
  const k = nameKey(name);
  return entriesOf(l, list).find((e) => nameKey(e.name) === k);
}

/** The country with this code or English name (any case). */
export function countryCodeOf(l: Lookups, text: string): string | null {
  const t = text.trim();
  if (/^[A-Za-z]{2}$/.test(t) && l.countries.has(t.toUpperCase())) return t.toUpperCase();
  const k = nameKey(t);
  for (const [code, name] of l.countries) if (nameKey(name) === k) return code;
  return null;
}

/** "Supplier, Machining & Grinding" — the names of the active entries, for messages. */
export function activeNames(l: Lookups, list: ListKind): string {
  return entriesOf(l, list)
    .filter((e) => e.isActive)
    .map((e) => e.name)
    .join(', ');
}

export async function transporterTypeId(db: Db): Promise<number> {
  const { rows } = await db.query<{ id: number }>(`SELECT erp.transporter_type_id()::int AS id`);
  return rows[0]!.id;
}
