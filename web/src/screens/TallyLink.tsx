// Phase 6, first slice — the Tally link. Three screens: the connection (settings, connector keys, TEST → Live), the queue of
// vouchers (purchase bills and debit notes) and the ERP-against-Tally check. TallyPrime stays the books of account; these
// screens show what was sent, what Tally said, and where the two sides differ. The server checks every permission.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem, SummaryBanner } from '../ui';

interface Status {
  connection: { tallyCompany: string | null; enabled: boolean; mode: 'test' | 'live'; proven: boolean; provenOn: string | null; provenBy: string | null; provenNote: string | null; purchaseLedgerId: number | null; purchaseReturnLedgerId: number | null; salesLedgerId: number | null; salesReturnLedgerId: number | null; bankLedgerId: number | null; cashLedgerId: number | null; tdsReceivableLedgerId: number | null; writeoffLedgerId: number | null };
  connector: { lastSeen: string; online: boolean; version: string | null; tallyVersion: string | null; tallyCompany: string | null } | null;
  keys: { id: number; label: string; prefix: string; createdOn: string; createdBy: string; revoked: boolean; revokeReason: string | null }[];
  counts: { pending: number; claimed: number; sent: number; failed: number; needsLook: number };
  ledgers: { id: number; name: string }[];
}

const link = (to: string, text: string) => (
  <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
    {text}
  </a>
);

/** The ledgers the vouchers need, chosen once on the connection. */
const LEDGER_KEYS = [
  ['purchaseLedgerId', 'Purchase ledger', 'The Tally ledger a bill’s goods are debited to.'],
  ['purchaseReturnLedgerId', 'Purchase return ledger', 'Where a debit note credits them.'],
  ['salesLedgerId', 'Sales ledger', 'The ledger an invoice’s goods are credited to.'],
  ['salesReturnLedgerId', 'Sales return ledger', 'Where a credit note debits them.'],
  ['bankLedgerId', 'Bank ledger', 'Receipts and payments by bank.'],
  ['cashLedgerId', 'Cash ledger', 'Receipts and payments in cash.'],
  ['tdsReceivableLedgerId', 'TDS receivable ledger', 'The TDS a customer deducts from a payment.'],
  ['writeoffLedgerId', 'Write-off ledger', 'Small differences, bank charges and cash discounts written off an invoice.'],
] as const;

