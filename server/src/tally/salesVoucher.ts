// Tally vouchers for the sales and money side (TL02, TL07–TL10; Sales I24, K08; Money J01, J02): a posted sales invoice
// (Sales), a posted credit note (Credit Note), a receipt (Receipt) and a paid vendor payment (Payment). The same exact
// money as the purchase vouchers: whole paise, balanced to the paisa, and plain words for whatever is not mapped yet.

import type { Db } from '../db.js';
import { paise } from '../decimal.js';
import { gstLedger, loadMaps, signedPaise, type Entry, type VoucherData } from './voucherXml.js';

interface Ledgers { sales: string | null; salesReturn: string | null; bank: string | null; cash: string | null; tdsReceivable: string | null; writeoff: string | null }
async function loadLedgers(db: Db, companyId: number): Promise<Ledgers> {
  const r = await db.query<Ledgers>(
    `SELECT s.name AS sales, sr.name AS "salesReturn", b.name AS bank, c.name AS cash, t.name AS "tdsReceivable", w.name AS writeoff FROM erp.tally_connection x
       LEFT JOIN erp.tally_ledger s ON s.id = x.sales_ledger_id LEFT JOIN erp.tally_ledger sr ON sr.id = x.sales_return_ledger_id LEFT JOIN erp.tally_ledger b ON b.id = x.bank_ledger_id
       LEFT JOIN erp.tally_ledger c ON c.id = x.cash_ledger_id LEFT JOIN erp.tally_ledger t ON t.id = x.tds_receivable_ledger_id
       LEFT JOIN erp.tally_ledger w ON w.id = x.writeoff_ledger_id WHERE x.company_id = $1`, [companyId]);
  return r.rows[0] ?? { sales: null, salesReturn: null, bank: null, cash: null, tdsReceivable: null, writeoff: null };
}

const CUSTOMER_LEDGER = (customer: string, site: string) =>
  `(SELECT l.name FROM erp.customer_ledger cl JOIN erp.tally_ledger l ON l.id = cl.ledger_id WHERE cl.customer_id = ${customer} AND (cl.customer_site_id = ${site} OR cl.customer_site_id IS NULL)
     ORDER BY cl.customer_site_id IS NULL LIMIT 1)`;

