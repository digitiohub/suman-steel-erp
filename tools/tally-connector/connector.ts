// Runs on the office computer that has TallyPrime open. Needs Node 24 and nothing else:
//   ERP_URL=https://erp.example.com CONNECTOR_KEY=tck_… TALLY_COMPANY="Exact Company Name" node tools/tally-connector/connector.ts
// Optional: TALLY_URL (default http://127.0.0.1:9000), POLL_SECONDS (default 60), LEDGER_MINUTES (default 5).
// The key comes from the ERP (Finance › Tally connection). Keep it out of shared folders and chat.

import { runRound, type Erp } from './lib.ts';

const VERSION = '1.0.0';
const need = (name: string): string => {
  const v = process.env[name];
  if (!v) {
    console.error(`Set ${name} first (see tools/tally-connector/README.md).`);
    process.exit(2);
  }
  return v;
};
const erpUrl = need('ERP_URL').replace(/\/$/, '');
const key = need('CONNECTOR_KEY');
const company = need('TALLY_COMPANY');
const tallyUrl = process.env.TALLY_URL ?? 'http://127.0.0.1:9000';
const pollMs = Number(process.env.POLL_SECONDS ?? 60) * 1000;
const ledgerMs = Number(process.env.LEDGER_MINUTES ?? 5) * 60_000;

const erp: Erp = {
  async post(path, body) {
    const res = await fetch(`${erpUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as never };
  },
};
const tally = async (xml: string): Promise<string> => {
  const res = await fetch(tallyUrl, { method: 'POST', headers: { 'content-type': 'text/xml' }, body: xml });
  return res.text();
};

let lastLedgers = 0;
for (;;) {
  const due = Date.now() - lastLedgers >= ledgerMs;
  try {
    const r = await runRound({ erp, tally, company, version: VERSION, sendLedgers: due });
    if (r.ledgersSent !== null) lastLedgers = Date.now();
    if (r.claimed || r.note || r.ledgersSent !== null) console.log(new Date().toISOString(), JSON.stringify(r));
  } catch (err) {
    console.error(new Date().toISOString(), 'Round failed:', (err as Error).message);
  }
  await new Promise((r) => setTimeout(r, pollMs));
}
