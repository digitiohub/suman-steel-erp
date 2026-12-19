// Phase 4a1 — enquiries, quotations, follow-ups and the sales settings in a real browser on the demo data.
//   npm run e2e          runs these with the other flows (also in CI)
//   npm run e2e:record   also writes the GIFs, MP4s, picture strips and screenshots to docs/screens/phase4a1/

import { expect, test, type Page } from '@playwright/test';
import { actAs, beat, OUT_4A1, saveGif, shot, startRecording, step } from './support.js';

/** From the top of the page, so the bar at the top does not cover the middle of a long screen. */
const snap = async (page: Page, name: string) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, name, OUT_4A1);
};
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).first().click();

/** One line of the grid. The grade is taken once the server knows its spelling. */
async function line(page: Page, n: number, grade: string, shape: string, dims: Record<string, string>, quantity: string, rate: string): Promise<void> {
  await field(page, `lines.${n}.grade`).fill(grade);
  await field(page, `lines.${n}.shape`).selectOption(shape);
  for (const [k, v] of Object.entries(dims)) await field(page, `lines.${n}.${k}`).fill(v);
  await field(page, `lines.${n}.quantity`).fill(quantity);
  await field(page, `lines.${n}.rate`).fill(rate);
}
/** A prospect's quotation, prepared and sent, made through the screens' own requests: the start of a flow about what comes next. */
async function sentQuotation(page: Page, name: string, rate: string): Promise<number> {
  const call = async (path: string, data: unknown) => {
    const r = await page.request.post(path, { data, headers: { origin: `http://localhost:${process.env.E2E_WEB_PORT ?? 5180}` } });
    expect(r.ok(), `${path}: ${await r.text()}`).toBe(true);
    return (await r.json()) as { id: number };
  };
  const c = (await (await page.request.get('/quotations/choices')).json()) as { today: string; validUntil: string; me: number };
  const grade = ((await (await page.request.get('/grades/choices?q=EN31')).json()) as { grades: { id: number }[] }).grades[0]!.id;
  const prospect = await call('/prospects', { name, city: 'Pune', stateCode: '27', phone: '9000000031' });
  const q = await call('/quotations', { prospectId: prospect.id, quoteDate: c.today, validUntil: c.validUntil, salespersonId: c.me, lines: [{ gradeId: grade, shapeCode: 'ROUND', dims: { dia: '50', length: '1000' }, unit: 'pcs', quantity: '2', rate, rateBasis: 'per_kg' }] });
  await call(`/quotations/${q.id}/prepare`, {});
  await call(`/quotations/${q.id}/send`, { via: 'whatsapp', to: 'DEMO Purchase desk' });
  return q.id;
}

test.describe.configure({ mode: 'serial' });

test('E01 / E02 — A phone enquiry from someone who is not a customer yet is recorded with its source', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales opens Enquiries and adds one: who asked, where it came from, and what they want');
  await actAs(page, 'sales', '/enquiries');
  await press(page, 'New enquiry');
  await page.getByLabel('Prospect (not a customer yet)').check();
  await page.getByRole('searchbox', { name: 'Prospect' }).fill('DEMO Lakshmi Press Tools');
  await press(page, 'Add a new prospect');
  await field(page, 'prospect.city').fill('Pune');
  await field(page, 'prospect.stateCode').selectOption('27');
  await press(page, 'Save the prospect');
  await expect(page.locator('.picked')).toContainText('DEMO Lakshmi Press Tools');
  await field(page, 'sourceId').selectOption({ label: 'Phone' });
  await field(page, 'items').fill('P20 98 x 48 x 200, 10 pcs, ground. Also 98 x 60 x 200, 4 pcs.');
  await press(page, 'Save the enquiry');
  await expect(page.getByRole('heading', { level: 2, name: /Enquiry \d+ — DEMO Lakshmi Press Tools/ })).toBeVisible();
  await snap(page, '00-enquiry');
  await saveGif(page, testInfo, 'flow-1-enquiry', OUT_4A1);
});

