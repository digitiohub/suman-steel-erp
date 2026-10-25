// C04 / V04 — Editing can never make two masters of one unregistered party (review of 24 Oct 2026):
// after a rename, a new plant or a new address, the party must not be "the same party" as another one by
// the form's rule (name + state + city or PIN). The change is refused and nothing is saved.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';
import { address, customerBody, gstin, plant, vendorBody } from './partyFixtures.js';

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
const unregCustomer = (name: string, city: string, pin: string) => customerBody(name, null, [plant(`${name} — ${city}`, { billing: address(city, pin) })]);
const twin = /^This would make it the same party as C-\d{5} DEMO Rename One: an unregistered or overseas customer with the same name, state and country in the same city or PIN\./;

describe('C04 / V04 — Editing never makes two masters of one unregistered party', () => {
  it('C04 — Renaming an unregistered customer to the name of another in the same city is refused; another name is saved', async () => {
    expect((await send('POST', '/customers', unregCustomer('DEMO Rename One', 'Pune', '411026'))).statusCode).toBe(201);
    const two = await send('POST', '/customers', unregCustomer('DEMO Rename Two', 'Pune', '411026'));
    expect(two.statusCode).toBe(201);
    const id = two.json().id;
    const refused = await send('PUT', `/customers/${id}`, { legalName: 'DEMO Rename One Pvt Ltd' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().fields.legalName).toMatch(twin);
    expect((await send('GET', `/customers/${id}`)).json().customer.legalName).toBe('DEMO Rename Two');
    expect((await send('PUT', `/customers/${id}`, { legalName: 'DEMO Rename Three' })).statusCode).toBe(200);
  });

  it('C04 — A new plant or a new address in the city of a same-named unregistered customer is refused, and nothing is saved', async () => {
    const mumbai = await send('POST', '/customers', unregCustomer('DEMO Rename One', 'Mumbai', '400002'));
    expect(mumbai.statusCode, JSON.stringify(mumbai.json())).toBe(201);
    const id = mumbai.json().id;
    const plantRes = await send('POST', `/customers/${id}/plants`, plant('DEMO Rename One — Pune Plant', { billing: address('Pune', '411026') }));
    expect(plantRes.statusCode).toBe(400);
    expect(plantRes.json().fields['plant.billing.city']).toMatch(twin);
    const full = (await send('GET', `/customers/${id}`)).json().customer;
    expect(full.plants).toHaveLength(1);
    const addr = await send('POST', `/customers/${id}/plants/${full.plants[0].id}/addresses`, { kind: 'delivery', address: { line1: 'Gate 2', city: 'Pimpri', pincode: '411026' } });
    expect(addr.statusCode).toBe(400);
    expect(addr.json().fields['address.city']).toMatch(twin);
    expect((await send('GET', `/customers/${id}`)).json().customer.plants[0].addresses).toHaveLength(full.plants[0].addresses.length);
    // Another city and PIN is still another place for the same customer.
    expect((await send('POST', `/customers/${id}/plants/${full.plants[0].id}/addresses`, { kind: 'delivery', address: { line1: 'Gate 3', city: 'Thane', pincode: '400601' } })).statusCode).toBe(201);
  });

  it('V04 — Renaming an unregistered vendor, or giving it an address, that makes it the same as another is refused', async () => {
    const at = (city: string, pin: string) => ({ address: { line1: 'Shed 1', city, pincode: pin } });
    expect((await send('POST', '/vendors', vendorBody('DEMO Rename Works', null, ['grinding'], at('Pune', '411026')))).statusCode).toBe(201);
    const other = await send('POST', '/vendors', vendorBody('DEMO Other Works', null, ['grinding'], at('Pune', '411026')));
    expect(other.statusCode).toBe(201);
    const id = other.json().id;
    const refused = await send('PUT', `/vendors/${id}`, vendorBody('DEMO Rename Works', null, ['grinding']));
    expect(refused.statusCode).toBe(400);
    expect(refused.json().fields.legalName).toMatch(/^This would make it the same party as V-\d{5} DEMO Rename Works: an unregistered or overseas vendor/);
    expect((await send('GET', `/vendors/${id}`)).json().vendor.legalName).toBe('DEMO Other Works');
    const nashik = await send('POST', '/vendors', vendorBody('DEMO Rename Works', null, ['grinding'], at('Nashik', '422010')));
    expect(nashik.statusCode).toBe(201);
    const addr = await send('POST', `/vendors/${nashik.json().id}/addresses`, at('Pune', '411099'));
    expect(addr.statusCode).toBe(400);
    expect(addr.json().fields['address.city']).toMatch(/^This would make it the same party as V-\d{5} DEMO Rename Works/);
  });

  it('C04 — Registered customers are untouched: the GSTIN decides, so the same name is a warning only', async () => {
    expect((await send('POST', '/customers', customerBody('DEMO Rename Registered', gstin('27', 'AAACR8001R')))).statusCode).toBe(201);
    const b = await send('POST', '/customers', customerBody('DEMO Rename Registered B', gstin('27', 'AAACR8002R')));
    expect((await send('PUT', `/customers/${b.json().id}`, { legalName: 'DEMO Rename Registered' })).statusCode).toBe(200);
  });
});
