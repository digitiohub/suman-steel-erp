// Users & roles: the Owner sees a new set-up link, disables a user and enables them again, and resetting a login asks
// for the Owner's own code. (A full reset with a correct code is in server/test/users.test.ts.)
//
//   npm run e2e

import { expect, test, type Page } from '@playwright/test';
import { actAs } from './support.js';

const card = (page: Page, title: string) => page.locator('section.card', { has: page.getByRole('heading', { name: title, exact: true }) });

test('Users — the Owner sees a new set-up link, disables a user and enables them again; a login reset needs his own code', async ({ page }) => {
  await actAs(page, 'owner', '/users');
  const add = card(page, 'Add a user');
  await add.getByLabel('Full name').fill('DEMO Temp Helper');
  await add.getByLabel('User name').fill('temphelper');
  await add.getByLabel('View only').check();
  await add.getByRole('button', { name: 'Add user and make a set-up link' }).click();
  await expect(add.locator('.secret')).toContainText('/setup/');

  const row = page.getByRole('row', { name: /DEMO Temp Helper/ });
  await row.getByRole('button', { name: 'Manage' }).click();
  const manage = card(page, 'Manage DEMO Temp Helper');
  await manage.getByRole('button', { name: 'Make a new set-up link' }).click();
  await expect(manage.locator('.notice')).toContainText(/New link \(works once, until .+\): http\S+\/setup\//);

  await manage.getByPlaceholder('Reason (required)').fill('Trial over');
  await manage.getByRole('button', { name: 'Disable user' }).click();
  await expect(row).toContainText('Disabled: Trial over');
  await expect(manage.getByRole('button', { name: 'Disable user' })).toHaveCount(0);

  await manage.getByPlaceholder('Reason (required)').fill('Trial extended');
  await manage.getByRole('button', { name: 'Enable user' }).click();
  await expect(manage.locator('.notice')).toHaveText('User enabled again.');
  await expect(row).toContainText('Waiting for set-up');

  // Someone who already has a password: the reset is offered, and refused without the Owner's own current code.
  await page.getByRole('row', { name: /DEMO Sales/ }).getByRole('button', { name: 'Manage' }).click();
  const sales = card(page, 'Manage DEMO Sales');
  const reset = sales.locator('.row', { has: page.getByRole('button', { name: 'Reset login and make a new set-up link' }) });
  await reset.getByPlaceholder('Your 6-digit code').fill('000000');
  await reset.getByRole('button', { name: 'Reset login and make a new set-up link' }).click();
  await expect(sales.getByText('Your own 2-step code is wrong.')).toBeVisible();
  await expect(page.getByRole('row', { name: /DEMO Sales/ })).toContainText('Active');
});
