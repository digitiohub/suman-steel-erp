// Demo inputs for the customer, vendor and import tests. Invented names;
// GSTINs are built with a correct check digit; phones are 90000 0000x.

import { gstinCheckDigit } from '../src/parties/rules.js';

/** A valid demo GSTIN: state code + 10-character PAN + entity digit + Z + check digit. */
export function gstin(state: string, pan: string, entity = '1'): string {
  const first14 = `${state}${pan}${entity}Z`;
  return first14 + gstinCheckDigit(first14);
}

/** The same GSTIN with its last character changed, so the check digit is wrong. */
export function badCheckDigit(g: string): string {
  return g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A');
}

export function address(city = 'Pune', pincode = '411026') {
  return { line1: 'Plot T-21, MIDC Bhosari', line2: '', city, pincode };
}

export function plant(name: string, extra: Record<string, unknown> = {}) {
  return {
    plantName: name,
    creditBasis: 'credit',
    creditDays: 30,
    creditLimit: '300000',
    billing: address(),
    deliverySameAsBilling: true,
    contact: { name: 'DEMO Anil', mobile: '9000000001', email: 'anil@example.test' },
    ...extra,
  };
}

export function customerBody(name: string, g: string | null, plants: unknown[] = [plant(`${name} — Main`)], extra: Record<string, unknown> = {}) {
  return { legalName: name, unregistered: g === null, gstin: g, stateCode: g ? null : '27', plants, ...extra };
}

export function vendorBody(name: string, g: string | null, types: string[] = ['supplier'], extra: Record<string, unknown> = {}) {
  return {
    legalName: name,
    types,
    unregistered: g === null,
    gstin: g,
    stateCode: g ? null : '27',
    creditDays: 30,
    address: { line1: 'Survey 210, Changodar', city: 'Ahmedabad', pincode: '382213' },
    contact: { name: 'DEMO Sales Desk', mobile: '9000000007' },
    ...extra,
  };
}
