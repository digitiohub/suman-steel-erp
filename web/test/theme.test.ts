// Step 2d — one theme for the whole ERP. Every colour and size lives in web/src/theme/tokens.css; the screens and
// the shared stylesheet use only its names (var(--…)). These checks read the source files themselves, so a screen
// that brings its own colour or size fails here, before anyone sees it.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '../src');
const THEME = path.join(SRC, 'theme');
const TOKENS = readFileSync(path.join(THEME, 'tokens.css'), 'utf8');

function files(dir: string, exts: string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return files(p, exts);
    return exts.some((e) => p.endsWith(e)) ? [p] : [];
  });
}
/** Everything outside the theme folder: the screens, the shell and styles.css. */
const outside = files(SRC, ['.css', '.tsx', '.ts']).filter((p) => !p.startsWith(THEME));
const rel = (p: string) => path.relative(SRC, p);
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function hits(re: RegExp, only: (p: string) => boolean = () => true): string[] {
  const out: string[] = [];
  for (const p of outside.filter(only)) {
    stripComments(readFileSync(p, 'utf8'))
      .split('\n')
      .forEach((line, i) => {
        if (re.test(line)) out.push(`${rel(p)}:${i + 1}  ${line.trim().slice(0, 100)}`);
      });
  }
  return out;
}

describe('Theme — one look, from one file', () => {
  it('2D-THEME-1 — No screen or stylesheet writes its own colour: no #hex, rgb(), hsl() outside theme/tokens.css', () => {
    expect(hits(/#[0-9a-fA-F]{3,8}\b(?![-\w])|\b(rgba?|hsla?)\s*\(/)).toEqual([]);
  });

  it('2D-THEME-2 — No screen styles itself: no style={…} on any element', () => {
    expect(hits(/\bstyle=\{/, (p) => p.endsWith('.tsx'))).toEqual([]);
  });

  it('2D-THEME-3 — Every font size and corner rounding in styles.css is a theme size (or 1em: the size of the text around it)', () => {
    const bad = hits(/^\s*(font-size|border-radius)\s*:\s*(?!\s)(?!var\(--(fs|r)-[a-z0-9]+\)|1em|inherit|0\b)/, (p) => p.endsWith('.css'));
    expect(bad).toEqual([]);
  });

  it('2D-THEME-4 — Every theme name a screen uses is defined in theme/tokens.css (a typing mistake would show no colour at all)', () => {
    const defined = new Set([...TOKENS.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    defined.add('--demo-offset'); // set in styles.css below the DEMO banner, defaulting to 0
    const missing: string[] = [];
    for (const p of outside) {
      for (const m of readFileSync(p, 'utf8').matchAll(/var\((--[a-z0-9-]+)/g)) if (!defined.has(m[1]!)) missing.push(`${rel(p)}: ${m[1]}`);
    }
    expect(missing).toEqual([]);
  });

  it('2D-THEME-5 — The font is inside the repository: no outside font service is named anywhere', () => {
    expect(hits(/fonts\.googleapis|fonts\.gstatic|use\.typekit|@import\s+url\(\s*['"]?https?:/)).toEqual([]);
    expect(TOKENS).toMatch(/url\('\.\/fonts\/nunito-latin-wght-normal\.woff2'\)/);
  });

  it('2D-THEME-6 — The logo is set in one place (--brand-logo); no screen points at a logo file of its own', () => {
    expect(TOKENS).toMatch(/--brand-logo:\s*url\('\/brand\/logo\.(svg|png)'\)/);
    expect(hits(/\/brand\/logo\./)).toEqual([]);
  });
});
