// The checks every customer and vendor goes through — the same for the
// screens and for the import (C16, V12). Pure functions: no database. The
// database-dependent checks (duplicates, links) are in customers.ts and
// vendors.ts. Every message is written for the person at the screen.

import { columnMaxUnits, parseRupees, RUPEE_PLACES, tooManyDecimals } from '../decimal.js';
import { LIST_WORDS, type ListKind, type Lookups } from './lists.js';

export type FieldErrors = Record<string, string>;

/** Plant numbers run from 01 to 99 (customer_site.site_no, C06). */
export const MAX_PLANTS = 99;

/** GST state code for a foreign country: an overseas customer and its addresses (owner, 25 Oct 2026). */
export const FOREIGN_STATE = '96';

/**
 * What the rules need from the database, loaded once: the Indian state codes (never 96), the countries
 * and the editable lists. The forms and the import pass the same context, so they decide alike.
 */
export interface RuleContext {
  states: ReadonlySet<string>;
  lookups: Lookups;
}

// ---------- GSTIN (C05, V03, T02) ----------

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z][0-9A-Z][0-9A-Z]$/;

export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = GSTIN_CHARS.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36]!;
}

export function normaliseGstin(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, '').toUpperCase();
}

/** Null when the GSTIN is right; otherwise what is wrong, in plain words. */
export function gstinProblem(gstin: string, states: ReadonlySet<string>): string | null {
  if (gstin.length !== 15) return `A GSTIN has 15 characters; this one has ${gstin.length}.`;
  if (!GSTIN_SHAPE.test(gstin)) return 'This is not a GSTIN: 2 digits for the state, the 10-character PAN, then 3 more (for example 27AAPCP9001K1Z0).';
  if (!states.has(gstin.slice(0, 2))) return `The GSTIN starts with ${gstin.slice(0, 2)}, which is not an Indian state code.`;
  if (gstinCheckDigit(gstin.slice(0, 14)) !== gstin[14]) return 'GSTIN check digit wrong — please look for a typing mistake.';
  return null;
}

// ---------- small normalisers ----------

export function clean(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replaceAll('\u0000', '').replace(/\s+/g, ' ').trim(); // NUL can never be stored (a file may carry one)
}

/**
 * 10-digit Indian mobile, without +91, spaces or a leading 0. Any other number with + and a country code
 * (or 00 and a country code) is kept as +<digits> (E.164); only an overseas party's contact may have one.
 */
