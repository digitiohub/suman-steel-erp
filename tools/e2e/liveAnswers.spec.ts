// Step 2d — found by CI on PR #24: a screen that asks the server while you type must show the answer for what is
// in the boxes NOW. If an answer for an earlier state of the form arrives late (a busy server or network), it is
// dropped. These tests force that order: the earlier answer is held back and released just after the newer one.

import { expect, test, type Page, type Route } from '@playwright/test';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs } from './support.js';

const gstin = (p14: string) => p14 + gstinCheckDigit(p14);

/** Holds the first answer of `url` back until the second one has been delivered, then delivers it 30 ms later. */
async function deliverFirstAnswerLast(page: Page, url: string): Promise<{ count: () => number }> {
  let n = 0;
  let releaseFirst: () => void = () => undefined;
  const secondDelivered = new Promise<void>((res) => (releaseFirst = res));
  await page.route(url, async (route: Route) => {
    const me = ++n;
    const answer = await route.fetch();
    if (me === 1) {
      void secondDelivered.then(() => setTimeout(() => void route.fulfill({ response: answer }).catch(() => undefined), 30));
      return;
    }
    await route.fulfill({ response: answer });
    if (me === 2) releaseFirst();
  });
  return { count: () => n };
}

async function pick(page: Page, name: string, textStart: string): Promise<void> {
  const el = page.locator(`[name="${name}"]`);
  await el.locator('option').filter({ hasText: textStart }).first().waitFor({ state: 'attached' });
  const options = await el.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })));
  const hit = options.find((o) => o.text.startsWith(textStart));
  if (!hit) throw new Error(`no option starting “${textStart}” in ${name}`);
  await el.selectOption(hit.value);
}

test('O-LIVE — The order form’s totals show the rate just typed, even when the answer for the form before it (no rate, ₹0) arrives late', async ({ page }) => {
  await actAs(page, 'purchase', '/purchase-orders/new');
  await pick(page, 'vendorId', 'DEMO Mumbai Alloys');
  await page.getByRole('button', { name: 'Add a line' }).click();
  await pick(page, 'lines.0.productId', 'P20 Flat 100 × 50');
  await page.locator('[name="lines.0.quantity"]').fill('1500');
  await expect(page.getByLabel('Totals')).toContainText('Total₹0');

  const answers = await deliverFirstAnswerLast(page, '**/purchase-orders/preview');
  // The form changes (the quantity), its working is asked for; then the rate is typed while that answer is on its way.
  const asked = page.waitForRequest('**/purchase-orders/preview');
  await page.locator('[name="lines.0.quantity"]').fill('1500.000');
  await asked;
  await page.locator('[name="lines.0.rate"]').fill('96.50');
  await expect.poll(() => answers.count()).toBe(2);
  // Both answers are in; the late one (₹0) must not have replaced the total for the rate typed.
  await page.waitForTimeout(500);
  await expect(page.getByLabel('Totals')).toContainText('Total₹1,70,805');
  // Nothing was saved: this order is never created.
});

test('V-LIVE — The vendor form never shows “already belongs” for a GSTIN that is no longer in the box, when its answer arrives late', async ({ page }) => {
  await actAs(page, 'purchase', '/vendors');
  const list = await page.request.get('/vendors?status=active&pageSize=50');
  const taken = ((await list.json()) as { vendors: { gstin: string | null }[] }).vendors.find((v) => v.gstin)?.gstin;
  expect(taken, 'a demo vendor with a GSTIN').toBeTruthy();

  await page.goto('/vendors/new');
  await page.locator('[name="legalName"]').fill('DEMO Late Answer Steels');
  const answers = await deliverFirstAnswerLast(page, '**/vendors/check?*');
  const asked = page.waitForRequest('**/vendors/check?*');
  await page.locator('[name="gstin"]').fill(taken!);
  await asked;
  // The person corrects it to a GSTIN nobody has.
  await page.locator('[name="gstin"]').fill(gstin('27AAECL7001Q1Z'));
  await expect.poll(() => answers.count()).toBe(2);
  await page.waitForTimeout(500);
  await expect(page.getByText(/This GSTIN already belongs to/)).toHaveCount(0);
  await expect(page.getByText('State: Maharashtra')).toBeVisible();
});

/**
 * Holds back the second load of a record (the screens load it twice in development: React's StrictMode does that to
 * find exactly this kind of fault, and a slow server or a repeat does it in real use) until well after typing.
 */
async function holdSecondLoad(page: Page, url: RegExp): Promise<{ count: () => number }> {
  let n = 0;
  await page.route(url, async (route: Route) => {
    if (route.request().method() !== 'GET' || route.request().resourceType() === 'document') return route.continue();
    const me = ++n;
    const answer = await route.fetch();
    if (me === 2) setTimeout(() => void route.fulfill({ response: answer }).catch(() => undefined), 1500);
    else await route.fulfill({ response: answer });
  });
  return { count: () => n };
}

const editForms: [name: string, who: 'owner' | 'purchase', list: string, key: string, edit: (id: number) => string, record: RegExp, field: string, typed: string][] = [
  ['purchase order (draft)', 'purchase', '/purchase-orders?status=draft&pageSize=5', 'orders', (id) => `/purchase-orders/${id}/edit`, /\/purchase-orders\/\d+$/, 'lines.0.rate', '96.50'],
  ['customer', 'owner', '/customers?status=active&pageSize=5', 'customers', (id) => `/customers/${id}/edit`, /\/customers\/\d+$/, 'legalName', 'DEMO Typed While Loading Pvt Ltd'],
  ['vendor', 'owner', '/vendors?status=active&pageSize=5', 'vendors', (id) => `/vendors/${id}/edit`, /\/vendors\/\d+$/, 'creditDays', '61'],
];

for (const [name, who, list, key, edit, record, field, typed] of editForms) {
  test(`LOAD-LIVE — Editing a ${name}: what is typed stays when a late copy of the record arrives (CI on PR #24)`, async ({ page }) => {
    await actAs(page, who, '/');
    const rows = ((await (await page.request.get(list)).json()) as Record<string, { id: number }[]>)[key]!;
    expect(rows.length, `a demo ${name}`).toBeGreaterThan(0);
    const loads = await holdSecondLoad(page, record);
    await page.goto(edit(rows[0]!.id));
    await page.locator(`[name="${field}"]`).fill(typed);
    await expect.poll(() => loads.count(), { message: 'the record was loaded a second time' }).toBe(2);
    await page.waitForTimeout(2000);
    await expect(page.locator(`[name="${field}"]`)).toHaveValue(typed);
    // Nothing is saved: the record is left as it was.
  });
}
