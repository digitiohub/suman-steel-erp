// Customers (C01–C17). Every test is named after the rule it proves.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { address, badCheckDigit, customerBody, gstin, plant, vendorBody } from './partyFixtures.js';

let t: TestApp;
let owner: DemoUser;
let head: DemoUser;
let sales: DemoUser;
let view: DemoUser;
const cookies: Record<string, string> = {};

const PUNE = gstin('27', 'AAPCP9001K');
const PUNE_GJ = gstin('24', 'AAPCP9001K');
const KOLHAPUR = gstin('27', 'AADFK9002L');

beforeAll(async () => {
  t = await makeTestApp();
  owner = await t.createUser({ fullName: 'DEMO Owner', email: 'owner@example.test', roles: ['owner'] });
  head = await t.createUser({ fullName: 'DEMO Accounts Head', email: 'head@example.test', roles: ['accounts_head'] });
  sales = await t.createUser({ fullName: 'DEMO Sales', email: 'sales@example.test', roles: ['sales'] });
  view = await t.createUser({ fullName: 'DEMO Viewer', email: 'view@example.test', roles: ['view_only'] });
  for (const u of [owner, head, sales, view]) cookies[u.login] = await t.login(u);
});
afterAll(() => t.close());

const as = (u: DemoUser) => cookies[u.login]!;
async function post(u: DemoUser, url: string, payload: unknown = {}) {
  return t.request({ method: 'POST', url, cookie: as(u), payload: payload as Record<string, unknown> });
}
async function get(u: DemoUser, url: string) {
  return t.request({ method: 'GET', url, cookie: as(u) });
}
async function customer(id: number) {
  return (await get(owner, `/customers/${id}`)).json().customer;
}

let puneId: number;
let bhosariId: number;
let chakanId: number;

