// Shared bits of the tax and Tally screens (Phase 2b1): the fixed GST rates,
// rates in words, and the pickers' data (verified codes, ledgers a GST head or
// charge may use). Rates travel as text ("18"), never as numbers.

import { useEffect, useState } from 'react';
import { api } from '../api';

/** The fixed list of GST rates (G04), as the server returns them. */
export const GST_RATES = ['0.00', '0.10', '0.25', '1.50', '3.00', '5.00', '12.00', '18.00', '28.00', '40.00'];

/** "18.00" → "18%". */
export function rateLabel(rate: string | null | undefined): string {
  if (rate === null || rate === undefined) return '—';
  return `${rate.replace(/\.?0+$/, '')}%`;
}

/** "2025-09-22" → "22 Sep 2025" (the date as written, no time zone). */
export function dayText(iso: string | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`;
}

/** Today in India, as YYYY-MM-DD, for the date pickers. */
export function todayInIndia(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export interface CodeChoice {
  id: number;
  code: string;
  description: string;
  rateToday: string | null;
}

/** The verified, active HSN (goods) or SAC (services) codes a form may pick. */
export function useCodeChoices(kind: 'HSN' | 'SAC'): CodeChoice[] {
  const [codes, setCodes] = useState<CodeChoice[]>([]);
  useEffect(() => {
    api<{ codes: CodeChoice[] }>('GET', `/hsn-codes/choices?kind=${kind}`)
      .then((r) => setCodes(r.codes))
      .catch(() => setCodes([]));
  }, [kind]);
  return codes;
}

export interface LedgerChoice {
  id: number;
  name: string;
  group: string;
}

/** Tally ledgers a GST head, round-off or charge may use: every ledger that is not a customer's or vendor's (TL04). */
export function useLedgerChoices(): LedgerChoice[] {
  const [ledgers, setLedgers] = useState<LedgerChoice[]>([]);
  useEffect(() => {
    api<{ ledgers: LedgerChoice[] }>('GET', '/tally-ledgers/choices')
      .then((r) => setLedgers(r.ledgers))
      .catch(() => setLedgers([]));
  }, []);
  return ledgers;
}

export function ledgerOptions(ledgers: LedgerChoice[], empty = 'Not linked'): { value: string; label: string }[] {
  return [{ value: '', label: empty }, ...ledgers.map((l) => ({ value: String(l.id), label: `${l.name} — ${l.group}` }))];
}
