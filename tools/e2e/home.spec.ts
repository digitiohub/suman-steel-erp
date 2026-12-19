// Step 2h — Home: greeting, chips for what is waiting, and the modules as app tiles in groups.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/step2h/

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { actAs, beat, dbUrl, OUT_2H, saveGif, shot, startRecording, step } from './support.js';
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
  { name: 'Dashboard', path: '/dashboard', heading: 'Dashboard', probe: null },
  // Phase 4a1.
  { name: 'Enquiries', path: '/enquiries', heading: 'Enquiries', probe: '/enquiries' },
  { name: 'Quotations', path: '/quotations', heading: 'Quotations', probe: '/quotations' },
  // Phases 4–5: sales, dispatch and money.
  { name: 'Sales orders', path: '/sales-orders', heading: 'Sales orders', probe: '/sales-orders' },
  { name: 'Challans', path: '/challans', heading: 'Delivery challans', probe: '/challans' },
  { name: 'Invoices', path: '/invoices', heading: 'Sales invoices', probe: '/invoices' },
  { name: 'Outstanding', path: '/outstanding', heading: 'Outstanding', probe: '/receivables' },
  { name: 'Complaints', path: '/complaints', heading: 'Complaints', probe: '/complaints' },
  // Phase 4a2.
  { name: 'Pipeline', path: '/pipeline', heading: 'Pipeline', probe: '/enquiries/pipeline' },
  { name: 'Vendor RFQ', path: '/rfqs', heading: 'Vendor RFQ', probe: '/rfqs' },
  { name: 'Sales reports', path: '/sales-reports', heading: 'Sales reports', probe: '/sales/reports/conversion' },
  { name: 'My follow-ups', path: '/follow-ups', heading: 'My follow-ups', probe: '/follow-ups' },
  { name: 'Requisitions', path: '/requisitions', heading: 'Requisitions', probe: '/requisitions' },
  { name: 'Purchase orders', path: '/purchase-orders', heading: 'Purchase orders', probe: '/purchase-orders' },
  { name: 'GRN', path: '/grns', heading: 'Goods receipts', probe: '/grns' },
  // Phase 3c: the bills and debit notes show money, so only whoever enters or approves them sees these tiles (RP10).
  { name: 'Purchase bills', path: '/purchase-bills', heading: 'Purchase bills', probe: '/purchase-bills' },
  { name: 'Transporter bills', path: '/transporter-bills', heading: 'Transporter bills', probe: '/transporter-bills' },
  { name: 'Debit notes', path: '/debit-notes', heading: 'Debit notes', probe: '/debit-notes' },
  { name: 'Cutting', path: '/cutting', heading: 'Cutting', probe: '/cutting' },
  { name: 'Job work', path: '/job-work', heading: 'Job work', probe: '/job-work' },
  { name: 'Stock', path: '/stock', heading: 'Stock', probe: '/stock' },
  // Phase 3b2: quality check per bar (every role sees stock, so every role sees the tile).
  { name: 'Quality check', path: '/qc', heading: 'Quality check', probe: '/qc/bars' },
  { name: 'Racks', path: '/racks', heading: 'Racks', probe: '/racks' },
  { name: 'Opening stock', path: '/opening-stock', heading: 'Opening stock', probe: '/opening-stock' },
  { name: 'Customers', path: '/customers', heading: 'Customers', probe: '/customers' },
  { name: 'Vendors', path: '/vendors', heading: 'Vendors', probe: '/vendors' },
  { name: 'Products & grades', path: '/products', heading: 'Products', probe: '/products' },
  { name: 'Transporters', path: '/transporters', heading: 'Transporters', probe: '/vendors?type=transporter' },
  { name: 'Tax & HSN', path: '/hsn-codes', heading: 'HSN / SAC codes', probe: '/hsn-codes' },
  { name: 'Vendor payments', path: '/payments', heading: 'Vendor payments', probe: '/payments' },
  { name: 'Reports', path: '/reports', heading: 'Reports', probe: '/reports' },
  { name: 'Tally link', path: '/tally', heading: 'Tally connection', probe: '/tally/status' },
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
  purchase: ['Dashboard', 'Sales orders', 'Challans', 'Invoices', 'Outstanding', 'Complaints', 'Vendor RFQ', 'Requisitions', 'Purchase orders', 'GRN', 'Purchase bills', 'Transporter bills', 'Debit notes', 'Cutting', 'Job work', 'Stock', 'Quality check', 'Racks', 'Vendors', 'Products & grades', 'Transporters', 'Tax & HSN', 'Vendor payments', 'Reports', 'Tally link', 'Settings'],
  stores: ['Dashboard', 'Sales orders', 'Complaints', 'Requisitions', 'GRN', 'Cutting', 'Job work', 'Stock', 'Quality check', 'Racks', 'Opening stock', 'Customers', 'Vendors', 'Products & grades', 'Transporters', 'Tax & HSN', 'Import from Excel', 'Settings'],
  head: ['Dashboard', 'Sales orders', 'Challans', 'Invoices', 'Outstanding', 'Complaints', 'Requisitions', 'Purchase orders', 'GRN', 'Purchase bills', 'Transporter bills', 'Debit notes', 'Cutting', 'Job work', 'Stock', 'Quality check', 'Racks', 'Opening stock', 'Customers', 'Vendors', 'Products & grades', 'Transporters', 'Tax & HSN', 'Vendor payments', 'Reports', 'Tally link', 'Import from Excel', 'Approvals', 'Activity log', 'Users & roles', 'Settings'],
  viewer: ['Dashboard', 'Challans', 'Invoices', 'Outstanding', 'Complaints', 'Requisitions', 'Purchase orders', 'GRN', 'Cutting', 'Job work', 'Stock', 'Quality check', 'Racks', 'Customers', 'Vendors', 'Products & grades', 'Transporters', 'Tax & HSN', 'Reports', 'Settings'],
};

