// Every document a customer gets, in one layout: quotation, order confirmation, challan, invoice, credit note, receipt
// and statement. Amounts come from the database as exact decimal text and are only formatted here.

import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import type { FastifyReply } from 'fastify';
import type { Db } from '../db.js';
import { LOGO_FILE, LOGO_PT } from '../purchase/pdf.js';

const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
export const pdfDay = (iso: string | null) => (iso ? DATE.format(new Date(`${iso}T00:00:00Z`)) : '—');

export interface PdfDocument {
  title: string;
  number: string;
  date: string | null;
  /** Printed across the page: a draft says so (E12, I23). */
  watermark?: string | null;
  party: string[];
  /** A second block, for example where the goods are delivered. */
  deliverTo?: string[];
  facts?: [string, string | null][];
  columns: { label: string; w: number; right?: boolean }[];
  rows: string[][];
  totals?: [string, string][];
  notes?: string[];
  /** One copy per name: "Original for Recipient" … (I23). */
  copies?: string[];
  sign?: boolean;
}

export async function documentPdf(db: Db, d: PdfDocument): Promise<Buffer> {
  const co = (await db.query<{ name: string; gstin: string; state: string }>(`SELECT c.name, c.gstin, s.name AS state FROM erp.company c JOIN erp.gst_state s ON s.code = c.state_code ORDER BY c.id LIMIT 1`)).rows[0]!;
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `${d.title} ${d.number}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const left = 40;
  const width = doc.page.width - 80;
  const logo = readFileSync(LOGO_FILE);
  (d.copies?.length ? d.copies : ['']).forEach((copy, n) => {
    if (n) doc.addPage();
    const stamp = () => {
      if (!d.watermark) return;
      doc.save().rotate(-45, { origin: [doc.page.width / 2, doc.page.height / 2] }).fillOpacity(0.08).font('Helvetica-Bold').fontSize(90)
        .text(d.watermark, 0, doc.page.height / 2 - 50, { width: doc.page.width, align: 'center', lineBreak: false }).restore();
      doc.fillOpacity(1);
    };
    stamp();
    doc.image(logo, left, 36, { fit: [LOGO_PT, LOGO_PT] });
    doc.font('Helvetica-Bold').fontSize(16).text(co.name, left + LOGO_PT + 12, 44);
    doc.font('Helvetica').fontSize(9).text(`GSTIN ${co.gstin} · ${co.state}`, left + LOGO_PT + 12);
    if (copy) doc.font('Helvetica').fontSize(8).text(copy, left, 36, { width, align: 'right' });
    doc.x = left;
    doc.y = 36 + LOGO_PT + 8;
    doc.font('Helvetica-Bold').fontSize(13).text(d.title.toUpperCase(), { align: 'right' });
    doc.font('Helvetica').fontSize(9).text(`${d.number}${d.date ? ` · ${pdfDay(d.date)}` : ''}`, { align: 'right' });
    doc.moveDown(0.6);
    const y0 = doc.y;
    const block = (label: string, lines: string[], x: number) => {
      doc.font('Helvetica-Bold').fontSize(9).text(label, x, y0, { width: width / 2 - 10 });
      doc.font('Helvetica').fontSize(9);
      lines.filter(Boolean).forEach((t) => doc.text(t, x, doc.y, { width: width / 2 - 10 }));
      return doc.y;
    };
    const y1 = block('To', d.party, left);
    const y2 = d.deliverTo?.length ? block('Delivered to', d.deliverTo, left + width / 2) : y0;
    doc.y = Math.max(y1, y2) + 8;
    doc.x = left;
    for (const [label, v] of d.facts ?? []) if (v) doc.font('Helvetica').fontSize(9).text(`${label}: ${v}`, left);
    doc.moveDown(0.6);
    const line = (cells: string[], bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
      const h = Math.max(...cells.map((t, i) => doc.heightOfString(t || ' ', { width: d.columns[i]!.w - 4 })));
      if (doc.y + h > doc.page.height - 90) {
        doc.addPage();
        stamp();
        doc.y = 40;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
      }
      const y = doc.y;
      let x = left;
      cells.forEach((t, i) => {
        doc.text(t, x, y, { width: d.columns[i]!.w - 4, align: d.columns[i]!.right ? 'right' : 'left' });
        x += d.columns[i]!.w;
      });
      doc.y = y + h + 4;
    };
    line(d.columns.map((c) => c.label), true);
    doc.moveTo(left, doc.y - 2).lineTo(left + width, doc.y - 2).lineWidth(0.5).stroke();
    d.rows.forEach((r) => line(r));
    doc.moveDown(0.4);
    for (const [label, v] of d.totals ?? []) {
      const y = doc.y;
      doc.font(label.startsWith('Total') ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      doc.text(label, left + width - 250, y, { width: 140, align: 'right' });
      doc.text(v, left + width - 110, y, { width: 110, align: 'right' });
      doc.y = y + 13;
    }
    doc.x = left;
    doc.moveDown(0.6);
    for (const t of d.notes ?? []) doc.font('Helvetica').fontSize(9).text(t, left, doc.y, { width });
    if (d.sign !== false) doc.moveDown(2).font('Helvetica').fontSize(9).text(`For ${co.name}`, left, doc.y, { width, align: 'right' });
  });
  doc.end();
  return done;
}

export function sendPdf(reply: FastifyReply, name: string, buffer: Buffer): FastifyReply {
  return reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${name.replaceAll('/', '-').replace(/[^\w.-]/g, '-')}.pdf"`).send(buffer);
}