describe('Customers — saving (C01, C04, C05, C06)', () => {
  it('C04 — Name, GSTIN or Unregistered, state, a billing address and credit terms are required, each refused in plain words', async () => {
    const res = await post(sales, '/customers', { legalName: '', plants: [{ plantName: 'x', billing: {} }] });
    expect(res.statusCode).toBe(400);
    const f = res.json().fields;
    expect(f.legalName).toMatch(/Enter the customer’s name/);
    expect(f.gstin).toMatch(/Enter the GSTIN, or tick Unregistered/);
    expect(f['plants.0.creditBasis']).toMatch(/Choose Credit or Advance/);
    expect(f['plants.0.billing.line1']).toBeTruthy();
    expect(f['plants.0.billing.pincode']).toMatch(/PIN code/);
    const none = await post(sales, '/customers', { legalName: 'DEMO No Plant', gstin: KOLHAPUR, plants: [] });
    expect(none.json().fields.plants).toMatch(/at least one plant/);
  });

  it('C05 — A GSTIN with a wrong check digit is refused', async () => {
    const res = await post(sales, '/customers', customerBody('DEMO Pune Precision Dies Pvt Ltd', badCheckDigit(PUNE)));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields.gstin).toBe('GSTIN check digit wrong — please look for a typing mistake.');
    const short = await post(sales, '/customers', customerBody('DEMO X', '27AAPCP9001K1Z'));
    expect(short.json().fields.gstin).toMatch(/15 characters; this one has 14/);
  });

  it('C05 — Typing the GSTIN fills state and PAN', async () => {
    const res = await get(sales, `/customers/gstin-check?gstin=${PUNE.toLowerCase()}`);
    expect(res.json()).toMatchObject({ problem: null, stateCode: '27', stateName: 'Maharashtra', pan: 'AAPCP9001K', existing: null });
  });

  it('C06 — One customer = one GSTIN with two plants, each with its own name, addresses, contact and credit terms', async () => {
    const res = await post(
      sales,
      '/customers',
      customerBody('DEMO Pune Precision Dies Pvt Ltd', PUNE, [
        plant('DEMO Pune Precision Dies — Bhosari Plant', { creditDays: 30, creditLimit: '300000' }),
        plant('DEMO Pune Precision Dies — Chakan Plant', { creditDays: 45, creditLimit: '500000', billing: address('Pune', '410501'), deliverySameAsBilling: false, delivery: { line1: 'Gate 2, Gat 118', city: 'Chakan', pincode: '410501' } }),
      ]),
    );
    expect(res.statusCode).toBe(201);
    puneId = res.json().id;
    const c = await customer(puneId);
    expect(c.pan).toBe('AAPCP9001K');
    expect(c.stateCode).toBe('27');
    expect(c.plants).toHaveLength(2);
    bhosariId = c.plants[0].id;
    chakanId = c.plants[1].id;
    expect(c.plants[1]).toMatchObject({ plantName: 'DEMO Pune Precision Dies — Chakan Plant', creditDays: 45, creditLimit: '500000.00' });
    const kinds = c.plants[1].addresses.map((a: { kind: string; isDefault: boolean; city: string }) => `${a.kind}:${a.isDefault}:${a.city}`);
    expect(kinds).toEqual(expect.arrayContaining(['billing:true:Pune', 'delivery:true:Chakan']));
    expect(c.plants[0].contacts[0]).toMatchObject({ name: 'DEMO Anil', mobile: '9000000001', isPrimary: true });
  });

  it('C01 — Customer codes are automatic and unique', async () => {
    const c = await customer(puneId);
    expect(c.code).toMatch(/^C-\d{5}$/);
    const other = await post(sales, '/customers', customerBody('DEMO Kolhapur Forgings LLP', KOLHAPUR, [plant('DEMO Kolhapur Forgings LLP', { creditLimit: null })]));
    expect(other.statusCode).toBe(201);
    expect(other.json().code).not.toBe(c.code);
    const put = await t.request({ method: 'PUT', url: `/customers/${puneId}`, cookie: as(sales), payload: { legalName: 'DEMO Pune Precision Dies Pvt Ltd', code: 'C-99999' } });
    expect(put.statusCode).toBe(200);
    expect((await customer(puneId)).code).toBe(c.code); // the code is never changed
  });

  it('C06 — The same GSTIN again is refused, naming who it belongs to', async () => {
    const res = await post(sales, '/customers', customerBody('DEMO Someone Else', PUNE));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields.gstin).toMatch(/already belongs to DEMO Pune Precision Dies Pvt Ltd \(C-\d{5}\)/);
    const check = await get(sales, `/customers/gstin-check?gstin=${PUNE}`);
    expect(check.json().existing.message).toMatch(/already belongs to DEMO Pune Precision Dies Pvt Ltd/);
  });

  it('C06 — Same GSTIN + same plant name is refused; a new plant name is added', async () => {
    const dup = await post(sales, `/customers/${puneId}/plants`, plant('demo pune precision dies — bhosari plant'));
    expect(dup.statusCode).toBe(400);
    expect(dup.json().fields['plant.plantName']).toMatch(/already has a plant called “DEMO Pune Precision Dies — Bhosari Plant”/);
    const ok = await post(sales, `/customers/${puneId}/plants`, plant('DEMO Pune Precision Dies — Talegaon Plant'));
    expect(ok.statusCode).toBe(201);
    expect((await customer(puneId)).plants).toHaveLength(3);
  });

  it('C06 — Customers with the same PAN in other states are shown as linked', async () => {
    const gj = await post(sales, '/customers', customerBody('DEMO Pune Precision Dies Pvt Ltd', PUNE_GJ, [plant('DEMO Pune Precision Dies — Sanand Plant', { billing: address('Ahmedabad', '382110') })]));
    expect(gj.statusCode).toBe(201);
    const c = await customer(puneId);
    expect(c.linked).toEqual([expect.objectContaining({ gstin: PUNE_GJ, stateName: 'Gujarat' })]);
    expect(c.linkedByPan).toBe(1);
    const check = await get(sales, `/customers/gstin-check?gstin=${PUNE_GJ}`);
    expect(check.json().samePan.map((x: { gstin: string }) => x.gstin)).toEqual([PUNE]);
  });

  it('C04 — An unregistered customer is the same party only when name, state and city (or PIN) match; another city is allowed with a similar-name warning', async () => {
    const adv = { creditBasis: 'advance', creditDays: null, creditLimit: null };
    const first = await post(sales, '/customers', customerBody('DEMO Shree Ganesh Tools', null, [plant('DEMO Shree Ganesh Tools', adv)]));
    expect(first.statusCode).toBe(201);
    // Same name (other case, "Pvt Ltd" added), same state, same city: the same party, refused.
    const again = await post(sales, '/customers', customerBody('demo shree ganesh tools pvt. ltd.', null, [plant('x', adv)]));
    expect(again.json().fields.legalName).toMatch(/already exists in the same state and city: DEMO Shree Ganesh Tools \(C-\d{5}\)/);
    // Same PIN in another spelling of the city: still the same party.
    const samePin = await post(sales, '/customers', customerBody('DEMO Shree Ganesh Tools', null, [plant('y', { ...adv, billing: { line1: 'Shop 9', city: 'Pune City', pincode: '411026' } })]));
    expect(samePin.json().fields.legalName).toMatch(/already exists in the same state and city/);
    // Another city: a different party, saved, and the similar name is shown as a warning.
    const check = await get(sales, `/customers/check?name=${encodeURIComponent('DEMO Shree Ganesh Tools')}`);
    expect(check.json().similar.map((x: { legalName: string }) => x.legalName)).toContain('DEMO Shree Ganesh Tools');
    const other = await post(sales, '/customers', customerBody('DEMO Shree Ganesh Tools', null, [plant('DEMO Shree Ganesh Tools — Nashik', { ...adv, billing: address('Nashik', '422007') })]));
    expect(other.statusCode).toBe(201);
    const withGstin = await post(sales, '/customers', { ...customerBody('DEMO Y', null), gstin: KOLHAPUR });
    expect(withGstin.json().fields.gstin).toMatch(/unregistered party has no GSTIN/);
  });

  it('C06 — A similar customer name shows a warning, ignoring case, spaces, punctuation and Pvt, Ltd, Private, Limited, LLP, M/s', async () => {
    const res = await get(sales, `/customers/check?name=${encodeURIComponent('M/s Pune-Precision Dies Private Limited')}`);
    expect(res.json().similar.map((x: { legalName: string }) => x.legalName)).toContain('DEMO Pune Precision Dies Pvt Ltd');
    const none = await get(sales, `/customers/check?name=${encodeURIComponent('Completely Different Name')}`);
    expect(none.json().similar).toEqual([]);
  });
});

