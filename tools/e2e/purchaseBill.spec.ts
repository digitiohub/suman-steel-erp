// Phase 3c — the purchase bill, the transporter's bill and debit notes, in a real browser on the demo data. Three recorded
// flows for the owner; each step is captioned (support.ts).
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase3c/
//
// Each flow receives its own DEMO GRN first (straight in the demo database, posted as Stores would have done it).

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, dbUrl, OUT_3C, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_3C);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);

/** What every flow needs once: a SAC, a confirmed freight charge, a transporter with a rate contract. */
async function setup(c: pg.Client): Promise<void> {
  const owner = (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Owner'`)).rows[0]!.id;
  await c.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('996511', 'SAC', 'DEMO Road transport of goods', 'verified', $1, now()) ON CONFLICT (code) DO NOTHING`, [owner]);
  await c.query(
    `INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
     SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), $1, now() FROM erp.hsn_code h WHERE h.code = '996511' AND NOT EXISTS (SELECT 1 FROM erp.hsn_rate r WHERE r.hsn_id = h.id)`, [owner]);
  await c.query(
    `INSERT INTO erp.charge (code, name, sac_id, applies_to, add_to_landed_cost, confirmed_by, confirmed_at, ca_note, ca_date)
     SELECT 'DEMO3C', 'DEMO Freight inward', id, 'purchase', true, $1, now(), 'DEMO CA', current_date FROM erp.hsn_code WHERE code = '996511' ON CONFLICT DO NOTHING`, [owner]);
  const pan = 'AAFCR9012G';
  const g = `27${pan}1Z`;
  await c.query(
    `INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Konkan Roadways', ARRAY[erp.list_entry_id('vendor_type', 'Transporter')], $1, $2, '27', 7) ON CONFLICT DO NOTHING`,
    [g + gstinCheckDigit(g), pan]);
  await c.query(
    `INSERT INTO erp.freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective, status, finalized_by, finalized_at)
     SELECT v.id, 'Pune', 'Mumbai', 'per_kg', 2.00, daterange(current_date - 30, current_date + 300), 'finalized', $1, now() FROM erp.vendor v WHERE v.legal_name = 'DEMO Konkan Roadways'
        AND NOT EXISTS (SELECT 1 FROM erp.freight_contract f WHERE f.transporter_id = v.id)`, [owner]);
}

