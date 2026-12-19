// Phase 2b1 — HSN/GST, charges and Tally ledgers, in a real browser on the demo data.
// Every new button is pressed once and its result checked on screen.
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the screenshots and GIFs to docs/screens/phase2b1/

import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import { actAs, beat, OUT_2B1, saveGif, shot, startRecording, step } from './support.js';

const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const snap = (page: Page, name: string) => shot(page, name, OUT_2B1);

/** Text boxes by value; select boxes by the label the person sees ("label:18%") or by value. */
async function fill(page: Page, values: Record<string, string>): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    const el = field(page, name);
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(value.startsWith('label:') ? { label: value.slice(6) } : value);
    else await el.fill(value);
    await el.blur();
  }
}

async function withReason(page: Page, label: string, reason: string, confirm = label): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).first().click();
  const box = page.locator('.reason-box', { has: page.getByRole('textbox', { name: `Reason: ${label}` }) });
  await box.getByRole('textbox').fill(reason);
  await box.getByRole('button', { name: confirm, exact: true }).click();
  await expect(box).toHaveCount(0);
}

async function menu(page: Page, label: string): Promise<void> {
  await page.locator('nav.menu').getByRole('button', { name: label, exact: true }).click();
}

/** A small file chosen in the browser, as a person would. */
function upload(name: string, content: Buffer, mimeType: string) {
  return { name, mimeType, buffer: content };
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function xlsx(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test.describe.configure({ mode: 'serial' });

test('G04 / G05 / G06 — Sales adds an HSN code and proposes its rates; the Accounts head verifies it and approves each rate; an Owner withdraws a wrong rate line with a reason', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens the HSN / SAC codes list: 7228 is verified, 7226 is still provisional');
  await actAs(page, 'sales', '/');
  await menu(page, 'HSN / SAC codes');
  await expect(page.getByRole('row', { name: /7228 HSN DEMO Bars and rods of other alloy steel/ })).toContainText('Verified');
  await expect(page.getByRole('row', { name: /7226/ })).toContainText('Provisional');
  await snap(page, '01-hsn-list');
  // The list in Excel, with the same filters.
  expect((await page.request.get('/hsn-codes/export.xlsx?kind=HSN')).status()).toBe(200);
  await step(page, 'Sales adds HSN 7222 11 with 18% from 1 Jul 2017');
  await page.getByRole('button', { name: 'Add a code' }).click();
  await fill(page, { kind: 'HSN', code: '7222 11', description: 'DEMO Bars of stainless steel', rate: 'label:18%', from: '2017-07-01' });
  await snap(page, '02-hsn-new');
  await beat(page);
  await page.getByRole('button', { name: 'Save code' }).click();
  await expect(page.getByRole('heading', { name: 'HSN 722211' })).toBeVisible();
  const codeUrl = new URL(page.url()).pathname;
  const lines = page.getByRole('table', { name: 'GST rate lines' });
  await step(page, 'Saved: the code is provisional and the 18% rate waits for approval; Sales has no Verify or Approve button');
  // Sales proposes; only an Owner or the Accounts head verifies a code or makes a rate usable (owner, 26 Oct 2026).
  await expect(lines.getByRole('row').nth(1)).toContainText('Waiting for approval');
  await expect(page.getByRole('button', { name: 'Verify', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Withdraw', exact: true })).toHaveCount(0);
  await expect(page.getByText('A rate change is waiting for approval: one proposal at a time.')).toBeVisible();
  // Provisional: no usable rate on any date (G06).
  await fill(page, { rateOn: '2026-10-25' });
  await expect(page.locator('.rate-on-answer')).toContainText('No usable rate');
  await expect(page.locator('.rate-on-answer')).toContainText('A rate change from 1 Jul 2017 is waiting for approval.');
  await snap(page, '03-hsn-proposed');
  await beat(page);

  await step(page, 'The Accounts head verifies the code and approves the 18% rate');
  // The Accounts head verifies the code and approves the 18% line.
  await actAs(page, 'head', codeUrl);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByText('HSN 722211 verified: its rates are now used on documents.')).toBeVisible();
  await lines.getByRole('row').nth(1).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('18% from 1 Jul 2017 approved: it is used on documents from that date.')).toBeVisible();
  await expect(lines.getByRole('row').nth(1)).toContainText('Usable');
  await expect(lines.getByRole('row').nth(1)).toContainText('approved by DEMO Accounts Head');

  await step(page, 'Sales proposes a change to 12% from 22 Sep 2025: it is not used until approved');
  // Sales proposes 12% from 22 Sep 2025 (Cancel first, then Save): not used until it is approved.
  await actAs(page, 'sales', codeUrl);
  await page.getByRole('button', { name: 'Add a rate change' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Add a rate change' }).click();
  await fill(page, { rate: 'label:12%', from: '2025-09-22' });
  await page.getByRole('button', { name: 'Save rate change' }).click();
  await expect(page.getByText('Rate change proposed: it is used only once an Owner or the Accounts head approves it.')).toBeVisible();
  await expect(lines.getByRole('row').nth(1)).toContainText('12%');
  await expect(lines.getByRole('row').nth(1)).toContainText('Waiting for approval');
  await fill(page, { rateOn: '2025-09-22' });
  await expect(page.locator('.rate-on-answer')).toContainText('On 22 Sep 2025: 18%');
  await expect(page.locator('.rate-on-answer')).toContainText('A rate change from 22 Sep 2025 is waiting for approval.');

  await step(page, 'The Accounts head approves it: 18% ends on 21 Sep 2025, 12% applies from 22 Sep');
  // The Accounts head approves it: the 18% line ends the day before (G05).
  await actAs(page, 'head', codeUrl);
  await lines.getByRole('row').nth(1).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('12% from 22 Sep 2025 approved: it is used on documents from that date.')).toBeVisible();
  await expect(lines.getByRole('row').nth(1)).toContainText('until changed');
  await expect(lines.getByRole('row').nth(2)).toContainText('18%1 Jul 201721 Sep 2025');
  await fill(page, { rateOn: '2025-09-21' });
  await expect(page.locator('.rate-on-answer')).toHaveText('On 21 Sep 2025: 18%');
  await fill(page, { rateOn: '2025-09-22' });
  await expect(page.locator('.rate-on-answer')).toHaveText('On 22 Sep 2025: 12%');
  await snap(page, '03-hsn-rate-change');
  await beat(page);
  await step(page, 'A change dated before the last one is refused in plain words: earlier rate lines are never changed');
  // An earlier date is refused in plain words: earlier lines are never changed.
  await page.getByRole('button', { name: 'Add a rate change' }).click();
  await fill(page, { rate: 'label:5%', from: '2020-01-01' });
  await page.getByRole('button', { name: 'Save rate change' }).click();
  await expect(page.getByText('A rate change starts after the last one (from 22 Sep 2025): earlier rate lines are never changed.').first()).toBeVisible();
  await step(page, 'A wrong 5% line is then entered by mistake (the Accounts head’s own line is usable at once)');
  // A wrong rate entered by mistake: 5% from 1 Apr 2026 (the Accounts head's line is usable at once).
  await fill(page, { from: '2026-04-01' });
  await page.getByRole('button', { name: 'Save rate change' }).click();
  await expect(page.getByText('Rate change saved: it is used from its date.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Withdraw', exact: true })).toHaveCount(0);

  await step(page, 'An Owner withdraws the wrong 5% line with a reason: 12% applies again, the 5% line stays greyed with the reason');
  // An Owner withdraws it with a reason (no document uses it): the 12% line runs on again; the 5% line stays, greyed, with the reason.
  await actAs(page, 'owner', codeUrl);
  await withReason(page, 'Withdraw', 'DEMO: 5% entered by mistake, no notification', 'Withdraw rate line');
  await expect(page.getByText('5% from 1 Apr 2026 withdrawn. It stays in the list with your reason.')).toBeVisible();
  await expect(lines.getByRole('row').nth(1)).toContainText('12%');
  await expect(lines.getByRole('row').nth(1)).toContainText('until changed');
  await expect(lines.getByRole('row').last()).toContainText('Withdrawn');
  await expect(lines.getByRole('row').last()).toContainText('DEMO: 5% entered by mistake, no notification');
  await fill(page, { rateOn: '2026-10-25' });
  await expect(page.locator('.rate-on-answer')).toHaveText('On 25 Oct 2026: 12%');
  await snap(page, '03b-hsn-rate-withdrawn');
  await beat(page);
  await step(page, 'The description is changed, the code deactivated with a reason and made active again; the History shows each step');
  // Description changed; deactivated with a reason; made active again. History shows each step.
  await withReason(page, 'Change description', 'DEMO Bars and rods of stainless steel', 'Save description');
  await expect(page.getByText('Description saved.')).toBeVisible();
  await withReason(page, 'Deactivate', 'DEMO: entered twice');
  await expect(page.locator('.view-head')).toContainText('Inactive');
  await page.getByRole('button', { name: 'Make active' }).click();
  await expect(page.locator('.view-head')).toContainText('Verified');
  await expect(page.getByRole('row', { name: /entered by mistake/ }).first()).toBeVisible();
  await snap(page, '04-hsn-view');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-1-hsn-rate-change', OUT_2B1);
});

test('G08 / G10 / G11 / F01 — A charge is added by Sales, recorded as confirmed by the CA by an Owner, locked, and reopened with a reason', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens Charges: two charges still wait for the CA');
  await actAs(page, 'sales', '/charges');
  await expect(page.getByRole('status')).toContainText('2 charges are still waiting for the CA');
  await expect(page.getByRole('row', { name: /FRT DEMO Freight inward/ })).toContainText('Confirmed by the CA');
  await snap(page, '05-charges-list');
  expect((await page.request.get('/charges/export.xlsx')).status()).toBe(200);
  await step(page, 'Sales adds a charge, DEMO Loading, with its SAC and Tally sales ledger');
  await page.getByRole('button', { name: 'Add a charge' }).click();
  await fill(page, { code: 'ldg', name: 'DEMO Loading', sacId: 'label:996511 — DEMO Road transport of goods (freight) (5%)', appliesTo: 'sales' });
  await fill(page, { salesLedgerId: 'label:DEMO Sales Steel — Sales Accounts' });
  await page.getByRole('checkbox', { name: 'Add to landed cost' }).uncheck();
  await snap(page, '06-charge-new');
  await page.getByRole('button', { name: 'Save charge' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Loading' })).toBeVisible();
  await expect(page.locator('.view-head')).toContainText('Waiting for the CA');
  await step(page, 'Saved, waiting for the CA; Sales cannot record the CA’s confirmation, and deactivates then reactivates it with a reason');
  // Sales may change a charge but not record the CA's confirmation (Owners only).
  await expect(page.getByRole('button', { name: 'Confirmed by the CA' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Reverse charge' }).check();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await withReason(page, 'Deactivate', 'DEMO: not charged now');
  await expect(page.locator('.view-head')).toContainText('Inactive');
  await page.getByRole('button', { name: 'Make active' }).click();
  await expect(page.getByText('Charge active again.')).toBeVisible();

  await step(page, 'An Owner records “Confirmed by the CA” on DEMO Packing, with the CA’s note and date');
  // An Owner records the CA's confirmation of Packing (Cancel first, then Record).
  await actAs(page, 'owner', '/charges');
  await page.getByRole('row', { name: /PKG DEMO Packing/ }).click();
  await page.getByRole('button', { name: 'Confirmed by the CA' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmed by the CA' }).click();
  await fill(page, { caNote: 'DEMO CA R. Mehta, packing at 18%, mail of 24 Oct', caDate: '2026-10-24' });
  await snap(page, '07-charge-ca-confirm');
  await beat(page);
  await page.getByRole('button', { name: 'Record CA confirmation' }).click();
  await expect(page.getByText('Recorded as confirmed by the CA: the SAC and the GST settings are locked.')).toBeVisible();
  await expect(page.locator('dl.facts')).toContainText('DEMO CA R. Mehta, packing at 18%, mail of 24 Oct — 24 Oct 2026');
  await snap(page, '08-charge-confirmed');

  await step(page, 'Locked: Sales sees the SAC and GST settings as text, but can still rename the charge');
  // Locked: Sales sees the SAC and GST ticks as text; the name and "add to landed cost" stay editable (F01).
  await actAs(page, 'sales', '/charges');
  await page.getByRole('row', { name: /PKG DEMO Packing/ }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByText(/Confirmed by the CA: the SAC, where it is used/)).toBeVisible();
  await expect(field(page, 'sacId')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Reverse charge' })).toHaveCount(0);
  await fill(page, { name: 'DEMO Packing (wooden boxes)' });
  await snap(page, '09-charge-locked-edit');
  // The server's answer to Save, so that a refusal is reported with its reason (CI once missed the heading here).
  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'PUT' && /\/charges\/\d+$/.test(r.url()), { timeout: 10_000 }),
    page.getByRole('button', { name: 'Save charge' }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(page.getByRole('heading', { name: 'DEMO Packing (wooden boxes)' })).toBeVisible();

  await step(page, 'An Owner reopens it with a reason: it waits for the CA again, and the History shows the reason');
  // An Owner reopens it with a reason; the reason is in the History; it waits for the CA again.
  await actAs(page, 'owner', '/charges');
  await page.getByRole('row', { name: /PKG DEMO Packing/ }).click();
  await withReason(page, 'Reopen', 'DEMO: the CA asked to review the SAC', 'Reopen charge');
  await expect(page.locator('.view-head')).toContainText('Waiting for the CA');
  await expect(page.getByRole('row', { name: /the CA asked to review the SAC/ }).first()).toBeVisible();
  await snap(page, '10-charge-reopened-history');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-2-charge-ca-confirmed', OUT_2B1);
});

test('G12 / G09 / G13 — GST ledgers: Sales picks, input and output never share, the Accounts head confirms; the Owner sets round-off and rate-wise ledgers', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens GST ledgers: 13 heads are not confirmed yet');
  await actAs(page, 'sales', '/');
  await menu(page, 'GST ledgers');
  await expect(page.getByRole('status')).toContainText('13 heads are not confirmed yet');
  await snap(page, '11-gst-ledgers-start');
  const row = (label: string) => page.getByRole('row', { name: label, exact: true });
  async function pick(label: string, ledger: string) {
    await row(label).getByRole('button', { name: /Pick ledger|Change/ }).click();
    await row(label).getByRole('combobox', { name: `Ledger for ${label}` }).selectOption({ label: ledger });
    await row(label).getByRole('button', { name: 'Save ledger' }).click();
  }
  await step(page, 'Sales picks the Tally ledger for CGST input; it waits for confirmation');
  await pick('CGST input', 'DEMO Input CGST — Duties & Taxes');
  await expect(row('CGST input')).toContainText('Waiting for confirmation');
  await step(page, 'The same ledger for CGST output is refused in plain words: input, output and reverse-charge GST never share a ledger');
  // Output on the input ledger is refused in plain words (G12); Cancel, then the right ledger.
  await pick('CGST output', 'DEMO Input CGST — Duties & Taxes');
  await expect(row('CGST output')).toContainText('Input, output and reverse-charge GST never share a ledger: “DEMO Input CGST” is already picked for CGST input (G12).');
  await step(page, 'Sales picks the right ledgers for CGST output and freight inward; they wait for confirmation');
  await row('CGST output').getByRole('button', { name: 'Cancel' }).click();
  await pick('CGST output', 'DEMO Output CGST — Duties & Taxes');
  await pick('Freight inward (purchases)', 'DEMO Freight Inward — Purchase Accounts');
  await expect(page.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);
  await snap(page, '12-gst-ledgers-picked');
  await beat(page);

  await step(page, 'The Accounts head confirms each picked ledger');
  await actAs(page, 'head', '/gst-ledgers');
  for (const label of ['CGST input', 'CGST output', 'Freight inward (purchases)']) {
    await row(label).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(row(label)).toContainText('Confirmed');
    await expect(row(label)).toContainText('DEMO Accounts Head');
  }
  await expect(page.getByRole('status')).toContainText('10 heads are not confirmed yet');
  await snap(page, '13-gst-ledgers-confirmed');

  await step(page, 'An Owner opens Company settings: GSTIN read-only, state Maharashtra; picks the round-off ledger and ticks rate-wise ledgers');
  // Round-off is the Owner's company setting (G13).
  await actAs(page, 'owner', '/gst-ledgers');
  await expect(row('Round-off')).toContainText('Not set');
  await row('Round-off').getByRole('button', { name: 'Company settings' }).click();
  await expect(page.locator('dl.facts')).toContainText('27AEEFS9782F1ZH');
  await expect(page.locator('dl.facts')).toContainText('Maharashtra (27)');
  await expect(field(page, 'gstin')).toHaveCount(0);
  await fill(page, { roundOffLedgerId: 'label:DEMO Round Off — Indirect Expenses' });
  await page.getByRole('checkbox', { name: /kept rate-wise/ }).check();
  await snap(page, '14-company-settings');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Company settings saved.')).toBeVisible();
  await step(page, 'GST ledgers now shows round-off as set by an Owner, and one line per GST rate');
  await menu(page, 'GST ledgers');
  await expect(row('Round-off')).toContainText('Set by an Owner');
  await expect(row('CGST input at 18%')).toContainText('Not linked');
  await expect(row('CGST input at 5%')).toBeVisible();
  await snap(page, '15-gst-ledgers-rate-wise');
  await beat(page);
  await step(page, 'Back to one ledger per head; the History records each settings change');
  // Back to one ledger per head for the demo.
  await menu(page, 'Company settings');
  await page.getByRole('checkbox', { name: /kept rate-wise/ }).uncheck();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Company settings saved.')).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByRole('row', { name: /round-off ledger/i }).first()).toBeVisible();
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-3-gst-ledgers', OUT_2B1);

  // Sales sees the company settings, read-only.
  await actAs(page, 'sales', '/company');
  await expect(page.getByRole('button', { name: 'Save settings' })).toHaveCount(0);
  await expect(page.locator('dl.facts').last()).toContainText('DEMO Round Off');
});

test('TL05 / TL04 — The Accounts head imports a Tally ledger list (XML); the list shows each ledger\'s group and links, filters by group and "not linked"', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The Accounts head opens Import Tally ledgers (no template: the list comes from Tally)');
  await actAs(page, 'head', '/');
  await menu(page, 'Import Tally ledgers');
  await expect(page.getByRole('link', { name: 'Download blank template' })).toHaveCount(0);
  const tallyXml = `<?xml version="1.0"?><ENVELOPE><BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE>
    <LEDGER NAME="DEMO Output CGST 9%"><PARENT>Duties &amp; Taxes</PARENT></LEDGER>
    <LEDGER NAME="DEMO Output SGST 9%"><PARENT>Duties &amp; Taxes</PARENT></LEDGER>
    <LEDGER NAME="DEMO Courier Charges"><PARENT>Indirect Expenses</PARENT></LEDGER>
    <LEDGER NAME="DEMO Round Off"><PARENT>Indirect Expenses</PARENT></LEDGER>
    <LEDGER NAME="demo courier charges"><PARENT>Indirect Expenses</PARENT></LEDGER>
  </TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
  await step(page, 'Chooses a Tally XML ledger list and checks it: 3 ready, one already in the ERP, one name twice');
  await page.getByLabel('File to import').setInputFiles(upload('DEMO-Tally-ledgers.xml', Buffer.from(tallyXml), 'text/xml'));
  await expect(page.getByText(/DEMO-Tally-ledgers\.xml: a Tally export \(XML\), 5 rows/)).toBeVisible();
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('3 ready')).toBeVisible();
  await expect(page.getByText('Same ledger name as row 3.')).toBeVisible();
  await page.getByText('Same ledger name as row 3.').scrollIntoViewIfNeeded(); // the result in view, for the picture strip
  await snap(page, '16-import-ledgers-check');
  await beat(page);
  await step(page, 'Imports the 3 good rows');
  await page.getByRole('button', { name: 'Import 3 good rows' }).click();
  await expect(page.getByText(/^Imported 3 rows as import #\d+\./)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'DEMO-Tally-ledgers.xml' })).toBeVisible();
  await page.getByText(/^Imported 3 rows as import #\d+\./).scrollIntoViewIfNeeded();

  await step(page, 'Tally ledgers shows each ledger’s group and what it is linked to, or “not linked”');
  await menu(page, 'Tally ledgers');
  await expect(page.getByRole('row', { name: /DEMO Courier Charges/ })).toContainText('not linked');
  await expect(page.getByRole('row', { name: /^DEMO Input CGST Duties/ })).toContainText('GST head: CGST input');
  await expect(page.getByRole('row', { name: /^DEMO Freight Inward/ })).toContainText('Charge FRT (purchase)');
  await snap(page, '17-tally-ledgers');
  await step(page, 'Filtered by group Duties & Taxes and by “not linked”');
  await page.getByRole('combobox').first().selectOption({ label: 'Duties & Taxes (13)' });
  await expect(page.getByText('13 ledgers')).toBeVisible();
  await page.getByRole('combobox').nth(1).selectOption({ label: 'Not linked' });
  await expect(page.getByRole('row', { name: /DEMO Input CGST/ })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /DEMO Output CGST 9%/ })).toBeVisible();
  await snap(page, '18-tally-ledgers-not-linked');
  expect((await page.request.get('/tally-ledgers/export.xlsx')).status()).toBe(200);
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-4-import-tally-ledgers', OUT_2B1);
});

test('P14 / TL06 — Tally stock items: Sales adds one with a verified HSN (a provisional HSN is not offered), changes and deactivates it; the Accounts head imports stock items from Tally', async ({ page }) => {
  await actAs(page, 'sales', '/');
  await menu(page, 'Tally stock items');
  await expect(page.getByRole('row', { name: /DEMO Alloy Steel Bars 7228/ })).toContainText('18%');
  await snap(page, '19-stock-items');
  expect((await page.request.get('/stock-items/export.xlsx')).status()).toBe(200);
  await page.getByRole('button', { name: 'Add a stock item' }).click();
  await expect(field(page, 'hsnId').locator('option', { hasText: '7226' })).toHaveCount(0);
  await fill(page, { name: 'DEMO Hot Rolled Plates 7208', hsnId: 'label:7208 — DEMO Flat-rolled products of iron, hot-rolled (18%)', unit: 'kg' });
  await page.getByRole('button', { name: 'Save stock item' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO Hot Rolled Plates 7208' })).toBeVisible();
  await fill(page, { unit: 'pcs' });
  await page.getByRole('button', { name: 'Save stock item' }).click();
  await expect(page.getByText('Stock item saved.')).toBeVisible();
  await withReason(page, 'Deactivate', 'DEMO: kept in kg after all');
  await expect(page.locator('.view-head')).toContainText('Inactive');
  await page.getByRole('button', { name: 'Make active' }).click();
  await expect(page.getByText('Stock item active again.')).toBeVisible();
  await snap(page, '20-stock-item');
  await page.getByRole('button', { name: 'Back to the list' }).click();
  await expect(page.getByRole('row', { name: /DEMO Hot Rolled Plates 7208/ })).toContainText('pcs');

  await actAs(page, 'head', '/import/stock-items');
  const itemsXml = `<ENVELOPE><BODY><DATA><TALLYMESSAGE>
    <STOCKITEM NAME="DEMO Stainless Bars 7222"><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>722211</HSNCODE></HSNDETAILS.LIST></STOCKITEM>
    <STOCKITEM NAME="DEMO Narrow Strip 7226"><BASEUNITS>Kgs</BASEUNITS><HSNDETAILS.LIST><HSNCODE>7226</HSNCODE></HSNDETAILS.LIST></STOCKITEM>
  </TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
  await page.getByLabel('File to import').setInputFiles(upload('DEMO-stock-items.xml', Buffer.from(itemsXml), 'text/xml'));
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('HSN 7226 is still provisional: verify it first (a stock item needs a verified code).')).toBeVisible();
  await page.getByRole('button', { name: 'Import 1 good row' }).click();
  await expect(page.getByText(/^Imported 1 row as import #\d+\./)).toBeVisible();
  await snap(page, '21-import-stock-items');
});

test('G04 / G08 — The Accounts head imports HSN codes with their rate lines and charges from the templates; problem rows say why', async ({ page }) => {
  await actAs(page, 'head', '/import/hsn-codes');
  const template = await page.request.get('/imports/hsn-codes/template.xlsx');
  expect(template.status()).toBe(200);
  await expect(page.getByRole('link', { name: 'Download blank template' })).toBeVisible();
  const hsnHeaders = ['HSN / SAC code', 'HSN or SAC', 'Description', 'GST rate %', 'Rate from (date)', 'Verified (Yes/No)'];
  await page.getByLabel('File to import').setInputFiles(upload('DEMO-hsn.xlsx', await xlsx('HSN codes', hsnHeaders, [
    { 'HSN / SAC code': '7227', Description: 'DEMO Wire rod of alloy steel', 'GST rate %': '18', 'Rate from (date)': '01-07-2017', 'Verified (Yes/No)': 'Yes' },
    { 'HSN / SAC code': '7227', Description: 'DEMO Wire rod of alloy steel', 'GST rate %': '12', 'Rate from (date)': '22-09-2025', 'Verified (Yes/No)': 'Yes' },
    { 'HSN / SAC code': '7228', Description: 'DEMO again', 'GST rate %': '18', 'Rate from (date)': '01-07-2017' },
    { 'HSN / SAC code': '996719', Description: 'DEMO Cargo handling', 'GST rate %': '17', 'Rate from (date)': '01-07-2017' },
  ]), XLSX));
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('2 ready')).toBeVisible();
  await expect(page.getByText(/HSN 7228 is already in the ERP/)).toBeVisible();
  await expect(page.getByText(/^17% is not a GST rate/)).toBeVisible();
  await snap(page, '22-import-hsn-check');
  await page.getByRole('button', { name: 'Import 2 good rows' }).click();
  await expect(page.getByText(/^Imported 2 rows as import #\d+\./)).toBeVisible();

  await actAs(page, 'head', '/import/charges');
  const chargeHeaders = ['Charge code', 'Charge name', 'SAC code', 'Used on (Purchase / Sales / Both)', 'Add to landed cost (Yes/No)', 'GST not claimable (Yes/No)', 'Reverse charge (Yes/No)', 'Purchase ledger (Tally)', 'Sales ledger (Tally)'];
  await page.getByLabel('File to import').setInputFiles(upload('DEMO-charges.xlsx', await xlsx('Charges', chargeHeaders, [
    { 'Charge code': 'CRR', 'Charge name': 'DEMO Courier', 'SAC code': '996511', 'Used on (Purchase / Sales / Both)': 'Both', 'Purchase ledger (Tally)': 'DEMO Courier Charges' },
    { 'Charge code': 'TST', 'Charge name': 'DEMO Testing', 'SAC code': '998346', 'Used on (Purchase / Sales / Both)': 'Purchase' },
  ]), XLSX));
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('SAC 998346 is not in the ERP: add it on the HSN / SAC screen first.')).toBeVisible();
  await snap(page, '23-import-charges-check');
  await page.getByRole('button', { name: 'Import 1 good row' }).click();
  await expect(page.getByText(/^Imported 1 row as import #\d+\./)).toBeVisible();
  await actAs(page, 'sales', '/charges');
  await expect(page.getByRole('row', { name: /CRR DEMO Courier/ })).toContainText('Waiting for the CA');
});

test('2B1 — The remaining buttons: Import and Export on each list, Cancel on each new form, Change on a confirmed GST head (it waits for confirmation again)', async ({ page }) => {
  await actAs(page, 'head', '/hsn-codes');
  for (const [list, importButton, importPath, file] of [
    ['/hsn-codes', 'Import codes', '/import/hsn-codes', 'hsn-sac-codes.xlsx'],
    ['/charges', 'Import charges', '/import/charges', 'charges.xlsx'],
    ['/tally-ledgers', 'Import ledger list', '/import/tally-ledgers', 'tally-ledgers.xlsx'],
    ['/stock-items', 'Import stock items', '/import/stock-items', 'tally-stock-items.xlsx'],
  ] as const) {
    await page.goto(list);
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Export to Excel' }).click();
    expect((await download).suggestedFilename()).toBe(file);
    await page.locator('.list-tools').getByRole('button', { name: importButton }).click();
    await expect(page).toHaveURL(new RegExp(`${importPath}$`));
    await expect(page.getByLabel('File to import')).toBeVisible();
  }
  for (const [list, add, back] of [
    ['/hsn-codes', 'Add a code', '/hsn-codes'],
    ['/charges', 'Add a charge', '/charges'],
    ['/stock-items', 'Add a stock item', '/stock-items'],
  ] as const) {
    await page.goto(list);
    await page.getByRole('button', { name: add }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${back}$`));
  }
  // Change the ledger of a confirmed head: it waits for confirmation again; then confirmed again.
  await page.goto('/gst-ledgers');
  const row = page.getByRole('row', { name: 'Freight inward (purchases)', exact: true });
  await row.getByRole('button', { name: 'Change' }).click();
  await row.getByRole('combobox').selectOption({ label: 'DEMO Purchase Steel — Purchase Accounts' });
  await row.getByRole('button', { name: 'Save ledger' }).click();
  await expect(row).toContainText('Waiting for confirmation');
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(row).toContainText('Confirmed');
  await expect(page.getByRole('row', { name: /GST ledger: freight inward/ }).first()).toBeVisible();
});

test('2B1-REVIEW — Confirm on a GST head changed after the screen was opened is refused in plain words; "Show the latest" shows the new ledger, which is then confirmed', async ({ page }) => {
  const ORIGIN = `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}`;
  await actAs(page, 'head', '/gst-ledgers');
  const ledgers = (await (await page.request.get('/tally-ledgers/choices')).json()).ledgers as { id: number; name: string }[];
  const idOf = (name: string) => ledgers.find((l) => l.name === name)!.id;
  const pick = (ledger: string) => page.request.put('/gst-ledgers', { headers: { origin: ORIGIN }, data: { head: 'SGST_INPUT', ledgerId: idOf(ledger) } });
  expect((await pick('DEMO Input SGST')).status()).toBe(200);
  await page.reload();
  const row = page.getByRole('row', { name: 'SGST input', exact: true });
  await expect(row).toContainText('DEMO Input SGST');
  // Someone picks another ledger while this screen is open.
  expect((await pick('DEMO Input IGST')).status()).toBe(200);
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(row).toContainText('This was changed after you opened it — please review again.');
  await snap(page, '24-review-changed-since-opened');
  await row.getByRole('button', { name: 'Show the latest' }).click();
  await expect(row).toContainText('DEMO Input IGST');
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(row).toContainText('Confirmed');
});