test('E04 / E06 / E15 — The enquiry becomes a quotation with grinding and cutting, gets its number and its PDF', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/enquiries');
  await page.getByRole('row', { name: /DEMO Lakshmi Press Tools/ }).first().click();
  await step(page, 'From the enquiry, a quotation: grade, shape, finish size in mm, pieces and the rate per kg');
  await press(page, 'Make a quotation');
  await expect(page.locator('.picked')).toContainText('DEMO Lakshmi Press Tools');
  await line(page, 1, 'P20', 'FLAT', { width: '98', thickness: '48', length: '200' }, '10', '420');
  await field(page, 'lines.1.rate').press('Enter');
  await line(page, 2, 'P20', 'FLAT', { width: '98', thickness: '60', length: '200' }, '4', '420');
  await expect(page.getByText('Same size · 2 thicknesses').first()).toBeVisible();

  await step(page, 'One grinding process for all lines, and 5 cuts at ₹20 on the second line: the ERP works out rough size, kg and GST');
  await page.getByLabel('Bulk process').selectOption({ label: 'DEMO Surface grinding (₹ per sq inch, top and bottom)' });
  await press(page, 'Set M&G');
  await page.getByLabel('Tick line 2').check();
  await page.getByLabel('Bulk cutting rate').fill('20');
  await page.getByLabel('Bulk cuts').fill('5');
  await press(page, 'Add cutting charge');
  // 98 + 4, 48 + 4, 200 + 5 mm rough: the kg of the rough size; grinding on the finish size, top and bottom, in sq inches.
  await expect(page.getByText('Cut to Flat 102 × 52 × 205 long').first()).toBeVisible();
  const totals = page.getByLabel('Totals');
  await expect(totals).toContainText('₹100');
  await expect(totals).toContainText('CGST + SGST');
  await beat(page, 1200);
  await snap(page, '01-form');

  await step(page, 'Save and prepare: the quotation takes the next number of the year');
  await press(page, 'Save and prepare (gives the number)');
  await expect(page.getByRole('heading', { level: 2, name: /QT\/\d\d-\d\d\/\d{4} — DEMO Lakshmi Press Tools/ })).toBeVisible();
  await snap(page, '02-prepared');

  await step(page, 'The PDF shows material, grinding and cutting separately, GST, terms and the bank: Sales sends it from their own phone');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
  await press(page, 'Mark as sent');
  await field(page, 'to').fill('DEMO Lakshmi, purchase');
  await press(page, 'It is sent');
  await expect(page.locator('.view-head').getByText('Sent', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /^Enquiry \d+$/ }).click();
  await expect(page.locator('.view-head').getByText('Quoted', { exact: true })).toBeVisible();
  await snap(page, '03-enquiry-quoted');
  await saveGif(page, testInfo, 'flow-1b-quotation', OUT_4A1);
});

test('E12 — A quotation with a low margin is still sent; the Owner gets an alert and sees the margin, Sales does not', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'Sales sends a quotation at a low rate. Nothing stops it, and no margin is shown to Sales');
  await actAs(page, 'sales', '/');
  const id = await sentQuotation(page, 'DEMO Vijay Tool Room', '60');
  await page.goto(`/quotations/${id}`);
  await expect(page.getByRole('heading', { level: 2, name: /DEMO Vijay Tool Room/ })).toBeVisible();
  await expect(page.locator('.view')).not.toContainText(/margin/i);
  await beat(page, 1000);

  await step(page, 'The Owner sees “Low-margin quotations” on Home');
  await actAs(page, 'owner', '/');
  await page.getByRole('navigation', { name: 'What is waiting' }).getByRole('link', { name: /Low-margin quotations/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  await snap(page, '04-low-margin-alert');

  await step(page, 'The alert opens the quotation; only an Owner sees the cost and the margin of each line');
  await page.getByRole('row', { name: /DEMO Vijay Tool Room/ }).getByRole('link', { name: 'Open the quotation' }).click();
  await expect(page.getByText(/Margin -?[\d.]+ %: low|No margin known/).first()).toBeVisible();
  await snap(page, '05-owner-margin');
  await saveGif(page, testInfo, 'flow-2-low-margin', OUT_4A1);
});