/** A DEMO supplier of its own and a posted GRN of `n` bars of EN31 Ø50, 5500 mm each, received without an order (approved by the Owner). */
async function received(vendorName: string, pan: string, n: number): Promise<{ grnNumber: string; grnId: number; bars: string[]; vendorId: number }> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    await setup(c);
    await c.query('BEGIN');
    const g = `27${pan}1Z`;
    const vendorId = (await c.query<{ id: number }>(
      `INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ($1, ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $2, $3, '27', 30) RETURNING id::int AS id`,
      [vendorName, g + gstinCheckDigit(g), pan])).rows[0]!.id;
    await c.query(`INSERT INTO erp.address (vendor_id, kind, is_default, line1, city, state_code, pincode) VALUES ($1, 'billing', true, 'DEMO Plot 4, MIDC Bhosari', 'Pune', '27', '411026')`, [vendorId]);
    const id = async (name: string) => (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = $1`, [name])).rows[0]!.id;
    const stores = await id('DEMO Stores');
    const owner = await id('DEMO Owner');
    const grnId = (await c.query<{ id: number }>(
      `INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, created_by)
       VALUES ((SELECT min(id) FROM erp.company), current_date, $1, $2, current_date, true, 'DEMO urgent', $3) RETURNING id::int AS id`, [vendorId, `DEMO-${pan.slice(0, 4)}/31`, stores])).rows[0]!.id;
    const lineId = (await c.query<{ id: number }>(
      `INSERT INTO erp.grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, vendor_weight_kg, actual_weight_kg, heat_no)
       SELECT $1, 1, p.id, 'kg', 'per_kg', 95.50, 'main', 'length', round(84.774 * $2::numeric, 3), round(84.774 * $2::numeric, 3), 'H 4471' FROM erp.product p WHERE erp.product_label(p.id) = 'EN31 Round Ø50' RETURNING id::int AS id`,
      [grnId, String(n)])).rows[0]!.id;
    const rack = (await c.query<{ id: number }>(`SELECT id::int AS id FROM erp.rack WHERE code = 'W-A/R01/C1'`)).rows[0]!.id;
    for (let i = 1; i <= n; i++) {
      await c.query(`INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id) VALUES ($1, $2, erp.issue_bar_number(current_date, $3, $4, NULL), 1, 5500, $5)`, [lineId, i, stores, grnId, rack]);
    }
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [owner]);
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [grnId]);
    await c.query(`UPDATE erp.grn SET no_po_approved_by = $2, no_po_approved_at = now(), no_po_approved_version = erp.grn_content_version(id) WHERE id = $1`, [grnId, owner]);
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [stores]);
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [grnId]);
    await c.query(`SELECT set_config('erp.grn_post', $1, true)`, [String(grnId)]);
    await c.query(
      `WITH d AS (SELECT * FROM erp.next_document_number('grn', 'grn', current_date, $2))
       UPDATE erp.grn SET status = 'posted', number = d.formatted, document_number_id = d.id, posted_by = $2, posted_at = now(), submitted_by = $2, submitted_at = now() FROM d WHERE erp.grn.id = $1`, [grnId, stores]);
    await c.query('SELECT erp.grn_write_stock($1, $2, current_date)', [grnId, stores]);
    await c.query(`SELECT set_config('erp.grn_post', '', true)`);
    const grnNumber = (await c.query<{ number: string }>(`SELECT number FROM erp.grn WHERE id = $1`, [grnId])).rows[0]!.number;
    const bars = (await c.query<{ n: string }>(`SELECT sp.number AS n FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id WHERE gl.grn_id = $1 ORDER BY sp.number`, [grnId])).rows.map((r) => r.n);
    await c.query('COMMIT');
    return { grnNumber, grnId, bars, vendorId };
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    await c.end();
  }
}

test.describe.configure({ mode: 'serial' });

test('B01 / A01 / A03 — Purchase enters the vendor’s invoice against its GRN; a second person approves it and it is numbered PV/…', async ({ page }, testInfo) => {
  const r = await received('DEMO Nashik Alloys', 'AAKCN3311B', 4);
  await startRecording(page);

  await step(page, 'Purchase opens Purchase bills and presses “Enter a bill”');
  await actAs(page, 'purchase', '/purchase-bills');
  await page.getByRole('button', { name: 'Enter a bill' }).click();
  await expect(field(page, 'vendorInvoiceNo')).toBeVisible();

  await step(page, 'Purchase chooses the vendor, types the vendor’s invoice number and date — the due date fills from the vendor’s credit days');
  await field(page, 'vendorId').selectOption({ label: 'DEMO Nashik Alloys' });
  await field(page, 'vendorInvoiceNo').fill('NA/26-27/0412');
  await expect(field(page, 'dueDate')).not.toHaveValue('');
  await snap(page, '01-bill-header');
  await beat(page, 1000);

  await step(page, 'The vendor’s posted GRN is listed: Purchase ticks it, and types the kg the vendor billed — the rate comes from the GRN');
  const grnRow = page.locator('label.row', { hasText: r.grnNumber });
  await grnRow.locator('input').check();
  await field(page, 'lines.0.weightKg').fill('339.100');
  await expect(field(page, 'lines.0.rate')).toHaveValue('95.50');
  await snap(page, '02-bill-grn-line');

  await step(page, 'Purchase adds the vendor’s freight charge ticked “add to stock cost”, and submits the bill for approval');
  await page.getByRole('button', { name: 'Add a charge' }).click();
  await field(page, 'charges.0.chargeId').selectOption({ label: 'DEMO Freight inward' });
  await field(page, 'charges.0.amount').fill('1000.00');
  await page.getByRole('button', { name: 'Save and submit for approval' }).click();
  await expect(page.locator('.view-head .tag, .view-head .badge').first()).toContainText('Waiting for approval');
  await snap(page, '03-bill-submitted');

  await step(page, 'The person who entered the bill has no “Approve and post” button: nobody approves their own bill');
  await expect(page.getByRole('button', { name: 'Approve and post' })).toHaveCount(0);
  const billUrl = page.url();

  await step(page, 'The Accounts head opens the bill, sees the lines, the GST split, the round-off and the landed cost per kg, and presses “Approve and post”');
  await actAs(page, 'head', new URL(billUrl).pathname);
  await expect(page.getByText('Landed cost')).toBeVisible();
  await page.getByRole('button', { name: 'Approve and post' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes, post the bill' }).click();
  await expect(page.getByText(/Posted as PV\//)).toBeVisible();
  await snap(page, '04-bill-posted');
  await expect(page.locator('.view-head h2 code')).toContainText('PV/');
  await beat(page, 1200);

  await step(page, 'The posted bill is now in the list with its balance still to pay');
  await page.goto('/purchase-bills');
  await expect(page.getByText('NA/26-27/0412')).toBeVisible();
  await snap(page, '05-bills-list');
  await saveGif(page, testInfo, 'flow-3c-1-purchase-bill', OUT_3C);
});

test('F05 — The transporter’s late bill joins the cost; one above the estimate waits for an Owner', async ({ page }, testInfo) => {
  const r = await received('DEMO Satara Steels', 'AAKCS4422C', 2);
  await startRecording(page);

  await step(page, 'Purchase opens Transporter bills and presses “Enter a transporter bill”');
  await actAs(page, 'purchase', '/transporter-bills');
  await page.getByRole('button', { name: 'Enter a transporter bill' }).click();

  await step(page, 'Purchase picks the transporter, types the bill and LR numbers and the amount, and ticks the GRN that LR carried — the ERP shows the estimate from the rate contract');
  await field(page, 'transporterId').selectOption({ label: 'DEMO Konkan Roadways' });
  await field(page, 'billNo').fill('KR-1187');
  await field(page, 'lrNo').fill('LR 7788');
  await field(page, 'amount').fill('900.00');
  await field(page, 'fromCity').fill('Pune');
  await field(page, 'toCity').fill('Mumbai');
  await field(page, 'vendorId').selectOption({ label: 'DEMO Satara Steels' });
  await page.locator('label', { hasText: r.grnNumber }).locator('input').check();
  await expect(page.getByText('Estimate from the rate contract')).toBeVisible();
  await snap(page, '06-transporter-form');
  await beat(page, 1000);

  await step(page, '₹900 is more than 10% above the estimate: the bill is saved but waits for an Owner and is not yet in the cost');
  await page.getByRole('button', { name: 'Save the bill' }).click();
  await expect(page.getByText('Waiting for an Owner').first()).toBeVisible();
  await snap(page, '07-transporter-waiting');

  await step(page, 'An Owner presses “Approve”: the freight is now in the cost of those bars and payable to the transporter');
  await actAs(page, 'owner', '/transporter-bills');
  await page.getByRole('button', { name: 'Approve' }).first().click();
  await expect(page.getByText('In the cost and payable').first()).toBeVisible();
  await snap(page, 'transporter-bill-1-list');
  await saveGif(page, testInfo, 'flow-3c-2-transporter-bill', OUT_3C);
});

test('D01 / D02 / D04 — A rejected bar goes back; its debit note is raised from the return challan, posted by a second person, and lowers the bill', async ({ page }, testInfo) => {
  const r = await received('DEMO Kolhapur Forge', 'AAKCK5533D', 2);
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  // The bar is rejected and sent back on a return challan (Stores), and the vendor's bill is posted: set up straight in the database.
  try {
    await c.query('BEGIN');
    const id = async (name: string) => (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = $1`, [name])).rows[0]!.id;
    const stores = await id('DEMO Stores');
    const purchase = await id('DEMO Purchase');
    const head = await id('DEMO Accounts Head');
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [stores]);
    await c.query(`SELECT erp.require_reviewed('stock_piece', p.id, erp.review_version('stock_piece', p.id)) FROM erp.stock_piece p WHERE p.number = $1`, [r.bars[0]]);
    await c.query(`SELECT erp.qc_apply(p.id, 'reject', 'DEMO crack through the section', $2, current_date) FROM erp.stock_piece p WHERE p.number = $1`, [r.bars[0], stores]);
    const rid = (await c.query<{ id: number }>(
      `INSERT INTO erp.vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, settlement, created_by)
       SELECT 1, n.formatted, n.id, current_date, $1, 'MH12AB1234', 'debit_note', $2 FROM erp.next_document_number('vendor_return', 'vendor_return', current_date, $2) n RETURNING id::int AS id`, [r.vendorId, stores])).rows[0]!.id;
    await c.query(`SELECT erp.vendor_return_write($1, ARRAY[(SELECT id FROM erp.stock_piece WHERE number = $2)], $3)`, [rid, r.bars[0], stores]);
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [purchase]);
    const billId = (await c.query<{ id: number }>(
      `INSERT INTO erp.purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, created_by)
       VALUES (1, 'material', $1, 'KF/3377', current_date, current_date, current_date + 30, '27', $2) RETURNING id::int AS id`, [r.vendorId, purchase])).rows[0]!.id;
    await c.query(`INSERT INTO erp.purchase_bill_grn (bill_id, grn_id) VALUES ($1, $2)`, [billId, r.grnId]);
    await c.query(
      `INSERT INTO erp.purchase_bill_line (bill_id, line_no, grn_line_id, description, hsn_id, unit, quantity, weight_kg, rate_basis, rate)
       SELECT $1, 1, gl.id, 'DEMO EN31 Round Ø50', p.hsn_id, 'kg', gl.actual_weight_kg, gl.actual_weight_kg, 'per_kg', 95.50 FROM erp.grn_line gl JOIN erp.product p ON p.id = gl.product_id WHERE gl.grn_id = $2`, [billId, r.grnId]);
    await c.query(`UPDATE erp.purchase_bill SET status = 'submitted', submitted_by = $2, submitted_at = now() WHERE id = $1`, [billId, purchase]);
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [head]);
    await c.query(`SELECT erp.bill_post($1, false)`, [billId]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    await c.end();
  }
  await startRecording(page);

  await step(page, 'Purchase opens Debit notes: the return challan of the rejected bar is waiting for its debit note');
  await actAs(page, 'purchase', '/debit-notes');
  await expect(page.getByText('Return challans waiting for their debit note')).toBeVisible();
  await snap(page, '08-debit-note-waiting');
  await page.getByRole('button', { name: 'Raise the debit note' }).first().click();

  await step(page, 'The vendor’s posted bill is chosen and the reason typed; the returned bar is added at the billed rate, and the freight recovered is added as a charge');
  await expect(field(page, 'reason')).toBeVisible();
  await field(page, 'billId').selectOption({ index: 1 });
  await field(page, 'reason').fill('DEMO bar rejected for a crack, sent back');
  await page.getByRole('button', { name: 'Add a material line' }).click();
  await field(page, 'lines.0.billLineId').selectOption({ index: 1 });
  await field(page, 'lines.0.weightKg').fill('84.774');
  await field(page, 'lines.0.rate').fill('95.50');
  await page.getByRole('button', { name: 'Add freight or another charge' }).click();
  await field(page, 'lines.1.description').fill('DEMO freight on the returned bar');
  const sac = await page.locator('[name="lines.1.hsnId"] option', { hasText: '996511' }).getAttribute('value');
  await field(page, 'lines.1.hsnId').selectOption(sac!);
  await field(page, 'lines.1.rate').fill('175.00');
  await snap(page, '09-debit-note-form');
  await page.getByRole('button', { name: 'Save the draft' }).click();
  await expect(page.getByText('Draft debit note')).toBeVisible();

  await step(page, 'The person who raised it has no “Post” button; the Accounts head posts it — it gets its DN number and the bill’s balance falls');
  await expect(page.getByRole('button', { name: 'Post the debit note' })).toHaveCount(0);
  const noteUrl = new URL(page.url()).pathname;
  await actAs(page, 'head', noteUrl);
  await page.getByRole('button', { name: 'Post the debit note' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes, post it' }).click();
  await expect(page.getByText(/Posted as DN\//)).toBeVisible();
  await snap(page, 'debit-note-1-view');
  await saveGif(page, testInfo, 'flow-3c-3-debit-note', OUT_3C);
});
