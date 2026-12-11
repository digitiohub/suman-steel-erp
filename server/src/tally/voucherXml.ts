// Tally voucher XML for a posted purchase bill (Purchase voucher) or purchase debit note (Debit Note voucher).
// Exact money only: every amount is whole paise (BigInt), the voucher must balance to the paisa, and what cannot be built
// (a ledger not mapped) comes back as plain words — never a half-made voucher. [PENDING TL03: the tags are proven
// against a TEST copy of the real Tally company before anything goes Live.]

import type { Db } from '../db.js';
import { loadSalesVoucher } from './salesVoucher.js';
import { fromPaise, paise } from '../decimal.js';

export interface Entry {
  ledger: string;
  side: 'Dr' | 'Cr';
  paise: bigint;
  /** Bill-wise reference (TL10): "New Ref" for the party entry of a bill, "Agst Ref" for a debit note against it. */
  bill?: { name: string; type: 'New Ref' | 'Agst Ref' | 'Advance' | 'On Account' };
}
export interface VoucherData {
  type: 'Purchase' | 'Debit Note' | 'Sales' | 'Credit Note' | 'Receipt' | 'Payment' | 'Journal';
  number: string;
  date: string; // YYYY-MM-DD
  party: string;
  reference: string | null;
  referenceDate: string | null;
  narration: string;
  entries: Entry[];
}

/** Whole paise of an amount that may be negative (a round-off): the sign is kept, the digits counted on the text. */
export const signedPaise = (v: string): bigint => (v.startsWith('-') ? -paise(v.slice(1)) : paise(v));

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const tallyDate = (iso: string) => iso.replaceAll('-', '');

