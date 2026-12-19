// Phase 4b — sales orders and credit control in a real browser, on the demo data.
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase4b/

import { expect, test, type Page } from '@playwright/test';
import { actAs, OUT_4B, saveGif, shot, startRecording, step } from './support.js';

const snap = async (page: Page, name: string) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, name, OUT_4B);
};
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).first().click();

test.describe.configure({ mode: 'serial' });

test('E14 / S02 / S04 — The accepted quotation becomes an order; confirming gives its number', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/quotations?status=accepted');
  await step(page, 'Sales opens the quotation the customer accepted');
  await page.getByRole('searchbox').first().fill('DEMO-PO-118');   // other flows accept quotations too
  await expect(page.locator('table.list tbody tr')).toHaveCount(1);
  await page.locator('table.list tbody tr').first().click();
  await step(page, 'Make the sales order: the lines, the rates and the terms are filled in');
  await page.getByRole('button', { name: 'Make the sales order' }).click();
  await expect(page.getByText(/From quotation QT\/.*accepted by the customer/)).toBeVisible();
  await expect(field(page, 'poNo')).toHaveValue('DEMO-PO-118');
  await field(page, 'poDate').fill('2026-12-10');
  await field(page, 'freightTerms').selectOption({ index: 1 });
  await expect(page.getByLabel('Credit of this plant')).toContainText('Limit');
  await snap(page, '01-form');
  await step(page, 'Save and confirm: the ERP checks what is missing and the customer’s credit, then gives the number');
  await press(page, 'Save and confirm (gives the number)');
  await expect(page.getByRole('heading', { level: 2, name: /SO\/\d\d-\d\d\/\d{4}/ })).toBeVisible();
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
  await saveGif(page, testInfo, 'flow-1-quotation-to-order', OUT_4B);
});

test('H01 — Over the credit limit the order waits; the Accounts head allows it with a reason; Sales confirms it', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'head', '/sales-orders?credit=asked');
  await step(page, 'The Accounts head sees the order that waits for credit');
  await expect(page.locator('.count').first()).toContainText(/^1 /);
  await page.locator('table.list tbody tr').first().click();
  await expect(page.getByLabel('Credit', { exact: true })).toContainText('Over the credit limit');
  await snap(page, '02-credit');
  await step(page, 'They allow this order, up to the amount they see, and write why');
  await press(page, 'Allow this order');
  await page.getByPlaceholder('Why may it go over the limit?').fill('DEMO cheque in hand');
  await page.getByPlaceholder('Why may it go over the limit?').press('Enter');
  if (await page.getByText('DEMO cheque in hand').count() === 0) await page.getByRole('button', { name: 'Allow this order' }).last().click();
  await expect(page.getByText(/allowed up to .*DEMO cheque in hand/)).toBeVisible();
  const address = new URL(page.url()).pathname;
  await actAs(page, 'sales', address);
  await step(page, 'Sales now confirms it, and it gets its number');
  await press(page, 'Confirm the order');
  await press(page, 'Yes, confirm it');
  await expect(page.getByRole('heading', { level: 2, name: /SO\// })).toBeVisible();
  await saveGif(page, testInfo, 'flow-2-credit-approval', OUT_4B);
});

test('N10 / S12 — A bar is kept for an order; the order is amended with a reason and its first version stays', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/sales-orders?q=DEMO-PO-7781');
  await step(page, 'Sales opens a confirmed order and keeps a bar for its first line');
  await page.locator('table.list tbody tr').first().click();
  await field(page, 'keepLine').selectOption('1');
  await page.getByRole('checkbox', { name: /^Keep bar/ }).first().check();
  await press(page, 'Keep 1 bar for this line');
  await expect(page.getByRole('button', { name: 'Release', exact: true })).toBeVisible();
  await step(page, 'The customer wants 8 pieces instead of 6: the order is amended, with the reason');
  await press(page, 'Amend the order');
  await field(page, 'lines.1.quantity').fill('8');
  await field(page, 'reason').fill('DEMO the customer asked for 2 more');
  await press(page, 'Save the amendment');
  await step(page, 'The order is now R1; the first version is kept and the Owners are told');
  await expect(page.getByRole('heading', { level: 2, name: /SO\/.*-R1/ })).toBeVisible();
  await expect(page.getByText(/First version · .*DEMO the customer asked for 2 more/)).toBeVisible();
  await snap(page, '03-view');
  await saveGif(page, testInfo, 'flow-3-keep-and-amend', OUT_4B);
});
