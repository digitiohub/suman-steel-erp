// Phase 4a2 — the enquiry and vendor-reply reader: local rules, no AI. Grades come from the master's spellings and makes
// from earlier quotations, never from a list in here. What is not certain is named in `unclear`: the screen shows the
// line amber and it is not saved until a person has looked at it. A line that is not read at all is handed back too.
// Version 2 (AI reading of photos and scans) only has to add a case to textOfDocument: the rules stay the same.

import ExcelJS from 'exceljs';
import { inflateSync } from 'node:zlib';

export interface GradeSpelling { id: number; code: string; spelling: string }
export interface ReadContext { grades: GradeSpelling[]; makes: string[]; mgShapes: string[] }
export interface ReadLine {
  text: string; gradeId: number | null; grade: string | null; shapeCode: string; dims: Record<string, string>; unit: 'pcs' | 'kg'; quantity: string | null; make: string | null; mg: boolean; unclear: string[];
}

const N = String.raw`(\d+(?:\.\d+)?)`;
const SEP = String.raw`\s*(?:mm|cm|["”]|inch(?:es)?|in)?\s*(?:wide|thick|thk|long|lg|[wtlWTL])?\.?\s*[x×*X]\s*`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "EN-31", "en 31" and "EN31" are one spelling: separators between its letters and digits do not matter. */
const spellingRegex = (s: string) => new RegExp(String.raw`(?<![A-Za-z0-9.])` + [...s.replace(/[\s\-_/]+/g, '')].map(esc).join(String.raw`[\s\-_/]*`) + String.raw`(?![A-Za-z0-9]|\.\d)`, 'i');

/** Hundredths of a millimetre as text; an inch is 25.4 mm exactly. */
function mm(v: string, inch: boolean): string {
  const [w, f = ''] = v.split('.');
  const hundredths = BigInt(w! + f.padEnd(3, '0').slice(0, 3)) * (inch ? 254n : 10n);
  const r = (hundredths + 50n) / 100n;
  const t = `${r / 100n}.${String(r % 100n).padStart(2, '0')}`;
  return t.replace(/\.?0+$/, '');
}
const less = (a: string, b: string) => {
  const u = (x: string) => BigInt(x.split('.')[0]! + (x.split('.')[1] ?? '').padEnd(2, '0'));
  return u(a) < u(b);
};