test.describe.configure({ mode: 'serial' });

test('2H-01 — The Owner logs in to Home: greeting, chips for what is waiting, the app tiles in groups; a chip opens its filtered list; the logo brings Home back', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The Owner logs in and lands on Home: a greeting, today’s date, chips for what is waiting, and the app tiles in groups');
  await actAs(page, 'owner', '/');
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await expect(main(page).getByRole('heading', { level: 2, name: /^Good (morning|afternoon|evening), Owner$/ })).toBeVisible();
  await expect(main(page).locator('.tile-group-title')).toHaveText(['Overview', 'Sales', 'Purchase', 'Stock & Operations', 'Masters', 'Control & Accounts']);
  await expect(page.getByRole('navigation', { name: 'What is waiting' }).locator('.chip')).toHaveCount(25);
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
    // A group with no tile for this person is not shown at all (Stores sees only Complaints under Sales).
    const groups = await main(page).locator('.tile-group-title').allTextContents();
    expect(groups.includes('Sales')).toBe(true);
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
  // 3b2 adds the reversals, the quality-check chips and the proposed requisitions (all an Owner's to act on).
  // Phases 4–5 add what waits in sales, dispatch and money.
  expect(Object.keys(wanted)).toEqual(['Approvals waiting for you', 'Follow-ups due today', 'Quiet customers', 'RFQ replies waiting', 'Low-margin quotations', 'Orders waiting for credit', 'Orders to buy for', 'Invoices waiting for approval', 'Payments waiting for the Owner', 'Draft sales orders', 'Cuts planned or on the floor', 'Draft challans', 'Invoices to check', 'Approved payments to pay', 'Orders waiting for the Owner', 'Draft purchase orders', 'GRNs waiting for approval', 'GRN reversals to decide', 'Bars waiting for QC', 'Bars on QC hold', 'Rejected bars to return', 'Stock with rate pending', 'Pieces with MTC pending', 'Proposed requisitions', 'Requisitions to order']);
  // Each chip opens its list, and the list shows that many rows.
  for (const label of Object.keys(wanted)) {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'What is waiting' }).getByRole('link', { name: new RegExp(`${label}$`) }).click();
    if (label === 'Approvals waiting for you') {
      await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
      // The Approvals page lists these: its cards' counts add up to the chip, less this person's own requests
      // (the page says "someone else approves it" for those).
      await expect(main(page).locator('h2', { hasText: /^(Customers|Vendors|Vendor bank accounts) \(\d+\)$/ }).first()).toBeVisible();
      const titles = await main(page).locator('h2').allTextContents();
      const fromCards = titles.map((t) => /^(?:Customers|Vendors|Vendor bank accounts) \((\d+)\)$/.exec(t)?.[1]).filter(Boolean).map(Number).reduce((a, b) => a + b, 0);
      const grades = ((await (await page.request.get('/grade-equivalents/waiting')).json()) as { equivalents: unknown[] }).equivalents.length;
      const own = await main(page).getByText('Your own request: someone else approves it.').count();
      expect(fromCards - own + grades, label).toBe(wanted[label]);
    } else {
      await expect(main(page).locator('.count'), label).toHaveText(new RegExp(`^${wanted[label]} `));
    }
  }
  // The Owner's red badges: what waits for an Owner to act on (2H-06 checks every role).
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'What is waiting' })).not.toContainText('…');
  expect(await badge(page, 'Purchase orders'), 'Owner: Purchase orders badge = orders waiting for the Owner').toBe(wanted['Orders waiting for the Owner']);
  expect(await badge(page, 'GRN'), 'Owner: GRN badge = GRNs waiting for approval').toBe(wanted['GRNs waiting for approval']);
  expect(await badge(page, 'Requisitions'), 'Owner: Requisitions badge = to order').toBe(wanted['Requisitions to order']);
  expect(await badge(page, 'Approvals'), 'Owner: Approvals badge = the chip').toBe(wanted['Approvals waiting for you']);
});