export async function loadSalesVoucher(db: Db, row: { company_id: number; source_type: string; source_id: number }): Promise<{ data: VoucherData } | { problems: string[] }> {
  // I22, M: a cancelled invoice or a bounced / cancelled receipt goes to Tally as a journal that turns the first voucher round.
  if (row.source_type === 'sales_invoice_cancel' || row.source_type === 'receipt_cancel') {
    const first = await loadSalesVoucher(db, { ...row, source_type: row.source_type === 'sales_invoice_cancel' ? 'sales_invoice' : 'receipt' });
    if ('problems' in first) return first;
    const v = first.data;
    return { data: { ...v, type: 'Journal', number: `${v.number}-REV`, date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
      narration: `Reversal of ${v.narration.charAt(0).toLowerCase()}${v.narration.slice(1)}`, entries: v.entries.map((e) => ({ ...e, side: e.side === 'Dr' ? 'Cr' : 'Dr', ...(e.bill ? { bill: { name: e.bill.name, type: 'Agst Ref' as const } } : {}) })) } };
  }
  const problems: string[] = [];
  const m = await loadMaps(db, row.company_id);
  const led = await loadLedgers(db, row.company_id);
  const need = (name: string | null, what: string) => (name ? name : (problems.push(what), ''));

  if (row.source_type === 'sales_invoice' || row.source_type === 'sales_credit_note') {
    const invoice = row.source_type === 'sales_invoice';
    const h = (await db.query<{ number: string; date: string; inter: boolean; customer: string; party: string | null; against: string | null; total: string; round_off: string }>(
      invoice
        ? `SELECT i.number, i.invoice_date::text AS date, i.inter_state AS inter, c.legal_name AS customer, ${CUSTOMER_LEDGER('c.id', 'i.customer_site_id')} AS party, NULL::text AS against,
                  t.grand_total::text AS total, t.round_off::text AS round_off
             FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL erp.invoice_totals(i.id) t WHERE i.id = $1`
        : `SELECT n.number, n.note_date::text AS date, i.inter_state AS inter, c.legal_name AS customer, ${CUSTOMER_LEDGER('c.id', 'i.customer_site_id')} AS party, i.number AS against,
                  t.grand_total::text AS total, t.round_off::text AS round_off
             FROM erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id
            CROSS JOIN LATERAL erp.credit_note_totals(n.id) t WHERE n.id = $1`, [row.source_id])).rows[0];
    if (!h) return { problems: ['The document is not found.'] };
    const groups = (await db.query<{ rate: string | null; taxable: string; cgst: string; sgst: string; igst: string }>(
      invoice
        ? `SELECT gst_rate::text AS rate, sum(amount)::text AS taxable, sum(cgst)::text AS cgst, sum(sgst)::text AS sgst, sum(igst)::text AS igst
             FROM (SELECT gst_rate, amount, cgst, sgst, igst FROM erp.sales_invoice_line_calc WHERE invoice_id = $1 UNION ALL SELECT gst_rate, amount, cgst, sgst, igst FROM erp.sales_invoice_charge_calc WHERE invoice_id = $1) x GROUP BY gst_rate`
        : `SELECT gst_rate::text AS rate, sum(amount)::text AS taxable, sum(cgst)::text AS cgst, sum(sgst)::text AS sgst, sum(igst)::text AS igst FROM erp.sales_credit_note_line_calc WHERE note_id = $1 GROUP BY gst_rate`,
      [row.source_id])).rows;
    const party = need(h.party, `Link ${h.customer} to its Tally ledger on the Customer page (C14).`);
    const goods = need(invoice ? led.sales : led.salesReturn ?? led.sales, `Choose the ${invoice ? 'Sales' : 'Sales return'} ledger in the Tally connection.`);
    const side: 'Dr' | 'Cr' = invoice ? 'Cr' : 'Dr';
    const lines: Entry[] = [];
    for (const g of groups) {
      if (paise(g.taxable) !== 0n && goods) lines.push({ ledger: goods, side, paise: paise(g.taxable) });
      const taxes: [string, string][] = h.inter ? [['IGST_OUTPUT', g.igst]] : [['CGST_OUTPUT', g.cgst], ['SGST_OUTPUT', g.sgst]];
      for (const [head, amount] of taxes) {
        if (paise(amount) === 0n) continue;
        const ledger = g.rate === null ? null : gstLedger(m, head, g.rate);
        if (!ledger) problems.push(`Map and confirm the ${head.replace('_', ' ').toLowerCase()} ledger${m.rateWise ? ` for ${g.rate}%` : ''} (Tally ledgers › GST ledgers).`);
        else lines.push({ ledger, side, paise: paise(amount) });
      }
    }
    const ro = signedPaise(h.round_off);
    if (ro !== 0n) {
      if (!m.roundOff) problems.push('Choose the round-off ledger in Company settings.');
      else lines.push({ ledger: m.roundOff, side: (ro > 0n) === invoice ? 'Cr' : 'Dr', paise: ro > 0n ? ro : -ro });
    }
    if (problems.length) return { problems: [...new Set(problems)] };
    const p: Entry = invoice ? { ledger: party, side: 'Dr', paise: paise(h.total), bill: { name: h.number, type: 'New Ref' } } : { ledger: party, side: 'Cr', paise: paise(h.total), bill: { name: h.against!, type: 'Agst Ref' } };
    return { data: { type: invoice ? 'Sales' : 'Credit Note', number: h.number, date: h.date, party, reference: h.against, referenceDate: null,
      narration: invoice ? `Sales invoice ${h.number} to ${h.customer}` : `Credit note ${h.number} to ${h.customer} against invoice ${h.against}`, entries: [p, ...lines] } };
  }

  if (row.source_type === 'receipt') {
    const h = (await db.query<{ number: string; date: string; mode: string; amount: string; tds: string; customer: string; party: string | null; utr: string | null; cheque: string | null; invoice: string | null }>(
      `SELECT r.number, r.receipt_date::text AS date, r.mode, r.amount::text AS amount, r.tds_amount::text AS tds, c.legal_name AS customer,
              ${CUSTOMER_LEDGER('c.id', 'NULL')} AS party, r.utr, r.cheque_no AS cheque,
              (SELECT i.number FROM erp.receipt_allocation a JOIN erp.sales_invoice i ON i.id = a.invoice_id WHERE a.receipt_id = r.id AND a.undone_at IS NULL GROUP BY i.number HAVING count(*) > 0 ORDER BY min(a.id) LIMIT 1) AS invoice
         FROM erp.receipt r JOIN erp.customer c ON c.id = r.customer_id WHERE r.id = $1`, [row.source_id])).rows[0];
    if (!h) return { problems: ['The receipt is not found.'] };
    const party = need(h.party, `Link ${h.customer} to its Tally ledger on the Customer page (C14).`);
    const money = need(h.mode === 'cash' ? led.cash : led.bank, `Choose the ${h.mode === 'cash' ? 'Cash' : 'Bank'} ledger in the Tally connection.`);
    const tds = paise(h.tds);
    const tdsLedger = tds > 0n ? need(led.tdsReceivable, 'Choose the TDS receivable ledger in the Tally connection.') : '';
    if (problems.length) return { problems: [...new Set(problems)] };
    const entries: Entry[] = [{ ledger: party, side: 'Cr', paise: paise(h.amount) + tds, bill: h.invoice ? { name: h.invoice, type: 'Agst Ref' } : { name: h.number, type: 'On Account' } }, { ledger: money, side: 'Dr', paise: paise(h.amount) }];
    if (tds > 0n) entries.push({ ledger: tdsLedger, side: 'Dr', paise: tds });
    return { data: { type: 'Receipt', number: h.number, date: h.date, party, reference: h.utr ?? h.cheque, referenceDate: null, narration: `Receipt ${h.number} from ${h.customer}`, entries } };
  }

  // M12: a write-off journal — the customer is credited against the invoice, the write-off ledger debited.
  if (row.source_type === 'money_writeoff') {
    const h = (await db.query<{ amount: string; reason: string; invoice: string; customer: string; party: string | null }>(
      `SELECT w.amount::text AS amount, w.reason, i.number AS invoice, c.legal_name AS customer, ${CUSTOMER_LEDGER('c.id', 's.id')} AS party
         FROM erp.money_writeoff w JOIN erp.sales_invoice i ON i.id = w.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id WHERE w.id = $1`, [row.source_id])).rows[0];
    if (!h) return { problems: ['The write-off is not found.'] };
    const party = need(h.party, `Link ${h.customer} to its Tally ledger on the Customer page (C14).`);
    const ledger = need(led.writeoff, 'Choose the write-off ledger in the Tally connection.');
    if (problems.length) return { problems: [...new Set(problems)] };
    const v = (await db.query<{ number: string; date: string }>(`SELECT voucher_number AS number, voucher_date::text AS date FROM erp.tally_voucher WHERE source_type = 'money_writeoff' AND source_id = $1`, [row.source_id])).rows[0]!;
    return { data: { type: 'Journal', number: v.number, date: v.date, party, reference: h.invoice, referenceDate: null, narration: `Written off invoice ${h.invoice} of ${h.customer}: ${h.reason}`,
      entries: [{ ledger: party, side: 'Cr', paise: paise(h.amount), bill: { name: h.invoice, type: 'Agst Ref' } }, { ledger, side: 'Dr', paise: paise(h.amount) }] } };
  }

  // vendor_payment
  const h = (await db.query<{ number: string; date: string; mode: string; amount: string; tds: string; vendor: string; party: string | null; utr: string | null; cheque: string | null; bill: string | null; advance: boolean }>(
    `SELECT p.number, p.payment_date::text AS date, p.mode, p.amount::text AS amount, p.tds_amount::text AS tds, v.legal_name AS vendor,
            (SELECT l.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger l ON l.id = vl.ledger_id WHERE vl.vendor_id = p.vendor_id AND vl.company_id = p.company_id) AS party, p.utr, p.cheque_no AS cheque,
            (SELECT b.number FROM erp.vendor_payment_allocation a JOIN erp.purchase_bill b ON b.id = a.bill_id WHERE a.payment_id = p.id ORDER BY a.id LIMIT 1) AS bill, p.is_advance AS advance
       FROM erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id WHERE p.id = $1`, [row.source_id])).rows[0];
  if (!h) return { problems: ['The payment is not found.'] };
  const party = need(h.party, `Link ${h.vendor} to its Tally ledger on the Vendor page (C14).`);
  const money = need(h.mode === 'cash' ? led.cash : led.bank, `Choose the ${h.mode === 'cash' ? 'Cash' : 'Bank'} ledger in the Tally connection.`);
  const tds = paise(h.tds);
  const tdsLedger = tds > 0n ? need(m.gst.find((g) => g.head === 'TDS_PAYABLE')?.name ?? null, 'Map the TDS payable ledger (Tally ledgers › GST ledgers).') : '';
  if (problems.length) return { problems: [...new Set(problems)] };
  const entries: Entry[] = [{ ledger: party, side: 'Dr', paise: paise(h.amount) + tds, bill: h.bill ? { name: h.bill, type: 'Agst Ref' } : { name: h.number, type: 'Advance' } }, { ledger: money, side: 'Cr', paise: paise(h.amount) }];
  if (tds > 0n) entries.push({ ledger: tdsLedger, side: 'Cr', paise: tds });
  return { data: { type: 'Payment', number: h.number, date: h.date, party, reference: h.utr ?? h.cheque, referenceDate: null, narration: `Payment ${h.number} to ${h.vendor}${h.advance ? ' (advance)' : ''}`, entries } };
}