describe('Customers — credit (C09, C10, C11)', () => {
  it('C10 — An Advance customer has no credit days and is marked "Advance"', async () => {
    const res = await post(sales, '/customers', customerBody('DEMO Advance Dies', gstin('27', 'AAACA9010B'), [plant('DEMO Advance Dies', { creditBasis: 'advance', creditDays: 15 })]));
    expect(res.json().fields['plants.0.creditDays']).toMatch(/Advance customer has no credit days/);
    const ok = await post(sales, '/customers', customerBody('DEMO Advance Dies', gstin('27', 'AAACA9010B'), [plant('DEMO Advance Dies', { creditBasis: 'advance', creditDays: null, creditLimit: null })]));
    expect(ok.statusCode).toBe(201);
    const list = await get(sales, '/customers?q=Advance');
    expect(list.json().customers[0].credit).toBe('Advance');
  });

  it('C09 — A credit limit with paise is accepted exactly (₹300000.10, ₹300000.15); more than two decimals is refused', async () => {
    // Money is exact decimal text end to end (CLAUDE.md): what is typed is what is stored and shown.
    const limits: [number | string, string][] = [
      ['300000.10', '300000.10'],
      ['300000.15', '300000.15'],
      ['0.01', '0.01'],
      ['99999999.99', '99999999.99'],
      ['₹3,00,000.50', '300000.50'],
      ['1234567.89', '1234567.89'],
    ];
    for (const [n, [creditLimit, stored]] of limits.entries()) {
      const name = `DEMO Paise Dies ${n + 1}`;
      const res = await post(sales, '/customers', customerBody(name, gstin('27', `AAACP${9020 + n}Q`), [plant(name, { creditDays: 30, creditLimit })]));
      expect(res.statusCode).toBe(201);
      const c = (await get(sales, `/customers/${res.json().id}`)).json().customer;
      expect(c.plants[0].creditLimit).toBe(stored);
    }
    // A JSON number has already lost its extra decimals (999999999999.99001 arrives as 999999999999.99): refused, text required.
    const asNumber = await post(sales, '/customers', customerBody('DEMO Paise Dies N', gstin('27', 'AAACP9028Q'), [plant('DEMO Paise Dies N', { creditDays: 30, creditLimit: JSON.parse('999999999999.99001') as number })]));
    expect(asNumber.json().fields['plants.0.creditLimit']).toMatch(/Send the credit limit as text/);
    const tooMany: Record<string, string> = {
      '300000.105': 'Credit limit 300000.105 has more than 2 decimals — round it to 300000.11.',
      '999999999999.99001': 'Credit limit 999999999999.99001 has more than 2 decimals — round it to 999999999999.99.',
      '-5': 'Credit limit cannot be negative.',
    };
    for (const wrong of ['300000.105', '999999999999.99001', '0', '0.00', '-5', '1e6', 'abc']) {
      const bad = await post(sales, '/customers', customerBody('DEMO Paise Dies X', gstin('27', 'AAACP9029Q'), [plant('DEMO Paise Dies X', { creditDays: 30, creditLimit: wrong })]));
      if (tooMany[wrong]) expect(bad.json().fields['plants.0.creditLimit']).toBe(tooMany[wrong]);
      else expect(bad.json().fields['plants.0.creditLimit']).toMatch(/amount in rupees/);
    }
  });

  it('C09 — A credit customer without a limit is flagged: a limit is needed before the first order', async () => {
    const list = await get(sales, '/customers?q=Kolhapur');
    expect(list.json().customers[0].limitNeeded).toBe(true);
  });

  it('C09 — Only an Owner sets "No limit"; Sales and the Accounts head are refused', async () => {
    for (const u of [sales, head]) {
      const res = await post(u, '/customers', customerBody('DEMO Reliable Dies', gstin('27', 'AAACR9011C'), [plant('DEMO Reliable Dies', { creditLimit: null, noLimit: true })]));
      expect(res.statusCode).toBe(400);
      expect(res.json().fields['plants.0.noLimit']).toBe('Only an Owner can set “No limit”.');
      const terms = await post(u, `/customers/${puneId}/plants/${bhosariId}/credit-terms`, { creditBasis: 'credit', creditDays: 30, noLimit: true, reason: 'very reliable' });
      expect(terms.json().fields['terms.noLimit']).toBe('Only an Owner can set “No limit”.');
    }
    const ok = await post(owner, '/customers', customerBody('DEMO Reliable Dies', gstin('27', 'AAACR9011C'), [plant('DEMO Reliable Dies', { creditLimit: null, noLimit: true })]));
    expect(ok.statusCode).toBe(201);
    const c = await customer(ok.json().id);
    expect(c.plants[0]).toMatchObject({ noLimit: true, creditLimit: null, noLimitApprovedBy: 'DEMO Owner' });
    // The list tells the Owner's "No limit" apart from a missing credit limit (owner, 24 Oct 2026).
    const rel = (await get(sales, '/customers?q=Reliable')).json().customers[0];
    expect(rel).toMatchObject({ noLimit: true, limitNeeded: false });
    const both = await post(owner, '/customers', customerBody('DEMO Both Dies', gstin('27', 'AAACB9012D'), [plant('DEMO Both Dies', { creditLimit: '5000', noLimit: true })]));
    expect(both.json().fields['plants.0.creditLimit']).toMatch(/either a credit limit or “No limit”/);
  });

  let requestId: number;
  it('C11 — A change to the limit or days by Sales becomes a change request; nothing changes yet', async () => {
    const res = await post(sales, `/customers/${puneId}/plants/${bhosariId}/credit-terms`, { creditBasis: 'credit', creditDays: 60, creditLimit: '400000', reason: 'Customer asked for 60 days' });
    expect(res.statusCode).toBe(202);
    requestId = res.json().requestId;
    const c = await customer(puneId);
    expect(c.plants[0]).toMatchObject({ creditDays: 30, creditLimit: '300000.00' });
    expect(c.requests[0]).toMatchObject({ kind: 'credit_terms', status: 'pending', requestedBy: 'DEMO Sales' });
    const again = await post(sales, `/customers/${puneId}/plants/${bhosariId}/credit-terms`, { creditBasis: 'credit', creditDays: 90, reason: 'again' });
    expect(again.statusCode).toBe(409);
  });

  it('C11 — Sales cannot approve; the person who asked cannot approve; the Accounts head approves and the terms apply', async () => {
    expect((await post(sales, `/change-requests/${requestId}/approve`, { version: await t.version('change_request', requestId) })).statusCode).toBe(403);
    const mine = await post(head, `/customers/${puneId}/plants/${chakanId}/credit-terms`, { creditBasis: 'credit', creditDays: 50, creditLimit: '500000', reason: 'Head asks' });
    expect(mine.statusCode).toBe(202);
    const own = await post(head, `/change-requests/${mine.json().requestId}/approve`, { version: await t.version('change_request', mine.json().requestId) });
    expect(own.statusCode).toBe(403);
    expect(own.json().error).toMatch(/cannot approve your own/);
    const ok = await post(head, `/change-requests/${requestId}/approve`, { note: 'checked payments', version: await t.version('change_request', requestId) });
    expect(ok.statusCode).toBe(200);
    expect((await customer(puneId)).plants[0]).toMatchObject({ creditDays: 60, creditLimit: '400000.00' });
    const twice = await post(head, `/change-requests/${requestId}/approve`, { version: await t.version('change_request', requestId) });
    expect(twice.statusCode).toBe(409);
    // The Owner decides the head's request.
    expect((await post(owner, `/change-requests/${mine.json().requestId}/reject`, { note: 'keep 45 days', version: await t.version('change_request', mine.json().requestId) })).statusCode).toBe(200);
    expect((await customer(puneId)).plants[1].creditDays).toBe(45);
  });

  it('C11 — An Owner’s change applies at once (Owners are exempt from maker–checker)', async () => {
    const res = await post(owner, `/customers/${puneId}/plants/${chakanId}/credit-terms`, { creditBasis: 'credit', creditDays: 40, creditLimit: '450000', reason: 'Owner decision' });
    expect(res.statusCode).toBe(200);
    expect((await customer(puneId)).plants[1]).toMatchObject({ creditDays: 40, creditLimit: '450000.00' });
  });
});

