// Phase 3b1 — goods receipt (GRN), racks, stock and opening stock, in a real browser on the demo data, with the
// owner's answers of 13 Nov 2026: bars added one by one with their number at once (YYMMDD + the day's serial), the
// actual size, three weights and two checks, the weight-difference levels, closing the balance of an order line,
// opening stock counted by Stores and valued by the Accounts head, and the How-to guides. Eight recorded flows for the
// owner, then every other new button pressed once and its result checked on screen.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase3b1/
//
// Each flow makes its own DEMO order first (straight in the demo database, as Purchase would have made it), so it does
// not depend on what the other flows did with the shared demo orders.

import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, dbUrl, OUT_3B1, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_3B1);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);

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
  const el = field(page, name);
  await el.locator('option').filter({ hasText: textStart }).first().waitFor({ state: 'attached' });
  const options = await el.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })));
  const hit = options.find((o) => o.text.startsWith(textStart));
  if (!hit) throw new Error(`no option starting “${textStart}” in ${name}`);
  await el.selectOption(hit.value);
}

async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** A DEMO supplier of its own, with its billing address (as Purchase's vendor master would have it). */
async function vendor(name: string, pan: string): Promise<void> {
  const g = `27${pan}1Z`;
  await sql(
    `WITH v AS (INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
                VALUES ($1, ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $2, $3, '27', 30) RETURNING id)
     INSERT INTO erp.address (vendor_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Plot 9, MIDC Satpur', 'Nashik', '27', '422007' FROM v`,
    [name, g + gstinCheckDigit(g), pan],
  );
}

/** An order as Purchase makes it: a draft, or confirmed and sent. Returns its id. */
async function order(vendorName: string, product: string, quantity: string, rate: string | null, confirm: boolean): Promise<number> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    await c.query('BEGIN');
    const by = (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Purchase'`)).rows[0]!.id;
    const o = await c.query<{ id: number }>(
      `INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state)
       SELECT (SELECT min(id) FROM erp.company), v.id, current_date, erp.next_working_day(current_date), v.credit_days, 'paid', $2, false FROM erp.vendor v WHERE v.legal_name = $1
       RETURNING id::int AS id`,
      [vendorName, by],
    );
    const id = o.rows[0]!.id;
    await c.query(
      `INSERT INTO erp.purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate)
       SELECT $1, 1, p.id, $3::numeric, 'kg', $3::numeric, $4::numeric, 'per_kg', p.hsn_id,
              erp.gst_rate_line_on(p.hsn_id, current_date), erp.gst_rate_on(p.hsn_id, current_date)
         FROM erp.product p WHERE erp.product_label(p.id) = $2`,
      [id, product, quantity, rate],
    );
    if (confirm) {
      await c.query(`SELECT erp.require_reviewed('purchase_order', $1, erp.review_version('purchase_order', $1))`, [id]);
      await c.query(
        `WITH n AS (SELECT * FROM erp.next_document_number('purchase_order', 'purchase_order', current_date, $2))
         UPDATE erp.purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = $2, confirmed_at = now(), approval = 'not_needed' FROM n WHERE purchase_order.id = $1`,
        [id, by],
      );
      await c.query(`INSERT INTO erp.purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES ($1, 0, 'whatsapp', now(), $2)`, [id, by]);
      await c.query(`UPDATE erp.purchase_order SET status = 'sent', sent_at = now(), sent_by = $2, sent_via = 'whatsapp' WHERE id = $1`, [id, by]);
    }
    await c.query('COMMIT');
    return id;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    await c.end();
  }
}

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('DEMO weighbridge slip')]);
const barNumber = (page: Page) => page.getByRole('status', { name: 'Bar number given' }).locator('strong');

