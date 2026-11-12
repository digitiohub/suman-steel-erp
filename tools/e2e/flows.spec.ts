// The Phase 2a flows, end to end in a real browser on the demo database.
// With RECORD=1 each flow is also saved as a GIF, an MP4 and a picture strip in docs/screens/phase2a/.

import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, saveGif, shot, startRecording, step } from './support.js';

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

test.describe.configure({ mode: 'serial' });

test('Flow 1 — C06: add a customer with two plants', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens the Customers list');
  await actAs(page, 'sales', '/customers');
  await beat(page);
  await step(page, 'Sales clicks “Add a customer” and types the name and GSTIN; the state fills in by itself');
  await page.getByRole('button', { name: 'Add a customer' }).click();
  await fill(page, { legalName: 'DEMO Nashik Tool Room Pvt Ltd', gstin: gstin('27AAECN5001P1Z') });
  await expect(page.getByText('State: Maharashtra')).toBeVisible();
  await beat(page);
  await step(page, 'Sales fills in the first plant: credit terms, billing address and contact');
  await fill(page, {
    'plants.0.plantName': 'DEMO Nashik Tool Room — Satpur Plant',
    'plants.0.creditBasis': 'credit',
    'plants.0.creditDays': '30',
    'plants.0.creditLimit': '250000',
    'plants.0.billing.line1': 'F-12, MIDC Satpur',
    'plants.0.billing.city': 'Nashik',
    'plants.0.billing.pincode': '422007',
    'plants.0.contacts.0.name': 'DEMO Rahul Joshi',
    'plants.0.contacts.0.mobile': '9000000005',
  });
  await step(page, 'Sales adds a second plant with its own credit terms');
  await page.getByRole('button', { name: '+ Add plant' }).click();
  await fill(page, {
    'plants.1.plantName': 'DEMO Nashik Tool Room — Ambad Plant',
    'plants.1.creditBasis': 'credit',
    'plants.1.creditDays': '45',
    'plants.1.creditLimit': '400000',
    'plants.1.billing.line1': 'W-55, MIDC Ambad',
    'plants.1.billing.city': 'Nashik',
    'plants.1.billing.pincode': '422010',
  });
  await beat(page);
  await shot(page, '03-customer-new-two-plants');
  await step(page, 'Sales saves; the customer is created');
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Nashik Tool Room Pvt Ltd' })).toBeVisible();
  await step(page, 'The Plants tab shows both plants with their credit terms');
  await page.getByRole('tab', { name: 'Plants (2)' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Nashik Tool Room — Satpur Plant' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'DEMO Nashik Tool Room — Ambad Plant' })).toBeVisible();
  await expect(page.getByText('45 days · limit ₹4,00,000')).toBeVisible();
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-1-add-customer-with-two-plants');
});

test('Flow 2 — C05, C06: a wrong GSTIN and a GSTIN that already belongs to a customer are shown at once', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales types a GSTIN with a typing mistake: the ERP says the check digit is wrong and Save stays off');
  await actAs(page, 'sales', '/customers/new');
  await fill(page, { legalName: 'DEMO Typo Dies', gstin: '27AAPCP9001K1ZX' });
  await expect(page.getByText('GSTIN check digit wrong — please look for a typing mistake.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save customer' })).toBeDisabled();
  await beat(page, 1500);
  await shot(page, '04-customer-gstin-check-digit-wrong');
  await step(page, 'Sales corrects it, but this GSTIN already belongs to a customer: the ERP names that customer');
  await fill(page, { gstin: '27AAPCP9001K1Z0' });
  await expect(page.getByText(/This GSTIN already belongs to DEMO Pune Precision Dies Pvt Ltd \(C-\d{5}\)/)).toBeVisible();
  await expect(page.getByText(/Same PAN, linked: DEMO Pune Precision Dies Pvt Ltd \(Gujarat/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save customer' })).toBeDisabled();
  await beat(page, 1500);
  await shot(page, '05-customer-gstin-already-belongs');
  await saveGif(page, testInfo, 'flow-2-gstin-errors');
});

test('Flow 3 — C07: block a customer, ask to make it active again, the Accounts head approves', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales finds DEMO Kolhapur Forgings LLP');
  await actAs(page, 'sales', '/customers');
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Kolhapur');
  await expect(page.getByRole('row')).toHaveCount(2);
  await page.getByRole('cell', { name: /DEMO Kolhapur Forgings LLP/ }).click();
  await step(page, 'Sales blocks the customer, with a reason');
  await page.getByRole('button', { name: 'Block' }).click();
  await page.getByRole('textbox', { name: 'Reason: Block' }).fill('Cheque bounced on 12 Oct');
  await beat(page);
  await page.getByRole('button', { name: 'Block' }).click();
  await expect(page.getByText('Blocked. Nobody can choose this customer on a new document.')).toBeVisible();
  await beat(page);
  await step(page, 'Sales asks to make the customer active again; it stays blocked until approved');
  await page.getByRole('button', { name: 'Ask to make active again' }).click();
  await page.getByRole('textbox', { name: 'Reason: Ask to make active again' }).fill('Payment received on 20 Oct');
  await page.getByRole('button', { name: 'Ask to make active again' }).click();
  await expect(page.getByText('Sent for approval by an Owner or the Accounts head.')).toBeVisible();
  await expect(page.locator('.view-head .tag.off')).toHaveText('Blocked');
  await beat(page, 1200);
  await step(page, 'In the Customers list the blocked customer is greyed out');
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Kolhapur');
  await expect(page.locator('tr.greyed', { hasText: 'DEMO Kolhapur Forgings LLP' })).toBeVisible();
  await beat(page, 1200);

  await step(page, 'The Accounts head opens Approvals and sees the request with its reason');
  await actAs(page, 'head', '/approvals');
  const row = page.getByRole('row', { name: /DEMO Kolhapur Forgings LLP/ });
  await expect(row).toContainText('Make active again');
  await expect(row).toContainText('Payment received on 20 Oct');
  await beat(page, 1200);
  await step(page, 'The Accounts head approves');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved: DEMO Kolhapur Forgings LLP.')).toBeVisible();
  await step(page, 'The customer is Active again');
  await page.goto('/customers');
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Kolhapur');
  await expect(page.getByRole('row')).toHaveCount(2);
  await page.getByRole('cell', { name: /DEMO Kolhapur Forgings LLP/ }).click();
  await expect(page.locator('.view-head .tag.ok')).toHaveText('Active');
  await step(page, 'The History tab shows who asked, who approved, and when');
  await page.getByRole('tab', { name: 'History' }).click();
  // B1 (owner, 24 Oct 2026): the history speaks plainly — people by name, the record by code and name, India time.
  await expect(page.getByRole('cell', { name: /Request to make active again\s*changed/ }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: /status: pending → approved/ }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'DEMO Accounts Head' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: /^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/ }).first()).toBeVisible();
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3-block-and-reactivate');
});

