// Phase 3b2 — quality check per bar, hold and release, rejected bars and the return challan, MTC, samples, GRN
// reversal and the proposed requisitions, in a real browser on the demo data. Six recorded flows for the owner; each
// step is captioned (support.ts).
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase3b2/
//
// Each flow receives its own DEMO bars first (straight in the demo database, as a posted GRN), so it does not depend
// on what the other flows did.

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, dbUrl, OUT_3B2, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_3B2);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);

async function withReason(page: Page, label: string, reason: string): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).first().click();
  const box = page.locator('.reason-box', { has: page.getByRole('textbox', { name: `Reason: ${label}` }) });
  await box.getByRole('textbox').fill(reason);
  await box.getByRole('button', { name: label, exact: true }).click();
  await expect(box).toHaveCount(0);
}

/**
 * A DEMO supplier of its own, an order for `n` bars of EN31 Ø50 (MTC required or not), and a GRN of those bars,
 * 5500 mm each (heat number given), posted — as Stores would have done it on the GRN screen. Returns the bar numbers,
 * the GRN id and the order id.
 */
async function received(vendorName: string, pan: string, n: number, opts: { heat?: string; mtc?: boolean } = {}): Promise<{ bars: string[]; grnId: number; poId: number }> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    await c.query('BEGIN');
    const g = `27${pan}1Z`;
    await c.query(
      `WITH v AS (INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
                  VALUES ($1, ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $2, $3, '27', 30) RETURNING id)
       INSERT INTO erp.address (vendor_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Plot 4, MIDC Bhosari', 'Pune', '27', '411026' FROM v`,
      [vendorName, g + gstinCheckDigit(g), pan],
    );
    const by = (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Purchase'`)).rows[0]!.id;
    const stores = (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Stores'`)).rows[0]!.id;
    const poId = (await c.query<{ id: number }>(
      `INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, mtc_required)
       SELECT (SELECT min(id) FROM erp.company), v.id, current_date, erp.next_working_day(current_date), v.credit_days, 'paid', $2, false, $3 FROM erp.vendor v WHERE v.legal_name = $1
       RETURNING id::int AS id`,
      [vendorName, by, opts.mtc ?? false],
    )).rows[0]!.id;
    await c.query(
      `INSERT INTO erp.purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, length_mm, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate)
       SELECT $1, 1, p.id, $2::numeric, 'bar', round(84.774 * $2::numeric, 3), 5500, 96.00, 'per_kg', p.hsn_id, erp.gst_rate_line_on(p.hsn_id, current_date), erp.gst_rate_on(p.hsn_id, current_date)
         FROM erp.product p WHERE erp.product_label(p.id) = 'EN31 Round Ø50'`,
      [poId, String(n)],
    );
    await c.query(`SELECT erp.require_reviewed('purchase_order', $1, erp.review_version('purchase_order', $1))`, [poId]);
    await c.query(
      `WITH d AS (SELECT * FROM erp.next_document_number('purchase_order', 'purchase_order', current_date, $2))
       UPDATE erp.purchase_order SET status = 'confirmed', number = d.formatted, document_number_id = d.id, confirmed_by = $2, confirmed_at = now(), approval = 'not_needed' FROM d WHERE purchase_order.id = $1`,
      [poId, by],
    );
    const grnId = (await c.query<{ id: number }>(
      `INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by)
       SELECT (SELECT min(id) FROM erp.company), current_date, v.id, $2, current_date, $3 FROM erp.vendor v WHERE v.legal_name = $1 RETURNING id::int AS id`,
      [vendorName, `DEMO-${pan.slice(0, 4)}/77`, stores],
    )).rows[0]!.id;
    const lineId = (await c.query<{ id: number }>(
      `INSERT INTO erp.grn_line (grn_id, line_no, po_line_id, product_id, unit, rate_basis, rate, location, split_mode, vendor_weight_kg, actual_weight_kg, heat_no)
       SELECT $1, 1, l.id, l.product_id, 'bar', 'per_kg', 96.00, 'main', 'length', l.weight_kg, l.weight_kg, $3 FROM erp.purchase_order_line l WHERE l.po_id = $2 RETURNING id::int AS id`,
      [grnId, poId, opts.heat ?? null],
    )).rows[0]!.id;
    const rack = (await c.query<{ id: number }>(`SELECT id::int AS id FROM erp.rack WHERE code = 'W-A/R01/C1'`)).rows[0]!.id;
    for (let i = 1; i <= n; i++) {
      await c.query(
        `INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id) VALUES ($1, $2, erp.issue_bar_number(current_date, $3, $4, NULL), 1, 5500, $5)`,
        [lineId, i, stores, grnId, rack],
      );
    }
    await c.query(`SELECT erp.require_reviewed('grn', $1, erp.review_version('grn', $1))`, [grnId]);
    await c.query(`SELECT set_config('erp.grn_post', $1, true)`, [String(grnId)]);
    await c.query(
      `WITH d AS (SELECT * FROM erp.next_document_number('grn', 'grn', current_date, $2))
       UPDATE erp.grn SET status = 'posted', number = d.formatted, document_number_id = d.id, posted_by = $2, posted_at = now(), submitted_by = $2, submitted_at = now() FROM d WHERE grn.id = $1`,
      [grnId, stores],
    );
    await c.query('SELECT erp.grn_write_stock($1, $2, current_date)', [grnId, stores]);
    await c.query(`SELECT set_config('erp.grn_post', '', true)`);
    const bars = (await c.query<{ n: string }>(`SELECT sp.number AS n FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id WHERE gl.grn_id = $1 ORDER BY sp.number`, [grnId])).rows.map((r) => r.n);
    await c.query('COMMIT');
    return { bars, grnId, poId };
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    await c.end();
  }
}