/** The Tally "import vouchers" request for one voucher, into the named Tally company. */
export function voucherXml(company: string, v: VoucherData): string {
  const dr = v.entries.filter((e) => e.side === 'Dr').reduce((a, e) => a + e.paise, 0n);
  const cr = v.entries.filter((e) => e.side === 'Cr').reduce((a, e) => a + e.paise, 0n);
  if (dr !== cr) throw new Error(`The voucher does not balance: debits ${fromPaise(dr)}, credits ${fromPaise(cr)}.`);
  const entries = v.entries
    .map((e) => {
      // Tally: a debit is "deemed positive" with a negative amount; a credit is the other way round.
      const amount = e.side === 'Dr' ? `-${fromPaise(e.paise)}` : fromPaise(e.paise);
      const bill = e.bill
        ? `<BILLALLOCATIONS.LIST><NAME>${esc(e.bill.name)}</NAME><BILLTYPE>${e.bill.type}</BILLTYPE><AMOUNT>${amount}</AMOUNT></BILLALLOCATIONS.LIST>`
        : '';
      return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${e.side === 'Dr' ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${amount}</AMOUNT>${bill}</ALLLEDGERENTRIES.LIST>`;
    })
    .join('');
  return (
    `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>` +
    `<STATICVARIABLES><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>` +
    `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${v.type}" ACTION="Create" OBJVIEW="Accounting Voucher View">` +
    `<DATE>${tallyDate(v.date)}</DATE><VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME><VOUCHERNUMBER>${esc(v.number)}</VOUCHERNUMBER>` +
    `<PARTYLEDGERNAME>${esc(v.party)}</PARTYLEDGERNAME>` +
    (v.reference ? `<REFERENCE>${esc(v.reference)}</REFERENCE>` : '') +
    (v.referenceDate ? `<REFERENCEDATE>${tallyDate(v.referenceDate)}</REFERENCEDATE>` : '') +
    `<NARRATION>${esc(v.narration)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>${entries}` +
    `</VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`
  );
}

export interface Maps {
  gst: { head: string; rate: string | null; name: string }[];
  rateWise: boolean;
  roundOff: string | null;
  purchase: string | null;
  purchaseReturn: string | null;
}

export async function loadMaps(db: Db, companyId: number): Promise<Maps> {
  const [gst, co, conn] = await Promise.all([
    db.query<{ head: string; rate: string | null; name: string }>(
      `SELECT m.tax_head AS head, m.gst_rate::text AS rate, l.name FROM erp.tax_ledger_map m JOIN erp.tally_ledger l ON l.id = m.ledger_id WHERE m.company_id = $1 AND m.confirmed_at IS NOT NULL`,
      [companyId],
    ),
    db.query<{ rate_wise: boolean; round_off: string | null }>(
      `SELECT c.gst_ledgers_rate_wise AS rate_wise, l.name AS round_off FROM erp.company c LEFT JOIN erp.tally_ledger l ON l.id = c.round_off_ledger_id WHERE c.id = $1`,
      [companyId],
    ),
    db.query<{ purchase: string | null; purchase_return: string | null }>(
      `SELECT p.name AS purchase, r.name AS purchase_return FROM erp.tally_connection t LEFT JOIN erp.tally_ledger p ON p.id = t.purchase_ledger_id LEFT JOIN erp.tally_ledger r ON r.id = t.purchase_return_ledger_id WHERE t.company_id = $1`,
      [companyId],
    ),
  ]);
  return { gst: gst.rows, rateWise: co.rows[0]?.rate_wise ?? false, roundOff: co.rows[0]?.round_off ?? null, purchase: conn.rows[0]?.purchase ?? null, purchaseReturn: conn.rows[0]?.purchase_return ?? null };
}

export const gstLedger = (m: Maps, head: string, rate: string): string | null =>
  m.gst.find((g) => g.head === head && (m.rateWise ? g.rate !== null && Number(g.rate) === Number(rate) : g.rate === null))?.name ?? null;

interface Group { kind: string; rate: string | null; taxable: string; cgst: string; sgst: string; igst: string }

/**
 * The voucher of one queued row, or the plain reasons it cannot be made yet. A bill debits the goods, the freight and
 * the GST it can claim (and the round-off) and credits the vendor; a debit note is the same turned round.
 */
export async function loadVoucher(db: Db, row: { company_id: number; source_type: string; source_id: number }): Promise<{ data: VoucherData } | { problems: string[] }> {
  if (['sales_invoice', 'sales_credit_note', 'receipt', 'vendor_payment', 'sales_invoice_cancel', 'receipt_cancel', 'money_writeoff'].includes(row.source_type)) return loadSalesVoucher(db, row);
  const problems: string[] = [];
  const isBill = row.source_type === 'purchase_bill';
  const head = isBill
    ? await db.query<{ number: string; date: string; inv_no: string; inv_date: string; inter: boolean; vendor_id: number; vendor: string; party_ledger: string | null; against: string | null; total: string; round_off: string }>(
        `SELECT b.number, b.bill_date::text AS date, b.vendor_invoice_no AS inv_no, b.invoice_date::text AS inv_date, b.inter_state AS inter, b.vendor_id::int AS vendor_id, v.legal_name AS vendor,
                (SELECT l.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger l ON l.id = vl.ledger_id WHERE vl.vendor_id = b.vendor_id AND vl.company_id = b.company_id) AS party_ledger,
                NULL::text AS against, t.grand_total::text AS total, t.round_off::text AS round_off
           FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id CROSS JOIN LATERAL erp.bill_totals(b.id) t WHERE b.id = $1`,
        [row.source_id],
      )
    : await db.query<{ number: string; date: string; inv_no: string; inv_date: string; inter: boolean; vendor_id: number; vendor: string; party_ledger: string | null; against: string | null; total: string; round_off: string }>(
        `SELECT n.number, n.dn_date::text AS date, NULL::text AS inv_no, NULL::text AS inv_date, n.inter_state AS inter, n.vendor_id::int AS vendor_id, v.legal_name AS vendor,
                (SELECT l.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger l ON l.id = vl.ledger_id WHERE vl.vendor_id = n.vendor_id AND vl.company_id = n.company_id) AS party_ledger,
                (SELECT b.number FROM erp.purchase_bill b WHERE b.id = n.bill_id) AS against, t.grand_total::text AS total, t.round_off::text AS round_off
           FROM erp.purchase_debit_note n JOIN erp.vendor v ON v.id = n.vendor_id CROSS JOIN LATERAL erp.debit_note_totals(n.id) t WHERE n.id = $1`,
        [row.source_id],
      );
  const h = head.rows[0];
  if (!h) return { problems: ['The document is not found.'] };
  const groups = await db.query<Group>(
    isBill
      ? `SELECT kind, gst_rate::text AS rate, coalesce(sum(amount), 0)::text AS taxable, coalesce(sum(cgst), 0)::text AS cgst, coalesce(sum(sgst), 0)::text AS sgst, coalesce(sum(igst), 0)::text AS igst
           FROM (SELECT 'goods' AS kind, gst_rate, amount, cgst, sgst, igst FROM erp.purchase_bill_line_calc WHERE bill_id = $1
                 UNION ALL SELECT 'charge', gst_rate, amount, cgst, sgst, igst FROM erp.purchase_bill_charge_calc WHERE bill_id = $1) x GROUP BY kind, gst_rate`
      : `SELECT CASE line_kind WHEN 'material' THEN 'goods' ELSE 'charge' END AS kind, gst_rate::text AS rate, coalesce(sum(amount), 0)::text AS taxable, coalesce(sum(cgst), 0)::text AS cgst,
                coalesce(sum(sgst), 0)::text AS sgst, coalesce(sum(igst), 0)::text AS igst FROM erp.purchase_debit_note_line_calc WHERE note_id = $1 GROUP BY line_kind, gst_rate`,
    [row.source_id],
  );
  const m = await loadMaps(db, row.company_id);
  if (!h.party_ledger) problems.push(`Link ${h.vendor} to its Tally ledger on the Vendor page (C14).`);
  const goodsLedger = isBill ? m.purchase : m.purchaseReturn;
  if (!goodsLedger) problems.push(`Choose the ${isBill ? 'Purchase' : 'Purchase return'} ledger in the Tally connection.`);
  const freight = m.gst.find((g) => g.head === 'FREIGHT_INWARD')?.name ?? null;
  const dr: Entry[] = [];
  const cr: Entry[] = [];
  const side = isBill ? dr : cr; // the vendor's side is the other one
  for (const g of groups.rows) {
    const taxable = paise(g.taxable);
    if (taxable !== 0n) {
      const ledger = g.kind === 'goods' ? goodsLedger : freight;
      if (!ledger) {
        if (g.kind === 'charge') problems.push('Map the Freight inward ledger (Tally ledgers › GST ledgers) for the charges on this document.');
      } else side.push({ ledger, side: isBill ? 'Dr' : 'Cr', paise: taxable });
    }
    const taxes: [string, string][] = h.inter ? [['IGST_INPUT', g.igst]] : [['CGST_INPUT', g.cgst], ['SGST_INPUT', g.sgst]];
    for (const [headName, amount] of taxes) {
      if (paise(amount) === 0n) continue;
      const ledger = g.rate === null ? null : gstLedger(m, headName, g.rate);
      if (!ledger) problems.push(`Map and confirm the ${headName.replace('_', ' ').toLowerCase()} ledger${m.rateWise ? ` for ${g.rate}%` : ''} (Tally ledgers › GST ledgers).`);
      else side.push({ ledger, side: isBill ? 'Dr' : 'Cr', paise: paise(amount) });
    }
  }
  const ro = signedPaise(h.round_off);
  if (ro !== 0n) {
    if (!m.roundOff) problems.push('Choose the round-off ledger in Company settings.');
    // The vendor's total is the goods and tax plus the round-off: a positive round-off is one more debit on a bill (and credit on a note).
    else (isBill ? (ro > 0n ? dr : cr) : ro > 0n ? cr : dr).push({ ledger: m.roundOff, side: isBill ? (ro > 0n ? 'Dr' : 'Cr') : ro > 0n ? 'Cr' : 'Dr', paise: ro > 0n ? ro : -ro });
  }
  if (problems.length > 0) return { problems: [...new Set(problems)] };
  const total = paise(h.total);
  const party: Entry = isBill
    ? { ledger: h.party_ledger!, side: 'Cr', paise: total, bill: { name: h.number, type: 'New Ref' } }
    : { ledger: h.party_ledger!, side: 'Dr', paise: total, ...(h.against ? { bill: { name: h.against, type: 'Agst Ref' as const } } : {}) };
  return {
    data: {
      type: isBill ? 'Purchase' : 'Debit Note',
      number: h.number,
      date: h.date,
      party: h.party_ledger!,
      reference: h.inv_no,
      referenceDate: h.inv_date,
      narration: isBill ? `Purchase bill ${h.number} of ${h.vendor}` : `Debit note ${h.number} to ${h.vendor}${h.against ? ` against ${h.against}` : ''}`,
      entries: [party, ...dr, ...cr],
    },
  };
}
