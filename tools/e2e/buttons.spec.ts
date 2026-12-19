// Every action button of the Phase 2a screens that the flows do not already press, pressed once in a
// real browser through the real relay, and its result checked on screen (review of 24 Oct 2026).
// The records are made here, so the order of the spec files does not matter.

import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs } from './support.js';

const ORIGIN = `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}`;
const gstin = (p14: string) => p14 + gstinCheckDigit(p14);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);

async function fill(page: Page, values: Record<string, string>): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    const el = field(page, name);
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(value);
    else await el.fill(value);
    await el.blur();
  }
}

/** A button that asks for a reason: press it, give the reason, press the confirm button. */
async function withReason(page: Page, scope: ReturnType<Page['locator']> | Page, label: string, reason: string, confirm = label): Promise<void> {
  await scope.getByRole('button', { name: label, exact: true }).first().click();
  const box = page.locator('.reason-box', { has: page.getByRole('textbox', { name: `Reason: ${label}` }) });
  await box.getByRole('textbox').fill(reason);
  await box.getByRole('button', { name: confirm, exact: true }).click();
  await expect(box).toHaveCount(0);
}

async function post(page: Page, url: string, data: unknown): Promise<{ id: number }> {
  const res = await page.request.post(url, { headers: { origin: ORIGIN }, data });
  expect(res.status(), `${url}: ${await res.text()}`).toBeLessThan(300);
  return res.json();
}

test.describe.configure({ mode: 'serial' });