export function normaliseMobile(raw: string): string {
  let d = raw.replace(/[\s\-().]/g, '');
  if (d.startsWith('00')) d = `+${d.slice(2)}`;
  if (d.startsWith('+') && !d.startsWith('+91')) return d;
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

const MOBILE = /^[6-9][0-9]{9}$/;
/** E.164: + then the country code and number, 8 to 15 digits in all (owner, 25 Oct 2026: overseas contacts). */
const INTERNATIONAL = /^\+[1-9][0-9]{6,14}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PIN = /^[1-9][0-9]{5}$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const UDYAM = /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// The largest amounts the columns hold, in paise: credit_limit numeric(14,2), rate and minimum_charge numeric(12,2).
const CREDIT_LIMIT_MAX = columnMaxUnits(14);
const FREIGHT_MAX = columnMaxUnits(12);

// ---------- addresses and contacts (C04, C12, C13) ----------

export interface AddressInput {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  stateCode?: string | null;
  pincode?: string | null;
  /** Empty for India; a country code for an address abroad. */
  countryCode?: string | null;
  /** Abroad only, instead of the PIN; optional (some countries have none). */
  postalCode?: string | null;
}
export interface Address {
  line1: string;
  line2: string | null;
  city: string;
  stateCode: string;
  pincode: string | null;
  countryCode: string | null;
  postalCode: string | null;
}

/**
 * An address in India (state and 6-digit PIN), or — for an overseas customer, whose addresses are all abroad —
 * an address with its country and a free postal code, in GST state 96. `abroad` is the party's own country
 * then (the default when the address names none), and null for every Indian party.
 */
export function checkAddress(
  a: AddressInput | null | undefined,
  at: string,
  errors: FieldErrors,
  ctx: RuleContext,
  fallbackState: string | null,
  abroad: string | null = null,
  /** An overseas customer's delivery address may be in India: "Consignee in India" (owner, 25 Oct 2026). */
  consigneeInIndia = false,
): Address | null {
  const line1 = clean(a?.line1);
  const line2 = clean(a?.line2);
  const city = clean(a?.city);
  if (abroad !== null && consigneeInIndia && clean(a?.countryCode).toUpperCase() === 'IN') {
    // In India: the state is given on the address itself (the customer's own "state" is 96).
    return checkAddress({ ...a, countryCode: null }, at, errors, ctx, null, null);
  }
  if (!line1) errors[`${at}.line1`] = 'Enter the address (building, street or plot).';
  if (!city) errors[`${at}.city`] = 'Enter the city.';
  if (abroad !== null) {
    const own = clean(a?.countryCode).toUpperCase();
    const countryCode = own || abroad;
    const postalCode = clean(a?.postalCode) || clean(a?.pincode);
    let ok = Boolean(line1 && city);
    if (!ctx.lookups.countries.has(countryCode) || countryCode === 'IN') {
      // With no country of its own, the customer's missing country is reported once, on the customer.
      if (own || ctx.lookups.countries.has(abroad)) {
        errors[`${at}.countryCode`] = own === 'IN' ? 'This address is abroad: only an overseas customer’s delivery address may be in India.' : 'This address is abroad: choose its country.';
      }
      ok = false;
    }
    if (postalCode.length > 20) {
      errors[`${at}.postalCode`] = 'The postal code is too long (20 characters at most).';
      ok = false;
    }
    return ok ? { line1, line2: line2 || null, city, stateCode: FOREIGN_STATE, pincode: null, countryCode, postalCode: postalCode || null } : null;
  }
  const pincode = clean(a?.pincode).replace(/\s/g, '');
  const stateCode = clean(a?.stateCode) || fallbackState || '';
  const countryCode = clean(a?.countryCode).toUpperCase();
  if (countryCode && countryCode !== 'IN') errors[`${at}.countryCode`] = 'This address is in India: only an overseas customer or vendor has addresses abroad.';
  if (!pincode) errors[`${at}.pincode`] = 'Enter the PIN code.';
  else if (!PIN.test(pincode)) errors[`${at}.pincode`] = 'A PIN code has 6 digits and does not start with 0.';
  if (!ctx.states.has(stateCode)) errors[`${at}.stateCode`] = 'Choose the state of this address.';
  if (!line1 || !city || !PIN.test(pincode) || !ctx.states.has(stateCode) || (countryCode && countryCode !== 'IN')) return null;
  return { line1, line2: line2 || null, city, stateCode, pincode, countryCode: null, postalCode: null };
}

export function addressIsBlank(a: AddressInput | null | undefined): boolean {
  return !clean(a?.line1) && !clean(a?.line2) && !clean(a?.city) && !clean(a?.pincode) && !clean(a?.postalCode);
}

/** A list entry chosen on a form or named in a file: from the right list, and active unless the record already had it. */
export function checkChoice(id: unknown, list: ListKind, at: string, errors: FieldErrors, lookups: Lookups, keep: number | null = null): number | null {
  if (id === null || id === undefined || id === '') return null;
  const e = typeof id === 'number' ? lookups.entries.get(id) : undefined;
  const what = LIST_WORDS[list].one;
  if (!e || e.list !== list) errors[at] = `Choose the ${what} from the list.`;
  else if (!e.isActive && e.id !== keep) errors[at] = `The ${what} “${e.name}” is no longer in use: choose another one.`;
  else return e.id;
  return null;
}

/** Which ticks a contact may carry: true = a customer's (Invoice & DC, Outstanding & Ledger), 'vendor' = a vendor's
 * (Purchase orders, Payments & ledger), false = none. */
export type Purposes = boolean | 'vendor';

export interface ContactInput {
  name?: string | null;
  designationId?: number | null;
  mobile?: string | null;
  /** Ticked unless sent as false: the WhatsApp number is the mobile (owner, 25 Oct 2026). */
  whatsappSameAsMobile?: boolean | null;
  whatsapp?: string | null;
  email?: string | null;
  /** Step 2r1 (customers only): this person gets invoices and delivery challans … */
  forInvoice?: boolean | null;
  /** … and/or the outstanding reminders and the ledger. A person may have both, one or neither. */
  forOutstanding?: boolean | null;
  /** Step 2r1 (vendors only, owner 13 Nov 2026): purchase orders go to this person … */
  forPurchaseOrders?: boolean | null;
  /** … and/or payment advice and the ledger. */
  forPayments?: boolean | null;
  /** An existing contact changed on the edit form. */
  id?: number | null;
}
export interface Contact {
  name: string;
  designationId: number | null;
  mobile: string | null;
  whatsapp: string | null;
  email: string | null;
  forInvoice: boolean;
  forOutstanding: boolean;
  forPurchaseOrders: boolean;
  forPayments: boolean;
  id: number | null;
}

/** The two purposes a customer's contact may have (step 2r1), as the screens and the import name them. */
export const PURPOSE_WORDS = { forInvoice: 'Invoice & DC', forOutstanding: 'Outstanding & Ledger' } as const;
/** The two purposes a vendor's contact may have (owner, 13 Nov 2026). */
export const VENDOR_PURPOSE_WORDS = { forPurchaseOrders: 'Purchase orders', forPayments: 'Payments & ledger' } as const;

export function contactIsBlank(c: ContactInput | null | undefined): boolean {
  return !clean(c?.name) && !clean(c?.mobile) && !clean(c?.whatsapp) && !clean(c?.email) && (c?.designationId === null || c?.designationId === undefined)
    && c?.forInvoice !== true && c?.forOutstanding !== true && c?.forPurchaseOrders !== true && c?.forPayments !== true && (c?.id === null || c?.id === undefined);
}

/** `international`: the contact of an overseas customer or vendor, whose numbers may be +country code (E.164). */
/**
 * `purposes`: a customer's contact may be ticked for Invoice & DC and for Outstanding & Ledger (step 2r1); a vendor's
 * contact has neither (the database refuses it too: contact_purposes_customer_only).
 */
export function checkContact(c: ContactInput | null | undefined, at: string, errors: FieldErrors, lookups: Lookups, international = false, purposes: Purposes = false): Contact | null {
  const name = clean(c?.name);
  const forInvoice = c?.forInvoice === true;
  const forOutstanding = c?.forOutstanding === true;
  const forPurchaseOrders = c?.forPurchaseOrders === true;
  const forPayments = c?.forPayments === true;
  if (purposes !== true && (forInvoice || forOutstanding)) {
    errors[`${at}.forInvoice`] = 'Only a customer’s contact is ticked for Invoice & DC or Outstanding & Ledger.';
    return null;
  }
  if (purposes !== 'vendor' && (forPurchaseOrders || forPayments)) {
    errors[`${at}.forPurchaseOrders`] = 'Only a vendor’s contact is ticked for Purchase orders or Payments & ledger.';
    return null;
  }
  const id = c?.id === null || c?.id === undefined ? null : isPartyId(c.id) ? c.id! : -1;
  if (id === -1) {
    errors[`${at}.name`] = 'This contact is not one of the record’s contacts: open the record again.';
    return null;
  }
  const mobile = c?.mobile ? normaliseMobile(clean(c.mobile)) : '';
  const same = c?.whatsappSameAsMobile !== false;
  const whatsapp = same ? mobile : c?.whatsapp ? normaliseMobile(clean(c.whatsapp)) : '';
  const email = clean(c?.email).toLowerCase();
  let ok = true;
  if (!name) {
    errors[`${at}.name`] = 'Enter the contact person’s name.';
    ok = false;
  }
  const before = Object.keys(errors).length;
  const keep = id !== null ? (lookups.savedDesignations?.get(id) ?? null) : null;
  const designationId = checkChoice(c?.designationId, 'contact_designation', `${at}.designationId`, errors, lookups, keep);
  if (Object.keys(errors).length > before) ok = false;
  const phoneProblem = (n: string, what: string): string | null => {
    if (MOBILE.test(n) || (international && INTERNATIONAL.test(n))) return null;
    if (international) return `A ${what} number has 10 digits (India), or + and the country code, for example +971501234567.`;
    if (n.startsWith('+')) return `A ${what} number with a country code is only for a contact of an overseas customer or vendor. In India it has 10 digits and starts with 6, 7, 8 or 9.`;
    return `A ${what} number has 10 digits and starts with 6, 7, 8 or 9.`;
  };
  const mobileProblem = mobile ? phoneProblem(mobile, 'mobile') : null;
  if (mobileProblem) {
    errors[`${at}.mobile`] = mobileProblem;
    ok = false;
  }
  const whatsappProblem = !same && whatsapp ? phoneProblem(whatsapp, 'WhatsApp') : null;
  if (whatsappProblem) {
    errors[`${at}.whatsapp`] = whatsappProblem;
    ok = false;
  }
  if (email && !EMAIL.test(email)) {
    errors[`${at}.email`] = 'This email address is not complete (it needs a name, @ and a domain).';
    ok = false;
  }
  if (!mobile && !whatsapp && !email) {
    errors[`${at}.mobile`] = 'Give a mobile number or an email for the contact.';
    ok = false;
  }
  return ok ? { name, designationId, mobile: mobile || null, whatsapp: whatsapp || null, email: email || null, forInvoice, forOutstanding, forPurchaseOrders, forPayments, id } : null;
}

// ---------- registration: GSTIN, unregistered + state, or overseas + country ----------

export interface Registration {
  unregistered: boolean;
  overseas: boolean;
  gstin: string | null;
  pan: string | null;
  stateCode: string;
  countryCode: string | null;
}

/**
 * Registered (GSTIN), Unregistered (state, and a PAN for vendors) or — customers only — Overseas: no GSTIN,
 * no PAN, a country other than India, GST state 96 (owner, 25 Oct 2026).
 */
export function checkRegistration(
  input: { unregistered?: boolean | null; overseas?: boolean | null; gstin?: string | null; stateCode?: string | null; pan?: string | null; countryCode?: string | null },
  errors: FieldErrors,
  ctx: RuleContext,
  allowPanWhenUnregistered: boolean,
  allowOverseas = false,
  noun: 'customer' | 'vendor' = 'customer',
): Registration | null {
  const unregistered = Boolean(input.unregistered);
  const overseas = allowOverseas && Boolean(input.overseas);
  const gstin = normaliseGstin(input.gstin);
  if (overseas) {
    const countryCode = clean(input.countryCode).toUpperCase();
    let ok = true;
    if (unregistered) {
      errors.unregistered = 'Choose one: Unregistered (in India) or Overseas.';
      ok = false;
    }
    if (gstin) {
      errors.gstin = `An overseas ${noun} has no GSTIN. Clear the GSTIN, or choose Registered.`;
      ok = false;
    }
    if (!ctx.lookups.countries.has(countryCode) || countryCode === 'IN') {
      errors.countryCode = `Choose the ${noun}’s country (not India).`;
      ok = false;
    }
    return ok ? { unregistered: false, overseas: true, gstin: null, pan: null, stateCode: FOREIGN_STATE, countryCode } : null;
  }
  if (unregistered) {
    const stateCode = clean(input.stateCode);
    const pan = allowPanWhenUnregistered ? clean(input.pan).toUpperCase() : '';
    let ok = true;
    if (gstin) {
      errors.gstin = 'An unregistered party has no GSTIN. Clear the GSTIN, or untick Unregistered.';
      ok = false;
    }
    if (!ctx.states.has(stateCode)) {
      errors.stateCode = 'Choose the state.';
      ok = false;
    }
    if (pan && !PAN.test(pan)) {
      errors.pan = 'A PAN has 10 characters: 5 letters, 4 digits, 1 letter (for example AAPCP9001K).';
      ok = false;
    }
    return ok ? { unregistered, overseas: false, gstin: null, pan: pan || null, stateCode, countryCode: null } : null;
  }
  if (!gstin) {
    errors.gstin = 'Enter the GSTIN, or tick Unregistered.';
    return null;
  }
  const problem = gstinProblem(gstin, ctx.states);
  if (problem) {
    errors.gstin = problem;
    return null;
  }
  return { unregistered, overseas: false, gstin, pan: gstin.slice(2, 12), stateCode: gstin.slice(0, 2), countryCode: null };
}

// ---------- credit terms (C04, C09, C10) ----------

export interface CreditInput {
  creditBasis?: string | null;
  creditDays?: number | string | null;
  creditLimit?: number | string | null;
  noLimit?: boolean | null;
}
export interface Credit {
  creditBasis: 'credit' | 'advance';
  creditDays: number | null;
  /** Exact decimal rupees, e.g. "300000.10" (never a float). */
  creditLimit: string | null;
  noLimit: boolean;
}

function numberOf(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const t = v.replace(/[,₹\s]/g, '').replace(/^rs\.?/i, '');
  if (t === '' || !/^-?\d+(\.\d+)?$/.test(t)) return Number.NaN;
  return Number(t);
}

export function checkCredit(c: CreditInput, at: string, errors: FieldErrors): Credit | null {
  const basis = c.creditBasis;
  let ok = true;
  if (basis !== 'credit' && basis !== 'advance') {
    errors[`${at}.creditBasis`] = 'Choose Credit or Advance.';
    return null;
  }
  const days = numberOf(c.creditDays);
  const limit = parseRupees(c.creditLimit);
  const noLimit = Boolean(c.noLimit);
  if (basis === 'credit') {
    if (days === null) {
      errors[`${at}.creditDays`] = 'Enter the credit days.';
      ok = false;
    } else if (!Number.isInteger(days) || days < 1 || days > 365) {
      errors[`${at}.creditDays`] = 'Credit days must be a whole number from 1 to 365.';
      ok = false;
    }
  } else if (days !== null && days !== 0) {
    errors[`${at}.creditDays`] = 'An Advance customer has no credit days.';
    ok = false;
  }
  if (limit !== null) {
    if (!limit.ok || limit.units <= 0n || limit.units > CREDIT_LIMIT_MAX) {
      errors[`${at}.creditLimit`] = !limit.ok && limit.reason === 'not-text'
        ? 'Send the credit limit as text, for example "300000.50": a number loses its decimals before it can be checked.'
        : !limit.ok && limit.reason === 'places'
          ? tooManyDecimals('Credit limit', String(c.creditLimit), RUPEE_PLACES)
          : /^\s*-/.test(String(c.creditLimit))
            ? 'Credit limit cannot be negative.'
            : 'The credit limit is an amount in rupees above 0, with at most 2 decimals, for example 300000 or 300000.50.';
      ok = false;
    } else if (noLimit) {
      errors[`${at}.creditLimit`] = 'Choose either a credit limit or “No limit”, not both.';
      ok = false;
    }
  }
  if (!ok) return null;
  return { creditBasis: basis, creditDays: basis === 'credit' ? days : null, creditLimit: noLimit || !limit ? null : (limit as { value: string }).value, noLimit };
}

// ---------- customers (C04–C06, C09–C13, C17; category, sales person and overseas: owner 25 Oct 2026) ----------

export interface PlantInput extends CreditInput {
  plantName?: string | null;
  billing?: AddressInput | null;
  deliverySameAsBilling?: boolean | null;
  delivery?: AddressInput | null;
  /** One contact (the import, older screens) … */
  contact?: ContactInput | null;
  /** … or as many as needed ("+ Add contact", step 2r1). */
  contacts?: ContactInput[] | null;
  /** More addresses besides the default billing and delivery ones ("+ Add address", step 2r1). */
  addresses?: ExtraAddressInput[] | null;
  tallyLedger?: string | null;
}
export interface ExtraAddressInput {
  kind?: string | null;
  address?: AddressInput | null;
}
export interface ExtraAddress {
  kind: 'billing' | 'delivery';
  address: Address;
}
export interface Plant extends Credit {
  plantName: string;
  billing: Address;
  delivery: Address;
  /** The first is the plant's main contact. */
  contacts: Contact[];
  extraAddresses: ExtraAddress[];
  tallyLedger: string | null;
}

/** Rows a form may add in one save (step 2r1): plenty for any real party, and a bound on the request. */
export const MAX_ROWS_PER_SAVE = 50;

/**
 * The contacts of a plant or a vendor: `contacts` when given (each "+ Add contact" row), else the one `contact`
 * (the import, older screens). Blank rows are left out. Errors are keyed by the row: plants.0.contacts.2.mobile.
 */
export function checkContacts(one: ContactInput | null | undefined, many: unknown, at: string, errors: FieldErrors, lookups: Lookups, international: boolean, purposes: Purposes): Contact[] | null {
  const pre = at ? `${at}.` : '';
  if (Array.isArray(many)) {
    if (many.length > MAX_ROWS_PER_SAVE) {
      errors[`${pre}contacts`] = `At most ${MAX_ROWS_PER_SAVE} contacts in one save.`;
      return null;
    }
    const out: Contact[] = [];
    let ok = true;
    many.forEach((c: ContactInput, j) => {
      if (contactIsBlank(c)) return;
      const checked = checkContact(c, `${pre}contacts.${j}`, errors, lookups, international, purposes);
      if (checked) out.push(checked);
      else ok = false;
    });
    return ok ? out : null;
  }
  if (contactIsBlank(one)) return [];
  const c = checkContact(one, `${pre}contact`, errors, lookups, international, purposes);
  return c ? [c] : null;
}

/** "+ Add address" rows of a plant: billing or delivery, each a full address (blank rows are left out). */
export function checkExtraAddresses(many: unknown, at: string, errors: FieldErrors, ctx: RuleContext, stateCode: string | null, abroad: string | null): ExtraAddress[] | null {
  if (!Array.isArray(many)) return [];
  if (many.length > MAX_ROWS_PER_SAVE) {
    errors[`${at}.addresses`] = `At most ${MAX_ROWS_PER_SAVE} addresses in one save.`;
    return null;
  }
  const out: ExtraAddress[] = [];
  let ok = true;
  many.forEach((x: ExtraAddressInput, j) => {
    if (addressIsBlank(x?.address)) return;
    const kind = x?.kind === 'billing' || x?.kind === 'delivery' ? x.kind : null;
    if (!kind) {
      errors[`${at}.addresses.${j}.kind`] = 'Choose whether this is a billing or a delivery address.';
      ok = false;
      return;
    }
    const a = checkAddress(x.address, `${at}.addresses.${j}.address`, errors, ctx, stateCode, abroad, kind === 'delivery');
    if (a) out.push({ kind, address: a });
    else ok = false;
  });
  return ok ? out : null;
}

export interface CustomerInput {
  legalName?: string | null;
  unregistered?: boolean | null;
  overseas?: boolean | null;
  gstin?: string | null;
  stateCode?: string | null;
  countryCode?: string | null;
  categoryId?: number | null;
  salesPersonId?: number | null;
  preferredTransporterId?: number | null;
  tallyLedger?: string | null;
  plants?: PlantInput[] | null;
}
export interface Customer extends Registration {
  legalName: string;
  categoryId: number | null;
  salesPersonId: number | null;
  preferredTransporterId: number | null;
  tallyLedger: string | null;
  plants: Plant[];
}

/** `abroad`: the overseas customer's country (its addresses are abroad), or null for a customer in India. */
export function checkPlant(p: PlantInput, at: string, errors: FieldErrors, ctx: RuleContext, stateCode: string | null, defaultName: string, abroad: string | null = null): Plant | null {
  const plantName = clean(p.plantName) || defaultName;
  if (!plantName) errors[`${at}.plantName`] = 'Enter the plant’s name heading, for example “Pune Precision Dies — Bhosari Plant”.';
  else if (plantName.length > 200) errors[`${at}.plantName`] = 'The plant name is too long (200 characters at most).';
  const credit = checkCredit(p, at, errors);
  const billing = checkAddress(p.billing, `${at}.billing`, errors, ctx, stateCode, abroad);
  const sameAsBilling = p.deliverySameAsBilling !== false && addressIsBlank(p.delivery);
  const delivery = sameAsBilling ? billing : checkAddress(p.delivery, `${at}.delivery`, errors, ctx, stateCode, abroad, true);
  const contacts = checkContacts(p.contact, p.contacts, at, errors, ctx.lookups, abroad !== null, true);
  const extraAddresses = checkExtraAddresses(p.addresses, at, errors, ctx, stateCode, abroad);
  const tallyLedger = clean(p.tallyLedger) || null;
  if (tallyLedger && tallyLedger.length > 200) errors[`${at}.tallyLedger`] = 'The Tally ledger name is too long (200 characters at most).';
  if (!plantName || plantName.length > 200 || !credit || !billing || !delivery || !contacts || !extraAddresses || (tallyLedger && tallyLedger.length > 200)) return null;
  return { plantName, ...credit, billing, delivery, contacts, extraAddresses, tallyLedger };
}

/** The sales person: an active ERP user (one who was chosen earlier may stay after leaving). */
export function checkSalesPerson(id: unknown, errors: FieldErrors, lookups: Lookups, keep: number | null = null): number | null {
  if (id === null || id === undefined || id === '') return null;
  const u = typeof id === 'number' ? lookups.users.get(id) : undefined;
  if (!u) errors.salesPersonId = 'Choose the sales person from the list of ERP users.';
  else if (!u.isActive && u.id !== keep) errors.salesPersonId = `${u.name} is no longer an active user: choose another sales person.`;
  else return u.id;
  return null;
}

export function checkCustomer(input: CustomerInput, ctx: RuleContext): { errors: FieldErrors; value: Customer | null } {
  const errors: FieldErrors = {};
  const legalName = clean(input.legalName);
  if (!legalName) errors.legalName = 'Enter the customer’s name.';
  else if (legalName.length > 200) errors.legalName = 'The name is too long (200 characters at most).';
  if (!isPartyId(input.preferredTransporterId)) errors.preferredTransporterId = 'Choose an active transporter.';
  const reg = checkRegistration(input, errors, ctx, false, true);
  const categoryId = checkChoice(input.categoryId, 'customer_category', 'categoryId', errors, ctx.lookups);
  const salesPersonId = checkSalesPerson(input.salesPersonId, errors, ctx.lookups);
  const tallyLedger = clean(input.tallyLedger) || null;
  if (tallyLedger && tallyLedger.length > 200) errors.tallyLedger = 'The Tally ledger name is too long (200 characters at most).';
  const plantsIn = Array.isArray(input.plants) ? input.plants : [];
  if (plantsIn.length === 0) errors.plants = 'Add at least one plant with its billing address.';
  if (plantsIn.length > MAX_PLANTS) errors.plants = `A customer has at most ${MAX_PLANTS} plants.`;
  const plants: Plant[] = [];
  const seen = new Map<string, number>();
  const abroad = input.overseas ? (reg?.countryCode ?? clean(input.countryCode).toUpperCase()) : null;
  plantsIn.forEach((p, i) => {
    const plant = checkPlant(p, `plants.${i}`, errors, ctx, reg?.stateCode ?? null, plantsIn.length === 1 ? legalName : '', abroad);
    if (plant) {
      const key = plant.plantName.toLowerCase();
      if (seen.has(key)) errors[`plants.${i}.plantName`] = `Two plants have the same name (plant ${seen.get(key)! + 1} and plant ${i + 1}).`;
      else seen.set(key, i);
      plants.push(plant);
    }
  });
  if (Object.keys(errors).length > 0 || !reg) return { errors, value: null };
  return {
    errors,
    value: { ...reg, legalName, categoryId, salesPersonId, preferredTransporterId: input.preferredTransporterId ?? null, tallyLedger, plants },
  };
}

// ---------- vendors (V03–V05, V07, V09–V11, T02; types, MSME and transporters: owner 25 Oct 2026) ----------

export interface VendorInput {
  legalName?: string | null;
  /** Ids of entries of the vendor-type list. */
  typeIds?: unknown[] | null;
  unregistered?: boolean | null;
  /** Overseas (import) vendor: no GSTIN, no PAN, a country (owner, 25 Oct 2026). */
  overseas?: boolean | null;
  countryCode?: string | null;
  gstin?: string | null;
  stateCode?: string | null;
  pan?: string | null;
  creditDays?: number | string | null;
  msmeUdyam?: string | null;
  msmeSize?: string | null;
  msmeActivity?: string | null;
  address?: AddressInput | null;
  contact?: ContactInput | null;
  /** As many contacts as needed ("+ Add contact", step 2r1). */
  contacts?: ContactInput[] | null;
  /** Bank accounts entered on the vendor form or imported (step 2r1): each waits for an Owner's approval (V08). */
  bankAccounts?: BankAccountInput[] | null;
  tallyLedger?: string | null;
}
export interface Vendor extends Registration {
  legalName: string;
  typeIds: number[];
  creditDays: number;
  msmeUdyam: string | null;
  msmeSize: 'micro' | 'small' | 'medium' | null;
  msmeActivity: 'manufacturing' | 'services' | 'trading' | null;
  address: Address | null;
  contacts: Contact[];
  bankAccounts: BankAccountEntry[];
  tallyLedger: string | null;
}

/** A record id as the screens send it: empty, or a whole number above 0 that the database can hold. */
export function isPartyId(v: unknown): v is number | null | undefined {
  return v === null || v === undefined || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0);
}

