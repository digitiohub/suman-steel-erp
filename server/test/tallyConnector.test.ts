// The Tally connector end to end, with the real server on one side and a pretend Tally on the other: a posted bill is handed
// over, "posted to Tally", reported back, and Tally's ledgers and balances come in. Rules TL01, TL02, TL07, TL11.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgersRequest, parseImportResponse, parseLedgers, runRound, type Erp } from '../../tools/tally-connector/lib.js';
import { gstin } from './partyFixtures.js';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

describe('What Tally says back', () => {
  it('TL07 — A created voucher is taken; an error is Tally’s own words; an answer with neither is not trusted', () => {
    expect(parseImportResponse('<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LASTVCHID>77</LASTVCHID></RESPONSE>')).toEqual({ ok: true, error: null, ref: '77' });
    expect(parseImportResponse('<RESPONSE><CREATED>0</CREATED><CANCELLED>1</CANCELLED><ERRORS>0</ERRORS><LASTVCHID>78</LASTVCHID></RESPONSE>')).toMatchObject({ ok: true });   // TL08
    const bad = parseImportResponse('<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Ledger &quot;DEMO Purchase&quot; does not exist!</LINEERROR></RESPONSE>');
    expect(bad).toMatchObject({ ok: false, error: 'Ledger "DEMO Purchase" does not exist!' });
    expect(parseImportResponse('<RESPONSE></RESPONSE>').ok).toBe(false);
  });
  it('TL11 — Ledgers come out with their group and closing balance as exact text; a balance that is not a plain amount is left out', () => {
    const xml = '<COLLECTION><LEDGER NAME="DEMO Workshop &amp; Sons" RESERVEDNAME=""><PARENT>Sundry Creditors</PARENT><CLOSINGBALANCE>11,800.00</CLOSINGBALANCE></LEDGER><LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT><CLOSINGBALANCE>-500</CLOSINGBALANCE></LEDGER><LEDGER NAME="Odd"><PARENT>X</PARENT><CLOSINGBALANCE>1.2.3</CLOSINGBALANCE></LEDGER></COLLECTION>';
    expect(parseLedgers(xml)).toEqual([{ name: 'DEMO Workshop & Sons', parent: 'Sundry Creditors', balance: '11800.00' }, { name: 'Cash', parent: 'Cash-in-Hand', balance: '-500.00' }, { name: 'Odd', parent: 'X' }]);
    expect(ledgersRequest('A & B')).toContain('A &amp; B');
  });
});

