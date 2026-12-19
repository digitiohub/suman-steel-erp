// The quotation's lines on the screen (Phase 4a1): text boxes only. Every figure comes from the server's preview; the
// rules here are the two bulk actions, which never overwrite a line's own M&G rate (E15, QM-MG).

export interface LineForm {
  key: number;
  selected: boolean;
  gradeText: string;
  gradeId: number | null;
  shapeCode: string;
  dims: Record<string, string>;
  make: string;
  unit: string;
  quantity: string;
  weightTyped: string;
  rate: string;
  rateBasis: string;
  mg: boolean;
  lightCut: boolean;
  mgProcessId: string;
  mgRate: string;
  mgOwnRate: boolean;
  allowWidthMm: string;
  allowLengthMm: string;
  allowThickMm: string;
  cutBasis: string;
  cutRate: string;
  cutCount: string;
  note: string;
}

let nextKey = 1;
export function emptyLine(from?: Partial<LineForm>): LineForm {
  return {
    selected: false, gradeText: '', gradeId: null, shapeCode: 'FLAT', dims: {}, make: '', unit: 'pcs', quantity: '', weightTyped: '', rate: '', rateBasis: 'per_kg', mg: false, lightCut: false, mgProcessId: '', mgRate: '',
    mgOwnRate: false, allowWidthMm: '', allowLengthMm: '', allowThickMm: '', cutBasis: '', cutRate: '', cutCount: '', note: '', ...from, key: nextKey++,
  };
}

/** The lines a bulk action reaches: the ticked ones, or all when none is ticked. */
const reached = (lines: LineForm[]) => (lines.some((l) => l.selected) ? (l: LineForm) => l.selected : () => true);

/** One process and rate on many lines. Shapes that take no M&G are skipped; a line marked "Own M&G rate" keeps its rate and process. */
export function applyBulkMg(lines: LineForm[], processId: string, rate: string, mgShapes: string[]): { lines: LineForm[]; done: number; kept: number; noMg: number } {
  const on = reached(lines);
  let done = 0;
  let kept = 0;
  let noMg = 0;
  const out = lines.map((l) => {
    if (!on(l)) return l;
    if (!mgShapes.includes(l.shapeCode)) return (noMg += 1), l;
    if (l.mg && l.mgOwnRate) return (kept += 1), l;
    done += 1;
    return { ...l, mg: true, mgProcessId: processId, mgRate: rate, mgOwnRate: false };
  });
  return { lines: out, done, kept, noMg };
}

export function applyBulkCut(lines: LineForm[], cutBasis: string, cutRate: string, cutCount: string): LineForm[] {
  const on = reached(lines);
  return lines.map((l) => (on(l) ? { ...l, cutBasis, cutRate, cutCount: cutBasis === 'per_cut' ? cutCount : '' } : l));
}

/** What the server takes: text, no screen-only fields. */
export function lineBody(l: LineForm): Record<string, unknown> {
  const body: Record<string, unknown> = { ...l, mgProcessId: l.mg && l.mgProcessId ? Number(l.mgProcessId) : null };
  for (const k of ['key', 'selected', 'gradeText']) delete body[k];
  return body;
}
