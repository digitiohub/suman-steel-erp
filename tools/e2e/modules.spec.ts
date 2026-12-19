// Phases 4c to 6 — the last modules in a real browser, on the demo data: bars sent to the second branch, a plate laid
// out and weighed, a customer's own material cut and sent back, scrap sold, the GSTR-2B check, the week's payment plan
// and the customer on one page. One recorded flow per module for the owner; each step is captioned.
//
//   npm run e2e          runs them with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase6/

import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { actAs, dbUrl, OUT_MODULES, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_MODULES);
async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}

test('BT04 / BT05 / BT06 — Bars are sent to the second godown and taken in there one by one', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'sales', '/branch-transfers/new');
  await step(page, 'Sales chooses the branch that sends and the branch that receives');
  await page.locator('[name="fromBranchId"]').selectOption({ index: 1 });
  await page.locator('[name="toBranchId"]').selectOption({ label: 'DEMO Vasai godown' });
  await page.locator('[name="vehicleNo"]').fill('MH04DE2211');
  await page.locator('[name="ewayBillNo"]').fill('181234567890');
  await step(page, 'Two bars are ticked and the draft is saved: nobody else can use them now');
  const bars = page.getByRole('checkbox', { name: /^Send / });
  await bars.nth(0).check();
  await bars.nth(1).check();
  await snap(page, 'transfer-1-form');
  await page.getByRole('button', { name: /^Save the draft/ }).click();
  await expect(page.getByRole('heading', { name: 'Draft transfer' })).toBeVisible();
  await step(page, 'The bars are sent: the transfer gets its number and they leave the racks here');
  await page.getByRole('button', { name: 'Send the bars' }).click();
  await page.getByRole('button', { name: 'Yes, send them' }).click();
  await expect(page.getByText('On the way').first()).toBeVisible();
  const url = new URL(page.url()).pathname;

  await actAs(page, 'stores', url);
  await step(page, 'At Vasai, Stores takes in the first bar and chooses its rack');
  await page.getByLabel(/^Rack for /).first().selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Received', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Received', exact: true })).toHaveCount(1);
  await step(page, 'The second bar did not come: Stores reports it, and the Owner is told');
  await page.getByRole('button', { name: 'It did not come' }).click();
  await page.getByLabel(/^What is known about /).fill('DEMO not on the truck');
  await page.getByRole('button', { name: 'Report it missing' }).click();
  await expect(page.getByText('DEMO not on the truck')).toBeVisible();
  await snap(page, 'transfer-2-received');
  await saveGif(page, testInfo, 'flow-6-branch-transfer', OUT_MODULES);
});

test('CT12 — Parts are laid out on a plate, cut and weighed; the left-over goes back to stock', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'purchase', '/nests/new');
  await step(page, 'The plate and the machine are chosen');
  await page.locator('[name="pieceId"]').selectOption({ index: 1 });
  await page.locator('[name="machineId"]').selectOption({ index: 1 });
  if (!(await page.locator('[name="gapMm"]').inputValue())) await page.locator('[name="gapMm"]').fill('3');
  await step(page, 'The order waiting for this steel is added: 4 parts of 200 × 150 mm');
  await expect(page.getByLabel('Add a part from an order').locator('option')).not.toHaveCount(1);
  await page.getByLabel('Add a part from an order').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Show the layout' }).click();
  await step(page, 'The ERP shows where each part fits and how much of the plate is used');
  await expect(page.getByText(/% of the plate is used/)).toBeVisible();
  await snap(page, 'nest-1-layout');
  await page.getByRole('button', { name: /^Save — the plate is kept/ }).click();
  await step(page, 'After cutting, every part, the left-over piece and the scrap are weighed');
  const kg = page.getByLabel(/^Part 1 piece \d+ kg$/);
  await expect(kg).toHaveCount(4);
  for (let i = 0; i < 4; i++) await kg.nth(i).fill('4.700');
  await page.getByRole('button', { name: 'Add a left-over piece' }).click();
  await page.getByLabel('Left over 1 length').fill('180');
  await page.getByLabel('Left over 1 width').fill('400');
  await page.getByLabel('Left over 1 kg').fill('11.300');
  await page.getByLabel('Scrap kg').fill('7.300');
  await page.getByLabel('Operator').selectOption({ index: 1 });
  await page.getByRole('button', { name: /^Save the weights/ }).click();
  await step(page, 'The parts are ready for the order, and the left-over is back in stock with its own number');
  await expect(page.getByText('Back in stock')).toBeVisible();
  await snap(page, 'nest-2-weighed');
  await saveGif(page, testInfo, 'flow-6-plate-layout', OUT_MODULES);
});

