// Phase 4a2 — the enquiry reader, makes, sharing, the Vendor RFQ, the pipeline and the sales reports in a real browser.
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase4a2/

import { expect, test, type Page } from '@playwright/test';
import { actAs, OUT_4A2, saveGif, shot, startRecording, step } from './support.js';

const snap = async (page: Page, name: string) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, name, OUT_4A2);
};
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).first().click();
const MESSAGE = 'Dear sir, pls quote\nP20 98 x 48 x 200 ground - 10 nos\nEN-31 rd 50 x 1000, 4 pcs\nEN31 Ø50 x 500\nRegards 90000 00021';

test.describe.configure({ mode: 'serial' });

test('READ — A WhatsApp enquiry is pasted: the customer and the lines are found, the unclear line is amber and is not saved until checked', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales pastes the customer’s WhatsApp message into a new quotation');
  await actAs(page, 'sales', '/quotations/new');
  await press(page, 'Read an enquiry (paste, Excel or PDF)');
  await field(page, 'readText').fill(MESSAGE);
  await press(page, 'Read the lines');
  await expect(page.getByText('3 lines read: 1 to check, marked amber.')).toBeVisible();
  await expect(page.locator('.picked')).toContainText('DEMO Sunrise Moulds');
  await expect(field(page, 'lines.1.width')).toHaveValue('98');
  await expect(page.getByLabel('Line 1 machining', { exact: true })).toBeChecked();
  await expect(field(page, 'lines.2.dia')).toHaveValue('50');
  await snap(page, '01-read');
  await step(page, 'Line 3 is amber: the quantity was missing. The ERP does not guess, and does not save it');
  await press(page, 'Save as a draft');
  await expect(page.getByText(/Line 3: the reader was not sure/)).toBeVisible();
  await field(page, 'lines.3.quantity').fill('6');
  await press(page, 'I have checked this line');
  await step(page, 'With the rates typed, it is saved: three lines in a few seconds');
  await page.getByLabel('Line 1 process').selectOption({ label: 'DEMO Surface grinding' });
  for (const [n, rate] of [[1, '420'], [2, '130'], [3, '130']] as const) await field(page, `lines.${n}.rate`).fill(rate);
  await press(page, 'Save as a draft');
  await expect(page.getByRole('heading', { level: 2, name: /Draft quotation — DEMO Sunrise Moulds/ })).toBeVisible();
  await saveGif(page, testInfo, 'flow-1-read-enquiry', OUT_4A2);
});

test('E10 / E13 — Two makes on one line, the text for WhatsApp, and the make the customer takes', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/quotations/new');
  await step(page, 'The last quotation of this customer is repeated, with its two makes');
  await page.getByRole('searchbox', { name: 'Customer' }).fill('24AAPCP');
  await page.locator('.picker-list [role="option"]').first().click();
  await expect(page.getByLabel('Earlier quotations')).toBeVisible();
  await page.locator('[name="copyFrom"]').selectOption({ index: 2 });
  await press(page, /^Copy \d lines?$/);
  await expect(field(page, 'lines.1.options.1.rate')).toHaveValue('134.50');
  await snap(page, '02-makes');
  await press(page, 'Save and prepare (gives the number)');
  await expect(page.getByText('or make DEMO Mill Two', { exact: false }).first()).toBeVisible();
  await step(page, 'Share on WhatsApp: a short text to copy; both makes are in it, the total counts the first');
  await press(page, 'Share on WhatsApp');
  await expect(field(page, 'shareText')).toHaveValue(/DEMO Mill One ₹128\.00 per kg \/ DEMO Mill Two ₹134\.50 per kg/);
  await snap(page, '03-share');
  await press(page, 'Close');
  await press(page, 'Mark as sent');
  await field(page, 'to').fill('DEMO Purchase desk');
  await press(page, 'It is sent');
  await step(page, 'The customer accepts and takes the second make: only that one goes on to the order');
  await press(page, 'Accepted');
  await field(page, 'make.1').selectOption('2');
  await field(page, 'byName').fill('DEMO Manager');
  await press(page, 'The customer accepted it');
  await expect(page.getByText('Make: DEMO Mill Two')).toBeVisible();
  await expect(page.getByText('or make')).toHaveCount(0);
  await saveGif(page, testInfo, 'flow-2-makes-and-share', OUT_4A2);
});

