// Demo data lock (owner, 13 Oct 2026): with ERP_ENV=test or live the server
// refuses to start, and alerts the Owners, if any customer, vendor or product
// name starts with "DEMO ".

import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { DemoDataOnRealServer } from '../src/demoLock.js';
import { startServer } from '../src/start.js';
import { makeTestApp, type TestApp } from './helpers.js';

let t: TestApp;

beforeAll(async () => {
  t = await makeTestApp();
});
afterAll(() => t.close());

// A free port from the system: a random number could be a port already in use by another connection.
let freePort = 0;
beforeAll(async () => {
  freePort = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
});

function env(erpEnv: string | undefined): NodeJS.ProcessEnv {
  return { DATABASE_URL: t.databaseUrl, APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PORT: String(freePort), HOST: '127.0.0.1', ERP_ENV: erpEnv };
}

async function alerts(): Promise<string[]> {
  const { rows } = await t.pool.query(`SELECT message FROM erp.owner_alert WHERE kind = 'demo_data_on_real_server' ORDER BY id`);
  return rows.map((r) => r.message as string);
}

describe('Demo lock', () => {
  it('Demo lock — ERP_ENV must be dev, demo, test or live', () => {
    expect(() => loadConfig(env('production'))).toThrow(/ERP_ENV must be dev, demo, test or live/);
    expect(loadConfig(env(undefined)).erpEnv).toBe('dev');
  });

  it('Demo lock — a live server with no demo rows starts', async () => {
    const app = await startServer(env('live'), { logger: false });
    await app.close();
  });

  it.each(['test', 'live'])('Demo lock — with ERP_ENV=%s the server refuses to start when a "DEMO " customer exists, and alerts the Owners', async (erpEnv) => {
    await t.pool.query(`
      WITH c AS (INSERT INTO erp.customer (legal_name, is_unregistered, state_code) VALUES ('DEMO Left Behind ${erpEnv}', true, '27') RETURNING id),
           s AS (INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'Main', 'advance' FROM c RETURNING id)
      INSERT INTO erp.address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'x', 'Pune', '27', '411001' FROM s`);
    const before = (await alerts()).length;
    await expect(startServer(env(erpEnv), { logger: false })).rejects.toThrow(DemoDataOnRealServer);
    const after = await alerts();
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatch(new RegExp(`The ${erpEnv} server did not start: .*customer “DEMO Left Behind`));
  });

  it('Demo lock — a "DEMO " vendor or product grade name also stops it', async () => {
    await t.pool.query(`UPDATE erp.customer SET legal_name = 'Real Name ' || id WHERE legal_name LIKE 'DEMO %'`);
    await t.pool.query(`UPDATE erp.customer_site SET plant_name = 'Main ' || id WHERE plant_name LIKE 'DEMO %'`);
    await expect(startServer(env('live'), { logger: false }).then((a) => a.close())).resolves.toBeUndefined();
    await t.pool.query(`INSERT INTO erp.vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('DEMO Vendor', ARRAY[erp.list_entry_id('vendor_type', 'Broker')], true, '27')`);
    await expect(startServer(env('live'), { logger: false })).rejects.toThrow(/vendor “DEMO Vendor”/);
    await t.pool.query(`UPDATE erp.vendor SET legal_name = 'Real Vendor' WHERE legal_name = 'DEMO Vendor'`);
    await t.pool.query(`INSERT INTO erp.grade (code, material_code, description) VALUES ('X1', 'TOOL', 'DEMO grade')`);
    await expect(startServer(env('test'), { logger: false })).rejects.toThrow(/product grade “X1”/);
  });

  it('Demo lock — on dev and demo servers demo rows are allowed', async () => {
    for (const e of ['dev', 'demo']) {
      const app = await startServer(env(e), { logger: false });
      await app.close();
    }
  });
});