/** The badge on a tile: its number, or 0 when the tile has no badge. */
async function badge(page: Page, name: string): Promise<number> {
  const b = tile(page, name).locator('.tile-badge');
  return (await b.count()) ? Number(await b.getAttribute('data-count')) : 0;
}

/**
 * The badge rule (owner, 16 Nov 2026): the red number counts what waits for THIS person to act on. For each role, the
 * list and filter each badge counts; a tile not named has no badge for that role (Stock never has one).
 */
const BADGES: Record<'owner' | 'purchase' | 'stores' | 'head' | 'viewer', Record<string, string>> = {
  owner: { 'Purchase orders': '/purchase-orders?approval=pending', Requisitions: '/requisitions?status=to_order', GRN: '/grns?status=waiting', Approvals: 'approvals', Alerts: 'alerts', 'Quality check': '/qc/bars?status=waiting', Enquiries: '/enquiries?status=new', 'My follow-ups': '/follow-ups?whose=mine', 'Sales orders': '/sales-orders?credit=asked', 'Vendor RFQ': '/rfqs?status=waiting' },
  purchase: { 'Purchase orders': '/purchase-orders?status=draft', Requisitions: '/requisitions?status=to_order', GRN: '/grns?status=draft', 'Sales orders': '/sales-orders?buy=yes', 'Vendor RFQ': '/rfqs?status=waiting' },
  stores: { Requisitions: '/requisitions?status=draft', GRN: '/grns?status=draft', 'Quality check': '/qc/bars?status=waiting' },
  head: { Requisitions: '/requisitions?status=draft', GRN: '/grns?status=draft', Approvals: 'approvals', 'Sales orders': '/sales-orders?credit=asked' },
  viewer: {},
};

test('2H-06 — Each tile’s red number is what waits for THIS person: the Owner sees orders waiting for approval, Purchase its draft orders, Stores its draft requisitions and GRNs; nobody counts their own requests; Stock has no badge', async ({ page }) => {
  // One request made by the Owner: it waits for another Owner, never for the one who made it.
  const db = new pg.Client({ connectionString: dbUrl() });
  await db.connect();
  const ownerId = (await db.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE email = 'owner@example.test'`)).rows[0]!.id;
  const vendorId = (await db.query<{ id: string }>(`SELECT id FROM erp.vendor ORDER BY id LIMIT 1`)).rows[0]!.id;
  const req = (await db.query<{ id: string }>(
    `INSERT INTO erp.change_request (entity, entity_id, kind, proposed, reason, requested_by) VALUES ('vendor', $1, 'other', '{}', 'DEMO request by the Owner (test 2H-06)', $2) RETURNING id`,
    [vendorId, ownerId],
  )).rows[0]!.id;
  try {
    for (const who of ['owner', 'purchase', 'stores', 'head', 'viewer'] as const) {
      await actAs(page, who, '/');
      await expect(main(page).locator('a.app-tile').first()).toBeVisible();
      await page.waitForFunction(() => ![...document.querySelectorAll('.chip-count')].some((c) => c.textContent === '…'));
      await page.waitForTimeout(300);
      const expected = BADGES[who];
      const shown = await tileNames(page);
      for (const name of shown) {
        const source = expected[name];
        let want = 0;
        if (source === 'alerts') want = ((await (await page.request.get('/alerts')).json()) as { alerts: unknown[] }).alerts.length;
        else if (source === 'approvals') {
          const a = (await (await page.request.get('/approvals')).json()) as { me: number } & Record<string, { requestedById?: number }[] | number>;
          want = ['customerRequests', 'vendorRequests', 'bankAccounts'].flatMap((k) => (a[k] as { requestedById?: number }[] | undefined) ?? []).filter((r) => r.requestedById !== a.me).length;
          const eq = await page.request.get('/grade-equivalents/waiting');
          if (eq.ok()) want += ((await eq.json()) as { equivalents: unknown[] }).equivalents.length;
        } else if (source) want = ((await (await page.request.get(`${source}&pageSize=5`)).json()) as { total: number }).total;
        expect(await badge(page, name), `${who}: ${name} badge = ${source ?? 'none'}`).toBe(want);
      }
      expect(await badge(page, 'Stock'), `${who}: Stock has no badge`).toBe(0);
    }
    // The Owner's own request is on the Owner's Approvals page ("someone else approves it") and is NOT in the badge:
    // the badge above was checked against the list without it.
    await actAs(page, 'owner', '/approvals');
    await expect(page.getByText('Your own request: someone else approves it.').first()).toBeVisible();
  } finally {
    await db.query(`UPDATE erp.change_request SET status = 'withdrawn' WHERE id = $1`, [req]);
    await db.end();
  }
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