function validDate(s: string): boolean {
  if (!DATE.test(s) || s < '1900-01-01') return false; // the database has no year 0000; nothing here is older than 1900
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** One or more vendor types from the list; on an edit, a type the vendor already has may stay after it is deactivated. */
export function checkVendorTypes(raw: unknown, errors: FieldErrors, lookups: Lookups, keep: readonly number[] = []): number[] {
  const given = Array.isArray(raw) ? raw : [];
  const ids: number[] = [];
  for (const id of given) {
    const at = 'types';
    const before = Object.keys(errors).length;
    const ok = checkChoice(id, 'vendor_type', at, errors, lookups, typeof id === 'number' && keep.includes(id) ? id : null);
    if (Object.keys(errors).length > before) return [];
    if (ok !== null && !ids.includes(ok)) ids.push(ok);
  }
  if (ids.length === 0) errors.types = 'Tick at least one vendor type.';
  return ids;
}

/** MSME (V11, owner 25 Oct 2026): information only — Udyam number, size and activity. No payment-days rule. */
/** `opts.form`: on the vendor form the account number is typed twice; an imported row brings it once. */
export function checkVendor(input: VendorInput, ctx: RuleContext, keepTypeIds: readonly number[] = [], opts: { form?: boolean } = {}): { errors: FieldErrors; value: Vendor | null } {
  const errors: FieldErrors = {};
  const legalName = clean(input.legalName);
  if (!legalName) errors.legalName = 'Enter the vendor’s name.';
  else if (legalName.length > 200) errors.legalName = 'The name is too long (200 characters at most).';

  const typeIds = checkVendorTypes(input.typeIds, errors, ctx.lookups, keepTypeIds);
  const reg = checkRegistration(input, errors, ctx, true, true, 'vendor');
  const abroad = input.overseas ? (reg?.countryCode ?? clean(input.countryCode).toUpperCase()) : null;

  const daysRaw = input.creditDays === null || input.creditDays === undefined || input.creditDays === '' ? 0 : Number(input.creditDays);
  if (!Number.isInteger(daysRaw) || daysRaw < 0 || daysRaw > 365) errors.creditDays = 'Credit days must be a whole number from 0 to 365.';

  const udyam = clean(input.msmeUdyam).toUpperCase();
  const size = clean(input.msmeSize).toLowerCase();
  const activity = clean(input.msmeActivity).toLowerCase();
  const anyMsme = Boolean(udyam || size || activity);
  if (anyMsme) {
    if (!udyam || !size || !activity) errors.msmeUdyam = 'Udyam number, size and activity go together: fill all three, or leave all three empty.';
    if (udyam && !UDYAM.test(udyam)) errors.msmeUdyam = 'An Udyam number looks like UDYAM-MH-26-0000001.';
    if (size && !['micro', 'small', 'medium'].includes(size)) errors.msmeSize = 'MSME size is Micro, Small or Medium.';
    if (activity && !['manufacturing', 'services', 'trading'].includes(activity)) errors.msmeActivity = 'MSME activity is Manufacturing, Services or Trading.';
  }

  // A vendor's address is optional: in India, or abroad for an overseas vendor.
  const address = addressIsBlank(input.address) ? null : checkAddress(input.address, 'address', errors, ctx, reg?.stateCode ?? null, abroad);
  const contacts = checkContacts(input.contact, input.contacts, '', errors, ctx.lookups, abroad !== null, 'vendor');
  const bankAccounts = checkBankAccounts(input.bankAccounts, errors, opts);
  const tallyLedger = clean(input.tallyLedger) || null;
  if (tallyLedger && tallyLedger.length > 200) errors.tallyLedger = 'The Tally ledger name is too long (200 characters at most).';

  if (Object.keys(errors).length > 0 || !reg) return { errors, value: null };
  return {
    errors,
    value: {
      ...reg,
      legalName,
      typeIds,
      creditDays: daysRaw,
      msmeUdyam: udyam || null,
      msmeSize: (size || null) as Vendor['msmeSize'],
      msmeActivity: (activity || null) as Vendor['msmeActivity'],
      address,
      contacts: contacts ?? [],
      bankAccounts: bankAccounts ?? [],
      tallyLedger,
    },
  };
}

// ---------- bank accounts (V08), cheque copies, vehicles, freight contracts (T05, T06) ----------

export interface BankAccountValue {
  bankName: string;
  branch: string;
  accountName: string;
  accountNumber: string;
  ifsc: string;
}

/** Bank name and branch are typed (owner, 25 Oct 2026); the screen may suggest the bank from the IFSC's first 4 letters. */
export function checkBankAccount(input: { bankName?: string | null; branch?: string | null; accountName?: string | null; accountNumber?: string | null; ifsc?: string | null }): { errors: FieldErrors; value: BankAccountValue | null } {
  const errors: FieldErrors = {};
  const bankName = clean(input.bankName);
  const branch = clean(input.branch);
  const accountName = clean(input.accountName);
  const accountNumber = clean(input.accountNumber).replace(/\s/g, '');
  const ifsc = clean(input.ifsc).replace(/\s/g, '').toUpperCase();
  if (!bankName) errors.bankName = 'Enter the bank’s name, as on the cancelled cheque.';
  else if (bankName.length > 100) errors.bankName = 'The bank name is too long (100 characters at most).';
  if (!branch) errors.branch = 'Enter the branch, as on the cancelled cheque.';
  else if (branch.length > 100) errors.branch = 'The branch is too long (100 characters at most).';
  if (!accountName) errors.accountName = 'Enter the name on the account, as on the cancelled cheque.';
  if (!/^[0-9]{9,18}$/.test(accountNumber)) errors.accountNumber = 'An account number has 9 to 18 digits.';
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) errors.ifsc = 'An IFSC has 11 characters: 4 letters, a zero, then 6 letters or digits (for example HDFC0001234).';
  return Object.keys(errors).length ? { errors, value: null } : { errors, value: { bankName, branch, accountName, accountNumber, ifsc } };
}

