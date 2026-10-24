// Money and weights are exact decimals, never floating point (CLAUDE.md, AGENTS.md).
// The same rule as server/src/decimal.ts: decimals are counted on the text,
// 2 for rupees and 3 for kilograms; the server checks again.

export const RUPEE_PLACES = 2;
export const KG_PLACES = 3;

/** The canonical decimal text ("300000.10"), or null when empty, or 'bad' when it is not such an amount. */
export function decimalText(input: string, places: number): string | null | 'bad' {
  const t = input.replace(/[,\s₹]/g, '').replace(/^rs\.?/i, '');
  if (t === '') return null;
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) return 'bad';
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > places) return 'bad';
  const whole = m[1]!.replace(/^0+(?=\d)/, '');
  return places ? `${whole}.${frac.padEnd(places, '0')}` : whole;
}

/** True for an amount above zero, checked on the text. */
export function isPositive(text: string): boolean {
  return /[1-9]/.test(text);
}

/** Indian grouping on the text itself: "30000000.10" → "3,00,00,000.10". */
export function groupIndian(whole: string): string {
  if (whole.length <= 3) return whole;
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}
