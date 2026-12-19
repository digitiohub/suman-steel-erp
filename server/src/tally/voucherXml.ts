// Tally voucher XML for a posted purchase bill (Purchase voucher) or purchase debit note (Debit Note voucher).
// Exact money only: every amount is whole paise (BigInt), the voucher must balance to the paisa, and what cannot be built
// (a ledger not mapped) comes back as plain words — never a half-made voucher. [PENDING TL03: the tags are proven
// against a TEST copy of the real Tally company before anything goes Live.]

import type { Db } from '../db.js';
import { loadSalesVoucher } from './salesVoucher.js';
import { fromPaise, paise, parseKg } from '../decimal.js';

export interface Entry {
  ledger: string;
  side: 'Dr' | 'Cr';
  paise: bigint;
  /** Bill-wise split (TL10): "New Ref" for the party entry of a bill, "Agst Ref" for what is settled against one. */
  bills?: Bill[];
  /** The GST details of a goods or charge entry (TL09). */
  gst?: { hsn: string; rate: string; inter: boolean };
  /** TL06: what moves in Tally's stock — the HSN stock item, its quantity and value. */
  stock?: { item: string; unit: string; quantity: string; paise: bigint }[];
}
export interface Bill { name: string; type: 'New Ref' | 'Agst Ref' | 'Advance' | 'On Account'; paise: bigint }
export interface VoucherData {
  type: 'Purchase' | 'Debit Note' | 'Sales' | 'Credit Note' | 'Receipt' | 'Payment' | 'Journal';
  number: string;
  date: string; // YYYY-MM-DD
  party: string;
  reference: string | null;
  referenceDate: string | null;
  narration: string;
  entries: Entry[];
  /** TL07, TL08: a changed document alters, and a cancelled one cancels, the voucher Tally already has under this number. */
  action?: 'Create' | 'Alter' | 'Cancel';
  /** TL09 */
  partyGstin?: string | null;
  placeOfSupply?: string | null;
}

/** Whole paise of an amount that may be negative (a round-off): the sign is kept, the digits counted on the text. */
export const signedPaise = (v: string): bigint => (v.startsWith('-') ? -paise(v.slice(1)) : paise(v));

/** Two quantities of 3 decimals added exactly. */
const addQuantity = (a: string, b: string): string => {
  const sum = [a, b].reduce((n, x) => { const d = parseKg(x); return n + (d?.ok ? d.units : 0n); }, 0n);
  return `${sum / 1000n}.${String(sum % 1000n).padStart(3, '0')}`;
};

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const tallyDate = (iso: string) => iso.replaceAll('-', '');

