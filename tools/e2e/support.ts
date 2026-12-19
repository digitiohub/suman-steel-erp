// Helpers for the browser tests: switch between demo users in one page (so
// each flow is one video), and the recordings.
//
// A recorded flow (npm run e2e:record) is made for the owner, who watches it:
//   - each step has a caption bar at the top: step(page, 'Sales asks to make the customer active again');
//   - the video pauses STEP_PAUSE_MS after every step and FINAL_PAUSE_MS on the final result;
//   - text is typed visibly and every button is highlighted before it is clicked;
//   - saveGif writes <name>.gif (under 8 MB), <name>.mp4 and <name>-steps.png, a tall picture
//     strip with one screenshot per step and its caption.
// Only pages being recorded are slowed down; `npm run e2e` (and CI) runs at full speed.

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { ROOT, STATE_DIR, type Who } from './globalSetup.js';

export const RECORD = Boolean(process.env.RECORD);
export const OUT = path.join(ROOT, 'docs/screens/phase2a');
/** The owner's field review of 25 Oct 2026 (Phase 2a2) has its own folder. */
export const OUT_2A2 = path.join(ROOT, 'docs/screens/phase2a2');
/** Phase 2b1: HSN/GST, charges and Tally ledgers. */
export const OUT_2B1 = path.join(ROOT, 'docs/screens/phase2b1');
/** Phase 2b2: grades and products. */
export const OUT_2B2 = path.join(ROOT, 'docs/screens/phase2b2');
/** Step 2r1: the owner's review, batch 1 (contacts, plants, bank accounts in one save; the value font). */
export const OUT_2R1 = path.join(ROOT, 'docs/screens/step2r1');
/** Phase 3a: purchase requisitions and purchase orders. */
export const OUT_3A = path.join(ROOT, 'docs/screens/phase3a');
/** Phase 3b1: goods receipt, racks, stock and opening stock. */
export const OUT_3B1 = path.join(ROOT, 'docs/screens/phase3b1');
/** Phase 3b2: quality check per bar, return challans, MTC, samples, GRN reversal, proposed requisitions. */
export const OUT_3B2 = path.join(ROOT, 'docs/screens/phase3b2');
/** Phase 3c: the purchase bill, the transporter's bill and debit notes. */
export const OUT_3C = path.join(ROOT, 'docs/screens/phase3c');
/** Phase 4a1: enquiries, follow-ups, quotations and the sales settings. */
export const OUT_4A1 = path.join(ROOT, 'docs/screens/phase4a1');
/** Phase 4a2: reader, makes, sharing, Vendor RFQ, pipeline, sales reports. */
export const OUT_4A2 = path.join(ROOT, 'docs/screens/phase4a2');
/** Phase 4b: sales orders and credit control. */
export const OUT_4B = path.join(ROOT, 'docs/screens/phase4b');
/** Phase 6, first slice: the Tally link. */
export const OUT_TALLY = path.join(ROOT, 'docs/screens/tally');
/** Phases 4–5: quotation to receipt. */
export const OUT_SALES = path.join(ROOT, 'docs/screens/phase4');
/** Phases 4c to 6: branches, plate layouts, the customer's own material, scrap sale, GSTR-2B, customer 360, e-invoice, TDS. */
export const OUT_MODULES = path.join(ROOT, 'docs/screens/phase6');
/** Step 2d: the prototype's look on every screen. */
export const OUT_2D = path.join(ROOT, 'docs/screens/step2d');
/** Step 2h: Home with app tiles. */
export const OUT_2H = path.join(ROOT, 'docs/screens/step2h');

export async function actAs(page: Page, who: Who, start = '/'): Promise<void> {
  const state = JSON.parse(readFileSync(path.join(STATE_DIR, `${who}.json`), 'utf8'));
  await page.context().clearCookies();
  await page.context().addCookies(state.cookies);
  await page.goto(start);
  await page.locator('.side-user').waitFor();
}

export function dbUrl(): string {
  return JSON.parse(readFileSync(path.join(STATE_DIR, 'db.json'), 'utf8')).databaseUrl;
}

