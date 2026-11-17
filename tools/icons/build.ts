// npm run icons — writes web/src/icons/app/ from docs/design/suman-steel-icons.html (see tools/icons/sheet.ts).

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { convertSheet } from './sheet.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'web/src/icons/app');
const { files, modules } = convertSheet(readFileSync(path.join(ROOT, 'docs/design/suman-steel-icons.html'), 'utf8'));
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (!files.has(f)) rmSync(path.join(OUT, f));
for (const [name, content] of files) writeFileSync(path.join(OUT, name), content);
console.log(`${modules.length} icons written to web/src/icons/app/`);