/** The Tally "import vouchers" request for one voucher, into the named Tally company. */
export function voucherXml(company: string, v: VoucherData): string {
  const action = v.action ?? 'Create';
  // Tally finds the voucher to alter or cancel by its date and number.
  const which = action === 'Create' ? '' : ` DATE="${tallyDate(v.date)}" TAGNAME="Voucher Number" TAGVALUE="${esc(v.number)}"`;
  const dr = v.entries.filter((e) => e.side === 'Dr').reduce((a, e) => a + e.paise, 0n);
  const cr = v.entries.filter((e) => e.side === 'Cr').reduce((a, e) => a + e.paise, 0n);
  if (dr !== cr) throw new Error(`The voucher does not balance: debits ${fromPaise(dr)}, credits ${fromPaise(cr)}.`);
  const entries = v.entries
    .map((e) => {
      // Tally: a debit is "deemed positive" with a negative amount; a credit is the other way round.
      const signed = (p: bigint) => (e.side === 'Dr' ? `-${fromPaise(p)}` : fromPaise(p));
      const yes = e.side === 'Dr' ? 'Yes' : 'No';
      const bills = (e.bills ?? []).map((b) => `<BILLALLOCATIONS.LIST><NAME>${esc(b.name)}</NAME><BILLTYPE>${b.type}</BILLTYPE><AMOUNT>${signed(b.paise)}</AMOUNT></BILLALLOCATIONS.LIST>`).join('');
      const rates = e.gst ? (e.gst.inter ? [['IGST', Number(e.gst.rate)]] : [['CGST', Number(e.gst.rate) / 2], ['SGST/UTGST', Number(e.gst.rate) / 2]]) : [];
      const gst = e.gst
        ? `<GSTHSNNAME>${esc(e.gst.hsn)}</GSTHSNNAME>` + rates.map(([head, rate]) => `<RATEDETAILS.LIST><GSTRATEDUTYHEAD>${head}</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${rate}</GSTRATE></RATEDETAILS.LIST>`).join('')
        : '';
      const stock = (e.stock ?? []).map((i) => `<INVENTORYALLOCATIONS.LIST><STOCKITEMNAME>${esc(i.item)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>${yes}</ISDEEMEDPOSITIVE><AMOUNT>${signed(i.paise)}</AMOUNT><ACTUALQTY>${i.quantity} ${esc(i.unit)}</ACTUALQTY><BILLEDQTY>${i.quantity} ${esc(i.unit)}</BILLEDQTY></INVENTORYALLOCATIONS.LIST>`).join('');
      return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${yes}</ISDEEMEDPOSITIVE><AMOUNT>${signed(e.paise)}</AMOUNT>${gst}${bills}${stock}</ALLLEDGERENTRIES.LIST>`;
    })
    .join('');
  return (
    `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>` +
    `<STATICVARIABLES><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>` +
    `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER${which} VCHTYPE="${v.type}" ACTION="${action}" OBJVIEW="Accounting Voucher View">` +
    `<DATE>${tallyDate(v.date)}</DATE><VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME><VOUCHERNUMBER>${esc(v.number)}</VOUCHERNUMBER>` +
    `<PARTYLEDGERNAME>${esc(v.party)}</PARTYLEDGERNAME>` +
    (v.partyGstin ? `<PARTYGSTIN>${esc(v.partyGstin)}</PARTYGSTIN>` : '') +
    (v.placeOfSupply ? `<PLACEOFSUPPLY>${esc(v.placeOfSupply)}</PLACEOFSUPPLY>` : '') +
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

/** One line of a document as Tally needs it: the stock item is the product's own link (P14), else the only item of its HSN. */
export interface Line { kind: 'goods' | 'charge'; hsn: string; rate: string; taxable: string; cgst: string; sgst: string; igst: string; stocked: boolean; label: string; item: string | null; unit: string | null; quantity: string | null }

/** SQL of the Tally stock item (TL06) for a line with product, HSN, kg and quantity; `stocked` says whether the document moves stock. */
export const stockItem = (company: string, product: string, hsn: string) =>
  `LEFT JOIN LATERAL (SELECT s.name, s.unit FROM erp.tally_stock_item s
      WHERE s.id = coalesce((SELECT stock_item_id FROM erp.product_tally_item WHERE company_id = ${company} AND product_id = ${product}),
                            (SELECT min(x.id) FROM erp.tally_stock_item x WHERE x.company_id = ${company} AND x.hsn_id = ${hsn} AND x.is_active HAVING count(*) = 1))) s ON true`;

/** The goods, charge and GST entries of a document, one goods entry for each HSN and rate (TL06, TL09). */
export function lineEntries(m: Maps, lines: Line[], o: { side: 'Dr' | 'Cr'; inter: boolean; goods: string | null; charge: string | null; tax: 'INPUT' | 'OUTPUT' }, problems: string[]): Entry[] {
  const goods = new Map<string, Entry>();
  const tax = new Map<string, Entry>();
  for (const l of lines) {
    const taxable = paise(l.taxable);
    const ledger = l.kind === 'goods' ? o.goods : o.charge;
    if (ledger && taxable !== 0n) {
      const key = `${ledger}|${l.hsn}|${l.rate}`;
      const e = goods.get(key) ?? { ledger, side: o.side, paise: 0n, gst: { hsn: l.hsn, rate: l.rate, inter: o.inter } };
      e.paise += taxable;
      if (l.stocked) {
        if (!l.item || !l.unit) problems.push(`Link ${l.label} to its Tally stock item on the Product page (P14).`);
        else if (!l.quantity) problems.push(`${l.label} has no ${l.unit} on the document, so Tally’s stock cannot be told.`);
        else {
          const same = (e.stock ??= []).find((i) => i.item === l.item);
          if (same) Object.assign(same, { paise: same.paise + taxable, quantity: addQuantity(same.quantity, l.quantity) });
          else e.stock.push({ item: l.item, unit: l.unit, quantity: l.quantity, paise: taxable });
        }
      }
      goods.set(key, e);
    }
    for (const [head, amount] of (o.inter ? [['IGST', l.igst]] : [['CGST', l.cgst], ['SGST', l.sgst]]) as [string, string][]) {
      if (paise(amount) === 0n) continue;
      const name = `${head}_${o.tax}`;
      const taxLedger = gstLedger(m, name, l.rate);
      if (!taxLedger) problems.push(`Map and confirm the ${name.replace('_', ' ').toLowerCase()} ledger${m.rateWise ? ` for ${l.rate}%` : ''} (Tally ledgers › GST ledgers).`);
      else {
        const e = tax.get(taxLedger) ?? { ledger: taxLedger, side: o.side, paise: 0n };
        e.paise += paise(amount);
        tax.set(taxLedger, e);
      }
    }
  }
  return [...goods.values(), ...tax.values()];
}

export interface Queued { company_id: number; source_type: string; source_id: number; change_no?: number; voucher_number?: string; voucher_date?: string }
interface Head { number: string; date: string; inv_no: string | null; inv_date: string | null; inter: boolean; vendor: string; gstin: string | null; pos: string; party_ledger: string | null; against: string | null; total: string; round_off: string }

const VENDOR = (vendor: string, company: string) => `v.legal_name AS vendor, v.gstin, (SELECT st.name FROM erp.company c JOIN erp.gst_state st ON st.code = c.state_code WHERE c.id = ${company}) AS pos,
  (SELECT l.name FROM erp.vendor_ledger vl JOIN erp.tally_ledger l ON l.id = vl.ledger_id WHERE vl.vendor_id = ${vendor} AND vl.company_id = ${company}) AS party_ledger`;

/**
 * The voucher of one queued row, or the plain reasons it cannot be made yet. A bill debits the goods, the freight and
 * the GST it can claim (and the round-off) and credits the vendor; a debit note is the same turned round.
 */
export async function loadVoucher(db: Db, row: Queued): Promise<{ data: VoucherData } | { problems: string[] }> {
  const built = row.source_type.startsWith('purchase_') || row.source_type.startsWith('transporter_') ? await loadPurchaseVoucher(db, row) : await loadSalesVoucher(db, row);
  if ('data' in built && (row.change_no ?? 0) > 0) built.data.action = 'Alter';   // TL07
  return built;
}

async function loadPurchaseVoucher(db: Db, row: Queued): Promise<{ data: VoucherData } | { problems: string[] }> {
  const problems: string[] = [];
  const kind = row.source_type as 'purchase_bill' | 'purchase_debit_note' | 'transporter_bill' | 'transporter_bill_cancel';
  const isBill = kind !== 'purchase_debit_note';
  const transporter = kind.startsWith('transporter_');
  const h = (await db.query<Head>(
    transporter
      ? `SELECT 'TB-' || b.id AS number, b.bill_date::text AS date, b.bill_no AS inv_no, b.bill_date::text AS inv_date, b.inter, ${VENDOR('b.transporter_id', 'b.company_id')}, NULL::text AS against,
                (b.amount + round(b.amount * b.gst_rate / 100, 2))::text AS total, '0.00' AS round_off
           FROM (SELECT t.*, v.state_code IS DISTINCT FROM c.state_code AS inter FROM erp.transporter_bill t JOIN erp.vendor v ON v.id = t.transporter_id JOIN erp.company c ON c.id = t.company_id) b
           JOIN erp.vendor v ON v.id = b.transporter_id WHERE b.id = $1`
      : isBill
        ? `SELECT b.number, b.bill_date::text AS date, b.vendor_invoice_no AS inv_no, b.invoice_date::text AS inv_date, b.inter_state AS inter, ${VENDOR('b.vendor_id', 'b.company_id')},
                  NULL::text AS against, t.grand_total::text AS total, t.round_off::text AS round_off
             FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id CROSS JOIN LATERAL erp.bill_totals(b.id) t WHERE b.id = $1`
        : `SELECT n.number, n.dn_date::text AS date, NULL::text AS inv_no, NULL::text AS inv_date, n.inter_state AS inter, ${VENDOR('n.vendor_id', 'n.company_id')},
                  (SELECT b.number FROM erp.purchase_bill b WHERE b.id = n.bill_id) AS against, t.grand_total::text AS total, t.round_off::text AS round_off
             FROM erp.purchase_debit_note n JOIN erp.vendor v ON v.id = n.vendor_id CROSS JOIN LATERAL erp.debit_note_totals(n.id) t WHERE n.id = $1`, [row.source_id])).rows[0];
  if (!h) return { problems: ['The document is not found.'] };
  const lines = (await db.query<Line>(
    transporter
      ? `SELECT 'charge' AS kind, coalesce((SELECT h.code FROM erp.charge ch JOIN erp.hsn_code h ON h.id = ch.sac_id WHERE ch.code = 'FRT'), '') AS hsn, t.gst_rate::text AS rate, t.amount::text AS taxable,
                CASE WHEN $2 THEN 0.00 ELSE round(t.amount * t.gst_rate / 200, 2) END::text AS cgst, CASE WHEN $2 THEN 0.00 ELSE g.gst - round(t.amount * t.gst_rate / 200, 2) END::text AS sgst,
                CASE WHEN $2 THEN g.gst ELSE 0.00 END::text AS igst, false AS stocked, 'Freight' AS label, NULL AS item, NULL AS unit, NULL AS quantity
           FROM erp.transporter_bill t CROSS JOIN LATERAL (SELECT round(t.amount * t.gst_rate / 100, 2) AS gst) g WHERE t.id = $1`
      : isBill
        ? `SELECT 'goods' AS kind, h.code AS hsn, l.gst_rate::text AS rate, l.amount::text AS taxable, l.cgst::text, l.sgst::text, l.igst::text, l.grn_line_id IS NOT NULL AS stocked, l.description AS label,
                  s.name AS item, s.unit, CASE WHEN s.unit = 'kg' THEN coalesce(l.weight_kg, CASE l.unit WHEN 'kg' THEN l.quantity END) ELSE l.quantity END::text AS quantity
             FROM erp.purchase_bill_line_calc l JOIN erp.hsn_code h ON h.id = l.hsn_id LEFT JOIN erp.grn_line gl ON gl.id = l.grn_line_id ${stockItem('$2', 'gl.product_id', 'l.hsn_id')} WHERE l.bill_id = $1
           UNION ALL
           SELECT 'charge', h.code, c.gst_rate::text, c.amount::text, c.cgst::text, c.sgst::text, c.igst::text, false, c.charge_name, NULL, NULL, NULL
             FROM erp.purchase_bill_charge_calc c JOIN erp.hsn_code h ON h.id = c.sac_id WHERE c.bill_id = $1`
        : `SELECT CASE l.line_kind WHEN 'material' THEN 'goods' ELSE 'charge' END AS kind, h.code AS hsn, l.gst_rate::text AS rate, l.amount::text AS taxable, l.cgst::text, l.sgst::text, l.igst::text,
                  l.line_kind = 'material' AND n.kind = 'return' AS stocked, l.description AS label, s.name AS item, s.unit,
                  CASE WHEN s.unit = 'kg' THEN coalesce(l.weight_kg, CASE l.unit WHEN 'kg' THEN l.quantity END) ELSE l.quantity END::text AS quantity
             FROM erp.purchase_debit_note_line_calc l JOIN erp.purchase_debit_note n ON n.id = l.note_id JOIN erp.hsn_code h ON h.id = l.hsn_id
             LEFT JOIN erp.purchase_bill_line bl ON bl.id = l.bill_line_id LEFT JOIN erp.grn_line gl ON gl.id = bl.grn_line_id ${stockItem('$2', 'gl.product_id', 'l.hsn_id')} WHERE l.note_id = $1`,
    [row.source_id, transporter ? h.inter : row.company_id])).rows;
  const m = await loadMaps(db, row.company_id);
  if (!h.party_ledger) problems.push(`Link ${h.vendor} to its Tally ledger on the Vendor page (C14).`);
  const goods = isBill ? m.purchase : m.purchaseReturn;
  if (!goods && !transporter) problems.push(`Choose the ${isBill ? 'Purchase' : 'Purchase return'} ledger in the Tally connection.`);
  const freight = m.gst.find((g) => g.head === 'FREIGHT_INWARD')?.name ?? null;
  if (!freight && lines.some((l) => l.kind === 'charge')) problems.push('Map the Freight inward ledger (Tally ledgers › GST ledgers) for the charges on this document.');
  const side = isBill ? 'Dr' : 'Cr'; // the vendor's side is the other one
  const entries = lineEntries(m, lines, { side, inter: h.inter, goods, charge: freight, tax: 'INPUT' }, problems);
  const ro = signedPaise(h.round_off);
  if (ro !== 0n) {
    if (!m.roundOff) problems.push('Choose the round-off ledger in Company settings.');
    // The vendor's total is the goods and tax plus the round-off: a positive round-off is one more debit on a bill (and credit on a note).
    else entries.push({ ledger: m.roundOff, side: ro > 0n === isBill ? 'Dr' : 'Cr', paise: ro > 0n ? ro : -ro });
  }
  if (problems.length > 0) return { problems: [...new Set(problems)] };
  const total = paise(h.total);
  const party: Entry = isBill
    ? { ledger: h.party_ledger!, side: 'Cr', paise: total, bills: [{ name: h.number, type: 'New Ref', paise: total }] }
    : { ledger: h.party_ledger!, side: 'Dr', paise: total, ...(h.against ? { bills: [{ name: h.against, type: 'Agst Ref' as const, paise: total }] } : {}) };
  return {
    data: {
      type: isBill ? 'Purchase' : 'Debit Note',
      number: h.number,
      date: h.date,
      party: h.party_ledger!,
      partyGstin: h.gstin,
      placeOfSupply: h.pos,
      reference: h.inv_no,
      referenceDate: h.inv_date,
      narration: transporter ? `Transporter bill ${h.inv_no} of ${h.vendor}` : isBill ? `Purchase bill ${h.number} of ${h.vendor}` : `Debit note ${h.number} to ${h.vendor}${h.against ? ` against ${h.against}` : ''}`,
      entries: [party, ...entries],
      ...(kind === 'transporter_bill_cancel' ? { action: 'Cancel' as const } : {}),
    },
  };
}