test('RFQ — From an enquiry, three vendors are asked; a reply is pasted, the true cost compared, one chosen, and the quotation takes its cost', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/enquiries');
  await step(page, 'From the enquiry: Ask vendors. The sizes are read from the message');
  await page.getByRole('row', { name: /DEMO EN31 round 50 mm, 2 pcs/ }).click();
  await press(page, 'Ask vendors');
  await page.getByLabel('DEMO Steel Brokers').check();
  await page.getByLabel('DEMO Konkan Steel Traders').check();
  await press(page, 'Make the RFQ (gives the number)');
  await expect(page.getByRole('heading', { level: 2, name: /RFQ\/\d\d-\d\d\/\d{4}/ })).toBeVisible();
  const text = await page.getByLabel('Message', { exact: true }).textContent();
  for (const secret of ['Sunrise', 'Brokers', 'Konkan']) expect(text).not.toContain(secret);
  await step(page, 'The broker’s reply is pasted as it came; the ERP reads the rate, brokerage, delivery and payment');
  const broker = page.getByLabel('DEMO Steel Brokers', { exact: true });
  await broker.getByRole('button', { name: 'Enter the reply' }).click();
  await broker.locator('[name="replyText"]').fill('Broker: DEMO Steel Brokers / Quotation: AZ-102443 / Grade: EN31 / Rate: 85 per Kg / Make: JSW / Condition: VD Route / Payment Terms: 60 Days / Brokerage: 1% / Delivery: Ex-Taloja');
  await broker.getByRole('button', { name: 'Read the reply' }).click();
  await expect(broker.locator('[name="vendorRef"]')).toHaveValue('AZ-102443');
  await expect(broker.getByText(/Until when is the rate held/)).toBeVisible();
  const later = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  await broker.locator('[name="validUntil"]').fill(later);
  await snap(page, '05-reply');
  await broker.getByRole('button', { name: 'Save the reply' }).click();
  await expect(page.getByLabel('DEMO Steel Brokers', { exact: true }).getByText('Replied')).toBeVisible();
  const trader = page.getByLabel('DEMO Konkan Steel Traders', { exact: true });
  await trader.getByRole('button', { name: 'Enter the reply' }).click();
  await trader.locator('[name="replyText"]').fill('Rate: 92 per kg\nValid: 5 days');
  await trader.getByRole('button', { name: 'Read the reply' }).click();
  await trader.getByRole('button', { name: 'Save the reply' }).click();
  await step(page, 'Landed cost per kg = rate + brokerage + freight: ₹87.35 against ₹92. The lowest is chosen');
  const table = page.getByRole('table', { name: 'Comparison of item 1' });
  await expect(table.getByRole('row', { name: /DEMO Steel Brokers.*₹87\.35.*Lowest/ })).toBeVisible();
  await table.getByRole('row', { name: /DEMO Steel Brokers/ }).getByRole('button', { name: 'Choose' }).click();
  await expect(table.getByText('Chosen')).toBeVisible();
  await page.locator('.card', { hasText: 'Compare: item 1' }).last().scrollIntoViewIfNeeded();
  await shot(page, '06-compare', OUT_4A2);
  await step(page, 'The quotation of this enquiry now shows the vendor’s cost beside the rate (the margin only to Owners)');
  await press(page, 'Back to the enquiry');
  await page.getByRole('link', { name: /^QT\// }).first().click();
  await press(page, 'Make a revision');
  await page.getByPlaceholder('Why does it change?').fill('DEMO new cost');
  await press(page, 'Make a revision');
  await expect(page.getByText('Cost ₹87.35 / kg (Vendor RFQ)')).toBeVisible();
  await saveGif(page, testInfo, 'flow-3-vendor-rfq', OUT_4A2);
});

test('CRM — A card is dragged to Lost: the reason is asked, and the lost report shows it', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'owner', '/pipeline');
  await step(page, 'The pipeline: every enquiry in its column, with its value and the next follow-up');
  const card = page.getByLabel('New', { exact: true }).locator('.card', { hasText: 'DEMO Walk-in, name only' });
  await expect(card).toBeVisible();
  await snap(page, '07-pipeline');
  await step(page, 'One is dragged to Lost: it asks why');
  await card.locator('a').scrollIntoViewIfNeeded();
  await card.dragTo(page.getByLabel('Lost', { exact: true }).locator('h3'), { sourcePosition: { x: 12, y: 12 } });
  await field(page, 'lostReasonId').selectOption({ label: 'Price' });
  await field(page, 'competitorRate').fill('88');
  await page.getByLabel('Mark as lost').getByRole('button', { name: /lost/i }).click();
  await expect(page.getByLabel('Lost', { exact: true }).getByText('DEMO Walk-in, name only')).toBeVisible();
  await step(page, 'The report shows every lost enquiry with its reason and the competitor’s rate');
  await page.goto('/sales-reports?report=lost');
  await expect(page.getByRole('row', { name: /Price DEMO Walk-in, name only.*₹88/ })).toBeVisible();
  await snap(page, '08-lost-report');
  await saveGif(page, testInfo, 'flow-4-pipeline-lost', OUT_4A2);
});

test('CRM — The Owner enters the Ads spend and sees the cost per enquiry', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'owner', '/sales-reports?report=ads');
  await step(page, 'The Owner enters what Google Ads cost this month');
  await field(page, 'adsMonth').fill(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7));
  await field(page, 'adsAmount').fill('20000');
  await press(page, 'Save the spend');
  await step(page, 'Beside each source: enquiries, orders, value, and the cost per enquiry. Only Owners see the spend');
  await expect(page.getByRole('row', { name: /Google Ads.*₹/ })).toBeVisible();
  await snap(page, '09-ads');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toMatch(/^ads-.*\.pdf$/);
  await actAs(page, 'sales', '/sales-reports?report=ads');
  await expect(page.getByRole('row', { name: /Google Ads/ })).toBeVisible();
  await expect(page.getByText('Cost per enquiry')).toHaveCount(0);
  await saveGif(page, testInfo, 'flow-5-ads-report', OUT_4A2);
});