/** Stores types the number painted on the bar end and opens the bar. */
async function openBar(page: Page, number: string): Promise<void> {
  await page.goto('/qc');
  await field(page, 'barNumber').fill(number);
  await page.getByRole('button', { name: 'Open the bar' }).click();
  await expect(page.locator('.view-head h2')).toContainText(number);
}
const qcBadge = (page: Page) => page.locator('.view-head .tag').first();

test.describe.configure({ mode: 'serial' });

test('Q08 / Q09 — Stores puts a bar on QC hold by its number, then releases it with a reason; the Owners get an alert', async ({ page }, testInfo) => {
  const r = await received('DEMO Pune Precision Bars', 'AAKCP7711Q', 3);
  const bar = r.bars[1]!;
  await startRecording(page);

  await step(page, `Stores opens Quality check: three bars of the new GRN wait for QC. Stores types the number painted on the second bar, ${bar}, and opens it — “QC not done yet”`);
  await actAs(page, 'stores', '/qc');
  await openBar(page, bar);
  await expect(qcBadge(page)).toHaveText('QC waiting');
  // Owner, 17 Nov 2026: a bar not checked yet can be used, but says so wherever it is shown or picked.
  await expect(page.locator('.notice').filter({ hasText: 'QC not done yet' })).toBeVisible();
  await snap(page, '01-qc-find-bar');
  await beat(page, 1200);

  await step(page, 'A crack is seen near one end: Stores presses “QC hold” and types the reason — the bar moves to QC hold');
  await withReason(page, 'QC hold', 'DEMO crack near one end — to grind and re-check');
  await expect(qcBadge(page)).toHaveText('On QC hold');
  await expect(page.locator('.notice').filter({ hasText: 'cannot be sold, cut, transferred or put on a challan' })).toBeVisible();
  await snap(page, '02-qc-on-hold');
  await beat(page, 1200);

  await step(page, 'The stock enquiry shows the held bar apart from Main stock: it cannot be sold until it is released');
  await page.goto('/stock?location=qc_hold');
  await expect(page.getByRole('row').filter({ hasText: bar })).toContainText('QC hold');
  await expect(page.getByText('QC hold (not sellable)')).toBeVisible();
  await snap(page, '03-stock-held-apart');
  await beat(page, 1200);

  await step(page, 'After grinding, the bar is within size: Stores opens it again and presses “Release to Main stock” with the reason');
  await openBar(page, bar);
  await withReason(page, 'Release to Main stock', 'DEMO crack ground out, within size');
  await expect(page.locator('.notice').filter({ hasText: 'The Owners have been told.' })).toBeVisible();
  await expect(qcBadge(page)).toHaveText('Accepted');
  await snap(page, '04-qc-released');
  await beat(page, 1200);

  await step(page, 'The Owner opens Alerts: the bar number, product, reason and who released it');
  await actAs(page, 'owner', '/alerts');
  await expect(page.getByText(`Bar ${bar} (EN31 Round Ø50) was released from QC hold to Main stock by DEMO Stores. Reason: DEMO crack ground out, within size`)).toBeVisible();
  await snap(page, '05-owner-alert-release');
  await saveGif(page, testInfo, 'flow-3b2-1-qc-hold-then-release', OUT_3B2);
});

