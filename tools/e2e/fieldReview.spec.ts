// The owner's review of every master field (25 Oct 2026, Phase 2a2), in a real browser on the demo data.
// Every new button is pressed once and its result checked on screen.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the screenshots, GIFs, MP4s and picture strips to docs/screens/phase2a2/

import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, OUT_2A2, saveGif, shot, startRecording, step } from './support.js';

const gstin = (p14: string) => p14 + gstinCheckDigit(p14);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const snap = (page: Page, name: string) => shot(page, name, OUT_2A2);

/** Text boxes by value; select boxes by the label the person sees ("label:Qatar") or by value. */
async function fill(page: Page, values: Record<string, string>): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    const el = field(page, name);
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(value.startsWith('label:') ? { label: value.slice(6) } : value);
    else await el.fill(value);
    await el.blur();
  }
}

async function withReason(page: Page, scope: ReturnType<Page['locator']> | Page, label: string, reason: string, confirm = label): Promise<void> {
  await scope.getByRole('button', { name: label, exact: true }).first().click();
  const box = page.locator('.reason-box', { has: page.getByRole('textbox', { name: `Reason: ${label}` }) });
  await box.getByRole('textbox').fill(reason);
  await box.getByRole('button', { name: confirm, exact: true }).click();
  await expect(box).toHaveCount(0);
}

/** A tiny demo PDF made here — never a real cheque. */
async function demoCheque(name: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'erp-cheque-'));
  const file = path.join(dir, name);
  await writeFile(file, '%PDF-1.4\n% DEMO cancelled cheque — not a real document\n%%EOF\n');
  return file;
}

test.describe.configure({ mode: 'serial' });