test('E07 — A sent quotation changes only by a revision: the number stays, R1 is added, the first version is kept', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/');
  const id = await sentQuotation(page, 'DEMO Prakash Forge', '140');
  await step(page, 'The customer wants a better rate. A sent quotation has no Change button: Sales makes a revision and says why');
  await page.goto(`/quotations/${id}`);
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0);
  await press(page, 'Make a revision');
  await page.getByPlaceholder('Why does it change?').fill('DEMO the customer asked for a better rate');
  await press(page, /^(Confirm|Yes|Save|Make a revision)/);

  await step(page, 'The new rate; the customer cannot be changed');
  await expect(page.getByRole('heading', { level: 1, name: 'Change the quotation' })).toBeVisible();
  await field(page, 'lines.1.rate').fill('134');
  await press(page, 'Save the changes');

  await step(page, 'The number is the same with -R1, and the first version can still be opened and downloaded');
  await expect(page.getByRole('heading', { level: 2, name: /QT\/\d\d-\d\d\/\d{4}-R1/ })).toBeVisible();
  await press(page, 'Show');
  await expect(page.locator('.revision-view')).toContainText('₹140');
  await snap(page, '06-revision');
  await saveGif(page, testInfo, 'flow-3-revision', OUT_4A1);
});

test('E08 / E09 — A call is logged with a follow-up, the follow-up is done, and the quotation is lost with the competitor’s rate', async ({ page }, testInfo) => {
  await startRecording(page);
  await actAs(page, 'sales', '/');
  const id = await sentQuotation(page, 'DEMO Anand Dies', '150');
  await step(page, 'After a phone call Sales presses Log call, writes what was said and when to call again');
  await page.goto(`/quotations/${id}`);
  await press(page, 'Log call');
  await field(page, 'activityNote').fill('DEMO will decide today, call back');
  const today = ((await (await page.request.get('/quotations/choices')).json()) as { today: string }).today;
  await field(page, 'followUpOn').fill(today);
  await press(page, 'Save the call');
  await expect(page.getByText('DEMO will decide today, call back')).toBeVisible();

  await step(page, 'My follow-ups shows who to call today; Done when the call is made');
  await page.goto('/follow-ups');
  const row = page.getByRole('row', { name: /DEMO Anand Dies/ });
  await expect(row).toBeVisible();
  await snap(page, '07-follow-ups');
  await row.getByRole('button', { name: 'Done' }).click();
  await expect(row).toHaveCount(0);

  await step(page, 'The order went elsewhere: the reason and the competitor’s rate are kept for the reports');
  await page.goto(`/quotations/${id}`);
  await press(page, 'Mark as lost');
  await field(page, 'lostReasonId').selectOption({ label: 'Price' });
  await field(page, 'competitorRate').fill('138');
  await press(page, 'Yes, it is lost');
  await expect(page.locator('.view-head')).toContainText('competitor at ₹138');
  await saveGif(page, testInfo, 'flow-4-follow-up-and-lost', OUT_4A1);
});

test('E05 / E11 / QM-FACE — An Owner sets the allowance and the face rule; Sales can read the settings, not change them', async ({ page }, testInfo) => {
  await startRecording(page);
  await step(page, 'The Owner opens Sales settings: validity, margin limit, rough-size allowance, terms and the grinding processes');
  await actAs(page, 'owner', '/sales-settings');
  await field(page, 'allowLengthMm').fill('6');
  await press(page, 'Save the settings');
  await expect(page.getByText('Saved. New quotations start with these.')).toBeVisible();

  await step(page, 'Blanchard grinding has no face rule yet, so a quotation with it cannot be sent. The Owner chooses: top only');
  const row = page.getByRole('row', { name: /DEMO Blanchard grinding/ });
  await expect(row).toContainText('Face rule not set');
  await snap(page, '08-settings');
  await row.getByRole('button', { name: 'Change' }).click();
  await field(page, 'processFaces').selectOption('top');
  await press(page, 'Save the process');
  await expect(row).toContainText('Top only');
  await saveGif(page, testInfo, 'flow-5-sales-settings', OUT_4A1);

  await actAs(page, 'sales', '/sales-settings');
  await expect(field(page, 'allowLengthMm')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save the settings' })).toHaveCount(0);
  // The next flows of the other files start from the demo settings.
  await actAs(page, 'owner', '/sales-settings');
  await field(page, 'allowLengthMm').fill('5');
  await press(page, 'Save the settings');
});
