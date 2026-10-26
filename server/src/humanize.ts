// The activity log in words (owner, 24 Oct 2026): people by name, parties and
// plants by code and name, times in India time ("23 Oct 2026, 23:49"), and no
// internal ids. Used by every History tab, the Activity log screen and its
// Excel and PDF exports. The log itself keeps the raw values.

import type { Db } from './db.js';

export interface RawChange {
  old?: unknown;
  new?: unknown;
}
export interface LogItem {
  table: string;
  record: string;
  changes: Record<string, RawChange>;
}
/**
 * The log's changes as the database wrote them: read as text (`changes::text`) and parsed so that every
 * number keeps its exact digits as text ("300000.10", "2.50"). The driver's own JSON parsing would turn
 * them into floating-point numbers and show ₹300000.10 as "300000.1" (money is exact; CLAUDE.md).
 */
export function exactChanges<T extends { changes: unknown }>(row: T): T & { changes: Record<string, RawChange> } {
  const text = typeof row.changes === 'string' ? row.changes : JSON.stringify(row.changes ?? {});
  const keepDigits = (_k: string, v: unknown, ctx?: { source?: string }) => (typeof v === 'number' && ctx?.source !== undefined ? ctx.source : v);
  return { ...row, changes: JSON.parse(text, keepDigits as (k: string, v: unknown) => unknown) as Record<string, RawChange> };
}

export interface Readable {
  recordLabel: string;
  changes: Record<string, { old?: string; new?: string }>;
}

const DATE_TIME = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

export function indiaTime(d: Date | string): string {
  return DATE_TIME.format(typeof d === 'string' ? new Date(d) : d);
}

function day(iso: string): string {
  return DATE.format(new Date(`${iso}T00:00:00Z`));
}

const TABLE_WORDS: Record<string, string> = {
  customer: 'Customer',
  customer_site: 'Plant',
  address: 'Address',
  contact: 'Contact',
  change_request: 'Request',
  vendor: 'Vendor',
  vendor_bank_account: 'Bank account',
  freight_contract: 'Freight contract',
  customer_ledger: 'Tally link',
  vendor_ledger: 'Tally link',
  tally_ledger: 'Tally ledger',
  import_batch: 'Import',
  list_entry: 'List entry',
  vendor_vehicle: 'Vehicle',
  vendor_bank_document: 'Cheque copy',
  app_user: 'User',
  role: 'Role',
  role_permission: 'Role permission',
  user_role: 'User role',
  app_setting: 'Setting',
  financial_year: 'Financial year',
  number_series: 'Number series',
  number_counter: 'Number counter',
  document_number: 'Document number',
  company: 'Company',
  hsn_code: 'HSN/SAC code',
  hsn_rate: 'GST rate',
  charge: 'Charge',
  tally_stock_item: 'Tally stock item',
  tax_ledger_map: 'GST ledger',
};

export function tableWord(t: string): string {
  return TABLE_WORDS[t] ?? t.replace(/_/g, ' ');
}

const FIELD_WORDS: Record<string, string> = {
  customer_id: 'customer',
  customer_site_id: 'plant',
  vendor_id: 'vendor',
  transporter_id: 'transporter',
  preferred_transporter_id: 'preferred transporter',
  replaced_by_id: 'replaced by',
  ledger_id: 'Tally ledger',
  role_id: 'role',
  state_code: 'state',
  company_id: 'company',
  user_id: 'user',
  import_batch_id: 'import',
  site_no: 'plant number',
  legal_name: 'name',
  gstin: 'GSTIN',
  pan: 'PAN',
  ifsc: 'IFSC',
  msme_udyam: 'Udyam number',
  msme_size: 'MSME size',
  msme_activity: 'MSME activity',
  category_id: 'customer category',
  sales_person_id: 'sales person',
  designation_id: 'designation',
  type_ids: 'types',
  country_code: 'country',
  postal_code: 'postal code',
  is_overseas: 'overseas',
  vehicle_no: 'vehicle number',
  vehicle_type_id: 'vehicle type',
  bank_name: 'bank',
  bank_account_id: 'bank account',
  file_name: 'file',
  size_bytes: 'size (bytes)',
  is_unregistered: 'unregistered',
  is_default: 'default',
  is_primary: 'main contact',
  is_active: 'active',
  line1: 'address line 1',
  line2: 'address line 2',
  roles: 'types',
  no_limit: 'no limit',
  entity_id: 'record',
  hsn_id: 'HSN/SAC code',
  sac_id: 'SAC',
  gst_rate: 'GST rate',
  effective: 'in force',
  tax_head: 'head',
  applies_to: 'used on',
  add_to_landed_cost: 'add to landed cost',
  itc_blocked: 'GST not claimable',
  reverse_charge: 'reverse charge',
  purchase_ledger_id: 'purchase ledger',
  sales_ledger_id: 'sales ledger',
  round_off_ledger_id: 'round-off ledger',
  gst_ledgers_rate_wise: 'GST ledgers rate-wise',
  ca_note: 'CA’s name or note',
  ca_date: 'CA’s date',
  tally_group: 'Tally group',
};

