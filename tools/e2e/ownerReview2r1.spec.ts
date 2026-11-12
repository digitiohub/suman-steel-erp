// Step 2r1 — the owner's review, batch 1, end to end in a real browser on the demo database.
// With RECORD=1 each flow is also saved as a GIF, an MP4 and a picture strip in docs/screens/step2r1/.

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, dbUrl, OUT_2R1, saveGif, shot, startRecording, step } from './support.js';

const gstin = (p14: string) => p14 + gstinCheckDigit(p14);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const snap = (page: Page, name: string) => shot(page, name, OUT_2R1);

async function fill(page: Page, values: Record<string, string>): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    const el = field(page, name);
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(value);
    else await el.fill(value);
    await el.blur();
  }
}

test.describe.configure({ mode: 'serial' });

test('2R1 flow 1 — C12/C13: a customer with 2 plants and 3 contacts in one save', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens “Add a customer” and types the name and GSTIN');
  await actAs(page, 'sales', '/customers');
  await page.getByRole('button', { name: 'Add a customer' }).click();
  await fill(page, { legalName: 'DEMO Kolhapur Forge Tools Pvt Ltd', gstin: gstin('27AAFCQ7201M1Z') });
  await expect(page.getByText('State: Maharashtra')).toBeVisible();

  await step(page, 'Sales fills in the first plant and its first contact, ticked for Invoice & DC');
  await fill(page, {
    'plants.0.plantName': 'DEMO Kolhapur Forge — Shiroli Plant',
    'plants.0.creditBasis': 'credit',
    'plants.0.creditDays': '30',
    'plants.0.creditLimit': '300000',
    'plants.0.billing.line1': 'B-14, MIDC Shiroli',
    'plants.0.billing.city': 'Kolhapur',
    'plants.0.billing.pincode': '416122',
    'plants.0.contacts.0.name': 'DEMO Sunil Patil',
    'plants.0.contacts.0.mobile': '9000000301',
  });
  await field(page, 'plants.0.contacts.0.forInvoice').check();
  await beat(page);

  await step(page, 'Sales clicks “+ Add contact” and adds the accounts person, ticked for Outstanding & Ledger');
  await page.getByRole('button', { name: '+ Add contact' }).first().click();
  await fill(page, { 'plants.0.contacts.1.name': 'DEMO Meena Kulkarni', 'plants.0.contacts.1.mobile': '9000000302' });
  await field(page, 'plants.0.contacts.1.forOutstanding').check();
  await beat(page);

  await step(page, 'Sales clicks “+ Add plant” and fills in the second plant with one contact, not ticked yet');
  await page.getByRole('button', { name: '+ Add plant' }).click();
  await fill(page, {
    'plants.1.plantName': 'DEMO Kolhapur Forge — Gokul Shirgaon Plant',
    'plants.1.creditBasis': 'credit',
    'plants.1.creditDays': '45',
    'plants.1.creditLimit': '200000',
    'plants.1.billing.line1': 'C-7, MIDC Gokul Shirgaon',
    'plants.1.billing.city': 'Kolhapur',
    'plants.1.billing.pincode': '416234',
    'plants.1.contacts.0.name': 'DEMO Ajay More',
    'plants.1.contacts.0.mobile': '9000000303',
  });
  const warning = page.getByRole('status', { name: 'Contact purposes' });
  await expect(warning).toContainText('DEMO Kolhapur Forge — Gokul Shirgaon Plant: no contact is ticked for Invoice & DC.');
  await snap(page, '01-customer-form-two-plants-three-contacts');
  await beat(page, 1200);

  await step(page, 'A soft warning: the second plant has no Invoice & DC contact. Sales ticks it');
  await field(page, 'plants.1.contacts.0.forInvoice').check();
  await expect(warning).toHaveCount(0);
  await beat(page);

  await step(page, 'Sales clicks Save once: the customer, both plants and all three contacts are saved together');
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Kolhapur Forge Tools Pvt Ltd' })).toBeVisible();
  await page.getByRole('tab', { name: /Plants/ }).click();
  const sunil = page.locator('li', { hasText: 'DEMO Sunil Patil' });
  await expect(sunil).toContainText('Invoice & DC');
  await expect(page.locator('li', { hasText: 'DEMO Meena Kulkarni' })).toContainText('Outstanding & Ledger');
  await expect(page.locator('li', { hasText: 'DEMO Ajay More' })).toContainText('Invoice & DC');
  await expect(page.getByRole('status', { name: 'Contact purposes' })).toHaveCount(0);
  await snap(page, '02-customer-view-badges');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-2r1-1-customer-two-plants-three-contacts', OUT_2R1);
});

