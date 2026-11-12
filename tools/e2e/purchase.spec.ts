// Phase 3a — purchase requisitions and purchase orders, in a real browser on the demo data. Five recorded flows for
// the owner, then every other new button pressed once and its result checked on screen.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase3a/

import { expect, test, type Page } from '@playwright/test';
import { actAs, beat, OUT_3A, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_3A);

async function menu(page: Page, label: string): Promise<void> {
  await page.locator('nav.menu').getByRole('button', { name: label, exact: true }).click();
}
async function openRow(page: Page, text: string | RegExp): Promise<void> {
  await page.getByRole('row').filter({ hasText: text }).first().click();
}
async function withReason(page: Page, label: string, reason: string): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).first().click();
  const box = page.locator('.reason-box', { has: page.getByRole('textbox', { name: `Reason: ${label}` }) });
  await box.getByRole('textbox').fill(reason);
  await box.getByRole('button', { name: label, exact: true }).click();
  await expect(box).toHaveCount(0);
}
async function pick(page: Page, name: string, textStart: string): Promise<void> {
  const el = page.locator(`[name="${name}"]`);
  await el.locator('option').filter({ hasText: textStart }).first().waitFor({ state: 'attached' });
  const options = await el.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })));
  const hit = options.find((o) => o.text.startsWith(textStart));
  if (!hit) throw new Error(`no option starting “${textStart}” in ${name}`);
  await el.selectOption(hit.value);
}

test.describe.configure({ mode: 'serial' });

let flowRequisition = '';

test('R01 / R02 / R07 — Stores raises a requisition for two products, saves it as a draft, then submits it: it gets its PR number, no approval needed', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Stores opens Requisitions: drafts, submitted, partly ordered and closed requisitions');
  await actAs(page, 'stores', '/');
  await menu(page, 'Requisitions');
  await expect(page.getByRole('row').filter({ hasText: 'Partly ordered' }).first()).toBeVisible();
  await snap(page, '01-requisitions-list');

  await step(page, 'Stores raises a requisition: 750 kg of EN31 Ø50 and 300 kg of P20 flat, for stock, with the dates needed');
  await page.getByRole('button', { name: 'Raise a requisition' }).click();
  await pick(page, 'lines.0.productId', 'EN31 Round Ø50');
  await page.locator('[name="lines.0.quantity"]').fill('750');
  await page.getByRole('button', { name: 'Add a line' }).click();
  await pick(page, 'lines.1.productId', 'P20 Flat 100 × 50');
  await page.locator('[name="lines.1.quantity"]').fill('300.5');
  await page.locator('[name="note"]').fill('DEMO Stock running low before Diwali');
  await expect(page.locator('tr', { has: page.locator('[name="lines.1.quantity"]') })).toContainText('kg');
  await snap(page, '02-requisition-form');
  await beat(page);

  await step(page, 'Saved as a draft: no number yet; it can still be changed');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { name: 'Draft requisition' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toBeVisible();

  await step(page, 'Stores submits it: it takes the next number PR/26-27/… — no approval while the Owners do the buying');
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page.locator('.notice')).toContainText(/Submitted as PR\/\d\d-\d\d\/\d{4}/);
  // The notice shows before the page has reloaded the requisition: wait for the heading to carry the number.
  await expect(page.locator('.view-head h2')).toHaveText(/^PR\/\d\d-\d\d\/\d{4}$/);
  flowRequisition = (await page.locator('.view-head h2').innerText()).trim();

  await step(page, 'Each line shows being ordered, ordered, received and the balance still to order');
  await expect(page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' })).toContainText('750 kg');
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0);
  await snap(page, '03-requisition-submitted');
  await saveGif(page, testInfo, 'flow-1-raise-and-submit-requisition', OUT_3A);
});