/**
 * A bank account row of the vendor form or the import (step 2r1). A new account (no id) has every field and, on the
 * form, the account number typed twice; an existing account (id) is never edited — only made the default, or
 * replaced (replacesId) by a new account with the new number or IFSC, which waits for approval (V08).
 */
/** Owner, 13 Nov 2026 (V08): the words when a pending account is chosen as the default. */
export const PENDING_NOT_DEFAULT = 'An account waiting for an Owner’s approval cannot be the default for payments; it can become the default after approval (V08).';

export interface BankAccountInput {
  id?: number | null;
  replacesId?: number | null;
  bankName?: string | null;
  branch?: string | null;
  accountName?: string | null;
  accountNumber?: string | null;
  accountNumberConfirm?: string | null;
  ifsc?: string | null;
  isDefault?: boolean | null;
  document?: { fileName?: unknown; fileBase64?: unknown } | null;
}
export type BankAccountEntry =
  | { kind: 'existing'; id: number; isDefault: boolean }
  /** A new account is always pending, never the default (owner, 13 Nov 2026). */
  | { kind: 'new'; replacesId: number | null; value: BankAccountValue; isDefault: boolean; document: DocumentFile | null };

/** Cheque copies attached in one save of the vendor form (each at most 5 MB). */
export const MAX_COPIES_PER_SAVE = 3;

