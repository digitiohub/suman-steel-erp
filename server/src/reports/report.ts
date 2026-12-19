// One report, three ways out: on the screen, as Excel and as PDF. Every report route answers with sendReport, so the
// three always carry the same rows. Amounts arrive as exact decimal text and stay text.

import type { FastifyReply } from 'fastify';
import PDFDocument from 'pdfkit';
import { sendWorkbook } from '../parties/excel.js';
import { rupeeText } from '../purchase/pdf.js';

export type ReportKind = 'text' | 'number' | 'rupees' | 'kg' | 'date' | 'percent';
export interface ReportColumn { key: string; label: string; kind?: ReportKind }
export interface Report { title: string; /** What the figures mean, shown above the table. */ note?: string; columns: ReportColumn[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> }
export const REPORT_FORMATS = ['json', 'xlsx', 'pdf'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
function cell(v: unknown, kind: ReportKind = 'text'): string {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v);
  if (kind === 'rupees') return rupeeText(s);
  if (kind === 'kg') return `${s} kg`;
  if (kind === 'percent') return `${s} %`;
  if (kind === 'date') return DATE.format(new Date(`${s.slice(0, 10)}T00:00:00Z`));
  return s.replaceAll('₹', 'Rs. ').replaceAll('Ø', 'Dia ').replaceAll('×', 'x').replaceAll('–', '-').replaceAll('’', "'").replaceAll('→', '->');
}

export async function sendReport(reply: FastifyReply, report: Report, format: ReportFormat, fileName: string, madeAt: Date): Promise<unknown> {
  if (format === 'json') return report;
  if (format === 'xlsx')
    return sendWorkbook(reply, `${fileName}.xlsx`, report.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), report.columns.map((c) => [c.kind === 'rupees' ? `${c.label} (₹)` : c.kind === 'kg' ? `${c.label} (kg)` : c.kind === 'percent' ? `${c.label} (%)` : c.label, c.key]), [...report.rows, ...(report.totals ? [report.totals] : [])]);
  return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${fileName}.pdf"`).send(await reportPdf(report, madeAt));
}

const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
export function reportPdf(report: Report, madeAt: Date): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: report.columns.length > 6 ? 'landscape' : 'portrait', margin: 36, info: { Title: report.title } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const left = doc.page.margins.left;
  const width = doc.page.width - 2 * left;
  doc.font('Helvetica-Bold').fontSize(14).text(`SUMAN STEELS INDIA LLP - ${cell(report.title)}`);
  doc.font('Helvetica').fontSize(8).fillColor('#555').text(`Made ${IST.format(madeAt)} (IST).${report.note ? ` ${cell(report.note)}` : ''}`, { width }).fillColor('#000').moveDown(0.6);
  // Text columns take the space that figures leave.
  const share = report.columns.map((c) => ((c.kind ?? 'text') === 'text' ? 2 : 1));
  const total = share.reduce((a, b) => a + b, 0);
  const cols = report.columns.map((c, i) => ({ ...c, w: (width * share[i]!) / total }));
  const row = (cells: string[], bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const h = Math.max(...cells.map((t, i) => doc.heightOfString(t || ' ', { width: cols[i]!.w - 6 })));
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      if (!bold) row(cols.map((c) => c.label), true);
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    }
    const y = doc.y;
    let x = left;
    cells.forEach((t, i) => {
      doc.text(t, x, y, { width: cols[i]!.w - 6, align: ['rupees', 'kg', 'number', 'percent'].includes(cols[i]!.kind ?? '') ? 'right' : 'left' });
      x += cols[i]!.w;
    });
    doc.x = left;
    doc.y = y + h + 3;
  };
  row(cols.map((c) => c.label), true);
  for (const r of report.rows) row(cols.map((c) => cell(r[c.key], c.kind)));
  if (report.rows.length === 0) doc.text('Nothing in this period.', left);
  if (report.totals) row(cols.map((c) => cell(report.totals![c.key], c.kind)), true);
  doc.end();
  return done;
}
