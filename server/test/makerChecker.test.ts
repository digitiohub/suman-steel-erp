import { describe, expect, it } from 'vitest';
import { assertDifferentPerson, MakerCheckerError } from '../src/auth/makerChecker.js';

describe('Maker–checker', () => {
  it('Maker–checker — the approver can never be the person who made the document', () => {
    expect(() => assertDifferentPerson(7, 7)).toThrow(MakerCheckerError);
    expect(() => assertDifferentPerson(7, 7)).toThrow(/cannot approve your own work/);
  });

  it('Maker–checker — a different person may approve', () => {
    expect(() => assertDifferentPerson(7, 8)).not.toThrow();
  });
});
