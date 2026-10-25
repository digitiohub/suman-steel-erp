// Shared rules for HSN/SAC codes, GST rate lines, charges, Tally ledgers and
// Tally stock items (Phase 2b1). The forms and the import use exactly these
// functions, so a row the import shows as ready is one the form would save.
// The database repeats each rule (012_tax_tally.sql).
//
// Rates are exact decimals read as text ("18", "0.25"), never JavaScript numbers.

import type { Db } from '../db.js';
import { parseDecimal } from '../decimal.js';
import { clean, type FieldErrors } from '../parties/rules.js';

/** The fixed list of GST rates (G04), as the database stores them (numeric(5,2)). */
export const GST_RATES = ['0.00', '0.10', '0.25', '1.50', '3.00', '5.00', '12.00', '18.00', '28.00', '40.00'] as const;

/** "18.00" → "18%", "0.25" → "0.25%". */
export function rateLabel(rate: string): string {
  return `${rate.replace(/\.?0+$/, '')}%`;
}

/** A rate from the fixed list, as text. A JSON number is refused (it was rounded before the server saw it). */
export function parseRate(input: unknown): { value: string } | { error: string } | null {
  if (input === null || input === undefined || (typeof input === 'string' && input.trim() === '')) return null;
  if (typeof input === 'number') return { error: 'The rate must be sent as text.' };
  const d = parseDecimal(typeof input === 'string' ? input.replace(/%$/, '').trim() : input, 2);
  const allowed = `Choose a rate from the list: ${GST_RATES.map(rateLabel).join(', ')}.`;
  if (!d) return null;
  if (!d.ok) return { error: d.reason === 'places' ? allowed : 'Write the rate as a number, for example 18.' };
  if (!(GST_RATES as readonly string[]).includes(d.value)) return { error: `${rateLabel(d.value)} is not a GST rate. ${allowed}` };
  return { value: d.value };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A date as YYYY-MM-DD. Accepts 2017-07-01, 01-07-2017, 01/07/2017, 01.07.2017 and 1-Jul-2017 (day first, as
 * written in India). An impossible date (31-02-2026) is refused, never moved.
 */
export function parseDay(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const t = input.trim();
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s,]+(\d{4})$/.exec(t)) && MONTHS.includes(r[2]!.toLowerCase())) [d, m, y] = [Number(r[1]), MONTHS.indexOf(r[2]!.toLowerCase()) + 1, Number(r[3])];
  else return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "2025-09-22" → "22 Sep 2025". */