test('2A2-LIST — Lists screen: an Owner adds, renames, changes the uses of, deactivates and reactivates entries; Sales has no Lists screen', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales has no Lists screen');
  await actAs(page, 'sales', '/');
  await expect(page.getByRole('button', { name: 'Lists' })).toHaveCount(0);
  await step(page, 'The Owner opens Lists: customer categories, vendor types, designations, vehicle types');
  await actAs(page, 'owner', '/');
  await page.getByRole('button', { name: 'Lists' }).click();
  await expect(page.getByRole('heading', { name: 'Customer categories (7)' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Vendor types' })).toContainText('Material purchase (PO, GRN, purchase bill)');
  await snap(page, '01-lists-screen');
  await beat(page);

  // Add a customer category; the same name again is refused in plain words.
  await step(page, 'The Owner adds a customer category; the same name again is refused');
  await page.getByRole('textbox', { name: 'New customer category' }).fill('DEMO Pump makers');
  await page.getByRole('button', { name: 'Add customer category' }).click();
  await expect(page.getByText('“DEMO Pump makers” added.')).toBeVisible();
  await page.getByRole('textbox', { name: 'New customer category' }).fill('demo pump makers');
  await page.getByRole('button', { name: 'Add customer category' }).click();
  await expect(page.getByText('“DEMO Pump makers” is already in this list.')).toBeVisible();
  await page.getByRole('textbox', { name: 'New customer category' }).fill('');

  // Rename it, deactivate it with a reason, make it active again.
  await step(page, 'The Owner renames it, deactivates it with a reason, and makes it active again');
  const categories = page.getByRole('table', { name: 'Customer categories' });
  const pumps = categories.getByRole('row', { name: /DEMO Pump makers/ });
  await withReason(page, pumps, 'Rename', 'DEMO Pump & valve makers', 'Save name');
  const renamed = categories.getByRole('row', { name: /DEMO Pump & valve makers/ });
  await expect(renamed).toBeVisible();
  await withReason(page, renamed, 'Deactivate', 'DEMO: merged into OEM');
  await expect(renamed).toContainText('Inactive');
  await expect(renamed).toContainText('DEMO: merged into OEM');
  await renamed.getByRole('button', { name: 'Make active' }).click();
  await expect(renamed).toContainText('Active');

  // A vendor type with its uses; then its uses changed (Cancel first, then Save uses).
  await step(page, 'The Owner adds a vendor type and ticks what it is used for');
  await page.getByRole('textbox', { name: 'New vendor type' }).fill('DEMO Packing material');
  const newUses = page.getByRole('group', { name: 'Uses of the new vendor type' });
  await newUses.getByRole('checkbox', { name: 'Expense bills' }).check();
  await page.getByRole('button', { name: 'Add vendor type' }).click();
  const types = page.getByRole('table', { name: 'Vendor types' });
  const packing = types.getByRole('row', { name: /DEMO Packing material/ });
  await expect(packing).toContainText('Expense bills');
  await step(page, 'The Owner changes its uses (Cancel first, then Save uses)');
  await packing.getByRole('button', { name: 'Change uses' }).click();
  await packing.getByRole('button', { name: 'Cancel' }).click();
  await packing.getByRole('button', { name: 'Change uses' }).click();
  await packing.getByRole('group', { name: 'Uses of DEMO Packing material' }).getByRole('checkbox', { name: 'Material purchase (PO, GRN, purchase bill)' }).check();
  await snap(page, '02-lists-vendor-type-uses');
  await packing.getByRole('button', { name: 'Save uses' }).click();
  await expect(page.getByText('Uses of “DEMO Packing material” saved.')).toBeVisible();
  await expect(packing).toContainText('Material purchase (PO, GRN, purchase bill), Expense bills');

  // The Transporter type: no Deactivate button; a designation added too.
  await step(page, '“Transporter” cannot be deactivated; the Owner adds a designation');
  await expect(types.getByRole('row', { name: /^Transporter/ }).getByRole('button', { name: 'Deactivate' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'New designation' }).fill('DEMO Planning');
  await page.getByRole('button', { name: 'Add designation' }).click();
  await expect(page.getByRole('table', { name: 'Contact designations' })).toContainText('DEMO Planning');

  // Vehicle types are a list too (owner, 25 Oct 2026): seeded, and one added here.
  await step(page, 'The Owner adds a vehicle type');
  await expect(page.getByRole('heading', { name: 'Vehicle types (6)' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Vehicle types' })).toContainText('Tata Ace');
  await page.getByRole('textbox', { name: 'New vehicle type' }).fill('DEMO Flatbed 20 ft');
  await page.getByRole('button', { name: 'Add vehicle type' }).click();
  await expect(page.getByText('“DEMO Flatbed 20 ft” added.')).toBeVisible();
  await snap(page, '18-lists-vehicle-types');

  // Every change is in the activity log.
  await step(page, 'Every change is in the Activity log');
  await page.getByRole('button', { name: 'Activity log' }).click();
  await expect(page.getByText(/List entry DEMO Pump & valve makers/).first()).toBeVisible();
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-8-lists', OUT_2A2);
});

test('2A2-OVERSEAS / 2A2-CUST / 2A2-CONTACT — Sales adds an overseas customer with a category, a sales person and a contact; adds an address abroad and a contact with its own WhatsApp; edits the category', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales adds an overseas customer: no GSTIN and no PAN are asked');
  await actAs(page, 'sales', '/customers');
  await page.getByRole('button', { name: 'Add a customer' }).click();
  await fill(page, { legalName: 'DEMO Doha Die Works WLL' });
  await page.getByRole('radio', { name: 'Overseas (export)' }).check();
  await expect(page.getByText(/No GSTIN and no PAN\. GST state code 96/)).toBeVisible();
  await expect(field(page, 'gstin')).toHaveCount(0);
  await step(page, 'Sales picks the country, category, sales person and fills in the address abroad');
  await fill(page, {
    countryCode: 'label:Qatar',
    categoryId: 'label:Die & Mould maker',
    salesPersonId: 'label:DEMO Sales',
    'plants.0.creditBasis': 'advance',
    'plants.0.billing.line1': 'Building 12, Street 24, Industrial Area',
    'plants.0.billing.city': 'Doha',
    'plants.0.billing.postalCode': 'PO Box 4321',
    'plants.0.contacts.0.name': 'DEMO Doha Buyer',
    'plants.0.contacts.0.designationId': 'label:Purchase',
    'plants.0.contacts.0.email': 'doha@example.test',
  });
  await expect(field(page, 'plants.0.billing.pincode')).toHaveCount(0);
  await expect(field(page, 'plants.0.billing.countryCode').locator('option:checked')).toHaveText('Same as the customer (Qatar)');
  await snap(page, '03-customer-new-overseas');
  await beat(page);
  await step(page, 'Sales saves: the page shows Overseas · Qatar, the category and the sales person');
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Doha Die Works WLL' })).toBeVisible();
  const facts = page.locator('dl.facts');
  await expect(facts).toContainText('Overseas · Qatar');
  await expect(facts).toContainText('Qatar (GST state code 96, foreign country)');
  await expect(facts).toContainText('Die & Mould maker');
  await expect(facts).toContainText('DEMO Sales');
  await snap(page, '04-customer-overseas-view');

  // An address abroad (the country defaults to the customer's) and a contact with its own WhatsApp number.
  await step(page, 'Sales adds a delivery address abroad');
  await page.getByRole('tab', { name: /Plants/ }).click();
  await page.getByRole('button', { name: 'Add an address' }).click();
  await fill(page, { kind: 'delivery', 'address.line1': 'Hamad Port, Gate 3', 'address.city': 'Umm Al Houl', 'address.postalCode': '' });
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.getByText('Hamad Port, Gate 3, Umm Al Houl, Qatar')).toBeVisible();
  await step(page, 'Sales adds a contact with a designation and a separate WhatsApp number');
  await page.getByRole('button', { name: 'Add a contact' }).click();
  await fill(page, { 'contact.name': 'DEMO Doha Accounts', 'contact.designationId': 'label:Accounts', 'contact.mobile': '9000000007' });
  await page.getByRole('checkbox', { name: 'WhatsApp: same as mobile' }).uncheck();
  await fill(page, { 'contact.whatsapp': '9000000008' });
  await snap(page, '05-contact-designation-whatsapp');
  await page.getByRole('button', { name: 'Save contact' }).click();
  await expect(page.locator('li', { hasText: 'DEMO Doha Accounts' })).toContainText('Accounts · 9000000007 · WhatsApp 9000000008');
  await expect(page.locator('li', { hasText: 'DEMO Doha Buyer' })).toContainText('Purchase · doha@example.test');
  await snap(page, '06-customer-overseas-plants');

  // Edit: another category and sales person; the History says it in words.
  await step(page, 'Sales edits the category and the sales person');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await fill(page, { categoryId: 'label:OEM', salesPersonId: 'label:DEMO Accounts Head' });
  await snap(page, '07-customer-edit-category-sales-person');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('dl.facts')).toContainText('OEM');
  await expect(page.locator('dl.facts')).toContainText('DEMO Accounts Head');

  // The list: filter Overseas (export) and by category.
  await step(page, 'The Customers list filtered to Overseas (export)');
  await page.goto('/customers');
  await page.getByRole('combobox').nth(1).selectOption({ label: 'Overseas (export)' });
  await expect(page.getByRole('row', { name: /DEMO Doha Die Works WLL/ })).toContainText('Overseas · Qatar');
  await expect(page.getByRole('row', { name: /DEMO Gulf Tooling LLC/ })).toContainText('Overseas · United Arab Emirates');
  await snap(page, '08-customers-list-overseas');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-9-overseas-customer', OUT_2A2);
});

test('2A2-VTYPE / 2A2-MSME — A vendor gets types from the list; MSME is a plain badge with no payment days', async ({ page }) => {
  await actAs(page, 'sales', '/vendors');
  await page.getByRole('button', { name: 'Add a vendor' }).click();
  await expect(page.getByText(/Days agreed in writing/)).toHaveCount(0);
  await fill(page, { legalName: 'DEMO Office Needs Mart', gstin: gstin('27AAECO5003Q1Z') });
  const types = page.getByRole('group', { name: 'Types' });
  await types.getByRole('checkbox', { name: 'Office supplies' }).check();
  await types.getByRole('checkbox', { name: 'Maintenance' }).check();
  await fill(page, { msmeUdyam: 'UDYAM-MH-26-0005003', msmeSize: 'small', msmeActivity: 'trading' });
  await snap(page, '09-vendor-new-types-msme');
  await page.getByRole('button', { name: 'Save vendor' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Office Needs Mart' })).toBeVisible();
  await expect(page.locator('dl.facts')).toContainText('Office supplies, Maintenance');
  await expect(page.locator('dl.facts')).toContainText('(information only)');
  await page.goto('/vendors');
  await page.getByRole('combobox').nth(1).selectOption({ label: 'Office supplies' });
  const row = page.getByRole('row', { name: /DEMO Office Needs Mart/ });
  await expect(row.locator('.tag', { hasText: /^MSME$/ })).toBeVisible();
  await snap(page, '10-vendors-list-types-msme');
});

test('2A2-VEHICLE / 2A2-T03 — A transporter’s vehicles: add one (Cancel, then Save), deactivate one with a reason; no insurance or permit dates', async ({ page }) => {
  await actAs(page, 'sales', '/transporters');
  await expect(page.getByRole('row', { name: /DEMO Roadways/ })).toContainText('2');
  await snap(page, '11-transporters-list-vehicles');
  await page.getByRole('row', { name: /DEMO Roadways/ }).click();
  await expect(page.getByText(/Insurance|Permit/)).toHaveCount(0);
  await page.getByRole('tab', { name: /Vehicles/ }).click();
  await expect(page.getByRole('row', { name: /MH04AB1234/ })).toContainText('407 tempo');
  await page.getByRole('button', { name: 'Add a vehicle' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Add a vehicle' }).click();
  // The type is chosen from the Vehicle types list, including one the Owner just added.
  await expect(field(page, 'vehicleTypeId').locator('option')).toContainText(['407 tempo', 'Tata Ace', 'Pickup', 'Truck', 'Trailer', 'Container', 'DEMO Flatbed 20 ft']);
  await fill(page, { vehicleNo: 'mh 12 ab 3456' });
  await expect(page.getByRole('button', { name: 'Save vehicle' })).toBeDisabled();
  await fill(page, { vehicleTypeId: 'label:DEMO Flatbed 20 ft' });
  await page.getByRole('button', { name: 'Save vehicle' }).click();
  await expect(page.getByText('Vehicle added.')).toBeVisible();
  await expect(page.getByRole('row', { name: /MH12AB3456/ })).toContainText('DEMO Flatbed 20 ft');
  await page.getByRole('button', { name: 'Add a vehicle' }).click();
  await fill(page, { vehicleNo: 'MH04AB1234', vehicleTypeId: 'label:Truck' });
  await page.getByRole('button', { name: 'Save vehicle' }).click();
  await expect(page.getByText(/MH04AB1234 is already recorded for DEMO Roadways/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  const old = page.getByRole('row', { name: /MH43BX5678/ });
  await withReason(page, old, 'Deactivate', 'DEMO: sold');
  await expect(old).toContainText('Inactive');
  await expect(old).toContainText('DEMO: sold');
  await snap(page, '12-transporter-vehicles');
});

test('2A2-OVENDOR / 2A2-PHONE — Sales adds an overseas (import) vendor with a country, a postal code and a +81 contact; an Indian vendor’s contact refuses a +971 number', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens Vendors: the Swedish vendor shows Overseas · Sweden');
  await actAs(page, 'sales', '/vendors');
  await expect(page.getByRole('row', { name: /DEMO Nordic Tool Steel AB/ })).toContainText('Overseas · Sweden');
  await step(page, 'Sales adds an overseas (import) vendor: no GSTIN and no PAN are asked');
  await page.getByRole('button', { name: 'Add a vendor' }).click();
  await fill(page, { legalName: 'DEMO Osaka Die Steel KK' });
  await page.getByRole('radio', { name: 'Overseas (import)' }).check();
  await expect(page.getByText(/No GSTIN and no PAN\. GST state code 96.*Phase 3/)).toBeVisible();
  await expect(field(page, 'gstin')).toHaveCount(0);
  await expect(field(page, 'pan')).toHaveCount(0);
  await page.getByRole('group', { name: 'Types' }).getByRole('checkbox', { name: 'Supplier' }).check();
  await expect(page.getByRole('button', { name: 'Save vendor' })).toBeDisabled(); // no country yet
  await step(page, 'Sales picks Japan and types a postal code and a +81 phone number');
  await fill(page, {
    countryCode: 'label:Japan',
    'address.line1': 'DEMO 2-1 Umeda, Kita-ku',
    'address.city': 'Osaka',
    'address.postalCode': '530-0001',
    'contacts.0.name': 'DEMO Osaka Export Desk',
    'contacts.0.designationId': 'label:Sales',
    'contacts.0.mobile': '+819000000003',
  });
  await expect(field(page, 'address.pincode')).toHaveCount(0);
  await expect(field(page, 'address.countryCode').locator('option:checked')).toHaveText('Same as the vendor (Japan)');
  await snap(page, '19-vendor-new-overseas');
  await beat(page);
  await step(page, 'Sales saves the vendor');
  await page.getByRole('button', { name: 'Save vendor' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Osaka Die Steel KK' })).toBeVisible();
  const facts = page.locator('dl.facts');
  await expect(facts).toContainText('Overseas · Japan');
  await expect(facts).toContainText('Japan (GST state code 96, foreign country)');
  await expect(page.getByText('DEMO 2-1 Umeda, Kita-ku, Osaka, 530-0001, Japan')).toBeVisible();
  await expect(page.locator('li', { hasText: 'DEMO Osaka Export Desk' })).toContainText('+819000000003');
  // Another contact with its own international WhatsApp number.
  await step(page, 'Sales adds a second contact with its own international WhatsApp number');
  await page.getByRole('button', { name: 'Add a contact' }).click();
  await fill(page, { 'contact.name': 'DEMO Osaka Accounts', 'contact.mobile': '+81 90 0000 0004' });
  await page.getByRole('checkbox', { name: 'WhatsApp: same as mobile' }).uncheck();
  await fill(page, { 'contact.whatsapp': '+819000000005' });
  await page.getByRole('button', { name: 'Save contact' }).click();
  await expect(page.locator('li', { hasText: 'DEMO Osaka Accounts' })).toContainText('+819000000004 · WhatsApp +819000000005');
  await snap(page, '20-vendor-overseas-view');

  // An Indian vendor's contact keeps the 10-digit rule.
  await step(page, "An Indian vendor's contact refuses a +971 number: Indian mobiles have 10 digits");
  await page.goto('/vendors');
  await page.getByRole('row', { name: /DEMO Precision Machining Works/ }).click();
  await page.getByRole('button', { name: 'Add a contact' }).click();
  await fill(page, { 'contact.name': 'DEMO Dubai Agent', 'contact.mobile': '+971501234567' });
  await expect(page.getByRole('button', { name: 'Save contact' })).toBeDisabled();
  await expect(page.getByText('A mobile number has 10 digits and starts with 6, 7, 8 or 9.')).toBeVisible();
  await snap(page, '21-indian-contact-refuses-international');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-11-overseas-vendor', OUT_2A2);
});

test('2A2-CONSIGNEE — An overseas customer gets a delivery address in India (state and PIN), marked “Consignee in India” on the address and the customer page; a billing address stays abroad', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens the overseas customer DEMO Doha Die Works WLL');
  await actAs(page, 'sales', '/customers');
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Doha');
  await page.getByRole('row', { name: /DEMO Doha Die Works WLL/ }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Doha Die Works WLL' })).toBeVisible();
  await expect(page.locator('.tag', { hasText: 'Consignee in India' })).toHaveCount(0);
  await step(page, 'Sales adds an address: a billing address has no India choice');
  await page.getByRole('tab', { name: /Plants/ }).click();
  await page.getByRole('button', { name: 'Add an address' }).click();
  // A billing address has no India choice.
  await fill(page, { kind: 'billing' });
  await expect(field(page, 'address.countryCode').locator('option', { hasText: 'India — consignee in India' })).toHaveCount(0);
  await step(page, 'A delivery address can be in India: Sales picks “India — consignee in India” and enters state and PIN');
  await fill(page, { kind: 'delivery', 'address.countryCode': 'label:India — consignee in India' });
  await expect(field(page, 'address.postalCode')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save address' })).toBeDisabled(); // no state or PIN yet
  await fill(page, { 'address.line1': 'DEMO CFS Godown 4, JNPT Road', 'address.city': 'Uran', 'address.pincode': '400707', 'address.stateCode': 'label:Maharashtra' });
  await expect(page.locator('.add-box .tag', { hasText: 'Consignee in India' })).toBeVisible();
  await snap(page, '22-customer-consignee-in-india-new');
  await beat(page);
  await step(page, 'Sales saves: the address is marked “Consignee in India”');
  await page.getByRole('button', { name: 'Save address' }).click();
  const consignee = page.locator('li', { hasText: 'DEMO CFS Godown 4, JNPT Road' });
  await expect(consignee).toContainText('Uran');
  await expect(consignee).toContainText('400707');
  await expect(consignee.locator('.tag', { hasText: 'Consignee in India' })).toBeVisible();
  await expect(page.locator('.tag', { hasText: 'Consignee in India' }).first()).toBeVisible();
  await step(page, 'The customer page itself shows “Consignee in India”');
  await page.reload();
  // On the customer page itself (the Plants tab closed again after the reload).
  await expect(page.locator('.tag', { hasText: 'Consignee in India' }).first()).toBeVisible();
  await snap(page, '23-customer-consignee-in-india');

  // The demo customer DEMO Gulf Tooling LLC already has one.
  await step(page, 'The demo customer DEMO Gulf Tooling LLC already has one');
  await page.goto('/customers');
  await page.getByRole('row', { name: /DEMO Gulf Tooling LLC/ }).click();
  await expect(page.locator('.tag', { hasText: 'Consignee in India' }).first()).toBeVisible();
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-12-consignee-in-india', OUT_2A2);
});

test('2A2-BANK — Bank name from the IFSC and the branch; a cheque copy attached with the account or later; only approvers and the uploader open it; the Owner sees it on Approvals; opening is logged', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens DEMO Office Needs Mart → Bank accounts');
  await actAs(page, 'sales', '/vendors');
  await page.getByRole('searchbox', { name: 'Search vendors' }).fill('Office Needs');
  await page.getByRole('row', { name: /DEMO Office Needs Mart/ }).click();
  await page.getByRole('tab', { name: /Bank accounts/ }).click();

  // With a copy: the bank's name is suggested from the IFSC; the branch is typed.
  await step(page, "Sales adds a bank account; the bank's name comes from the IFSC; the cheque copy is attached");
  await page.getByRole('button', { name: 'Add a bank account' }).click();
  await fill(page, { ifsc: 'ICIC0001234', branch: 'DEMO Andheri East', accountName: 'DEMO Office Needs Mart', accountNumber: '000777888999' });
  await page.getByRole('button', { name: 'Use “ICICI Bank”' }).click();
  await page.getByLabel('Copy of the cancelled cheque or bank letter').setInputFiles(await demoCheque('DEMO-cheque.pdf'));
  await snap(page, '13-bank-account-form');
  await beat(page);
  await step(page, "Sales saves: it waits for an Owner's approval; the cheque copy can be opened");
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByText('Bank account saved. It waits for approval by an Owner (another Owner if you are one).')).toBeVisible();
  const withCopy = page.getByRole('row', { name: /•••• 8999/ });
  await expect(withCopy).toContainText('ICICI Bank');
  await expect(withCopy).toContainText('DEMO Andheri East');
  const link = withCopy.getByRole('link', { name: 'Open cheque copy (DEMO-cheque.pdf)' });
  await expect(link).toBeVisible();
  // The uploader may open it.
  const copyHref = (await link.getAttribute('href'))!;
  const opened = await page.request.get(copyHref);
  expect(opened.status()).toBe(200);
  expect(opened.headers()['content-type']).toBe('application/pdf');

  // Without a copy, then attached later (Cancel first).
  await step(page, 'Sales adds a second account without a cheque copy');
  await page.getByRole('button', { name: 'Add a bank account' }).click();
  await fill(page, { ifsc: 'SBIN0004321', bankName: 'State Bank of India', branch: 'DEMO Fort', accountName: 'DEMO Office Needs Mart', accountNumber: '000111222444' });
  await page.getByRole('button', { name: 'Save account' }).click();
  const without = page.getByRole('row', { name: /•••• 2444/ });
  await expect(without).toContainText('No cheque copy attached');
  await step(page, 'Sales attaches the copy later (Cancel first)');
  await without.getByRole('button', { name: 'Attach cheque copy' }).click();
  await without.getByRole('button', { name: 'Cancel' }).click();
  await without.getByRole('button', { name: 'Attach cheque copy' }).click();
  // A file named .pdf that is not a PDF is refused: the type is read from the content.
  await step(page, 'A file that only pretends to be a PDF is refused');
  await without.getByLabel('Cheque copy file').setInputFiles({ name: 'DEMO-not-a-pdf.pdf', mimeType: 'application/pdf', buffer: Buffer.from('MZ DEMO this is not a PDF') });
  await without.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect(without.getByText(/Only a PDF, JPG or PNG file can be attached/)).toBeVisible();
  await step(page, 'A real PDF is attached');
  await without.getByLabel('Cheque copy file').setInputFiles(await demoCheque('DEMO-bank-letter.pdf'));
  await without.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect(page.getByText('Cheque copy attached.')).toBeVisible();
  await expect(without.getByRole('link', { name: 'Open cheque copy (DEMO-bank-letter.pdf)' })).toBeVisible();
  await snap(page, '14-bank-accounts-cheque-copy');

  // The Accounts head neither approves nor opens it: no link, and the address refuses.
  await step(page, 'The Accounts head cannot open the cheque copy');
  await actAs(page, 'head', page.url());
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  await expect(page.getByRole('link', { name: /Open cheque copy/ })).toHaveCount(0);
  await expect(page.getByText('Cheque copy attached by DEMO Sales').first()).toBeVisible();
  expect((await page.request.get(copyHref)).status()).toBe(403);

  // The Owner sees both on Approvals, opens one and approves.
  await step(page, 'The Owner sees the account and its cheque copy on Approvals');
  await actAs(page, 'owner', '/approvals');
  const approval = page.getByRole('row', { name: /DEMO Office Needs Mart.*000777888999/ });
  await expect(approval).toContainText('ICICI Bank, DEMO Andheri East');
  const ownerLink = approval.getByRole('link', { name: 'Open cheque copy (DEMO-cheque.pdf)' });
  await expect(ownerLink).toBeVisible();
  await snap(page, '15-approvals-cheque-copy');
  expect((await page.request.get((await ownerLink.getAttribute('href'))!)).status()).toBe(200);
  await step(page, 'The Owner approves');
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Bank account of DEMO Office Needs Mart approved.')).toBeVisible();
  // An account with no copy says so on Approvals.
  await step(page, 'An account added without a copy says “No cheque copy attached” on Approvals');
  await actAs(page, 'sales', '/vendors');
  const mills = await (await page.request.get('/vendors?q=Gujarat%20Steel')).json();
  const r = await page.request.post(`/vendors/${mills.vendors[0].id}/bank-accounts`, {
    headers: { origin: `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}` },
    data: { ifsc: 'SBIN0009999', bankName: 'State Bank of India', branch: 'DEMO Sanand', accountName: 'DEMO Gujarat Steel Mills', accountNumber: '000999000111' },
  });
  expect(r.status()).toBe(201);
  await actAs(page, 'owner', '/approvals');
  await expect(page.getByRole('row', { name: /000999000111/ })).toContainText('No cheque copy attached');

  // The vendor's History shows who opened the copy, and when.
  await step(page, "The vendor's History shows who opened the cheque copy, and when");
  await page.goto('/vendors');
  await page.getByRole('searchbox', { name: 'Search vendors' }).fill('Office Needs');
  await page.getByRole('row', { name: /DEMO Office Needs Mart/ }).click();
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByRole('row', { name: /Cheque copy DEMO-cheque\.pdf.*opened/ }).first()).toBeVisible();
  await snap(page, '16-vendor-history-cheque-opened');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-10-bank-cheque-copy', OUT_2A2);
});

test('2A2-IMPORT — Import customers: an overseas row and the list columns by name; a name not in a list is a problem row', async ({ page }) => {
  await actAs(page, 'head', '/import/customers');
  const headers = ['Customer name', 'Overseas / export (Yes/No)', 'Country (overseas only)', 'Customer category', 'Sales person', 'Address line 1', 'City', 'PIN code', 'Contact person', 'Contact designation', 'Email', 'Credit days (or Advance)'];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Customers');
  ws.addRow(headers);
  ws.addRow(['DEMO Import Muscat Tools LLC', 'Yes', 'Oman', 'OEM', 'DEMO Sales', 'Way 3201, Rusayl', 'Muscat', 'PC 124', 'DEMO Muscat Buyer', 'Purchase', 'muscat@example.test', 'Advance']);
  ws.addRow(['DEMO Import Wrong Category', 'Yes', 'Oman', 'Pumps', '', 'Way 1', 'Sohar', '', 'DEMO X', '', 'x@example.test', 'Advance']);
  const file = { name: 'demo-overseas.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  await page.getByLabel('File to import').setInputFiles(file);
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('1 ready')).toBeVisible();
  await expect(page.getByText(/Customer category “Pumps” is not in the list/)).toBeVisible();
  await snap(page, '17-import-overseas-and-lists');
  await page.getByRole('button', { name: 'Import 1 good row' }).click();
  await expect(page.getByText(/^Imported 1 row as import #\d+\./)).toBeVisible();
  const found = await (await page.request.get('/customers?q=DEMO%20Import%20Muscat')).json();
  expect(found.customers[0]).toMatchObject({ overseas: true, countryName: 'Oman', categoryName: 'OEM', salesPersonName: 'DEMO Sales' });
});
