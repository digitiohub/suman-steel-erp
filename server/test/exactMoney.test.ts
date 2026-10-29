// Money and weights are exact decimals, never floating point (CLAUDE.md, AGENTS.md).
// This test reads the source itself, so the rule cannot quietly come back.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCES = ['server/src', 'web/src', 'db/src', 'db/schema'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|sql)$/.test(name) ? [p] : [];
  });
}

const FORBIDDEN: [RegExp, string, 'sql' | 'all' | 'weights'][] = [
  [/::\s*float[48]?\b/i, 'a cast to float — return numeric as text', 'all'],
  [/^\s*\w+\s+(real|double precision|float[48]?)\b/i, 'a floating-point column — use numeric', 'sql'],
  [/parseFloat\(/, 'parseFloat — read amounts as decimal text', 'all'],
  [/\.toFixed\(/, 'toFixed — rounds a float; format the decimal text', 'all'],
  [/\*\s*10{2,3}\b(?!\d)/, 'multiplying by 100 or 1000 to check decimals — count decimals on the text', 'all'],
  // Weights (P06, P08; 2b2): π and squares in exact numeric only. From migration 014 on, which replaced 001's
  // calc_weight_kg (pi(), ^); db/tests/014_products_test.sql checks the functions in the database itself.
  [/(^|[^\w])pi\(\)/, 'pi() is floating point — use erp.exact_pi()', 'weights'],
  [/[\w)]\s*\^\s*[\w(]/, 'the ^ operator works in floating point — write a square as x * x', 'weights'],
];

/** The weight rules apply to the screens and server and to every migration from 014 (Phase 2b2) on. */
function weightsApply(f: string): boolean {
  const m = /db\/schema\/(\d+)_/.exec(f.replaceAll('\\', '/'));
  return m ? Number(m[1]) >= 14 : /\.(ts|tsx)$/.test(f);
}

describe('Money and weights — exact decimals, never floating point', () => {
  it('Money — no float casts, float columns, parseFloat, toFixed or ×100/×1000 decimal checks in the server, screens or database', () => {
    const found: string[] = [];
    for (const dir of SOURCES) {
      for (const f of files(path.join(ROOT, dir))) {
        readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
          const code = line.replace(/\/\/.*$|--.*$/, '');
          for (const [re, why, where] of FORBIDDEN) if ((where === 'all' || (where === 'sql' && f.endsWith('.sql')) || (where === 'weights' && weightsApply(f))) && re.test(code)) found.push(`${path.relative(ROOT, f)}:${i + 1} ${why}: ${line.trim()}`);
        });
      }
    }
    expect(found).toEqual([]);
  });
});
