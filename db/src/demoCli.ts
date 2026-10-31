// Command line: `npm run demo:load` (see demoLoad.ts and docs/ops/demo_data.md).

import pg from 'pg';
import { DemoRefused, loadDemo } from './demoLoad.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();
try {
  const r = await loadDemo(client);
  console.log(`Demo data loaded into ${r.database}: ${r.customers} customers (${r.plants} plants), ${r.vendors} vendors, ${r.freightContracts} freight contracts, ${r.requisitions} requisitions, ${r.purchaseOrders} purchase orders.`);
} catch (err) {
  console.error(err instanceof DemoRefused ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