test('2R1 flow 2 — V08: a vendor with 2 contacts and a bank account in one save, then the Owner approves', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens “Add a vendor” and fills in the name, GSTIN and address');
  await actAs(page, 'sales', '/vendors');
  await page.getByRole('button', { name: 'Add a vendor' }).click();
  await fill(page, { legalName: 'DEMO Ichalkaranji Alloy Bars' });
  await page.getByRole('checkbox', { name: 'Supplier' }).check();
  await fill(page, { gstin: gstin('27AAFCV7202N1Z'), creditDays: '30', 'address.line1': 'Plot 22, Kabnur MIDC', 'address.city': 'Ichalkaranji', 'address.pincode': '416115' });
  await expect(page.getByText('State: Maharashtra')).toBeVisible();

  await step(page, 'Sales types two contacts with “+ Add contact”: one gets the purchase orders, the other payments & ledger');
  await fill(page, { 'contacts.0.name': 'DEMO Prakash Desai', 'contacts.0.mobile': '9000000311' });
  await page.getByRole('button', { name: '+ Add contact' }).click();
  await fill(page, { 'contacts.1.name': 'DEMO Kavita Jadhav', 'contacts.1.mobile': '9000000312' });
  const warn = page.getByRole('status', { name: 'Contact purposes' });
  await expect(warn).toContainText('No contact of this vendor is ticked for Purchase orders.');
  await field(page, 'contacts.0.forPurchaseOrders').check();
  await field(page, 'contacts.1.forPayments').check();
  await expect(warn).toHaveCount(0);
  await beat(page);

  await step(page, "Sales clicks “+ Add bank account”; the bank's name is suggested from the IFSC");
  await page.getByRole('button', { name: '+ Add bank account' }).click();
  await fill(page, { 'bankAccounts.0.ifsc': 'HDFC0002468', 'bankAccounts.0.branch': 'DEMO Ichalkaranji branch', 'bankAccounts.0.accountName': 'DEMO Ichalkaranji Alloy Bars' });
  await page.getByRole('button', { name: 'Use “HDFC Bank”' }).click();
  await expect(field(page, 'bankAccounts.0.bankName')).toHaveValue('HDFC Bank');

  await step(page, 'Sales types the account number twice; a slip in the second one is caught at once');
  await fill(page, { 'bankAccounts.0.accountNumber': '000246813579', 'bankAccounts.0.accountNumberConfirm': '000246813570' });
  await expect(page.getByText('The account number typed again does not match: type it again, carefully.')).toBeVisible();
  await fill(page, { 'bankAccounts.0.accountNumberConfirm': '000246813579' });
  await expect(page.getByText('The account number typed again does not match: type it again, carefully.')).toHaveCount(0);
  await expect(page.getByText('Will wait for an Owner’s approval')).toBeVisible();
  await snap(page, '03-vendor-form-contacts-bank');
  await beat(page, 1200);

  await step(page, 'Sales saves once: the vendor, both contacts and the bank account are saved; the account waits for an Owner');
  await page.getByRole('button', { name: 'Save vendor' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Ichalkaranji Alloy Bars' })).toBeVisible();
  await expect(page.locator('li', { hasText: 'DEMO Prakash Desai' })).toBeVisible();
  await expect(page.locator('li', { hasText: 'DEMO Kavita Jadhav' })).toContainText('Payments & ledger');
  await expect(page.locator('li', { hasText: 'DEMO Prakash Desai' })).toContainText('Purchase orders');
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  await expect(page.getByRole('cell', { name: 'Pending approval' })).toBeVisible();
  await expect(page.getByText('•••• 3579')).toBeVisible();
  await expect(page.getByText('000246813579')).toHaveCount(0);
  await beat(page, 1200);

  await step(page, 'The Owner opens Approvals and sees the account with its full number');
  await actAs(page, 'owner', '/approvals');
  const row = page.getByRole('row', { name: /DEMO Ichalkaranji Alloy Bars/ });
  await expect(row).toContainText('000246813579');
  await expect(row).toContainText('HDFC Bank, DEMO Ichalkaranji branch');
  await snap(page, '04-owner-approvals');
  await beat(page, 1200);
  await step(page, 'The Owner approves the bank account');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Bank account of DEMO Ichalkaranji Alloy Bars approved.')).toBeVisible();

  await step(page, "The vendor's bank account now shows Approved by DEMO Owner, and is the default account");
  await page.goto('/vendors');
  await page.getByRole('searchbox', { name: 'Search vendors' }).fill('Ichalkaranji');
  await page.getByRole('cell', { name: /DEMO Ichalkaranji Alloy Bars/ }).click();
  await page.getByRole('tab', { name: /Bank accounts/ }).click();
  await expect(page.getByRole('cell', { name: /Approved/ })).toContainText('DEMO Owner');
  await expect(page.getByRole('cell', { name: /Default/ })).toBeVisible();
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-2r1-2-vendor-contacts-bank-approval', OUT_2R1);
});

async function pick(page: Page, name: string, textStart: string): Promise<void> {
  const el = page.locator(`[name="${name}"]`);
  await el.locator('option').filter({ hasText: textStart }).first().waitFor({ state: 'attached' });
  const options = await el.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })));
  const hit = options.find((o) => o.text.startsWith(textStart));
  if (!hit) throw new Error(`no option starting “${textStart}” in ${name}`);
  await el.selectOption(hit.value);
}