/** Stores opens a GRN for the vendor's challan: the vendor, the challan, the order line and its weights. */
async function openGrn(page: Page, vendorName: string, challan: string, product: string, weights: { vendor?: string; actual?: string }): Promise<string> {
  await actAs(page, 'stores', '/grns/new');
  await pick(page, 'vendorId', vendorName);
  await field(page, 'challanNo').fill(challan);
  await page.getByRole('row').filter({ hasText: product }).getByRole('button', { name: 'Receive this' }).click();
  if (weights.vendor) await field(page, 'lines.1.vendorWeightKg').fill(weights.vendor);
  if (weights.actual) await field(page, 'lines.1.actualWeightKg').fill(weights.actual);
  await page.getByRole('button', { name: 'Open the GRN — then add the bars' }).click();
  await expect(page.locator('.view-head h2')).toHaveText('Open GRN (draft)');
  return new URL(page.url()).pathname;
}
/** "Add bar": the measured length, the rack (and the actual size); returns the number shown large. */
async function addBar(page: Page, lengthMm: string, rack: string, actualDia?: string): Promise<string> {
  const before = (await barNumber(page).count()) ? await barNumber(page).textContent() : null;
  await field(page, 'bar.1.lengthMm').fill(lengthMm);
  await pick(page, 'bar.1.rackId', rack);
  if (actualDia) {
    await page.getByLabel(/The actual size differs/).check();
    await field(page, 'bar.1.section.dia').fill(actualDia);
  }
  await page.getByRole('button', { name: 'Add bar', exact: true }).click();
  await expect(barNumber(page)).not.toHaveText(before ?? '—');
  const n = (await barNumber(page).textContent())!;
  expect(n).toMatch(/^\d{9,}$/);
  return n;
}
const serial = (n: string) => Number(n.slice(6));

test.describe.configure({ mode: 'serial' });

test('P01 / Q01 / Q03 — Two lorries at once: Stores opens two GRNs and adds the bars one by one; each bar gets the next number of the day, across both GRNs, shown large to paint on the bar end', async ({ page }, testInfo) => {
  await vendor('DEMO Nashik Bright Bars', 'AAKCN4410K');
  await vendor('DEMO Kolhapur Forge Works', 'AAKCK4413N');
  await order('DEMO Nashik Bright Bars', 'P20 Flat 100 × 50', '300', '182.00', true);
  await order('DEMO Kolhapur Forge Works', 'EN31 Round Ø50', '200', '95.00', true);
  await startRecording(page);

  await step(page, 'The first lorry: Stores opens a GRN for DEMO Nashik Bright Bars — challan DEMO-NBB/0412, vendor’s weight 160 kg, weighed here 159.4 kg');
  const grnA = await openGrn(page, 'DEMO Nashik Bright Bars', 'DEMO-NBB/0412', 'P20 Flat 100 × 50', { vendor: '160', actual: '159.4' });
  await beat(page);

  await step(page, 'Stores measures the first bar — 2200 mm — chooses its rack and presses “Add bar”: its number appears at once, large');
  const n1 = await addBar(page, '2200', 'W-A/R02/C1');
  await snap(page, '01-grn-add-bar-number');
  await beat(page, 1500);

  await step(page, `Stores paints ${n1} on the bar end. Meanwhile a second lorry arrives: Stores opens a GRN for DEMO Kolhapur Forge Works as well`);
  const grnB = await openGrn(page, 'DEMO Kolhapur Forge Works', 'DEMO-KFW/88', 'EN31 Round Ø50', { vendor: '88', actual: '88.2' });

  await step(page, 'This bar is Ø51, not the Ø50 ordered: Stores ticks “The actual size differs”, types 51 and the length 5500 mm, and adds it — the next number of the day');
  const n2 = await addBar(page, '5500', 'W-A/R01/C1', '51');
  expect(serial(n2)).toBe(serial(n1) + 1);
  await expect(page.getByRole('table', { name: 'Bars of line 1' })).toContainText('Actual Round Ø51');
  await expect(page.getByRole('table', { name: 'Bars of line 1' })).toContainText('88.199');
  await beat(page, 1500);

  await step(page, 'Back to the first lorry: the second bar measures 1850 mm — it gets the number after that, across both GRNs (one counter for the day)');
  await page.goto(grnA);
  const n3 = await addBar(page, '1850', 'W-A/R02/C1');
  expect(serial(n3)).toBe(serial(n1) + 2);
  await expect(page.getByRole('table', { name: 'Bars of line 1' })).toContainText(n1);
  await beat(page, 1200);

  await step(page, 'The weight check (Q05): vendor 160 kg, calculated from the measured bars 158.963 kg, weighed 159.4 kg — both differences within the tolerance');
  const check = page.getByRole('table', { name: 'Weight check' });
  await expect(check).toContainText('158.963');
  await expect(check).toContainText('Within tolerance');
  await snap(page, '02-grn-weight-check');
  await beat(page, 1500);

  await step(page, 'Stores presses “Post”: the GRN takes its number and both bars are in stock with the numbers painted on them');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head h2')).toHaveText(/^GRN\/\d\d-\d\d\/\d{4}$/);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');

  await step(page, 'The second GRN is posted too. Stock shows the Ø51 bar under the ordered product, with its actual size');
  await page.goto(grnB);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');
  await actAs(page, 'owner', '/stock');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill(n2);
  await expect(page.getByRole('row').filter({ hasText: n2 })).toContainText('Actual Round Ø51');
  await snap(page, '03-stock-actual-size');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-1-two-grns-bar-numbers', OUT_3B1);
});