export function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1]!.replace(/^./, (c) => c.toUpperCase())} ${y}`;
}

// ---------- HSN / SAC codes (G04) ----------

export type CodeKind = 'HSN' | 'SAC';

/** The code without spaces or dots ("7228 30 19", "7228.30.19" → "72283019"). */
export function normaliseCode(input: unknown): string {
  return clean(input).replace(/[\s.]/g, '');
}

/** HSN or SAC as written; when empty, a 6-digit code starting with 99 is a SAC (services), anything else an HSN. */
export function kindOf(kind: unknown, code: string): CodeKind | null {
  const k = clean(kind).toUpperCase();
  if (k === 'HSN' || k === 'GOODS') return 'HSN';
  if (k === 'SAC' || k === 'SERVICE' || k === 'SERVICES') return 'SAC';
  if (k) return null;
  return /^99\d{4}$/.test(code) ? 'SAC' : 'HSN';
}

export function codeFormatProblem(kind: CodeKind, code: string): string | null {
  if (!code) return 'Enter the code.';
  if (kind === 'HSN' && !/^(\d{4}|\d{6}|\d{8})$/.test(code)) return `An HSN code has 4, 6 or 8 digits; “${code}” does not.`;
  if (kind === 'SAC' && !/^\d{6}$/.test(code)) return `A SAC code has 6 digits; “${code}” does not.`;
  return null;
}

export interface CodeInput {
  code?: unknown;
  kind?: unknown;
  description?: unknown;
  rate?: unknown;
  from?: unknown;
}
export interface Code {
  code: string;
  kind: CodeKind;
  description: string;
  rate: { rate: string; from: string } | null;
}

/** A new code with, optionally, its first rate line. */
export function checkCode(input: CodeInput): { errors: FieldErrors; value: Code | null } {
  const errors: FieldErrors = {};
  const code = normaliseCode(input.code);
  const kind = kindOf(input.kind, code);
  if (!kind) errors.kind = 'Choose HSN (goods) or SAC (services).';
  else {
    const p = codeFormatProblem(kind, code);
    if (p) errors.code = p;
  }
  const description = clean(input.description);
  if (!description) errors.description = 'Enter the description.';
  else if (description.length > 300) errors.description = 'The description is too long (300 characters at most).';
  const rate = checkRateLine(input.rate, input.from, errors, true);
  if (Object.keys(errors).length) return { errors, value: null };
  return { errors, value: { code, kind: kind!, description, rate } };
}

/** A rate line: a rate from the fixed list and the date it starts. With `optional`, both empty is no line. */
export function checkRateLine(rateIn: unknown, fromIn: unknown, errors: FieldErrors, optional = false): { rate: string; from: string } | null {
  const rate = parseRate(rateIn);
  const fromText = clean(fromIn);
  if (optional && !rate && !fromText) return null;
  if (!rate) errors.rate = 'Choose the GST rate.';
  else if ('error' in rate) errors.rate = rate.error;
  const from = parseDay(fromText);
  if (!fromText) errors.from = 'Enter the date this rate starts.';
  else if (!from) errors.from = `“${fromText}” is not a date. Write it as 01-07-2017.`;
  if (!rate || 'error' in rate || !from) return null;
  return { rate: rate.value, from };
}

/** A rate change starts after the start of the code's latest line (earlier lines are never changed). */
export function rateOrderProblem(from: string, latestFrom: string | null): string | null {
  if (latestFrom && from <= latestFrom) return `A rate change starts after the last one (from ${dayLabel(latestFrom)}): earlier rate lines are never changed.`;
  return null;
}

// ---------- what the rules look up ----------

export interface CodeRow {
  id: number;
  code: string;
  kind: CodeKind;
  status: 'provisional' | 'verified';
  isActive: boolean;
}
export interface LedgerRow {
  id: number;
  name: string;
  group: string;
  /** "customer DEMO X" or "vendor DEMO Y" when it is a party's ledger (TL04), else null. */
  party: string | null;
}
export interface TaxLookups {
  codes: Map<string, CodeRow>;
  codesById: Map<number, CodeRow>;
  ledgers: Map<number, LedgerRow>;
  /** lower(name) as the database computes it → ledger. */
  ledgerByName: Map<string, LedgerRow>;
}

export async function loadTaxLookups(db: Db): Promise<TaxLookups> {
  const [codes, ledgers] = await Promise.all([
    db.query<CodeRow>(`SELECT id::int AS id, code, kind, status, is_active AS "isActive" FROM erp.hsn_code`),
    db.query<LedgerRow & { low: string }>(`SELECT id::int AS id, name, tally_group AS "group", erp.ledger_party(id) AS party, lower(name) AS low FROM erp.tally_ledger`),
  ]);
  return {
    codes: new Map(codes.rows.map((c) => [c.code, c])),
    codesById: new Map(codes.rows.map((c) => [c.id, c])),
    ledgers: new Map(ledgers.rows.map((l) => [l.id, l])),
    ledgerByName: new Map(ledgers.rows.map((l) => [l.low, l])),
  };
}

function usableProblem(c: CodeRow | undefined, kind: CodeKind, written: string, what: string): string | null {
  const noun = kind === 'SAC' ? 'SAC' : 'HSN';
  if (!c) return `${noun} ${written} is not in the ERP: add it on the HSN / SAC screen first.`;
  if (c.kind !== kind) return `${written} is ${c.kind === 'SAC' ? 'a SAC (services)' : 'an HSN (goods)'} code; ${what} needs ${kind === 'SAC' ? 'a SAC' : 'an HSN'} code.`;
  if (!c.isActive) return `${noun} ${written} is deactivated.`;
  if (c.status !== 'verified') return `${noun} ${written} is still provisional: verify it first (${what} needs a verified code).`;
  return null;
}

// ---------- charges (G07, G08, G10, G11, Purchase F01) ----------

export const CHARGE_USES = ['purchase', 'sales', 'both'] as const;
export type ChargeUse = (typeof CHARGE_USES)[number];
export const USE_LABELS: Record<ChargeUse, string> = { purchase: 'Purchase', sales: 'Sales', both: 'Both' };

export interface ChargeInput {
  code?: unknown;
  name?: unknown;
  sacId?: unknown;
  /** The import gives the SAC code instead of its id. */
  sacCode?: unknown;
  appliesTo?: unknown;
  addToLandedCost?: unknown;
  itcBlocked?: unknown;
  reverseCharge?: unknown;
  purchaseLedgerId?: unknown;
  salesLedgerId?: unknown;
  /** The import gives ledger names. */
  purchaseLedger?: unknown;
  salesLedger?: unknown;
}
export interface Charge {
  code: string;
  name: string;
  sacId: number;
  appliesTo: ChargeUse;
  addToLandedCost: boolean;
  itcBlocked: boolean;
  reverseCharge: boolean;
  purchaseLedgerId: number | null;
  salesLedgerId: number | null;
}

export function normaliseChargeCode(input: unknown): string {
  return clean(input).toUpperCase();
}

function useOf(v: unknown): ChargeUse | null {
  const t = clean(v).toLowerCase();
  if (t === 'purchase' || t === 'purchases') return 'purchase';
  if (t === 'sales' || t === 'sale') return 'sales';
  if (t === 'both' || t === 'purchase and sales' || t === 'purchase & sales') return 'both';
  return null;
}

function flag(v: unknown, field: string, label: string, errors: FieldErrors, dflt: boolean): boolean {
  if (typeof v === 'boolean') return v;
  const t = clean(v).toLowerCase();
  if (!t) return dflt;
  if (['yes', 'y', 'true'].includes(t)) return true;
  if (['no', 'n', 'false'].includes(t)) return false;
  errors[field] = `${label}: write Yes or No.`;
  return dflt;
}

function ledgerOf(l: TaxLookups, idIn: unknown, nameIn: unknown, field: string, label: string, errors: FieldErrors, low: (s: string) => string): number | null {
  const name = clean(nameIn);
  let led: LedgerRow | undefined;
  if (name) {
    led = l.ledgerByName.get(low(name));
    if (!led) {
      errors[field] = `${label}: there is no Tally ledger “${name}” in the ERP. Import the ledger list first.`;
      return null;
    }
  } else if (idIn !== null && idIn !== undefined && idIn !== '') {
    led = Number.isSafeInteger(idIn) ? l.ledgers.get(idIn as number) : undefined;
    if (!led) {
      errors[field] = `${label}: choose a ledger from the list.`;
      return null;
    }
  } else return null;
  if (led.party) {
    errors[field] = `${label}: “${led.name}” belongs to the ${led.party} — pick an expense, income or freight ledger (TL04).`;
    return null;
  }
  return led.id;
}

/**
 * A charge, new or changed. `low` lower-cases a ledger name exactly as the database does (see the importer's
 * dbLower); the form passes ids, so it never needs it. A changed charge may keep its own SAC (`currentSacId`) even
 * after that SAC was deactivated, as the database allows; only a new or different SAC must be usable (review, Codex).
 */
export function checkCharge(
  input: ChargeInput,
  l: TaxLookups,
  low: (s: string) => string = (s) => s.toLowerCase(),
  currentSacId: number | null = null,
): { errors: FieldErrors; value: Charge | null } {
  const errors: FieldErrors = {};
  const code = normaliseChargeCode(input.code);
  if (!code) errors.code = 'Enter a short code, for example FRT.';
  else if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(code)) errors.code = 'A charge code has 2 to 20 letters, digits or dashes, for example FRT or PKG-1.';
  const name = clean(input.name);
  if (!name) errors.name = 'Enter the charge’s name.';
  else if (name.length > 100) errors.name = 'The name is too long (100 characters at most).';

  let sacId: number | null = null;
  const sacCode = normaliseCode(input.sacCode);
  if (sacCode) {
    const p = usableProblem(l.codes.get(sacCode), 'SAC', sacCode, 'a charge');
    if (p) errors.sacId = p;
    else sacId = l.codes.get(sacCode)!.id;
  } else if (currentSacId !== null && input.sacId === currentSacId) {
    sacId = currentSacId;
  } else if (Number.isSafeInteger(input.sacId)) {
    const c = l.codesById.get(input.sacId as number);
    const p = usableProblem(c, 'SAC', c?.code ?? 'chosen', 'a charge');
    if (p) errors.sacId = p;
    else sacId = c!.id;
  } else errors.sacId = 'Choose the SAC code (a verified SAC).';

  const appliesTo = useOf(input.appliesTo);
  if (!appliesTo) errors.appliesTo = 'Choose where it is used: Purchase, Sales or Both.';
  const addToLandedCost = flag(input.addToLandedCost, 'addToLandedCost', 'Add to landed cost', errors, true);
  const itcBlocked = flag(input.itcBlocked, 'itcBlocked', 'GST not claimable', errors, false);
  const reverseCharge = flag(input.reverseCharge, 'reverseCharge', 'Reverse charge', errors, false);
  const purchaseLedgerId = ledgerOf(l, input.purchaseLedgerId, input.purchaseLedger, 'purchaseLedgerId', 'Purchase ledger', errors, low);
  const salesLedgerId = ledgerOf(l, input.salesLedgerId, input.salesLedger, 'salesLedgerId', 'Sales ledger', errors, low);
  if (appliesTo === 'sales' && purchaseLedgerId !== null) errors.purchaseLedgerId = 'A sales-only charge has no purchase ledger.';
  if (appliesTo === 'purchase' && salesLedgerId !== null) errors.salesLedgerId = 'A purchase-only charge has no sales ledger.';
  if (Object.keys(errors).length) return { errors, value: null };
  return { errors, value: { code, name, sacId: sacId!, appliesTo: appliesTo!, addToLandedCost, itcBlocked, reverseCharge, purchaseLedgerId, salesLedgerId } };
}

/** Once the CA has confirmed a charge, these stay as confirmed until an Owner reopens it (G08). */
export function lockedChanges(before: Pick<Charge, 'sacId' | 'appliesTo' | 'itcBlocked' | 'reverseCharge'>, after: Charge): string[] {
  const out: string[] = [];
  if (before.sacId !== after.sacId) out.push('the SAC');
  if (before.appliesTo !== after.appliesTo) out.push('where it is used');
  if (before.itcBlocked !== after.itcBlocked) out.push('“GST not claimable”');
  if (before.reverseCharge !== after.reverseCharge) out.push('“Reverse charge”');
  return out;
}

// ---------- Tally ledgers (TL05) ----------

export interface LedgerInput {
  name?: unknown;
  group?: unknown;
}
export function checkLedger(input: LedgerInput): { errors: FieldErrors; value: { name: string; group: string } | null } {
  const errors: FieldErrors = {};
  const name = clean(input.name);
  const group = clean(input.group);
  if (!name) errors.name = 'Enter the ledger name, exactly as in Tally.';
  else if (name.length > 200) errors.name = 'The ledger name is too long (200 characters at most).';
  if (!group) errors.group = 'Enter the Tally group the ledger is under, for example Duties & Taxes.';
  else if (group.length > 200) errors.group = 'The group name is too long (200 characters at most).';
  if (Object.keys(errors).length) return { errors, value: null };
  return { errors, value: { name, group } };
}

// ---------- Tally stock items (P14, TL06) ----------

export const UNITS = ['kg', 'pcs', 'nos', 'mtr', 'set'] as const;
export type Unit = (typeof UNITS)[number];
const UNIT_WORDS: Record<string, Unit> = {
  kg: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg', kilo: 'kg',
  pcs: 'pcs', pc: 'pcs', piece: 'pcs', pieces: 'pcs',
  nos: 'nos', no: 'nos', number: 'nos', numbers: 'nos',
  mtr: 'mtr', mtrs: 'mtr', m: 'mtr', meter: 'mtr', meters: 'mtr', metre: 'mtr', metres: 'mtr',
  set: 'set', sets: 'set',
};
export function unitOf(v: unknown): Unit | null {
  return UNIT_WORDS[clean(v).toLowerCase().replace(/\.$/, '')] ?? null;
}

export interface StockItemInput {
  name?: unknown;
  hsnId?: unknown;
  hsnCode?: unknown;
  unit?: unknown;
}
export interface StockItem {
  name: string;
  hsnId: number;
  unit: Unit;
}
/** `currentHsnId`: on a change, keeping the item's own HSN is always allowed, even if it was deactivated since. */
export function checkStockItem(input: StockItemInput, l: TaxLookups, currentHsnId: number | null = null): { errors: FieldErrors; value: StockItem | null } {
  const errors: FieldErrors = {};
  const name = clean(input.name);
  if (!name) errors.name = 'Enter the stock item’s name, exactly as in Tally.';
  else if (name.length > 200) errors.name = 'The name is too long (200 characters at most).';
  let hsnId: number | null = null;
  const code = normaliseCode(input.hsnCode);
  if (code) {
    const p = usableProblem(l.codes.get(code), 'HSN', code, 'a stock item');
    if (p) errors.hsnId = p;
    else hsnId = l.codes.get(code)!.id;
  } else if (currentHsnId !== null && input.hsnId === currentHsnId) {
    hsnId = currentHsnId;
  } else if (Number.isSafeInteger(input.hsnId)) {
    const c = l.codesById.get(input.hsnId as number);
    const p = usableProblem(c, 'HSN', c?.code ?? 'chosen', 'a stock item');
    if (p) errors.hsnId = p;
    else hsnId = c!.id;
  } else errors.hsnId = 'Choose the HSN code (a verified HSN).';
  const unit = unitOf(input.unit);
  if (!unit) errors.unit = clean(input.unit) ? `“${clean(input.unit)}” is not a unit here: use kg, pcs, nos, mtr or set.` : 'Choose the unit: kg, pcs, nos, mtr or set.';
  if (Object.keys(errors).length) return { errors, value: null };
  return { errors, value: { name, hsnId: hsnId!, unit: unit! } };
}

// ---------- GST ledger heads (G09, G12, G14) ----------

export const GST_HEADS = ['CGST_INPUT', 'SGST_INPUT', 'IGST_INPUT', 'CGST_OUTPUT', 'SGST_OUTPUT', 'IGST_OUTPUT'] as const;
export const OTHER_HEADS = ['RCM_CGST', 'RCM_SGST', 'RCM_IGST', 'TDS_PAYABLE', 'TCS_PAYABLE', 'FREIGHT_INWARD'] as const;
export type TaxHead = (typeof GST_HEADS)[number] | (typeof OTHER_HEADS)[number];
export const HEAD_LABELS: Record<TaxHead, string> = {
  CGST_INPUT: 'CGST input',
  SGST_INPUT: 'SGST input',
  IGST_INPUT: 'IGST input',
  CGST_OUTPUT: 'CGST output',
  SGST_OUTPUT: 'SGST output',
  IGST_OUTPUT: 'IGST output',
  RCM_CGST: 'Reverse-charge CGST',
  RCM_SGST: 'Reverse-charge SGST',
  RCM_IGST: 'Reverse-charge IGST',
  TDS_PAYABLE: 'TDS payable',
  TCS_PAYABLE: 'TCS payable',
  FREIGHT_INWARD: 'Freight inward (purchases)',
};
export function headSide(h: string): 'input' | 'output' | null {
  return h.endsWith('_INPUT') ? 'input' : h.endsWith('_OUTPUT') ? 'output' : null;
}

/** Which ledgers may never be shared (as erp.tax_head_class): input, output and reverse-charge GST each keep their own. */
export function headClass(h: string): 'input' | 'output' | 'reverse charge' | null {
  return h.startsWith('RCM_') ? 'reverse charge' : headSide(h);
}
