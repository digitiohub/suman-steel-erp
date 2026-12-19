// Phase 6, first slice — the Tally link in a real browser on the demo data: an Owner connects the ERP to a Tally TEST company
// and issues the connector's key; a posted bill reaches Tally through the connector and one that Tally refuses says why; the
// check shows a vendor that matches and one that differs. The connector's part is played by plain requests with the key.
//   npm run e2e:record  also writes the GIF, the picture strip and the screenshots to docs/screens/tally/

import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { gstinCheckDigit } from '../../server/src/parties/rules.js';
import { actAs, beat, dbUrl, OUT_TALLY, saveGif, shot, startRecording, step } from './support.js';

const snap = (page: Page, name: string) => shot(page, name, OUT_TALLY);
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const COMPANY = 'DEMO Suman Steels (TEST copy)';
const api = (path: string) => `${process.env.ERP_API_URL}${path}`;
const asConnector = (key: string, path: string, body: unknown) =>
  fetch(api(path), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: (await r.json()) as { vouchers: { id: number; xml: string }[] } }));

/** A vendor with its own Tally ledger, and a posted expense bill of ₹rate (+18% GST), as two people would have done it. */
async function postedBill(vendorName: string, pan: string, rate: string): Promise<void> {
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    await c.query('BEGIN');
    const id = async (name: string) => (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = $1`, [name])).rows[0]!.id;
    const owner = await id('DEMO Owner');
    const maker = await id('DEMO Purchase');
    const head = await id('DEMO Accounts Head');
    await c.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('998719', 'SAC', 'DEMO Repairs', 'verified', $1, now()) ON CONFLICT (code) DO NOTHING`, [owner]);
    await c.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), $1, now() FROM erp.hsn_code h WHERE h.code = '998719' AND NOT EXISTS (SELECT 1 FROM erp.hsn_rate r WHERE r.hsn_id = h.id)`, [owner]);
    const g = `27${pan}1Z`;
    const vendor = (await c.query<{ id: number }>(
      `INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ($1, ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $2, $3, '27', 30) RETURNING id::int AS id`, [vendorName, g + gstinCheckDigit(g), pan])).rows[0]!.id;
    const ledger = (await c.query<{ id: number }>(`INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, $1, 'Sundry Creditors') RETURNING id::int AS id`, [`${vendorName} A/c`])).rows[0]!.id;
    await c.query(`INSERT INTO erp.vendor_ledger (company_id, vendor_id, ledger_id) VALUES (1, $1, $2)`, [vendor, ledger]);
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [maker]);
    const bill = (await c.query<{ id: number }>(
      `INSERT INTO erp.purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, created_by)
       VALUES (1, 'expense', $1, $2, erp.today_ist(), erp.today_ist(), erp.today_ist() + 30, '27', $3) RETURNING id::int AS id`, [vendor, `INV-${pan.slice(0, 4)}`, maker])).rows[0]!.id;
    await c.query(`INSERT INTO erp.purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate) SELECT $1, 1, 'DEMO machine repair', id, 'nos', 1, 'per_service', $2::numeric FROM erp.hsn_code WHERE code = '998719'`, [bill, rate]);
    await c.query(`UPDATE erp.purchase_bill SET status = 'submitted', submitted_by = $2, submitted_at = now() WHERE id = $1`, [bill, maker]);
    await c.query(`SELECT set_config('erp.user_id', $1, true)`, [head]);
    await c.query(`SELECT erp.bill_post($1, false)`, [bill]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    await c.end();
  }
}

test('TL01 / TL02 / TL03 / TL07 / TL11 — An Owner connects Tally (TEST), a bill reaches it, one is refused with Tally’s reason, and the check shows a match and a difference', async ({ page }, testInfo) => {
  await postedBill('DEMO Nashik Machine Works', 'AAKCN4411T', '10000.00');
  await postedBill('DEMO Satara Tool Room', 'AAKCS5522T', '2000.00');
  const c = new pg.Client({ connectionString: dbUrl() });
  await c.connect();
  // The ledgers the vouchers need, entered as the Owner would on the masters screens.
  const owner = (await c.query<{ id: string }>(`SELECT id FROM erp.app_user WHERE full_name = 'DEMO Owner'`)).rows[0]!.id;
  await c.query(`INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Purchase Account', 'Purchase Accounts'), (1, 'DEMO Input CGST', 'Duties & Taxes'), (1, 'DEMO Input SGST', 'Duties & Taxes') ON CONFLICT DO NOTHING`);
  await c.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id, confirmed_by, confirmed_at) SELECT 1, CASE name WHEN 'DEMO Input CGST' THEN 'CGST_INPUT' ELSE 'SGST_INPUT' END, id, $1, now() FROM erp.tally_ledger WHERE name IN ('DEMO Input CGST', 'DEMO Input SGST') ON CONFLICT DO NOTHING`, [owner]);
  await c.query(`UPDATE erp.tax_ledger_map SET confirmed_by = $1, confirmed_at = now() WHERE confirmed_at IS NULL AND tax_head IN ('CGST_INPUT', 'SGST_INPUT')`, [owner]);
  await c.end();
  await startRecording(page);

  await step(page, 'The Owner opens Tally connection under Finance: nothing is connected yet, and two posted bills are already waiting in the queue');
  await actAs(page, 'owner', '/tally');
  await expect(page.getByText('Never connected')).toBeVisible();
  await expect(page.getByText('Waiting for the connector').first()).toBeVisible();
  await beat(page, 1000);

  await step(page, 'He types the exact name of the Tally TEST company, chooses the Purchase ledger, ticks “Switch the link on” and saves');
  await field(page, 'tallyCompany').fill(COMPANY);
  const purchase = await page.locator('[name="purchaseLedgerId"] option', { hasText: 'DEMO Purchase Account' }).getAttribute('value');
  await field(page, 'purchaseLedgerId').selectOption(purchase!);
  await page.getByLabel('Switch the link on (the connector is handed vouchers only while this is ticked)').check();
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await step(page, 'He issues a key for the office computer: it is shown once, to copy into the connector');
  await field(page, 'keyLabel').fill('Office PC');
  await page.getByRole('button', { name: 'Issue a key' }).click();
  const key = (await page.locator('.notice-warn code').textContent())!.trim();
  expect(key).toMatch(/^tck_/);
  await snap(page, 'tally-connection-2-key');
  await beat(page, 1200);

  await step(page, 'The connector on the office computer says hello: the page shows it Online, with Tally’s version and the company it is on');
  expect((await asConnector(key, '/tally/connector/heartbeat', { connectorVersion: '1.0.0', tallyVersion: 'TallyPrime 5.0', tallyCompany: COMPANY })).status).toBe(200);
  await page.getByRole('button', { name: 'I have saved it' }).click();
  await page.reload();
  await expect(page.getByText('Online')).toBeVisible();
  await snap(page, 'tally-connection-1-settings');

  await step(page, 'The connector asks for work and posts to Tally: Tally takes one voucher and refuses the other, saying why');
  const claim = await asConnector(key, '/tally/connector/claim', { tallyCompany: COMPANY, limit: 25 });   // other flows' vouchers wait in front
  expect(claim.json.vouchers).toHaveLength(2);
  await asConnector(key, '/tally/connector/result', { id: claim.json.vouchers[0]!.id, ok: true, tallyRef: '1021' });
  await asConnector(key, '/tally/connector/result', { id: claim.json.vouchers[1]!.id, ok: false, error: 'Ledger "DEMO Satara Tool Room A/c" does not exist in company DEMO Suman Steels (TEST copy)!' });
  await page.goto('/tally/vouchers');
  await expect(page.getByRole('row').filter({ hasText: 'In Tally' }).first()).toBeVisible();
  await expect(page.getByText('does not exist in company')).toBeVisible();
  await snap(page, 'tally-vouchers-1-queue');
  await beat(page, 1200);

  await step(page, 'Tally’s balances come in; the check shows one vendor matching to the paisa and the other differing');
  await asConnector(key, '/tally/connector/masters', { ledgers: [{ name: 'DEMO Nashik Machine Works A/c', parent: 'Sundry Creditors', balance: '11800.00' }, { name: 'DEMO Satara Tool Room A/c', parent: 'Sundry Creditors', balance: '2000.00' }] });
  await page.goto('/tally/reconciliation');
  await expect(page.getByText('Matches')).toBeVisible();
  await expect(page.getByText('Differs')).toBeVisible();
  await snap(page, 'tally-reconciliation-1-check');
  await saveGif(page, testInfo, 'flow-tally-1-connect-send-check', OUT_TALLY);
});