test('Q10 / N06 — A rejected bar: the order shows arrived − rejected, and the bar goes back on a return challan', async ({ page }, testInfo) => {
  const r = await received('DEMO Satara Alloy Rolling', 'AAKCS7712R', 2);
  const bar = r.bars[0]!;
  await startRecording(page);

  await step(page, `Stores opens bar ${bar} by its number and presses “Rejected”: crack through the section`);
  await actAs(page, 'stores', '/qc');
  await openBar(page, bar);
  await withReason(page, 'Rejected', 'DEMO crack through the section');
  await expect(qcBadge(page)).toHaveText('Rejected — to return');
  await beat(page, 1200);

  await step(page, 'Purchase opens the order: 2 bars arrived, 1 rejected — it shows 1 received and stays Partially received, so a replacement can come on a fresh GRN');
  await actAs(page, 'purchase', `/purchase-orders/${r.poId}`);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Partially received');
  await snap(page, '06-order-arrived-minus-rejected');
  await beat(page, 1200);

  await step(page, 'Stores makes a return challan: the vendor, the rejected bar ticked, the vehicle, and “Debit note”');
  await actAs(page, 'stores', '/vendor-returns/new');
  await field(page, 'vendorId').selectOption({ label: 'DEMO Satara Alloy Rolling' });
  await page.getByRole('checkbox', { name: `Send back bar ${bar}` }).check();
  await field(page, 'vehicleNo').fill('MH11DEMO4410');
  await field(page, 'lrNo').fill('DEMO-LR-221');
  await field(page, 'settlement').selectOption('debit_note');
  await snap(page, '07-return-challan-form');
  await page.getByRole('button', { name: 'Make the return challan' }).click();
  await expect(page.locator('.view-head h2')).toContainText(/RC\/\d\d-\d\d\/\d{4}/);
  await beat(page, 1200);

  await step(page, 'The challan has its own number (RC/…), the vehicle and the bar with the reason; Print gives the paper for the driver');
  await expect(page.getByRole('row').filter({ hasText: bar })).toContainText('DEMO crack through the section');
  await snap(page, '08-return-challan');
  await beat(page, 1200);

  await step(page, 'The bar is out of stock; the list keeps it under “Debit note pending” for the purchase bill');
  await page.goto('/vendor-returns');
  await expect(page.getByRole('row').filter({ hasText: bar }).first()).toBeVisible();
  await snap(page, '09-debit-note-pending');
  await saveGif(page, testInfo, 'flow-3b2-2-reject-then-return-challan', OUT_3B2);
});

test('Q07 / O08 — Stores attaches the MTC of a heat: “MTC pending” is cleared on the bars of that heat only', async ({ page }, testInfo) => {
  const r = await received('DEMO Kolhapur Heat Treat Steels', 'AAKCK7713S', 2, { heat: 'DEMO-H7301', mtc: true });
  await startRecording(page);

  await step(page, 'The order required an MTC: the two bars of heat DEMO-H7301 are marked “MTC pending” in the stock enquiry');
  await actAs(page, 'stores', '/stock?status=mtc_pending');
  for (const b of r.bars) await expect(page.getByRole('row').filter({ hasText: b })).toContainText('MTC pending');
  await beat(page, 1200);

  await step(page, 'The certificate arrives: Stores opens MTC, presses “Attach an MTC” and types the heat number — the bars of that heat are listed and ticked');
  await page.goto('/mtc/new');
  await field(page, 'heatNo').fill('DEMO-H7301');
  for (const b of r.bars) await expect(page.getByRole('checkbox', { name: `Link bar ${b}` })).toBeChecked();
  await page.getByLabel('MTC file').setInputFiles({ name: 'DEMO-MTC-H7301.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% DEMO mill test certificate\n') });
  await snap(page, '10-mtc-attach');
  await beat(page, 1200);

  await step(page, 'Stores presses “Attach the MTC”: the certificate is kept with its heat and linked to both bars');
  await page.getByRole('button', { name: 'Attach the MTC' }).click();
  await expect(page.locator('.view-head h2')).toHaveText('MTC of heat DEMO-H7301');
  await snap(page, '11-mtc-linked');
  await beat(page, 1200);

  await step(page, 'The bars are no longer “MTC pending”; the bar’s page links its certificate (it can be printed with the sales invoice later)');
  await openBar(page, r.bars[0]!);
  await expect(page.getByRole('link', { name: /DEMO-H7301 — DEMO-MTC-H7301\.pdf/ })).toBeVisible();
  await expect(page.locator('.view-head')).not.toContainText('MTC pending');
  await snap(page, '12-bar-mtc-cleared');
  await saveGif(page, testInfo, 'flow-3b2-3-attach-mtc', OUT_3B2);
});

