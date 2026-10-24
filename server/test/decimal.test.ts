// Money and weights are exact decimals, never floating point (CLAUDE.md, AGENTS.md).

import { describe, expect, it } from 'vitest';
import { fromPaise, paise, parseKg, parseRupees, roundedText, tooManyDecimals } from '../src/decimal.js';

describe('Money and weights — exact decimals', () => {
  it('Money — rupee amounts keep every paisa: ₹300000.10, ₹300000.15, ₹0.01, ₹99999999.99', () => {
    const cases: [unknown, string, bigint][] = [
      ['300000.10', '300000.10', 30000010n],
      ['300000.15', '300000.15', 30000015n],
      ['0.01', '0.01', 1n],
      ['99999999.99', '99999999.99', 9999999999n],
      ['₹ 3,00,000.5', '300000.50', 30000050n],
      ['Rs. 1500', '1500.00', 150000n],
      ['000250', '250.00', 25000n],
      ['300000.100', '300000.10', 30000010n],
    ];
    for (const [input, value, units] of cases) expect(parseRupees(input)).toEqual({ ok: true, value, units });
  });

  it('Money — a JSON number is refused: its decimals were already rounded before the server saw it (999999999999.99001 arrives as 999999999999.99)', () => {
    const arrived = JSON.parse('999999999999.99001') as number;
    expect(arrived).toBe(JSON.parse('999999999999.99'));
    for (const n of [arrived, 300000.1, 300000, 0.001, Number.NaN, Number.POSITIVE_INFINITY]) expect(parseRupees(n)).toEqual({ ok: false, reason: 'not-text' });
  });

  it('Money — more than 2 decimals, signs and exponents are refused; empty is empty', () => {
    expect(parseRupees('300000.105')).toEqual({ ok: false, reason: 'places' });
    expect(parseRupees('999999999999.99001')).toEqual({ ok: false, reason: 'places' });
    for (const bad of ['-5', '1e6', 'abc', '1.2.3', {}]) expect(parseRupees(bad)).toMatchObject({ ok: false });
    for (const empty of ['', '  ', null, undefined]) expect(parseRupees(empty)).toBeNull();
  });

  it('Money — sums are exact in paise: 0.10 + 0.20 is 0.30, and 1000 × ₹300000.15 is ₹300000150.00', () => {
    expect(fromPaise(paise('0.10') + paise('0.20'))).toBe('0.30');
    let total = 0n;
    for (let i = 0; i < 1000; i++) total += paise('300000.15');
    expect(fromPaise(total)).toBe('300000150.00');
    expect(fromPaise(-5n)).toBe('-0.05');
  });

  it('Weights — kilograms keep 3 decimals exactly: 15.413 kg, 0.001 kg; a fourth decimal is refused', () => {
    expect(parseKg('15.413')).toEqual({ ok: true, value: '15.413', units: 15413n });
    expect(parseKg(15.413)).toEqual({ ok: false, reason: 'not-text' });
    expect(parseKg('0.001')).toEqual({ ok: true, value: '0.001', units: 1n });
    expect(parseKg('1250')).toEqual({ ok: true, value: '1250.000', units: 1250000n });
    expect(parseKg('15.4135')).toEqual({ ok: false, reason: 'places' });
    // 1000 pieces of 0.001 kg are exactly 1 kg in grams; in floating point the sum is 1.0000000000000007.
    let grams = 0n;
    for (let i = 0; i < 1000; i++) grams += (parseKg('0.001') as { units: bigint }).units;
    expect(grams).toBe(1000n);
  });
  it('Money — a refused amount is told how to round it, worked on the digits: 300000.1000000001 → 300000.10, 300000.105 → 300000.11, 99.995 → 100.00', () => {
    expect(roundedText('300000.1000000001', 2)).toBe('300000.10');
    expect(roundedText('300000.105', 2)).toBe('300000.11');
    expect(roundedText('99.995', 2)).toBe('100.00');
    expect(roundedText('0.004', 2)).toBe('0.00');
    expect(roundedText('15.4135', 3)).toBe('15.414');
    expect(roundedText('abc', 2)).toBeNull();
    expect(tooManyDecimals('Credit limit', '300000.1000000001', 2)).toBe('Credit limit 300000.1000000001 has more than 2 decimals — round it to 300000.10.');
  });
});
