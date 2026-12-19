// What a vendor or broker is asked (owner, 28 Nov 2026): the same short text for WhatsApp and for the PDF. It is built
// only from RfqAsk, which has no customer, no rate of ours and no other vendor, so none of them can be in it.

import PDFDocument from 'pdfkit';
import { UNIT_WORDS, type Unit } from '../purchase/lines.js';

export interface RfqAsk { number: string; lines: { lineNo: number; grade: string; shape: string; size: string; length: string | null; quantity: string; unit: Unit; makeWanted: string | null; conditionWanted: string | null }[] }
const REPLY = 'Please reply with: rate and basis (per kg or per piece), make, condition, payment terms (days), brokerage %, delivery point, validity.';

export const rfqItem = (l: RfqAsk['lines'][number]): string =>
  [`Item ${l.lineNo}: Grade ${l.grade}`, `Size ${l.size}`, l.length ? `Length ${l.length}` : null, `Qty ${l.quantity} ${UNIT_WORDS[l.unit]}`, l.makeWanted ? `Make wanted ${l.makeWanted}` : null, l.conditionWanted ? `Condition ${l.conditionWanted}` : null].filter(Boolean).join(', ');

export function rfqMessage(a: RfqAsk): string {
  return ['SUMAN STEELS INDIA LLP', `Our enquiry ${a.number}`, '', ...a.lines.map(rfqItem), '', REPLY, ...(a.lines.length > 1 ? ['Please write "Item 1:", "Item 2:" before each rate.'] : [])].join('\n');
}

export function rfqPdf(a: RfqAsk): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Enquiry ${a.number}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const plain = (s: string) => s.replaceAll('Ø', 'Dia ').replaceAll('×', 'x').replaceAll('–', '-');
  const [company, title, , ...rest] = rfqMessage(a).split('\n');
  doc.font('Helvetica-Bold').fontSize(16).text(company!).fontSize(12).text(title!).moveDown().font('Helvetica').fontSize(10.5);
  for (const l of rest) doc.text(plain(l) || ' ', { paragraphGap: 4 });
  doc.end();
  return done;
}