export function bankAccountIsBlank(b: BankAccountInput | null | undefined): boolean {
  return !b?.id && !b?.replacesId && !clean(b?.bankName) && !clean(b?.branch) && !clean(b?.accountName) && !clean(b?.accountNumber) && !clean(b?.ifsc) && !b?.document;
}

export function checkBankAccounts(raw: unknown, errors: FieldErrors, opts: { form?: boolean } = {}): BankAccountEntry[] | null {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.bankAccounts = 'The bank accounts could not be read: open the form again.';
    return null;
  }
  if (raw.length > MAX_ROWS_PER_SAVE) {
    errors.bankAccounts = `At most ${MAX_ROWS_PER_SAVE} bank accounts in one save.`;
    return null;
  }
  const out: BankAccountEntry[] = [];
  const seen = new Map<string, number>();
  let ok = true;
  let copies = 0;
  raw.forEach((b: BankAccountInput, j) => {
    if (bankAccountIsBlank(b)) return;
    const at = `bankAccounts.${j}`;
    const isDefault = b.isDefault === true;
    if (b.id !== null && b.id !== undefined) {
      if (!isPartyId(b.id)) {
        errors[`${at}.accountNumber`] = 'This account is not one of the vendor’s: open the form again.';
        ok = false;
        return;
      }
      out.push({ kind: 'existing', id: b.id, isDefault });
      return;
    }
    if (b.replacesId !== null && b.replacesId !== undefined && !isPartyId(b.replacesId)) {
      errors[`${at}.accountNumber`] = 'The account it replaces is not one of the vendor’s: open the form again.';
      ok = false;
      return;
    }
    const sub: FieldErrors = {};
    const { value, errors: checked } = checkBankAccount(b);
    for (const [k, m] of Object.entries(checked)) sub[`${at}.${k}`] = m;
    if (opts.form && value && clean(b.accountNumberConfirm).replace(/\s/g, '') !== value.accountNumber) {
      sub[`${at}.accountNumberConfirm`] = 'The account number typed again does not match: type it again, carefully.';
    }
    const doc = b.document ? checkDocument(b.document, `${at}.document`, sub) : null;
    if (doc) copies += 1;
    if (value) {
      const key = `${value.accountNumber}/${value.ifsc}`;
      if (seen.has(key)) sub[`${at}.accountNumber`] = `The same account is entered twice (bank account ${seen.get(key)! + 1} and ${j + 1}).`;
      else seen.set(key, j);
    }
    // Owner, 13 Nov 2026: a new account (or a replacement) waits for an Owner's approval and is never the default.
    if (isDefault) sub[`${at}.isDefault`] = PENDING_NOT_DEFAULT;
    Object.assign(errors, sub);
    if (!value || Object.keys(sub).length) {
      ok = false;
      return;
    }
    out.push({ kind: 'new', replacesId: b.replacesId ?? null, value, isDefault: false, document: doc });
  });
  if (copies > MAX_COPIES_PER_SAVE) {
    errors.bankAccounts = `Attach at most ${MAX_COPIES_PER_SAVE} cheque copies in one save; attach the others from the vendor’s page.`;
    ok = false;
  }
  if (out.filter((e) => e.isDefault).length > 1) {
    errors.bankAccounts = 'Mark only one bank account as the default.';
    ok = false;
  }
  return ok ? out : null;
}