test('Flow 4 — V08: add a vendor with a bank account; only an Owner approves the account', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales adds a vendor, DEMO Satara Bright Bars');
  await actAs(page, 'sales', '/vendors');
  await page.getByRole('button', { name: 'Add a vendor' }).click();
  await fill(page, { legalName: 'DEMO Satara Bright Bars' });
  await page.getByRole('checkbox', { name: 'Supplier' }).check();
  await fill(page, { gstin: gstin('27AAECS5002Q1Z'), creditDays: '30', 'address.line1': 'Plot 4, Satara MIDC', 'address.city': 'Satara', 'address.pincode': '415004', 'contacts.0.name': 'DEMO Desk', 'contacts.0.mobile': '9000000006' });
  await expect(page.getByText('State: Maharashtra')).toBeVisible();
  await beat(page);
  await step(page, 'Sales saves the vendor');
  await page.getByRole('button', { name: 'Save vendor' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Satara Bright Bars' })).toBeVisible();
  await step(page, "Sales adds a bank account; the bank's name is suggested from the IFSC");
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  await page.getByRole('button', { name: 'Add a bank account' }).click();
  await fill(page, { ifsc: 'HDFC0001234', branch: 'DEMO Satara branch', accountName: 'DEMO Satara Bright Bars', accountNumber: '000123456789' });
  // The bank's name is suggested from the IFSC (HDFC), and typed or accepted (owner, 25 Oct 2026).
  await page.getByRole('button', { name: 'Use “HDFC Bank”' }).click();
  await expect(page.locator('[name="bankName"]')).toHaveValue('HDFC Bank');
  await beat(page);
  await step(page, "Sales saves: the account waits for an Owner's approval and only the last 4 digits show");
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByText('Bank account saved. It waits for approval by an Owner (another Owner if you are one).')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Pending approval' })).toBeVisible();
  await expect(page.getByText('•••• 6789')).toBeVisible();
  await expect(page.getByText('000123456789')).toHaveCount(0);
  await beat(page, 1200);

  // The Accounts head no longer sees bank accounts on Approvals (owner, 24 Oct 2026).
  await step(page, "The Accounts head's Approvals screen does not show bank accounts");
  await actAs(page, 'head', '/approvals');
  await expect(page.getByRole('heading', { name: /Customers \(/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Vendor bank accounts/ })).toHaveCount(0);
  await expect(page.getByText('000123456789')).toHaveCount(0);
  await beat(page, 1200);

  await step(page, 'The Owner opens Approvals and sees the full account number');
  await actAs(page, 'owner', '/approvals');
  const row = page.getByRole('row', { name: /DEMO Satara Bright Bars/ });
  await expect(row).toContainText('000123456789');
  await expect(row).toContainText('HDFC Bank, DEMO Satara branch');
  await expect(row).toContainText('No cheque copy attached');
  await beat(page, 1200);
  await step(page, 'The Owner approves the bank account');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Bank account of DEMO Satara Bright Bars approved.')).toBeVisible();
  await step(page, "The vendor's bank account now shows Approved, by DEMO Owner");
  await page.goto('/vendors');
  await page.getByRole('searchbox', { name: 'Search vendors' }).fill('Satara');
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('row', { name: /DEMO Satara Bright Bars/ })).toContainText('•••• 6789');
  await page.getByRole('cell', { name: /DEMO Satara Bright Bars/ }).click();
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  await expect(page.getByRole('cell', { name: /Approved/ })).toContainText('DEMO Owner');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-4-vendor-bank-account-approval');
});

const HEADERS = ['Customer name', 'Unregistered (Yes/No)', 'GSTIN', 'State (for unregistered)', 'Plant name', 'Address line 1', 'Address line 2', 'City', 'PIN code', 'Delivery address line 1', 'Delivery address line 2', 'Delivery city', 'Delivery PIN code', 'Contact person', 'Mobile', 'Email', 'Credit days (or Advance)', 'Credit limit (₹)', 'Tally ledger name'];

async function writeXlsx(file: string, rows: Record<string, string | number>[]): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Customers');
  ws.addRow(HEADERS);
  for (const r of rows) ws.addRow(HEADERS.map((h) => r[h] ?? null));
  await wb.xlsx.writeFile(file);
}

