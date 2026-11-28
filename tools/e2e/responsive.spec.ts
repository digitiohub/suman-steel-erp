// Every main screen fits a phone (390 px) and a tablet (768 px) without sideways scrolling of the page, and its
// controls can be touched: buttons and fields are at least 40 px tall on a phone. A wide table scrolls inside its own box.
//   npm run e2e:record  also writes a picture of each screen at each width to docs/screens/responsive/

import { expect, test } from '@playwright/test';
import path from 'node:path';
import { actAs, shot } from './support.js';
import { ROOT } from './globalSetup.js';

const OUT = path.join(ROOT, 'docs/screens/responsive');
const SCREENS = ['/', '/dashboard', '/customers', '/vendors', '/products', '/requisitions', '/requisitions/new', '/purchase-orders', '/purchase-orders/new', '/grns', '/grns/new',
  '/stock', '/qc', '/vendor-returns', '/purchase-bills', '/purchase-bills/new', '/transporter-bills', '/debit-notes', '/debit-notes/new', '/approvals', '/activity-log', '/users'];

for (const [label, size] of [['phone', { width: 390, height: 844 }], ['tablet', { width: 768, height: 1024 }], ['desktop', { width: 1440, height: 900 }]] as const) {
  test(`Responsive — ${label}: no screen scrolls sideways and phone controls are touch-sized`, async ({ page }) => {
    await page.setViewportSize(size);
    await actAs(page, 'owner', '/');
    const problems: string[] = [];
    for (const url of SCREENS) {
      await page.goto(url);
      await page.locator('.main').waitFor();
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const wide = document.documentElement.scrollWidth - window.innerWidth;
        const culprit = wide > 1 ? [...document.querySelectorAll<HTMLElement>('.main *')].find((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.table-scroll,.lines-scroll'))?.className : '';
        const small = [...document.querySelectorAll<HTMLElement>('.main button, .main input:not([type=checkbox]):not([type=radio]), .main select')]
          .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 40).length;
        return { wide, culprit, small };
      });
      if (r.wide > 1) problems.push(`${url}: page is ${r.wide}px wider than the screen (${r.culprit || 'unknown'})`);
      if (label === 'phone' && r.small > 0) problems.push(`${url}: ${r.small} controls under 40 px tall`);
      await shot(page, `${label}${url.replace(/\//g, '-') || '-home'}`, OUT);
    }
    expect(problems).toEqual([]);
  });
}
