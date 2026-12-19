import { describe, expect, test } from 'vitest';
import { applyBulkCut, applyBulkMg, emptyLine, lineBody } from '../src/sales/lines';

const MG = ['FLAT', 'PLATE'];
describe('Quotation lines: the bulk actions (E15)', () => {
  test('QM-MG — A bulk M&G rate never overwrites a line marked "Own M&G rate", and skips shapes that take no machining', () => {
    const own = emptyLine({ mg: true, mgOwnRate: true, mgProcessId: '9', mgRate: '1.60' });
    const r = applyBulkMg([emptyLine(), own, emptyLine({ shapeCode: 'ROUND' })], '4', '1.25', MG);
    expect(r).toMatchObject({ done: 1, kept: 1, noMg: 1 });
    expect(r.lines.map((l) => [l.mg, l.mgProcessId, l.mgRate])).toEqual([[true, '4', '1.25'], [true, '9', '1.60'], [false, '', '']]);
  });
  test('E15 — With some lines ticked, only those change; with none ticked, all do', () => {
    const lines = [emptyLine({ selected: true }), emptyLine()];
    expect(applyBulkMg(lines, '4', '', MG).lines.map((l) => l.mg)).toEqual([true, false]);
    expect(applyBulkCut(lines, 'per_cut', '20', '5').map((l) => l.cutCount)).toEqual(['5', '']);
    expect(applyBulkCut(lines.map((l) => ({ ...l, selected: false })), 'lump_sum', '500', '5').map((l) => [l.cutRate, l.cutCount])).toEqual([['500', ''], ['500', '']]);
  });
  test('E01 — What is sent to the server is text, without the screen’s own fields', () => {
    const b = lineBody(emptyLine({ rate: '420.50', mgProcessId: '4' }));
    expect(b).toMatchObject({ rate: '420.50', mgProcessId: null });
    expect(Object.keys(b)).not.toContain('gradeText');
  });
});
