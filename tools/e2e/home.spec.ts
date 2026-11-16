// Step 2h — Home: greeting, chips for what is waiting, and the modules as app tiles in groups.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/step2h/

import { expect, test, type Page } from '@playwright/test';
import { actAs, beat, OUT_2H, saveGif, shot, startRecording, step } from './support.js';
import type { Who } from './globalSetup.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_2H);
const main = (page: Page) => page.getByRole('main');
const tile = (page: Page, name: string) => main(page).locator('a.app-tile', { has: page.locator('.app-tile-name', { hasText: new RegExp(`^${name.replace(/[&]/g, '\\$&')}$`) }) });
const tileNames = async (page: Page) => main(page).locator('a.app-tile .app-tile-name').allTextContents();

/**
 * Every tile, the page it opens, and the server list behind it. The tile's role check is in the screens; the server
 * decides on its own. 2H-02 checks for each role that a tile is shown exactly when the server lets that person read it.
 */
const TILES: { name: string; path: string; heading: string; probe: string | null }[] = [
  { name: 'Requisitions', path: '/requisitions', heading: 'Requisitions', probe: '/requisitions' },
  { name: 'Purchase orders', path: '/purchase-orders', heading: 'Purchase orders', probe: '/purchase-orders' },
  { name: 'GRN', path: '/grns', heading: 'Goods receipts', probe: '/grns' },
  { name: 'Stock', path: '/stock', heading: 'Stock', probe: '/stock' },
  { name: 'Racks', path: '/racks', heading: 'Racks', probe: '/racks' },
  { name: 'Opening stock', path: '/opening-stock', heading: 'Opening stock', probe: '/opening-stock' },
  { name: 'Customers', path: '/customers', heading: 'Customers', probe: '/customers' },
  { name: 'Vendors', path: '/vendors', heading: 'Vendors', probe: '/vendors' },
  { name: 'Products & grades', path: '/products', heading: 'Products', probe: '/products' },
  { name: 'Transporters', path: '/transporters', heading: 'Transporters', probe: '/vendors?type=transporter' },
  { name: 'Dashboard', path: '/dashboard', heading: 'Dashboard', probe: null },
  { name: 'Tax & HSN', path: '/hsn-codes', heading: 'HSN / SAC codes', probe: '/hsn-codes' },
  { name: 'Import from Excel', path: '/import', heading: 'Import from Excel', probe: null },
  { name: 'Approvals', path: '/approvals', heading: 'Approvals', probe: '/approvals' },
  { name: 'Alerts', path: '/alerts', heading: 'Alerts', probe: '/alerts' },
  { name: 'Activity log', path: '/activity-log', heading: 'Activity log', probe: '/activity-log' },
  { name: 'Users & roles', path: '/users', heading: 'Users & roles', probe: '/users' },
  { name: 'Settings', path: '/company', heading: 'Company settings', probe: '/company' },
];

/** What each role sees today (owner's list, Step 2h). Written out so a change in a role is a visible change here. */
const EXPECTED: Record<'owner' | 'purchase' | 'stores' | 'head' | 'viewer', string[]> = {
  owner: TILES.map((t) => t.name),
  purchase: ['Requisitions', 'Purchase orders', 'GRN', 'Stock', 'Racks', 'Vendors', 'Products & grades', 'Transporters', 'Dashboard', 'Tax & HSN', 'Settings'],
  stores: ['Requisitions', 'GRN', 'Stock', 'Racks', 'Opening stock', 'Customers', 'Vendors', 'Products & grades', 'Transporters', 'Dashboard', 'Tax & HSN', 'Import from Excel', 'Settings'],
  head: ['Requisitions', 'Purchase orders', 'GRN', 'Stock', 'Racks', 'Opening stock', 'Customers', 'Vendors', 'Products & grades', 'Transporters', 'Dashboard', 'Tax & HSN', 'Import from Excel', 'Approvals', 'Activity log', 'Users & roles', 'Settings'],
  viewer: ['Requisitions', 'Purchase orders', 'GRN', 'Stock', 'Racks', 'Customers', 'Vendors', 'Products & grades', 'Transporters', 'Dashboard', 'Tax & HSN', 'Settings'],
};

