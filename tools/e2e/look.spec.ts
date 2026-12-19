// Step 2d — the prototype's look on every screen. The look changes nothing a person may do: these flows check the
// frame (menu, header, page heading, module tabs, Dashboard counts, phone menu) and take the pictures for the owner.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIF, MP4, picture strip and screenshots to docs/screens/step2d/

import { expect, test, type Page } from '@playwright/test';
import { actAs, beat, OUT_2D, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_2D);
const menu = (page: Page) => page.locator('nav.menu');

test.describe.configure({ mode: 'serial' });

test('2D-01 — The Owner sees the Dashboard, the honeycomb menu in the prototype’s group order, Customers, a new vendor form and Purchase orders', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The login page: logo, company name and tagline, the DEMO banner on top');
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'SUMAN STEELS logo' })).toBeVisible();
  await snap(page, '01-login');

  await step(page, 'The Owner opens the Dashboard: status lines, the navy summary banner and the count tiles');
  await actAs(page, 'owner', '/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  const banner = page.getByRole('region', { name: 'Main counts' });
  await expect(banner).toContainText('Active customers');
  await expect(banner).not.toContainText('…');
  // Menu groups in the prototype's order; only groups with a built module.
  await expect(menu(page).locator('.menu-heading')).toHaveText(['Sales', 'Purchase', 'Inventory', 'Logistics', 'Masters', 'Finance', 'Control centre', 'Accounts / Tax & compliance', 'Administration']);
  await expect(page.getByRole('banner')).toContainText('SUMAN STEELS INDIA LLP');
  await expect(page.getByRole('banner')).toContainText('TOOL · ALLOY · DIE STEEL');
  await beat(page, 1200);
  await snap(page, '02-dashboard');

  await step(page, 'A count tile opens its list: “Active customers” opens Customers, with the module tabs under the heading');
  await page.getByRole('button', { name: /^Active customers/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
  await expect(menu(page).locator('button.active')).toHaveText('Customers');
  const tabs = page.getByRole('navigation', { name: 'Customers pages' });
  await expect(tabs.getByRole('link')).toHaveText(['Customer list', 'New customer', 'Import from Excel']);
  await expect(tabs.getByRole('link', { name: 'Customer list' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/\d+ customers/)).toBeVisible();
  await snap(page, '03-customers');

  await step(page, 'Opening one customer adds its own tab; the record keeps its tabs Details, Plants and History');
  await page.getByRole('searchbox').fill('Bhosari');
  await page.getByRole('cell', { name: /DEMO Pune Precision Dies Pvt Ltd 2 plants/ }).click();
  await expect(page.getByRole('tab', { name: 'Details' })).toBeVisible();
  await expect(tabs.locator('[aria-current="page"]')).toHaveText('Customer');
  await snap(page, '04-customer-card');

  await step(page, 'Vendors → New vendor: each section is a card with a navy number and a red heading');
  await menu(page).getByRole('button', { name: 'Vendors', exact: true }).click();
  await page.getByRole('navigation', { name: 'Vendors pages' }).getByRole('link', { name: 'New vendor' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Add a vendor' })).toBeVisible();
  await expect(page.locator('fieldset.section').first()).toBeVisible();
  await snap(page, '05-vendor-new-form');

  await step(page, 'Purchase orders: the list with its filters, and the tabs Order list and New order');
  await menu(page).getByRole('button', { name: 'Purchase orders', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Purchase orders pages' }).getByRole('link')).toHaveText(['Order list', 'New order']);
  await expect(page.locator('main table tbody tr').first()).toBeVisible();
  await snap(page, '06-purchase-orders');
  await saveGif(page, testInfo, 'flow-1-owner-tour', OUT_2D);
});

test('2D-02 — The menu shows only what each person may open: Sales sees no Users & roles or Numbering, but keeps Change my password', async ({ page }) => {
  await actAs(page, 'sales', '/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(menu(page).getByRole('button', { name: 'Users & roles' })).toHaveCount(0);
  await expect(menu(page).getByRole('button', { name: 'Numbering' })).toHaveCount(0);
  await expect(menu(page).getByRole('button', { name: 'Change my password' })).toBeVisible();
  // A page the role may not open shows Home instead (Step 2h; it was the Dashboard): the server refuses the data anyway.
  await page.goto('/users');
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  // The Dashboard counts only lists this role may read: order counts exactly when the menu offers Purchase orders.
  await page.goto('/dashboard');
  const counts = page.getByRole('region', { name: 'Main counts' });
  await expect(counts).not.toContainText('…');
  const mayReadOrders = (await menu(page).getByRole('button', { name: 'Purchase orders', exact: true }).count()) === 1;
  expect((await counts.textContent())?.includes('Orders waiting for the Owner')).toBe(mayReadOrders);
  expect((await counts.textContent())?.includes('Active customers')).toBe((await menu(page).getByRole('button', { name: 'Customers', exact: true }).count()) === 1);
});

test('2D-03 — On a phone the side menu folds behind the ☰ button and closes after choosing a page', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await startRecording(page);
  await step(page, 'On a phone the page uses the full width; the menu is behind the ☰ button');
  await actAs(page, 'owner', '/customers');
  await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
  await expect(menu(page)).not.toBeInViewport();
  await snap(page, '07-phone-customers');

  await step(page, 'The ☰ button opens the honeycomb menu over the page');
  await page.getByRole('button', { name: 'Open the menu' }).click();
  await expect(menu(page)).toBeInViewport();
  await beat(page, 1000);
  await snap(page, '08-phone-menu-open');

  await step(page, 'Choosing Purchase orders opens it and folds the menu away');
  await menu(page).getByRole('button', { name: 'Purchase orders', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Purchase orders' })).toBeVisible();
  await expect(menu(page)).not.toBeInViewport();
  await snap(page, '09-phone-purchase-orders');
  await saveGif(page, testInfo, 'flow-2-phone-menu', OUT_2D);
});

test('2D-04 — Each Dashboard tile opens its list already filtered exactly as counted (same number); the filter can be cleared (Codex review)', async ({ page }) => {
  const tiles: [tile: string, box: string, chosen: string, heading: string][] = [
    ['Orders waiting for the Owner', 'Approval', 'Waiting for the Owner', 'Purchase orders'],
    ['Draft purchase orders', 'Status', 'Draft', 'Purchase orders'],
    ['Requisitions to order', 'Status', 'Still to order', 'Requisitions'],
    ['Active customers', 'Status', 'Active', 'Customers'],
    ['Active vendors', 'Status', 'Active', 'Vendors'],
    ['Active products', 'Show', 'Active', 'Products'],
  ];
  await actAs(page, 'owner', '/dashboard');
  for (const [tile, box, chosen, heading] of tiles) {
    await page.goto('/dashboard');
    const button = page.getByRole('button', { name: new RegExp(`^${tile}`) });
    await expect(button.locator('.kpi-value')).toHaveText(/^\d+$/);
    const counted = Number(await button.locator('.kpi-value').textContent());
    await button.click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    const filter = page.getByRole('combobox', { name: box, exact: true });
    await expect(filter.locator('option:checked'), `${tile}: the list starts with the tile's filter`).toHaveText(chosen);
    await expect(page.locator('main .count'), `${tile}: the list shows the rows counted`).toHaveText(new RegExp(`^${counted} `));
    // The person clears the filter: every row is back, and the address no longer names the filter.
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(filter.locator('option:checked')).toHaveText('All');
    await expect(page).toHaveURL(/^[^?]*$/);
    await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
  }
  // Choosing the list from the menu always starts it with no filter.
  await page.goto('/purchase-orders?approval=pending');
  await expect(page.getByRole('combobox', { name: 'Approval', exact: true }).locator('option:checked')).toHaveText('Waiting for the Owner');
  await page.locator('nav.menu').getByRole('button', { name: 'Purchase orders', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Approval', exact: true }).locator('option:checked')).toHaveText('All');
});
