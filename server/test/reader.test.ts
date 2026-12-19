import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import { readEnquiry, readVendorReply, textOfDocument, type ReadContext } from '../src/sales/reader.js';

const ctx: ReadContext = {
  grades: [{ id: 1, code: 'D2', spelling: 'D2' }, { id: 1, code: 'D2', spelling: '1.2379' }, { id: 1, code: 'D2', spelling: 'HCHCR' }, { id: 2, code: 'EN31', spelling: 'EN31' }, { id: 3, code: 'C45', spelling: 'C-45' }, { id: 4, code: 'P20', spelling: 'P20' }, { id: 5, code: 'EN8', spelling: 'EN8' }],
  makes: ['JSW', 'Saarloha'], mgShapes: ['FLAT', 'SQUARE', 'PLATE', 'BLOCK'],
};
const one = (t: string) => {
  const r = readEnquiry(t, ctx);
  expect(r.lines, t).toHaveLength(1);
  return r.lines[0]!;
};

describe('Enquiry reader (4a2): local rules, no AI', () => {
  it.each([
    ['D2 150x400x20 - 5 nos', 'FLAT', { width: '150', length: '400', thickness: '20' }, '5'],
    ['P20 100*25*500 10 pcs', 'FLAT', { width: '100', thickness: '25', length: '500' }, '10'],
    ['P20 98 x 48 x 200, 10 pcs', 'FLAT', { width: '98', thickness: '48', length: '200' }, '10'],
    ['en-31 rd 50 x 300 - 4 nos.', 'ROUND', { dia: '50', length: '300' }, '4'],
    ['EN 31 Ø50 x 1000 2 pcs', 'ROUND', { dia: '50', length: '1000' }, '2'],
    ['EN31 dia 50 length 1000 qty 2', 'ROUND', { dia: '50', length: '1000' }, '2'],
    ['EN31 50 mm dia x 1000 - 2 nos', 'ROUND', { dia: '50', length: '1000' }, '2'],
    ['C45 150 x 150 x 3000 1 pc', 'SQUARE', { side: '150', length: '3000' }, '1'],
    ['C-45 150 x 150 length 3000 qty: 1', 'SQUARE', { side: '150', length: '3000' }, '1'],
    ['D2 plate 500 x 25 thk x 1000 1 no', 'PLATE', { width: '500', thickness: '25', length: '1000' }, '1'],
    ['D2 2" x 1" x 10" 3 pcs', 'FLAT', { width: '50.8', thickness: '25.4', length: '254' }, '3'],
    ['1.2379 round 63.5 x 120 8 pieces', 'ROUND', { dia: '63.5', length: '120' }, '8'],
  ])('READ-SIZE — "%s"', (text, shape, dims, quantity) => {
    const l = one(text);
    expect(l).toMatchObject({ shapeCode: shape, quantity, unclear: [] });
    expect(l.dims).toEqual(dims);
  });
  it('READ-GRADE — Every spelling in the master is found; a spelling not in the master is never guessed', () => {
    expect(one('HCHCR 100x50x200 2 nos')).toMatchObject({ gradeId: 1, grade: 'D2', unclear: [] });
    expect(one('SKD11 100x50x200 2 nos').unclear[0]).toMatch(/grade is not in the master/);
    expect(one('D2 or P20 100x50x200 2 nos')).toMatchObject({ gradeId: null, unclear: [expect.stringMatching(/Two grades/)] });
    expect(one('EN8D 100x50x200 2 nos').gradeId).toBeNull();
  });
  it('READ-HEAD — A line with only a grade is the grade of the sizes under it; greetings are handed back, never lost', () => {
    const r = readEnquiry('Dear sir,\nPlease quote\nD2\n1) 100x50x200 - 2 nos\n2) 100x60x200 - 3 nos\nThanks', ctx);
    expect(r.lines.map((l) => [l.grade, l.quantity, l.dims.thickness])).toEqual([['D2', '2', '50'], ['D2', '3', '60']]);
    expect(r.ignored).toEqual(['Dear sir,', 'Please quote', 'Thanks']);
  });
  it('READ-AMBER — What is missing or unclear is named', () => {
    expect(one('D2 100x50x200').unclear).toEqual(['The quantity is missing.']);
    expect(one('D2 100x50 - 4 nos').unclear).toEqual(['The length is missing.']);
    expect(one('EN31 rd 50 2 MT').unclear[0]).toMatch(/tonnes/);
    expect(one('D2 100x200x150 4 nos').unclear[0]).toMatch(/which size is the width/);
  });
  it('READ-MG — "ground" suggests M&G, never on a round; a make is read', () => {
    expect(one('P20 98x48x200 ground 10 pcs make JSW')).toMatchObject({ mg: true, make: 'JSW' });
    expect(one('EN31 rd 50 x 200 ground 10 pcs, Saarloha')).toMatchObject({ mg: false, make: 'Saarloha' });
    expect(one('EN31 rd 50 200 kg')).toMatchObject({ unit: 'kg', quantity: '200' });
  });
  it('READ-DOC — A digital PDF and an Excel file are read; a photo says it must be typed', async () => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((r) => doc.on('end', () => r()));
    doc.fontSize(12).text('D2 150 x 400 x 20 - 5 nos').text('EN31 dia 50 x 300 - 4 nos');
    doc.end();
    await done;
    const pdf = await textOfDocument(Buffer.concat(chunks));
    expect(readEnquiry(pdf.text, ctx).lines.map((l) => [l.grade, l.shapeCode, l.quantity, l.unclear.length])).toEqual([['D2', 'FLAT', '5', 0], ['EN31', 'ROUND', '4', 0]]);
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('x').addRows([['Enquiry'], ['Material', 'Width', 'Thk', 'Length', 'Qty'], ['P20', 98, 48, 200, 10], ['D2', 100, 25, 500, 3]]);
    const x = await textOfDocument(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(readEnquiry(x.text, ctx).lines).toMatchObject([{ grade: 'P20', dims: { width: '98', thickness: '48', length: '200' }, quantity: '10', unclear: [] }, { grade: 'D2', quantity: '3', unclear: [] }]);
    expect((await textOfDocument(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).message).toMatch(/version 2/);
  });
});

describe('Vendor RFQ — the reply reader', () => {
  it('RFQ-READ — The owner’s own example', () => {
    const r = readVendorReply('Broker: DEMO Sanghavi / Quotation: AZ_INQ-102443 / Grade: C-45 / Size: 150 x 150 / Length: 3000 / Qty: 1Pc / Rate: 85 per Kg / Make: JSW / Condition: VD Route / Payment Terms: 60 Days / Brokerage: 1% / Delivery: Ex-Taloja', '2026-12-19');
    expect(r).toMatchObject({ broker: 'DEMO Sanghavi', vendorRef: 'AZ_INQ-102443', paymentDays: '60', brokeragePct: '1', delivery: 'Ex-Taloja', validUntil: null, notAvailable: false, unclear: [] });
    expect(r.items).toEqual([{ item: null, grade: 'C-45', size: '150 x 150', rate: '85', rateBasis: 'per_kg', make: 'JSW', condition: 'VD Route', unclear: [] }]);
  });
  it('RFQ-READ — Several items, a rate per piece, validity as a date or in days', () => {
    const r = readVendorReply('Item 1: \nRate: Rs. 1,350 per pc\nMake: Tata\nItem 2:\nRate: 92.50/kg\nValidity: 3 days\nDelivery: Door delivery', '2026-12-30');
    expect(r.items.map((x) => [x.item, x.rate, x.rateBasis, x.make])).toEqual([[1, '1350', 'per_piece', 'Tata'], [2, '92.50', 'per_kg', null]]);
    expect(r.validUntil).toBe('2027-01-02');
    expect(readVendorReply('Rate: 85 per kg\nValid till: 31 Feb 2027', '2026-12-30').unclear).toEqual(['The validity date is not clear.']);
  });
  it('RFQ-READ — A rate without its basis is asked, "not available" is recorded, and nonsense is not read', () => {
    expect(readVendorReply('Grade: D2\nRate: 420', '2026-12-19').items[0]!.unclear).toEqual(['Is the rate per kg or per piece?']);
    expect(readVendorReply('Sorry, not available now', '2026-12-19')).toMatchObject({ notAvailable: true, items: [] });
    expect(readVendorReply('ok will tell you', '2026-12-19').unclear[0]).toMatch(/Nothing was read/);
  });
});