test('2R1 flow 4 — O13 (owner, 12 Nov 2026): a draft PO is sent before the rate is final, then the rate is entered, confirmed and sent', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Purchase starts an order for DEMO Mumbai Alloys: 1,500 kg of P20 flat 100 × 50, the rate still being settled through a broker');
  await actAs(page, 'purchase', '/purchase-orders/new');
  await pick(page, 'vendorId', 'DEMO Mumbai Alloys');
  await page.getByRole('button', { name: 'Add a line' }).click();
  // A pause with the new line still empty must not blank the form (Phase 3a bug, fixed in 2r1).
  await page.waitForTimeout(800);
  await expect(page.locator('[name="lines.0.productId"]')).toBeVisible();
  await pick(page, 'lines.0.productId', 'P20 Flat 100 × 50');
  await page.locator('[name="lines.0.quantity"]').fill('1500');
  await expect(page.locator('[name="lines.0.rate"]')).toHaveValue('');
  await beat(page);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { name: 'Draft purchase order' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Before it can be confirmed' })).toContainText('enter the rate');

  await step(page, 'Purchase clicks “Send draft to vendor”, chooses “Through broker” for the rate column and records it as sent on WhatsApp');
  await page.getByRole('button', { name: 'Send draft to vendor' }).click();
  await page.getByRole('radio', { name: 'Through broker' }).check();
  await page.locator('[name="via"]').selectOption('whatsapp');
  await page.locator('[name="sendNote"]').fill('DEMO quantity confirmed, rate via broker');
  await snap(page, '09-draft-send-box');
  await page.getByRole('button', { name: 'Record the draft as sent' }).click();
  await expect(page.locator('.notice').first()).toContainText(/Draft DPO\/\d\d-\d\d\/\d{4} recorded as sent/);

  await step(page, 'The draft now has its permanent reference DPO/26-27/…, and the send is recorded (who, how, when); it is still a draft');
  await expect(page.locator('.view-head h2')).toHaveText(/^Draft purchase order DPO\/\d\d-\d\d\/\d{4}$/);
  await expect(page.getByText(/Draft\s*On WhatsApp, .* — recorded by DEMO Purchase: DEMO quantity confirmed, rate via broker/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download draft PDF' })).toHaveAttribute('href', /order\.pdf$/);
  const pdf = await page.request.get((await page.getByRole('link', { name: 'Download draft PDF' }).getAttribute('href')) ?? '');
  expect(pdf.headers()['content-disposition']).toMatch(/DPO-\d\d-\d\d-\d{4}\.pdf/);

  await step(page, 'The WhatsApp text for the vendor says DRAFT — rate to be confirmed, with “Through broker” for the rate and no total');
  await page.getByRole('button', { name: 'Send draft to vendor' }).click();
  await page.getByRole('button', { name: 'WhatsApp text' }).click();
  await expect(page.getByRole('textbox', { name: 'WhatsApp text' })).toHaveValue(/^DRAFT purchase order DPO\/\d\d-\d\d\/\d{4} from SUMAN STEELS INDIA LLP .* rate to be confirmed/);
  await expect(page.getByRole('textbox', { name: 'WhatsApp text' })).toHaveValue(/rate: Through broker/);
  await snap(page, '10-draft-whatsapp-text');
  await beat(page, 1200);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await step(page, 'The broker settles the rate at ₹96.50 per kg: Purchase changes the draft and types the rate');
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.locator('[name="lines.0.rate"]').fill('96.50');
  await expect(page.getByLabel('Totals')).toContainText('₹1,70,805');
  await beat(page);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status', { name: 'Before it can be confirmed' })).toHaveCount(0);

  await step(page, 'Purchase confirms: the usual checks pass, the order takes its PO number and says “Against draft DPO/…”');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('.notice').first()).toContainText(/Confirmed as PO\/\d\d-\d\d\/\d{4}\. It can be sent now\./);
  await expect(page.locator('.view-head h2')).toHaveText(/^PO\/\d\d-\d\d\/\d{4}$/);
  await expect(page.locator('.view-head')).toContainText(/Against draft DPO\/\d\d-\d\d\/\d{4}/);
  await snap(page, '11-confirmed-against-draft');

  await step(page, 'Purchase sends the final order again and records it: both the draft send and the order send are on the order');
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await page.locator('[name="via"]').selectOption('email');
  await page.getByRole('button', { name: 'Record as sent' }).click();
  await expect(page.locator('.notice').first()).toContainText('Recorded as sent');
  await expect(page.getByText(/^By email, .* — recorded by DEMO Purchase/)).toBeVisible();
  await expect(page.getByText(/Draft\s*On WhatsApp/)).toBeVisible();
  await snap(page, '12-final-order-sent');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-2r1-4-draft-po-sent-before-rate', OUT_2R1);
});

// The style of saved values before step 2r1, re-applied on top of the new one only to show the difference.
const OLD_STYLE = `
  table { font-size: 0.92rem !important; }
  td { color: inherit !important; }
  dl.facts dt { color: #6b7280 !important; }
  dl.facts dd { font-size: inherit !important; color: inherit !important; font-weight: 400 !important; }
  dl.facts dd .small, td .small, td.small, .value-sub { font-size: 0.85rem !important; color: #6b7280 !important; }
  td code, dl.facts dd code { font-size: 0.8rem !important; color: inherit !important; }
`;

test('2R1 flow 3 — the value font: before and after', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'A customer’s page as it looked before: values in plain black, lists and notes in smaller letters');
  await actAs(page, 'sales', '/customers');
  await page.getByRole('searchbox', { name: 'Search customers' }).fill('Kolhapur Forge');
  await page.getByRole('cell', { name: /DEMO Kolhapur Forge Tools/ }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Kolhapur Forge Tools Pvt Ltd' })).toBeVisible();
  const old = await page.addStyleTag({ content: OLD_STYLE });
  await snap(page, '05-font-before');
  await beat(page, 2000);

  await step(page, 'Now: every value is the size of the form’s boxes, dark navy and a little bolder; labels stay grey');
  await old.evaluate((el) => (el as Element).remove());
  await snap(page, '06-font-after');
  await beat(page, 2000);

  await step(page, 'For comparison only: the same page with the values in red (red is kept for errors and warnings)');
  await page.evaluate(() => document.documentElement.style.setProperty('--value', '#c62828'));
  await snap(page, '07-font-red-for-comparison');
  await beat(page, 2000);
  await page.evaluate(() => document.documentElement.style.removeProperty('--value'));

  await step(page, 'The Plants tab: contacts, addresses and badges in the same size and colour');
  await page.getByRole('tab', { name: /Plants/ }).click();
  await snap(page, '08-font-after-plants');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-2r1-3-value-font-before-after', OUT_2R1);
});