test('CT13 — A customer’s own bars are cut and sent back; only the cutting is charged', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'stores', '/customer-material/new');
  await step(page, 'Stores receives a customer’s own bar with the number of their challan');
  await page.locator('[name="customerSiteId"]').selectOption({ label: (await page.locator('[name="customerSiteId"] option').filter({ hasText: 'Kolhapur' }).first().textContent())! });
  await page.locator('[name="theirChallanNo"]').fill('DEMO-OWN-5');
  await page.getByLabel('Line 1 grade').fill('EN31');
  await page.getByLabel('Line 1 size').fill('Ø 60 × 2000');
  await page.getByLabel('Line 1 pieces').fill('1');
  await page.getByLabel('Line 1 kg').fill('44.400');
  await page.getByLabel('Line 1 rack').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Save the receipt' }).click();
  await step(page, 'It stands in its own list: it is not our stock and has no value here');
  await expect(page.getByRole('cell', { name: 'DEMO-OWN-5' })).toBeVisible();
  await snap(page, 'own-1-list');

  await actAs(page, 'sales', '/customer-material');
  await step(page, 'After cutting, the pieces, the left-over and the cutting charge are entered');
  const row = page.getByRole('listitem').filter({ hasText: 'DEMO-PP-77' });
  await row.getByRole('button', { name: 'Enter the cutting' }).click();
  const fill = async (name: string, value: string) => page.getByLabel(name, { exact: true }).fill(value);
  await fill('Cut to', '250 mm');
  await fill('Pieces', '20');
  await fill('Cut kg', '76.800');
  await fill('Left over kg', '15.000');
  await fill('Cutting charge (₹)', '1200.00');
  await page.getByRole('button', { name: 'Save the cutting' }).click();
  await step(page, 'The bars are ticked and sent back on one challan');
  await page.getByLabel(/^Send back EN31 Ø50/).check();
  await page.getByLabel('Vehicle number').fill('MH12AB9876');
  await page.getByRole('button', { name: 'Make the challan back (1)' }).click();
  await step(page, 'The challan lists the pieces; its invoice will have only the cutting charge of ₹1,200');
  await expect(page.getByText('their challan DEMO-PP-77')).toBeVisible();
  await snap(page, 'own-2-challan');
  await saveGif(page, testInfo, 'flow-6-customer-material', OUT_MODULES);
});

test('RM05 / RM06 — Scrap is sold by kg on its own challan', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'sales', '/scrap-sale');
  await step(page, 'Sales chooses the scrap buyer, and sees how much of each scrap there is');
  await page.locator('[name="customerSiteId"]').selectOption({ label: (await page.locator('[name="customerSiteId"] option').filter({ hasText: 'Kolhapur' }).first().textContent())! });
  await step(page, 'The kg on the weighbridge and the rate are typed');
  await page.getByLabel('Alloy steel kg').fill('150.000');
  await page.getByLabel('Alloy steel rate').fill('34.00');
  await snap(page, 'scrap-1-form');
  await page.getByRole('button', { name: 'Save the draft challan' }).click();
  await step(page, 'The draft challan is ready: it is posted and invoiced like any other');
  await expect(page.getByText(/scrap/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Post the challan' })).toBeVisible();
  await snap(page, 'scrap-2-challan');
  await saveGif(page, testInfo, 'flow-6-scrap-sale', OUT_MODULES);
});

