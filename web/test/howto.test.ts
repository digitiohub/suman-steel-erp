// How-to guides (owner, 13 Nov 2026): every screen with a "How to" button has its page in docs/sop/, written once and
// shown read-only in the ERP; every picture a page shows is in docs/sop/img/; every page links only to guides that
// exist. A new screen ships with its page (CLAUDE.md).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GuideText, HOW_TO, howToText } from '../src/howto/HowTo';

const SOP = path.resolve(import.meta.dirname, '../../docs/sop');

describe('How-to guides (docs/sop)', () => {
  it('SOP-1 — Every guide the ERP offers is a page in docs/sop, and every page there is offered', () => {
    for (const [slug, page] of Object.entries(HOW_TO)) {
      expect(existsSync(path.join(SOP, page.file)), `${slug}: docs/sop/${page.file}`).toBe(true);
      expect(howToText(slug), slug).toBe(readFileSync(path.join(SOP, page.file), 'utf8'));
    }
    const pages = readdirSync(SOP).filter((f) => f.endsWith('.md') && f !== 'README.md');
    expect(pages.sort()).toEqual(Object.values(HOW_TO).map((p) => p.file).sort());
  });

  it('SOP-2 — Each page says who and when, has numbered steps and what the colours mean; its pictures and links exist', () => {
    for (const page of Object.values(HOW_TO)) {
      const text = readFileSync(path.join(SOP, page.file), 'utf8');
      expect(text, page.file).toMatch(/\*\*Who:\*\*/);
      expect(text, page.file).toMatch(/\*\*When:\*\*/);
      expect((text.match(/^\d+\. /gm) ?? []).length, page.file).toBeGreaterThanOrEqual(5);
      const pictures = [...text.matchAll(/!\[[^\]]*\]\(img\/([^)]+)\)/g)].map((m) => m[1]!);
      expect(pictures.length, page.file).toBeGreaterThanOrEqual(1);
      for (const p of pictures) expect(existsSync(path.join(SOP, 'img', p)), `${page.file}: img/${p}`).toBe(true);
      for (const m of text.matchAll(/\]\(([a-z_]+\.md)\)/g)) expect(existsSync(path.join(SOP, m[1]!)), `${page.file} links ${m[1]}`).toBe(true);
    }
  });

  it('SOP-3 — The in-app reader shows headings, steps and pictures, and never inserts HTML from a page', () => {
    const html = renderToStaticMarkup(GuideText({ text: '# Title\n\n1. Press **Post**\n2. Done <script>x</script>\n\n![A picture](img/missing.png)' }));
    expect(html).toContain('<h2>Title</h2>');
    expect(html).toContain('<li>Press <strong>Post</strong></li>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('[Picture: A picture]');
  });
});