/** The largest copy of a cheque or bank letter: 5 MB (the database checks it too). */
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

export interface DocumentFile {
  fileName: string;
  contentType: 'application/pdf' | 'image/jpeg' | 'image/png';
  content: Buffer;
}

/** What the file really is, read from its first bytes — never from its name. */
export function fileKind(b: Buffer): DocumentFile['contentType'] | null {
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}

/** A copy of the cancelled cheque or bank letter: PDF, JPG or PNG, at most 5 MB. */
export function checkDocument(input: { fileName?: unknown; fileBase64?: unknown } | null | undefined, at: string, errors: FieldErrors): DocumentFile | null {
  const fileName = clean(typeof input?.fileName === 'string' ? input.fileName : '').replace(/[\\/]/g, '_').slice(0, 255);
  const b64 = typeof input?.fileBase64 === 'string' ? input.fileBase64 : '';
  if (!fileName || !b64) {
    errors[at] = 'Choose the file of the cancelled cheque or bank letter.';
    return null;
  }
  if (!/^[A-Za-z0-9+/=\s]*$/.test(b64)) {
    errors[at] = 'The file did not arrive in one piece. Choose it again.';
    return null;
  }
  const content = Buffer.from(b64, 'base64');
  if (content.length === 0) {
    errors[at] = 'The file is empty.';
    return null;
  }
  if (content.length > MAX_DOCUMENT_BYTES) {
    errors[at] = 'The file is larger than 5 MB. Scan it again at a lower resolution, or save it as a smaller PDF.';
    return null;
  }
  const contentType = fileKind(content);
  if (!contentType) {
    errors[at] = 'Only a PDF, JPG or PNG file can be attached. This file is something else, whatever its name says.';
    return null;
  }
  return { fileName, contentType, content };
}