test('O12 / N05 — Less than ordered: the balance stays open; Purchase closes the balance of that line with a reason, and the order is Received', async ({ page }, testInfo) => {
  const poId = (await sql<{ id: number }>(`SELECT o.id::int AS id FROM erp.purchase_order o JOIN erp.vendor v ON v.id = o.vendor_id WHERE v.legal_name = 'DEMO Nashik Bright Bars'`))[0]!.id;
  await startRecording(page);

  await step(page, 'Purchase opens the order to DEMO Nashik Bright Bars: 159.4 kg of 300 kg received, 140.6 kg still to come — the balance stays open');
  await actAs(page, 'purchase', `/purchase-orders/${poId}`);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Partially received');
  const line = page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' });
  await expect(line).toContainText('140.6 still to come');
  await beat(page, 1200);

  await step(page, 'The vendor says the rest will not come. Purchase presses “Close the balance”, chooses “Close it” and gives the reason');
  await line.getByRole('button', { name: 'Close the balance' }).click();
  const box = page.getByLabel('Close the balance of line 1');
  await box.getByLabel(/Close it — nothing more comes/).check();
  await box.getByRole('textbox').fill('DEMO mill has no more P20 flat this month');
  await snap(page, '04-close-balance');
  await beat(page);
  await box.getByRole('button', { name: 'Close the balance' }).click();

  await step(page, 'The balance is closed — who, how much and why is on the line — and with nothing else open the order is Received');
  await expect(page.locator('.notice').first()).toContainText('Line 1: 140.6 kg closed. Nothing else is open: the order is Received.');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Received');
  await expect(page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' })).toContainText('Balance closed');
  await snap(page, '05-balance-closed');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-2-less-than-ordered-close-balance', OUT_3B1);
});

test('Q05 — A weight difference within the upper limit: Stores posts it with a reason and the weighbridge photo; the Owner is alerted and marks it “Claim from vendor”', async ({ page }, testInfo) => {
  await vendor('DEMO Pune Precision Steels', 'AAKCP4412M');
  await order('DEMO Pune Precision Steels', 'EN31 Round Ø50', '600', '95.00', true);
  await startRecording(page);

  await step(page, 'Stores opens a GRN: the challan says 247 kg; three bars of 5500 mm are added; weighed here 254.3 kg');
  const path = await openGrn(page, 'DEMO Pune Precision Steels', 'DEMO-PPS/1', 'EN31 Round Ø50', { vendor: '247', actual: '254.3' });
  for (let i = 0; i < 3; i++) await addBar(page, '5500', 'W-A/R01/C1');

  await step(page, 'The weight check: 2.96% above the vendor’s weight — above the 2% tolerance, within the 5% limit. Stores types the reason');
  await expect(page.getByRole('table', { name: 'Weight check' })).toContainText('Above tolerance');
  await expect(page.getByRole('table', { name: 'Weight check' })).toContainText('+2.96%');
  await field(page, 'weightReason').fill('DEMO weighbridge slip shows 254.3 kg; challan under-states');
  await snap(page, '06-weight-difference-reason');
  await beat(page, 1200);

  await step(page, 'Stores attaches the photo of the weighbridge slip and presses “Post”: posted, and the stock can be used at once');
  await page.getByLabel('Weighbridge photo').setInputFiles({ name: 'weighbridge.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: 'Attach the photo' }).click();
  await expect(page.locator('.notice').first()).toContainText('Photo attached.');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');
  await expect(page.getByText('Weight difference — waiting for the Owner')).toBeVisible();

  await step(page, 'The Owner sees the alert at once: the three weights, both differences and the reason — and opens the GRN');
  await actAs(page, 'owner', '/alerts');
  const alert = page.getByRole('row').filter({ hasText: 'posted with a weight difference by DEMO Stores' }).first();
  await expect(alert).toContainText('254.300');
  await snap(page, '07-owner-alert');
  await beat(page, 1500);
  await alert.getByRole('link', { name: 'Open the GRN' }).click();
  await expect(page).toHaveURL(new RegExp(`${path}$`));

  await step(page, 'The Owner marks the line “Claim from vendor” with a note for the purchase bill');
  await page.getByRole('textbox', { name: 'Line 1 review note' }).fill('DEMO claim the 7.3 kg on the purchase bill');
  await page.getByRole('button', { name: 'Claim from vendor' }).click();
  await expect(page.getByText('Claim from vendor', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('DEMO Owner: DEMO claim the 7.3 kg on the purchase bill')).toBeVisible();
  await snap(page, '08-claim-from-vendor');

  await step(page, 'The GRN list shows the claims from vendors, for the purchase bill in step 3c');
  await page.goto('/grns');
  await page.getByLabel('Weight difference').selectOption('claim');
  await expect(page.getByRole('row').filter({ hasText: 'DEMO Pune Precision Steels' })).toContainText('Claim from vendor');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-3-weight-difference-claim', OUT_3B1);
});

test('Q05 — Above the upper limit the GRN waits: nothing is in stock until an Owner approves it with the weighbridge photo', async ({ page }, testInfo) => {
  await vendor('DEMO Thane Alloy House', 'AAKCT4414P');
  await order('DEMO Thane Alloy House', 'EN31 Round Ø50', '300', '95.00', true);
  await startRecording(page);

  await step(page, 'Stores opens a GRN: the challan says 79 kg, one bar of 5500 mm, weighed here 84.8 kg — 7.34% more, above the 5% upper limit');
  const path = await openGrn(page, 'DEMO Thane Alloy House', 'DEMO-TAH/5', 'EN31 Round Ø50', { vendor: '79', actual: '84.8' });
  await addBar(page, '5500', 'W-A/R01/C2');
  await expect(page.getByRole('table', { name: 'Weight check' })).toContainText('Above the upper limit');
  await page.getByLabel('Weighbridge photo').setInputFiles({ name: 'weighbridge.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: 'Attach the photo' }).click();
  await expect(page.locator('.notice').first()).toContainText('Photo attached.');
  await field(page, 'weightReason').fill('DEMO the challan looks wrong');
  await beat(page);

  await step(page, 'Stores presses “Post”: it waits for an Owner — the bar is not in stock yet');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for approval');
  await expect(page.getByRole('status', { name: 'Waiting for an Owner: the weight difference is above the upper limit' })).toBeVisible();
  await snap(page, '09-above-limit-waiting');
  await beat(page, 1500);

  await step(page, 'The Owner opens it, chooses “Accepted” and presses “Approve the weight”: the GRN is posted');
  await actAs(page, 'owner', path);
  await page.getByLabel('Decision on the weight').selectOption('accepted');
  await page.getByRole('textbox', { name: 'Note with the weight approval' }).fill('DEMO checked the slip with the vendor');
  await page.getByRole('button', { name: 'Approve the weight' }).click();
  await expect(page.locator('.notice').first()).toContainText(/Posted as GRN\//);
  await expect(page.getByText(/above the upper limit — approved by DEMO Owner/)).toBeVisible();
  await snap(page, '10-above-limit-approved');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-4-above-limit-waits-for-owner', OUT_3B1);
});

test('O14 / N05 — More than 5% above the order waits for an Owner: Stores cannot accept it; the Owner accepts it and the GRN is posted', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Stores opens the GRN waiting for approval: 640 kg arrived against an order of 600 kg — 6.67% more');
  await actAs(page, 'stores', '/grns');
  await openRow(page, 'Waiting for approval');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for approval');
  await expect(page.getByRole('status', { name: 'More than ordered' })).toContainText('6.67% over');
  await expect(page.getByRole('button', { name: 'Accept the extra quantity' })).toHaveCount(0);
  await snap(page, '11-over-receipt-waiting');
  await beat(page, 1500);

  await step(page, 'Above the 5% that Purchase may accept, only an Owner accepts it (O14). The Owner opens the same GRN');
  await actAs(page, 'owner', new URL(page.url()).pathname);
  await expect(page.getByRole('button', { name: 'Accept the extra quantity' })).toBeVisible();
  await beat(page);

  await step(page, 'The Owner clicks “Accept the extra quantity”: the GRN is posted with its number, and the order is received in full');
  await page.getByRole('button', { name: 'Accept the extra quantity' }).click();
  await expect(page.locator('.notice').first()).toContainText(/Posted as GRN\/\d\d-\d\d\/\d{4}/);
  await expect(page.getByText('More than ordered — accepted by DEMO Owner.')).toBeVisible();
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-5-over-receipt-waits-for-owner', OUT_3B1);
});

test('N04 — A GRN against a draft order without rates: the stock waits as “Rate pending”; Purchase enters the rate and confirms, and the value fills in', async ({ page }, testInfo) => {
  await vendor('DEMO Satara Tool Steels', 'AAKCS4411L');
  const poId = await order('DEMO Satara Tool Steels', 'EN31 Round Ø50', '200', null, false);
  await startRecording(page);

  await step(page, 'Purchase has a draft order of 200 kg EN31 Ø50 to DEMO Satara Tool Steels; the rate is not agreed yet. The goods arrive: Stores opens the GRN');
  await openGrn(page, 'DEMO Satara Tool Steels', 'DEMO-STS/77', 'EN31 Round Ø50', { actual: '169.5' });

  await step(page, 'Stores adds the two bars (5500 mm each) and posts the GRN');
  await addBar(page, '5500', 'W-A/R01/C2');
  await addBar(page, '5500', 'W-A/R01/C2');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');
  await expect(page.locator('.view-head')).toContainText('Rate pending');
  const bar = (await page.locator('.view code').filter({ hasText: /^\d{9}$/ }).first().textContent())!;   // the list may have many Ø50 bars by now
  await expect(page.locator('.notice').filter({ hasText: 'received — rate pending' }).first()).toBeVisible();

  await step(page, 'The bars are in stock and on the “Rate pending” report: the value is not known yet');
  await actAs(page, 'owner', '/rate-pending');
  await expect(page.getByRole('row').filter({ hasText: 'DEMO Satara Tool Steels' })).toHaveCount(2);
  await beat(page, 1200);

  await step(page, 'Purchase opens the draft order, types the agreed rate ₹96.00 per kg, saves and confirms: the stock value fills in by itself');
  await actAs(page, 'purchase', `/purchase-orders/${poId}`);
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await field(page, 'lines.0.rate').fill('96');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status', { name: 'Before it can be confirmed' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('.view-head h2')).toHaveText(/^PO\/\d\d-\d\d\/\d{4}$/);
  await actAs(page, 'owner', '/rate-pending');
  await expect(page.getByRole('row').filter({ hasText: 'DEMO Satara Tool Steels' })).toHaveCount(0);
  await page.goto('/stock');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill(bar);
  await expect(page.getByRole('row').filter({ hasText: '₹8,136' }).first()).toBeVisible();
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-6-draft-without-rate-then-value', OUT_3B1);
});

test('N11 — Opening stock: Stores imports and approves the count (bar numbers, “Rate pending”); the Accounts head enters the rates and approves the value', async ({ page }, testInfo) => {
  const codes = await sql<{ code: string; label: string }>(`SELECT code, erp.product_label(id) AS label FROM erp.product`);
  const code = (label: string) => codes.find((c) => c.label === label)!.code;
  const headers = ['Product code', 'Pieces', 'Length (mm)', 'Width (mm) — plates only', 'Weight (kg)', 'Location', 'Rack code', 'Heat number', 'Old marking', 'MTC reference'];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Opening stock');
  ws.addRow(headers);
  ws.addRow([code('INCONEL 718 Round Ø40'), '1', '2400', '', '24.700', 'Main stock', 'W-A/R01/C2', 'DEMO-IN-0611', 'IN-22', 'DEMO-MTC-0611']);
  ws.addRow([code('D2 Plate 20 thick'), '1', '800', '500', '62.800', 'Main stock', 'W-B/R01/C1', 'DEMO-D2-140', '', '']);
  ws.addRow([code('P20 Block 200 × 100'), '1', '300', '', '47.100', 'Main stock', 'W-Q/NONE', '', '', '']);
  ws.addRow([code('D2 Ring OD 160 × ID 80 × H 40'), '6', '', '', '27.900', 'Main stock', 'W-B/BIN-03', '', '', '']);
  const file = Buffer.from(await wb.xlsx.writeBuffer());
  await startRecording(page);

  await step(page, 'Stores opens “Import opening stock” and chooses the Excel file counted in the godown — no rates in it, an old marking where the bar has one');
  await actAs(page, 'stores', '/import/opening-stock');
  await page.locator('input[type="file"]').setInputFiles({ name: 'DEMO-opening-stock.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
  await expect(page.getByRole('button', { name: 'Check the file' })).toBeVisible();
  await beat(page);

  await step(page, 'Check: 3 rows are ready; the block on a rack that does not exist is a problem row with a plain reason');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.locator('.counts')).toContainText('3 ready');
  await expect(page.getByRole('row').filter({ hasText: 'P20 Block' })).toContainText('No rack W-Q/NONE in use');
  await snap(page, '12-opening-import-check');
  await beat(page, 1500);

  await step(page, 'Import: the 3 good rows become one batch. Stores reviews it and presses “Approve the count — put it in stock”');
  await page.getByRole('button', { name: /Import 3 good rows/ }).click();
  await expect(page.locator('.view-head h2')).toHaveText(/^Opening stock — batch #\d+$/);
  const batchPath = new URL(page.url()).pathname;
  await page.getByRole('button', { name: 'Approve the count — put it in stock' }).click();
  await expect(page.locator('.notice').first()).toContainText('3 pieces are now in stock, each with its bar number');
  await expect(page.getByRole('cell', { name: /^\d{9,}$/ })).toHaveCount(3);
  await expect(page.locator('.view-head')).toContainText('Rate pending');

  await step(page, 'Until valued, the pieces are on the “Rate pending” report, with a link to the batch');
  await page.goto('/rate-pending');
  await expect(page.getByRole('link', { name: /Value of opening-stock batch #\d+/ }).first()).toBeVisible();
  await beat(page, 1200);

  await step(page, 'The Accounts head opens the batch and types the rate per kg of each item, then presses “Save the rates”');
  await actAs(page, 'head', batchPath);
  await page.getByRole('textbox', { name: 'Rate of INCONEL 718 Round Ø40' }).fill('2450');
  await page.getByRole('textbox', { name: 'Rate of D2 Plate 20 thick' }).fill('168');
  await page.getByRole('textbox', { name: 'Rate of D2 Ring OD 160 × ID 80 × H 40' }).fill('175');
  await page.getByRole('button', { name: 'Save the rates' }).click();
  await expect(page.locator('.notice').first()).toContainText('Rates saved.');
  await snap(page, '13-opening-rates');
  await beat(page, 1200);

  await step(page, 'The Accounts head presses “Approve the value”: the pieces are valued and no longer “Rate pending”');
  await page.getByRole('button', { name: 'Approve the value' }).click();
  await expect(page.locator('.notice').first()).toContainText('Value approved: ₹75,947.90');
  await expect(page.locator('.view-head')).toContainText('Valued — approved by DEMO Accounts Head');

  await step(page, 'The stock enquiry finds a bar by its old marking: IN-22');
  await page.goto('/stock');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill('IN-22');
  await expect(page.getByRole('row').filter({ hasText: 'IN-22' })).toContainText('INCONEL 718 Round Ø40');
  await snap(page, '14-stock-old-marking');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-7-opening-stock-count-then-value', OUT_3B1);
});

test('How to — the GRN screen’s “How to” button opens its guide: the same text as docs/sop/grn.md', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Stores opens Goods receipts and presses “How to”');
  await actAs(page, 'stores', '/grns');
  await page.getByRole('link', { name: 'How to' }).first().click();
  await expect(page).toHaveURL(/\/how-to\/grn$/);

  await step(page, 'The guide opens: who, when, the numbered steps and what the colours mean — read only');
  await expect(page.getByRole('heading', { name: 'Add the bars, one by one' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What the colours mean' })).toBeVisible();
  await snap(page, '15-how-to-grn');
  await beat(page, 1500);

  await step(page, 'A link inside the guide opens the Stores routine at the unloading bay');
  await page.getByRole('link', { name: 'Stores: receiving at the unloading bay' }).first().click();
  await expect(page.getByText('Write it on the bar end with the paint marker', { exact: false }).first()).toBeVisible();
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-8-how-to-guide', OUT_3B1);
});

test('Every other new button: racks, filters and export, remove a bar, take back, cancel, opening stock by hand, settings', async ({ page }) => {
  // Racks: add, rename, deactivate with a reason, use again.
  await actAs(page, 'stores', '/racks');
  await field(page, 'code').fill('w-c/r09/c1');
  await field(page, 'name').fill('DEMO Rack 9, column 1');
  await field(page, 'area').fill('DEMO Warehouse C');
  await page.getByRole('button', { name: 'Add the rack' }).click();
  await expect(page.locator('.notice').first()).toContainText('Rack W-C/R09/C1 added.');
  const row = page.getByRole('row').filter({ hasText: 'W-C/R09/C1' });
  await row.getByRole('button', { name: 'Change' }).click();
  await page.getByRole('textbox', { name: 'New name of W-C/R09/C1' }).fill('DEMO Rack 9, column 1 (pipes)');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('(pipes)');
  await row.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await page.getByRole('textbox', { name: 'Reason: Deactivate' }).fill('DEMO rack moved');
  await page.getByRole('dialog').getByRole('button', { name: 'Deactivate', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'W-C/R09/C1' })).toContainText('Deactivated: DEMO rack moved');
  await page.getByRole('row').filter({ hasText: 'W-C/R09/C1' }).getByRole('button', { name: 'Use again' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'W-C/R09/C1' })).toContainText('In use');

  // Stock enquiry: filters, export, a piece and its movements.
  await page.goto('/stock');
  await page.getByLabel('Location').selectOption('qc_hold');
  await expect(page.getByRole('row').filter({ hasText: 'QC hold' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Export to Excel' })).toHaveAttribute('href', /location=qc_hold/);
  await page.getByLabel('Location').selectOption('');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill('A-117');
  await openRow(page, 'A-117');
  await expect(page.getByRole('heading', { name: /^\d{9,}/ })).toBeVisible();
  await expect(page.getByText('Old marking')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Opening stock' }).filter({ hasText: 'Main stock' })).toBeVisible();
  // Stores sees no values.
  await expect(page.getByText('Value', { exact: true })).toHaveCount(0);

  // A GRN: a bar refused without its rack, a bar removed (its number void), back to draft and cancel.
  await vendor('DEMO Vasai Steel Centre', 'AAKCV4415Q');
  await order('DEMO Vasai Steel Centre', 'EN31 Round Ø50', '500', '95.00', true);
  const path = await openGrn(page, 'DEMO Vasai Steel Centre', 'DEMO-VSC/1', 'EN31 Round Ø50', { vendor: '79', actual: '84.8' });
  await field(page, 'bar.1.lengthMm').fill('5500');
  await page.getByRole('button', { name: 'Add bar', exact: true }).click();
  await expect(page.getByText('Choose the rack.')).toBeVisible();
  const n = await addBar(page, '5500', 'W-A/R01/C1');
  const extra = await addBar(page, '5500', 'W-A/R01/C1');
  await withReason(page, 'Remove', 'DEMO bar of another lot');
  await expect(page.locator('.notice').first()).toContainText(`Bar ${n} removed: its number is kept as void`);
  await expect(page.getByRole('table', { name: 'Bars of line 1' })).toContainText(extra);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for approval');
  await withReason(page, 'Take back to draft', 'DEMO weight re-checked');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Draft');
  // Change the lines: the bars stay with their line.
  await page.getByRole('button', { name: 'Change the lines' }).click();
  await field(page, 'lines.1.vendorWeightKg').fill('84');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await expect(page.getByRole('table', { name: 'Bars of line 1' })).toContainText(extra);
  await withReason(page, 'Cancel the GRN', 'DEMO entered twice');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Cancelled');

  // Opening stock by hand: Stores enters a row with its old marking, then cancels the batch.
  await actAs(page, 'stores', '/opening-stock');
  await page.getByRole('button', { name: 'Enter opening stock' }).click();
  await page.getByRole('searchbox', { name: 'Row 1 product: search' }).fill('Hex');
  await pick(page, 'lines.0.productId', 'P-00002');
  await field(page, 'lines.0.lengthMm').fill('1200');
  await field(page, 'lines.0.weightKg').fill('3.264');
  await field(page, 'lines.0.oldMarking').fill('H-7');
  await pick(page, 'lines.0.rackId', 'W-A/R02/C1');
  await page.getByRole('button', { name: 'Save — then review and approve it' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Counted — waiting for Stores’ approval');
  await expect(page.getByText('Heat number missing')).toBeVisible();
  await withReason(page, 'Cancel the batch', 'DEMO counted again');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Cancelled');

  // Purchase settings: the two tolerances and the upper limit (Q05), set by the Owner.
  await actAs(page, 'owner', '/purchase-settings');
  await expect(field(page, 'tolerancePct')).toHaveValue('2');
  await expect(field(page, 'calcTolerancePct')).toHaveValue('2');
  await expect(field(page, 'weightLimitPct')).toHaveValue('5');
  await field(page, 'weightLimitPct').fill('1');
  await page.getByRole('button', { name: 'Save the purchase settings' }).click();
  await expect(page.getByText('The upper limit is never below a tolerance.')).toBeVisible();
  await field(page, 'weightLimitPct').fill('6');
  await page.getByRole('button', { name: 'Save the purchase settings' }).click();
  await expect(page.getByText('Saved. The change is in the History.')).toBeVisible();
});

test('GRN-LIVE — Stores attaches the weighbridge photo and presses Post at once, even while the GRN is still being shown again: it is posted (found by CI on PR #26)', async ({ page }) => {
  // Before the fix the screen said "Photo attached." before it had shown the GRN again, so a Post pressed at once
  // carried the version from before the photo and was refused as "changed". The reload is held back here on purpose.
  await vendor('DEMO Satara Bright Steels', 'AAKCS7712Q');
  await order('DEMO Satara Bright Steels', 'EN31 Round Ø50', '600', '95.00', true);
  await openGrn(page, 'DEMO Satara Bright Steels', 'DEMO-SBS/1', 'EN31 Round Ø50', { vendor: '247', actual: '254.3' });
  for (let i = 0; i < 3; i++) await addBar(page, '5500', 'W-A/R01/C1');
  await field(page, 'weightReason').fill('DEMO weighbridge slip shows 254.3 kg');
  await page.getByLabel('Weighbridge photo').setInputFiles({ name: 'weighbridge.png', mimeType: 'image/png', buffer: PNG });
  let holdNext = true;
  await page.route(/\/grns\/\d+$/, async (route) => {
    if (!holdNext || route.request().method() !== 'GET' || route.request().resourceType() === 'document') return route.continue();
    holdNext = false;
    const answer = await route.fetch();
    setTimeout(() => void route.fulfill({ response: answer }).catch(() => undefined), 1500);
  });
  await page.getByRole('button', { name: 'Attach the photo' }).click();
  await expect(page.locator('.notice').first()).toContainText('Photo attached.');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');
});
