// Helpers for the browser tests: switch between demo users in one page (so
// each flow is one video), pauses for the recordings, and the GIF writer.

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { ROOT, STATE_DIR, type Who } from './globalSetup.js';

export const RECORD = Boolean(process.env.RECORD);
export const OUT = path.join(ROOT, 'docs/screens/phase2a');
/** The owner's field review of 25 Oct 2026 (Phase 2a2) has its own folder. */
export const OUT_2A2 = path.join(ROOT, 'docs/screens/phase2a2');
/** Phase 2b1: HSN/GST, charges and Tally ledgers. */
export const OUT_2B1 = path.join(ROOT, 'docs/screens/phase2b1');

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

/** A pause the viewer of the recording can follow; nothing when only testing. */
export async function beat(page: Page, ms = 700): Promise<void> {
  if (RECORD) await page.waitForTimeout(ms);
}

export async function shot(page: Page, name: string, out = OUT): Promise<void> {
  if (!RECORD) return;
  await mkdir(out, { recursive: true });
  await page.waitForTimeout(250);
  // A full-page screenshot interrupts the screen stream of a recording: pause it around the shot.
  const rec = recordings.get(page);
  await rec?.stop();
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
  if (rec) {
    const last = rec.frames.at(-1);
    await rec.start();
    if (last) rec.frames.push({ data: last.data, at: Date.now() / 1000 });
  }
}

interface Recording {
  frames: { data: Buffer; at: number }[];
  start: () => Promise<void>;
  stop: () => Promise<void>;
}
const recordings = new WeakMap<Page, Recording>();

/** Starts recording the page from the browser's own screen stream (only with RECORD=1). */
export async function startRecording(page: Page): Promise<void> {
  if (!RECORD) return;
  const cdp = await page.context().newCDPSession(page);
  const frames: Recording['frames'] = [];
  cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    frames.push({ data: Buffer.from(f.data, 'base64'), at: f.metadata.timestamp ?? Date.now() / 1000 });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  });
  const rec: Recording = {
    frames,
    start: async () => void (await cdp.send('Page.startScreencast', { format: 'png', maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 })),
    stop: async () => void (await cdp.send('Page.stopScreencast').catch(() => undefined)),
  };
  await rec.start();
  recordings.set(page, rec);
}

/** After a recorded flow: the frames become docs/screens/phase2a/<name>.gif (or another folder), under 3 MB. */
export async function saveGif(page: Page, testInfo: TestInfo, name: string, out = OUT): Promise<void> {
  const rec = recordings.get(page);
  if (!RECORD || !rec || testInfo.status !== 'passed') return;
  await page.waitForTimeout(400);
  await rec.stop();
  if (rec.frames.length === 0) throw new Error('nothing was recorded');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'erp-gif-'));
  const list: string[] = [];
  rec.frames.forEach((f, i) => {
    const file = path.join(dir, `f${String(i).padStart(5, '0')}.png`);
    writeFileSync(file, f.data);
    const next = rec.frames[i + 1]?.at ?? f.at + 1.5;
    list.push(`file '${file}'`, `duration ${Math.max(0.05, Math.min(4, next - f.at)).toFixed(3)}`);
  });
  list.push(`file '${path.join(dir, `f${String(rec.frames.length - 1).padStart(5, '0')}.png`)}'`);
  const listFile = path.join(dir, 'frames.txt');
  writeFileSync(listFile, list.join('\n'));
  await mkdir(out, { recursive: true });
  const target = path.join(out, `${name}.gif`);
  for (const [fps, width, colours] of [[5, 1000, 128], [4, 960, 96], [3, 900, 64], [2, 800, 48]] as const) {
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colours}:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`,
      '-loop', '0', target,
    ]);
    if (statSync(target).size < 3 * 1024 * 1024) return;
  }
  throw new Error(`${name}.gif is still over 3 MB`);
}