/** Lists and view pages of every master: [list path, search text to open one record (or null)]. */
const MASTER_PAGES: [string, string | null][] = [
  ['/customers', 'DEMO'],
  ['/vendors', 'DEMO'],
  ['/transporters', 'DEMO'],
  ['/products', null],
  ['/grades', null],
  ['/shapes', null],
  ['/hsn-codes', null],
  ['/charges', null],
  ['/tally-ledgers', null],
  ['/gst-ledgers', null],
  ['/stock-items', null],
  ['/requisitions', null],
  ['/purchase-orders', null],
];

/** Every saved value on the page that is shown smaller than the form's input boxes. */
async function smallerValues(page: Page, inputPx: number): Promise<string[]> {
  return page.evaluate((px) => {
    const out: string[] = [];
    const values = document.querySelectorAll<HTMLElement>('main dl.facts dd, main dl.facts dd *, main td, main td *, main .value-sub, main .value-line');
    for (const el of values) {
      if (!el.textContent?.trim()) continue;
      if (el.closest('.tag, .badge, button, .field-hint, .field-error, .notice, form')) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size + 0.01 < px) out.push(`${el.tagName.toLowerCase()}.${el.className || '-'} “${el.textContent.trim().slice(0, 40)}” ${size}px`);
    }
    return out;
  }, inputPx);
}

