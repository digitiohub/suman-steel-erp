// O10, O15 — the purchase order as the vendor sees it: a PDF, and the text to share on WhatsApp.
// Our logo, company name, GSTIN and state (step 2d); the vendor; the lines with HSN, rate
// basis, rate and value; GST; terms. Never printed (O15): a customer, a sales order or a requisition number.
// Amounts come from the database as exact decimal text and are only formatted here, on the text.

import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { BASIS_WORDS, DRAFT_RATE_WORDS, FREIGHT_WORDS, UNIT_WORDS, type DraftRateWording, type RateBasis, type Unit } from './lines.js';
import { notFound } from './lines.js';

/** "171360.40" → "Rs. 1,71,360.40", grouped the Indian way on the text itself. */
export function rupeeText(v: string | null): string {
  if (v === null || v === undefined) return '—';
  const neg = v.startsWith('-');
  const [whole = '0', paise = '00'] = v.replace('-', '').split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}Rs. ${rest ? `${rest},${last3}` : last3}.${paise.padEnd(2, '0').slice(0, 2)}`;
}
const trimmed = (s: string | null) => (s === null ? '' : s.includes('.') ? s.replace(/\.?0+$/, '') : s);
const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const day = (iso: string) => DATE.format(new Date(`${iso}T00:00:00Z`));

interface OrderForVendor {
  number: string | null;
  status: string;
  draftNumber: string | null;
  draftRateWording: DraftRateWording | null;
  poDate: string;
  revision: number;
  deliveryDate: string;
  paymentDays: number;
  freightTerms: string;
  mtcRequired: boolean;
  note: string | null;
  interState: boolean;
  /** Owner, 13 Nov 2026: an Unregistered supplier charges no GST. */
  noGst: boolean;
  company: string;
  companyGstin: string;
  companyState: string;
  vendor: string;
  vendorCode: string;
  vendorGstin: string | null;
  vendorState: string;
  vendorAddress: string | null;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  roundOff: string;
  grandTotal: string;
  lines: { lineNo: number; product: string; hsn: string; quantity: string; unit: Unit; lengthMm: string | null; weightKg: string | null; rateBasis: RateBasis | null; rate: string | null; gstRate: string | null; amount: string | null }[];
}

async function loadForVendor(db: Db, orderId: number): Promise<OrderForVendor> {
  const { rows } = await db.query<OrderForVendor>(
    `SELECT o.number, o.status, o.draft_number AS "draftNumber", o.draft_rate_wording AS "draftRateWording", to_char(o.po_date, 'YYYY-MM-DD') AS "poDate", o.revision, to_char(o.delivery_date, 'YYYY-MM-DD') AS "deliveryDate", o.payment_days AS "paymentDays",
            o.freight_terms AS "freightTerms", o.mtc_required AS "mtcRequired", o.note, o.inter_state AS "interState", o.no_gst AS "noGst",
            c.name AS company, c.gstin AS "companyGstin", cs.name AS "companyState",
            v.legal_name AS vendor, v.code AS "vendorCode", v.gstin AS "vendorGstin", vs.name AS "vendorState",
            (SELECT a.line1 || coalesce(', ' || a.line2, '') || ', ' || a.city || coalesce(' ' || a.pincode, '') FROM erp.address a
              WHERE a.vendor_id = v.id AND a.is_active ORDER BY a.kind = 'billing' DESC, a.is_default DESC, a.id LIMIT 1) AS "vendorAddress",
            t.taxable::text AS taxable, t.cgst::text AS cgst, t.sgst::text AS sgst, t.igst::text AS igst, t.round_off::text AS "roundOff", t.grand_total::text AS "grandTotal",
            (SELECT jsonb_agg(jsonb_build_object('lineNo', l.line_no, 'product', erp.product_label(l.product_id), 'hsn', h.code, 'quantity', l.quantity::text, 'unit', l.unit,
                                                 'lengthMm', trim_scale(l.length_mm)::text, 'weightKg', l.weight_kg::text, 'rateBasis', l.rate_basis, 'rate', l.rate::text,
                                                 'gstRate', trim_scale(l.gst_rate)::text, 'amount', l.amount::text) ORDER BY l.line_no)
               FROM erp.purchase_order_line_calc l JOIN erp.hsn_code h ON h.id = l.hsn_id WHERE l.po_id = o.id) AS lines
       FROM erp.purchase_order o JOIN erp.company c ON c.id = o.company_id JOIN erp.gst_state cs ON cs.code = c.state_code
       JOIN erp.vendor v ON v.id = o.vendor_id JOIN erp.gst_state vs ON vs.code = v.state_code
      CROSS JOIN LATERAL erp.po_totals(o.id) t WHERE o.id = $1`,
    [orderId],
  );
  if (!rows[0]) throw notFound('purchase order');
  if (rows[0].status === 'draft' && !rows[0].draftNumber) {
    throw new FlowError(409, 'This draft has not been sent yet: “Send draft to vendor” gives it its draft reference (DPO) first.');
  }
  return { ...rows[0], lines: rows[0].lines ?? [] };
}

/** Printed on the order and the WhatsApp text for an Unregistered supplier (owner, 13 Nov 2026). */
export const NO_GST_TEXT = 'Unregistered supplier — no GST charged';

/** A draft sent before its rates are final (owner, 12 Nov 2026): no PO number, no totals; "As negotiated" where a rate is missing. */
const isDraft = (o: OrderForVendor) => o.status === 'draft';
const missingRate = (o: OrderForVendor) => (o.draftRateWording ? DRAFT_RATE_WORDS[o.draftRateWording] : 'To be confirmed');

/**
 * The company's official logo (owner, 14 Nov 2026): the very file the screens show, web/public/brand/logo.png
 * (1000 × 1000 px, sharp at the 56 pt printed here). Read once, on the first PDF.
 */
export const LOGO_FILE = new URL('../../../web/public/brand/logo.png', import.meta.url);
let logo: Buffer | null = null;
const logoImage = () => (logo ??= readFileSync(LOGO_FILE));
/** The size of the logo on the order, in points (72 pt = 1 inch): about 2 cm. */
export const LOGO_PT = 56;

const title = (o: OrderForVendor) => (isDraft(o) ? `${o.draftNumber}` : `${o.number}${o.revision ? ` Rev ${o.revision}` : ''}`);

export async function purchaseOrderPdf(db: Db, orderId: number): Promise<{ buffer: Buffer; fileName: string }> {
  const o = await loadForVendor(db, orderId);
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Purchase order ${title(o)}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;

  // The logo at the top left (draft and confirmed order alike), the company beside it.
  const top = 36;
  doc.image(logoImage(), left, top, { fit: [LOGO_PT, LOGO_PT] });
  const beside = left + LOGO_PT + 12;
  doc.font('Helvetica-Bold').fontSize(16).text(o.company, beside, top + 8);
  doc.font('Helvetica').fontSize(9).text(`GSTIN ${o.companyGstin} · ${o.companyState}`, beside);
  doc.x = left;
  doc.y = Math.max(doc.y, top + LOGO_PT) + 6;
  doc.font('Helvetica-Bold').fontSize(13).text(isDraft(o) ? 'DRAFT PURCHASE ORDER — rate to be confirmed' : 'PURCHASE ORDER', { align: 'right' });
  doc.font('Helvetica').fontSize(9).text(`${title(o)} · ${day(o.poDate)}`, { align: 'right' });
  if (!isDraft(o) && o.draftNumber) doc.text(`Against draft ${o.draftNumber}`, { align: 'right' });
  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').fontSize(10).text('To');
  doc.font('Helvetica').fontSize(9).text(`${o.vendor} (${o.vendorCode})`);
  if (o.vendorAddress) doc.text(o.vendorAddress);
  doc.text(`${o.vendorGstin ? `GSTIN ${o.vendorGstin} · ` : ''}${o.vendorState}`);
  doc.moveDown(0.8);

  const cols = [
    { label: '#', w: 20 },
    { label: 'Product', w: 150 },
    { label: 'HSN', w: 42 },
    { label: 'Quantity', w: 70 },
    { label: 'Approx. kg', w: 58 },
    { label: 'Rate', w: 80 },
    { label: 'GST', w: 30 },
    { label: 'Value', w: width - 450 },
  ];
  const row = (cells: string[], bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const h = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: cols[i]!.w - 4 })));
    if (doc.y + h > doc.page.height - doc.page.margins.bottom - 40) doc.addPage();
    const y = doc.y;
    let x = left;
    cells.forEach((t, i) => {
      doc.text(t, x, y, { width: cols[i]!.w - 4, align: i >= 3 ? 'right' : 'left' });
      x += cols[i]!.w;
    });
    doc.y = y + h + 4;
  };
  row(cols.map((c) => c.label), true);
  for (const l of o.lines) {
    const q = `${trimmed(l.quantity)} ${UNIT_WORDS[l.unit]}${l.lengthMm && (l.unit === 'pcs' || l.unit === 'bar') ? ` × ${l.lengthMm} mm` : ''}`;
    const rate = l.rate ? `${rupeeText(l.rate)} ${l.rateBasis ? BASIS_WORDS[l.rateBasis].replace('₹ ', '') : ''}` : isDraft(o) ? missingRate(o) : '—';
    row([String(l.lineNo), l.product, l.hsn, q, l.weightKg ?? '—', rate, l.gstRate && !o.noGst ? `${l.gstRate}%` : '—', l.amount ? rupeeText(l.amount) : '—']);
  }
  doc.moveDown(0.5);
  if (o.noGst) {
    doc.font('Helvetica-Bold').fontSize(9).text(`${NO_GST_TEXT}.`, left);
    doc.moveDown(0.3);
  }
  if (isDraft(o)) {
    // A draft shows no totals: the rates are not final. The confirmed purchase order follows with its totals.
    doc.font('Helvetica-Bold').fontSize(9).text(`This is a draft. The rates will be confirmed in the purchase order that follows, with the totals${o.noGst ? '' : ' and GST'}.`, left);
  } else {
  const total = (label: string, v: string) => {
    doc.font(label === 'Total' ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
    const y = doc.y;
    doc.text(label, left + width - 230, y, { width: 120, align: 'right' });
    doc.text(rupeeText(v), left + width - 110, y, { width: 110, align: 'right' });
    doc.moveDown(0.2);
  };
  total(o.noGst ? 'Value' : 'Value before GST', o.taxable);
  if (o.noGst) {
    // No GST lines at all: the supplier is unregistered.
  } else if (o.interState) total('IGST', o.igst);
  else {
    total('CGST', o.cgst);
    total('SGST', o.sgst);
  }
  total('Round-off', o.roundOff);
  total('Total', o.grandTotal);
  }
  doc.moveDown(1);
  doc.font('Helvetica-Bold').fontSize(9).text('Terms', left);
  doc.font('Helvetica').fontSize(9);
  doc.text(`Delivery by ${day(o.deliveryDate)}.`);
  doc.text(`Payment ${o.paymentDays === 0 ? 'on delivery' : `within ${o.paymentDays} days of your invoice`}.`);
  doc.text(`Freight: ${FREIGHT_WORDS[o.freightTerms as 'paid']}.`);
  if (o.mtcRequired) doc.text('Please send the mill test certificate (MTC) with the material.');
  doc.text('Weights are approximate; the material is billed on the rate basis shown for each line.');
  if (o.note) doc.moveDown(0.3).text(o.note);
  doc.moveDown(1.5).text(`For ${o.company}`, { align: 'right' });
  doc.end();
  return { buffer: await done, fileName: `${(isDraft(o) ? o.draftNumber! : o.number!).replaceAll('/', '-')}${!isDraft(o) && o.revision ? `-rev${o.revision}` : ''}.pdf` };
}

/** The message to paste into WhatsApp for the vendor (O10). */
export async function whatsappText(db: Db, orderId: number): Promise<string> {
  const o = await loadForVendor(db, orderId);
  const lines = o.lines.map(
    (l) => `${l.lineNo}. ${l.product} — ${trimmed(l.quantity)} ${UNIT_WORDS[l.unit]}${l.rate ? ` at ${rupeeText(l.rate)} ${l.rateBasis ? BASIS_WORDS[l.rateBasis].replace('₹ ', '') : ''}` : isDraft(o) ? ` — rate: ${missingRate(o)}` : ''}`,
  );
  return [
    isDraft(o) ? `DRAFT purchase order ${title(o)} from ${o.company} (${day(o.poDate)}) — rate to be confirmed` : `Purchase order ${title(o)} from ${o.company} (${day(o.poDate)})${o.draftNumber ? `, against draft ${o.draftNumber}` : ''}`,
    `To: ${o.vendor}`,
    ...lines,
    ...(o.noGst ? [NO_GST_TEXT] : []),
    isDraft(o) ? `The confirmed purchase order with the rates${o.noGst ? '' : ', GST'} and total follows.` : o.noGst ? `Total: ${rupeeText(o.grandTotal)}` : `Total with GST: ${rupeeText(o.grandTotal)}`,
    `Delivery by ${day(o.deliveryDate)} · Freight ${FREIGHT_WORDS[o.freightTerms as 'paid']}${o.mtcRequired ? ' · MTC required' : ''}`,
    'The PDF of the order follows. Please confirm receipt.',
  ].join('\n');
}
