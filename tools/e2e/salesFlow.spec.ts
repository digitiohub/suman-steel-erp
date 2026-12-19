// Phases 4–5 — one customer's order through the ERP in a real browser, on the demo data: the accepted quotation becomes
// an order, the order is confirmed, a bar is sent on a challan, its invoice is checked by one person and posted by
// another, and the customer's payment is applied to it. One recorded flow for the owner; each step is captioned.
//
//   npm run e2e          runs it with the other flows (also in CI)
//   npm run e2e:record   also writes the GIF, MP4, picture strip and screenshots to docs/screens/phase4/

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { actAs, dbUrl, OUT_SALES, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_SALES);
async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows[0] as T;
  } finally {
    await c.end();
  }
}

test('E14 / S04 / L05 / I20 / M09 — A quotation becomes an order, is sent on a challan, invoiced with the same number and paid', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await startRecording(page);

  await actAs(page, 'sales', '/quotations');
  await step(page, 'Sales opens the quotation the customer accepted');
  await page.locator('table.list tbody tr').filter({ hasText: 'QT/' }).first().click();
  await expect(page.getByRole('heading', { name: /QT\// })).toBeVisible();
  await snap(page, 'sales-1-quotation');

  await step(page, 'Sales makes the sales order from option A');
  await page.getByRole('button', { name: 'Make the sales order' }).click();
  await expect(page.getByRole('heading', { name: 'Draft sales order' })).toBeVisible();

  await step(page, 'The draft lists what is missing: the customer’s PO or verbal order');
  await expect(page.getByText('Before it can be confirmed')).toBeVisible();
  await page.locator('.view-actions').getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByLabel('Verbal order (no PO)').check();
  await page.locator('[name="verbalBy"]').pressSequentially('DEMO Anil Purchaser', { delay: 30 });
  await page.getByRole('button', { name: 'Save the draft' }).click();

  await step(page, 'Sales confirms the order: it gets its number');
  await page.getByRole('button', { name: 'Confirm the order' }).click();
  await page.getByRole('button', { name: 'Yes, confirm it' }).click();
  await expect(page.getByRole('heading', { name: /SO\// })).toBeVisible();
  const order = (await page.getByRole('heading', { name: /SO\// }).textContent())!.trim();
  await snap(page, 'sales-2-order');

  const site = await one<{ id: number }>(`SELECT o.customer_site_id::int AS id FROM erp.sales_order o WHERE o.number = $1`, [order]);
  await actAs(page, 'sales', `/challans/new?site=${site.id}`);
  await step(page, 'Sales picks a bar from stock for the order line');
  const block = page.locator('.section-block').filter({ hasText: order });
  await block.getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Save the draft challan' }).click();

  await step(page, 'Sales posts the challan: the bar leaves stock and the invoice with the same number is made');
  await page.getByRole('button', { name: 'Post the challan' }).click();
  await page.getByRole('button', { name: 'Yes, post it' }).click();
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
  const challan = (await page.locator('h2 code').textContent())!.trim();
  await snap(page, 'sales-3-challan');

  const inv = await one<{ id: number; total: string; customer: number }>(
    `SELECT i.id::int AS id, (erp.invoice_totals(i.id)).grand_total::text AS total, s.customer_id::int AS customer FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE i.number = $1`, [challan]);
  await actAs(page, 'sales', `/invoices/${inv.id}`);
  await step(page, `Sales checks invoice ${challan} — the challan’s number — and submits it`);
  await expect(page.getByRole('heading', { name: challan })).toBeVisible();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();

  await actAs(page, 'head', `/invoices/${inv.id}`);
  await step(page, 'The Accounts head approves and posts it: it is now owed');
  await page.getByRole('button', { name: 'Approve and post' }).click();
  await page.getByRole('button', { name: 'Yes, post it' }).click();
  await expect(page.getByText('Still owed')).toBeVisible();
  await snap(page, 'sales-4-invoice');

  await actAs(page, 'sales', `/receipts/new?customer=${inv.customer}`);
  await step(page, 'Sales enters the customer’s payment by NEFT');
  await page.locator('[name="amount"]').pressSequentially(inv.total, { delay: 30 });
  await page.locator('[name="utr"]').pressSequentially(`DEMOE2E${Date.now() % 100000}`, { delay: 20 });
  await page.getByRole('button', { name: 'Save the receipt' }).click();

  await step(page, 'The payment is applied to the invoice that matches it exactly');
  await expect(page.getByRole('link', { name: challan })).toBeVisible();
  await snap(page, 'sales-5-receipt');
  await saveGif(page, testInfo, 'flow-4-quotation-to-receipt', OUT_SALES);
});
