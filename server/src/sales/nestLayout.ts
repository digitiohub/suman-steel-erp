// CT12 — laying the parts of a nest out on a plate: rows ("shelves") from the widest part down, each part turned a quarter
// when that fits better. Lengths are whole hundredths of a millimetre (never floating point). The database checks the result.
// shortcut: each part takes its whole rectangle (a circle its square); upgrade to a true-shape nesting program if plate waste matters.

export interface NestPart { part: number; lengthMm: string; widthMm: string; quantity: number }
export interface Placed { part: number; x: string; y: string; w: string; h: string }

const units = (mm: string): number => {
  const [w = '0', f = ''] = mm.split('.');
  return 100 * Number(w) + Number((f + '00').slice(0, 2));
};
const mm = (u: number): string => `${Math.floor(u / 100)}.${String(u % 100).padStart(2, '0')}`;

/** The layout, or null when the parts do not fit. Tries the parts as given, all lengthwise and all turned; keeps the one using the least plate. */
export function layOut(plate: { lengthMm: string; widthMm: string }, gapMm: string, marginMm: string, parts: NestPart[]): Placed[] | null {
  const margin = units(marginMm);
  const gap = units(gapMm);
  const L = units(plate.lengthMm) - 2 * margin;
  const W = units(plate.widthMm) - 2 * margin;
  const all = parts.flatMap((p) => Array.from({ length: p.quantity }, () => ({ part: p.part, a: units(p.lengthMm), b: units(p.widthMm) })));
  let best: { placed: Placed[]; used: number } | null = null;
  for (const turn of ['as given', 'lengthwise', 'turned'] as const) {
    const items = all
      .map((p) => {
        const lie = { part: p.part, w: Math.max(p.a, p.b), h: Math.min(p.a, p.b) };
        const stand = { part: p.part, w: lie.h, h: lie.w };
        const want = turn === 'as given' ? { part: p.part, w: p.a, h: p.b } : turn === 'lengthwise' ? lie : stand;
        const fits = (i: typeof lie) => i.w <= L && i.h <= W;
        return fits(want) ? want : fits(lie) ? lie : fits(stand) ? stand : null;
      })
      .sort((x, y) => (y?.h ?? 0) - (x?.h ?? 0) || (y?.w ?? 0) - (x?.w ?? 0));
    const shelves: { y: number; h: number; x: number }[] = [];
    const placed: Placed[] = [];
    let ok = true;
    for (const it of items) {
      if (!it) return null;
      let s = shelves.find((q) => q.h >= it.h && q.x + it.w <= L);
      if (!s) {
        const last = shelves.at(-1);
        s = { y: last ? last.y + last.h + gap : 0, h: it.h, x: 0 };
        if (s.y + s.h > W) {
          ok = false;
          break;
        }
        shelves.push(s);
      }
      placed.push({ part: it.part, x: mm(s.x + margin), y: mm(s.y + margin), w: mm(it.w), h: mm(it.h) });
      s.x += it.w + gap;
    }
    const end = shelves.at(-1);
    const used = end ? end.y + end.h : 0;
    if (ok && (!best || used < best.used)) best = { placed, used };
  }
  return best?.placed ?? null;
}

/** How much of the plate the parts take, in % with two decimals. */
export function usedPercent(plate: { lengthMm: string; widthMm: string }, parts: NestPart[]): string {
  const area = parts.reduce((a, p) => a + BigInt(units(p.lengthMm)) * BigInt(units(p.widthMm)) * BigInt(p.quantity), 0n);
  const t = (10000n * area) / (BigInt(units(plate.lengthMm)) * BigInt(units(plate.widthMm))) || 1n;
  return `${t / 100n}.${(t % 100n).toString().padStart(2, '0')}`;
}