test('Buttons — the customer page: holds, inactive and active, plants, addresses, contacts, credit terms, edit, a rejected request, Correct GSTIN', async ({ page }) => {
  await actAs(page, 'owner', '/customers');
  const g = gstin('27AAACZ8801Z1Z');
  const { id } = await post(page, '/customers', {
    legalName: 'DEMO Button Dies',
    unregistered: false,
    gstin: g,
    plants: [{ plantName: 'DEMO Button Dies — Main', creditBasis: 'credit', creditDays: 30, creditLimit: '200000', billing: { line1: 'Plot 1, MIDC', city: 'Pune', pincode: '411026' }, deliverySameAsBilling: true, contact: { name: 'DEMO Buyer', mobile: '9000000001' } }],
  });
  await page.goto(`/customers/${id}`);
  const head = page.locator('.view-head');

  // C08: credit hold on, then released by the Owner.
  await withReason(page, page, 'Put on credit hold', 'DEMO: payment overdue');
  await expect(page.getByText('On credit hold: new orders, challans and invoices are stopped.')).toBeVisible();
  await expect(head).toContainText('Credit hold: DEMO: payment overdue');
  await withReason(page, page, 'Release credit hold', 'DEMO: paid in full');
  await expect(page.getByText('Credit hold released.')).toBeVisible();
  await expect(head).not.toContainText('Credit hold:');

  // C07: inactive, then active again (an Owner directly).
  await withReason(page, page, 'Make inactive', 'DEMO: no orders this year');
  await expect(page.getByText('Made inactive.')).toBeVisible();
  await expect(page.locator('.view-head .tag.off')).toHaveText('Inactive');
  await withReason(page, page, 'Make active again', 'DEMO: orders again');
  await expect(page.getByText('Active again.')).toBeVisible();
  await expect(page.locator('.view-head .tag.ok')).toHaveText('Active');

  // Plants: credit terms (C11, exact paise), rename, add a plant, deactivate and make active again.
  await page.getByRole('tab', { name: /Plants/ }).click();
  await page.getByRole('button', { name: 'Change credit terms' }).click();
  await fill(page, { 'terms.creditLimit': '300000.10', 'terms.reason': 'DEMO: bigger orders' });
  await page.getByRole('button', { name: 'Change terms' }).click();
  await expect(page.getByText('Credit terms changed.')).toBeVisible();
  await expect(page.getByText('30 days · limit ₹3,00,000.10')).toBeVisible();
  await withReason(page, page, 'Rename', 'DEMO Button Dies — Bhosari Plant', 'Save name');
  await expect(page.getByRole('heading', { name: 'DEMO Button Dies — Bhosari Plant' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a plant' }).click();
  await fill(page, {
    'plant.plantName': 'DEMO Button Dies — Chakan Plant',
    'plant.creditBasis': 'credit',
    'plant.creditDays': '45',
    'plant.billing.line1': 'Gat 12, Chakan MIDC',
    'plant.billing.city': 'Chakan',
    'plant.billing.pincode': '410501',
  });
  await page.getByRole('button', { name: 'Save plant' }).click();
  await expect(page.getByText('Plant added.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Plants (2)' })).toBeVisible();
  const chakan = page.locator('section.plant-card', { hasText: 'DEMO Button Dies — Chakan Plant' });
  await withReason(page, chakan, 'Deactivate plant', 'DEMO: plant closed');
  await expect(chakan.locator('.tag.off')).toHaveText('Inactive');
  await chakan.getByRole('button', { name: 'Make plant active' }).click();
  await expect(chakan.locator('.tag.off')).toHaveCount(0);

  // C12: add a billing address, make it the default, deactivate the old one; add a contact and deactivate it.
  const main = page.locator('section.plant-card', { hasText: 'DEMO Button Dies — Bhosari Plant' });
  await main.getByRole('button', { name: 'Add an address' }).click();
  await fill(page, { kind: 'billing', 'address.line1': 'Plot 99, Bhosari MIDC', 'address.city': 'Pune', 'address.pincode': '411026' });
  await page.getByRole('button', { name: 'Save address' }).click();
  const added = main.locator('li', { hasText: 'Plot 99, Bhosari MIDC' });
  await expect(added).toBeVisible();
  await added.getByRole('button', { name: 'Make default' }).click();
  await expect(added.locator('.tag.ok')).toHaveText('Default');
  const old = main.locator('li', { hasText: 'Plot 1, MIDC' }).filter({ hasText: 'Billing' });
  await withReason(page, old, 'Deactivate', 'DEMO: moved');
  await expect(old.locator('.tag.off')).toHaveText('Inactive');
  await main.getByRole('button', { name: 'Add a contact' }).click();
  await fill(page, { 'contact.name': 'DEMO Stores Clerk', 'contact.mobile': '9000000002' });
  await page.getByRole('button', { name: 'Save contact' }).click();
  const clerk = main.locator('li', { hasText: 'DEMO Stores Clerk' });
  await expect(clerk).toBeVisible();
  await withReason(page, clerk, 'Deactivate', 'DEMO: left the company');
  await expect(clerk.locator('.tag.off')).toHaveText('Inactive');

  // Edit → Save.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await fill(page, { legalName: 'DEMO Button Dies Pvt Ltd' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Button Dies Pvt Ltd' })).toBeVisible();

  // C11: Sales asks for other terms; the Owner rejects the request on the customer page.
  await actAs(page, 'sales', `/customers/${id}`);
  await page.getByRole('tab', { name: /Plants/ }).click();
  await page.locator('section.plant-card', { hasText: 'Chakan' }).getByRole('button', { name: 'Change credit terms' }).click();
  await fill(page, { 'terms.creditDays': '90', 'terms.reason': 'DEMO: asks for 90 days' });
  await page.getByRole('button', { name: 'Ask for approval' }).click();
  await expect(page.getByText('Sent for approval by an Owner or the Accounts head (C11).')).toBeVisible();
  await actAs(page, 'owner', `/customers/${id}`);
  const request = page.getByRole('row', { name: /DEMO: asks for 90 days/ });
  await withReason(page, request, 'Reject', 'DEMO: 45 days stays');
  await expect(request).toContainText('Rejected');

  // 2A-REPL: Correct GSTIN, before the customer is used.
  const right = gstin('27AAACZ8802Z1Z');
  await page.getByRole('button', { name: 'Correct GSTIN' }).click();
  await page.getByRole('textbox', { name: 'Correct GSTIN' }).fill(right);
  await page.getByRole('textbox', { name: 'Reason for the correction' }).fill('DEMO: one digit typed wrongly');
  await page.getByRole('button', { name: 'Save the correction' }).click();
  await expect(page.getByText('GSTIN corrected. The change and its reason are in the History tab.')).toBeVisible();
  await expect(page.getByText(right).first()).toBeVisible();
});

test('Buttons — the vendor page: purchase and payment holds, edit, addresses, contacts, bank accounts rejected, approved and retired, freight contracts', async ({ page }) => {
  await actAs(page, 'owner', '/vendors');
  const lists = await (await page.request.get('/lists')).json();
  const transporter = lists.lists.find((l: { key: string }) => l.key === 'vendor_type').entries.find((e: { systemKey: string | null }) => e.systemKey === 'transporter').id;
  const { id } = await post(page, '/vendors', { legalName: 'DEMO Button Roadways', typeIds: [transporter], gstin: gstin('27AAACZ8803Z1Z'), creditDays: '30' });
  await page.goto(`/transporters/${id}`);

  // V09: holds on and off.
  for (const [on, off, onText, offText] of [
    ['Purchase hold', 'Release purchase hold', 'On purchase hold: no new POs.', 'Purchase hold released.'],
    ['Payment hold', 'Release payment hold', 'On payment hold: no payments.', 'Payment hold released.'],
  ] as const) {
    await withReason(page, page, on, 'DEMO: dispute');
    await expect(page.getByText(onText)).toBeVisible();
    await withReason(page, page, off, 'DEMO: settled');
    await expect(page.getByText(offText)).toBeVisible();
  }

  // Edit → Save.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await fill(page, { creditDays: '45' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Button Roadways' })).toBeVisible();

  // Addresses and contacts.
  await page.getByRole('button', { name: 'Add an address' }).click();
  await fill(page, { 'address.line1': 'Yard 4, Transport Nagar', 'address.city': 'Nashik', 'address.pincode': '422010' });
  await page.getByRole('button', { name: 'Save address' }).click();
  const yard = page.locator('li', { hasText: 'Yard 4, Transport Nagar' });
  await expect(yard).toBeVisible();
  await withReason(page, yard, 'Deactivate', 'DEMO: yard moved');
  await expect(yard.locator('.tag.off')).toHaveText('Inactive');
  await page.getByRole('button', { name: 'Add a contact' }).click();
  await fill(page, { 'contact.name': 'DEMO Dispatcher', 'contact.mobile': '9000000003' });
  await page.getByRole('button', { name: 'Save contact' }).click();
  const dispatcher = page.locator('li', { hasText: 'DEMO Dispatcher' });
  await expect(dispatcher).toBeVisible();
  await withReason(page, dispatcher, 'Deactivate', 'DEMO: left');
  await expect(dispatcher.locator('.tag.off')).toHaveText('Inactive');

  // V08: Sales enters two accounts; an Owner rejects one, approves the other, then retires it.
  await actAs(page, 'sales', `/transporters/${id}`);
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  for (const [name, number] of [['DEMO Button Roadwys', '000111222333'], ['DEMO Button Roadways', '000444555666']]) {
    await page.getByRole('button', { name: 'Add a bank account' }).click();
    await fill(page, { ifsc: 'SBIN0001234', bankName: 'State Bank of India', branch: 'DEMO Nashik Road', accountName: name!, accountNumber: number! });
    await page.getByRole('button', { name: 'Save account' }).click();
    await expect(page.getByText('Bank account saved. It waits for approval by an Owner (another Owner if you are one).')).toBeVisible();
    // The notice is still there from the first account: wait for this account's own row, so the next page never
    // opens while its save is still on the way (CI once lost the second account that way).
    await expect(page.getByRole('row', { name: new RegExp(name!) })).toBeVisible();
  }
  await actAs(page, 'owner', `/transporters/${id}`);
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  const wrong = page.getByRole('row', { name: /DEMO Button Roadwys/ });
  await withReason(page, wrong, 'Reject', 'DEMO: name misspelt');
  await expect(wrong).toContainText('Rejected');
  const right = page.getByRole('row', { name: /DEMO Button Roadways/ });
  await right.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Bank account approved.')).toBeVisible();
  await expect(right).toContainText('Approved');
  await withReason(page, right, 'Retire', 'DEMO: account closed');
  await expect(right).toContainText('Retired');

  // T05, T06: add a contract, change it, finalize it, reopen it.
  await page.getByRole('tab', { name: /Freight contracts/ }).click();
  await page.getByRole('button', { name: 'Add a freight contract' }).click();
  await fill(page, { fromCity: 'Nashik', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.50', minimumCharge: '1500', effectiveFrom: '2026-04-01' });
  await page.getByRole('button', { name: 'Save contract' }).click();
  await expect(page.getByText('Contract saved as a draft.')).toBeVisible();
  const route = page.getByRole('row', { name: /Nashik → Pune/ });
  await expect(route).toContainText('₹2.50');
  await route.getByRole('button', { name: 'Change' }).click();
  await fill(page, { rate: '2.75' });
  await page.getByRole('button', { name: 'Save contract' }).click();
  await expect(route).toContainText('₹2.75');
  await route.getByRole('button', { name: 'Finalize' }).click();
  await expect(page.getByText('Contract finalized.')).toBeVisible();
  await expect(route).toContainText('Finalized');
  await withReason(page, route, 'Reopen', 'DEMO: rate revised');
  await expect(route).toContainText('Draft');

  // Changing one contract and then another, without Cancel, shows the second contract's own values.
  await page.getByRole('button', { name: 'Add a freight contract' }).click();
  await fill(page, { fromCity: 'Nashik', toCity: 'Mumbai', rateBasis: 'per_kg', rate: '3.10', effectiveFrom: '2026-04-01' });
  await page.getByRole('button', { name: 'Save contract' }).click();
  const second = page.getByRole('row', { name: /Nashik → Mumbai/ });
  await expect(second).toContainText('₹3.10');
  await route.getByRole('button', { name: 'Change' }).click();
  await expect(field(page, 'toCity')).toHaveValue('Pune');
  await second.getByRole('button', { name: 'Change' }).click();
  await expect(field(page, 'toCity')).toHaveValue('Mumbai');
  await expect(field(page, 'rate')).toHaveValue('3.10');
  // Saved to B only: B has the new rate, A keeps its own.
  await fill(page, { rate: '3.20' });
  await page.getByRole('button', { name: 'Save contract' }).click();
  await expect(second).toContainText('₹3.20');
  await expect(route).toContainText('₹2.75');
  await expect(route).toContainText('Nashik → Pune');
});

test('Buttons — Import: an Owner undoes an import none of whose records is used', async ({ page }) => {
  await actAs(page, 'owner', '/import/customers');
  const headers = ['Customer name', 'GSTIN', 'Address line 1', 'City', 'PIN code', 'Credit days (or Advance)', 'Credit limit (₹)'];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Customers');
  ws.addRow(headers);
  ws.addRow(['DEMO Undo Dies', gstin('27AAACZ8804Z1Z'), 'Plot 4, MIDC', 'Pune', '411026', 30, '100000']);
  const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  const { checkToken } = (await post(page, '/imports/customers/check', { fileName: 'demo-undo.xlsx', fileBase64 })) as unknown as { checkToken: string };
  const { batchId } = (await post(page, '/imports/customers/commit', { fileName: 'demo-undo.xlsx', fileBase64, checkToken })) as unknown as { batchId: number };
  await page.reload();
  const row = page.getByRole('row', { name: /demo-undo\.xlsx/ });
  await withReason(page, row, 'Undo this import', 'DEMO: wrong file');
  await expect(page.getByText(`Import #${batchId} undone: its records were removed and the undo is in the activity log.`)).toBeVisible();
  await expect(row).toContainText('Undone');
});

test('Buttons — Import: the choices are locked while Check runs; a change after Check drops the result, and Import sends what was checked', async ({ page }) => {
  await actAs(page, 'head', '/import/customers');
  const headers = ['Customer name', 'GSTIN', 'Address line 1', 'City', 'PIN code', 'Contact person', 'Mobile', 'Credit days (or Advance)', 'Credit limit (₹)'];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Customers');
  ws.addRow(headers);
  ws.addRow(['DEMO Stale Check Dies', gstin('27AAACZ8805Z1Z'), 'Plot 5, MIDC', 'Pune', '411026', 'DEMO Buyer', '9000000001', 30, '100000']);
  const file = { name: 'demo-stale.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  await page.getByLabel('File to import').setInputFiles(file);
  await expect(page.getByText(/our Excel template, 1 rows?/)).toBeVisible();

  // While Check runs, the file and the choices cannot be changed.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/imports/customers/check', async (route) => {
    await gate;
    await route.continue();
  });
  const first = page.waitForResponse('**/imports/customers/check');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByLabel('Column for City')).toBeDisabled();
  await expect(page.getByLabel('File to import')).toBeDisabled();
  release();
  await first;
  await page.unroute('**/imports/customers/check');
  await expect(page.getByText('1 ready')).toBeVisible();
  // A change after Check drops the result: Import is gone until the file is checked again.
  await page.getByLabel('Column for City').selectOption('__value');
  await page.getByLabel('Value for City').fill('Nashik');
  await expect(page.getByRole('heading', { name: 'Check result' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Import \d+ good/ })).toHaveCount(0);

  // Checked again with the new mapping: Import saves exactly that, the city typed for every row.
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('1 ready')).toBeVisible();
  await page.getByRole('button', { name: 'Import 1 good row' }).click();
  await expect(page.getByText(/^Imported 1 row as import #\d+\./)).toBeVisible();
  const found = await (await page.request.get('/customers?q=DEMO%20Stale%20Check')).json();
  const full = await (await page.request.get(`/customers/${found.customers[0].id}`)).json();
  expect(full.customer.plants[0].addresses[0].city).toBe('Nashik');
});
