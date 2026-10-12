import { describe, expect, it } from 'vitest';
import { assertDifferentPerson, MakerCheckerError } from '../src/auth/makerChecker.js';

describe('Maker–checker', () => {
  it('Maker–checker — the approver can never be the person who made the document', () => {
    expect(() => assertDifferentPerson(7, { id: 7, isOwner: false })).toThrow(MakerCheckerError);
    expect(() => assertDifferentPerson(7, { id: 7, isOwner: false })).toThrow(/cannot approve your own work/);
  });

  it('Maker–checker — a different person may approve', () => {
    expect(() => assertDifferentPerson(7, { id: 8, isOwner: false })).not.toThrow();
  });

  it('Maker–checker — an Owner may approve their own action (owner decision, 12 Oct 2026)', () => {
    expect(() => assertDifferentPerson(7, { id: 7, isOwner: true })).not.toThrow();
  });
});
