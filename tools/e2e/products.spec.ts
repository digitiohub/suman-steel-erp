// Phase 2b2 — grades and products, in a real browser on the demo data. Every new button is
// pressed once and its result checked on screen (the flows below, then "Buttons — grades and products").
//
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase2b2/

import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import { actAs, beat, OUT_2B2, saveGif, shot, startRecording, step } from './support.js';

const ORIGIN = `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}`;
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const snap = (page: Page, name: string) => shot(page, name, OUT_2B2);
const weight = (page: Page) => page.getByRole('status', { name: 'Weight' });

/** Text boxes by value; select boxes by value, or by the start of the text the person sees ("text:7228"). */
async function fill(page: Page, values: Record<string, string>): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    const el = field(page, name);
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') {
      if (value.startsWith('text:')) {
        const options = await el.locator('option').evaluateAll((os) => os.map((o) => ({ value: (o as HTMLOptionElement).value, text: o.textContent ?? '' })));
        const hit = options.find((o) => o.text.startsWith(value.slice(5)));
        if (!hit) throw new Error(`no option starting “${value.slice(5)}” in ${name}`);
        await el.selectOption(hit.value);
      } else await el.selectOption(value);
    } else await el.fill(value);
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

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function xlsx(sheet: string, headers: string[], rows: Record<string, string>[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  ws.addRow(headers);
  for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test.describe.configure({ mode: 'serial' });

test('P03 / P04 — An Owner adds a grade with another spelling; Sales proposes its equivalent by DIN number; the Owner approves it on Approvals', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The Owner opens Grades: one approved list; typing “en 31” finds EN31 (also written 535A99)');
  await actAs(page, 'owner', '/');
  await menu(page, 'Grades');
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('en 31');
  await expect(page.getByRole('row', { name: /^EN31 Alloy steel/ })).toContainText('535A99');
  await snap(page, '01-grades-list');
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('');

  await step(page, 'The Owner adds grade DEMO 2344: tool steel, DIN 1.2344, also written DEMO SKD-61');
  await page.getByRole('button', { name: 'Add a grade' }).click();
  await fill(page, { code: 'DEMO 2344', materialCode: 'TOOL', din: '1.2344', aliases: 'DEMO SKD-61', description: 'DEMO Hot work steel of another mill' });
  await snap(page, '02-grade-new');
  await beat(page);
  await page.getByRole('button', { name: 'Save grade' }).click();
  await expect(page.getByRole('heading', { name: 'DEMO 2344' })).toBeVisible();
  const gradeUrl = new URL(page.url()).pathname;

  await step(page, 'Saved: both spellings find the grade; H13 has the same DIN number');
  await expect(page.locator('ul.spellings')).toContainText('DEMO SKD-61');
  await expect(page.getByRole('button', { name: 'Propose H13 as equivalent' })).toBeVisible();
  await snap(page, '03-grade-view');

  await step(page, 'A spelling that belongs to another grade is refused: “h-13” is already H13');
  await page.locator('[name="alias"]').fill('h-13');
  await page.getByRole('button', { name: 'Add spelling' }).click();
  await expect(page.getByText('“h-13” is a spelling of H13: a spelling belongs to one grade only (P03).')).toBeVisible();
  await snap(page, '04-alias-refused');

  await step(page, 'Sales opens DEMO 2344 and proposes H13 as its equivalent (same DIN number 1.2344)');
  await actAs(page, 'sales', gradeUrl);
  await expect(page.getByRole('button', { name: 'Add spelling' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Propose H13 as equivalent' }).click();
  await expect(page.getByText('Proposed: an Owner approves it before it is used (P04).')).toBeVisible();
  await expect(page.getByRole('row', { name: /^H13/ })).toContainText('Waiting for an Owner');

  await step(page, 'The Owner sees it waiting on Approvals and approves it (on exactly what was on screen)');
  await actAs(page, 'owner', '/approvals');
  const card = page.locator('.card', { hasText: 'Equivalent grades (1)' });
  await expect(card).toContainText('H13 (1.2344) = DEMO 2344 (1.2344)');
  await snap(page, '05-approvals-equivalent');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved: H13 = DEMO 2344.')).toBeVisible();

  await step(page, 'Approved: the grade list shows H13 and DEMO 2344 as equivalent grades');
  await menu(page, 'Grades');
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('1.2344');
  await expect(page.getByRole('row', { name: /^H13 Tool steel/ })).toContainText('DEMO 2344');
  await snap(page, '06-grades-equivalent');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-1-grade-alias-equivalent', OUT_2B2);
});

test('P02 / P06 / P08 / P13 — Sales adds a ring, a square pipe, a plate and a block and watches the weight while typing; impossible sizes are explained; the reorder level is in the shape’s unit', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens Products: EN31 Round Ø50 weighs 15.413 kg per metre');
  await actAs(page, 'sales', '/');
  await menu(page, 'Products');
  await expect(page.getByRole('row', { name: /EN31 Round Ø50/ })).toContainText('15.413 kg per metre');
  await snap(page, '07-products-list');

  await step(page, 'A ring of EN31, typed “en-31”: OD 200, ID 220 — the screen says ID must be smaller than OD');
  await page.getByRole('button', { name: 'Add a product' }).click();
  await fill(page, { grade: 'en-31', shapeCode: 'RING' });
  await expect(page.getByText('EN31 — Alloy steel, 7.85 g/cm³')).toBeVisible();
  await fill(page, { 'dims.od': '200', 'dims.id': '220', 'dims.height': '50' });
  await expect(weight(page)).toContainText('The inner diameter ID must be smaller than the outer diameter OD.');
  await snap(page, '08-ring-impossible');

  await step(page, 'ID 100: the weight shows at once — 9.248 kg per piece, with the working');
  await fill(page, { 'dims.id': '100' });
  await expect(weight(page)).toContainText('9.248 kg per piece');
  await expect(weight(page)).toContainText('π/4 × (200² − 100²) × 50 × 7.85 ÷ 1,000,000 = 9.248 kg');
  await fill(page, { hsnId: 'text:7228' });
  await snap(page, '09-ring-weight');
  await beat(page);
  await step(page, 'Saved: product EN31 Ring OD 200 × ID 100 × H 50, 9.248 kg per piece — no approval needed');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: /^P-\d{5} EN31 Ring OD 200 × ID 100 × H 50$/ })).toBeVisible();
  await expect(page.locator('dl.facts')).toContainText('9.248 kg per piece');

  await step(page, 'A square pipe of EN8, 50 × wall 30: refused in plain words (the wall must be under half the side)');
  await menu(page, 'Products');
  await page.getByRole('button', { name: 'Add a product' }).click();
  await fill(page, { grade: 'EN8', shapeCode: 'SQUARE_PIPE', 'dims.side': '50', 'dims.wall': '30' });
  await expect(weight(page)).toContainText('The wall thickness t must be less than half the side S.');

  await step(page, 'Wall 3: 4.427 kg per metre; mill lengths 6000 (the default) and 3000');
  await fill(page, { 'dims.wall': '3' });
  await expect(weight(page)).toContainText('4.427 kg per metre');
  await fill(page, { 'millLengths.0': '6000', hsnId: 'text:7228' });
  await page.getByRole('button', { name: 'Add another mill length' }).click();
  await fill(page, { 'millLengths.1': '3000' });
  await weight(page).evaluate((e) => e.scrollIntoView({ block: 'center' })); // the weight in view, for the picture strip
  await snap(page, '10-square-pipe');
  await beat(page);
  await step(page, 'Saved: EN8 Square pipe 50 × 3 wall, mill lengths 6000 and 3000 mm');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: /EN8 Square pipe 50 × 3 wall$/ })).toBeVisible();
  await expect(page.locator('dl.facts')).toContainText('6000, 3000 mm (the first is the default)');

  await step(page, 'An H13 plate 25 thick: a piece of 1000 × 2000 weighs 392.500 kg; Nesting ticked; reorder level in kg');
  await menu(page, 'Products');
  await page.getByRole('button', { name: 'Add a product' }).click();
  await fill(page, { grade: 'H13', shapeCode: 'PLATE', 'dims.thickness': '25', 'piece.width': '1000', 'piece.length': '2000' });
  await expect(weight(page)).toContainText('392.500 kg per piece');
  await page.getByLabel('Nesting: cut from a saved nest (CT12)').check();
  await expect(page.getByLabel('Reorder level (kg)')).toBeVisible();
  await fill(page, { hsnId: 'text:7225', reorderLevel: '1000' });
  await weight(page).evaluate((e) => e.scrollIntoView({ block: 'center' })); // the weight in view, for the picture strip
  await snap(page, '11-plate');
  await beat(page);
  await step(page, 'Saved: H13 Plate 25 thick with Nesting; each plate’s own size and weight are recorded in stock');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: /H13 Plate 25 thick$/ })).toBeVisible();
  await expect(page.locator('.view-head')).toContainText('Nesting');
  await expect(page.locator('dl.facts')).toContainText('1000 kg');

  await step(page, 'A P20 block 300 × 150: 353.250 kg per metre; a piece of 100 mm weighs 35.325 kg (each block’s length is recorded per piece)');
  await menu(page, 'Products');
  await page.getByRole('button', { name: 'Add a product' }).click();
  await fill(page, { grade: 'P20', shapeCode: 'BLOCK', 'dims.width': '300', 'dims.thickness': '150', 'piece.length': '100' });
  await expect(weight(page)).toContainText('353.250 kg per metre');
  await expect(weight(page)).toContainText('A piece of 100 mm: 35.325 kg');
  await expect(page.getByLabel('Reorder level (mm)')).toBeVisible();
  await fill(page, { hsnId: 'text:7224', sellUnit: 'pcs', reorderLevel: '2000' });
  await weight(page).evaluate((e) => e.scrollIntoView({ block: 'center' })); // the weight in view, for the picture strip
  await snap(page, '12-block');
  await beat(page);
  await step(page, 'Saved: P20 Block 300 × 150, sold by the piece, reorder level 2000 mm');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: /P20 Block 300 × 150$/ })).toBeVisible();
  await expect(page.locator('dl.facts')).toContainText('2000 mm');

  await step(page, 'The list now has the four new products — the Owners get an alert for each (P11)');
  await menu(page, 'Products');
  await expect(page.getByRole('row', { name: /H13 Plate 25 thick/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /P20 Block 300 × 150/ })).toContainText('353.250 kg per metre');
  await snap(page, '13-products-four-new');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-2-four-shapes-weight', OUT_2B2);
});

