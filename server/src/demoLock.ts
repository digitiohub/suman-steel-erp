// Demo-data lock (owner, 13 Oct 2026): a real server — ERP_ENV=test (the
// office test server) or live — never holds demo rows. If any customer,
// plant, vendor or product grade name starts with "DEMO ", the server
// refuses to start and the Owners get an alert. See docs/ops/demo_data.md.

import type { Pool } from './db.js';
import type { ErpEnv } from './config.js';

export class DemoDataOnRealServer extends Error {}

export async function assertNoDemoData(pool: Pool, erpEnv: ErpEnv): Promise<void> {
  if (erpEnv !== 'test' && erpEnv !== 'live') return;
  const { rows } = await pool.query<{ kind: string; name: string }>('SELECT kind, name FROM erp.demo_rows() LIMIT 3');
  if (rows.length === 0) return;
  const total = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM erp.demo_rows()');
  const examples = rows.map((r) => `${r.kind} “${r.name}”`).join(', ');
  const message =
    `The ${erpEnv} server did not start: ${total.rows[0]!.n} record(s) of demo data were found (for example ${examples}). ` +
    'Demo data never belongs on a real server. Remove it, then start the server again.';
  await pool.query(
    `INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) SELECT 'demo_data_on_real_server', 'company', id, $1 FROM erp.company ORDER BY id LIMIT 1`,
    [message],
  );
  throw new DemoDataOnRealServer(message);
}