/** Columns that hold a Tally ledger id. */
const LEDGER_KEYS = new Set(['ledger_id', 'purchase_ledger_id', 'sales_ledger_id', 'round_off_ledger_id']);
const HEAD_WORDS: Record<string, string> = {
  CGST_INPUT: 'CGST input', SGST_INPUT: 'SGST input', IGST_INPUT: 'IGST input', CGST_OUTPUT: 'CGST output', SGST_OUTPUT: 'SGST output', IGST_OUTPUT: 'IGST output',
  RCM_CGST: 'reverse-charge CGST', RCM_SGST: 'reverse-charge SGST', RCM_IGST: 'reverse-charge IGST', TDS_PAYABLE: 'TDS payable', TCS_PAYABLE: 'TCS payable', FREIGHT_INWARD: 'freight inward',
};
const HIDDEN = new Set(['id']);
const PARTY_KEYS: Record<string, 'customer' | 'site' | 'vendor'> = {
  customer_id: 'customer',
  customer_site_id: 'site',
  vendor_id: 'vendor',
  transporter_id: 'vendor',
  preferred_transporter_id: 'vendor',
};

function isUserKey(k: string): boolean {
  return k === 'user_id' || k === 'sales_person_id' || k.endsWith('_by');
}

/** Columns that hold ids of the editable lists (one id, or an array of ids). */
const LIST_KEYS = new Set(['category_id', 'designation_id', 'type_ids', 'vehicle_type_id']);

function partyKindOf(item: LogItem, key: string): 'customer' | 'site' | 'vendor' | null {
  if (PARTY_KEYS[key]) return PARTY_KEYS[key]!;
  if (key === 'replaced_by_id') return item.table === 'vendor' ? 'vendor' : 'customer';
  if (key === 'entity_id') {
    const entity = (item.changes.entity?.new ?? item.changes.entity?.old) as string | undefined;
    return entity === 'customer' ? 'customer' : entity === 'customer_site' ? 'site' : entity === 'vendor' ? 'vendor' : null;
  }
  return null;
}

function words(k: string): string {
  return FIELD_WORDS[k] ?? k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
}

type DateKind = 'date' | 'timestamp' | 'daterange';

/** A value in words. Only a known date or time column is shown as a date; everything else, free text included, as written. */
function plain(v: unknown, kind?: DateKind): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.map((x) => plain(x)).join(', ');
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${words(k)}: ${plain(x)}`)
      .join(', ');
  }
  const s = String(v);
  return (kind && asDate(s, kind)) ?? s;
}

/** The date in words, or null when the text is not one (the text is then shown as written). */
function asDate(s: string, kind: DateKind): string | null {
  const valid = (iso: string) => !Number.isNaN(new Date(iso).getTime());
  if (kind === 'timestamp') return valid(s) ? indiaTime(s) : null;
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(s) && valid(`${s}T00:00:00Z`) ? day(s) : null;
  const range = /^\[(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})?\)$/.exec(s);
  if (!range || !valid(`${range[1]}T00:00:00Z`) || (range[2] && !valid(`${range[2]}T00:00:00Z`))) return null;
  const to = range[2] ? new Date(Date.parse(`${range[2]}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : null;
  return `${day(range[1]!)} – ${to ? day(to) : 'until changed'}`;
}