test('RP03 — The portal’s GSTR-2B file is set against the purchase bills', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const month = (await rows<{ m: string }>(`SELECT to_char(erp.today_ist(), 'YYYY-MM') AS m`))[0]!.m;
  const gst = (await rows<{ gstin: string; legal_name: string }>(`SELECT gstin, legal_name FROM erp.vendor WHERE gstin IS NOT NULL AND status = 'active' ORDER BY id LIMIT 1`))[0]!;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('B2B');
  ws.addRow(['Goods and Services Tax - GSTR-2B']);
  ws.addRow(['GSTIN of supplier', 'Trade/Legal name', 'Invoice Details', '', '', '', 'Place of supply', 'Supply Attract Reverse Charge', 'Taxable Value (₹)', 'Tax Amount']);
  ws.addRow(['', '', 'Invoice number', 'Invoice type', 'Invoice Date', 'Invoice Value(₹)', '', '', '', 'Integrated Tax(₹)', 'Central Tax(₹)', 'State/UT Tax(₹)', 'Cess(₹)']);
  ws.addRow([gst.gstin, gst.legal_name, 'DEMO-2B-91', 'Regular', `05/${month.slice(5)}/${month.slice(0, 4)}`, '11,800.00', 'Maharashtra', 'No', '10,000.00', 0, '900.00', '900.00', 0]);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'head', '/gst-check');
  await step(page, 'The Accounts head chooses the month and the Excel file from the GST portal');
  await page.getByLabel('Month', { exact: true }).fill(month);
  await page.getByLabel('GSTR-2B file').setInputFiles({ name: `GSTR2B-DEMO-${month}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer) });
  await page.getByRole('button', { name: 'Load the file' }).click();
  await step(page, 'An invoice the vendor filed but nobody entered here is found at once');
  await page.getByRole('button', { name: /\(1\)$/ }).first().click();
  await expect(page.getByText('DEMO-2B-91')).toBeVisible();
  await snap(page, 'gstr2b-1-check');
  await saveGif(page, testInfo, 'flow-6-gstr-2b', OUT_MODULES);
});

test('W13 / W02 / W03 — The week’s plan is made from the bills due; the Owner approves the payments', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'head', '/payments');
  await step(page, 'The Accounts head sees every bill to pay, what is late and the TDS to keep back');
  await page.getByRole('checkbox', { name: /^Pay / }).first().check();
  await snap(page, 'payables-1-list');
  await page.getByRole('button', { name: /^Make the week’s plan/ }).click();
  await step(page, 'The ticked bills become draft payments, one for each vendor');
  await expect(page.getByRole('button', { name: /^Make the week’s plan/ })).toHaveCount(1);
  await actAs(page, 'owner', '/payments');
  await step(page, 'The Owner sees the drafts together and approves them in one press');
  await expect(page.getByRole('button', { name: /^Approve all \d/ })).toBeVisible();
  await snap(page, 'payables-2-approve');
  await saveGif(page, testInfo, 'flow-6-payables', OUT_MODULES);
});

test('CRM — One customer on one page', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const c = (await rows<{ id: number }>(`SELECT s.customer_id::int AS id FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE i.status = 'posted' LIMIT 1`))[0]!;
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'owner', `/customers/${c.id}`);
  await step(page, 'From the customer, Customer 360 opens');
  await page.getByRole('button', { name: 'Customer 360' }).click();
  await step(page, 'What they owe, what they buy, how fast they pay and the next call are on one page');
  await expect(page.getByText('At a glance')).toBeVisible();
  await expect(page.getByText('Owes now')).toBeVisible();
  await snap(page, 'customer360-1');
  await saveGif(page, testInfo, 'flow-6-customer-360', OUT_MODULES);
});

test('M17 — A receipt under the wrong customer is moved, with its number', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  // Its own receipt, between two customers without invoices, cancelled at the end: the other flows never see it.
  const [wrong, right] = await rows<{ id: number; name: string }>(`SELECT id::int AS id, legal_name AS name FROM erp.customer c WHERE status = 'active' AND NOT credit_hold
     AND NOT EXISTS (SELECT 1 FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE s.customer_id = c.id) ORDER BY id LIMIT 2`) as [{ id: number; name: string }, { id: number; name: string }];
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'head', `/receipts/new?customer=${wrong.id}`);
  await step(page, 'A receipt is entered, but the wrong customer was picked');
  await page.locator('[name="amount"]').fill('1500.00');
  await page.locator('[name="utr"]').fill('DEMOMOVE1');
  await page.getByRole('button', { name: 'Save the receipt' }).click();
  await page.getByRole('button', { name: 'Move to the correct customer' }).click();
  await page.locator('[name="customerId"]').selectOption({ value: String(right.id) });
  await page.locator('[name="reason"]').fill('DEMO wrong name picked');
  await step(page, 'They choose the correct customer, type the reason and move it');
  await page.getByRole('button', { name: 'Move it' }).click();
  await step(page, 'The receipt keeps its number; both customers’ statements show the move');
  await expect(page.getByText(`Moved here from ${wrong.name}`)).toBeVisible();
  await snap(page, 'receipt-2-moved');
  await saveGif(page, testInfo, 'flow-6-receipt-move', OUT_MODULES);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByPlaceholder('Why?').fill('DEMO end of the flow');
  await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
  await expect(page.getByText('DEMO end of the flow').first()).toBeVisible();
});

test('A05 — The Accounts head closes last month; the Owner opens it again', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await startRecording(page);
  await actAs(page, 'head', '/months');
  await step(page, 'The Accounts head sees each month and what is still to be posted in it');
  await expect(page.getByRole('button', { name: 'Close', exact: true }).first()).toBeVisible();
  await snap(page, 'month-close-1-list');
  await page.getByRole('button', { name: 'Close', exact: true }).first().click();
  await step(page, 'The question says what closing means; they confirm');
  await page.getByRole('button', { name: 'Yes, close it' }).click();
  await step(page, 'The month is closed: nothing more is entered with a date in it');
  await expect(page.getByText('Closed', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/is closed\.$/)).toHaveCount(0, { timeout: 15_000 });   // the message is gone from the picture
  await snap(page, 'month-close-2-closed');
  await actAs(page, 'owner', '/months');
  await step(page, 'Only the Owner can open it again, with a reason');
  await page.getByRole('button', { name: 'Open again' }).first().click();
  await page.getByPlaceholder('Why?').fill('DEMO a late bank entry');
  await page.getByRole('button', { name: 'Open again' }).first().click();
  await step(page, 'The month is open again, and the reason stays on record');
  await expect(page.getByText('Closed', { exact: true })).toHaveCount(0);
  await saveGif(page, testInfo, 'flow-6-month-close', OUT_MODULES);
});