describe('Customers — status and hold (C07, C08, C15)', () => {
  it('C07 — Blocking needs a reason; a blocked customer stays in the list, greyed, but is not offered on documents', async () => {
    const noReason = await post(sales, `/customers/${puneId}/status`, { status: 'blocked', reason: ' ' });
    expect(noReason.statusCode).toBe(400);
    expect((await post(sales, `/customers/${puneId}/status`, { status: 'blocked', reason: 'cheque bounced 12 Oct' })).statusCode).toBe(200);
    const list = (await get(sales, '/customers?q=Pune%20Precision')).json().customers;
    expect(list.find((c: { id: number }) => c.id === puneId)).toMatchObject({ status: 'blocked', statusReason: 'cheque bounced 12 Oct' });
    const picker = (await get(sales, '/customers?q=Pune%20Precision&forPicker=true')).json().customers;
    expect(picker.map((c: { id: number }) => c.id)).not.toContain(puneId);
  });

  let reactivation: number;
  it('C07 — Sales asks to make it active again: a request, approved by the Owner or the Accounts head', async () => {
    const res = await post(sales, `/customers/${puneId}/reactivate`, { reason: 'Payment received 20 Oct' });
    expect(res.statusCode).toBe(202);
    reactivation = res.json().requestId;
    expect((await customer(puneId)).status).toBe('blocked');
    expect((await post(sales, `/change-requests/${reactivation}/approve`, { version: await t.version('change_request', reactivation) })).statusCode).toBe(403);
    const pending = (await get(head, '/approvals')).json().customerRequests;
    expect(pending.map((r: { id: number }) => r.id)).toContain(reactivation);
    expect((await post(head, `/change-requests/${reactivation}/approve`, { version: await t.version('change_request', reactivation) })).statusCode).toBe(200);
    expect((await customer(puneId)).status).toBe('active');
  });

  it('C07 — An Owner makes a blocked customer active directly', async () => {
    await post(sales, `/customers/${puneId}/status`, { status: 'inactive', reason: 'no orders this year' });
    const res = await post(owner, `/customers/${puneId}/reactivate`, { reason: 'Back in business' });
    expect(res.statusCode).toBe(200);
    expect((await customer(puneId)).status).toBe('active');
  });

  it('C08 — One credit hold with a reason; Sales cannot release it; the Accounts head releases it with a reason, recorded', async () => {
    expect((await post(sales, `/customers/${puneId}/hold`, { reason: '' })).statusCode).toBe(400);
    expect((await post(sales, `/customers/${puneId}/hold`, { reason: 'over 90 days outstanding' })).statusCode).toBe(200);
    expect((await post(sales, `/customers/${puneId}/hold`, { reason: 'again' })).statusCode).toBe(409);
    expect((await post(sales, `/customers/${puneId}/release-hold`, { reason: 'paid' })).statusCode).toBe(403);
    let c = await customer(puneId);
    expect(c).toMatchObject({ creditHold: true, creditHoldReason: 'over 90 days outstanding', creditHoldBy: 'DEMO Sales' });
    expect((await post(head, `/customers/${puneId}/release-hold`, { reason: '' })).statusCode).toBe(400);
    expect((await post(head, `/customers/${puneId}/release-hold`, { reason: 'paid in full' })).statusCode).toBe(200);
    c = await customer(puneId);
    expect(c.creditHold).toBe(false);
    const { rows } = await t.pool.query(`SELECT reason FROM erp.activity_log WHERE table_name = 'customer' AND record_id = $1 ORDER BY id DESC LIMIT 1`, [String(puneId)]);
    expect(rows[0].reason).toBe('Credit hold released: paid in full');
  });

  it('C15 — There is no way to delete a customer; deactivating needs a reason', async () => {
    const del = await t.request({ method: 'DELETE', url: `/customers/${puneId}`, cookie: as(owner) });
    expect(del.statusCode).toBe(404);
    expect((await post(owner, `/customers/${puneId}/status`, { status: 'inactive', reason: '' })).statusCode).toBe(400);
    await expect(t.pool.query('DELETE FROM erp.customer WHERE id = $1', [puneId])).rejects.toThrow(/never deleted/);
  });
});