/** The date, time and date-range columns of the logged tables, read from the database itself. */
async function dateColumns(db: Db, tables: string[]): Promise<Map<string, DateKind>> {
  const { rows } = await db.query<{ t: string; c: string; type: string }>(
    `SELECT table_name AS t, column_name AS c, data_type AS type FROM information_schema.columns
      WHERE table_schema = 'erp' AND table_name = ANY ($1)
        AND data_type IN ('date', 'timestamp with time zone', 'timestamp without time zone', 'daterange', 'tstzrange')`,
    [tables],
  );
  return new Map(rows.map((r) => [`${r.t}.${r.c}`, r.type === 'date' ? 'date' : r.type.endsWith('range') ? 'daterange' : 'timestamp']));
}

/** Turns log entries into words; the order of the result follows the input. */
export async function readable(db: Db, items: LogItem[]): Promise<Readable[]> {
  const ids = { code: new Set<number>(), user: new Set<number>(), customer: new Set<number>(), site: new Set<number>(), vendor: new Set<number>(), ledger: new Set<number>(), role: new Set<number>(), state: new Set<string>(), company: new Set<number>(), entry: new Set<number>(), country: new Set<string>(), bank: new Set<number>() };
  const recordIds: Record<string, Set<string>> = {};
  for (const item of items) {
    (recordIds[item.table] ??= new Set()).add(item.record);
    for (const [k, c] of Object.entries(item.changes)) {
      for (const v of [c.old, c.new]) {
        if (v === null || v === undefined) continue;
        if (isUserKey(k) && Number.isInteger(Number(v))) ids.user.add(Number(v));
        const pk = partyKindOf(item, k);
        if (pk) ids[pk].add(Number(v));
        if (LEDGER_KEYS.has(k)) ids.ledger.add(Number(v));
        if (k === 'hsn_id' || k === 'sac_id') ids.code.add(Number(v));
        if (k === 'role_id') ids.role.add(Number(v));
        if (k === 'state_code') ids.state.add(String(v));
        if (k === 'company_id') ids.company.add(Number(v));
        if (LIST_KEYS.has(k)) for (const x of Array.isArray(v) ? v : [v]) ids.entry.add(Number(x));
        if (k === 'country_code') ids.country.add(String(v));
        if (k === 'bank_account_id') ids.bank.add(Number(v));
      }
    }
  }
  const lookup = async (sql: string, values: unknown[]): Promise<Map<string, string>> => {
    if (values.length === 0) return new Map();
    const { rows } = await db.query<{ k: string; label: string }>(sql, [values]);
    return new Map(rows.map((r) => [String(r.k), r.label]));
  };
  const num = (s: Set<string>) => [...s].filter((x) => /^\d+$/.test(x)).map(Number);
  for (const n of num(recordIds.customer ?? new Set())) ids.customer.add(n);
  for (const n of num(recordIds.customer_site ?? new Set())) ids.site.add(n);
  for (const n of num(recordIds.vendor ?? new Set())) ids.vendor.add(n);
  for (const n of num(recordIds.app_user ?? new Set())) ids.user.add(n);
  for (const n of num(recordIds.role ?? new Set())) ids.role.add(n);

  const dates = await dateColumns(db, [...new Set(items.map((i) => i.table))]);
  for (const n of num(recordIds.list_entry ?? new Set())) ids.entry.add(n);
  for (const n of num(recordIds.hsn_code ?? new Set())) ids.code.add(n);
  for (const n of num(recordIds.company ?? new Set())) ids.company.add(n);
  const [codes, rateLines, charges, stockItems, headRows] = await Promise.all([
    lookup(`SELECT id::text AS k, kind || ' ' || code AS label FROM erp.hsn_code WHERE id = ANY ($1)`, [...ids.code]),
    lookup(`SELECT r.id::text AS k, 'GST rate of ' || h.kind || ' ' || h.code AS label FROM erp.hsn_rate r JOIN erp.hsn_code h ON h.id = r.hsn_id WHERE r.id = ANY ($1)`, num(recordIds.hsn_rate ?? new Set())),
    lookup(`SELECT id::text AS k, 'Charge ' || code || ' ' || name AS label FROM erp.charge WHERE id = ANY ($1)`, num(recordIds.charge ?? new Set())),
    lookup(`SELECT id::text AS k, 'Tally stock item ' || name AS label FROM erp.tally_stock_item WHERE id = ANY ($1)`, num(recordIds.tally_stock_item ?? new Set())),
    lookup(`SELECT id::text AS k, 'GST ledger: ' || erp.tax_head_label(tax_head) || coalesce(' at ' || trim_scale(gst_rate) || '%', '') AS label FROM erp.tax_ledger_map WHERE id = ANY ($1)`, num(recordIds.tax_ledger_map ?? new Set())),
  ]);
  const [users, customers, sites, vendors, ledgers, roles, states, companies, addresses, contacts, banks, contracts, requests, tallyLedgers, entries, countries, vehicles, documents, bankLabels] = await Promise.all([
    lookup('SELECT id::text AS k, full_name AS label FROM erp.app_user WHERE id = ANY ($1)', [...ids.user]),
    lookup(`SELECT id::text AS k, code || ' ' || legal_name AS label FROM erp.customer WHERE id = ANY ($1)`, [...ids.customer]),
    lookup(`SELECT s.id::text AS k, c.code || '/' || lpad(s.site_no::text, 2, '0') || ' ' || s.plant_name AS label FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = ANY ($1)`, [...ids.site]),
    lookup(`SELECT id::text AS k, code || ' ' || legal_name AS label FROM erp.vendor WHERE id = ANY ($1)`, [...ids.vendor]),
    lookup('SELECT id::text AS k, name AS label FROM erp.tally_ledger WHERE id = ANY ($1)', [...ids.ledger]),
    lookup('SELECT id::text AS k, name AS label FROM erp.role WHERE id = ANY ($1)', [...ids.role]),
    lookup('SELECT code::text AS k, name AS label FROM erp.gst_state WHERE code = ANY ($1)', [...ids.state]),
    lookup('SELECT id::text AS k, name AS label FROM erp.company WHERE id = ANY ($1)', [...ids.company]),
    lookup(`SELECT id::text AS k, initcap(kind) || ' address: ' || line1 || ', ' || city AS label FROM erp.address WHERE id = ANY ($1)`, num(recordIds.address ?? new Set())),
    lookup(`SELECT id::text AS k, 'Contact ' || name AS label FROM erp.contact WHERE id = ANY ($1)`, num(recordIds.contact ?? new Set())),
    lookup(`SELECT id::text AS k, 'Bank account •••• ' || right(account_number, 4) AS label FROM erp.vendor_bank_account WHERE id = ANY ($1)`, num(recordIds.vendor_bank_account ?? new Set())),
    lookup(`SELECT id::text AS k, 'Freight contract ' || from_city || ' → ' || to_city AS label FROM erp.freight_contract WHERE id = ANY ($1)`, num(recordIds.freight_contract ?? new Set())),
    lookup(
      `SELECT id::text AS k, CASE kind WHEN 'reactivate' THEN 'Request to make active again' WHEN 'credit_terms' THEN 'Request to change credit terms' ELSE 'Request' END AS label FROM erp.change_request WHERE id = ANY ($1)`,
      num(recordIds.change_request ?? new Set()),
    ),
    lookup(`SELECT id::text AS k, 'Tally ledger ' || name AS label FROM erp.tally_ledger WHERE id = ANY ($1)`, num(recordIds.tally_ledger ?? new Set())),
    lookup('SELECT id::text AS k, name AS label FROM erp.list_entry WHERE id = ANY ($1)', [...ids.entry]),
    lookup('SELECT code::text AS k, name AS label FROM erp.country WHERE code = ANY ($1)', [...ids.country]),
    lookup(`SELECT id::text AS k, 'Vehicle ' || vehicle_no AS label FROM erp.vendor_vehicle WHERE id = ANY ($1)`, num(recordIds.vendor_vehicle ?? new Set())),
    lookup(`SELECT id::text AS k, 'Cheque copy ' || file_name AS label FROM erp.vendor_bank_document WHERE id = ANY ($1)`, num(recordIds.vendor_bank_document ?? new Set())),
    lookup(`SELECT id::text AS k, 'Bank account •••• ' || right(account_number, 4) AS label FROM erp.vendor_bank_account WHERE id = ANY ($1)`, [...ids.bank]),
  ]);

  const recordLabel = (item: LogItem): string => {
    const r = item.record;
    switch (item.table) {
      case 'customer':
        return `Customer ${customers.get(r) ?? ''}`.trim();
      case 'customer_site':
        return `Plant ${sites.get(r) ?? ''}`.trim();
      case 'vendor':
        return `Vendor ${vendors.get(r) ?? ''}`.trim();
      case 'address':
        return addresses.get(r) ?? 'Address';
      case 'contact':
        return contacts.get(r) ?? 'Contact';
      case 'vendor_bank_account':
        return banks.get(r) ?? 'Bank account';
      case 'freight_contract':
        return contracts.get(r) ?? 'Freight contract';
      case 'change_request':
        return requests.get(r) ?? 'Request';
      case 'tally_ledger':
        return tallyLedgers.get(r) ?? 'Tally ledger';
      case 'import_batch':
        return `Import #${r}`;
      case 'list_entry':
        return `List entry ${entries.get(r) ?? ''}`.trim();
      case 'vendor_vehicle':
        return vehicles.get(r) ?? 'Vehicle';
      case 'vendor_bank_document':
        return documents.get(r) ?? 'Cheque copy';
      case 'app_user':
        return `User ${users.get(r) ?? ''}`.trim();
      case 'role':
        return `Role ${roles.get(r) ?? ''}`.trim();
      case 'role_permission': {
        const [role, perm] = r.split(':');
        return `${roles.get(role ?? '') ?? 'Role'}: ${perm ?? ''}`;
      }
      case 'customer_ledger':
      case 'vendor_ledger':
        return 'Tally link';
      case 'hsn_code':
        return codes.get(r) ?? 'HSN/SAC code';
      case 'hsn_rate':
        return rateLines.get(r) ?? 'GST rate';
      case 'charge':
        return charges.get(r) ?? 'Charge';
      case 'tally_stock_item':
        return stockItems.get(r) ?? 'Tally stock item';
      case 'tax_ledger_map':
        return headRows.get(r) ?? 'GST ledger';
      case 'company':
        return `Company ${companies.get(r) ?? ''}`.trim();
      default:
        return `${tableWord(item.table)} ${r}`;
    }
  };

  const valueOf = (item: LogItem, k: string, v: unknown): string | undefined => {
    if (v === undefined) return undefined;
    if (v === null) return '—';
    if (isUserKey(k)) return users.get(String(v)) ?? 'a user no longer listed';
    const pk = partyKindOf(item, k);
    if (pk === 'customer') return customers.get(String(v)) ?? 'a removed customer';
    if (pk === 'site') return sites.get(String(v)) ?? 'a removed plant';
    if (pk === 'vendor') return vendors.get(String(v)) ?? 'a removed vendor';
    if (LEDGER_KEYS.has(k)) return ledgers.get(String(v)) ?? '—';
    if (k === 'hsn_id' || k === 'sac_id') return codes.get(String(v)) ?? '—';
    if (k === 'tax_head') return HEAD_WORDS[String(v)] ?? String(v);
    if (k === 'gst_rate') return `${String(v).replace(/\.?0+$/, '')}%`;
    if (k === 'role_id') return roles.get(String(v)) ?? '—';
    if (k === 'state_code') return states.get(String(v)) ?? String(v);
    if (k === 'company_id') return companies.get(String(v)) ?? '—';
    if (k === 'import_batch_id') return `Import #${v}`;
    if (LIST_KEYS.has(k)) return (Array.isArray(v) ? v : [v]).map((x) => entries.get(String(x)) ?? '—').join(', ');
    if (k === 'country_code') return countries.get(String(v)) ?? String(v);
    if (k === 'bank_account_id') return bankLabels.get(String(v)) ?? '—';
    if (k === 'list') return String(v).replace(/_/g, ' ');
    return plain(v, dates.get(`${item.table}.${k}`));
  };
  // One entry that cannot be put into words never stops the History or the activity log: it is shown as written.
  const safely = (item: LogItem, k: string, v: unknown): string | undefined => {
    try {
      return valueOf(item, k, v);
    } catch {
      return v === undefined ? undefined : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
    }
  };

  return items.map((item) => {
    const changes: Readable['changes'] = {};
    for (const [k, c] of Object.entries(item.changes)) {
      if (HIDDEN.has(k)) continue;
      const out: { old?: string; new?: string } = {};
      const o = safely(item, k, c.old);
      const n = safely(item, k, c.new);
      if (o !== undefined) out.old = o;
      if (n !== undefined) out.new = n;
      changes[words(k)] = out;
    }
    return { recordLabel: recordLabel(item), changes };
  });
}
