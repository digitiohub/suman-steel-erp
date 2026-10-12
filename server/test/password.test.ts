import { describe, expect, it } from 'vitest';
import { hashPassword, MIN_PASSWORD_LENGTH, passwordProblem, verifyPassword } from '../src/auth/password.js';

const owner = { fullName: 'Rajesh Kumar', email: 'rajesh.kumar@example.test' };

describe('Passwords', () => {
  it('Passwords — hashed with argon2id, and the hash verifies only the right password', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain('correct horse');
    expect(await verifyPassword(hash, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse batter')).toBe(false);
    expect(await verifyPassword('not a hash', 'anything')).toBe(false);
  });

  it(`Passwords — fewer than ${MIN_PASSWORD_LENGTH} characters are refused`, () => {
    expect(passwordProblem('Ab1!xyz', owner)).toMatch(/at least 8 characters/);
    expect(passwordProblem('Ab1!xyzw', owner)).toBeNull();
  });

  it('Passwords — one of the 10,000 most common passwords is refused', () => {
    expect(passwordProblem('password', owner)).toMatch(/most common/);
    expect(passwordProblem('iloveyou', owner)).toMatch(/most common/);
    expect(passwordProblem('Password', owner)).toMatch(/most common/); // case does not help
  });

  it('Passwords — containing "suman" is refused', () => {
    expect(passwordProblem('SumanSteels2026', owner)).toMatch(/company name/);
  });

  it("Passwords — containing the user's own name is refused", () => {
    expect(passwordProblem('rajesh2026!', owner)).toMatch(/own name/);
    expect(passwordProblem('Kumar@2026', owner)).toMatch(/own name/);
    expect(passwordProblem('x-kumar-y', owner)).toMatch(/own name/);
  });

  it('Passwords — a strong unrelated password is accepted', () => {
    expect(passwordProblem('mango-lorry-winter-77', owner)).toBeNull();
  });
});
