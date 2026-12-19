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
  /** The 2nd and 3rd make, each with its own rate (E10). */
  options: { make: string; rate: string }[];
  /** A sales order's line only (Phase 4b): the saved line, the product it is cut from, its own delivery date. */
  id?: number;
  pickedProductId?: string;
  deliveryDate?: string;
  /** What the reader was not sure of: the line is amber and not saved until a person has checked it. */
  unclear: string[];
}

let nextKey = 1;
export function emptyLine(from?: Partial<LineForm>): LineForm {
  return {
    selected: false, gradeText: '', gradeId: null, shapeCode: 'FLAT', dims: {}, make: '', unit: 'pcs', quantity: '', weightTyped: '', rate: '', rateBasis: 'per_kg', mg: false, lightCut: false, mgProcessId: '', mgRate: '',
    mgOwnRate: false, allowWidthMm: '', allowLengthMm: '', allowThickMm: '', cutBasis: '', cutRate: '', cutCount: '', note: '', options: [], unclear: [], ...from, key: nextKey++,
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
  for (const k of ['key', 'selected', 'gradeText', 'unclear']) delete body[k];
  return body;
}

/** A saved line back in the boxes: to change a quotation, or to copy one (the old one is never touched). */
export interface SavedLine {
  grade: string | null; gradeId: number | null; shapeCode: string; dims: Record<string, string>; make: string | null; unit: string; quantity: string; weightTyped: string | null; rate: string | null; rateBasis: string; mg: boolean; lightCut: boolean;
  mgProcessId: number | null; mgRate: string | null; mgOwnRate: boolean; allowWidthMm: string | null; allowLengthMm: string | null; allowThickMm: string | null; cutBasis: string | null; cutRate: string | null; cutCount: number | null; note: string | null;
  options?: { make: string | null; rate: string | null }[];
}
export function fromSaved(l: SavedLine): LineForm {
  return emptyLine({
    gradeText: l.grade ?? '', gradeId: l.gradeId, shapeCode: l.shapeCode, dims: l.dims ?? {}, make: l.make ?? '', unit: l.unit, quantity: l.quantity, weightTyped: l.weightTyped ?? '', rate: l.rate ?? '', rateBasis: l.rateBasis, mg: l.mg, lightCut: l.lightCut,
    mgProcessId: l.mgProcessId ? String(l.mgProcessId) : '', mgRate: l.mgRate ?? '', mgOwnRate: l.mgOwnRate, allowWidthMm: l.allowWidthMm ?? '', allowLengthMm: l.allowLengthMm ?? '', allowThickMm: l.allowThickMm ?? '', cutBasis: l.cutBasis ?? '',
    cutRate: l.cutRate ?? '', cutCount: l.cutCount ? String(l.cutCount) : '', note: l.note ?? '', options: (l.options ?? []).map((o) => ({ make: o.make ?? '', rate: o.rate ?? '' })),
  });
}

/** A line as the reader understood it (server/src/sales/reader.ts). */
export interface ReadLine { text: string; gradeId: number | null; grade: string | null; shapeCode: string; dims: Record<string, string>; unit: string; quantity: string | null; make: string | null; mg: boolean; unclear: string[] }
export const fromRead = (l: ReadLine): LineForm => emptyLine({ gradeText: l.grade ?? '', gradeId: l.gradeId, shapeCode: l.shapeCode, dims: l.dims, unit: l.unit, quantity: l.quantity ?? '', make: l.make ?? '', mg: l.mg, unclear: l.unclear });
/** Lines nobody has filled in yet give way to the ones read; typed ones stay. */
export const withRead = (lines: LineForm[], read: LineForm[]): LineForm[] => [...lines.filter((l) => l.gradeText || l.quantity || Object.values(l.dims).some(Boolean)), ...read];