test('P02 / P04 — The same product typed with another spelling of its grade (535A99, Ø50.00) is refused, naming the product', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales adds a round bar of “535A99” (another spelling of EN31), Ø50.00');
  await actAs(page, 'sales', '/products/new');
  await fill(page, { grade: '535A99', shapeCode: 'ROUND', 'dims.dia': '50.00', 'millLengths.0': '5500', hsnId: 'text:7228' });
  await expect(page.getByText('EN31 — Alloy steel, 7.85 g/cm³')).toBeVisible();
  await expect(weight(page)).toContainText('15.413 kg per metre');
  await snap(page, '14-duplicate-typed');
  await beat(page);

  await step(page, 'Refused: it is EN31 Round Ø50, already in the ERP — nothing is saved twice (P02)');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByText(/This product already exists: P-\d{5} EN31 Round Ø50 \(the same grade, shape and size — P02\)\./).first()).toBeVisible();
  await snap(page, '15-duplicate-refused');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-3-duplicate-alias-refused', OUT_2B2);
});

test('P14 — Linking a product to a Tally stock item with another HSN is refused; the matching one links and the Owners are told', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens EN31 Hex AF 20 (HSN 7228): not linked to Tally yet');
  await actAs(page, 'sales', '/');
  await menu(page, 'Products');
  await page.getByRole('searchbox', { name: 'Search products' }).fill('hex');
  await page.getByRole('row', { name: /EN31 Hex AF 20/ }).click();
  await expect(page.locator('.view-head')).toContainText('Not linked to Tally');
  await expect(page.locator('dl.facts')).toContainText('2.719 kg per metre');
  await snap(page, '16-hex-not-linked');

  await step(page, 'Sales picks the stock item “DEMO Tool Steel Blocks 7224” (HSN 7224) and saves: refused');
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await fill(page, { stockItemId: 'text:DEMO Tool Steel Blocks 7224' });
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByText('The Tally stock item “DEMO Tool Steel Blocks 7224” has HSN 7224; this product has HSN 7228. Link a stock item with the same HSN (P14).').first()).toBeVisible();
  await snap(page, '17-link-refused');

  await step(page, 'Sales picks “DEMO Alloy Steel Bars 7228” (HSN 7228, kg): linked');
  await fill(page, { stockItemId: 'text:DEMO Alloy Steel Bars 7228' });
  await beat(page);
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.locator('dl.facts')).toContainText('DEMO Alloy Steel Bars 7228');
  await expect(page.locator('.view-head')).not.toContainText('Not linked to Tally');

  await step(page, 'The Owner sees the change on Alerts: who changed which product, and what');
  await actAs(page, 'owner', '/alerts');
  await expect(page.getByText(/EN31 Hex AF 20 changed by DEMO Sales: Tally stock item/)).toBeVisible();
  await snap(page, '18-alert-changed');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-4-tally-link-wrong-hsn', OUT_2B2);
});