test('Flow 5 — C16: import customers with 2 bad rows, download the problem rows, fix them and import again', async ({ page }, testInfo) => {
  await startRecording(page);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'erp-import-'));
  const row = (name: string, g: string, city = 'Pune', pin = '411019') => ({ 'Customer name': name, GSTIN: g, 'Address line 1': 'Plot 9, Bhosari MIDC', City: city, 'PIN code': pin, 'Contact person': 'DEMO Buyer', Mobile: '9000000007', 'Credit days (or Advance)': 30, 'Credit limit (₹)': 150000 });
  const wrong = gstin('27AAECW5003R1Z');
  const file = path.join(dir, 'DEMO customers.xlsx');
  await writeXlsx(file, [
    row('DEMO Chinchwad Moulds', gstin('27AAECC5004S1Z')),
    row('DEMO Wrong Digit Tools', wrong.slice(0, 14) + (wrong[14] === 'A' ? 'B' : 'A')),
    row('DEMO Hadapsar Dies', gstin('27AAECH5005T1Z')),
    row('DEMO No City Forgings', gstin('27AAECN5006U1Z'), '', '411026'),
    row('DEMO Talawade Precision', gstin('27AAECT5007V1Z')),
  ]);

  await step(page, 'The Accounts head opens Import customers and chooses an Excel file of 5 customers');
  await actAs(page, 'head', '/import/customers');
  await beat(page);
  await page.getByLabel('File to import').setInputFiles(file);
  await expect(page.getByText(/our Excel template, 5 rows/)).toBeVisible();
  await beat(page);
  await step(page, '“Check the file”: 3 rows are ready, 2 have a problem, each with a plain reason');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('3 ready')).toBeVisible();
  await expect(page.getByText('2 with a problem')).toBeVisible();
  await expect(page.getByRole('row', { name: /DEMO Wrong Digit Tools/ })).toContainText('GSTIN check digit wrong');
  await expect(page.getByRole('row', { name: /DEMO No City Forgings/ })).toContainText('Enter the city.');
  await beat(page, 1500);
  await shot(page, '17-import-check-result');
  await step(page, 'The Accounts head imports the 3 good rows');
  await page.getByRole('button', { name: 'Import 3 good rows' }).click();
  await expect(page.getByText(/Imported 3 rows as import #\d+\. 2 problem rows were not imported/)).toBeVisible();
  await beat(page);

  await step(page, 'The Accounts head downloads the 2 problem rows, fixes them in Excel …');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download problem rows' }).click();
  const problems = path.join(dir, 'problem-rows.xlsx');
  await (await download).saveAs(problems);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(problems);
  const ws = wb.worksheets[0]!;
  const header = (ws.getRow(1).values as string[]).slice(1);
  expect(header.slice(-1)).toEqual(['Reason']);
  expect(ws.rowCount).toBe(3);
  ws.getRow(2).getCell(header.indexOf('GSTIN') + 1).value = wrong;
  ws.getRow(3).getCell(header.indexOf('City') + 1).value = 'Pune';
  const fixed = path.join(dir, 'problem-rows-fixed.xlsx');
  await wb.xlsx.writeFile(fixed);

  await step(page, '… and checks the fixed file: both rows are ready now');
  await page.getByLabel('File to import').setInputFiles(fixed);
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('2 ready')).toBeVisible();
  await expect(page.getByText('0 with a problem')).toBeVisible();
  await beat(page);
  await step(page, 'The 2 fixed rows are imported; Past imports lists both files');
  await page.getByRole('button', { name: 'Import 2 good rows' }).click();
  await expect(page.getByText(/Imported 2 rows as import #\d+\./)).toBeVisible();
  await expect(page.getByText('2 already exist')).toBeVisible();
  await expect(page.getByRole('row', { name: /problem-rows-fixed\.xlsx/ })).toBeVisible();
  await beat(page, 1500);
  await shot(page, '18-import-done-past-imports');
  await saveGif(page, testInfo, 'flow-5-import-fix-and-reimport');
});

test('Flow 6 — 2A-REPL: the firm gets a new GSTIN; Sales adds the new customer, the Accounts head marks the old one "Replaced by"', async ({ page }, testInfo) => {
  await startRecording(page);
  // 1. Add the new customer. The similar-name warning points to the old one (C06, B4).
  await step(page, "Sales adds the firm's new company; the ERP warns of the similar old name");
  await actAs(page, 'sales', '/customers/new');
  await fill(page, { legalName: 'DEMO Kolhapur Forgings Pvt Ltd' });
  await expect(page.getByText(/Similar name already in the ERP: DEMO Kolhapur Forgings LLP \(C-\d{5}, Maharashtra\)/)).toBeVisible();
  await beat(page, 1500);
  await step(page, 'Sales fills in the new GSTIN and the plant');
  await fill(page, {
    gstin: gstin('27AAHCK5010X1Z'),
    'plants.0.creditBasis': 'credit',
    'plants.0.creditDays': '30',
    'plants.0.billing.line1': 'B-12, Shiroli MIDC',
    'plants.0.billing.city': 'Kolhapur',
    'plants.0.billing.pincode': '416122',
  });
  await expect(page.getByText('State: Maharashtra')).toBeVisible();
  await shot(page, '21-customer-new-similar-name');
  await step(page, 'Sales saves the new customer');
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Kolhapur Forgings Pvt Ltd' })).toBeVisible();
  const newCode = (await page.locator('.view-head code').first().textContent())!;
  await beat(page);

  // 2. Sales opens the old one: "Replaced by…" is for an Owner or the Accounts head only (owner, 24 Oct 2026).
  await step(page, 'Sales opens the old customer: “Replaced by…” is only for an Owner or the Accounts head');
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Kolhapur Forgings LLP');
  await expect(page.getByRole('row')).toHaveCount(2);
  await page.getByRole('cell', { name: /DEMO Kolhapur Forgings LLP/ }).click();
  const oldCode = (await page.locator('.view-head code').first().textContent())!;
  const oldUrl = new URL(page.url()).pathname;
  await expect(page.getByRole('button', { name: 'Replaced by…' })).toBeDisabled();
  await expect(page.getByText('Ask an Owner or the Accounts head')).toBeVisible();
  await beat(page, 1500);
  await shot(page, '25-replaced-by-disabled-for-sales');

  // 3. The Accounts head marks it "Replaced by" the new one, with a reason.
  await step(page, 'The Accounts head picks the new customer and gives the reason');
  await actAs(page, 'head', oldUrl);
  await page.getByRole('button', { name: 'Replaced by…' }).click();
  await page.getByRole('searchbox', { name: 'New customer that replaces it' }).fill('Kolhapur');
  await page.getByRole('option', { name: new RegExp(`${newCode} DEMO Kolhapur Forgings Pvt Ltd`) }).click();
  await page.getByRole('textbox', { name: 'Reason for the replacement' }).fill('Converted from LLP to a company: new PAN and GSTIN');
  await beat(page, 1200);
  await shot(page, '22-customer-replaced-by-dialog');
  await step(page, 'Marked as replaced: the old customer is inactive and points to the new one');
  await page.getByRole('button', { name: 'Mark as replaced' }).click();
  await expect(page.getByText(`${oldCode} is now inactive and replaced by ${newCode} DEMO Kolhapur Forgings Pvt Ltd.`, { exact: false })).toBeVisible();
  await expect(page.locator('.view-head .tag.off')).toHaveText('Inactive');
  await expect(page.getByRole('link', { name: `${newCode} DEMO Kolhapur Forgings Pvt Ltd` })).toBeVisible();
  await expect(page.getByRole('button', { name: /make active again/i })).toHaveCount(0);
  await beat(page, 1500);
  await shot(page, '23-customer-replaced-old-record');

  // 4. The new one shows "Replaces".
  await step(page, 'The new customer shows which one it replaces');
  await page.getByRole('link', { name: `${newCode} DEMO Kolhapur Forgings Pvt Ltd` }).click();
  await expect(page.getByText('Replaces')).toBeVisible();
  await expect(page.getByRole('link', { name: `${oldCode} DEMO Kolhapur Forgings LLP` })).toBeVisible();
  await beat(page, 1200);

  // 5. A picker never offers the old one: typing its name shows one greyed line pointing to the new one.
  await step(page, 'In any customer picker, the old name shows one greyed line pointing to the new customer');
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Hadapsar');
  await page.getByRole('cell', { name: /DEMO Hadapsar Dies/ }).click();
  await page.getByRole('button', { name: 'Replaced by…' }).click();
  await page.getByRole('searchbox', { name: 'New customer that replaces it' }).fill('Kolhapur Forgings LLP');
  const hint = page.locator('.replaced-hint');
  await expect(hint).toContainText(`${oldCode} DEMO Kolhapur Forgings LLP — inactive, replaced by ${newCode} DEMO Kolhapur Forgings Pvt Ltd`);
  await expect(page.getByRole('option', { name: /DEMO Kolhapur Forgings LLP/ })).toHaveCount(0);
  await expect(hint.getByRole('button', { name: `Pick ${newCode}` })).toBeVisible();
  await beat(page, 1500);
  await shot(page, '24-picker-replaced-line');
  await step(page, 'One click picks the new customer instead');
  await hint.getByRole('button', { name: `Pick ${newCode}` }).click();
  await expect(page.locator('.picked')).toContainText(`${newCode} DEMO Kolhapur Forgings Pvt Ltd`);
  await beat(page, 1200);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await saveGif(page, testInfo, 'flow-6-replaced-by');
});

test('Flow 7 — V06: a vendor made active again is approved or rejected, from Approvals and from the vendor page', async ({ page }, testInfo) => {
  await startRecording(page);
  const openVendor = async (q: string, name: RegExp) => {
    await page.goto('/vendors');
    await page.getByRole('searchbox', { name: 'Search vendors' }).fill(q);
    await expect(page.getByRole('row')).toHaveCount(2);
    await page.getByRole('cell', { name }).click();
    await expect(page.locator('.view-head h1, .view-head h2').first()).toBeVisible();
  };
  const blockAndAsk = async (q: string, name: RegExp, why: string) => {
    await openVendor(q, name);
    if (await page.getByRole('button', { name: 'Block' }).count()) {
      await page.getByRole('button', { name: 'Block' }).click();
      await page.getByRole('textbox', { name: 'Reason: Block' }).fill('Wrong material sent twice');
      await page.getByRole('button', { name: 'Block' }).click();
      await expect(page.getByText('Blocked. Nobody can use this vendor on a new document.')).toBeVisible();
    }
    await page.getByRole('button', { name: 'Ask to make active again' }).click();
    await page.getByRole('textbox', { name: 'Reason: Ask to make active again' }).fill(why);
    await page.getByRole('button', { name: 'Ask to make active again' }).click();
    await expect(page.getByText('Sent for approval by an Owner or the Accounts head.')).toBeVisible();
    await expect(page.locator('.view-head .tag.off')).toHaveText('Blocked');
    await beat(page);
  };

  // 1. Sales blocks two vendors and asks to make each active again.
  await step(page, 'Sales blocks two vendors and asks to make each active again');
  await actAs(page, 'sales', '/vendors');
  await blockAndAsk('Machining', /DEMO Precision Machining Works/, 'Material replaced on 22 Oct');
  await blockAndAsk('Brokers', /DEMO Steel Brokers/, 'Broker apologised');

  // 2. On Approvals the Accounts head approves one and rejects the other.
  await step(page, 'The Accounts head opens Approvals: both requests are there with their reasons');
  await actAs(page, 'head', '/approvals');
  const machining = page.getByRole('row', { name: /DEMO Precision Machining Works/ });
  await expect(machining).toContainText('Make active again');
  await expect(machining).toContainText('Material replaced on 22 Oct');
  await beat(page, 1200);
  await step(page, 'The Accounts head approves one …');
  await machining.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved: DEMO Precision Machining Works is active again.')).toBeVisible();
  await step(page, '… and rejects the other, with a reason');
  const brokers = page.getByRole('row', { name: /DEMO Steel Brokers/ });
  await brokers.getByRole('button', { name: 'Reject' }).click();
  await page.getByRole('textbox', { name: 'Reason: Reject' }).fill('Not before the dispute is settled');
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Rejected: DEMO Steel Brokers.')).toBeVisible();
  await expect(page.getByRole('row', { name: /DEMO Steel Brokers|DEMO Precision Machining Works/ })).toHaveCount(0);
  await beat(page, 1200);
  await step(page, 'The approved vendor is Active; the rejected one stays Blocked');
  await openVendor('Machining', /DEMO Precision Machining Works/);
  await expect(page.locator('.view-head .tag.ok')).toHaveText('Active');
  await openVendor('Brokers', /DEMO Steel Brokers/);
  await expect(page.locator('.view-head .tag.off')).toHaveText('Blocked');

  // 3. Sales asks again for the rejected one, twice over; the Accounts head decides on the vendor page.
  await step(page, 'Sales asks again for the rejected vendor');
  await actAs(page, 'sales', '/vendors');
  await blockAndAsk('Brokers', /DEMO Steel Brokers/, 'Dispute settled on 23 Oct');
  await step(page, 'The Accounts head opens the vendor page: the earlier rejection and the new request are listed');
  await actAs(page, 'head', '/vendors');
  await openVendor('Brokers', /DEMO Steel Brokers/);
  const requests = page.locator('table', { hasText: 'Make the vendor active again' });
  await expect(requests.getByRole('row', { name: /Not before the dispute is settled/ })).toContainText('Rejected');
  const second = requests.getByRole('row', { name: /Dispute settled on 23 Oct/ });
  await expect(second).toContainText('Waiting for approval');
  await beat(page, 1200);
  await step(page, 'The Accounts head rejects it right on the vendor page');
  await second.getByRole('button', { name: 'Reject' }).click();
  await page.getByRole('textbox', { name: 'Reason: Reject' }).fill('Settlement letter not received');
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(second).toContainText('Rejected');
  await expect(page.locator('.view-head .tag.off')).toHaveText('Blocked');

  await step(page, 'Sales asks a third time, with the settlement letter');
  await actAs(page, 'sales', '/vendors');
  await blockAndAsk('Brokers', /DEMO Steel Brokers/, 'Settlement letter attached');
  await step(page, 'The Accounts head approves on the vendor page: the vendor is Active again');
  await actAs(page, 'head', '/vendors');
  await openVendor('Brokers', /DEMO Steel Brokers/);
  const third = page.locator('table', { hasText: 'Make the vendor active again' }).getByRole('row', { name: /Settlement letter attached/ });
  await third.getByRole('button', { name: 'Approve' }).click();
  await expect(third).toContainText('Approved');
  await expect(page.locator('.view-head .tag.ok')).toHaveText('Active');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-7-vendor-reactivation');
});
