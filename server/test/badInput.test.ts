// Every input the database could not hold is refused in plain words before it reaches the database,
// never a "Something went wrong" 500 (review of 24 Oct 2026): a NUL character, the year 0000,
// an id the database cannot hold, a transporter id that is not a number, a list sent as text.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { customerBody, gstin, plant, vendorBody } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let cookie: string;

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  cookie = await t.login(owner);
});
afterAll(() => t.close());

const send = (method: 'POST' | 'PUT' | 'GET', url: string, payload?: unknown) => t.request({ method, url, cookie, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });

describe('Input — what the database cannot hold is refused in plain words, never a 500', () => {
  it('Input — a NUL character in any text is refused, in a form or in a Tally file', async () => {
    const form = await send('POST', '/customers', customerBody('DEMO Nul\u0000 Dies', gstin('27', 'AAACN7001N')));
    expect(form.statusCode).toBe(400);
    expect(form.json().error).toMatch(/hidden control character/);
    const query = await send('GET', '/customers?q=DEMO%00');
    expect(query.statusCode).toBe(400);
    // In a file the NUL is dropped while reading, so the row is checked like any other.
    const xml = `<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
 <TALLYMESSAGE><LEDGER NAME="DEMO Nul\u0000 Mills"><PARENT>Sundry Creditors</PARENT><PARTYGSTIN>${gstin('27', 'AAACN7002N')}</PARTYGSTIN></LEDGER></TALLYMESSAGE>
</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const fileBase64 = Buffer.from(xml, 'utf8').toString('base64');
    const mapping = (await send('POST', '/imports/vendors/read', { fileName: 'nul.xml', fileBase64 })).json().mapping;
    const check = await send('POST', '/imports/vendors/check', { fileName: 'nul.xml', fileBase64, mapping: { ...mapping, types: { value: 'supplier' }, city: { value: 'Pune' } } });
    expect(check.statusCode).toBe(200);
    expect(check.json().rows[0].label).toBe('DEMO Nul Mills');
  });

  it('Input — a date before 1900 (the database has no year 0000) is refused at the form: insurance, permit, contract dates', async () => {
    const res = await send('POST', '/vendors', vendorBody('DEMO Year Zero Roadways', gstin('27', 'AAACN7003N'), ['transporter'], { insuranceValidTo: '0000-01-01', permitValidTo: '0000-01-01' }));
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().fields).sort()).toEqual(['insuranceValidTo', 'permitValidTo']);
    const ok = await send('POST', '/vendors', vendorBody('DEMO Year Roadways', gstin('27', 'AAACN7004N'), ['transporter']));
    expect(ok.statusCode).toBe(201);
    const id = ok.json().id;
    const contract = { fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.50', effectiveFrom: '0000-01-01' };
    const bad = await send('POST', `/vendors/${id}/freight-contracts`, contract);
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().fields)).toEqual(['effectiveFrom']);
    const good = await send('POST', `/vendors/${id}/freight-contracts`, { ...contract, effectiveFrom: '2026-04-01' });
    expect(good.statusCode).toBe(201);
    const badPut = await send('PUT', `/freight-contracts/${good.json().id}`, { ...contract, effectiveFrom: '2026-04-01', effectiveTo: '0000-12-31' });
    expect(badPut.statusCode).toBe(400);
    expect(Object.keys(badPut.json().fields)).toEqual(['effectiveTo']);
  });

  it('C17 — A preferred transporter that is not a whole number is refused like any wrong transporter (add and edit)', async () => {
    for (const wrong of ['abc', 1.5, -3, 1e20]) {
      const res = await send('POST', '/customers', customerBody('DEMO Picky Dies', gstin('27', 'AAACN7005N'), [plant('DEMO Picky Dies')], { preferredTransporterId: wrong }));
      expect(res.statusCode, String(wrong)).toBe(400);
      expect(res.json().fields.preferredTransporterId).toBe('Choose an active transporter.');
    }
    const made = await send('POST', '/customers', customerBody('DEMO Picky Dies', gstin('27', 'AAACN7005N'), [plant('DEMO Picky Dies')]));
    expect(made.statusCode).toBe(201);
    const edit = await send('PUT', `/customers/${made.json().id}`, { legalName: 'DEMO Picky Dies', preferredTransporterId: 'abc' });
    expect(edit.statusCode).toBe(400);
    expect(edit.json().fields.preferredTransporterId).toBe('Choose an active transporter.');
  });

  it('Input — an id or a page beyond what the database can hold is refused as not valid', async () => {
    for (const [method, url, payload] of [
      ['POST', '/customers/100000000000000000000/status', { status: 'blocked', reason: 'x' }],
      ['GET', '/vendors/100000000000000000000'],
      ['GET', '/customers?page=100000000000000000000'],
      ['GET', '/customers/check?name=DEMO&except=100000000000000000000'],
      ['POST', '/customers/1/replace', { replacedById: 1e20, reason: 'x' }],
    ] as const) {
      const res = await send(method, url, payload);
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error).toBe('Some of the details entered are missing or not valid.');
    }
  });

  it('V05 / C06 — Types or plants sent as text instead of a list are refused in plain words', async () => {
    const vendor = await send('POST', '/vendors', { ...vendorBody('DEMO Text Types', gstin('27', 'AAACN7006N')), types: 'supplier' });
    expect(vendor.statusCode).toBe(400);
    expect(Object.keys(vendor.json().fields)).toContain('types');
    const customer = await send('POST', '/customers', { ...customerBody('DEMO Object Plants', gstin('27', 'AAACN7007N')), plants: { plantName: 'x' } });
    expect(customer.statusCode).toBe(400);
    expect(customer.json().fields).toBeTruthy();
  });
});

describe('Money — History and the activity log show amounts exactly as saved', () => {
  it('Money — a credit limit of ₹300000.10 and a rate of ₹2.50 read "300000.10" and "2.50" in History and the activity log, never 300000.1 or 2.5', async () => {
    const made = await send('POST', '/customers', customerBody('DEMO History Paise Dies', gstin('27', 'AAACN7008N'), [plant('DEMO History Paise Dies', { creditLimit: '300000.10' })]));
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    const history = (await send('GET', `/customers/${id}/history`)).json().entries as { changes: Record<string, { old?: string; new?: string }> }[];
    const limits = history.flatMap((e) => Object.entries(e.changes).filter(([k]) => /credit limit/i.test(k)).map(([, c]) => c.new));
    expect(limits).toContain('300000.10');
    const log = (await send('GET', '/activity-log?table=customer_site&pageSize=10')).json().entries as { changes: Record<string, { new?: string }> }[];
    expect(log.flatMap((e) => Object.entries(e.changes).filter(([k]) => /credit limit/i.test(k)).map(([, c]) => c.new))).toContain('300000.10');

    const roadways = await send('POST', '/vendors', vendorBody('DEMO History Roadways', gstin('27', 'AAACN7009N'), ['transporter']));
    const vid = roadways.json().id;
    expect((await send('POST', `/vendors/${vid}/freight-contracts`, { fromCity: 'Mumbai', toCity: 'Pune', rateBasis: 'per_kg', rate: '2.50', minimumCharge: '1500.00', effectiveFrom: '2026-04-01' })).statusCode).toBe(201);
    const vhistory = (await send('GET', `/vendors/${vid}/history`)).json().entries as { changes: Record<string, { new?: string }> }[];
    const rates = vhistory.flatMap((e) => Object.entries(e.changes).filter(([k]) => /^(rate|minimum charge)$/i.test(k)).map(([, c]) => c.new));
    expect(rates.sort()).toEqual(['1500.00', '2.50']);
  });
});

describe('B1 — History shows free text as written', () => {
  it('History — a reason that starts like a date ("2026-10-24T10:00:00 — cheque bounced") is shown as written; History and the activity log still open', async () => {
    const made = await send('POST', '/customers', customerBody('DEMO Dated Reason Dies', gstin('27', 'AAACN7010N')));
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    const reason = '2026-10-24T10:00:00 — cheque bounced';
    expect((await send('POST', `/customers/${id}/hold`, { reason })).statusCode).toBeLessThan(300);
    const history = await send('GET', `/customers/${id}/history`);
    expect(history.statusCode).toBe(200);
    expect(JSON.stringify(history.json())).toContain(reason);
    for (const url of ['/activity-log?table=customer&pageSize=10', '/activity-log/export.xlsx', '/activity-log/export.pdf']) {
      expect((await send('GET', url)).statusCode, url).toBe(200);
    }
  });
});

describe('B1 — History formats only date and time columns', () => {
  it('History — the same dated reason in the Excel and PDF exports of the activity log; a real time column is still shown as a date', async () => {
    const reason = '2026-10-24T10:00:00 — cheque bounced';
    const xlsxRes = await send('GET', '/activity-log/export.xlsx');
    expect(xlsxRes.statusCode).toBe(200);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxRes.rawPayload as unknown as ArrayBuffer);
    const cells: string[] = [];
    wb.worksheets[0]!.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value))));
    expect(cells.some((c) => c.includes(reason))).toBe(true);
    const pdf = await send('GET', '/activity-log/export.pdf');
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
    const log = (await send('GET', '/activity-log?table=customer&pageSize=50')).json().entries as { changes: Record<string, { new?: string }> }[];
    const held = log.flatMap((e) => Object.entries(e.changes)).filter(([k]) => /credit hold at/i.test(k));
    expect(held.length).toBeGreaterThan(0);
    expect(held[0]![1].new).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/);
    const reasons = log.flatMap((e) => Object.entries(e.changes)).filter(([k]) => /credit hold reason/i.test(k)).map(([, c]) => c.new);
    expect(reasons).toContain(reason);
    // A reason that is wholly a date and time is still free text: shown as typed, never turned into a date.
    const made = await send('POST', '/customers', customerBody('DEMO Dated Status Dies', gstin('27', 'AAACN7011N')));
    expect((await send('POST', `/customers/${made.json().id}/status`, { status: 'blocked', reason: '2026-10-24T10:00:00' })).statusCode).toBeLessThan(300);
    const history = (await send('GET', `/customers/${made.json().id}/history`)).json().entries as { changes: Record<string, { new?: string }> }[];
    const status = history.flatMap((e) => Object.entries(e.changes)).filter(([k]) => /status reason/i.test(k)).map(([, c]) => c.new);
    expect(status).toContain('2026-10-24T10:00:00');
  });
});