test('C16 / P02 / P06 — The Accounts head imports products from the template: problem rows are explained, the good rows go in, the red rows download', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The Accounts head opens Import products; the blank template comes from this screen');
  await actAs(page, 'head', '/');
  await menu(page, 'Import products');
  await expect(page.getByRole('link', { name: 'Download blank template' })).toBeVisible();
  expect((await page.request.get('/imports/products/template.xlsx')).status()).toBe(200);
  const headers = ['Grade', 'Shape', 'Diameter D (mm)', 'Thickness T (mm)', 'Outer diameter OD (mm)', 'Inner diameter ID (mm)', 'Height H (mm)', 'Wall thickness t (mm)', 'HSN code', 'Mill lengths mm (first = default)', 'Tally stock item'];
  const file = await xlsx('Products', headers, [
    { Grade: 'D2', Shape: 'Round bar', 'Diameter D (mm)': '80', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000; 3000', 'Tally stock item': 'DEMO Alloy Steel Bars 7228' },
    { Grade: 'D2', Shape: 'Ring', 'Outer diameter OD (mm)': '150', 'Inner diameter ID (mm)': '160', 'Height H (mm)': '40', 'HSN code': '7224' },
    { Grade: 'EN-31', Shape: 'Round', 'Diameter D (mm)': '50', 'HSN code': '7228', 'Mill lengths mm (first = default)': '5500' },
    { Grade: 'D2', Shape: 'Round bar', 'Diameter D (mm)': '80.00', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
    { Grade: 'H13', Shape: 'Circle (disc)', 'Diameter D (mm)': '300', 'Thickness T (mm)': '25', 'HSN code': '7224', 'Tally stock item': 'DEMO Alloy Steel Bars 7228' },
    { Grade: 'DEMO XYZ', Shape: 'Round bar', 'Diameter D (mm)': '60', 'HSN code': '7228', 'Mill lengths mm (first = default)': '6000' },
    { Grade: 'H13', Shape: 'Circle (disc)', 'Diameter D (mm)': '300', 'Thickness T (mm)': '25', 'HSN code': '7224', 'Tally stock item': 'DEMO Tool Steel Blocks 7224' },
  ]);
  await step(page, 'Chooses the filled file and checks it: 2 ready, 4 with a problem, 1 already in the ERP');
  await page.getByLabel('File to import').setInputFiles({ name: 'DEMO-products.xlsx', mimeType: XLSX, buffer: file });
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('2 ready')).toBeVisible();
  await expect(page.getByText('4 with a problem')).toBeVisible();
  await expect(page.getByText('1 already exist')).toBeVisible();
  await page.getByLabel('Show only the rows with a problem').check();
  await expect(page.getByText('The inner diameter ID must be smaller than the outer diameter OD.')).toBeVisible();
  await expect(page.getByText(/Same product as row 2/)).toBeVisible();
  await expect(page.getByText(/has HSN 7228; this product has HSN 7224/)).toBeVisible();
  await expect(page.getByText(/There is no grade “DEMO XYZ” in the ERP/)).toBeVisible();
  await page.getByText(/Same product as row 2/).scrollIntoViewIfNeeded();
  await snap(page, '19-import-check');

  await step(page, 'Downloads the red rows to fix them in Excel, then imports the 2 good rows');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download problem rows' }).click();
  expect((await download).suggestedFilename()).toMatch(/problem-rows\.xlsx$/);
  await page.getByRole('button', { name: 'Import 2 good rows' }).click();
  await expect(page.getByText(/^Imported 2 rows as import #\d+\./)).toBeVisible();
  await page.getByText(/^Imported 2 rows as import #\d+\./).scrollIntoViewIfNeeded();
  await snap(page, '20-import-done');

  await step(page, 'The two new products are in the list, with their weight and Tally stock item');
  await menu(page, 'Products');
  await page.getByRole('searchbox', { name: 'Search products' }).fill('D2');
  await expect(page.getByRole('row', { name: /D2 Round Ø80/ })).toContainText('DEMO Alloy Steel Bars 7228');
  await page.getByRole('searchbox', { name: 'Search products' }).fill('H13');
  await expect(page.getByRole('row', { name: /H13 Circle Ø300 × 25/ })).toContainText('13.872 kg per piece');
  await snap(page, '21-imported-products');
  await beat(page, 1200);
  await saveGif(page, testInfo, 'flow-5-import-products', OUT_2B2);
});

test('Buttons — grades and products: change, deactivate and make active, remove a spelling, reject and withdraw an equivalent, materials, minimum usable length, exports, imports of grades', async ({ page }) => {
  // A grade: change details, remove a spelling, deactivate and make active again (Owner).
  await actAs(page, 'owner', '/grades');
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('EN8');
  await page.getByRole('row', { name: /^EN8 Carbon steel/ }).click();
  await page.getByRole('button', { name: 'Change details' }).click();
  await fill(page, { description: 'DEMO Medium carbon steel, bright bars' });
  await page.getByRole('button', { name: 'Save grade' }).click();
  await expect(page.getByText('Grade saved.')).toBeVisible();
  await page.locator('ul.spellings li', { hasText: '080M40' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('Spelling “080M40” removed.')).toBeVisible();
  await page.locator('[name="alias"]').fill('DEMO C40');
  await page.getByRole('button', { name: 'Add spelling' }).click();
  await expect(page.getByText('Spelling “DEMO C40” added.')).toBeVisible();
  await expect(page.locator('ul.spellings')).toContainText('DEMO C40');
  await withReason(page, 'Deactivate', 'DEMO not stocked any more');
  await expect(page.getByText('Grade deactivated: no new product can use it.')).toBeVisible();
  await page.getByRole('button', { name: 'Make active', exact: true }).click();
  await expect(page.getByText('Grade active again.')).toBeVisible();

  // Equivalents: Sales proposes a chosen pair; the Owner rejects it; an approved one is withdrawn with a reason.
  await actAs(page, 'sales', '/grades');
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('D2');
  await page.getByRole('row', { name: /^D2 Tool steel/ }).click();
  await fill(page, { other: 'h-13', otherNote: 'DEMO try' });
  await page.getByRole('button', { name: 'Propose', exact: true }).click();
  await expect(page.getByText('Proposed: an Owner approves it before it is used (P04).')).toBeVisible();
  const d2 = new URL(page.url()).pathname;
  await actAs(page, 'owner', d2);
  await withReason(page, 'Reject', 'DEMO not equivalent');
  await expect(page.getByText('Rejected: D2 = H13.')).toBeVisible();
  // Another proposal, approved on the grade page; and one rejected on the Approvals screen.
  await actAs(page, 'sales', d2);
  await fill(page, { other: 'EN8' });
  await page.getByRole('button', { name: 'Propose', exact: true }).click();
  // Saving clears the form: wait for it before typing the next grade, or the clearing wipes it.
  await expect(page.getByRole('row', { name: /^EN8/ })).toContainText('Waiting for an Owner');
  await fill(page, { other: 'SS 304' });
  await page.getByRole('button', { name: 'Propose', exact: true }).click();
  await expect(page.getByRole('row', { name: /^SS 304/ })).toContainText('Waiting for an Owner');
  await actAs(page, 'owner', d2);
  await page.getByRole('row', { name: /^EN8/ }).getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved: D2 = EN8.')).toBeVisible();
  await page.goto('/approvals');
  const waiting = page.locator('.card', { hasText: 'Equivalent grades (1)' });
  await waiting.getByRole('button', { name: 'Reject', exact: true }).click();
  // The reason box is a Radix popover: it floats over the page instead of sitting inside the card.
  await page.getByRole('textbox', { name: 'Reason: Reject' }).fill('DEMO different material');
  await page.locator('.reason-box').getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(page.getByText(/^Rejected: (D2 = SS 304|SS 304 = D2)\.$/)).toBeVisible();
  // A new grade started and then cancelled saves nothing.
  await page.goto('/grades/new');
  await fill(page, { code: 'DEMO NOT SAVED' });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search grades' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('DEMO NOT SAVED');
  await expect(page.getByText('Nothing matches the search.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search grades' }).fill('P20');
  await page.getByRole('row', { name: /^P20 Tool steel/ }).click();
  await withReason(page, 'Withdraw', 'DEMO certificate was wrong');
  await expect(page.getByText('Withdrawn: P20 = DEMO 2311.')).toBeVisible();

  // Exports of both lists.
  expect((await page.request.get('/grades/export.xlsx')).status()).toBe(200);
  expect((await page.request.get('/products/export.xlsx?shape=ROUND')).status()).toBe(200);

  // Shapes & materials: a minimum usable length and a new material (Owner).
  await page.locator('nav.menu').getByRole('button', { name: 'Shapes & materials', exact: true }).click();
  // RM02: a plate's minimum usable size is a width × a length (owner, 28 Oct 2026).
  await page.getByLabel('Minimum usable width of Plate (mm)').fill('150');
  await page.getByLabel('Minimum usable length of Plate (mm)').fill('200');
  await page.getByRole('row', { name: /^Plate/ }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Plate: minimum usable size 150 × 200 mm.')).toBeVisible();
  await page.getByLabel('Minimum usable length of Round bar (mm)').fill('120');
  await page.getByRole('row', { name: /^Round bar/ }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Round bar: minimum usable length 120 mm.')).toBeVisible();
  await fill(page, { name: 'DEMO Titanium', density: '4.51' });
  await page.getByRole('button', { name: 'Add material' }).click();
  await expect(page.getByText('Material “DEMO Titanium” added.')).toBeVisible();
  await expect(page.getByRole('row', { name: /DEMO Titanium 4\.51/ })).toBeVisible();

  // A product: change (remove a mill length), deactivate with a reason, make active again.
  await page.goto('/products');
  await page.getByRole('searchbox', { name: 'Search products' }).fill('flat');
  await page.getByRole('row', { name: /P20 Flat 100 × 50/ }).click();
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await fill(page, { reorderLevel: '' }); // it had 20000 mm: an empty reorder level removes it (Codex P2)
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.locator('dl.facts')).toContainText('2200 mm (the first is the default)');
  await expect(page.locator('dl.facts')).toContainText(/Reorder level\s*None/);
  await withReason(page, 'Deactivate', 'DEMO not stocked');
  await expect(page.getByText('Product deactivated: it is hidden from every new document (P12).')).toBeVisible();
  await page.getByRole('button', { name: 'Make active', exact: true }).click();
  await expect(page.getByText('Product active again.')).toBeVisible();
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('dl.facts')).toBeVisible();

  // The products list's import button opens Import products.
  await page.goto('/products');
  await page.getByRole('main').getByRole('button', { name: 'Import products' }).click();
  await expect(page.getByRole('heading', { name: 'Import products' }).first()).toBeVisible();

  // Import grades (Owner only): the list's button opens it; a file with a problem row.
  await page.goto('/grades');
  await page.getByRole('main').getByRole('button', { name: 'Import grades' }).click();
  const file = await xlsx('Grades', ['Grade code', 'Material', 'DIN number', 'Other spellings (aliases)'], [
    { 'Grade code': 'DEMO OHNS', Material: 'Tool steel', 'DIN number': '1.2510', 'Other spellings (aliases)': 'DEMO O1' },
    { 'Grade code': 'DEMO-OHNS', Material: 'Tool steel' },
  ]);
  await page.getByLabel('File to import').setInputFiles({ name: 'DEMO-grades.xlsx', mimeType: XLSX, buffer: file });
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('Same grade as row 2 (DEMO OHNS).')).toBeVisible();
  await page.getByRole('button', { name: 'Import 1 good row' }).click();
  await expect(page.getByText(/^Imported 1 row as import #\d+\./)).toBeVisible();
  // The Accounts head may import products but not grades: no menu entry, and the server refuses.
  await actAs(page, 'head', '/');
  await expect(page.locator('nav.menu').getByRole('button', { name: 'Import grades', exact: true })).toHaveCount(0);
  expect((await page.request.get('/imports/grades/template.xlsx', { headers: { origin: ORIGIN } })).status()).toBe(403);
});
