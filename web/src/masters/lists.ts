// The editable lists (owner, 25 Oct 2026), the countries and the sales people,
// read from the server for the pickers. The server checks every choice again.

import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

export type ListKey = 'customer_category' | 'contact_designation' | 'vendor_type' | 'vehicle_type' | 'enquiry_source' | 'lost_reason' | 'steel_condition';

export interface ListEntry {
  id: number;
  list: ListKey;
  name: string;
  uses: string[];
  systemKey: string | null;
  isActive: boolean;
  statusReason: string | null;
  usedBy: number;
}

export interface ListsReply {
  lists: { key: ListKey; title: string; one: string; entries: ListEntry[] }[];
  uses: { key: string; label: string }[];
}

export function useLists(): { data: ListsReply | null; reload: () => Promise<void> } {
  const [data, setData] = useState<ListsReply | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api<ListsReply>('GET', '/lists'));
    } catch {
      setData(null);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, reload };
}

/** The entries of one list that can be chosen: the active ones, plus one the record already has. */
export function choices(data: ListsReply | null, key: ListKey, keep: (number | null | undefined)[] = []): ListEntry[] {
  const entries = data?.lists.find((l) => l.key === key)?.entries ?? [];
  return entries.filter((e) => e.isActive || keep.includes(e.id));
}

export interface Country {
  code: string;
  name: string;
}

export function useCountries(): Country[] {
  const [countries, setCountries] = useState<Country[]>([]);
  useEffect(() => {
    api<{ countries: Country[] }>('GET', '/lists/countries')
      .then((r) => setCountries(r.countries))
      .catch(() => setCountries([]));
  }, []);
  return countries;
}

export function useSalesPeople(): { id: number; name: string }[] {
  const [people, setPeople] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    api<{ people: { id: number; name: string }[] }>('GET', '/lists/sales-people')
      .then((r) => setPeople(r.people))
      .catch(() => setPeople([]));
  }, []);
  return people;
}

/** "12" → 12; "" → null. Select boxes hold ids as text. */
export function idOrNull(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The bank's name from the first 4 letters of the IFSC, for the larger banks — a suggestion only, worked out
 * here without any outside service; the person checks it against the cheque and may type another name.
 */
const BANKS: Record<string, string> = {
  SBIN: 'State Bank of India', HDFC: 'HDFC Bank', ICIC: 'ICICI Bank', UTIB: 'Axis Bank', KKBK: 'Kotak Mahindra Bank',
  PUNB: 'Punjab National Bank', BARB: 'Bank of Baroda', CNRB: 'Canara Bank', UBIN: 'Union Bank of India', BKID: 'Bank of India',
  IOBA: 'Indian Overseas Bank', IDIB: 'Indian Bank', MAHB: 'Bank of Maharashtra', CBIN: 'Central Bank of India', UCBA: 'UCO Bank',
  PSIB: 'Punjab & Sind Bank', YESB: 'Yes Bank', INDB: 'IndusInd Bank', IDFB: 'IDFC FIRST Bank', FDRL: 'Federal Bank',
  SIBL: 'South Indian Bank', KVBL: 'Karur Vysya Bank', CIUB: 'City Union Bank', TMBL: 'Tamilnad Mercantile Bank', KARB: 'Karnataka Bank',
  RATN: 'RBL Bank', DCBL: 'DCB Bank', BDBL: 'Bandhan Bank', AUBL: 'AU Small Finance Bank', SVCB: 'SVC Co-operative Bank',
  SRCB: 'Saraswat Co-operative Bank', COSB: 'Cosmos Co-operative Bank', ABHY: 'Abhyudaya Co-operative Bank', TJSB: 'TJSB Sahakari Bank',
  NKGS: 'NKGSB Co-operative Bank', JAKA: 'Jammu & Kashmir Bank', DLXB: 'Dhanlaxmi Bank', HSBC: 'HSBC', SCBL: 'Standard Chartered Bank',
  CITI: 'Citibank', DBSS: 'DBS Bank India',
};

export function bankFromIfsc(ifsc: string): string | null {
  return BANKS[ifsc.trim().toUpperCase().slice(0, 4)] ?? null;
}