test('N07 — A bar marked Sample goes to “Samples” and is never sold; it goes back to Main stock only with a reason', async ({ page }, testInfo) => {
  const r = await received('DEMO Thane Tool Steels', 'AAKCT7714T', 1);
  const bar = r.bars[0]!;
  await startRecording(page);

  await step(page, `Stores opens bar ${bar} and presses “Sample”: a piece for a customer trial`);
  await actAs(page, 'stores', '/qc');
  await openBar(page, bar);
  await withReason(page, 'Sample', 'DEMO sample for a customer trial');
  await expect(qcBadge(page)).toHaveText('Sample');
  await snap(page, '13-sample');
  await beat(page, 1200);

  await step(page, 'Quality check, “Samples”: the bar is listed there, apart from the stock that can be sold');
  await page.goto('/qc?status=sample');
  await expect(page.getByRole('row').filter({ hasText: bar })).toBeVisible();
  await beat(page, 1200);

  await step(page, 'The trial is over: Stores moves it back to Main stock with a reason — the Owners are told');
  await openBar(page, bar);
  await withReason(page, 'Release to Main stock', 'DEMO trial over, back to stock');
  await expect(qcBadge(page)).toHaveText('Accepted');
  await saveGif(page, testInfo, 'flow-3b2-4-sample', OUT_3B2);
});

test('N08 — A wrong GRN: Stores asks for a reversal, the Owner reverses it on what he sees; the bars leave stock and the order quantities go back', async ({ page }, testInfo) => {
  const r = await received('DEMO Vapi Bright Steels', 'AAKCV7715U', 2);
  await startRecording(page);

  await step(page, 'The GRN was entered against the wrong vendor. Stores opens it and presses “Ask to reverse” with the reason');
  await actAs(page, 'stores', `/grns/${r.grnId}`);
  await withReason(page, 'Ask to reverse', 'DEMO entered against the wrong vendor');
  await expect(page.getByRole('status', { name: 'Reversal asked for (N08)' })).toContainText('Nothing stops it');
  await beat(page, 1200);

  await step(page, 'The Owner opens the GRN: the reason, and nothing stops it — no bar has gone out of stock. He presses “Reverse the GRN”');
  await actAs(page, 'owner', `/grns/${r.grnId}`);
  await snap(page, '14-reversal-asked');
  await page.getByRole('button', { name: 'Reverse the GRN' }).click();
  await expect(page.locator('.notice').filter({ hasText: /is reversed by GRR\/\d\d-\d\d\/\d{4}/ })).toBeVisible();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Reversed');
  await snap(page, '15-grn-reversed');
  await beat(page, 1200);

  await step(page, 'The order shows nothing received again; the GRN stays on record as Reversed, and the goods can be entered again correctly');
  await actAs(page, 'purchase', `/purchase-orders/${r.poId}`);
  await expect(page.locator('.view-head .tag').first()).toHaveText('Confirmed');
  await saveGif(page, testInfo, 'flow-3b2-5-reverse-a-grn', OUT_3B2);
});

test('P13 — Proposed requisitions: Purchase ticks the products below their reorder level and makes a draft requisition in one click', async ({ page }, testInfo) => {
  await startRecording(page);

  await step(page, 'Purchase opens Proposed requisitions: products whose stock (Main stock and QC hold) is below the reorder level — bars in mm, rings in pieces, plates in kg; the held part has its own column');
  await actAs(page, 'purchase', '/requisitions/proposals');
  const table = page.getByRole('table', { name: 'Proposed requisitions' });
  await expect(table).toContainText('EN31 Hex AF 20');
  await expect(table).toContainText('D2 Ring OD 160 × ID 80 × H 40');
  await expect(table.getByRole('columnheader', { name: 'Of the stock, on QC hold' })).toBeVisible();
  await snap(page, '16-proposals');
  await beat(page, 1200);

  await step(page, 'Purchase keeps the hex bar and the rings ticked, unticks the rest, and presses “Make a draft requisition”');
  for (const box of await page.getByRole('checkbox').all()) {
    const name = (await box.getAttribute('aria-label')) ?? '';
    if (/EN31 Hex AF 20|D2 Ring/.test(name)) await box.check();
    else await box.uncheck();
  }
  await page.getByRole('button', { name: 'Make a draft requisition' }).click();
  await expect(page.locator('.view-head .tag').first()).toHaveText('Draft');
  await beat(page, 1200);

  await step(page, 'The draft requisition has both lines with the proposed quantities; nothing is submitted until Purchase checks it and presses Submit');
  await expect(page.getByText('EN31 Hex AF 20').first()).toBeVisible();
  await snap(page, '17-draft-requisition');
  await saveGif(page, testInfo, 'flow-3b2-6-proposed-requisition', OUT_3B2);
});
