// The quotation as the customer sees it (Quotation_Module_Design; E09, E11, E13). It is built from
// erp.quotation_document, which holds no cost, margin, allowance working or internal note, so none can be printed.
// Amounts are exact decimal text from the database and are only formatted here, on the text.

import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import { UNIT_WORDS, VIA_WORDS } from '../purchase/lines.js';
import { LOGO_FILE, LOGO_PT, rupeeText } from '../purchase/pdf.js';
import type { QuoteLine, QuoteTotals } from './quotation.js';

export interface QuoteDocument {
  quotation: {
    id: number; number: string | null; revision: number; status: string; quoteDate: string; validUntil: string; interState: boolean | null; isExport: boolean; paymentTerms: string | null; deliveryTerms: string | null;
    freightTerms: string | null; otherTerms: string | null; printRoughSize: boolean; salesperson: string; sentAt: string | null; sentVia: keyof typeof VIA_WORDS | null; sentTo: string | null;
  };
  company: { name: string; gstin: string; state: string };
  party: { name: string; code: string | null; gstin: string | null; state: string | null; address: string | null; contact?: string | null };
  lines: QuoteLine[];
  totals: QuoteTotals;
}
export const quotationTitle = (q: { number: string | null; revision: number }) => (q.number ? `${q.number}${q.revision ? `-R${q.revision}` : ''}` : 'Draft');
const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const day = (iso: string) => DATE.format(new Date(`${iso}T00:00:00Z`));
const BASIS: Record<string, string> = { per_kg: 'per kg', per_piece: 'per piece', per_bar: 'per bar', per_metre: 'per metre' };
/** The PDF's built-in fonts have no "Ø": the sizes are written with a plain letter. */
const plain = (s: string) => s.replaceAll('Ø', 'Dia ').replaceAll('×', 'x').replaceAll('₹', 'Rs. ').replaceAll('–', '-').replaceAll('’', "'");
let logo: Buffer | null = null;

/** The quotation in a few lines for WhatsApp. Built from the customer's document, so it holds nothing internal. */
export function shareText(d: QuoteDocument): string {
  const q = d.quotation;
  const lines = d.lines.slice(0, 15).map((l) => {
    const makes = [{ make: l.make, rate: l.rate }, ...(l.options ?? [])].map((m) => `${m.make ? `${m.make} ` : ''}${rupeeText(m.rate).replace('Rs. ', '₹')} ${BASIS[l.rateBasis]}`).join(' / ');
    return `${l.lineNo}. ${l.grade} ${l.size} — ${l.quantity} ${UNIT_WORDS[l.unit]} — ${makes}${l.mgPerPiece ? ` + ${l.mgProcess} ${rupeeText(l.mgPerPiece).replace('Rs. ', '₹')} per piece` : ''}`;
  });
  if (d.lines.length > 15) lines.push(`… and ${d.lines.length - 15} more lines in the PDF.`);
  const terms = [['Payment', q.paymentTerms], ['Delivery', q.deliveryTerms], ['Freight', q.freightTerms]].filter(([, t]) => t).map(([k, t]) => `${k}: ${t}`);
  const total = `Total: ${rupeeText(d.totals.grandTotal).replace('Rs. ', '₹')}${q.isExport ? '' : ' including GST'}${d.lines.some((l) => l.options?.length) ? ' (with the first make of each line)' : ''}`;
  return [`${d.company.name}`, `Quotation ${quotationTitle(q)} · ${day(q.quoteDate)} · valid until ${day(q.validUntil)}`, '', ...lines, '', total, ...terms, 'The PDF is attached.'].join('\n');
}