test('2R1-17 — On every master list and view page, saved values are the size of the form’s inputs', async ({ page }) => {
  await actAs(page, 'owner', '/customers');
  await page.getByRole('button', { name: 'Add a customer' }).click();
  const inputPx = await field(page, 'legalName').evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(inputPx).toBeGreaterThan(0);

  const problems: string[] = [];
  let viewPages = 0;
  for (const [list] of MASTER_PAGES) {
    await page.goto(list);
    await page.locator('main table tbody tr').first().waitFor();
    for (const p of await smallerValues(page, inputPx)) problems.push(`${list}: ${p}`);
    const before = page.url();
    await page.locator('main table tbody tr').first().locator('td').first().click();
    await page.waitForTimeout(300);
    if (page.url() !== before) {
      viewPages++;
      await page.locator('main h1, main h2').first().waitFor();
      for (const p of await smallerValues(page, inputPx)) problems.push(`${page.url().replace(/^https?:\/\/[^/]+/, '')}: ${p}`);
      // Values use the shared label : value style, in the theme's value colour.
      const dd = page.locator('main dl.facts dd').first();
      if (await dd.count()) {
        const colour = await dd.evaluate((e) => getComputedStyle(e).color);
        const theme = await page.evaluate(() => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--value)';
          document.body.append(probe);
          const c = getComputedStyle(probe).color;
          probe.remove();
          return c;
        });
        expect(colour, `${page.url()}: value colour`).toBe(theme);
      }
    }
  }
  expect(viewPages).toBeGreaterThanOrEqual(5);
  expect(problems, problems.join('\n')).toEqual([]);
});

