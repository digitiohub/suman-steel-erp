// The checks every customer and vendor goes through — the same for the
// screens and for the import (C16, V12). Pure functions: no database. The
// database-dependent checks (duplicates, links) are in customers.ts and
// vendors.ts. Every message is written for the person at the screen.

import { columnMaxUnits, parseRupees, RUPEE_PLACES, tooManyDecimals } from '../decimal.js';

export type FieldErrors = Record<string, string>;

/** Plant numbers run from 01 to 99 (customer_site.site_no, C06). */
export const MAX_PLANTS = 99;

export const VENDOR_TYPES = ['supplier', 'machining', 'grinding', 'heat_treatment', 'transporter', 'broker'] as const;
export type VendorType = (typeof VENDOR_TYPES)[number];
export const VENDOR_TYPE_LABELS: Record<VendorType, string> = {
  supplier: 'Supplier',
  machining: 'Machining',
  grinding: 'Grinding',
  heat_treatment: 'Heat treatment',
  transporter: 'Transporter',
  broker: 'Broker',
};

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

/** 10-digit Indian mobile, without +91, spaces or a leading 0. */
export function normaliseMobile(raw: string): string {
  let d = raw.replace(/[\s\-().]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

const MOBILE = /^[6-9][0-9]{9}$/;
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
}
export interface Address {
  line1: string;
  line2: string | null;
  city: string;
  stateCode: string;
  pincode: string;
}

export function checkAddress(a: AddressInput | null | undefined, at: string, errors: FieldErrors, states: ReadonlySet<string>, fallbackState: string | null): Address | null {
  const line1 = clean(a?.line1);
  const line2 = clean(a?.line2);
  const city = clean(a?.city);
  const pincode = clean(a?.pincode).replace(/\s/g, '');
  const stateCode = clean(a?.stateCode) || fallbackState || '';
  if (!line1) errors[`${at}.line1`] = 'Enter the address (building, street or plot).';
  if (!city) errors[`${at}.city`] = 'Enter the city.';
  if (!pincode) errors[`${at}.pincode`] = 'Enter the PIN code.';
  else if (!PIN.test(pincode)) errors[`${at}.pincode`] = 'A PIN code has 6 digits and does not start with 0.';
  if (!states.has(stateCode)) errors[`${at}.stateCode`] = 'Choose the state of this address.';
  if (!line1 || !city || !PIN.test(pincode) || !states.has(stateCode)) return null;
  return { line1, line2: line2 || null, city, stateCode, pincode };
}

export function addressIsBlank(a: AddressInput | null | undefined): boolean {
  return !clean(a?.line1) && !clean(a?.line2) && !clean(a?.city) && !clean(a?.pincode);
}

export interface ContactInput {
  name?: string | null;
  designation?: string | null;
  mobile?: string | null;
  whatsapp?: string | null;
  email?: string | null;
}
export interface Contact {
  name: string;
  designation: string | null;
  mobile: string | null;
  whatsapp: string | null;
  email: string | null;
}

export function contactIsBlank(c: ContactInput | null | undefined): boolean {
  return !clean(c?.name) && !clean(c?.mobile) && !clean(c?.whatsapp) && !clean(c?.email) && !clean(c?.designation);
}

export function checkContact(c: ContactInput | null | undefined, at: string, errors: FieldErrors): Contact | null {
  const name = clean(c?.name);
  const designation = clean(c?.designation) || null;
  const mobile = c?.mobile ? normaliseMobile(clean(c.mobile)) : '';
  const whatsapp = c?.whatsapp ? normaliseMobile(clean(c.whatsapp)) : '';
  const email = clean(c?.email).toLowerCase();
  let ok = true;
  if (!name) {
    errors[`${at}.name`] = 'Enter the contact person’s name.';
    ok = false;
  }
  if (mobile && !MOBILE.test(mobile)) {
    errors[`${at}.mobile`] = 'A mobile number has 10 digits and starts with 6, 7, 8 or 9.';
    ok = false;
  }
  if (whatsapp && !MOBILE.test(whatsapp)) {
    errors[`${at}.whatsapp`] = 'A WhatsApp number has 10 digits and starts with 6, 7, 8 or 9.';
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
  return ok ? { name, designation, mobile: mobile || null, whatsapp: whatsapp || null, email: email || null } : null;
}

// ---------- registration: GSTIN or unregistered + state ----------

export interface Registration {
  unregistered: boolean;
  gstin: string | null;
  pan: string | null;
  stateCode: string;
}

export function checkRegistration(
  input: { unregistered?: boolean | null; gstin?: string | null; stateCode?: string | null; pan?: string | null },
  errors: FieldErrors,
  states: ReadonlySet<string>,
  allowPanWhenUnregistered: boolean,
): Registration | null {
  const unregistered = Boolean(input.unregistered);
  const gstin = normaliseGstin(input.gstin);
  if (unregistered) {
    const stateCode = clean(input.stateCode);
    const pan = allowPanWhenUnregistered ? clean(input.pan).toUpperCase() : '';
    let ok = true;
    if (gstin) {
      errors.gstin = 'An unregistered party has no GSTIN. Clear the GSTIN, or untick Unregistered.';
      ok = false;
    }
    if (!states.has(stateCode)) {
      errors.stateCode = 'Choose the state.';
      ok = false;
    }
    if (pan && !PAN.test(pan)) {
      errors.pan = 'A PAN has 10 characters: 5 letters, 4 digits, 1 letter (for example AAPCP9001K).';
      ok = false;
    }
    return ok ? { unregistered, gstin: null, pan: pan || null, stateCode } : null;
  }
  if (!gstin) {
    errors.gstin = 'Enter the GSTIN, or tick Unregistered.';
    return null;
  }
  const problem = gstinProblem(gstin, states);
  if (problem) {
    errors.gstin = problem;
    return null;
  }
  return { unregistered, gstin, pan: gstin.slice(2, 12), stateCode: gstin.slice(0, 2) };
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

// ---------- customers (C04–C06, C09–C13, C17) ----------

export interface PlantInput extends CreditInput {
  plantName?: string | null;
  billing?: AddressInput | null;
  deliverySameAsBilling?: boolean | null;
  delivery?: AddressInput | null;
  contact?: ContactInput | null;
  tallyLedger?: string | null;
}
export interface Plant extends Credit {
  plantName: string;
  billing: Address;
  delivery: Address;
  contact: Contact | null;
  tallyLedger: string | null;
}

export interface CustomerInput {
  legalName?: string | null;
  unregistered?: boolean | null;
  gstin?: string | null;
  stateCode?: string | null;
  preferredTransporterId?: number | null;
  tallyLedger?: string | null;
  plants?: PlantInput[] | null;
}
export interface Customer extends Registration {
  legalName: string;
  preferredTransporterId: number | null;
  tallyLedger: string | null;
  plants: Plant[];
}

export function checkPlant(p: PlantInput, at: string, errors: FieldErrors, states: ReadonlySet<string>, stateCode: string | null, defaultName: string): Plant | null {
  const plantName = clean(p.plantName) || defaultName;
  if (!plantName) errors[`${at}.plantName`] = 'Enter the plant’s name heading, for example “Pune Precision Dies — Bhosari Plant”.';
  else if (plantName.length > 200) errors[`${at}.plantName`] = 'The plant name is too long (200 characters at most).';
  const credit = checkCredit(p, at, errors);
  const billing = checkAddress(p.billing, `${at}.billing`, errors, states, stateCode);
  const sameAsBilling = p.deliverySameAsBilling !== false && addressIsBlank(p.delivery);
  const delivery = sameAsBilling ? billing : checkAddress(p.delivery, `${at}.delivery`, errors, states, stateCode);
  const contact = contactIsBlank(p.contact) ? null : checkContact(p.contact, `${at}.contact`, errors);
  const contactOk = contactIsBlank(p.contact) || contact !== null;
  const tallyLedger = clean(p.tallyLedger) || null;
  if (tallyLedger && tallyLedger.length > 200) errors[`${at}.tallyLedger`] = 'The Tally ledger name is too long (200 characters at most).';
  if (!plantName || plantName.length > 200 || !credit || !billing || !delivery || !contactOk || (tallyLedger && tallyLedger.length > 200)) return null;
  return { plantName, ...credit, billing, delivery, contact, tallyLedger };
}

export function checkCustomer(input: CustomerInput, states: ReadonlySet<string>): { errors: FieldErrors; value: Customer | null } {
  const errors: FieldErrors = {};
  const legalName = clean(input.legalName);
  if (!legalName) errors.legalName = 'Enter the customer’s name.';
  else if (legalName.length > 200) errors.legalName = 'The name is too long (200 characters at most).';
  if (!isPartyId(input.preferredTransporterId)) errors.preferredTransporterId = 'Choose an active transporter.';
  const reg = checkRegistration(input, errors, states, false);
  const tallyLedger = clean(input.tallyLedger) || null;
  if (tallyLedger && tallyLedger.length > 200) errors.tallyLedger = 'The Tally ledger name is too long (200 characters at most).';
  const plantsIn = Array.isArray(input.plants) ? input.plants : [];
  if (plantsIn.length === 0) errors.plants = 'Add at least one plant with its billing address.';
  if (plantsIn.length > MAX_PLANTS) errors.plants = `A customer has at most ${MAX_PLANTS} plants.`;
  const plants: Plant[] = [];
  const seen = new Map<string, number>();
  plantsIn.forEach((p, i) => {
    const plant = checkPlant(p, `plants.${i}`, errors, states, reg?.stateCode ?? null, plantsIn.length === 1 ? legalName : '');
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
    value: { ...reg, legalName, preferredTransporterId: input.preferredTransporterId ?? null, tallyLedger, plants },
  };
}

// ---------- vendors (V03–V05, V07, V09–V11, T02, T03) ----------

export interface VendorInput {
  legalName?: string | null;
  types?: string[] | null;
  unregistered?: boolean | null;
  gstin?: string | null;
  stateCode?: string | null;
  pan?: string | null;
  creditDays?: number | string | null;
  msmeUdyam?: string | null;
  msmeSize?: string | null;
  msmeActivity?: string | null;
  msmeAgreedDays?: number | string | null;
  insuranceValidTo?: string | null;
  permitValidTo?: string | null;
  address?: AddressInput | null;
  contact?: ContactInput | null;
  tallyLedger?: string | null;
}
export interface Vendor extends Registration {
  legalName: string;
  types: VendorType[];
  creditDays: number;
  msmeUdyam: string | null;
  msmeSize: 'micro' | 'small' | 'medium' | null;
  msmeActivity: 'manufacturing' | 'services' | 'trading' | null;
  msmeAgreedDays: number | null;
  insuranceValidTo: string | null;
  permitValidTo: string | null;
  address: Address | null;
  contact: Contact | null;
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

/** MSME rule (V11): the 15/45-day payment rule applies to Micro and Small vendors in manufacturing or services. */
export function msmeProtected(size: string | null, activity: string | null): boolean {
  return (size === 'micro' || size === 'small') && (activity === 'manufacturing' || activity === 'services');
}

export function checkVendor(input: VendorInput, states: ReadonlySet<string>): { errors: FieldErrors; value: Vendor | null } {
  const errors: FieldErrors = {};
  const legalName = clean(input.legalName);
  if (!legalName) errors.legalName = 'Enter the vendor’s name.';
  else if (legalName.length > 200) errors.legalName = 'The name is too long (200 characters at most).';

  const types = [...new Set((Array.isArray(input.types) ? input.types : []).map((t) => clean(t).toLowerCase().replace(/[\s-]+/g, '_')))];
  const unknown = types.filter((t) => !(VENDOR_TYPES as readonly string[]).includes(t));
  if (types.length === 0) errors.types = 'Tick at least one type: supplier, machining, grinding, heat treatment, transporter or broker.';
  else if (unknown.length > 0) errors.types = `Unknown vendor type “${unknown.join(', ')}”. Use supplier, machining, grinding, heat treatment, transporter or broker.`;

  const reg = checkRegistration(input, errors, states, true);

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
  const agreedRaw = input.msmeAgreedDays === null || input.msmeAgreedDays === undefined || input.msmeAgreedDays === '' ? null : Number(input.msmeAgreedDays);
  if (agreedRaw !== null) {
    if (!anyMsme) errors.msmeAgreedDays = 'Agreed MSME payment days apply only to an MSME vendor.';
    else if (!Number.isInteger(agreedRaw) || agreedRaw < 1 || agreedRaw > 45) errors.msmeAgreedDays = 'The written agreement can allow 1 to 45 days, never more.';
  }

  const isTransporter = types.includes('transporter');
  const insurance = isTransporter ? clean(input.insuranceValidTo) : '';
  const permit = isTransporter ? clean(input.permitValidTo) : '';
  if (insurance && !validDate(insurance)) errors.insuranceValidTo = 'Enter the date as day, month and year.';
  if (permit && !validDate(permit)) errors.permitValidTo = 'Enter the date as day, month and year.';

  const address = addressIsBlank(input.address) ? null : checkAddress(input.address, 'address', errors, states, reg?.stateCode ?? null);
  const contact = contactIsBlank(input.contact) ? null : checkContact(input.contact, 'contact', errors);
  const tallyLedger = clean(input.tallyLedger) || null;
  if (tallyLedger && tallyLedger.length > 200) errors.tallyLedger = 'The Tally ledger name is too long (200 characters at most).';

  if (Object.keys(errors).length > 0 || !reg) return { errors, value: null };
  return {
    errors,
    value: {
      ...reg,
      legalName,
      types: types as VendorType[],
      creditDays: daysRaw,
      msmeUdyam: udyam || null,
      msmeSize: (size || null) as Vendor['msmeSize'],
      msmeActivity: (activity || null) as Vendor['msmeActivity'],
      msmeAgreedDays: agreedRaw,
      insuranceValidTo: insurance || null,
      permitValidTo: permit || null,
      address,
      contact,
      tallyLedger,
    },
  };
}

// ---------- bank accounts (V08) and freight contracts (T05, T06) ----------

export function checkBankAccount(input: { accountName?: string | null; accountNumber?: string | null; ifsc?: string | null }): { errors: FieldErrors; value: { accountName: string; accountNumber: string; ifsc: string } | null } {
  const errors: FieldErrors = {};
  const accountName = clean(input.accountName);
  const accountNumber = clean(input.accountNumber).replace(/\s/g, '');
  const ifsc = clean(input.ifsc).replace(/\s/g, '').toUpperCase();
  if (!accountName) errors.accountName = 'Enter the name on the account, as on the cancelled cheque.';
  if (!/^[0-9]{9,18}$/.test(accountNumber)) errors.accountNumber = 'An account number has 9 to 18 digits.';
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) errors.ifsc = 'An IFSC has 11 characters: 4 letters, a zero, then 6 letters or digits (for example HDFC0001234).';
  return Object.keys(errors).length ? { errors, value: null } : { errors, value: { accountName, accountNumber, ifsc } };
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
