// Tally vouchers for the sales and money side (TL02, TL07–TL10; Sales I24, K08; Money J01, J02): a posted sales invoice
// (Sales), a posted credit note (Credit Note), a receipt (Receipt) and a paid vendor payment (Payment). The same exact
// money as the purchase vouchers: whole paise, balanced to the paisa, and plain words for whatever is not mapped yet.

import type { Db } from '../db.js';
import { paise } from '../decimal.js';
import { lineEntries, loadMaps, signedPaise, stockItem, type Bill, type Entry, type Line, type Queued, type VoucherData } from './voucherXml.js';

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

/** J01, J02, TL10: the amount split over the invoices or bills it settles; what is left over stands under its own name. */
function split(total: bigint, against: { name: string; amount: string }[], rest: Omit<Bill, 'paise'>): Bill[] {
  const bills: Bill[] = against.map((a) => ({ name: a.name, type: 'Agst Ref', paise: paise(a.amount) }));
  const left = total - bills.reduce((n, b) => n + b.paise, 0n);
  return left > 0n ? [...bills, { ...rest, paise: left }] : bills;
}

export async function loadSalesVoucher(db: Db, row: Queued): Promise<{ data: VoucherData } | { problems: string[] }> {
  // TL08: a cancelled invoice or receipt is cancelled in Tally; a bounced cheque (M15) is turned round by a journal on its own day.
  if (row.source_type === 'sales_invoice_cancel' || row.source_type === 'receipt_cancel') {
    const first = await loadSalesVoucher(db, { ...row, source_type: row.source_type === 'sales_invoice_cancel' ? 'sales_invoice' : 'receipt' });
    if ('problems' in first) return first;
    const v = first.data;
    if (!row.voucher_number?.endsWith('-BOUNCED')) return { data: { ...v, action: 'Cancel' } };
    return { data: { ...v, type: 'Journal', number: row.voucher_number, date: row.voucher_date!, narration: `Cheque bounced: ${v.narration}`,
      entries: v.entries.map((e) => ({ ...e, side: e.side === 'Dr' ? 'Cr' : 'Dr' })) } };
  }
  const problems: string[] = [];
  const m = await loadMaps(db, row.company_id);
  const led = await loadLedgers(db, row.company_id);
  const need = (name: string | null, what: string) => (name ? name : (problems.push(what), ''));

  if (row.source_type === 'sales_invoice' || row.source_type === 'sales_credit_note') {
    const invoice = row.source_type === 'sales_invoice';
    const supply = `c.gstin, (SELECT st.name FROM erp.address a JOIN erp.gst_state st ON st.code = a.state_code WHERE a.id = coalesce(i.delivery_address_id, i.billing_address_id)) AS pos`;
    const h = (await db.query<{ number: string; date: string; inter: boolean; customer: string; gstin: string | null; pos: string | null; party: string | null; against: string | null; total: string; round_off: string }>(
      invoice
        ? `SELECT i.number, i.invoice_date::text AS date, i.inter_state AS inter, c.legal_name AS customer, ${supply}, ${CUSTOMER_LEDGER('c.id', 'i.customer_site_id')} AS party, NULL::text AS against,
                  t.grand_total::text AS total, t.round_off::text AS round_off
             FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL erp.invoice_totals(i.id) t WHERE i.id = $1`
        : `SELECT n.number, n.note_date::text AS date, i.inter_state AS inter, c.legal_name AS customer, ${supply}, ${CUSTOMER_LEDGER('c.id', 'i.customer_site_id')} AS party, i.number AS against,
                  t.grand_total::text AS total, t.round_off::text AS round_off
             FROM erp.sales_credit_note n JOIN erp.sales_invoice i ON i.id = n.invoice_id JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id
            CROSS JOIN LATERAL erp.credit_note_totals(n.id) t WHERE n.id = $1`, [row.source_id])).rows[0];
    if (!h) return { problems: ['The document is not found.'] };
    // TL06: an invoice takes its kg out of Tally's stock; a credit note puts them back only when the material came back (K07).
    const product = `LEFT JOIN erp.delivery_challan_line d ON d.id = il.challan_line_id LEFT JOIN erp.stock_piece sp ON sp.id = d.piece_id ${stockItem('$2', 'sp.product_id', 'il.hsn_id')}`;
    const lines = (await db.query<Line>(
      invoice
        ? `SELECT 'goods' AS kind, h.code AS hsn, l.gst_rate::text AS rate, l.amount::text AS taxable, l.cgst::text, l.sgst::text, l.igst::text, il.challan_line_id IS NOT NULL AS stocked, il.description AS label,
                  s.name AS item, s.unit, CASE WHEN s.unit = 'kg' THEN coalesce(il.weight_kg, il.challan_kg, CASE il.unit WHEN 'kg' THEN il.quantity END) ELSE il.quantity END::text AS quantity
             FROM erp.sales_invoice_line_calc l JOIN erp.sales_invoice_line il ON il.id = l.id JOIN erp.hsn_code h ON h.id = il.hsn_id ${product} WHERE il.invoice_id = $1
           UNION ALL
           SELECT 'charge', coalesce(h.code, ''), l.gst_rate::text, l.amount::text, l.cgst::text, l.sgst::text, l.igst::text, false, ch.name, NULL, NULL, NULL
             FROM erp.sales_invoice_charge_calc l JOIN erp.charge ch ON ch.id = l.charge_id LEFT JOIN erp.hsn_code h ON h.id = ch.sac_id WHERE l.invoice_id = $1`
        : `SELECT 'goods' AS kind, h.code AS hsn, l.gst_rate::text AS rate, l.amount::text AS taxable, l.cgst::text, l.sgst::text, l.igst::text, n.kind = 'return' AND il.challan_line_id IS NOT NULL AS stocked,
                  il.description AS label, s.name AS item, s.unit,
                  CASE WHEN s.unit <> 'kg' OR il.rate_basis = 'per_kg' THEN l.quantity ELSE round(coalesce(il.weight_kg, il.challan_kg) * l.quantity / il.quantity, 3) END::text AS quantity
             FROM erp.sales_credit_note_line_calc l JOIN erp.sales_credit_note n ON n.id = l.note_id JOIN erp.sales_invoice_line il ON il.id = l.invoice_line_id JOIN erp.hsn_code h ON h.id = il.hsn_id
             ${product} WHERE l.note_id = $1`, [row.source_id, row.company_id])).rows;
    const party = need(h.party, `Link ${h.customer} to its Tally ledger on the Customer page (C14).`);
    const goods = need(invoice ? led.sales : led.salesReturn ?? led.sales, `Choose the ${invoice ? 'Sales' : 'Sales return'} ledger in the Tally connection.`);
    const entries = lineEntries(m, lines, { side: invoice ? 'Cr' : 'Dr', inter: h.inter, goods, charge: goods, tax: 'OUTPUT' }, problems);
    const ro = signedPaise(h.round_off);
    if (ro !== 0n) {
      if (!m.roundOff) problems.push('Choose the round-off ledger in Company settings.');
      else entries.push({ ledger: m.roundOff, side: (ro > 0n) === invoice ? 'Cr' : 'Dr', paise: ro > 0n ? ro : -ro });
    }
    if (problems.length) return { problems: [...new Set(problems)] };
    const total = paise(h.total);
    const p: Entry = { ledger: party, side: invoice ? 'Dr' : 'Cr', paise: total, bills: [invoice ? { name: h.number, type: 'New Ref', paise: total } : { name: h.against!, type: 'Agst Ref', paise: total }] };
    return { data: { type: invoice ? 'Sales' : 'Credit Note', number: h.number, date: h.date, party, partyGstin: h.gstin, placeOfSupply: h.pos, reference: h.against, referenceDate: null,
      narration: invoice ? `Sales invoice ${h.number} to ${h.customer}` : `Credit note ${h.number} to ${h.customer} against invoice ${h.against}`, entries: [p, ...entries] } };
  }

  if (row.source_type === 'receipt') {
    const h = (await db.query<{ number: string; date: string; mode: string; amount: string; tds: string; customer: string; party: string | null; utr: string | null; cheque: string | null; gstin: string | null; against: { name: string; amount: string }[]; for_order: boolean }>(
      `SELECT r.number, r.receipt_date::text AS date, r.mode, r.amount::text AS amount, r.tds_amount::text AS tds, c.legal_name AS customer,
              ${CUSTOMER_LEDGER('c.id', 'NULL')} AS party, r.utr, r.cheque_no AS cheque,
              -- J01, TL10: every invoice it settles. What a bounce or a cancellation took back is what Tally was told.
              c.gstin, r.advance_order_id IS NOT NULL AS for_order, (SELECT coalesce(json_agg(json_build_object('name', x.number, 'amount', x.amount::text) ORDER BY x.number), '[]') FROM (SELECT i.number, sum(a.amount) AS amount
                 FROM erp.receipt_allocation a JOIN erp.sales_invoice i ON i.id = a.invoice_id WHERE a.receipt_id = r.id
                  AND (a.undone_at IS NULL OR (r.status <> 'posted' AND a.undo_reason = initcap(r.status) || ': ' || r.status_reason)) GROUP BY i.number) x) AS against
         FROM erp.receipt r JOIN erp.customer c ON c.id = r.customer_id WHERE r.id = $1`, [row.source_id])).rows[0];
    if (!h) return { problems: ['The receipt is not found.'] };
    const party = need(h.party, `Link ${h.customer} to its Tally ledger on the Customer page (C14).`);
    const money = need(h.mode === 'cash' ? led.cash : led.bank, `Choose the ${h.mode === 'cash' ? 'Cash' : 'Bank'} ledger in the Tally connection.`);
    const tds = paise(h.tds);
    const tdsLedger = tds > 0n ? need(led.tdsReceivable, 'Choose the TDS receivable ledger in the Tally connection.') : '';
    if (problems.length) return { problems: [...new Set(problems)] };
    const entries: Entry[] = [{ ledger: party, side: 'Cr', paise: paise(h.amount) + tds, bills: split(paise(h.amount) + tds, h.against, { name: h.number, type: h.for_order ? 'Advance' : 'On Account' }) },
      { ledger: money, side: 'Dr', paise: paise(h.amount) }];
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
      entries: [{ ledger: party, side: 'Cr', paise: paise(h.amount), bills: [{ name: h.invoice, type: 'Agst Ref', paise: paise(h.amount) }] }, { ledger, side: 'Dr', paise: paise(h.amount) }] } };
  }

  // vendor_payment
  const h = (await db.query<{ number: string; date: string; mode: string; amount: string; tds: string; vendor: string; party: string | null; utr: string | null; cheque: string | null; against: { name: string; amount: string }[]; advance: boolean }>(
    `SELECT p.number, p.payment_date::text AS date, p.mode, p.amount::text AS amount, p.tds_amount::text AS tds, v.legal_name AS vendor,
            (SELECT l.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger l ON l.id = vl.ledger_id WHERE vl.vendor_id = p.vendor_id AND vl.company_id = p.company_id) AS party, p.utr, p.cheque_no AS cheque,
            (SELECT coalesce(json_agg(json_build_object('name', coalesce(b.number, 'TB-' || a.transporter_bill_id), 'amount', a.amount::text) ORDER BY a.id), '[]')
               FROM erp.vendor_payment_allocation a LEFT JOIN erp.purchase_bill b ON b.id = a.bill_id WHERE a.payment_id = p.id) AS against, p.is_advance AS advance
       FROM erp.vendor_payment p JOIN erp.vendor v ON v.id = p.vendor_id WHERE p.id = $1`, [row.source_id])).rows[0];
  if (!h) return { problems: ['The payment is not found.'] };
  const party = need(h.party, `Link ${h.vendor} to its Tally ledger on the Vendor page (C14).`);
  const money = need(h.mode === 'cash' ? led.cash : led.bank, `Choose the ${h.mode === 'cash' ? 'Cash' : 'Bank'} ledger in the Tally connection.`);
  const tds = paise(h.tds);
  const tdsLedger = tds > 0n ? need(m.gst.find((g) => g.head === 'TDS_PAYABLE')?.name ?? null, 'Map the TDS payable ledger (Tally ledgers › GST ledgers).') : '';
  if (problems.length) return { problems: [...new Set(problems)] };
  const entries: Entry[] = [{ ledger: party, side: 'Dr', paise: paise(h.amount) + tds, bills: split(paise(h.amount) + tds, h.against, { name: h.number, type: 'Advance' }) },
    { ledger: money, side: 'Cr', paise: paise(h.amount) }];
  if (tds > 0n) entries.push({ ledger: tdsLedger, side: 'Cr', paise: tds });
  return { data: { type: 'Payment', number: h.number, date: h.date, party, reference: h.utr ?? h.cheque, referenceDate: null, narration: `Payment ${h.number} to ${h.vendor}${h.advance ? ' (advance)' : ''}`, entries } };
}