describe('The connector, against the real server and a pretend Tally', () => {
  let t: TestApp;
  const cookies: Record<string, string> = {};
  const users: Record<string, DemoUser> = {};
  const COMPANY = 'DEMO Suman Test Copy';
  let key = '';
  let erp: Erp;

  beforeAll(async () => {
    t = await makeTestApp();
    for (const [name, role] of [['owner', 'owner'], ['maker', 'purchase'], ['head', 'accounts_head']] as const) {
      users[name] = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
      cookies[name] = await t.login(users[name]!);
    }
    await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('998719', 'SAC', 'DEMO Repairs', 'verified', 1, now())`);
    await t.pool.query(`INSERT INTO erp.hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), 1, now() FROM erp.hsn_code`);
    await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO Workshop', ARRAY[erp.list_entry_id('vendor_type', 'Supplier')], $1, 'AAKCM9106F', '27', 30)`, [gstin('27', 'AAKCM9106F')]);
    const ledgers = (await t.pool.query<{ id: number; name: string }>(
      `INSERT INTO erp.tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Workshop A/c', 'Sundry Creditors'), (1, 'DEMO Purchase', 'Purchase Accounts'), (1, 'DEMO Input CGST', 'Duties & Taxes'), (1, 'DEMO Input SGST', 'Duties & Taxes') RETURNING id::int AS id, name`,
    )).rows;
    const id = (n: string) => ledgers.find((l) => l.name === n)!.id;
    await t.pool.query(`INSERT INTO erp.vendor_ledger (company_id, vendor_id, ledger_id) SELECT 1, v.id, $1 FROM erp.vendor v`, [id('DEMO Workshop A/c')]);
    await t.pool.query(`INSERT INTO erp.tax_ledger_map (company_id, tax_head, ledger_id, confirmed_by, confirmed_at) VALUES (1, 'CGST_INPUT', $1, 1, now()), (1, 'SGST_INPUT', $2, 1, now())`, [id('DEMO Input CGST'), id('DEMO Input SGST')]);
    const send = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
    await send('owner', 'PUT', '/tally/connection', { tallyCompany: COMPANY, enabled: true, purchaseLedgerId: id('DEMO Purchase') });
    key = (await send('owner', 'POST', '/tally/keys', { label: 'Office PC' })).json().key as string;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
    const vendorId = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.vendor`)).rows[0]!.id;
    const sac = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code`)).rows[0]!.id;
    const bill = (await send('maker', 'POST', '/purchase-bills', { kind: 'expense', vendorId, vendorInvoiceNo: 'C-1', invoiceDate: today, dueDate: today, grnIds: [], charges: [], lines: [{ description: 'DEMO repair', hsnId: sac, quantity: '1', rate: '10000.00' }] })).json().id as number;
    await send('maker', 'POST', `/purchase-bills/${bill}/submit`);
    await send('head', 'POST', `/purchase-bills/${bill}/post`, {});
    erp = {
      async post(path, body) {
        const res = await t.request({ method: 'POST', url: path, origin: null, headers: { authorization: `Bearer ${key}` }, payload: body as Record<string, unknown> });
        return { status: res.statusCode, json: res.json() as never };
      },
    };
  });
  afterAll(() => t?.close());

  it('TL01 / TL02 / TL07 — One round: the connector is seen, takes the voucher, Tally accepts it, the ERP shows it in Tally; the next round finds nothing', async () => {
    const posted: string[] = [];
    const tally = async (xml: string) => (posted.push(xml), '<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS><LASTVCHID>9</LASTVCHID></RESPONSE>');
    const first = await runRound({ erp, tally, company: COMPANY, version: '1.0.0', sendLedgers: false });
    expect(first).toMatchObject({ claimed: 1, sent: 1, failed: 0 });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain('<VOUCHERNUMBER>PV/');
    const v = (await t.request({ method: 'GET', url: '/tally/vouchers', cookie: cookies.head })).json().vouchers[0];
    expect(v).toMatchObject({ status: 'sent', sentMode: 'test', tallyRef: '9' });
    expect(await runRound({ erp, tally, company: COMPANY, version: '1.0.0', sendLedgers: false })).toMatchObject({ claimed: 0 });
    expect(posted).toHaveLength(1);
  });

  it('TL11 — Every few rounds Tally’s ledgers and balances go to the ERP, and the check reads them', async () => {
    const tally = async () => '<COLLECTION><LEDGER NAME="DEMO Workshop A/c"><PARENT>Sundry Creditors</PARENT><CLOSINGBALANCE>11800.00</CLOSINGBALANCE></LEDGER><LEDGER NAME="DEMO Brand New"><PARENT>Indirect Expenses</PARENT></LEDGER></COLLECTION>';
    const r = await runRound({ erp, tally, company: COMPANY, version: '1.0.0', sendLedgers: true });
    expect(r.ledgersSent).toBe(2);
    const rec = (await t.request({ method: 'GET', url: '/tally/reconciliation', cookie: cookies.head })).json();
    expect(rec.rows[0]).toMatchObject({ erpBalance: '11800.00', tallyBalance: '11800.00', matches: true });
  });

  it('TL07 — A Tally that cannot be reached is reported, not guessed: the voucher is marked refused with the reason, and can be sent again', async () => {
    const send = (who: string, method: 'GET' | 'POST', url: string, payload?: unknown) => t.request({ method, url, cookie: cookies[who], ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(t.clock.now());
    const vendorId = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.vendor`)).rows[0]!.id;
    const sac = (await t.pool.query<{ id: number }>(`SELECT id::int AS id FROM erp.hsn_code`)).rows[0]!.id;
    const bill = (await send('maker', 'POST', '/purchase-bills', { kind: 'expense', vendorId, vendorInvoiceNo: 'C-2', invoiceDate: today, dueDate: today, grnIds: [], charges: [], lines: [{ description: 'DEMO repair 2', hsnId: sac, quantity: '1', rate: '500.00' }] })).json().id as number;
    await send('maker', 'POST', `/purchase-bills/${bill}/submit`);
    await send('head', 'POST', `/purchase-bills/${bill}/post`, {});
    const down = async (): Promise<string> => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:9000');
    };
    expect(await runRound({ erp, tally: down, company: COMPANY, version: '1.0.0', sendLedgers: false })).toMatchObject({ claimed: 1, sent: 0, failed: 1 });
    const failed = (await send('head', 'GET', '/tally/vouchers?status=failed')).json().vouchers[0];
    expect(failed.lastError).toContain('Tally could not be reached');
    expect((await send('maker', 'POST', `/tally/vouchers/${failed.id}/retry`)).statusCode).toBe(200);
  });
});
