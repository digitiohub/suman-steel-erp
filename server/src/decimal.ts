// Money and weights are exact decimals, never floating point (CLAUDE.md, AGENTS.md).
//
// An amount is read as text, its decimals are counted on the text (2 for
// rupees, 3 for kilograms), and it travels as a canonical decimal string
// ("300000.10", "15.413") into a PostgreSQL numeric column. Comparisons use
// whole paise or grams as BigInt. Nothing here multiplies a JavaScript number.
//
// Amounts must arrive as text. A JSON number has already been rounded to the
// nearest floating-point value before the server sees it (999999999999.99001
// arrives as 999999999999.99), so its decimals cannot be counted: it is refused.
// The screens always send text; the import reads Excel cells as text first.

export const RUPEE_PLACES = 2;
export const KG_PLACES = 3;

export type Decimal = { ok: true; value: string; units: bigint } | { ok: false; reason: 'format' | 'places' | 'not-text' };

/** Parse a positive or zero decimal with at most `places` decimals. null when empty. */
export function parseDecimal(input: unknown, places: number): Decimal | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return { ok: false, reason: 'not-text' };
  if (typeof input !== 'string') return { ok: false, reason: 'format' };
  const t = input.replace(/[,\s₹]/g, '').replace(/^rs\.?/i, '');
  if (t === '') return null;
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) return { ok: false, reason: 'format' };
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > places) return { ok: false, reason: 'places' };
  const whole = m[1]!.replace(/^0+(?=\d)/, '');
  const padded = frac.padEnd(places, '0');
  return { ok: true, value: places ? `${whole}.${padded}` : whole, units: BigInt(whole + padded) };
}

export const parseRupees = (input: unknown): Decimal | null => parseDecimal(input, RUPEE_PLACES);
export const parseKg = (input: unknown): Decimal | null => parseDecimal(input, KG_PLACES);

/** The largest value a numeric(precision, scale) column holds, in its smallest units (paise for scale 2). */
export function columnMaxUnits(precision: number): bigint {
  return 10n ** BigInt(precision) - 1n;
}

/** Whole paise of a rupee amount, for exact sums. */
export function paise(value: string): bigint {
  const d = parseRupees(value);
  if (!d || !d.ok) throw new Error(`not an amount in rupees: ${value}`);
  return d.units;
}

/** Back from paise to a decimal string, "300000.10". */
export function fromPaise(units: bigint): string {
  const neg = units < 0n;
  const s = (neg ? -units : units).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`;
}

/**
 * The text rounded half up to `places` decimals, for telling a person what to type instead
 * ("300000.1000000001" → "300000.10"). Worked on the digits, never as a number. null when not a decimal.
 */
export function roundedText(input: string, places: number): string | null {
  const t = input.replace(/[,\s₹]/g, '').replace(/^rs\.?/i, '');
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) return null;
  const frac = m[2] ?? '';
  let units = BigInt(m[1]! + frac.slice(0, places).padEnd(places, '0'));
  if ((frac[places] ?? '0') >= '5') units += 1n;
  const s = units.toString().padStart(places + 1, '0');
  return places ? `${s.slice(0, -places)}.${s.slice(-places)}` : s;
}

/** "Credit limit 300000.1000000001 has more than 2 decimals — round it to 300000.10." */
export function tooManyDecimals(label: string, input: string, places: number): string {
  const shown = input.trim();
  const rounded = roundedText(shown, places);
  return `${label} ${shown} has more than ${places} decimals${rounded ? ` — round it to ${rounded}` : ''}.`;
}