/** How long a recording stays on the result of each step, and on the final result. */
export const STEP_PAUSE_MS = 2500;
export const FINAL_PAUSE_MS = 4000;
/** Under this size a GIF opens quickly on GitHub and on a phone. */
const GIF_LIMIT = 8 * 1024 * 1024;
const CAPTION_HEIGHT = 56;

/** A short pause inside a step, so the viewer can read a filled form; nothing when only testing. */
export async function beat(page: Page, ms = 700): Promise<void> {
  if (RECORD) await page.waitForTimeout(ms);
}

export async function shot(page: Page, name: string, out = OUT): Promise<void> {
  if (!RECORD) return;
  await mkdir(out, { recursive: true });
  await page.waitForTimeout(250);
  // A full-page screenshot interrupts the screen stream of a recording: pause it around the shot.
  // The reference screenshots are taken without the caption bar.
  const rec = recordings.get(page);
  await rec?.stop();
  if (rec) await page.evaluate(() => document.documentElement.classList.add('e2e-no-caption')).catch(() => undefined);
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
  if (rec) {
    await page.evaluate(() => document.documentElement.classList.remove('e2e-no-caption')).catch(() => undefined);
    const last = rec.frames.at(-1);
    await rec.start();
    if (last) rec.frames.push({ data: last.data, at: Date.now() / 1000 });
  }
}

interface Recording {
  frames: { data: Buffer; at: number }[];
  steps: { caption: string; picture?: Buffer }[];
  /** "Step N — …", as the caption bar shows it. */
  caption: string;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}
const recordings = new WeakMap<Page, Recording>();

// The caption bar and the button highlight live in the page itself, so they are in the video.
// The page asks the test for the current caption at every load, so it survives switching user or page.goto.
const AIDS = `(() => {
  const css = \`
    #e2e-caption { position: fixed; top: 0; left: 0; right: 0; height: ${CAPTION_HEIGHT}px; z-index: 2147483647;
      display: flex; align-items: center; padding: 0 24px; box-sizing: border-box;
      background: #10243e; color: #fff; font: 600 22px/1.2 Nunito, system-ui, sans-serif;
      box-shadow: 0 2px 6px rgba(0,0,0,.25); pointer-events: none; }
    #e2e-caption::before { content: attr(data-caption); }
    html:not(.e2e-no-caption) body { padding-top: ${CAPTION_HEIGHT}px !important; }
    html:not(.e2e-no-caption) .demo-banner { top: ${CAPTION_HEIGHT}px !important; }
    html:not(.e2e-no-caption) .demo-banner ~ .shell { --demo-offset: calc(${CAPTION_HEIGHT}px + var(--demo-height)) !important; }
    html.e2e-no-caption #e2e-caption { display: none; }
    .e2e-pointer { outline: 4px solid #f59e0b !important; outline-offset: 3px !important;
      box-shadow: 0 0 0 9px rgba(245,158,11,.35) !important; transition: none !important; }\`;
  const draw = (text) => {
    if (!document.getElementById('e2e-caption-style')) {
      const style = document.createElement('style');
      style.id = 'e2e-caption-style';
      style.textContent = css;
      document.documentElement.appendChild(style);
    }
    let bar = document.getElementById('e2e-caption');
    if (!text) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'e2e-caption'; document.documentElement.appendChild(bar); }
    // Drawn from an attribute, not as text, so the tests' own text searches never find the caption.
    bar.setAttribute('data-caption', text);
    bar.setAttribute('aria-hidden', 'true');
  };
  window.__e2eCaption = draw;
  const ask = () => { if (window.__e2eCurrentCaption) window.__e2eCurrentCaption().then(draw, () => undefined); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ask); else ask();
})();`;

/** Starts recording the page from the browser's own screen stream (only with RECORD=1). */
export async function startRecording(page: Page): Promise<void> {
  if (!RECORD) return;
  slowDownLocators(page);
  await page.exposeFunction('__e2eCurrentCaption', () => recordings.get(page)?.caption ?? '');
  await page.addInitScript(AIDS);
  const cdp = await page.context().newCDPSession(page);
  const frames: Recording['frames'] = [];
  cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    frames.push({ data: Buffer.from(f.data, 'base64'), at: f.metadata.timestamp ?? Date.now() / 1000 });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  });
  const rec: Recording = {
    frames,
    steps: [],
    caption: '',
    start: async () => void (await cdp.send('Page.startScreencast', { format: 'png', maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 })),
    stop: async () => void (await cdp.send('Page.stopScreencast').catch(() => undefined)),
  };
  await rec.start();
  recordings.set(page, rec);
}

