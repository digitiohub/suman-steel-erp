// Every Phase 2a screen opens and shows the demo data. With RECORD=1 each is
// also saved as a 1440-pixel-wide screenshot in docs/screens/phase2a/.

import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, shot } from './support.js';

const ORIGIN = `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}`;

async function openFromList(page: Page, list: string, search: string, name: RegExp): Promise<void> {
  await page.goto(list);
  await page.getByRole('searchbox').fill(search);
  await expect(page.getByRole('cell', { name })).toHaveCount(1);
  await page.getByRole('cell', { name }).click();
  await expect(page.getByRole('tab', { name: 'Details' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('DEMO-BANNER — on the demo server every screen shows the orange banner, before and after login', async ({ page }) => {
  const banner = page.getByRole('note', { name: 'Demo server' });
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
  await expect(banner).toHaveText('DEMO — never enter real customer, vendor or price data here');
  for (const where of ['/customers', '/vendors', '/approvals']) {
    await actAs(page, 'owner', where);
    await expect(banner).toBeVisible();
    // The deeper orange #C2410C (owner, 14 Nov 2026; was #E8590C): white text stays easy to read.
    await expect(banner).toHaveCSS('background-color', 'rgb(194, 65, 12)');
  }
});

test('Screens — customers: list, empty form, view tabs, edit', async ({ page }) => {
  await actAs(page, 'owner', '/customers');
  await expect(page.getByText(/\d+ customers/)).toBeVisible();
  await expect(page.locator('tr.greyed', { hasText: 'DEMO Bharat Moulds Pvt Ltd' })).toBeVisible();
  await expect(page.getByText('Credit limit missing').first()).toBeVisible();
  await shot(page, '01-customers-list');
  const exported = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export to Excel' }).click();
  expect((await exported).suggestedFilename()).toBe('customers.xlsx');
  await page.getByRole('button', { name: 'Add a customer' }).click();
  await page.getByRole('button', { name: 'Save customer' }).click({ force: true }).catch(() => undefined);
  await shot(page, '02-customer-new-form');

  await openFromList(page, '/customers', 'Bhosari', /DEMO Pune Precision Dies Pvt Ltd 2 plants/);
  await expect(page.getByText(/Same PAN in other states/)).toBeVisible();
  await shot(page, '06-customer-view-details');
  await page.getByRole('tab', { name: /Plants/ }).click();
  await page.getByRole('button', { name: 'Change credit terms' }).first().click();
  await shot(page, '07-customer-view-plants');
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByRole('cell', { name: /^Customer C-\d{5} DEMO Pune Precision Dies Pvt Ltd\s*added$/ })).toBeVisible();
  await shot(page, '08-customer-view-history');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByText(/The GSTIN stays fixed/)).toBeVisible();
  await shot(page, '09-customer-edit');
});

test('Screens — vendors and transporters: list, form, view tabs', async ({ page }) => {
  await actAs(page, 'owner', '/vendors');
  // MSME is information only (owner, 25 Oct 2026): a plain "MSME" badge, no payment days.
  await expect(page.getByRole('row', { name: /DEMO Heat Treat Industries/ }).locator('.tag', { hasText: /^MSME$/ })).toBeVisible();
  await expect(page.getByText(/15\/45/)).toHaveCount(0);
  await shot(page, '10-vendors-list');
  await page.getByRole('button', { name: 'Add a vendor' }).click();
  await page.locator('[name="legalName"]').fill('DEMO Heat Treat Industry');
  await expect(page.getByText(/Similar name already in the ERP: DEMO Heat Treat Industries/)).toBeVisible();
  await shot(page, '11-vendor-new-form-similar-name');

  await openFromList(page, '/vendors', 'Heat', /DEMO Heat Treat Industries/);
  await shot(page, '12-vendor-view-details-msme');
  await openFromList(page, '/vendors', 'Satara', /DEMO Satara Bright Bars/);
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  await shot(page, '13-vendor-bank-accounts');
  await page.getByRole('tab', { name: 'History' }).click();
  await shot(page, '20-vendor-history');

  await page.goto('/transporters');
  // Insurance and permit dates are removed (T03, owner 25 Oct 2026); the list counts the vehicles.
  await expect(page.getByRole('columnheader', { name: 'Vehicles' })).toBeVisible();
  await expect(page.getByText(/Permit|Insurance/)).toHaveCount(0);
  await shot(page, '14-transporters-list');
  await openFromList(page, '/transporters', 'Roadways', /DEMO Roadways/);
  // B3: a transporter opened from Transporters keeps "Transporters" highlighted.
  await expect(page).toHaveURL(/\/transporters\/\d+$/);
  await expect(page.locator('nav button.active')).toHaveText('Transporters');
  await page.getByRole('tab', { name: /Freight contracts/ }).click();
  await page.getByRole('row', { name: /Mumbai → Pune/ }).getByRole('button', { name: 'Finalize' }).click();
  await expect(page.getByText('Contract finalized.')).toBeVisible();
  await shot(page, '15-transporter-freight-contracts');
});

test('Screens — approvals: the Accounts head sees customers and vendors, an Owner also bank accounts', async ({ page }) => {
  // Sales asks for longer credit and enters a new bank account. Bank accounts are for Owners only (V08, 24 Oct 2026).
  await actAs(page, 'sales', '/customers');
  const list = await (await page.request.get('/customers?q=Chakan')).json();
  const pune = await (await page.request.get(`/customers/${list.customers[0].id}`)).json();
  const chakan = pune.customer.plants.find((p: { plantName: string }) => p.plantName.includes('Chakan'));
  const r1 = await page.request.post(`/customers/${pune.customer.id}/plants/${chakan.id}/credit-terms`, { headers: { origin: ORIGIN }, data: { creditBasis: 'credit', creditDays: 60, creditLimit: '600000', reason: 'DEMO: bigger monthly orders from November' } });
  expect(r1.status()).toBe(202);
  const mills = await (await page.request.get('/vendors?q=Gujarat')).json();
  const r2 = await page.request.post(`/vendors/${mills.vendors[0].id}/bank-accounts`, { headers: { origin: ORIGIN }, data: {
      bankName: 'State Bank of India', branch: 'DEMO Ahmedabad main branch', accountName: 'DEMO Gujarat Steel Mills', accountNumber: '000555666777', ifsc: 'SBIN0001234',
      // A demo "cancelled cheque" (a tiny PDF made here): optional, shown to the approving Owner.
      document: { fileName: 'DEMO-cancelled-cheque.pdf', fileBase64: Buffer.from('%PDF-1.4\n% DEMO cancelled cheque\n%%EOF\n').toString('base64') },
    } });
  expect(r2.status()).toBe(201);
  await actAs(page, 'head', '/approvals');
  await expect(page.getByText('60 days · limit ₹6,00,000')).toBeVisible();
  await expect(page.getByText('000555666777')).toHaveCount(0);
  await actAs(page, 'owner', '/approvals');
  await expect(page.getByText('60 days · limit ₹6,00,000')).toBeVisible();
  await expect(page.getByText('000555666777')).toBeVisible();
  await shot(page, '16-approvals');
});

test('Screens — import vendors from a Tally XML file: the column mapping', async ({ page }) => {
  const g = (p14: string) => p14 + gstinCheckDigit(p14);
  const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
    <TALLYMESSAGE><LEDGER NAME="DEMO Kalyan Steel Traders"><PARENT>Sundry Creditors</PARENT><PARTYGSTIN>${g('27AAECK5008W1Z')}</PARTYGSTIN>
      <ADDRESS.LIST><ADDRESS>Shop 12, Lohar Chawl</ADDRESS></ADDRESS.LIST><PINCODE>400002</PINCODE><LEDGERMOBILE>9000000008</LEDGERMOBILE><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD></LEDGER></TALLYMESSAGE>
    <TALLYMESSAGE><LEDGER NAME="DEMO Purchase Account"><PARENT>Purchase Accounts</PARENT></LEDGER></TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
  const file = path.join(os.tmpdir(), 'DEMO Tally creditors.xml');
  await writeFile(file, xml);
  await actAs(page, 'owner', '/import/vendors');
  const template = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download blank template' }).click();
  expect((await template).suggestedFilename()).toBe('vendors-template.xlsx');
  await page.getByLabel('File to import').setInputFiles(file);
  await expect(page.getByText(/a Tally export \(XML\), 2 rows/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Column for Types' }).selectOption('__value');
  await page.getByRole('textbox', { name: 'Value for Types' }).fill('supplier');
  await page.getByRole('combobox', { name: 'Column for City' }).selectOption('__value');
  await page.getByRole('textbox', { name: 'Value for City' }).fill('Mumbai');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('1 ready')).toBeVisible();
  await expect(page.getByText('1 skipped')).toBeVisible();
  await shot(page, '19-import-vendors-tally-mapping');
});