export interface OrderDocument {
  order: { id: number; number: string | null; revision: number; status: string; orderDate: string; deliveryDate: string | null; poNo: string | null; poDate: string | null; verbalBy: string | null; freightTerms: string | null;
    paymentTerms: string | null; otherTerms: string | null; advancePct: string; interState: boolean | null; isExport: boolean; salesperson: string };
  company: QuoteDocument['company'];
  party: { name: string; code: string; gstin: string | null; state: string; plant: string | null; address: string | null; shipTo: string | null };
  lines: (QuoteLine & { id: number; pickedProductId: number | null; deliveryDate: string | null; product: string | null; dispatched: string })[];
  totals: QuoteTotals;
}
export const FREIGHT_OF_SALE: Record<string, string> = { paid: 'Paid', to_pay: 'To-Pay', ex_works: 'Ex-works', door: 'Door delivery' };
/** S11: what the customer gets once the order is confirmed: finish size, the rough size where there is machining, pieces, kg and the rate in figures. */
export function orderPdf(d: OrderDocument): Promise<Buffer> {
  const o = d.order;
  const refs = [
    o.poNo ? `Your PO ${o.poNo}${o.poDate ? ` of ${day(o.poDate)}` : ''}` : `Ordered by word by ${o.verbalBy}`,
    o.deliveryDate ? `Delivery ${day(o.deliveryDate)}` : null,
  ].filter((x): x is string => x !== null);
  const advance = o.advancePct === '0' ? null : `${o.advancePct} % advance before dispatch`;
  return quotationPdf({
    quotation: { id: o.id, number: o.number, revision: o.revision, status: o.status, quoteDate: o.orderDate, validUntil: o.orderDate, interState: o.interState, isExport: o.isExport, paymentTerms: [o.paymentTerms, advance].filter(Boolean).join('; ') || null,
      deliveryTerms: d.party.shipTo, freightTerms: o.freightTerms ? FREIGHT_OF_SALE[o.freightTerms]! : null, otherTerms: o.otherTerms, printRoughSize: true, salesperson: o.salesperson, sentAt: null, sentVia: null, sentTo: null },
    company: d.company, party: { ...d.party, contact: d.party.plant }, lines: d.lines, totals: d.totals,
  }, { title: 'ORDER CONFIRMATION', refs });
}

