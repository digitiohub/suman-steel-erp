// SC04 — Plain business words only: the rule codes of the blueprint never show on screen.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { plain } from '../src/api';

const SRC = path.resolve(import.meta.dirname, '../src');
const tsx = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? tsx(p) : p.endsWith('.tsx') ? [p] : [];
  });

describe('SC04 — Developer text on screen', () => {
  it('SC04 — A refusal from the server loses its rule code and keeps grade names', () => {
    expect(plain('More than ordered (O14).')).toBe('More than ordered.');
    expect(plain('Not payable yet (B13, A01).')).toBe('Not payable yet.');
    expect(plain('Imports wait (Q-2a2-10, Q-2a2-11).')).toBe('Imports wait.');
    expect(plain('Use grade H13 (P20) or (EN31).')).toBe('Use grade H13 (P20) or (EN31).');
  });

  it('SC04 — No screen writes a rule code, a build step or a phase in its text', () => {
    const found: string[] = [];
    for (const p of tsx(SRC)) {
      const text = readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
      for (const m of text.matchAll(/\((?:[A-Z]{1,2}0\d)[^)]{0,12}\)|\bstep \d[a-z]\b|\bPhase \d\b/g)) found.push(`${path.relative(SRC, p)}: ${m[0]}`);
    }
    expect(found).toEqual([]);
  });
});
