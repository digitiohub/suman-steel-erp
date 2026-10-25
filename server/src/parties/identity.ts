// Which records are "the same party", and which only look alike (owner, 24 Oct 2026).
//
//  - Registered parties: the GSTIN decides (C06, V04).
//  - Unregistered parties: the same party only when name + state + city (or PIN)
//    match. The same name and state in another city is another party, shown
//    with a "similar name" warning.
//  - Overseas parties (state 96) are compared the same way, with the country too:
//    "ABC Tools" in London (UK) and in London (Canada) are two parties (review, 25 Oct 2026).
//  - Names are compared without case, spaces, punctuation and the words Pvt,
//    Ltd, Private, Limited, LLP and M/s — the same rule as erp.name_key() in
//    006_parties_owner_changes.sql.

import type { Db } from '../db.js';

export function nameKey(n: string | null | undefined): string {
  return (n ?? '')
    .toLowerCase()
    .replaceAll('m/s', ' ')
    .replace(/\b(pvt|private|ltd|limited|llp)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

export interface PartyRef {
  id: number;
  code: string;
  legalName: string;
}

export interface SimilarParty extends PartyRef {
  stateName: string;
  status: string;
}

/** Records whose names look like this one: a warning, never a refusal. */
export async function similarParties(db: Db, kind: 'customer' | 'vendor', name: string, exceptId: number | null = null): Promise<SimilarParty[]> {
  if (nameKey(name).length < 3) return [];
  const table = kind === 'customer' ? 'erp.customer' : 'erp.vendor';
  const { rows } = await db.query<SimilarParty>(
    `SELECT p.id, p.code, p.legal_name AS "legalName", s.name AS "stateName", p.status
       FROM ${table} p JOIN erp.gst_state s ON s.code = p.state_code
      WHERE (erp.name_key(p.legal_name) = erp.name_key($1) OR erp.similarity(erp.name_key(p.legal_name), erp.name_key($1)) > 0.5)
        AND p.id IS DISTINCT FROM $2
      ORDER BY erp.name_key(p.legal_name) = erp.name_key($1) DESC, erp.similarity(erp.name_key(p.legal_name), erp.name_key($1)) DESC LIMIT 5`,
    [name, exceptId],
  );
  return rows;
}

/**
 * The unregistered or overseas party that is "the same" one: name + state + country + city or PIN.
 * For a vendor entered without an address, the same name + state + country without an address.
 * `countryCode` is null for a party in India.
 */
export async function sameUnregistered(
  db: Db,
  kind: 'customer' | 'vendor',
  name: string,
  stateCode: string,
  places: { city: string | null; pincode: string | null }[],
  exceptId: number | null = null,
  countryCode: string | null = null,
): Promise<PartyRef | null> {
  // Cities are lower-cased by the database (lower(btrim())), never in JavaScript, so this matches 009's guard.
  const cities = places.map((p) => (p.city ?? '').trim()).filter(Boolean);
  const pins = places.map((p) => (p.pincode ?? '').trim()).filter(Boolean);
  if (kind === 'customer') {
    const { rows } = await db.query<PartyRef>(
      `SELECT c.id, c.code, c.legal_name AS "legalName" FROM erp.customer c
        WHERE c.gstin IS NULL AND erp.name_key(c.legal_name) = erp.name_key($1) AND c.state_code = $2
          AND c.id IS DISTINCT FROM $5::bigint AND c.country_code IS NOT DISTINCT FROM $6::char(2)
          AND EXISTS (SELECT 1 FROM erp.customer_site s JOIN erp.address a ON a.customer_site_id = s.id
                       WHERE s.customer_id = c.id AND (lower(btrim(a.city)) IN (SELECT lower(btrim(x)) FROM unnest($3::text[]) AS x) OR a.pincode = ANY ($4)))
        ORDER BY c.id LIMIT 1`,
      [name, stateCode, cities, pins, exceptId, countryCode],
    );
    return rows[0] ?? null;
  }
  const { rows } = await db.query<PartyRef>(
    `SELECT v.id, v.code, v.legal_name AS "legalName" FROM erp.vendor v
      WHERE v.gstin IS NULL AND erp.name_key(v.legal_name) = erp.name_key($1) AND v.state_code = $2
        AND v.id IS DISTINCT FROM $5::bigint AND v.country_code IS NOT DISTINCT FROM $6::char(2)
        AND CASE WHEN cardinality($3::text[]) + cardinality($4::text[]) = 0
                 THEN NOT EXISTS (SELECT 1 FROM erp.address a WHERE a.vendor_id = v.id)
                 ELSE EXISTS (SELECT 1 FROM erp.address a WHERE a.vendor_id = v.id AND (lower(btrim(a.city)) IN (SELECT lower(btrim(x)) FROM unnest($3::text[]) AS x) OR a.pincode = ANY ($4))) END
      ORDER BY v.id LIMIT 1`,
    [name, stateCode, cities, pins, exceptId, countryCode],
  );
  return rows[0] ?? null;
}

/**
 * After any change to an unregistered party's name or addresses (a rename, a new plant, a new address),
 * run inside the same transaction: the party must not now be "the same party" as another one by the rule
 * above. The change is then refused and rolled back, so editing can never make two masters of one party.
 */
export async function unregisteredTwinAfterChange(db: Db, kind: 'customer' | 'vendor', id: number): Promise<PartyRef | null> {
  const self = await db.query<{ legal_name: string; state_code: string; gstin: string | null; country_code: string | null }>(
    `SELECT legal_name, state_code, gstin, country_code FROM erp.${kind} WHERE id = $1`,
    [id],
  );
  const me = self.rows[0];
  if (!me || me.gstin) return null;
  const places = await db.query<{ city: string | null; pincode: string | null }>(
    kind === 'customer'
      ? 'SELECT a.city, a.pincode FROM erp.address a JOIN erp.customer_site s ON s.id = a.customer_site_id WHERE s.customer_id = $1'
      : 'SELECT city, pincode FROM erp.address WHERE vendor_id = $1',
    [id],
  );
  return sameUnregistered(db, kind, me.legal_name, me.state_code, places.rows, id, me.country_code);
}

export function twinMessage(kind: 'customer' | 'vendor', twin: PartyRef): string {
  return `This would make it the same party as ${twin.code} ${twin.legalName}: an unregistered or overseas ${kind} with the same name, state and country in the same city or PIN. If they are one party, mark one “Replaced by” the other; otherwise check the name or the address.`;
}

export function similarNote(similar: SimilarParty[], kind: 'customer' | 'vendor'): string | null {
  if (similar.length === 0) return null;
  return `Similar name already in the ERP: ${similar.map((s) => `${s.legalName} (${s.code}, ${s.stateName})`).join(', ')}. Check it is not the same ${kind}.`;
}