/**
 * Begins the next step of a recorded flow: the step before it is held on screen for
 * STEP_PAUSE_MS and goes into the picture strip, then the caption bar shows
 * "Step N — <caption>". Write the caption in plain English for the owner.
 */
export async function step(page: Page, caption: string): Promise<void> {
  const rec = recordings.get(page);
  if (!RECORD || !rec) return;
  await finishStep(page, rec, STEP_PAUSE_MS);
  rec.steps.push({ caption });
  rec.caption = `Step ${rec.steps.length} — ${caption}`;
  // Shown at once on the open page; a page loading right now asks for it itself.
  await page.evaluate((t) => (window as unknown as { __e2eCaption?: (t: string) => void }).__e2eCaption?.(t), rec.caption).catch(() => undefined);
  await page.waitForTimeout(600);
}

/** Holds the result of the open step on screen, then keeps that picture for the strip. */
async function finishStep(page: Page, rec: Recording, pauseMs: number): Promise<void> {
  const open = rec.steps.at(-1);
  if (!open || open.picture) return;
  await page.waitForTimeout(pauseMs);
  // The current screen, exactly as it is in the video (the caption bar included).
  await rec.stop();
  open.picture = await page.screenshot();
  const last = rec.frames.at(-1);
  await rec.start();
  if (last) rec.frames.push({ data: last.data, at: Date.now() / 1000 });
}

const typeable = new Set(['text', 'search', 'email', 'tel', 'url', 'password', 'number']);
let slowed = false;

/**
 * On a page being recorded, every button or link is highlighted before it is clicked and
 * text is typed key by key, so the viewer can follow. Patched once, for every locator.
 */
function slowDownLocators(page: Page): void {
  if (slowed) return;
  slowed = true;
  const proto = Object.getPrototypeOf(page.locator('body')) as Locator & Record<string, unknown>;
  const original = { click: proto.click, check: proto.check, fill: proto.fill, selectOption: proto.selectOption };
  const recorded = (loc: Locator) => recordings.has(loc.page());
  const highlight = async (loc: Locator) => {
    await loc.scrollIntoViewIfNeeded().catch(() => undefined);
    const lit = await loc.evaluate((el) => el.classList.add('e2e-pointer')).then(() => true, () => false);
    if (!lit) return;
    await loc.page().waitForTimeout(800);
    await loc.evaluate((el) => el.classList.remove('e2e-pointer')).catch(() => undefined);
  };
  proto.click = async function (this: Locator, ...args: Parameters<Locator['click']>) {
    if (recorded(this)) await highlight(this);
    return original.click.apply(this, args);
  };
  proto.check = async function (this: Locator, ...args: Parameters<Locator['check']>) {
    if (recorded(this)) await highlight(this);
    return original.check.apply(this, args);
  };
  proto.selectOption = async function (this: Locator, ...args: Parameters<Locator['selectOption']>) {
    if (recorded(this)) await highlight(this);
    return original.selectOption.apply(this, args);
  };
  proto.fill = async function (this: Locator, value: string, options?: Parameters<Locator['fill']>[1]) {
    if (!recorded(this) || value === '' || value.length > 120) return original.fill.call(this, value, options);
    const kind = await this.evaluate((el) =>
      el instanceof HTMLTextAreaElement ? 'text' : el instanceof HTMLInputElement ? el.type || 'text' : 'other',
    );
    if (kind !== 'text' && !typeable.has(kind)) return original.fill.call(this, value, options);
    await original.fill.call(this, '', options);
    await this.pressSequentially(value, { delay: 55 });
  };
}

/**
 * After a recorded flow: holds the final result on screen, then writes to docs/screens/phase2a/
 * (or another folder) <name>.gif (under 8 MB), <name>.mp4 and <name>-steps.png.
 */
