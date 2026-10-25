// End-to-end browser tests on the demo database (Phase 2a).
//
//   npm run e2e                 runs every flow (also in CI)
//   npm run e2e:record          also writes the screenshots (1440 px wide) and
//                               one GIF per flow to docs/screens/phase2a/
//
// The global set-up creates a throwaway database whose name ends in _demo,
// loads the demo data with the same loader as `npm run demo:load`, makes the
// demo users (passwords generated, never written to the repository), and
// starts the real server and screens.

import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const record = Boolean(process.env.RECORD);
const localChromium = process.env.CHROMIUM_PATH ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  globalSetup: './globalSetup.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5180',
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath: localChromium, slowMo: record ? 120 : 0 },
    acceptDownloads: true,
    // A failed test keeps what is needed to see the failure: the trace (every step, network call and page
    // snapshot), a screenshot and, in CI, the video. CI uploads them (.github/workflows/ci.yml). Passing tests keep
    // nothing. Video needs Playwright's ffmpeg, which CI installs with the browser; locally the trace shows the same.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: process.env.CI ? 'retain-on-failure' : 'off',
  },
  outputDir: '../../node_modules/.e2e-results',
});
