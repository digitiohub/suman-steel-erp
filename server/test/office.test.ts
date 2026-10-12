import { describe, expect, it } from 'vitest';
import { isInRanges, normaliseIp, officeDate, rangeProblem } from '../src/auth/office.js';

describe('Office-only login — address lists', () => {
  it('Office-only login — a single address, a range and IPv6 are understood', () => {
    expect(isInRanges(['203.0.113.10'], '203.0.113.10')).toBe(true);
    expect(isInRanges(['203.0.113.10'], '203.0.113.11')).toBe(false);
    expect(isInRanges(['203.0.113.0/24'], '203.0.113.200')).toBe(true);
    expect(isInRanges(['203.0.113.0/24'], '203.0.114.1')).toBe(false);
    expect(isInRanges(['2001:db8::/32'], '2001:db8:1::5')).toBe(true);
    expect(isInRanges(['2001:db8::/32'], '2001:db9::5')).toBe(false);
    expect(isInRanges([], '203.0.113.10')).toBe(false);
  });

  it('Office-only login — an IPv4 client seen through IPv6 (::ffff:…) still matches', () => {
    expect(normaliseIp('::ffff:203.0.113.10')).toBe('203.0.113.10');
    expect(isInRanges(['203.0.113.0/24'], '::ffff:203.0.113.10')).toBe(true);
  });

  it('Office-only login — a bad address is refused with a message in plain words', () => {
    expect(rangeProblem('203.0.113.0/24')).toBeNull();
    expect(rangeProblem('203.0.113.7')).toBeNull();
    expect(rangeProblem('office')).toMatch(/not a valid internet address/);
    expect(rangeProblem('203.0.113.0/33')).toMatch(/0 to 32/);
    expect(rangeProblem('203.0.113.0/24/8')).toMatch(/not an address/);
  });

  it('Office-only login — "today" for the end date is the office day in India', () => {
    // 23:30 UTC on the 11th is already the 12th in Mumbai.
    expect(officeDate(new Date('2026-10-11T23:30:00Z'))).toBe('2026-10-12');
  });
});