const VEHICLE = /^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/;

/** A transporter's vehicle: number in Indian format (MH04AB1234; Bharat series 22BH1234AB), and its type from the list (owner, 25 Oct 2026). */
export function checkVehicle(input: { vehicleNo?: string | null; vehicleTypeId?: unknown }, lookups: Lookups): { errors: FieldErrors; value: { vehicleNo: string; vehicleTypeId: number } | null } {
  const errors: FieldErrors = {};
  const vehicleNo = clean(input.vehicleNo).toUpperCase().replace(/[\s\-.]/g, '');
  if (!vehicleNo) errors.vehicleNo = 'Enter the vehicle number, for example MH04AB1234.';
  else if (!VEHICLE.test(vehicleNo)) errors.vehicleNo = 'A vehicle number looks like MH04AB1234 (state, district, series, 4 digits) or 22BH1234AB.';
  const vehicleTypeId = checkChoice(input.vehicleTypeId, 'vehicle_type', 'vehicleTypeId', errors, lookups);
  if (vehicleTypeId === null && !errors.vehicleTypeId) errors.vehicleTypeId = 'Choose the vehicle type, for example 407 tempo, truck or trailer.';
  return Object.keys(errors).length || vehicleTypeId === null ? { errors, value: null } : { errors, value: { vehicleNo, vehicleTypeId } };
}