test('R05 / O01 — Purchase makes one order from two requisitions: the rate starts blank, the last order’s vendor, rate and date are shown beside it; Confirm gives the PO number', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Purchase opens Purchase orders and starts a new order for DEMO Mumbai Alloys (Maharashtra: CGST + SGST)');
  await actAs(page, 'purchase', '/');
  await menu(page, 'Purchase orders');
  await page.getByRole('button', { name: 'Make a purchase order' }).click();
  await pick(page, 'vendorId', 'DEMO Mumbai Alloys');
  await expect(page.locator('select[name="vendorId"] option', { hasText: 'DEMO Konkan Steel Traders' })).toHaveJSProperty('disabled', true);
  await expect(page.getByText(/DEMO Konkan Steel Traders is on purchase hold/)).toBeVisible();

  await step(page, 'Lines still to order from submitted requisitions are listed: Purchase adds EN31 from the new requisition and D2 plate from another');
  await page.getByRole('button', { name: new RegExp(`^Add ${flowRequisition.replaceAll('/', '\\/')} line 1: EN31 Round Ø50, 750 kg`) }).click();
  await page.getByRole('button', { name: /^Add PR\/\d\d-\d\d\/\d{4} line 1: D2 Plate 20 thick, 800 kg/ }).click();
  await expect(page.locator('[name="lines.0.quantity"]')).toHaveValue('750');

  await step(page, 'The rate is blank; beside it: the last order of EN31 Ø50 — ₹96 per kg from DEMO Mumbai Alloys, with its date and number (O01)');
  await expect(page.locator('[name="lines.0.rate"]')).toHaveValue('');
  await expect(page.getByRole('note', { name: 'Last rate' }).first()).toContainText(/Last: ₹96 per kg — DEMO Mumbai Alloys Pvt Ltd, .* \(PO\/\d\d-\d\d\/\d{4}\)/);
  await expect(page.getByRole('note', { name: 'Last rate' }).nth(1)).toContainText(/Last: ₹165 per kg/);
  await snap(page, '04-order-from-two-requisitions');

  await step(page, 'Purchase types the rates: weight, value, CGST, SGST and the rounded total are worked out by the server');
  await page.locator('[name="lines.0.rate"]').fill('96.25');
  await page.locator('[name="lines.1.quantity"]').fill('400');
  await page.locator('[name="lines.1.rate"]').fill('162');
  await expect(page.getByLabel('Totals')).toContainText('₹1,36,987.50');
  await expect(page.getByLabel('Totals')).toContainText('CGST');
  await page.locator('[name="mtcRequired"]').check();
  await beat(page);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { name: 'Draft purchase order' })).toBeVisible();

  await step(page, 'While it is a draft, the requisition shows the quantity as “being ordered”, not ordered (R06)');
  await page.getByRole('link', { name: `${flowRequisition} line 1` }).click();
  await expect(page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' })).toContainText('750 kg');
  await expect(page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' }).locator('td').nth(4)).toHaveText('750 kg');
  await page.goBack();

  await step(page, 'Purchase confirms: one set of checks passes, the order takes PO/26-27/… and the quantity now counts as ordered');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('.notice').first()).toContainText(/Confirmed as PO\/\d\d-\d\d\/\d{4}\. It can be sent now\./);
  await expect(page.locator('.view-head h2')).toHaveText(/^PO\/\d\d-\d\d\/\d{4}$/);
  await snap(page, '05-order-confirmed');
  await saveGif(page, testInfo, 'flow-2-order-from-two-requisitions', OUT_3A);
});