export function TallyConnectionScreen({ isOwner }: { isOwner: boolean }) {
  const [s, setS] = useState<Status | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string | boolean> & { tallyCompany: string; enabled: boolean }>({ tallyCompany: '', enabled: false });
  const [label, setLabel] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await api<Status>('GET', '/tally/status');
      setS(r);
      setForm({ tallyCompany: r.connection.tallyCompany ?? '', enabled: r.connection.enabled, ...Object.fromEntries(LEDGER_KEYS.map(([k]) => [k, r.connection[k] ? String(r.connection[k]) : ''])) });
    } catch (err) {
      setProblem(message(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!s) return <Problem message={problem ?? 'Loading…'} />;
  const c = s.connection;
  return (
    <div className="view">
      <p className="muted">
        TallyPrime stays your books of account. The ERP sends it each posted purchase bill and debit note, and reads its ledgers and balances back. A small connector program on the office computer that has Tally does the talking; this page issues its key. <HowToButton slug="tally-connection" />
      </p>
      <SummaryBanner
        label="Vouchers"
        items={[
          { label: 'Waiting for the connector', value: s.counts.pending, tone: 'orange' },
          { label: 'With the connector', value: s.counts.claimed, tone: 'lavender' },
          { label: 'In Tally', value: s.counts.sent, tone: 'green' },
          { label: 'Tally refused', value: s.counts.failed, tone: 'red' },
        ]}
        note={s.counts.needsLook ? `${s.counts.needsLook} voucher(s) have been with the connector for over 10 minutes: check them in Tally.` : 'Open the voucher queue to see each one.'}
      />
      <p className="small">{link('/tally/vouchers', 'Voucher queue')} · {link('/tally/reconciliation', 'ERP against Tally')} · {link('/tally-ledgers', 'Tally ledgers')} · {link('/gst-ledgers', 'GST ledgers')}</p>

      <Card title="The connector" wide>
        <Facts>
          <Fact label="Connector">
            {s.connector ? <Badge kind={s.connector.online ? 'ok' : 'warn'}>{s.connector.online ? 'Online' : 'Not heard from lately'}</Badge> : <Badge kind="off">Never connected</Badge>}{' '}
            {s.connector ? <span className="small muted">last heard {s.connector.lastSeen}</span> : null}
          </Fact>
          <Fact label="Tally">{s.connector ? `${s.connector.tallyVersion ?? 'version not given'} · company “${s.connector.tallyCompany ?? '—'}”` : '—'}</Fact>
          <Fact label="Mode">
            <Badge kind={c.mode === 'live' ? 'ok' : 'info'}>{c.mode === 'live' ? 'Live: the real company' : 'TEST: a copy of the company'}</Badge>{' '}
            {c.proven ? <span className="small muted">proven {c.provenOn} by {c.provenBy}: {c.provenNote}</span> : <span className="small muted">not proven yet</span>}
          </Fact>
        </Facts>
        {isOwner ? (
          <div className="row">
            {c.mode === 'test' && !c.proven ? (
              <ReasonAction label="Record that the TEST copy matched" placeholder="What did you compare? (for example: a month of bills and balances)" kind="primary" onConfirm={(note) => api('POST', '/tally/prove', { note }).then(() => (toast.success('Recorded. The link may now go Live.'), load()))} />
            ) : null}
            {c.mode === 'test' && c.proven ? (
              <ConfirmAction label="Switch to Live" title="Send vouchers to the real Tally company?" description="From now on posted bills and debit notes go to the company your connector is on. Make sure that is the real company, not the test copy." confirmLabel="Yes, go Live" onConfirm={() => api('POST', '/tally/mode', { mode: 'live' }).then(() => (toast.success('The link is Live.'), load()))} />
            ) : null}
            {c.mode === 'live' ? <ActButton label="Back to TEST" run={() => api('POST', '/tally/mode', { mode: 'test' }).then(load)} /> : null}
          </div>
        ) : null}
      </Card>

      {isOwner ? (
        <Card title="Settings" wide>
          <Section title="Which Tally company and which ledgers" aside="A different company name starts again on TEST and needs a new proof">
            <FormField label="Exact name of the Tally company" required hint="As it appears in Tally’s Select Company list. The connector refuses to send into any other company.">
              <input type="text" name="tallyCompany" value={form.tallyCompany} onChange={(e) => setForm({ ...form, tallyCompany: e.target.value })} />
            </FormField>
            {LEDGER_KEYS.map(([k, label, hint]) => (
              <FormField key={k} label={label} hint={hint}>
                <select name={k} value={String(form[k] ?? '')} onChange={(e) => setForm({ ...form, [k]: e.target.value })}>
                  <option value="">Choose…</option>
                  {s.ledgers.map((l) => (<option key={l.id} value={l.id}>{l.name}</option>))}
                </select>
              </FormField>
            ))}
            <label className="row">
              <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Switch the link on (the connector is handed vouchers only while this is ticked)
            </label>
          </Section>
          <ActButton label="Save the settings" kind="primary" run={() => api('PUT', '/tally/connection', { ...form, ...Object.fromEntries(LEDGER_KEYS.map(([k]) => [k, form[k] ? Number(form[k]) : null])) }).then(() => (toast.success('Saved.'), load()))} />
          <p className="small muted">The vendor’s own Tally ledger is linked on its Vendor page; the GST, freight and round-off ledgers on the {link('/gst-ledgers', 'GST ledgers')} page and in Company settings.</p>
        </Card>
      ) : null}

      {isOwner ? (
        <Card title="Connector keys" wide>
          <p className="small muted">The connector on the office computer proves itself with a key. The key is shown once, here, and only a fingerprint is kept. Revoke a key the moment a computer is lost or replaced.</p>
          {newKey ? (
            <div className="notice-warn" role="status">
              <strong>Copy this key now: it will never be shown again.</strong>
              <div>
                <code>{newKey}</code>
              </div>
              <div className="row">
                <button type="button" className="primary" onClick={() => void navigator.clipboard?.writeText(newKey).then(() => toast.success('Copied.'))}>
                  Copy the key
                </button>
                <button type="button" className="secondary" onClick={() => setNewKey(null)}>
                  I have saved it
                </button>
              </div>
            </div>
          ) : null}
          <table className="list">
            <thead>
              <tr><th>Computer</th><th>Key</th><th>Issued</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {s.keys.map((k) => (
                <tr key={k.id}>
                  <td data-label="Computer">{k.label}</td>
                  <td data-label="Key"><code>{k.prefix}…</code></td>
                  <td data-label="Issued">{k.createdOn} by {k.createdBy}</td>
                  <td data-label="Status">{k.revoked ? <Badge kind="off">Revoked: {k.revokeReason}</Badge> : <Badge kind="ok">Active</Badge>}</td>
                  <td>{k.revoked ? null : <ReasonAction label="Revoke" kind="danger" placeholder="Why is it revoked?" onConfirm={(reason) => api('POST', `/tally/keys/${k.id}/revoke`, { reason }).then(load)} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <input type="text" name="keyLabel" aria-label="Name of the computer" placeholder="Name of the computer, for example Office PC" value={label} onChange={(e) => setLabel(e.target.value)} />
            <ActButton label="Issue a key" kind="primary" run={async () => {
              try {
                const r = await api<{ key: string }>('POST', '/tally/keys', { label });
                setNewKey(r.key);
                setLabel('');
                await load();
              } catch (err) {
                throw err instanceof ApiError ? err : new Error('Could not issue the key.');
              }
            }} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}

interface VoucherRow {
  id: number;
  voucherType: string;
  voucherNumber: string;
  date: string;
  party: string;
  amount: string;
  status: string;
  statusLabel: string;
  attempts: number;
  lastError: string | null;
  sentMode: string | null;
  sentAt: string | null;
  needsLook: boolean;
}
const STATUS_KIND: Record<string, 'plain' | 'ok' | 'warn' | 'info' | 'off'> = { pending: 'info', claimed: 'warn', sent: 'ok', failed: 'warn' };

export function TallyVouchersScreen({ canAct }: { canAct: boolean }) {
  const [version, setVersion] = useState(0);
  const done = () => setVersion((n) => n + 1);
  return (
    <>
      <p className="muted">
        Every posted purchase bill and debit note becomes one voucher here, in the same step, and is sent to Tally once. <HowToButton slug="tally-vouchers" />
      </p>
      <ListPage<VoucherRow>
        key={version}
        endpoint="/tally/vouchers"
        dataKey="vouchers"
        noun={['voucher', 'vouchers']}
        searchHint="Search by voucher number or vendor"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'pending', label: 'Waiting for the connector' }, { value: 'claimed', label: 'With the connector' }, { value: 'needs_look', label: 'Needs a look' }, { value: 'failed', label: 'Tally refused it' }, { value: 'sent', label: 'In Tally' }] }]}
        columns={[
          { key: 'voucher', label: 'Voucher', render: (r) => <span><code>{r.voucherNumber}</code> <span className="small muted">{r.voucherType}</span></span> },
          { key: 'party', label: 'Vendor', render: (r) => r.party },
          { key: 'amount', label: 'Amount', as: 'num', render: (r) => rupees(r.amount) },
          { key: 'status', label: 'Status', render: (r) => (
            <span>
              <Badge kind={r.needsLook ? 'warn' : (STATUS_KIND[r.status] ?? 'plain')}>{r.needsLook ? 'Needs a look' : r.statusLabel}</Badge>
              {r.status === 'sent' ? <div className="small muted">{r.sentMode === 'live' ? 'Live' : 'TEST'} · {r.sentAt}</div> : null}
              {r.lastError ? <div className="small">{r.lastError}</div> : null}
            </span>
          ) },
          { key: 'actions', label: '', render: (r) => (
            <span onClick={(e) => e.stopPropagation()}>
              {canAct && r.status === 'failed' ? <ActButton label="Send again" kind="primary" run={() => api('POST', `/tally/vouchers/${r.id}/retry`, {}).then(done)} /> : null}
              {canAct && r.needsLook ? (
                <>
                  <ReasonAction label="It is in Tally" placeholder="Where did you see it in Tally?" onConfirm={(reason) => api('POST', `/tally/vouchers/${r.id}/settle`, { inTally: true, reason }).then(done)} />
                  <ReasonAction label="It is not in Tally" placeholder="What did you check?" onConfirm={(reason) => api('POST', `/tally/vouchers/${r.id}/settle`, { inTally: false, reason }).then(done)} />
                </>
              ) : null}
            </span>
          ) },
        ]}
        open={() => '/tally/vouchers'}
        greyed={(r) => r.status === 'sent'}
      />
    </>
  );
}

interface RecRow {
  vendorId: number;
  code: string;
  vendor: string;
  ledger: string;
  erpBalance: string;
  tallyBalance: string | null;
  difference: string | null;
  asOf: string | null;
  matches: boolean;
}

export function TallyReconciliationScreen() {
  const [data, setData] = useState<{ rows: RecRow[]; matched: number; different: number; unknown: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<typeof data>('GET', '/tally/reconciliation').then(setData).catch((e) => setProblem(message(e)));
  }, []);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <div className="view">
      <p className="muted">
        What the ERP says you owe each vendor, set beside what Tally says on that vendor’s ledger. The two are compared, never merged. <HowToButton slug="tally-reconciliation" />
      </p>
      <SummaryBanner
        label="Vendors"
        items={[
          { label: 'Match', value: data.matched, tone: 'green' },
          { label: 'Differ', value: data.different, tone: 'red' },
          { label: 'Tally balance not received', value: data.unknown, tone: 'orange' },
        ]}
        note="Until vendor payments are built in the ERP, a bill you have paid in Tally will show as a difference."
      />
      <Card title="Vendors linked to a Tally ledger" wide>
        {data.rows.length === 0 ? <p className="muted">No vendor is linked to a Tally ledger yet: link them on the Vendor page.</p> : null}
        <table className="list">
          <thead>
            <tr><th>Vendor</th><th>Tally ledger</th><th>ERP says</th><th>Tally says</th><th>Difference</th><th /></tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.vendorId}>
                <td data-label="Vendor">{r.vendor}</td>
                <td data-label="Tally ledger">{r.ledger}</td>
                <td data-label="ERP says">{rupees(r.erpBalance)}</td>
                <td data-label="Tally says">{r.tallyBalance === null ? '—' : rupees(r.tallyBalance)}{r.asOf ? <div className="small muted">as of {r.asOf}</div> : null}</td>
                <td data-label="Difference">{r.difference === null ? '—' : rupees(r.difference)}</td>
                <td>{r.difference === null ? <Badge kind="off">Not received</Badge> : r.matches ? <Badge kind="ok">Matches</Badge> : <Badge kind="warn">Differs</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