export const RATE_BASES = ['per_kg', 'per_tonne', 'per_trip'] as const;

export interface FreightInput {
  fromCity?: string | null;
  toCity?: string | null;
  vehicleType?: string | null;
  rateBasis?: string | null;
  rate?: number | string | null;
  minimumCharge?: number | string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}
export interface Freight {
  fromCity: string;
  toCity: string;
  vehicleType: string;
  rateBasis: (typeof RATE_BASES)[number];
  /** Exact decimal rupees (never a float). */
  rate: string;
  minimumCharge: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export function checkFreight(input: FreightInput): { errors: FieldErrors; value: Freight | null } {
  const errors: FieldErrors = {};
  const fromCity = clean(input.fromCity);
  const toCity = clean(input.toCity);
  const vehicleType = clean(input.vehicleType) || 'any';
  const basis = clean(input.rateBasis);
  const rate = parseRupees(input.rate);
  const minimum = parseRupees(input.minimumCharge);
  const from = clean(input.effectiveFrom);
  const to = clean(input.effectiveTo);
  if (!fromCity) errors.fromCity = 'Enter where the route starts.';
  if (!toCity) errors.toCity = 'Enter where the route ends.';
  if (!(RATE_BASES as readonly string[]).includes(basis)) errors.rateBasis = 'Choose per kg, per tonne or per trip.';
  if (rate && !rate.ok && rate.reason === 'not-text') errors.rate = 'Send the rate as text, for example "2.50": a number loses its decimals before it can be checked.';
  else if (rate && !rate.ok && rate.reason === 'places') errors.rate = tooManyDecimals('Rate', String(input.rate), RUPEE_PLACES);
  else if (!rate || !rate.ok || rate.units <= 0n || rate.units > FREIGHT_MAX) errors.rate = 'Enter the rate in rupees, above 0, with at most 2 decimals.';
  if (minimum && !minimum.ok && minimum.reason === 'not-text') errors.minimumCharge = 'Send the minimum charge as text, for example "1500": a number loses its decimals before it can be checked.';
  else if (minimum && !minimum.ok && minimum.reason === 'places') errors.minimumCharge = tooManyDecimals('Minimum charge', String(input.minimumCharge), RUPEE_PLACES);
  else if (minimum && (!minimum.ok || minimum.units > FREIGHT_MAX)) errors.minimumCharge = 'The minimum charge is an amount in rupees with at most 2 decimals, or empty.';
  if (!validDate(from)) errors.effectiveFrom = 'Enter the date the rate starts.';
  if (to && !validDate(to)) errors.effectiveTo = 'Enter the last date of the rate, or leave it empty for “until changed”.';
  if (validDate(from) && to && validDate(to) && to < from) errors.effectiveTo = 'The last date cannot be before the start date.';
  if (Object.keys(errors).length) return { errors, value: null };
  return {
    errors,
    value: { fromCity, toCity, vehicleType, rateBasis: basis as Freight['rateBasis'], rate: (rate as { value: string }).value, minimumCharge: minimum && minimum.ok ? minimum.value : null, effectiveFrom: from, effectiveTo: to || null },
  };
}