describe('Customers — addresses, contacts, Tally link, transporter (C12, C13, C14, C17)', () => {
  it('C12 — Several billing and delivery addresses; one default of each; the default cannot be deactivated', async () => {
    const add = await post(sales, `/customers/${puneId}/plants/${bhosariId}/addresses`, { kind: 'delivery', isDefault: true, address: { line1: 'Store 2, J-Block', city: 'Pimpri', pincode: '411018' } });
    expect(add.statusCode).toBe(201);
    let p = (await customer(puneId)).plants[0];
    const delivery = p.addresses.filter((a: { kind: string }) => a.kind === 'delivery');
    expect(delivery).toHaveLength(2);
    expect(delivery.filter((a: { isDefault: boolean }) => a.isDefault).map((a: { city: string }) => a.city)).toEqual(['Pimpri']);
    const refused = await post(sales, `/customers/${puneId}/addresses/${add.json().id}/deactivate`, { reason: 'moved' });
    expect(refused.statusCode).toBe(409);
    const old = delivery.find((a: { city: string }) => a.city === 'Pune');
    expect((await post(sales, `/customers/${puneId}/addresses/${old.id}/default`)).statusCode).toBe(200);
    expect((await post(sales, `/customers/${puneId}/addresses/${add.json().id}/deactivate`, { reason: 'moved' })).statusCode).toBe(200);
    p = (await customer(puneId)).plants[0];
    expect(p.addresses.find((a: { id: number }) => a.id === add.json().id).isActive).toBe(false);
  });

  it('C13 — Contact mobile numbers and emails are checked for the right format', async () => {
    const bad = await post(sales, `/customers/${puneId}/plants/${bhosariId}/contacts`, { contact: { name: 'DEMO Meena', mobile: '12345', email: 'meena@' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields['contact.mobile']).toMatch(/10 digits and starts with 6, 7, 8 or 9/);
    expect(bad.json().fields['contact.email']).toMatch(/not complete/);
    const none = await post(sales, `/customers/${puneId}/plants/${bhosariId}/contacts`, { contact: { name: 'DEMO Meena' } });
    expect(none.json().fields['contact.mobile']).toMatch(/mobile number or an email/);
    const ok = await post(sales, `/customers/${puneId}/plants/${bhosariId}/contacts`, { contact: { name: 'DEMO Meena', mobile: '+91 90000 00002' } });
    expect(ok.statusCode).toBe(201);
    expect((await customer(puneId)).plants[0].contacts.find((c: { name: string }) => c.name === 'DEMO Meena').mobile).toBe('9000000002');
  });

  it('C14 — A customer is linked to its Tally ledger once; the same ledger for another customer is refused', async () => {
    const res = await t.request({ method: 'PUT', url: `/customers/${puneId}`, cookie: as(sales), payload: { legalName: 'DEMO Pune Precision Dies Pvt Ltd', tallyLedger: 'DEMO Pune Precision Dies' } });
    expect(res.statusCode).toBe(200);
    expect((await customer(puneId)).tallyLedger).toBe('DEMO Pune Precision Dies');
    const change = await t.request({ method: 'PUT', url: `/customers/${puneId}`, cookie: as(sales), payload: { legalName: 'DEMO Pune Precision Dies Pvt Ltd', tallyLedger: 'Other ledger' } });
    expect(change.statusCode).toBe(409);
    const other = await post(sales, '/customers', customerBody('DEMO Ledger Thief', gstin('27', 'AAACL9013E'), undefined, { tallyLedger: 'demo pune precision dies' }));
    expect(other.json().fields.tallyLedger).toMatch(/already linked to DEMO Pune Precision Dies Pvt Ltd/);
  });

  it('C17 — The preferred transporter must be an active transporter', async () => {
    const supplier = await post(owner, '/vendors', vendorBody('DEMO Mills', gstin('24', 'AAECM9101A')));
    const roadways = await post(owner, '/vendors', vendorBody('DEMO Roadways', gstin('27', 'AAGFR9103C'), ['transporter']));
    const bad = await t.request({ method: 'PUT', url: `/customers/${puneId}`, cookie: as(sales), payload: { legalName: 'DEMO Pune Precision Dies Pvt Ltd', preferredTransporterId: supplier.json().id, tallyLedger: 'DEMO Pune Precision Dies' } });
    expect(bad.json().fields.preferredTransporterId).toBe('Choose an active transporter.');
    const ok = await t.request({ method: 'PUT', url: `/customers/${puneId}`, cookie: as(sales), payload: { legalName: 'DEMO Pune Precision Dies Pvt Ltd', preferredTransporterId: roadways.json().id, tallyLedger: 'DEMO Pune Precision Dies' } });
    expect(ok.statusCode).toBe(200);
    expect((await customer(puneId)).preferredTransporterName).toBe('DEMO Roadways');
  });
});

describe('Customers — list, export, history, permissions', () => {
  it('List — search by name, code, GSTIN, city and phone; filter by status and type; sort; page; count', async () => {
    const code = (await customer(puneId)).code;
    for (const q of ['precision', code, PUNE.slice(0, 8), 'Pimpri', '90000 00002', 'Sanand']) {
      const ids = (await get(sales, `/customers?q=${encodeURIComponent(q)}`)).json().customers.map((c: { id: number }) => c.id);
      expect(ids.length, q).toBeGreaterThan(0);
    }
    const unreg = (await get(sales, '/customers?type=unregistered')).json();
    expect(unreg.customers.every((c: { gstin: string | null }) => c.gstin === null)).toBe(true);
    const page = (await get(sales, '/customers?sort=code&dir=desc&page=1&pageSize=5')).json();
    expect(page.customers.length).toBeLessThanOrEqual(5);
    expect(page.total).toBeGreaterThanOrEqual(6);
    const codes = page.customers.map((c: { code: string }) => c.code);
    expect([...codes].sort().reverse()).toEqual(codes);
  });

  it('List — export to Excel gives every matching plant', async () => {
    const res = await get(view, '/customers/export.xlsx?q=Precision');
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Customers')!;
    expect(ws.getRow(1).getCell(2).value).toBe('Customer');
    expect(ws.rowCount - 1).toBe(4); // Bhosari, Chakan, Talegaon and Sanand
  });

  it('History — the customer’s history comes from the activity log, for Owners and the Accounts head only', async () => {
    expect((await get(sales, `/customers/${puneId}/history`)).statusCode).toBe(403);
    const res = await get(head, `/customers/${puneId}/history`);
    expect(res.statusCode).toBe(200);
    const entries = res.json().entries;
    expect(entries.some((e: { tableName: string; action: string }) => e.tableName === 'customer' && e.action === 'insert')).toBe(true);
    expect(entries.some((e: { tableName: string; changes: Record<string, unknown> }) => e.tableName === 'customer_site' && 'credit days' in e.changes)).toBe(true);
  });

  it('History — people by name, parties and plants by code and name, times in India time; no internal ids', async () => {
    const entries = (await get(head, `/customers/${puneId}/history`)).json().entries as { tableName: string; recordLabel: string; changes: Record<string, { old?: string; new?: string }> }[];
    const text = JSON.stringify(entries.map((e) => ({ r: e.recordLabel, c: e.changes })));
    // No raw keys or ids …
    expect(text).not.toMatch(/customer_site_id|customer_id|requested_by|decided_by|"id"/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
    // … but names and codes.
    const plantRow = entries.find((e) => e.tableName === 'customer_site' && e.changes.customer)!;
    expect(plantRow.changes.customer!.new).toMatch(/^C-\d{5} DEMO Pune Precision Dies Pvt Ltd$/);
    expect(plantRow.recordLabel).toMatch(/^Plant C-\d{5}\/0\d DEMO Pune Precision Dies — /);
    const request = entries.find((e) => e.tableName === 'change_request' && e.changes['requested by'])!;
    expect(request.changes['requested by']!.new).toBe('DEMO Sales');
    const decided = entries.find((e) => e.tableName === 'change_request' && e.changes['decided at']?.new)!;
    expect(decided.changes['decided at']!.new).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/);
  });

  it('Permissions — View only sees customers but cannot add or change one', async () => {
    expect((await get(view, '/customers')).statusCode).toBe(200);
    expect((await post(view, '/customers', customerBody('DEMO V', gstin('27', 'AAACV9014F')))).statusCode).toBe(403);
    expect((await post(view, `/customers/${puneId}/status`, { status: 'blocked', reason: 'x' })).statusCode).toBe(403);
  });
});
