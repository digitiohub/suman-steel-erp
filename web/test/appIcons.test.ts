// Step 2h — the app icons are the owner's approved drawings (docs/design/suman-steel-icons.html), converted by
// tools/icons/sheet.ts: same shapes, theme colours, three icons slightly bolder. Nobody edits them by hand.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOLDER, convertSheet, SKIPPED } from '../../tools/icons/sheet';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHEET = readFileSync(path.join(ROOT, 'docs/design/suman-steel-icons.html'), 'utf8');
const DIR = path.join(ROOT, 'web/src/icons/app');

describe('App icons (Step 2h)', () => {
  const { files, modules } = convertSheet(SHEET);

  it('2H-ICON-1 — Every icon file is exactly what the approved sheet gives (no hand-drawn changes); one file per module, in one folder', () => {
    expect(readdirSync(DIR).sort()).toEqual([...files.keys()].sort());
    for (const [name, content] of files) expect(readFileSync(path.join(DIR, name), 'utf8'), `web/src/icons/app/${name} — run npm run icons`).toBe(content);
  });

  it('2H-ICON-2 — Every drawing of the sheet is converted with the same shapes (same elements, same coordinates), except the skipped one', () => {
    const figures = [...SHEET.matchAll(/<figure id="(icon-[a-z]+(?:-[a-z]+)*)"[^>]*><svg[^>]*>([\s\S]*?)<\/svg>/g)];
    expect(modules.map((m) => m.id)).toEqual(figures.map((f) => f[1]).filter((id) => !SKIPPED.includes(id!)));
    for (const [, id, inner] of figures) {
      if (SKIPPED.includes(id!)) continue;
      const file = readFileSync(path.join(DIR, `${id!.slice(5)}.tsx`), 'utf8');
      const shapes = (s: string) => [...s.matchAll(/<(rect|circle|ellipse|path|line|polygon|text)\b/g)].map((m) => m[1]);
      expect(shapes(file), id).toEqual(shapes(inner!));
      // Coordinates and path data are copied as they are (the bolder changes touch widths and one text size only).
      const geometry = (s: string) => [...s.matchAll(/\s(?:d|points|cx|cy|r|rx|ry|x1|y1|x2|y2|transform)="([^"]*)"/g)].map((m) => m[1]);
      expect(geometry(file), id).toEqual(geometry(inner!));
    }
  });

  it('2H-ICON-3 — The bolder changes are only for small sizes of the crane (GRN), the bandsaw (Cutting) and the price tag (Quotations), and each one is listed in its file', () => {
    expect([...new Set(BOLDER.map((b) => b.id))].sort()).toEqual(['icon-cutting', 'icon-grn', 'icon-quotation']);
    for (const b of BOLDER) expect(readFileSync(path.join(DIR, `${b.id.slice(5)}.tsx`), 'utf8')).toContain(b.what);
  });

  it('2H-ICON-4 — No brand logos: the skipped chat-bubble ("WhatsApp (v2)") is not converted, and no icon carries a brand name', () => {
    expect(SKIPPED).toEqual(['icon-whatsapp']);
    for (const [name, content] of files) expect(content, name).not.toMatch(/whatsapp|odoo|microsoft|excel\.exe/i);
  });
});