test('2R1-18 / 2R1-19 — Editing a vendor keeps an empty WhatsApp number empty and keeps a designation deactivated since (Codex review)', async ({ page }) => {
  const db = new pg.Client({ connectionString: dbUrl() });
  await db.connect();
  try {
    await db.query(`INSERT INTO erp.list_entry (list, name) VALUES ('contact_designation', 'DEMO Retired Title') ON CONFLICT DO NOTHING`);
    await actAs(page, 'owner', '/vendors');
    await page.getByRole('button', { name: 'Add a vendor' }).click();
    await fill(page, { legalName: 'DEMO Landline Steel Traders' });
    await page.getByRole('checkbox', { name: 'Supplier' }).check();
    await fill(page, { gstin: gstin('27AAFCL7219R1Z'), creditDays: '30', 'contacts.0.name': 'DEMO Landline Desk', 'contacts.0.mobile': '9000000219' });
    await field(page, 'contacts.0.designationId').selectOption({ label: 'DEMO Retired Title' });
    await page.getByRole('checkbox', { name: 'WhatsApp: same as mobile' }).uncheck();
    await expect(field(page, 'contacts.0.whatsapp')).toHaveValue('');
    await page.getByRole('button', { name: 'Save vendor' }).click();
    await expect(page.getByRole('heading', { name: 'DEMO Landline Steel Traders' })).toBeVisible();
    const vendorId = Number(new URL(page.url()).pathname.split('/').pop());
    const saved = async () => (await db.query(`SELECT k.whatsapp, d.name AS designation FROM erp.contact k LEFT JOIN erp.list_entry d ON d.id = k.designation_id WHERE k.vendor_id = $1`, [vendorId])).rows[0];
    expect(await saved()).toEqual({ whatsapp: null, designation: 'DEMO Retired Title' });

    // The title is retired on the Lists screen meanwhile.
    await db.query(`UPDATE erp.list_entry SET is_active = false, status_reason = 'DEMO retired' WHERE list = 'contact_designation' AND name = 'DEMO Retired Title'`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'WhatsApp: same as mobile' })).not.toBeChecked();
    await expect(field(page, 'contacts.0.whatsapp')).toHaveValue('');
    await expect(field(page, 'contacts.0.designationId').locator('option:checked')).toHaveText('DEMO Retired Title');
    await fill(page, { creditDays: '45' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'DEMO Landline Steel Traders' })).toBeVisible();
    expect(await saved()).toEqual({ whatsapp: null, designation: 'DEMO Retired Title' });
    expect((await db.query(`SELECT credit_days FROM erp.vendor WHERE id = $1`, [vendorId])).rows[0].credit_days).toBe(45);
  } finally {
    await db.end();
  }
});

test('2R1-24 — The vendor edit form never offers an account waiting for approval (new or a replacement) as the default (Codex review, owner 13 Nov 2026)', async ({ page }) => {
  const db = new pg.Client({ connectionString: dbUrl() });
  await db.connect();
  try {
    // Setup as the previous screens would leave it: an approved account and its pending replacement.
    const v = (await db.query<{ id: number }>(
      `INSERT INTO erp.vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('DEMO Pending Swap Mills', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], true, '27') RETURNING id::int AS id`,
    )).rows[0]!.id;
    const owner = (await db.query<{ id: number }>(`SELECT id::int AS id FROM erp.app_user WHERE email = 'owner@example.test'`)).rows[0]!.id;
    const sales = (await db.query<{ id: number }>(`SELECT id::int AS id FROM erp.app_user WHERE email = 'sales@example.test'`)).rows[0]!.id;
    const old = (await db.query<{ id: number }>(
      `INSERT INTO erp.vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, status, decided_by, decided_at, is_default)
       VALUES ($1, 'DEMO Pending Swap Mills', '900011112222', 'HDFC0001234', 'HDFC Bank', 'DEMO Branch', $2, 'approved', $3, now(), true) RETURNING id::int AS id`, [v, sales, owner],
    )).rows[0]!.id;
    await db.query(
      `INSERT INTO erp.vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, replaces_id)
       VALUES ($1, 'DEMO Pending Swap Mills', '900099993333', 'HDFC0001234', 'HDFC Bank', 'DEMO Branch', $2, $3)`, [v, sales, old],
    );
    await actAs(page, 'sales', `/vendors/${v}/edit`);
    const replacement = page.locator('.row-box', { hasText: 'Replaces the account ending 2222 once an Owner approves it' });
    await expect(replacement).toHaveCount(1);
    await expect(replacement.getByRole('radio', { name: 'Default account for payments' })).toHaveCount(0);
    await expect(replacement).toContainText('Pending Owner approval — can become default after approval');
    // A brand-new account added on the form is pending too: no default choice, the same words.
    await page.getByRole('button', { name: '+ Add bank account' }).click();
    const added = page.locator('.row-box', { hasText: 'Will wait for an Owner’s approval' });
    await expect(added.getByRole('radio', { name: 'Default account for payments' })).toHaveCount(0);
    await expect(added).toContainText('Pending Owner approval — can become default after approval');
    await expect(page.locator('.row-box', { hasText: 'Approved' }).getByRole('radio', { name: 'Default account for payments' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Change number or IFSC' })).toHaveCount(0);
  } finally {
    await db.end();
  }
});

