// The Tally connector's logic, with nothing to install: talking to the ERP and to Tally are two small functions handed in,
// so the same code runs on the office computer and in the tests against a pretend Tally.
//
//   every round:  heartbeat → ask for vouchers → post each to Tally → report each result → now and then, send Tally's ledgers
// Tally is reached on this computer only (its XML/HTTP port, usually 9000). The ERP never reaches in.
// [PENDING TL03] The request and response shapes are proven against a TEST copy of the real company before anything goes Live.

export interface Erp {
  post<T = Record<string, unknown>>(path: string, body: unknown): Promise<{ status: number; json: T }>;
}
export type TallyCall = (xml: string) => Promise<string>;
export interface Round {
  claimed: number;
  sent: number;
  failed: number;
  ledgersSent: number | null;
  note: string | null;
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml: string, name: string) => decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1]?.trim() ?? '');
const num = (xml: string, name: string) => Number(tag(xml, name) || '0');

/** Tally's answer to an import: taken, or refused with its own words. */
export function parseImportResponse(xml: string): { ok: boolean; error: string | null; ref: string | null } {
  const created = num(xml, 'CREATED') + num(xml, 'ALTERED') + num(xml, 'CANCELLED');
  const errors = num(xml, 'ERRORS');
  const lineErrors = [...xml.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/g)].map((m) => decode(m[1]!.trim()));
  if (created >= 1 && errors === 0) return { ok: true, error: null, ref: tag(xml, 'LASTVCHID') || null };
  const exc = tag(xml, 'EXCEPTIONS');
  return { ok: false, error: (lineErrors.join(' ') || (errors ? `Tally reported ${errors} error(s) and made nothing.` : exc && exc !== '0' ? 'Tally raised an exception.' : 'Tally did not say it made the voucher.')).slice(0, 900), ref: null };
}

/** The ledgers of a Tally "export collection" reply: name, group and closing balance as Tally gives it (credit positive). */
export function parseLedgers(xml: string): { name: string; parent: string; balance?: string }[] {
  const out: { name: string; parent: string; balance?: string }[] = [];
  for (const m of xml.matchAll(/<LEDGER\b[^>]*\bNAME="([^"]*)"[^>]*>([\s\S]*?)<\/LEDGER>/g)) {
    const parent = tag(m[2]!, 'PARENT');
    const bal = tag(m[2]!, 'CLOSINGBALANCE').replace(/,/g, '');
    if (!parent) continue;
    out.push({ name: decode(m[1]!), parent, ...(/^-?\d+(\.\d{1,2})?$/.test(bal) ? { balance: bal.includes('.') ? bal : `${bal}.00` } : {}) });
  }
  return out;
}

export const ledgersRequest = (company: string): string =>
  `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>ERP Ledgers</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>${company.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</SVCURRENTCOMPANY></STATICVARIABLES>` +
  `<TDL><TDLMESSAGE><COLLECTION NAME="ERP Ledgers"><TYPE>Ledger</TYPE><FETCH>NAME, PARENT, CLOSINGBALANCE</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;

/** One round of work. `sendLedgers` is true when it is time to refresh Tally's ledgers and balances. */
export async function runRound(o: { erp: Erp; tally: TallyCall; company: string; version: string; sendLedgers: boolean; limit?: number }): Promise<Round> {
  const round: Round = { claimed: 0, sent: 0, failed: 0, ledgersSent: null, note: null };
  await o.erp.post('/tally/connector/heartbeat', { connectorVersion: o.version, tallyVersion: 'TallyPrime', tallyCompany: o.company });
  const claim = await o.erp.post<{ vouchers?: { id: number; xml: string }[]; note?: string; error?: string }>('/tally/connector/claim', { tallyCompany: o.company, limit: o.limit ?? 10 });
  if (claim.status !== 200) {
    round.note = claim.json.error ?? `The ERP answered ${claim.status}.`;
    return round;
  }
  round.note = claim.json.note ?? null;
  for (const v of claim.json.vouchers ?? []) {
    round.claimed += 1;
    let reply: { ok: boolean; error: string | null; ref: string | null };
    try {
      reply = parseImportResponse(await o.tally(v.xml));
    } catch (err) {
      // Tally was not reached: report it, never guess. The voucher stays with the connector until a person settles it or it is reported.
      reply = { ok: false, error: `Tally could not be reached: ${(err as Error).message}`.slice(0, 900), ref: null };
    }
    await o.erp.post('/tally/connector/result', { id: v.id, ok: reply.ok, tallyRef: reply.ref, error: reply.error });
    if (reply.ok) round.sent += 1;
    else round.failed += 1;
  }
  if (o.sendLedgers) {
    const ledgers = parseLedgers(await o.tally(ledgersRequest(o.company)));
    for (let i = 0; i < ledgers.length; i += 5000) await o.erp.post('/tally/connector/masters', { ledgers: ledgers.slice(i, i + 5000) });
    round.ledgersSent = ledgers.length;
  }
  return round;
}