test.describe.configure({ mode: 'serial' });

test('2H-01 — The Owner logs in to Home: greeting, chips for what is waiting, the app tiles in groups; a chip opens its filtered list; the logo brings Home back', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The Owner logs in and lands on Home: a greeting, today’s date, chips for what is waiting, and the app tiles in groups');
  await actAs(page, 'owner', '/');
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await expect(main(page).getByRole('heading', { level: 2, name: /^Good (morning|afternoon|evening), Owner$/ })).toBeVisible();
  await expect(main(page).locator('.tile-group-title')).toHaveText(['Purchase', 'Stock & Operations', 'Masters', 'Control & Accounts']);
  await expect(page.getByRole('navigation', { name: 'What is waiting' }).locator('.chip')).toHaveCount(7);
  await expect(page.getByRole('navigation', { name: 'What is waiting' })).not.toContainText('…');
  await beat(page, 1500);
  await snap(page, '01-home-owner');

  await step(page, 'The chip “Orders waiting for the Owner” opens the order list with only those orders');
  await page.getByRole('navigation', { name: 'What is waiting' }).getByRole('link', { name: /Orders waiting for the Owner/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Purchase orders' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Approval', exact: true }).locator('option:checked')).toHaveText('Waiting for the Owner');

  await step(page, 'The logo at the top brings the Owner back to Home');
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();

  await step(page, 'The tile “Stock” opens the stock list; the side menu still works as before');
  await tile(page, 'Stock').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Stock' })).toBeVisible();
  await expect(page.locator('nav.menu').getByRole('button', { name: 'Stock', exact: true })).toHaveAttribute('aria-current', 'page');
  await saveGif(page, testInfo, 'flow-1-owner-home', OUT_2H);
});

test('2H-02 — Each role sees only the tiles it may open (Owner, Purchase, Stores, Accounts head, View only), and a tile is shown exactly when the server lets that person read its list', async ({ page }) => {
  for (const who of ['owner', 'purchase', 'stores', 'head', 'viewer'] as const satisfies readonly Who[]) {
    await actAs(page, who, '/');
    await expect(main(page).locator('a.app-tile').first()).toBeVisible();
    const shown = await tileNames(page);
    for (const t of TILES.filter((x) => x.probe)) {
      const status = (await page.request.get(t.probe!)).status();
      expect([200, 403], `${who}: ${t.probe} answers ${status}`).toContain(status);
      expect(shown.includes(t.name), `${who}: tile “${t.name}” shown = server lets ${who} read ${t.probe} (${status})`).toBe(status === 200);
    }
    expect(shown, who).toEqual(EXPECTED[who]);
    // A group with no tile for this person is not shown at all; Sales has no built module yet.
    const groups = await main(page).locator('.tile-group-title').allTextContents();
    expect(groups).not.toContain('Sales');
    for (const g of groups) await expect(main(page).getByRole('region', { name: g }).locator('a.app-tile').first()).toBeVisible();
  }
});

test('2H-03 — Every tile opens its page', async ({ page }) => {
  await actAs(page, 'owner', '/');
  for (const t of TILES) {
    await page.goto('/');
    await tile(page, t.name).click();
    await expect(page, t.name).toHaveURL(new RegExp(`${t.path.replace(/[?]/g, '\\?')}$`));
    await expect(page.getByRole('heading', { level: 1, name: t.heading, exact: true }), t.name).toBeVisible();
  }
});