export function quotationPdf(d: QuoteDocument, print?: { title: string; refs: string[] }): Promise<Buffer> {
  const q = d.quotation;
  const isDraft = q.status === 'draft';
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `${print ? 'Order' : 'Quotation'} ${quotationTitle(q)}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const stamp = () => {
    if (!isDraft) return;
    const at = { x: doc.x, y: doc.y };
    doc.save().rotate(-45, { origin: [doc.page.width / 2, doc.page.height / 2] }).fillColor('#d0d0d0').opacity(0.45).font('Helvetica-Bold').fontSize(120)
      .text('DRAFT', 0, doc.page.height / 2 - 60, { width: doc.page.width, align: 'center', lineBreak: false }).restore().fillColor('black').opacity(1);
    doc.x = at.x;
    doc.y = at.y;
  };
  stamp();
  doc.on('pageAdded', stamp);

  const top = 36;
  doc.image((logo ??= readFileSync(LOGO_FILE)), left, top, { fit: [LOGO_PT, LOGO_PT] });
  const beside = left + LOGO_PT + 12;
  doc.font('Helvetica-Bold').fontSize(16).text(d.company.name, beside, top + 8);
  doc.font('Helvetica').fontSize(9).text(`GSTIN ${d.company.gstin} · ${d.company.state}`, beside);
  doc.x = left;
  doc.y = Math.max(doc.y, top + LOGO_PT) + 6;
  doc.font('Helvetica-Bold').fontSize(13).text(print?.title ?? 'QUOTATION', { align: 'right' });
  doc.font('Helvetica').fontSize(9).text(`${quotationTitle(q)} · ${day(q.quoteDate)}`, { align: 'right' });
  for (const r of print?.refs ?? [`Valid until ${day(q.validUntil)}`]) doc.text(plain(r), { align: 'right' });
  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').fontSize(10).text('To');
  doc.font('Helvetica').fontSize(9).text(plain(d.party.name));
  if (d.party.contact) doc.text(plain(d.party.contact));
  if (d.party.address) doc.text(plain(d.party.address));
  const ids = [d.party.gstin ? `GSTIN ${d.party.gstin}` : null, d.party.state].filter(Boolean).join(' · ');
  if (ids) doc.text(ids);
  doc.moveDown(0.8);

  const cols = [{ label: '#', w: 22 }, { label: 'Item', w: 205 }, { label: 'Quantity', w: 62 }, { label: 'Approx. kg', w: 62 }, { label: 'Rate', w: 92 }, { label: 'Amount', w: width - 443 }];
  const row = (cells: string[], bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
    const h = Math.max(...cells.map((t, i) => doc.heightOfString(t || ' ', { width: cols[i]!.w - 4 })));
    if (doc.y + h > doc.page.height - doc.page.margins.bottom - 30) doc.addPage();
    const y = doc.y;
    let x = left;
    cells.forEach((t, i) => {
      doc.text(t, x, y, { width: cols[i]!.w - 4, align: i >= 2 ? 'right' : 'left' });
      x += cols[i]!.w;
    });
    doc.x = left;
    doc.y = y + h + 4;
  };
  row(cols.map((c) => c.label), true);
  for (const l of d.lines) {
    const unit = UNIT_WORDS[l.unit];
    const item = [`${l.grade} ${l.size}`, q.printRoughSize && l.roughSize ? `Rough size ${l.roughSize}` : null, l.make ? `Make: ${l.make}` : null, l.note].filter(Boolean).join('\n');
    row([String(l.lineNo), plain(item), `${l.quantity} ${unit}`, l.weightKg ?? '-', l.rate ? `${rupeeText(l.rate)} ${BASIS[l.rateBasis]}` : '-', l.materialAmount ? rupeeText(l.materialAmount) : '-']);
    // E10: each make with its own rate and amount; the totals below count the first make only.
    for (const o of l.options ?? []) row(['', plain(`or make: ${o.make}`), '', '', `${rupeeText(o.rate)} ${BASIS[l.rateBasis]}`, rupeeText(o.amount)]);
    if (l.mg && l.mgAmount) row(['', plain(`+ ${l.mgProcess}`), `${l.quantity} ${unit}`, '', `${rupeeText(l.mgPerPiece)} per piece`, rupeeText(l.mgAmount)]);
    if (l.cutAmount) {
      const how = l.cutBasis === 'per_cut' ? [`${l.cutCount} cuts`, `${rupeeText(l.cutRate)} per cut`] : l.cutBasis === 'per_piece' ? [`${l.quantity} ${unit}`, `${rupeeText(l.cutRate)} per piece`] : ['', 'lump sum'];
      row(['', '+ Cutting', how[0]!, '', how[1]!, rupeeText(l.cutAmount)]);
    }
  }
  doc.moveDown(0.5);
  if (doc.y > doc.page.height - 260) doc.addPage();
  const total = (label: string, v: string, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
    const y = doc.y;
    doc.text(label, left + width - 250, y, { width: 130, align: 'right' });
    doc.text(rupeeText(v), left + width - 115, y, { width: 115, align: 'right' });
    doc.moveDown(0.2);
  };
  total('Sub-total', d.totals.subTotal);
  if (!q.isExport) total('GST', d.totals.gst); // E09: one figure, no HSN
  if (!/^-?0+(\.0+)?$/.test(d.totals.roundOff)) total('Round-off', d.totals.roundOff);
  total('Total', d.totals.grandTotal, true);
  doc.moveDown(1);
  // E11: only the terms chosen for this quotation.
  const terms = [['Payment', q.paymentTerms], ['Delivery', q.deliveryTerms], ['Freight', q.freightTerms], ['', q.otherTerms]].filter(([, t]) => t);
  if (terms.length) {
    doc.font('Helvetica-Bold').fontSize(9).text('Terms', left);
    doc.font('Helvetica').fontSize(9);
    for (const [label, t] of terms) doc.text(plain(label ? `${label}: ${t}` : t!), left, undefined, { width });
  }
  if (d.lines.some((l) => l.options?.length)) doc.font('Helvetica').fontSize(9).text('Where several makes are offered, the total counts the first make. Please tell us the make you choose.', left, undefined, { width });
  doc.font('Helvetica').fontSize(9).text('Weights are approximate.', left);
  doc.moveDown(1.5).text(`For ${d.company.name}`, { align: 'right' }).text(plain(q.salesperson), { align: 'right' });
  doc.end();
  return done;
}