export async function saveGif(page: Page, testInfo: TestInfo, name: string, out = OUT): Promise<void> {
  const rec = recordings.get(page);
  if (!RECORD || !rec || testInfo.status !== 'passed') return;
  if (rec.steps.length === 0) throw new Error(`${name}: describe each step with step(page, '…') so the video and the picture strip have captions.`);
  await finishStep(page, rec, FINAL_PAUSE_MS);
  await rec.stop();
  const stoppedAt = Date.now() / 1000;
  if (rec.frames.length === 0) throw new Error('nothing was recorded');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'erp-gif-'));
  const list: string[] = [];
  rec.frames.forEach((f, i) => {
    const file = path.join(dir, `f${String(i).padStart(5, '0')}.png`);
    writeFileSync(file, f.data);
    const next = rec.frames[i + 1]?.at ?? Math.max(stoppedAt, f.at + FINAL_PAUSE_MS / 1000);
    list.push(`file '${file}'`, `duration ${Math.max(0.04, Math.min(8, next - f.at)).toFixed(3)}`);
  });
  list.push(`file '${path.join(dir, `f${String(rec.frames.length - 1).padStart(5, '0')}.png`)}'`);
  const listFile = path.join(dir, 'frames.txt');
  writeFileSync(listFile, list.join('\n'));
  await mkdir(out, { recursive: true });
  const input = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile];

  // The MP4: full size, smooth, small (the screen is mostly still).
  execFileSync('ffmpeg', [...input, '-vf', 'fps=25,scale=1440:-2:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '26', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(out, `${name}.mp4`)]);

  await writeStrip(page, rec, testInfo.title, path.join(out, `${name}-steps.png`), dir);

  const target = path.join(out, `${name}.gif`);
  for (const [fps, width, colours] of [[6, 1200, 128], [5, 1100, 128], [4, 1000, 96], [3, 960, 64], [2, 900, 64], [2, 800, 48], [1, 800, 48], [1, 720, 32]] as const) {
    execFileSync('ffmpeg', [
      ...input,
      '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colours}:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`,
      '-loop', '0', target,
    ]);
    if (statSync(target).size < GIF_LIMIT) return;
  }
  throw new Error(`${name}.gif is still over 8 MB`);
}

const escapeHtml = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The picture strip: a title, then one card per step (number, caption, screenshot), as one tall PNG. */
async function writeStrip(page: Page, rec: Recording, title: string, target: string, dir: string): Promise<void> {
  const browser = page.context().browser();
  if (!browser) throw new Error('no browser for the picture strip');
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  try {
    const sheet = await context.newPage();
    const cards = rec.steps.map((s, i) => `
      <section class="card">
        <h2><span>${i + 1}</span>${escapeHtml(s.caption)}</h2>
        ${s.picture ? `<img src="data:image/png;base64,${s.picture.toString('base64')}">` : ''}
      </section>`);
    await sheet.setContent(`<!doctype html><html><head><style>
      body { margin: 0; background: #e8ecf1; font-family: Inter, system-ui, sans-serif; color: #10243e; }
      header, .card { width: 1200px; box-sizing: border-box; padding: 20px 28px; }
      header h1 { margin: 0; font-size: 30px; } header p { margin: 6px 0 0; font-size: 18px; color: #44546a; }
      .card h2 { display: flex; align-items: center; gap: 14px; margin: 0 0 12px; font-size: 24px; }
      .card h2 span { flex: none; display: inline-grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; background: #10243e; color: #fff; font-size: 22px; }
      .card img { display: block; width: 1144px; border: 1px solid #b7c2cf; border-radius: 6px; }
    </style></head><body><header><h1>${escapeHtml(title)}</h1><p>${rec.steps.length} steps — read from top to bottom.</p></header>${cards.join('')}</body></html>`);
    // One picture per card, stacked by ffmpeg: a browser cannot take one screenshot this tall.
    const parts = [sheet.locator('header'), ...rec.steps.map((_, i) => sheet.locator('.card').nth(i))];
    const files: string[] = [];
    for (const [i, part] of parts.entries()) {
      const file = path.join(dir, `strip-${String(i).padStart(3, '0')}.png`);
      await part.screenshot({ path: file });
      files.push(file);
    }
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', ...files.flatMap((f) => ['-i', f]),
      '-filter_complex', `${files.map((_, i) => `[${i}:v]`).join('')}vstack=inputs=${files.length}`,
      '-frames:v', '1', target,
    ]);
  } finally {
    await context.close();
  }
}