test('O04 / O10 — A large order waits for the Owner: it cannot be sent until an Owner approves this very version; then Purchase sends it and records how and when', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Purchase opens the orders waiting for the Owner: the big order of EN31 and D2 plate, above ₹5 lakh');
  await actAs(page, 'purchase', '/purchase-orders');
  await page.getByLabel('Approval').selectOption('pending');
  await openRow(page, 'Waiting for the Owner');
  const url = new URL(page.url()).pathname;
  await expect(page.getByText(/is above the Owner’s limit of ₹5,00,000: it cannot be sent until an Owner approves/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark as sent' })).toHaveCount(0);
  await snap(page, '06-order-waiting-for-owner');

  await step(page, 'The Owner opens the same order and presses Approve — on exactly the version on the screen');
  await actAs(page, 'owner', url);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('.notice').first()).toContainText('Approved. Purchase can send it now.');
  await expect(page.getByText(/Approved by DEMO Owner/)).toBeVisible();

  await step(page, 'Purchase downloads the PDF and copies the WhatsApp text for the vendor');
  await actAs(page, 'purchase', url);
  await expect(page.getByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', /order\.pdf$/);
  const pdf = await page.request.get(await page.getByRole('link', { name: 'Download PDF' }).getAttribute('href') ?? '');
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await page.getByRole('button', { name: 'WhatsApp text' }).click();
  await expect(page.getByRole('textbox', { name: 'WhatsApp text' })).toHaveValue(/Purchase order PO\/\d\d-\d\d\/\d{4} from SUMAN STEELS INDIA LLP/);
  await expect(page.getByRole('link', { name: 'Open WhatsApp' })).toBeVisible();

  await step(page, 'Purchase records it as sent on WhatsApp: who, how and when are kept on the order');
  await page.locator('[name="via"]').selectOption('whatsapp');
  await page.locator('[name="sendNote"]').fill('DEMO sent to the alloys desk');
  await page.getByRole('button', { name: 'Record as sent' }).click();
  await expect(page.locator('.notice').first()).toContainText('Recorded as sent');
  await expect(page.getByText(/On WhatsApp, .* — recorded by DEMO Purchase: DEMO sent to the alloys desk/)).toBeVisible();
  await snap(page, '07-order-sent');
  await saveGif(page, testInfo, 'flow-3-large-order-owner-approval-then-send', OUT_3A);
});

test('O13 — Purchase revises a sent order: the new rate is saved as Rev 1 with the reason, and the original order is kept and can be opened', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Purchase opens the order sent to DEMO Gujarat Steel Mills: 600 kg of EN31 Ø50 at ₹95.50 per kg');
  await actAs(page, 'purchase', '/purchase-orders');
  await page.getByLabel('Status').selectOption('sent');
  await openRow(page, 'DEMO Gujarat Steel Mills');
  const url = new URL(page.url()).pathname;
  await expect(page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' })).toContainText('₹95.50');

  await step(page, 'Purchase presses Revise: the vendor stays; the rate becomes ₹97 and the reason is written');
  await page.getByRole('button', { name: 'Revise', exact: true }).click();
  await expect(page.locator('[name="vendorId"]')).toBeDisabled();
  await page.locator('[name="lines.0.rate"]').fill('97');
  await page.locator('[name="reason"]').fill('DEMO mill raised the price by ₹1.50');
  await snap(page, '08-revise-form');
  await beat(page);
  await page.getByRole('button', { name: 'Save the revision' }).click();

  await step(page, 'Saved as Rev 1 with its reason; it goes back to Confirmed, to be sent to the vendor again');
  await expect(page).toHaveURL(new RegExp(`${url}$`));
  await expect(page.locator('.view-head h2')).toHaveText(/Rev 1$/);
  await expect(page.getByText('Rev 1: DEMO mill raised the price by ₹1.50')).toBeVisible();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Confirmed');

  await step(page, 'Under “Earlier versions” the original order (Rev 0) opens exactly as it was, at ₹95.50');
  await page.getByRole('button', { name: 'Original order (Rev 0)' }).click();
  await expect(page.getByLabel('Rev 0')).toContainText('₹95.50');
  await expect(page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' }).first()).toContainText('₹97');
  await snap(page, '09-revision-kept');
  await saveGif(page, testInfo, 'flow-4-revise-order-rev-1', OUT_3A);
});

test('O12 / R06 — Purchase short-closes a partly received order, choosing to send the balance back: the requisition shows it again as still to order', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Purchase opens the partly received order: 500 kg of P20 flat ordered, 200 kg received so far (by a GRN)');
  await actAs(page, 'purchase', '/purchase-orders');
  await page.getByLabel('Status').selectOption('partially_received');
  await openRow(page, 'DEMO Mumbai Alloys');
  await expect(page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' })).toContainText('200');

  await step(page, 'Purchase presses Short-close, chooses “send it back to the requisition” and writes the reason');
  await page.getByRole('button', { name: 'Short-close', exact: true }).click();
  await page.getByLabel(/Send it back to the requisition/).check();
  await page.locator('[name="shortCloseReason"]').fill('DEMO mill stopped rolling this size');
  await snap(page, '10-short-close');
  await beat(page);
  await page.getByRole('button', { name: 'Short-close the order' }).click();
  await expect(page.locator('.notice').first()).toContainText('the unreceived balance is back on its requisition');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Short-closed');
  await expect(page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' })).toContainText('300 back to the requisition');

  await step(page, 'On the requisition, the 300 kg not received is a balance again, ready to be ordered from another vendor');
  await page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' }).getByRole('link').click();
  const row = page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' });
  await expect(row).toContainText('300 kg');
  await expect(row.locator('td').nth(6)).toHaveText('200 kg');
  await snap(page, '11-balance-back-on-requisition');
  await saveGif(page, testInfo, 'flow-5-short-close-balance-back', OUT_3A);
});

test('Buttons — requisitions and orders: change and cancel a draft, close a balance, repeat, cancel an order, filters and export, purchase settings, refusals in plain words', async ({ page }) => {
  // The forms' own Cancel leaves without saving.
  await actAs(page, 'stores', '/requisitions/new');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/\/requisitions$/);
  // A draft requisition is changed, a line removed, then cancelled with a reason.
  await actAs(page, 'stores', '/requisitions');
  await page.getByLabel('Status').selectOption('draft');
  await openRow(page, 'Draft');
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByRole('button', { name: 'Add a line' }).click();
  await pick(page, 'lines.1.productId', 'EN31 Round Ø50');
  await page.locator('[name="lines.1.quantity"]').fill('10.5');
  await page.getByRole('button', { name: 'Remove' }).nth(1).click();
  await page.locator('[name="lines.0.quantity"]').fill('');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText(/Line 1: Enter the quantity/)).toBeVisible();
  await page.locator('[name="lines.0.quantity"]').fill('55');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'INCONEL 718' })).toContainText('55 kg');
  await withReason(page, 'Cancel the draft', 'DEMO trial postponed');
  await expect(page.getByText('Reason: DEMO trial postponed')).toBeVisible();

  // A submitted requisition's balance is closed; its History says who did what.
  await actAs(page, 'stores', '/requisitions');
  await page.getByRole('searchbox', { name: 'Search requisitions' }).fill('P20 Block');
  await openRow(page, 'P20 Block 200 × 100');
  await withReason(page, 'Close the balance', 'DEMO customer job cancelled');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Closed');

  // Purchase: the register filters by date and exports; a refused Confirm lists what is missing; repeat and cancel.
  await actAs(page, 'purchase', '/purchase-orders/new');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/\/purchase-orders$/);
  await page.getByLabel('From').fill('2020-01-01');
  await expect(page.getByRole('link', { name: 'Export to Excel' })).toHaveAttribute('href', /from=2020-01-01/);
  await page.getByLabel('Status').selectOption('draft');
  await openRow(page, 'DEMO Mumbai Alloys');
  await expect(page.getByRole('status', { name: 'Before it can be confirmed' })).toContainText('Line 1 (EN31 Hex AF 20): enter the rate.');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText(/The order cannot be confirmed yet/)).toBeVisible();
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.locator('[name="lines.0.rate"]').fill('120.5');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status', { name: 'Before it can be confirmed' })).toHaveCount(0);
  await withReason(page, 'Cancel the order', 'DEMO bought from stock instead');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Cancelled');
  await page.getByRole('button', { name: 'Repeat order' }).click();
  await expect(page.getByRole('heading', { name: 'Draft purchase order' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'EN31 Hex AF 20' })).toContainText('₹120.50');

  // Purchase settings: Purchase reads them; the Owner changes them (logged).
  await page.goto('/purchase-settings');
  await expect(page.locator('[name="approvalLimit"]')).toBeDisabled();
  await actAs(page, 'owner', '/purchase-settings');
  await page.locator('[name="ownerPct"]').fill('3');
  await page.getByRole('button', { name: 'Save the purchase settings' }).click();
  await expect(page.getByText('The Owner’s limit is never below the limit for Purchase (O14).')).toBeVisible();
  await page.locator('[name="ownerPct"]').fill('10');
  await page.getByRole('button', { name: 'Save the purchase settings' }).click();
  await expect(page.getByText('Saved. The change is in the History.')).toBeVisible();
  await expect(page.locator('table.history')).toContainText('extra only an Owner may accept');
  await snap(page, '12-purchase-settings');
});
