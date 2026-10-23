// Excel exports: every matching row, no limit (owner, 12 Oct 2026).

import ExcelJS from 'exceljs';
import type { FastifyReply } from 'fastify';

export type Column = [header: string, key: string];

export function addSheet(wb: ExcelJS.Workbook, sheetName: string, columns: Column[], rows: Record<string, unknown>[]): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(sheetName);
  ws.columns = columns.map(([header, key]) => ({ header, key, width: Math.max(12, Math.min(45, header.length + 6)) }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of rows) {
    ws.addRow(Object.fromEntries(columns.map(([, key]) => [key, cellValue(r[key])])));
  }
  return ws;
}

function cellValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.join(', ');
  return v;
}

export async function workbookBuffer(wb: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function sendWorkbook(reply: FastifyReply, fileName: string, sheetName: string, columns: Column[], rows: Record<string, unknown>[]): Promise<FastifyReply> {
  const wb = new ExcelJS.Workbook();
  addSheet(wb, sheetName, columns, rows);
  return sendBuffer(reply, fileName, await workbookBuffer(wb));
}

export function sendBuffer(reply: FastifyReply, fileName: string, buffer: Buffer): FastifyReply {
  return reply
    .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('content-disposition', `attachment; filename="${fileName}"`)
    .send(buffer);
}