test('2H-04 — Every chip and every red badge is the number of items its list shows', async ({ page }) => {
  await actAs(page, 'owner', '/');
  const chips = page.getByRole('navigation', { name: 'What is waiting' }).locator('.chip');
  await expect(chips.first()).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'What is waiting' })).not.toContainText('…');
  const wanted: Record<string, number> = {};
  for (const c of await chips.all()) {
    const label = ((await c.textContent()) ?? '').replace(/^\d+/, '');
    wanted[label] = Number(await c.getAttribute('data-count'));
  }
  expect(Object.keys(wanted)).toEqual(['Approvals waiting', 'Orders waiting for the Owner', 'Draft purchase orders', 'GRNs waiting for approval', 'Stock with rate pending', 'Pieces with MTC pending', 'Requisitions to order']);
  // Each chip opens its list, and the list shows that many rows.
  for (const label of Object.keys(wanted)) {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'What is waiting' }).getByRole('link', { name: new RegExp(`${label}$`) }).click();
    if (label === 'Approvals waiting') {
      await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
      // The Approvals page lists exactly these: its cards' counts add up to the chip.
      await expect(main(page).locator('h2', { hasText: /^(Customers|Vendors|Vendor bank accounts) \(\d+\)$/ }).first()).toBeVisible();
      const titles = await main(page).locator('h2').allTextContents();
      const fromCards = titles.map((t) => /^(?:Customers|Vendors|Vendor bank accounts) \((\d+)\)$/.exec(t)?.[1]).filter(Boolean).map(Number).reduce((a, b) => a + b, 0);
      const grades = ((await (await page.request.get('/grade-equivalents/waiting')).json()) as { equivalents: unknown[] }).equivalents.length;
      expect(fromCards + grades, label).toBe(wanted[label]);
    } else {
      await expect(main(page).locator('.count'), label).toHaveText(new RegExp(`^${wanted[label]} `));
    }
  }
  // The red badges: the same counts on their tiles (no badge at 0).
  await page.goto('/');
  const badge = async (name: string) => {
    const b = tile(page, name).locator('.tile-badge');
    return (await b.count()) ? Number(await b.getAttribute('data-count')) : 0;
  };
  await expect(page.getByRole('navigation', { name: 'What is waiting' })).not.toContainText('…');
  expect(await badge('Purchase orders'), 'Purchase orders badge = draft orders').toBe(wanted['Draft purchase orders']);
  expect(await badge('GRN'), 'GRN badge = GRNs waiting').toBe(wanted['GRNs waiting for approval']);
  expect(await badge('Requisitions'), 'Requisitions badge = to order').toBe(wanted['Requisitions to order']);
  expect(await badge('Approvals'), 'Approvals badge = approvals waiting').toBe(wanted['Approvals waiting']);
  const unseen = ((await (await page.request.get('/alerts')).json()) as { alerts: unknown[] }).alerts.length;
  expect(await badge('Alerts'), 'Alerts badge = alerts not yet seen').toBe(unseen);
});

test('2H-05 — Stores sees its own Home; on a phone the tiles sit in 4 columns and the chips slide sideways', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Stores logs in: only the tiles Stores may use, and only the chips of lists Stores may read');
  await actAs(page, 'stores', '/');
  await expect(main(page).getByRole('heading', { level: 2, name: /^Good (morning|afternoon|evening), Stores$/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'What is waiting' })).not.toContainText('…');
  await beat(page, 1500);
  await snap(page, '02-home-stores');

  await step(page, 'On a phone: the logo is still the Home button, the chips slide sideways and the tiles sit in 4 columns');
  await page.setViewportSize({ width: 390, height: 844 });
  await actAs(page, 'owner', '/');
  await expect(main(page).locator('a.app-tile').first()).toBeVisible();
  const columns = await main(page).locator('.tile-grid').first().evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
  expect(columns).toBe(4);
  const chips = page.getByRole('navigation', { name: 'What is waiting' });
  expect(await chips.evaluate((c) => c.scrollWidth > c.clientWidth)).toBe(true);
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeVisible();
  await beat(page, 1500);
  await snap(page, '03-home-phone');
  await saveGif(page, testInfo, 'flow-2-stores-and-phone', OUT_2H);
});
