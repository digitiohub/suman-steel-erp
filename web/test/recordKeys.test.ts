// A screen of one record is keyed by that record, so opening another record never reuses the form
// state of the one before (review of 24 Oct 2026: a freight contract form kept A's values while saving to B).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

describe('Screens — a form always starts from its own record', () => {
  it('Forms — every routed record screen, new-record screen and import screen in App.tsx has its own key', () => {
    const app = readFileSync(path.join(src, 'App.tsx'), 'utf8');
    const routed = app.split('\n').filter((l) => /return \{ page: <(Customer|Vendor|Import)\w*Screen\b/.test(l) && !/<(Customers|Vendors)Screen\b/.test(l));
    expect(routed.length).toBeGreaterThan(8);
    expect(routed.filter((l) => !/ key=/.test(l))).toEqual([]);
  });

  it('Forms — the freight contract form is keyed by the contract it changes', () => {
    const vendors = readFileSync(path.join(src, 'screens/Vendors.tsx'), 'utf8');
    expect(vendors).toMatch(/<ContractForm\s+key=\{editing === 'new' \? 'new' : editing\.id\}/);
  });
});
