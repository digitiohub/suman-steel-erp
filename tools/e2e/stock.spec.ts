// Phase 3b1 — goods receipt (GRN), racks, stock and opening stock, in a real browser on the demo data. Four recorded
// flows for the owner, then every other new button pressed once and its result checked on screen.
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

test.describe.configure({ mode: 'serial' });

test('O09 / Q03 / Q06 — Stores receives an order in part, then the rest: three weights, a nominal and a measured length, a rack for each piece; the order shows what is received', async ({ page }, testInfo) => {
  await vendor('DEMO Nashik Bright Bars', 'AAKCN4410K');
  const poId = await order('DEMO Nashik Bright Bars', 'P20 Flat 100 × 50', '300', '182.00', true);
  await startRecording(page);

  await step(page, 'Stores opens Goods receipts and clicks “Receive goods”');
  await actAs(page, 'stores', '/grns');
  await expect(page.getByRole('row').filter({ hasText: 'Waiting for approval' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Receive goods' }).first().click();

  await step(page, 'Stores chooses the vendor and types the challan number: the vendor’s open order lines are listed (300 kg of P20 flat)');
  await pick(page, 'vendorId', 'DEMO Nashik Bright Bars');
  await field(page, 'challanNo').fill('DEMO-NBB/0412');
  const openLine = page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' });
  await expect(openLine).toContainText('300');
  await beat(page);
  await openLine.getByRole('button', { name: 'Receive this' }).click();

  await step(page, 'The first bar comes in at the product’s mill length: 2200 mm, shown as “Nominal” until someone measures it (Q06)');
  await expect(field(page, 'lines.1.pieces.0.lengthMm')).toHaveValue('2200');
  await expect(page.getByText('Nominal', { exact: true }).first()).toBeVisible();
  await pick(page, 'lines.1.pieces.0.rackId', 'W-A/R02/C1');
  await beat(page);

  await step(page, 'Stores adds a second bar and types its measured length, 1850 mm, on the same rack');
  await page.getByRole('button', { name: 'Add pieces' }).click();
  await field(page, 'lines.1.pieces.1.lengthMm').fill('1850');
  await pick(page, 'lines.1.pieces.1.rackId', 'W-A/R02/C1');
  await expect(page.getByText('Measured', { exact: true }).first()).toBeVisible();

  await step(page, 'Three weights (Q03): the vendor’s challan says 160 kg; weighed here 159.4 kg (the calculated weight comes from the shape)');
  await field(page, 'lines.1.vendorWeightKg').fill('160');
  await field(page, 'lines.1.actualWeightKg').fill('159.4');
  await snap(page, '01-grn-form-part-receipt');
  await beat(page, 1200);

  await step(page, 'Stores clicks “Save and post”: the GRN takes its number, each bar its piece number, and the weight is split by length (Q04)');
  await page.getByRole('button', { name: 'Save and post' }).click();
  await expect(page.locator('.view-head h2')).toHaveText(/^GRN\/\d\d-\d\d\/\d{4}$/);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');
  await expect(page.getByRole('cell', { name: /^P-00003\/\d{4}$/ })).toHaveCount(2);
  await expect(page.getByText(/Vendor 160\.000 kg · calculated 158\.963 kg · actual 159\.400 kg/)).toBeVisible();
  await snap(page, '02-grn-posted-pieces');

  await step(page, 'Purchase opens the order: 159.4 kg received, 140.6 kg still to come — it stays open for the balance');
  const grnPath = new URL(page.url()).pathname;
  await actAs(page, 'purchase', grnPath);
  await page.getByRole('link', { name: /line 1$/ }).click();
  await expect(page).toHaveURL(new RegExp(`/purchase-orders/${poId}$`));
  await expect(page.locator('.view-head .tag').first()).toHaveText('Partially received');
  await expect(page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' })).toContainText('159.4');
  await beat(page, 1200);

  await step(page, 'The rest arrives on the next challan: Stores receives 140.6 kg in one bar of 3580 mm and posts');
  await actAs(page, 'stores', '/grns/new');
  await pick(page, 'vendorId', 'DEMO Nashik Bright Bars');
  await field(page, 'challanNo').fill('DEMO-NBB/0431');
  await page.getByRole('row').filter({ hasText: 'P20 Flat 100 × 50' }).getByRole('button', { name: 'Receive this' }).click();
  await field(page, 'lines.1.pieces.0.lengthMm').fill('3580');
  await pick(page, 'lines.1.pieces.0.rackId', 'W-A/R02/C1');
  await field(page, 'lines.1.actualWeightKg').fill('140.6');
  await page.getByRole('button', { name: 'Save and post' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');

  await step(page, 'The order is now fully received; Stock shows the three bars with their racks, lengths and weights');
  await actAs(page, 'purchase', `/purchase-orders/${poId}`);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Received');
  await page.goto('/stock');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill('P20 Flat');
  await expect(page.getByRole('row').filter({ hasText: 'W-A/R02/C1' }).first()).toBeVisible();
  await snap(page, '03-stock-after-receipt');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-1-receive-in-part-then-rest', OUT_3B1);
});

test('O14 / N05 — More than 5% above the order waits for an Owner: Stores cannot accept it; the Owner accepts it and the GRN is posted', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Stores opens the GRN waiting for approval: 640 kg arrived against an order of 600 kg — 6.67% more');
  await actAs(page, 'stores', '/grns');
  await openRow(page, 'Waiting for approval');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for approval');
  await expect(page.getByRole('status', { name: 'More than ordered (O14)' })).toContainText('6.67% over');
  await expect(page.getByRole('button', { name: 'Accept the extra quantity' })).toHaveCount(0);
  await snap(page, '04-over-receipt-waiting');
  await beat(page, 1500);

  await step(page, 'Above the 5% that Purchase may accept, only an Owner accepts it (O14). The Owner opens the same GRN');
  const url = page.url();
  await actAs(page, 'owner', new URL(url).pathname);
  await expect(page.getByRole('button', { name: 'Accept the extra quantity' })).toBeVisible();
  await beat(page);

  await step(page, 'The Owner clicks “Accept the extra quantity”: the GRN is posted with its number, and the order is received in full');
  await page.getByRole('button', { name: 'Accept the extra quantity' }).click();
  await expect(page.locator('.notice').first()).toContainText(/Posted as GRN\/\d\d-\d\d\/\d{4}/);
  await expect(page.getByText('More than ordered — accepted by DEMO Owner (O14).')).toBeVisible();
  await snap(page, '05-over-receipt-accepted');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-2-over-receipt-waits-for-owner', OUT_3B1);
});

test('N04 — A GRN against a draft order without rates: the stock waits as “Rate pending”; Purchase enters the rate and confirms, and the value fills in', async ({ page }, testInfo) => {
  await vendor('DEMO Satara Tool Steels', 'AAKCS4411L');
  const poId = await order('DEMO Satara Tool Steels', 'EN31 Round Ø50', '200', null, false);
  await startRecording(page);

  await step(page, 'Purchase has a draft order of 200 kg EN31 Ø50 to DEMO Satara Tool Steels; the rate is not agreed yet. The goods arrive');
  await actAs(page, 'stores', '/grns/new');
  await pick(page, 'vendorId', 'DEMO Satara Tool Steels');
  await field(page, 'challanNo').fill('DEMO-STS/77');
  const line = page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' });
  await expect(line).toContainText('Draft order');
  await line.getByRole('button', { name: 'Receive this' }).click();

  await step(page, 'Stores receives two bars at the mill length (5500 mm each), weighed 169.5 kg, and posts the GRN');
  await pick(page, 'lines.1.pieces.0.rackId', 'W-A/R01/C2');
  await page.getByRole('button', { name: 'Add pieces' }).click();
  await pick(page, 'lines.1.pieces.1.rackId', 'W-A/R01/C2');
  await field(page, 'lines.1.actualWeightKg').fill('169.5');
  await page.getByRole('button', { name: 'Save and post' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Posted');
  await expect(page.locator('.view-head')).toContainText('Rate pending');
  await expect(page.locator('.notice').filter({ hasText: 'received — rate pending' })).toBeVisible();
  await snap(page, '06-grn-rate-pending');

  await step(page, 'The pieces are in stock and on the “Rate pending” report: the value is not known yet');
  await actAs(page, 'owner', '/rate-pending');
  await expect(page.getByRole('row').filter({ hasText: 'DEMO Satara Tool Steels' })).toHaveCount(2);
  await beat(page, 1200);

  await step(page, 'Purchase opens the draft order, types the agreed rate ₹96.00 per kg and saves');
  await actAs(page, 'purchase', `/purchase-orders/${poId}`);
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await field(page, 'lines.0.rate').fill('96');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status', { name: 'Before it can be confirmed' })).toHaveCount(0);

  await step(page, 'Purchase confirms the order: it takes its PO number, and the stock value of both pieces fills in by itself');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('.view-head h2')).toHaveText(/^PO\/\d\d-\d\d\/\d{4}$/);
  await actAs(page, 'owner', '/rate-pending');
  await expect(page.getByRole('row').filter({ hasText: 'DEMO Satara Tool Steels' })).toHaveCount(0);
  await page.goto('/stock');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill('DEMO-STS');
  await page.getByRole('searchbox', { name: 'Search pieces' }).fill('Round Ø50');
  await expect(page.getByRole('row').filter({ hasText: '8,136.00' }).or(page.getByRole('row').filter({ hasText: '8136.00' })).first()).toBeVisible();
  await snap(page, '07-stock-value-filled');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-3-draft-without-rate-then-value', OUT_3B1);
});

test('N11 — Opening stock from Excel: Check shows the problem rows, Import makes one batch, the Owner approves it, and the pieces are in the stock enquiry', async ({ page }, testInfo) => {
  const codes = await sql<{ code: string; label: string }>(`SELECT code, erp.product_label(id) AS label FROM erp.product`);
  const code = (label: string) => codes.find((c) => c.label === label)!.code;
  const headers = ['Product code', 'Pieces', 'Length (mm)', 'Width (mm) — plates only', 'Weight (kg)', 'Rate (₹ per kg)', 'Location', 'Rack code', 'Heat number', 'MTC reference'];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Opening stock');
  ws.addRow(headers);
  ws.addRow([code('INCONEL 718 Round Ø40'), '1', '2400', '', '24.700', '2450', 'Main stock', 'W-A/R01/C2', 'DEMO-IN-0611', 'DEMO-MTC-0611']);
  ws.addRow([code('D2 Plate 20 thick'), '1', '800', '500', '62.800', '168', 'Main stock', 'W-B/R01/C1', 'DEMO-D2-140', '']);
  ws.addRow([code('P20 Block 200 × 100'), '1', '300', '', '47.100', '0', 'Main stock', 'W-B/R01/C1', '', '']);
  ws.addRow([code('D2 Ring OD 160 × ID 80 × H 40'), '6', '', '', '27.900', '175', 'Main stock', 'W-B/BIN-03', '', '']);
  const file = Buffer.from(await wb.xlsx.writeBuffer());
  await startRecording(page);

  await step(page, 'The Accounts head opens “Import opening stock” and chooses the Excel file counted in the godown');
  await actAs(page, 'head', '/import/opening-stock');
  await page.locator('input[type="file"]').setInputFiles({ name: 'DEMO-opening-stock.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
  await expect(page.getByRole('button', { name: 'Check the file' })).toBeVisible();
  await beat(page);

  await step(page, 'Check: 3 rows are ready; the block with rate 0 is a problem row with a plain reason; a missing MTC is only noted (N11)');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.locator('.counts')).toContainText('3 ready');
  await expect(page.getByRole('row').filter({ hasText: 'P20 Block' })).toContainText('must be above 0 (N11)');
  await expect(page.getByRole('row').filter({ hasText: 'D2 Plate' })).toContainText('MTC missing');
  await snap(page, '08-opening-import-check');
  await beat(page, 1500);

  await step(page, 'Import: the 3 good rows become one batch that waits for an Owner — nothing is in stock yet');
  await page.getByRole('button', { name: /Import 3 good rows/ }).click();
  await expect(page.locator('.view-head h2')).toHaveText(/^Opening stock — batch #\d+$/);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for an Owner');
  await expect(page.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  const batchPath = new URL(page.url()).pathname;
  await beat(page, 1200);

  await step(page, 'The Owner opens the batch he is asked to approve: rows, weights, values, and what is missing');
  await actAs(page, 'owner', batchPath);
  await expect(page.getByText('after approval').first()).toBeVisible();
  await snap(page, '09-opening-batch-for-owner');
  await beat(page, 1200);

  await step(page, 'The Owner clicks “Approve — put it in stock”: each row gets its piece number');
  await page.getByRole('button', { name: 'Approve — put it in stock' }).click();
  await expect(page.locator('.notice').first()).toContainText('3 pieces are now in stock');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Approved — in stock');
  await expect(page.getByRole('cell', { name: /^P-\d{5}\/\d{4}$/ })).toHaveCount(3);

  await step(page, 'The stock enquiry shows the new pieces: the bundle of 6 rings in its bin, the plate and the bar, with kg and value');
  await page.goto('/stock');
  await page.getByLabel('Rack').selectOption({ label: 'W-B/BIN-03' });
  await expect(page.getByRole('row').filter({ hasText: 'Bundle of 6' })).toBeVisible();
  await snap(page, '10-stock-enquiry-after-opening');
  await beat(page, 1500);
  await saveGif(page, testInfo, 'flow-3b1-4-opening-stock-import-approve', OUT_3B1);
});

test('Every other new button: racks, filters and export, the weight photo and approval, take back, cancel, opening stock by hand, settings', async ({ page }) => {
  // Racks: add, rename, deactivate with a reason, use again.
  await actAs(page, 'stores', '/racks');
  await field(page, 'code').fill('w-c/r09/c1');
  await field(page, 'name').fill('DEMO Rack 9, column 1');
  await field(page, 'area').fill('DEMO Warehouse C');
  await page.getByRole('button', { name: 'Add the rack' }).click();
  await expect(page.locator('.notice').first()).toContainText('Rack W-C/R09/C1 added.');
  const row = page.getByRole('row').filter({ hasText: 'W-C/R09/C1' });
  await row.getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'New name of W-C/R09/C1' }).fill('DEMO Rack 9, column 1 (pipes)');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('(pipes)');
  await row.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await row.getByRole('textbox', { name: 'Reason: Deactivate' }).fill('DEMO rack moved');
  await row.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'W-C/R09/C1' })).toContainText('Deactivated: DEMO rack moved');
  await page.getByRole('row').filter({ hasText: 'W-C/R09/C1' }).getByRole('button', { name: 'Use again' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'W-C/R09/C1' })).toContainText('In use');

  // Stock enquiry: filters, export, a piece and its movements.
  await page.goto('/stock');
  await page.getByLabel('Location').selectOption('qc_hold');
  await expect(page.getByRole('row').filter({ hasText: 'QC hold' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Export to Excel' })).toHaveAttribute('href', /location=qc_hold/);
  await page.getByLabel('Status').selectOption('nominal');
  await page.getByLabel('Location').selectOption('');
  await openRow(page, 'Nominal');
  await expect(page.getByRole('heading', { name: /P-\d{5}\/\d{4}/ })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Received' })).toBeVisible();
  // Stores sees no values.
  await expect(page.getByText('Value', { exact: true })).toHaveCount(0);

  // A GRN outside the weight tolerance: the photo is attached, the Accounts head approves; take back and cancel.
  await vendor('DEMO Pune Precision Steels', 'AAKCP4412M');
  await order('DEMO Pune Precision Steels', 'EN31 Round Ø50', '500', '95.00', true);
  await actAs(page, 'stores', '/grns/new');
  await pick(page, 'vendorId', 'DEMO Pune Precision Steels');
  await field(page, 'challanNo').fill('DEMO-PPS/1');
  await page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' }).getByRole('button', { name: 'Receive this' }).click();
  await pick(page, 'lines.1.pieces.0.rackId', 'W-A/R01/C1');
  await field(page, 'lines.1.vendorWeightKg').fill('80');
  await field(page, 'lines.1.actualWeightKg').fill('84.77');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Draft');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.notice').first()).toContainText('the weight is outside the tolerance');
  await withReason(page, 'Take back to draft', 'DEMO weight re-checked');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Draft');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for approval');
  await page.getByLabel('Weighbridge photo').setInputFiles({ name: 'weighbridge.png', mimeType: 'image/png', buffer: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('DEMO')]) });
  await page.getByRole('button', { name: 'Attach the photo' }).click();
  await expect(page.locator('.notice').first()).toContainText('Photo attached.');
  await expect(page.getByRole('button', { name: 'Approve the weight' })).toHaveCount(0);
  const grnPath = new URL(page.url()).pathname;
  await actAs(page, 'head', grnPath);
  await page.getByRole('textbox', { name: 'Note with the weight approval' }).fill('DEMO weighbridge slip seen');
  await page.getByRole('button', { name: 'Approve the weight' }).click();
  await expect(page.locator('.notice').first()).toContainText(/Posted as GRN\//);
  // A second draft, cancelled with a reason.
  await actAs(page, 'stores', '/grns/new');
  await pick(page, 'vendorId', 'DEMO Pune Precision Steels');
  await field(page, 'challanNo').fill('DEMO-PPS/2');
  await page.getByRole('row').filter({ hasText: 'EN31 Round Ø50' }).getByRole('button', { name: 'Receive this' }).click();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Choose the rack (Q11).')).toBeVisible();
  await expect(page.getByText('Line 1: Enter the actual weight in kg. (Q03)')).toBeVisible();
  await pick(page, 'lines.1.pieces.0.rackId', 'W-A/R01/C1');
  await field(page, 'lines.1.actualWeightKg').fill('84.77');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Draft');
  await withReason(page, 'Cancel the GRN', 'DEMO entered twice');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Cancelled');

  // Opening stock by hand: the Accounts head enters a row, the Owner cancels it.
  await actAs(page, 'head', '/opening-stock');
  await page.getByRole('button', { name: 'Enter opening stock' }).click();
  await page.getByRole('searchbox', { name: 'Row 1 product: search' }).fill('Hex');
  await pick(page, 'lines.0.productId', 'P-00002');
  await field(page, 'lines.0.lengthMm').fill('1200');
  await field(page, 'lines.0.weightKg').fill('3.264');
  await field(page, 'lines.0.rate').fill('98');
  await pick(page, 'lines.0.rackId', 'W-A/R02/C1');
  await page.getByRole('button', { name: 'Save for the Owner’s approval' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Waiting for an Owner');
  await expect(page.getByText('Heat number missing')).toBeVisible();
  await withReason(page, 'Cancel the batch', 'DEMO counted again');
  await expect(page.locator('.view-head .tag').first()).toHaveText('Cancelled');

  // Purchase settings: the weight tolerance (Q05), set by the Owner.
  await actAs(page, 'owner', '/purchase-settings');
  await expect(field(page, 'tolerancePct')).toHaveValue('2');
  await field(page, 'tolerancePct').fill('2.5');
  await page.getByRole('button', { name: 'Save the purchase settings' }).click();
  await expect(page.getByText('Saved. The change is in the History.')).toBeVisible();
});
