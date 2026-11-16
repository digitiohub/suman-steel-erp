// Step 2h — turns the owner's approved icon sheet (docs/design/suman-steel-icons.html) into the app's icon files.
//
// The drawings are used exactly as drawn: the same shapes, the same numbers. Only two things change:
//   1. each colour becomes its theme name (var(--art-…), defined once in web/src/theme/tokens.css), and the shared
//      gradients get an "art-" prefix so they never clash with anything else on the page;
//   2. three icons are made slightly bolder for small sizes (BOLDER below, each change listed and checked).
// No browser or Node API is used here: web/test/appIcons.test.ts runs the same conversion and checks that the files
// in web/src/icons/app/ are exactly what the sheet gives. Run `npm run icons` after changing the sheet.

/** Each colour of the sheet → its theme name. A colour not listed stops the conversion. */
export const PALETTE: Record<string, string> = {
  '#f7f9fb': 'art-steel-1',
  '#c3ccd7': 'art-steel-2',
  '#6b7889': 'art-steel-3',
  '#7d8a9b': 'art-steel-edge-1',
  '#eef2f6': 'art-steel-shine',
  '#8996a7': 'art-steel-edge-2',
  '#c4cdd8': 'art-steel-end',
  '#7a889a': 'art-steel-end-dark',
  '#9aa5b3': 'art-steel-grey',
  '#9aa7b7': 'art-steel-grey-2',
  '#dfe5ec': 'art-steel-pale',
  '#ffffff': 'art-white',
  '#fff': 'art-white',
  '#fbe29a': 'art-gold-1',
  '#e2a21a': 'art-gold-2',
  '#a8730f': 'art-gold-3',
  '#c9b27a': 'art-sand',
  '#ee5a5f': 'art-red-1',
  '#c4161c': 'art-red-2',
  '#8f0f14': 'art-red-3',
  '#46679a': 'art-navy-1',
  '#1b3358': 'art-navy-2',
  '#162a49': 'art-navy-3',
  '#fff3a0': 'art-hot-1',
  '#ff9a1f': 'art-hot-2',
  '#e0421a': 'art-hot-3',
  '#ffb347': 'art-glow',
  '#e8732a': 'art-spark',
  '#2e9e6a': 'art-green',
  '#1c8c9c': 'art-teal',
  '#cfe0f5': 'art-glass',
  '#f0c9a0': 'art-skin',
  '#fbf4e4': 'art-cream',
  '#333': 'art-iron-1',
  '#444': 'art-iron-2',
  '#555': 'art-iron-3',
  '#bbb': 'art-hub',
};

/** The sheet's icons, in its order. `built: false` = the module comes in a later phase (no tile yet). */
export const MODULES: { id: string; slug: string; name: string; component: string }[] = [];

/** Not converted: a chat bubble for a "WhatsApp (v2)" idea that is not a planned module, and is named after a brand. */
export const SKIPPED = ['icon-whatsapp'];

/**
 * Slightly bolder for small sizes (owner, Step 2h: crane, bandsaw, price tag). The shapes stay; only line widths and
 * one text size grow. Each `from` must appear exactly once in its icon.
 */
export const BOLDER: { id: string; what: string; from: string; to: string }[] = [
  { id: 'icon-grn', what: 'crane: lattice of the jib 1.2 → 2', from: 'stroke="#A8730F" stroke-width="1.2"', to: 'stroke="#A8730F" stroke-width="2"' },
  { id: 'icon-grn', what: 'crane: hoist cable 1.5 → 2.5', from: 'stroke="#333" stroke-width="1.5"', to: 'stroke="#333" stroke-width="2.5"' },
  { id: 'icon-grn', what: 'crane: hook 2 → 2.8', from: 'fill="none" stroke="#333" stroke-width="2"', to: 'fill="none" stroke="#333" stroke-width="2.8"' },
  { id: 'icon-grn', what: 'crane: lifting slings 1.2 → 2', from: 'stroke="#555" stroke-width="1.2"', to: 'stroke="#555" stroke-width="2"' },
  { id: 'icon-cutting', what: 'bandsaw: cutting line 2 → 3 wide (same centre)', from: '<rect x="31" y="36" width="2" height="20" fill="#E8732A"/>', to: '<rect x="30.5" y="36" width="3" height="20" fill="#E8732A"/>' },
  { id: 'icon-quotation', what: 'price tag: gold-brown edge 1.5 added', from: '<path d="M38 10h16v14l-8 8-8-8z" fill="url(#gd)"', to: '<path d="M38 10h16v14l-8 8-8-8z" fill="url(#gd)" stroke="#A8730F" stroke-width="1.5"' },
  { id: 'icon-quotation', what: 'price tag: ₹ sign 11 → 13', from: 'font-size="11" font-weight="900"', to: 'font-size="13" font-weight="900"' },
];