interface Size { shape: string; dims: Record<string, string>; rest: string; unclear: string[]; found: boolean }
function readSize(line: string): Size {
  let s = line.replace(/[”“″]/g, '"');
  const unclear: string[] = [];
  const inch = /\d\s*(?:"|inch|in\b)/i.test(s);
  if (/\d\s*\/\s*\d+\s*(?:"|inch)/i.test(s)) unclear.push('A size in fractions of an inch: type it in mm.');
  const take = (re: RegExp) => {
    const m = re.exec(s);
    if (m) s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return m;
  };
  const dims: Record<string, string> = {};
  const len = take(new RegExp(String.raw`(?:length|\blen|\blg|\bL)\s*[:=\-]?\s*${N}\s*(mtrs?|meters?|metres?|m\b)?(?:\s*mm)?`, 'i')) ?? take(new RegExp(String.raw`(?<![x×*X]\s{0,3})\b${N}\s*(?:mm\s*)?(mtrs?|meters?|metres?)?\s*(?:long|length)\b`, 'i'));
  if (len) dims.length = len[2] ? mm(String(BigInt(len[1]!.split('.')[0]! + (len[1]!.split('.')[1] ?? '').padEnd(3, '0').slice(0, 3))), false) : mm(len[1]!, inch);
  const out = (shape: string, found = true): Size => ({ shape, dims, rest: s, unclear, found });

  const pipe = /\b(pipe|tube|tubing|hollow)\b/i.test(s);
  if (pipe) {
    const p = take(new RegExp(String.raw`(?:od\s*)?${N}${SEP}${N}(\s*(?:wall|wt|thk|thick)|\s*id)?(?:${SEP}${N})?`, 'i'));
    if (!p) return out('ROUND_PIPE', false);
    dims.od = mm(p[1]!, inch);
    dims.wall = mm(p[2]!, inch);
    if (p[4]) dims.length = mm(p[4], inch);
    unclear.push('Check the pipe: outside diameter and wall thickness.');
    return out('ROUND_PIPE');
  }
  const section = take(new RegExp(String.raw`\b(ismc|channel|ismb|beam|isa|angle)\s*${N}(?:${SEP}${N})?`, 'i'));
  if (section) {
    dims.height = mm(section[2]!, inch);
    unclear.push('Structural section: check the size, and that it is in Products with its weight per metre.');
    return out(/ismc|channel/i.test(section[1]!) ? 'CHANNEL' : /ismb|beam/i.test(section[1]!) ? 'BEAM' : 'ANGLE');
  }
  const round = take(new RegExp(String.raw`(?:\b(?:rd|rnd|round|rounds|dia|diameter|bar dia)\.?|[øØφΦ⌀])\s*[:.\-]?\s*${N}(?:${SEP}${N})?`, 'i')) ?? take(new RegExp(String.raw`${N}\s*(?:mm|")?\s*(?:\b(?:dia|rd|round|diameter)\b\.?|[øØφΦ⌀])(?:${SEP}${N})?`, 'i'));
  if (round) {
    dims.dia = mm(round[1]!, inch);
    if (round[2]) dims.length = mm(round[2], inch);
    return out('ROUND');
  }
  const hex = take(new RegExp(String.raw`\bhex(?:agon)?\s*(?:af)?\s*${N}(?:${SEP}${N})?`, 'i')) ;
  if (hex) {
    dims.af = mm(hex[1]!, inch);
    if (hex[2]) dims.length = mm(hex[2], inch);
    return out('HEX');
  }
  const word = /\bplates?\b/i.test(s) ? 'PLATE' : /\bblocks?\b/i.test(s) ? 'BLOCK' : /\b(?:sq|square)\b/i.test(s) ? 'SQUARE' : 'FLAT';
  const box = take(new RegExp(String.raw`${N}${SEP}${N}(?:${SEP}${N})?(?:\s*(?:mm|"|inch))?`, 'i'));
  if (!box) {
    const sq = word === 'SQUARE' ? take(new RegExp(String.raw`(?:sq|square)\.?\s*${N}(?:\s*mm)?`, 'i')) : null;
    if (sq) dims.side = mm(sq[1]!, inch);
    return out(word, Boolean(sq));
  }
  const [a, b, c] = [mm(box[1]!, inch), mm(box[2]!, inch), box[3] ? mm(box[3], inch) : null];
  if (c === null) {
    if (a === b) return (dims.side = a), out('SQUARE');
    if (word === 'SQUARE') return (dims.side = a), (dims.length = b), out('SQUARE');
    const t = less(a, b) ? a : b;
    dims.thickness = t;
    dims.width = t === a ? b : a;
    return out(word);
  }
  const thk = new RegExp(String.raw`${N}\s*(?:mm)?\s*(?:thk|thick|t)\b`, 'i').exec(box[0]);
  if (a === b && !less(c, a) && !thk) return (dims.side = a), (dims.length = c), out('SQUARE');
  if (thk || (less(c, a) && less(c, b))) {
    const t = thk ? mm(thk[1]!, inch) : c;
    const others = [a, b, c];
    others.splice(others.indexOf(t), 1);
    [dims.width, dims.length] = others as [string, string];
    dims.thickness = t;
  } else {
    [dims.width, dims.thickness, dims.length] = [a, b, c];
    if (less(a, b)) [dims.width, dims.thickness] = [b, a];
    if (less(c, dims.width!)) unclear.push('Check which size is the width, the thickness and the length.');
  }
  return out(word === 'SQUARE' ? 'FLAT' : word);
}

/** The enquiry as lines. A line that names only a grade is a heading: the sizes under it are of that grade. */
export function readEnquiry(text: string, ctx: ReadContext): { lines: ReadLine[]; ignored: string[] } {
  const spellings = [...ctx.grades].sort((x, y) => y.spelling.length - x.spelling.length).map((g) => ({ ...g, re: spellingRegex(g.spelling) }));
  const lines: ReadLine[] = [];
  const ignored: string[] = [];
  let heading: { id: number; code: string } | null = null;
  for (const raw of text.slice(0, 50_000).split(/\r?\n|;/)) {
    const source = raw.replace(/^\s*\[?\d{1,2}[/.]\d{1,2}[/.]\d{2,4},?\s+\d{1,2}:\d{2}[^\]-]{0,12}[\]-]\s*[^:]{1,60}:\s*/, '').trim();
    if (!source) continue;
    let s = source.replace(/^\s*(?:\(?\d{1,3}[).]\s+|[-•*]\s+|item\s*\d+\s*[:.)-]\s*)/i, '').replace(/\b(\d{1,3}),(\d{3})\b/g, '$1$2');
    const grades = new Map<number, string>();
    for (const g of spellings) {
      const m = g.re.exec(s);
      if (!m || /^\d{1,3}$/.test(g.spelling)) continue;
      grades.set(g.id, g.code);
      s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
    }
    const unclear: string[] = [];
    const qty = /\b(?:qty|quantity)\s*[:.=-]?\s*(\d+(?:\.\d+)?)\s*(kgs?|kilos?|mt|tons?|tonnes?)?/i.exec(s) ?? /(\d+(?:\.\d+)?)\s*(?:(kgs?|kilos?|mt|tons?|tonnes?)\b|(?:nos?|pcs?|pieces?|pc|bars?|off)\b\.?)/i.exec(s);
    let unit: 'pcs' | 'kg' = 'pcs';
    let quantity: string | null = null;
    if (qty) {
      s = `${s.slice(0, qty.index)} ${s.slice(qty.index + qty[0].length)}`;
      quantity = qty[1]!;
      if (qty[2]) {
        unit = 'kg';
        if (!/^k/i.test(qty[2])) [quantity, unclear[unclear.length]] = [null, `The quantity is in tonnes (${qty[0].trim()}): type the kg.`];
      } else if (quantity.includes('.')) [quantity, unclear[unclear.length]] = [null, 'The quantity in pieces is a whole number.'];
    }
    const mg = /\b(?:ground|grinding|grind|machined|machining|milled|milling|m\s*&\s*g)\b/i.test(s);
    const make = /\bmake\s*[:-]?\s*([A-Za-z][A-Za-z0-9&. ]{1,40}?)(?=\s*(?:[,/;|]|\d|$))/i.exec(s)?.[1]?.trim() ?? ctx.makes.find((x) => new RegExp(String.raw`(?<![A-Za-z0-9])${esc(x)}(?![A-Za-z0-9])`, 'i').test(s)) ?? null;
    const size = readSize(s);
    if (!size.found && !quantity) {
      if (grades.size === 1) heading = [...grades].map(([id, code]) => ({ id, code }))[0]!;
      else ignored.push(source);
      continue;
    }
    if (!size.found && grades.size === 0 && !/\d\s*(?:mm|")/.test(s)) {
      ignored.push(source);
      continue;
    }
    unclear.push(...size.unclear);
    const [first] = [...grades].map(([id, code]) => ({ id, code }));
    const grade = grades.size === 1 ? first! : grades.size === 0 ? heading : null;
    if (!grade) unclear.unshift(grades.size > 1 ? `Two grades in one line (${[...grades.values()].join(', ')}): choose one.` : 'The grade is not in the master: choose it, or ask an Owner to add this spelling.');
    if (!size.found) unclear.push('The size is not clear: type it.');
    else if (!size.dims.length && unit === 'pcs') unclear.push('The length is missing.');
    if (!quantity && !unclear.some((u) => /quantity/i.test(u))) unclear.push('The quantity is missing.');
    lines.push({ text: source, gradeId: grade?.id ?? null, grade: grade?.code ?? null, shapeCode: size.shape, dims: size.dims, unit, quantity, make, mg: mg && ctx.mgShapes.includes(size.shape), unclear });
  }
  return { lines, ignored };
}

/** The mobile numbers and email addresses in a message: to find the customer by a contact in the master. */
export function contactsIn(text: string): { mobiles: string[]; emails: string[] } {
  const mobiles = [...text.matchAll(/(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{4})[\s-]?(\d{5})(?!\d)/g)].map((m) => m[1]! + m[2]!);
  return { mobiles: [...new Set(mobiles)].slice(0, 20), emails: [...new Set([...text.matchAll(/[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[a-z]{2,}/gi)].map((m) => m[0].toLowerCase()))].slice(0, 20) };
}

// ---------- a vendor's reply, in the labelled format of the request ----------

export interface ReadReply { item: number | null; grade: string | null; size: string | null; rate: string | null; rateBasis: 'per_kg' | 'per_piece' | null; make: string | null; condition: string | null; unclear: string[] }
export interface ReadReplies {
  vendorRef: string | null; broker: string | null; notAvailable: boolean; paymentDays: string | null; brokeragePct: string | null; delivery: string | null; validUntil: string | null; items: ReadReply[]; unclear: string[];
}
const LABELS = /(?<![A-Za-z0-9])(broker|quotation(?:\s*no\.?)?|quote(?:\s*no\.?)?|item\s*\d{0,3}|grade|size|length|qty|quantity|rate|price|make|mill|condition|route|payment(?:\s*terms)?|brokerage|delivery(?:\s*point)?|validity|valid(?:\s*(?:till|until|up\s*to))?)[^\S\n]*[:=][^\S\n]*/gi;

/** The date a rate is held until: "5 days" from today, or a day, month and year. Nothing else is taken. */
export function readValidity(t: string, today: string): string | null {
  const d = /^\s*(\d{1,3})\s*(?:working\s*)?days?\b/i.exec(t);
  if (d) return new Date(Date.parse(`${today}T00:00:00Z`) + Number(d[1]) * 86_400_000).toISOString().slice(0, 10);
  const m = /^\s*(\d{1,2})[\s./-]+(\d{1,2}|[A-Za-z]{3,9})[\s./,-]+(\d{4}|\d{2})\b/.exec(t);
  if (!m) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const month = /^\d/.test(m[2]!) ? Number(m[2]) : months.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
  const iso = `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${String(month).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const t2 = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t2) || new Date(t2).toISOString().slice(0, 10) !== iso ? null : iso;
}

export function readVendorReply(text: string, today: string): ReadReplies {
  const marks = [...text.matchAll(LABELS)].map((m) => ({ key: m[1]!.toLowerCase().replace(/\s+/g, ' '), from: m.index, to: m.index + m[0].length }));
  const out: ReadReplies = { vendorRef: null, broker: null, notAvailable: false, paymentDays: null, brokeragePct: null, delivery: null, validUntil: null, items: [], unclear: [] };
  let cur: ReadReply | null = null;
  const item = (n: number | null): ReadReply => {
    cur = { item: n, grade: null, size: null, rate: null, rateBasis: null, make: null, condition: null, unclear: [] };
    out.items.push(cur);
    return cur;
  };
  marks.forEach((m, i) => {
    const value = text.slice(m.to, marks[i + 1]?.from ?? text.length).split('\n')[0]!.replace(/[\s/·,;|]+$/, '').trim();
    const k = m.key;
    if (k === 'broker') out.broker = value;
    else if (k.startsWith('quot')) out.vendorRef = value || null;
    else if (k.startsWith('item')) item(Number(/\d+/.exec(k)?.[0] ?? 0) || null);
    else if (k === 'grade') (cur && !cur.grade ? cur : item(null)).grade = value || null;
    else if (k === 'size') (cur ?? item(null)).size = value || null;
    else if (k === 'rate' || k === 'price') {
      const it = cur ?? item(null);
      const r = /(?:rs\.?|₹|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:\/-)?\s*(?:(?:per|\/|a)\s*(kg|kgs|kilo|pc|pcs|piece|no|nos)\b)?/i.exec(value);
      if (!r) it.unclear.push('The rate is not clear.');
      else {
        it.rate = r[1]!.replaceAll(',', '');
        if (r[2]) it.rateBasis = /^k/i.test(r[2]) ? 'per_kg' : 'per_piece';
        else it.unclear.push('Is the rate per kg or per piece?');
      }
    } else if (k === 'make' || k === 'mill') (cur ?? item(null)).make = value || null;
    else if (k === 'condition' || k === 'route') (cur ?? item(null)).condition = value || null;
    else if (k.startsWith('payment')) {
      out.paymentDays = /advance|immediate|cash/i.test(value) ? '0' : (/(\d{1,3})\s*(?:days?|d\b)?/i.exec(value)?.[1] ?? null);
      if (out.paymentDays === null) out.unclear.push('The payment days are not clear.');
    } else if (k === 'brokerage') {
      out.brokeragePct = /(\d{1,2}(?:\.\d{1,2})?)\s*%/.exec(value)?.[1] ?? null;
      if (out.brokeragePct === null && !/nil|no\b|none/i.test(value)) out.unclear.push('The brokerage is not a percentage.');
    } else if (k.startsWith('delivery')) out.delivery = value || null;
    else if (k.startsWith('valid')) {
      out.validUntil = readValidity(value, today);
      if (!out.validUntil) out.unclear.push('The validity date is not clear.');
    }
  });
  out.items = out.items.filter((x) => x.rate !== null || x.unclear.length > 0 || x.grade || x.size);
  if (out.items.every((x) => x.rate === null) && /\b(not\s+available|n\/a|out\s+of\s+stock|no\s+stock|regret|not\s+possible)\b/i.test(text)) [out.notAvailable, out.items] = [true, []];
  for (const x of out.items) if (x.rate === null && !x.unclear.length) x.unclear.push('No rate was found.');
  if (!out.notAvailable && out.items.length === 0) out.unclear.push('Nothing was read: type the reply by hand.');
  return out;
}

// ---------- the text of a document ----------

const PHOTO = 'AI reading of photos and scans comes in version 2 — please type the lines. The file stays attached.';
export async function textOfDocument(bytes: Buffer): Promise<{ text: string; message?: string }> {
  if (bytes.subarray(0, 4).toString('latin1') === '%PDF') {
    const text = pdfText(bytes);
    return text ? { text } : { text: '', message: `This PDF has no text that can be read. ${PHOTO}` };
  }
  if (bytes.subarray(0, 2).toString('latin1') === 'PK') return { text: await sheetText(bytes) };
  return { text: '', message: PHOTO };
}

/** Rows as lines. With a heading row, the size columns become one size and the quantity says "nos", as a person would write it. */
async function sheetText(bytes: Buffer): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  const rows: string[][] = [];
  wb.worksheets[0]?.eachRow({ includeEmpty: false }, (r) => rows.length < 1000 && rows.push(Array.from({ length: Math.min(r.cellCount, 30) }, (_, i) => r.getCell(i + 1).text.trim())));
  const head = rows.findIndex((r) => r.some((c) => /^(qty|quantity|nos|pcs)/i.test(c)) && r.some((c) => /grade|material|size|width|dia/i.test(c)));
  if (head < 0) return rows.map((r) => r.filter(Boolean).join(' ')).join('\n');
  const col = (re: RegExp) => rows[head]!.findIndex((c) => re.test(c));
  const [grade, shape, size, w, t, l, dia, qty, unit, rest] = [/grade|material/i, /shape|type/i, /^size/i, /^(w|width)/i, /^(t|thk|thick)/i, /^(l|len|length)/i, /^(dia|ø)/i, /^(qty|quantity|nos|pcs)/i, /^unit/i, /remark|note|process|make/i].map(col) as number[];
  return rows.slice(head + 1).map((r) => {
    const at = (i: number) => (i >= 0 ? (r[i] ?? '') : '');
    const box = [at(w!), at(t!)].filter(Boolean);
    return [at(grade!), at(shape!), at(size!), at(dia!) ? `dia ${at(dia!)}` : '', box.join(' x '), at(l!) ? `${at(size!) || box.length || at(dia!) ? 'length ' : ''}${at(l!)}` : '', at(qty!) ? `${at(qty!)} ${/kg/i.test(at(unit!)) ? 'kg' : 'nos'}` : '', at(rest!)].filter(Boolean).join(' ');
  }).filter(Boolean).join('\n');
}

/**
 * The text layer of a digital PDF.
 * shortcut: reads plain and deflated pages with ordinary or ToUnicode fonts; other PDFs give no text and the person
 * types the lines. Use a PDF library if customers often send ones this cannot read.
 */
export function pdfText(bytes: Buffer): string {
  const raw = bytes.toString('latin1');
  const streams: string[] = [];
  let budget = 20_000_000;
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const from = m.index + m[0].length;
    const end = raw.indexOf('endstream', from);
    if (end < 0 || budget <= 0) continue;
    let body = bytes.subarray(from, end);
    if (/\/FlateDecode/.test(raw.slice(Math.max(0, m.index - 400), m.index))) {
      try {
        body = inflateSync(body, { maxOutputLength: Math.min(budget, 5_000_000), finishFlush: 2 });
      } catch {
        continue;
      }
    }
    budget -= body.length;
    streams.push(body.toString('latin1'));
  }
  const map = new Map<string, string>();
  const uni = (hex: string) => (hex.match(/.{4}/g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  for (const s of streams.filter((x) => x.includes('beginbfchar') || x.includes('beginbfrange'))) {
    for (const b of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const p of b[1]!.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) map.set(p[1]!.toLowerCase(), uni(p[2]!));
    for (const b of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const p of b[1]!.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
        const [lo, hi] = [parseInt(p[1]!, 16), parseInt(p[2]!, 16)];
        const list = p[4]?.match(/<([0-9a-f]+)>/gi)?.map((x) => x.slice(1, -1));
        for (let c = lo; c <= hi && c - lo < 65536; c += 1) map.set(c.toString(16).padStart(p[1]!.length, '0'), list ? uni(list[c - lo] ?? '') : uni((parseInt(p[3]!, 16) + c - lo).toString(16).padStart(p[3]!.length, '0')));
      }
  }
  const shown = (t: string): string => {
    if (t.startsWith('<')) {
      const hex = t.slice(1, -1).replace(/\s/g, '').toLowerCase();
      const wide = map.size > 0 && [...map.keys()][0]!.length === 4;
      return (hex.match(wide ? /.{4}/g : /../g) ?? []).map((h) => map.get(h) ?? (wide ? '' : String.fromCharCode(parseInt(h, 16)))).join('');
    }
    return t.slice(1, -1).replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e: string) => (/[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : ({ n: '\n', r: '', t: ' ', b: '', f: '' } as Record<string, string>)[e] ?? e));
  };
  let out = '';
  for (const s of streams.filter((x) => /\bT[jJ]\b/.test(x))) {
    let y = '';
    for (const op of s.matchAll(/(\[(?:[^\]\\]|\\.)*\]|\((?:[^()\\]|\\.)*\)|<[0-9a-fA-F\s]*>)\s*(TJ|Tj|'|")|([-\d.]+)\s+([-\d.]+)\s+(Td|TD)|(?:[-\d.]+\s+){4}([-\d.]+)\s+([-\d.]+)\s+Tm|\b(T\*|ET)/g)) {
      if (op[1]) {
        const t = op[1].startsWith('[') ? [...op[1].matchAll(/\((?:[^()\\]|\\.)*\)|<[0-9a-fA-F\s]*>|(-?\d+(?:\.\d+)?)/g)].map((p) => (p[1] !== undefined ? (Number(p[1]) < -200 ? ' ' : '') : shown(p[0]))).join('') : shown(op[1]);
        out += t;
      } else if (op[5]) out += /^-?0*(\.0*)?$/.test(op[4]!) ? ' ' : '\n';
      else if (op[7] !== undefined) {
        out += op[7] === y ? ' ' : '\n';
        y = op[7];
      } else if (op[8] === 'T*') out += '\n';
    }
    out += '\n';
  }
  const text = out.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
  // Unreadable glyph codes are not shown to anyone as if they were text.
  const good = (text.match(/[\p{L}\p{N}\s.,:;×xØ()\-/&%₹"'@+*#]/gu) ?? []).length;
  return text.length > 5 && good * 10 >= text.length * 9 ? text : '';
}