const ATTRS: Record<string, string> = {
  'stroke-width': 'strokeWidth',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'font-family': 'fontFamily',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
};

const pascal = (slug: string) => slug.replace(/(^|-)([a-z])/g, (_, __, c: string) => c.toUpperCase());

/** One piece of the sheet's SVG → JSX: attribute names, theme colours, prefixed gradients, one element per line. */
function toJsx(markup: string, indent: string): string {
  const out = markup
    .replace(/\s([a-z]+(?:-[a-z]+)+)="/g, (m, name: string) => {
      const jsx = ATTRS[name];
      if (!jsx) throw new Error(`attribute ${name} has no JSX name in tools/icons/sheet.ts`);
      return ` ${jsx}="`;
    })
    .replace(/#[0-9a-fA-F]{3,6}\b/g, (hex) => {
      const token = PALETTE[hex.toLowerCase()];
      if (!token) throw new Error(`colour ${hex} is not in the palette of tools/icons/sheet.ts`);
      return `var(--${token})`;
    })
    .replace(/url\(var\(--[^)]+\)\)/g, (m) => {
      throw new Error(`unexpected ${m}`);
    })
    .replace(/\burl\(#([A-Za-z]+)\)/g, 'url(#art-$1)')
    .replace(/\bid="([A-Za-z]+)"/g, 'id="art-$1"');
  return out
    .replace(/></g, '>\n<')
    .split('\n')
    .map((l) => indent + l)
    .join('\n');
}

const HEADER = (source: string) =>
  `// Generated by tools/icons/build.ts from docs/design/suman-steel-icons.html (the owner's approved icon set).\n// Do not edit by hand: change the sheet and run \`npm run icons\`. ${source}\n`;

export interface IconFiles {
  /** file name inside web/src/icons/app/ → its content */
  files: Map<string, string>;
  modules: { id: string; slug: string; name: string; component: string }[];
}

export function convertSheet(html: string): IconFiles {
  const files = new Map<string, string>();
  const modules: IconFiles['modules'] = [];

  const defs = /<defs>([\s\S]*?)<\/defs>/.exec(html);
  if (!defs) throw new Error('the sheet has no shared <defs>');
  files.set(
    'gradients.tsx',
    `${HEADER('The shared gradients, defined once.')}
/** The gradients every icon refers to (url(#art-…)). Drawn once, hidden, wherever icons are shown. */
export function AppIconGradients() {
  return (
    <svg className="app-icon-defs" aria-hidden="true" focusable="false">
      <defs>
${toJsx(defs[1]!.trim(), '        ')}
      </defs>
    </svg>
  );
}
`,
  );

  for (const m of html.matchAll(/<figure id="(icon-[a-z]+(?:-[a-z]+)*)" data-module="([^"]+)"><svg viewBox="0 0 64 64"[^>]*>([\s\S]*?)<\/svg><figcaption>/g)) {
    const [, id, name, inner] = m as unknown as [string, string, string, string];
    if (SKIPPED.includes(id)) continue;
    let drawing = inner;
    const changes: string[] = [];
    for (const b of BOLDER.filter((x) => x.id === id)) {
      const n = drawing.split(b.from).length - 1;
      if (n !== 1) throw new Error(`${id}: “${b.from}” found ${n} times (BOLDER expects exactly once)`);
      drawing = drawing.replace(b.from, b.to);
      changes.push(b.what);
    }
    const slug = id.slice('icon-'.length);
    const component = `${pascal(slug)}Icon`;
    modules.push({ id, slug, name, component });
    files.set(
      `${slug}.tsx`,
      `${HEADER(`Icon "${name}" (${id}).`)}${changes.length ? `// Bolder for small sizes: ${changes.join('; ')}.\n` : ''}
export function ${component}() {
  return (
    <svg viewBox="0 0 64 64" className="app-icon" aria-hidden="true" focusable="false">
${toJsx(drawing, '      ')}
    </svg>
  );
}
`,
    );
  }
  for (const b of BOLDER) if (!modules.some((x) => x.id === b.id)) throw new Error(`BOLDER names ${b.id}, which is not in the sheet`);

  files.set(
    'index.ts',
    `${HEADER('Every icon of the set, by its slug.')}
import type { ComponentType } from 'react';
${modules.map((x) => `import { ${x.component} } from './${x.slug}';`).join('\n')}
export { AppIconGradients } from './gradients';

/** slug → { the module's name on the sheet, its icon } */
export const APP_ICONS: Record<string, { name: string; Icon: ComponentType }> = {
${modules.map((x) => `  ${/^[a-z]+$/.test(x.slug) ? x.slug : `'${x.slug}'`}: { name: ${JSON.stringify(x.name)}, Icon: ${x.component} },`).join('\n')}
};
`,
  );
  return { files, modules };
}
