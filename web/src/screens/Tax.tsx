// Tax masters (Phase 2b1): company settings (G01, G13), HSN / SAC codes and
// their dated GST rates (G04–G06), and charges with the CA's confirmation
// (G07, G08, G10, G11, Purchase F01). The server checks every permission; the
// buttons only follow what it says each person may do.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { useForm } from '../masters/form';
import { CheckIn, SelectIn, TextIn } from '../masters/inputs';
import { ActButton, Badge, changedSinceOpened, FormField, Fields, History, ListPage, problemText, ProblemNote, ReasonAction, Section, Tabs, when , Fact, Facts } from '../masters/kit';
import { dayText, GST_RATES, ledgerOptions, rateLabel, todayInIndia, useCodeChoices, useLedgerChoices } from '../masters/tax';
import { navigate } from '../router';
import { Card, Notice, Problem } from '../ui';

const RATE_OPTIONS = [{ value: '', label: 'Choose…' }, ...GST_RATES.map((r) => ({ value: r.replace(/\.?0+$/, '') || '0', label: rateLabel(r) }))];

function Crumb({ to, label, current }: { to: string; label: string; current: string }) {
  return (
    <div className="small muted">
      <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
        {label}
      </a>{' '}
      / <code>{current}</code>
    </div>
  );
}

// ---------- company settings (G01, G13) ----------

interface Company {
  name: string;
  gstin: string;
  stateCode: string;
  stateName: string;
  roundOffLedgerId: number | null;
  roundOffLedger: string | null;
  gstLedgersRateWise: boolean;
}

export function CompanyScreen() {
  const [data, setData] = useState<{ company: Company; may: { edit: boolean; history: boolean } } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const ledgers = useLedgerChoices();
  const f = useForm({ name: '', roundOffLedgerId: '', gstLedgersRateWise: false }, (v): Record<string, string> => (v.name.trim() ? {} : { name: 'Enter the company name.' }));
  const load = useCallback(async () => {
    try {
      const r = await api<{ company: Company; may: { edit: boolean; history: boolean } }>('GET', '/company');
      setData(r);
      f.replace({ name: r.company.name, roundOffLedgerId: r.company.roundOffLedgerId ? String(r.company.roundOffLedgerId) : '', gstLedgersRateWise: r.company.gstLedgersRateWise });
    } catch (err) {
      setProblem(message(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const c = data.company;
  const details = (
    <>
      <Facts>
        <Fact label={"GSTIN"}>
          <code>{c.gstin}</code> <span className="small muted">— set when the system was set up; never typed by staff (G01)</span>
        </Fact>
        <Fact label={"Our state"}>
          {c.stateName} ({c.stateCode}) <span className="small muted">— taken from the GSTIN</span>
        </Fact>
      </Facts>
      {data.may.edit ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            f.setSubmitted(true);
            if (Object.keys(f.clientErrors).length) return;
            setProblem(null);
            try {
              await api('PUT', '/company', { name: f.value.name, roundOffLedgerId: f.value.roundOffLedgerId ? Number(f.value.roundOffLedgerId) : null, gstLedgersRateWise: f.value.gstLedgersRateWise });
              setNotice('Company settings saved.');
              setVersion((n) => n + 1);
              await load();
            } catch (err) {
              if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
              setProblem(problemText(err));
            }
          }}
        >
          <Section title="Settings">
            <TextIn f={f} path="name" label="Company name" required wide />
            <Fields>
              <SelectIn f={f} path="roundOffLedgerId" label="Round-off ledger (Tally)" options={ledgerOptions(ledgers, 'Not set')} hint="Bills are rounded to the nearest rupee (50 paise and above up); the difference posts here (G13)." />
            </Fields>
            <CheckIn f={f} path="gstLedgersRateWise" label="Our GST ledgers in Tally are kept rate-wise (Input CGST 9%, Input CGST 2.5% …)" hint="Then each GST head is linked once per rate on the GST ledgers screen." />
          </Section>
          <Problem message={problem} />
          <div className="form-actions">
            <button type="submit" className="primary">
              Save settings
            </button>
          </div>
        </form>
      ) : (
        <Facts>
          <Fact label={"Company name"}>{c.name}</Fact>
          <Fact label={"Round-off ledger"}>{c.roundOffLedger ?? <Badge kind="missing">Not set</Badge>}</Fact>
          <Fact label={"GST ledgers"}>{c.gstLedgersRateWise ? 'Rate-wise' : 'One ledger per head'}</Fact>
        </Facts>
      )}
    </>
  );
  return (
    <div className="view">
      {notice ? <Notice>{notice}</Notice> : null}
      <Card title={c.name} wide>
        {data.may.history ? (
          <Tabs
            tabs={[
              { key: 'details', label: 'Details', content: details },
              { key: 'history', label: 'History', content: <History key={version} endpoint="/company/history" /> },
            ]}
          />
        ) : (
          details
        )}
      </Card>
    </div>
  );
}

// ---------- HSN / SAC codes (G04–G06) ----------

interface CodeRow {
  id: number;
  code: string;
  kind: 'HSN' | 'SAC';
  description: string;
  status: 'provisional' | 'verified';
  isActive: boolean;
  statusReason: string | null;
  rateToday: string | null;
  rateLines: number;
  /** A proposed rate change waits for an Owner or the Accounts head (owner, 26 Oct 2026). */
  rateWaiting: boolean;
  usedBy: number;
}

function CodeStatus({ c }: { c: { status: string; isActive: boolean; statusReason: string | null } }) {
  if (!c.isActive) return <Badge kind="off" title={c.statusReason ?? undefined}>Inactive</Badge>;
  return c.status === 'verified' ? <Badge kind="ok">Verified</Badge> : <Badge kind="warn" title="No usable rate until verified (G06)">Provisional</Badge>;
}

export function HsnCodesScreen({ canEdit, canImport }: { canEdit: boolean; canImport: boolean }) {
  return (
    <ListPage<CodeRow>
      endpoint="/hsn-codes"
      dataKey="codes"
      noun={['code', 'codes']}
      searchHint="Search by code or description"
      filters={[
        { key: 'kind', label: 'Kind', options: [{ value: '', label: 'HSN and SAC' }, { value: 'HSN', label: 'HSN (goods)' }, { value: 'SAC', label: 'SAC (services)' }] },
        { key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'provisional', label: 'Provisional' }, { value: 'verified', label: 'Verified' }, { value: 'inactive', label: 'Inactive' }] },
      ]}
      columns={[
        { key: 'code', label: 'Code', render: (r) => <code>{r.code}</code> },
        { key: 'kind', label: 'Kind', render: (r) => r.kind },
        { key: 'description', label: 'Description', render: (r) => r.description },
        {
          key: 'rate',
          label: 'GST rate today',
          render: (r) => (
            <>
              {r.status === 'verified' ? rateLabel(r.rateToday) : r.rateToday ? <span className="muted">{rateLabel(r.rateToday)} (not usable yet)</span> : '—'}
              {r.rateWaiting ? (
                <>
                  {' '}
                  <Badge kind="warn">Rate change waiting</Badge>
                </>
              ) : null}
            </>
          ),
        },
        { key: 'status', label: 'Status', render: (r) => <CodeStatus c={r} /> },
        { key: 'used', label: 'Used by', render: (r) => (r.usedBy ? `${r.usedBy} charges / stock items` : '') },
      ]}
      open={(r) => `/hsn-codes/${r.id}`}
      greyed={(r) => !r.isActive}
      defaultSort="code"
      actions={
        <>
          {canImport ? (
            <button type="button" className="secondary" onClick={() => navigate('/import/hsn-codes')}>
              Import codes
            </button>
          ) : null}
          {canEdit ? (
            <button type="button" className="primary" onClick={() => navigate('/hsn-codes/new')}>
              Add a code
            </button>
          ) : null}
        </>
      }
    />
  );
}

export function HsnNewScreen() {
  const f = useForm({ code: '', kind: 'HSN', description: '', rate: '', from: '' }, (v) => {
    const e: Record<string, string> = {};
    const code = v.code.replace(/[\s.]/g, '');
    if (!code) e.code = 'Enter the code.';
    else if (v.kind === 'HSN' && !/^(\d{4}|\d{6}|\d{8})$/.test(code)) e.code = 'An HSN code has 4, 6 or 8 digits.';
    else if (v.kind === 'SAC' && !/^\d{6}$/.test(code)) e.code = 'A SAC code has 6 digits.';
    if (!v.description.trim()) e.description = 'Enter the description.';
    if (v.rate && !v.from) e.from = 'Enter the date this rate starts.';
    if (v.from && !v.rate) e.rate = 'Choose the GST rate.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="card card-wide"
      onSubmit={async (e) => {
        e.preventDefault();
        f.setSubmitted(true);
        if (Object.keys(f.clientErrors).length) return;
        setProblem(null);
        try {
          const r = await api<{ id: number }>('POST', '/hsn-codes', { ...f.value, rate: f.value.rate || null, from: f.value.from || null });
          navigate(`/hsn-codes/${r.id}`);
        } catch (err) {
          if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
          setProblem(problemText(err));
        }
      }}
    >
      <Section title="HSN / SAC code">
        <Fields>
          <SelectIn f={f} path="kind" label="Kind" required options={[{ value: 'HSN', label: 'HSN — goods' }, { value: 'SAC', label: 'SAC — services' }]} />
          <TextIn f={f} path="code" label="Code" required size="sm" inputMode="numeric" placeholder={f.value.kind === 'SAC' ? '996511' : '7228'} hint="HSN: 4, 6 or 8 digits. SAC: 6 digits." />
        </Fields>
        <TextIn f={f} path="description" label="Description" required wide />
      </Section>
      <Section title="First GST rate (optional)">
        <p className="small muted">A new code is provisional: its rate is not used on any document until an Owner or the Accounts head verifies the code and approves the rate (G05, G06).</p>
        <Fields>
          <SelectIn f={f} path="rate" label="GST rate" options={RATE_OPTIONS} />
          <FormField label="From" error={f.error('from')}>
            <input type="date" name="from" value={f.value.from} onChange={(e) => f.set('from', e.target.value)} onBlur={() => f.touch('from')} />
          </FormField>
        </Fields>
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button type="submit" className="primary">
          Save code
        </button>
        <button type="button" className="secondary" onClick={() => navigate('/hsn-codes')}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface CodeView {
  code: CodeRow & { verifiedBy: string | null; verifiedAt: string | null; createdBy: string | null; createdAt: string; importBatchId: number | null; version: string };
  rates: RateLine[];
  may: { edit: boolean; approve: boolean; withdraw: boolean; history: boolean };
}

interface RateLine {
  id: number;
  rate: string;
  from: string;
  to: string | null;
  createdBy: string | null;
  createdAt: string;
  /** Proposed by tax.edit; usable once tax.approve approves it; withdrawn by an Owner with a reason (owner, 26 Oct 2026). */
  status: 'proposed' | 'usable' | 'withdrawn';
  approvedBy: string | null;
  approvedAt: string | null;
  withdrawnBy: string | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
  /** The kind of document that uses the line, if any: then it is never withdrawn. */
  usedBy: string | null;
}

function RateStatus({ r }: { r: RateLine }) {
  if (r.status === 'withdrawn')
    return (
      <>
        <Badge kind="off">Withdrawn</Badge>
        <div className="small muted">
          by {r.withdrawnBy}, {when(r.withdrawnAt!)}: {r.withdrawReason}
        </div>
      </>
    );
  if (r.status === 'proposed') return <Badge kind="warn" title="Used on documents only once an Owner or the Accounts head approves it">Waiting for approval</Badge>;
  return (
    <>
      <Badge kind="ok">Usable</Badge>
      {r.approvedBy ? <div className="small muted">approved by {r.approvedBy}</div> : null}
    </>
  );
}

export function HsnViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<CodeView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(async () => {
    try {
      setData(await api('GET', `/hsn-codes/${id}`));
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const { code: c, rates, may } = data;
  const done = (text: string) => async () => {
    setNotice(text);
    setVersion((n) => n + 1);
    await reload();
  };
  const details = (
    <>
      <Facts>
        <Fact label={"Kind"}>{c.kind === 'HSN' ? 'HSN — goods' : 'SAC — services'}</Fact>
        <Fact label={"Description"}>{c.description}</Fact>
        <Fact label={"Status"}>
          <CodeStatus c={c} />{' '}
          {c.status === 'verified' ? (
            <span className="small muted">
              by {c.verifiedBy}, {when(c.verifiedAt!)}
            </span>
          ) : (
            <span className="small muted">no usable rate until an Owner or the Accounts head verifies it (G06)</span>
          )}
          {!c.isActive && c.statusReason ? <div className="small muted">{c.statusReason}</div> : null}
        </Fact>
        <Fact label={"Added"}>
          {when(c.createdAt)}
          {c.createdBy ? ` by ${c.createdBy}` : ''}
          {c.importBatchId ? ` (import #${c.importBatchId})` : ''}
        </Fact>
      </Facts>
      {may.edit ? <EditDescription id={c.id} description={c.description} onDone={done('Description saved.')} /> : null}
    </>
  );
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <Crumb to="/hsn-codes" label="HSN / SAC codes" current={c.code} />
          <h2>
            {c.kind} {c.code}
          </h2>
          <div>
            <CodeStatus c={c} />
          </div>
        </div>
        {may.edit || may.approve ? (
          <div className="view-actions">
            {may.approve && c.status === 'provisional' && c.isActive ? <ActButton label="Verify" kind="primary" run={() => api('POST', `/hsn-codes/${c.id}/verify`, { version: c.version }).then(done(`${c.kind} ${c.code} verified: its rates are now used on documents.`))} /> : null}
            {!may.edit ? null : c.isActive ? (
              <ReasonAction label="Deactivate" placeholder="Why? e.g. entered by mistake" onConfirm={(reason) => api('POST', `/hsn-codes/${c.id}/deactivate`, { reason }).then(done(`${c.kind} ${c.code} deactivated.`))} />
            ) : (
              <ActButton label="Make active" run={() => api('POST', `/hsn-codes/${c.id}/activate`, {}).then(done(`${c.kind} ${c.code} is active again.`))} />
            )}
          </div>
        ) : null}
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      <Card title="GST rates" wide>
        <p className="small muted">
          A rate change is a new line from its date; the line before ends the day before once the change is approved. Sales and Accounts propose a rate; an Owner or the Accounts head makes it usable. Lines are never edited or
          removed; an Owner may withdraw a wrong line with a reason while no document uses it (G04, G05).
        </p>
        <table className="list" aria-label="GST rate lines">
          <thead>
            <tr>
              <th>GST rate</th>
              <th>From</th>
              <th>To</th>
              <th>Entered</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.id} className={r.status === 'withdrawn' ? 'greyed' : undefined}>
                <td>{r.status === 'withdrawn' ? <s>{rateLabel(r.rate)}</s> : <strong>{rateLabel(r.rate)}</strong>}</td>
                <td>{dayText(r.from)}</td>
                <td>{r.status !== 'usable' ? '' : r.to ? dayText(r.to) : <span className="muted">until changed</span>}</td>
                <td className="small muted">
                  {r.createdBy ?? 'import'}, {when(r.createdAt)}
                </td>
                <td>
                  <RateStatus r={r} />
                </td>
                <td>
                  {may.approve && r.status === 'proposed' ? (
                    <ActButton label="Approve" kind="primary" run={() => api('POST', `/hsn-codes/${c.id}/rates/${r.id}/approve`, { version: c.version }).then(done(`${rateLabel(r.rate)} from ${dayText(r.from)} approved: it is used on documents from that date.`))} />
                  ) : null}
                  {may.withdraw && !r.usedBy && (r.status === 'proposed' || (r.status === 'usable' && !r.to)) ? (
                    <ReasonAction
                      label="Withdraw"
                      confirmLabel="Withdraw rate line"
                      placeholder="Why? e.g. wrong date entered"
                      onConfirm={(reason) => api('POST', `/hsn-codes/${c.id}/rates/${r.id}/withdraw`, { reason, version: c.version }).then(done(`${rateLabel(r.rate)} from ${dayText(r.from)} withdrawn. It stays in the list with your reason.`))}
                    />
                  ) : null}
                </td>
              </tr>
            ))}
            {rates.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  No rate yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {!may.edit || !c.isActive ? null : rates.some((r) => r.status === 'proposed') ? (
          <p className="small muted">A rate change is waiting for approval: one proposal at a time.</p>
        ) : (
          <AddRate id={c.id} onDone={(usable) => done(usable ? 'Rate change saved: it is used from its date.' : 'Rate change proposed: it is used only once an Owner or the Accounts head approves it.')()} />
        )}
        <RateOnDate id={c.id} version={version} />
      </Card>
      {may.history ? (
        <Card title="History" wide>
          <History key={version} endpoint={`/hsn-codes/${c.id}/history`} />
        </Card>
      ) : null}
      <Card title="Details" wide>
        {details}
      </Card>
    </div>
  );
}

function EditDescription({ id, description, onDone }: { id: number; description: string; onDone: () => Promise<void> }) {
  return <ReasonAction label="Change description" confirmLabel="Save description" placeholder={description} onConfirm={(d) => api('PUT', `/hsn-codes/${id}`, { description: d }).then(onDone)} />;
}

function AddRate({ id, onDone }: { id: number; onDone: (usable: boolean) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const f = useForm({ rate: '', from: '' }, (v) => {
    const e: Record<string, string> = {};
    if (!v.rate) e.rate = 'Choose the GST rate.';
    if (!v.from) e.from = 'Enter the date it starts.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Add a rate change
      </button>
    );
  return (
    <div className="add-box">
      <Fields>
        <SelectIn f={f} path="rate" label="New GST rate" required options={RATE_OPTIONS} />
        <FormField label="From" required error={f.error('from')}>
          <input type="date" name="from" value={f.value.from} onChange={(e) => f.set('from', e.target.value)} onBlur={() => f.touch('from')} />
        </FormField>
      </Fields>
      <Problem message={problem} />
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={Object.keys(f.clientErrors).length > 0}
          onClick={async () => {
            setProblem(null);
            try {
              const saved = await api<{ usable: boolean }>('POST', `/hsn-codes/${id}/rates`, f.value);
              setOpen(false);
              f.replace({ rate: '', from: '' });
              await onDone(saved.usable);
            } catch (err) {
              if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
              setProblem(problemText(err));
            }
          }}
        >
          Save rate change
        </button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** "Rate on a date": what a document of that date would get (gst_rate_on) — nothing for a provisional code (G05, G06). */
/** `version` changes after each action on the page, so the answer is asked again (a rate approved or withdrawn). */
function RateOnDate({ id, version }: { id: number; version: number }) {
  const [date, setDate] = useState(todayInIndia());
  const [answer, setAnswer] = useState<{ date: string; label: string | null; why: string | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!date) return;
    let live = true;
    api<{ date: string; label: string | null; why: string | null }>('GET', `/hsn-codes/${id}/rate-on?date=${date}`)
      .then((r) => live && (setAnswer(r), setProblem(null)))
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id, date, version]);
  return (
    <div className="rate-on">
      <FormField label="Rate on a date">
        <input type="date" name="rateOn" value={date} onChange={(e) => setDate(e.target.value)} />
      </FormField>
      <Problem message={problem} />
      {answer ? (
        <p className="rate-on-answer" aria-live="polite">
          {answer.label ? (
            <>
              On {dayText(answer.date)}: <strong>{answer.label}</strong>
              {answer.why ? <span className="small muted"> {answer.why}</span> : null}
            </>
          ) : (
            <>
              On {dayText(answer.date)}: <Badge kind="missing">No usable rate</Badge> <span className="small">{answer.why}</span>
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

// ---------- charges (G07, G08, G10, G11, F01) ----------

interface ChargeRow {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string;
  code: string;
  name: string;
  sacId: number;
  sacCode: string;
  sacDescription: string;
  rateToday: string | null;
  appliesTo: 'purchase' | 'sales' | 'both';
  addToLandedCost: boolean;
  itcBlocked: boolean;
  reverseCharge: boolean;
  purchaseLedgerId: number | null;
  purchaseLedger: string | null;
  salesLedgerId: number | null;
  salesLedger: string | null;
  isActive: boolean;
  statusReason: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  caNote: string | null;
  caDate: string | null;
}

const USE_WORDS: Record<ChargeRow['appliesTo'], string> = { purchase: 'Purchase', sales: 'Sales', both: 'Purchase and sales' };

function CaBadge({ c }: { c: Pick<ChargeRow, 'confirmedAt' | 'caNote' | 'caDate'> }) {
  return c.confirmedAt ? (
    <Badge kind="ok" title={`${c.caNote ?? ''} (${dayText(c.caDate)})`}>
      Confirmed by the CA
    </Badge>
  ) : (
    <Badge kind="warn">Waiting for the CA</Badge>
  );
}

function ticks(c: ChargeRow): string {
  return [c.addToLandedCost ? 'Landed cost' : 'Expense', c.itcBlocked ? 'GST not claimable' : null, c.reverseCharge ? 'Reverse charge' : null].filter(Boolean).join(' · ');
}

export function ChargesScreen({ canEdit, canImport }: { canEdit: boolean; canImport: boolean }) {
  const [waiting, setWaiting] = useState<number | null>(null);
  useEffect(() => {
    api<{ waitingForCa: number }>('GET', '/charges?pageSize=5')
      .then((r) => setWaiting(r.waitingForCa))
      .catch(() => setWaiting(null));
  }, []);
  return (
    <>
      {waiting ? (
        <p className="notice-warn" role="status">
          {waiting === 1 ? '1 charge is' : `${waiting} charges are`} still waiting for the CA: their SAC and GST treatment are not locked yet (G08).
        </p>
      ) : null}
      <ListPage<ChargeRow>
        endpoint="/charges"
        dataKey="charges"
        noun={['charge', 'charges']}
        searchHint="Search by code, name or SAC"
        filters={[{ key: 'waiting', label: 'CA', options: [{ value: '', label: 'All' }, { value: 'yes', label: 'Waiting for the CA' }, { value: 'no', label: 'Confirmed by the CA' }] }]}
        columns={[
          { key: 'code', label: 'Code', render: (r) => <code>{r.code}</code> },
          { key: 'name', label: 'Charge', render: (r) => r.name },
          { key: 'sac', label: 'SAC', render: (r) => <code>{r.sacCode}</code> },
          { key: 'rate', label: 'GST rate today', render: (r) => rateLabel(r.rateToday) },
          { key: 'use', label: 'Used on', render: (r) => USE_WORDS[r.appliesTo] },
          { key: 'ticks', label: 'Treatment', render: (r) => <span className="small">{ticks(r)}</span> },
          { key: 'ca', label: 'CA', render: (r) => <CaBadge c={r} /> },
          { key: 'status', label: 'Status', render: (r) => (r.isActive ? '' : <Badge kind="off">Inactive</Badge>) },
        ]}
        open={(r) => `/charges/${r.id}`}
        greyed={(r) => !r.isActive}
        defaultSort="code"
        actions={
          <>
            {canImport ? (
              <button type="button" className="secondary" onClick={() => navigate('/import/charges')}>
                Import charges
              </button>
            ) : null}
            {canEdit ? (
              <button type="button" className="primary" onClick={() => navigate('/charges/new')}>
                Add a charge
              </button>
            ) : null}
          </>
        }
      />
    </>
  );
}

interface ChargeForm {
  code: string;
  name: string;
  sacId: string;
  appliesTo: string;
  addToLandedCost: boolean;
  itcBlocked: boolean;
  reverseCharge: boolean;
  purchaseLedgerId: string;
  salesLedgerId: string;
}

export function ChargeFormScreen({ id }: { id?: number }) {
  const isNew = id === undefined;
  const sacs = useCodeChoices('SAC');
  const ledgers = useLedgerChoices();
  const [locked, setLocked] = useState(false);
  const f = useForm<ChargeForm>({ code: '', name: '', sacId: '', appliesTo: 'purchase', addToLandedCost: true, itcBlocked: false, reverseCharge: false, purchaseLedgerId: '', salesLedgerId: '' }, (v) => {
    const e: Record<string, string> = {};
    if (isNew && !/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(v.code.trim())) e.code = 'A charge code has 2 to 20 letters, digits or dashes, for example FRT.';
    if (!v.name.trim()) e.name = 'Enter the charge’s name.';
    if (!v.sacId) e.sacId = 'Choose the SAC code.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [current, setCurrent] = useState<{ sacCode: string; sacDescription: string } | null>(null);
  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (isNew) return;
    api<{ charge: ChargeRow }>('GET', `/charges/${id}`)
      .then(({ charge: c }) => {
        if (!live) return;
        setLocked(Boolean(c.confirmedAt));
        setCurrent({ sacCode: c.sacCode, sacDescription: c.sacDescription });
        f.replace({ code: c.code, name: c.name, sacId: String(c.sacId), appliesTo: c.appliesTo, addToLandedCost: c.addToLandedCost, itcBlocked: c.itcBlocked, reverseCharge: c.reverseCharge, purchaseLedgerId: c.purchaseLedgerId ? String(c.purchaseLedgerId) : '', salesLedgerId: c.salesLedgerId ? String(c.salesLedgerId) : '' });
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);
  const v = f.value;
  const sacOptions = [{ value: '', label: 'Choose…' }, ...sacs.map((s) => ({ value: String(s.id), label: `${s.code} — ${s.description}${s.rateToday ? ` (${rateLabel(s.rateToday)})` : ''}` }))];
  if (current && !sacs.some((s) => String(s.id) === v.sacId) && v.sacId) sacOptions.push({ value: v.sacId, label: `${current.sacCode} — ${current.sacDescription}` });
  return (
    <form
      className="card card-wide"
      onSubmit={async (e) => {
        e.preventDefault();
        f.setSubmitted(true);
        if (Object.keys(f.clientErrors).length) return;
        setProblem(null);
        const body = {
          code: v.code,
          name: v.name,
          sacId: Number(v.sacId),
          appliesTo: v.appliesTo,
          addToLandedCost: v.addToLandedCost,
          itcBlocked: v.itcBlocked,
          reverseCharge: v.reverseCharge,
          purchaseLedgerId: v.purchaseLedgerId && v.appliesTo !== 'sales' ? Number(v.purchaseLedgerId) : null,
          salesLedgerId: v.salesLedgerId && v.appliesTo !== 'purchase' ? Number(v.salesLedgerId) : null,
        };
        try {
          if (isNew) {
            const r = await api<{ id: number }>('POST', '/charges', body);
            navigate(`/charges/${r.id}`);
          } else {
            await api('PUT', `/charges/${id}`, body);
            navigate(`/charges/${id}`);
          }
        } catch (err) {
          if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
          setProblem(problemText(err));
        }
      }}
    >
      <Section title="Charge">
        {locked ? <p className="notice-warn">Confirmed by the CA: the SAC, where it is used, “GST not claimable” and “Reverse charge” stay as confirmed until an Owner reopens the charge (G08).</p> : null}
        <Fields>
          {isNew ? <TextIn f={f} path="code" label="Code" required upper size="sm" placeholder="FRT" hint="Never changes later." /> : <FormField label="Code"><code>{v.code}</code></FormField>}
          <TextIn f={f} path="name" label="Name" required wide />
        </Fields>
        {locked ? (
          <Facts>
            <Fact label={"SAC"}>{current ? `${current.sacCode} — ${current.sacDescription}` : ''}</Fact>
            <Fact label={"Used on"}>{USE_WORDS[v.appliesTo as ChargeRow['appliesTo']]}</Fact>
            <Fact label={"GST"}>{[v.itcBlocked ? 'GST not claimable' : 'GST claimable', v.reverseCharge ? 'reverse charge' : null].filter(Boolean).join(', ')}</Fact>
          </Facts>
        ) : (
          <>
            <Fields>
              <SelectIn f={f} path="sacId" label="SAC code" required options={sacOptions} hint="Only verified SAC codes. Its GST rate applies on purchases and sales alike (G07)." />
              <SelectIn f={f} path="appliesTo" label="Used on" required options={[{ value: 'purchase', label: 'Purchase' }, { value: 'sales', label: 'Sales' }, { value: 'both', label: 'Purchase and sales' }]} />
            </Fields>
            <CheckIn f={f} path="itcBlocked" label="GST not claimable" hint="The law blocks the credit (for example food): the bill is booked as an expense bill, GST included (G11, F02). Your CA decides." />
            <CheckIn f={f} path="reverseCharge" label="Reverse charge" hint="We pay the GST instead of the supplier (G10). Your CA decides which freight." />
          </>
        )}
        <CheckIn f={f} path="addToLandedCost" label="Add to landed cost" hint="Ticked: spread over the bill’s kg as stock cost. Not ticked: booked as an expense (Purchase F01)." />
      </Section>
      <Section title="Tally ledgers (TL04)">
        <Fields>
          {v.appliesTo !== 'sales' ? <SelectIn f={f} path="purchaseLedgerId" label="Purchase ledger" options={ledgerOptions(ledgers)} /> : null}
          {v.appliesTo !== 'purchase' ? <SelectIn f={f} path="salesLedgerId" label="Sales ledger" options={ledgerOptions(ledgers)} /> : null}
        </Fields>
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button type="submit" className="primary">
          Save charge
        </button>
        <button type="button" className="secondary" onClick={() => navigate(isNew ? '/charges' : `/charges/${id}`)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ChargeViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{ charge: ChargeRow; may: { edit: boolean; confirm: boolean; history: boolean } } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const reload = useCallback(async () => {
    try {
      setData(await api('GET', `/charges/${id}`));
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const { charge: c, may } = data;
  const done = (text: string) => async () => {
    setNotice(text);
    setVersion((n) => n + 1);
    await reload();
  };
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <Crumb to="/charges" label="Charges" current={c.code} />
          <h2>{c.name}</h2>
          <div>
            <CaBadge c={c} />
            {c.isActive ? null : <Badge kind="off" title={c.statusReason ?? undefined}>Inactive: {c.statusReason}</Badge>}
          </div>
        </div>
        <div className="view-actions">
          {may.edit ? (
            <button type="button" className="secondary" onClick={() => navigate(`/charges/${c.id}/edit`)}>
              Edit
            </button>
          ) : null}
          {may.confirm && !c.confirmedAt && !confirming ? (
            <button type="button" className="primary" onClick={() => setConfirming(true)}>
              Confirmed by the CA
            </button>
          ) : null}
          {may.confirm && c.confirmedAt ? (
            <ReasonAction label="Reopen" confirmLabel="Reopen charge" placeholder="Why? e.g. the CA changed the SAC" onConfirm={(reason) => api('POST', `/charges/${c.id}/reopen`, { reason, version: c.version }).then(done('Reopened: the charge can be changed, and waits for the CA again.'))} />
          ) : null}
          {may.edit ? (
            c.isActive ? (
              <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `/charges/${c.id}/deactivate`, { reason }).then(done('Charge deactivated.'))} />
            ) : (
              <ActButton label="Make active" run={() => api('POST', `/charges/${c.id}/activate`, {}).then(done('Charge active again.'))} />
            )
          ) : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {confirming ? <ConfirmByCa id={c.id} version={c.version} onCancel={() => setConfirming(false)} onDone={async () => (setConfirming(false), await done('Recorded as confirmed by the CA: the SAC and the GST settings are locked.')())} /> : null}
      <Card title="Details" wide>
        <Facts>
          <Fact label={"Code"}>
            <code>{c.code}</code>
          </Fact>
          <Fact label={"SAC"}>
            <code>{c.sacCode}</code> {c.sacDescription} · GST today {rateLabel(c.rateToday)}
          </Fact>
          <Fact label={"Used on"}>{USE_WORDS[c.appliesTo]}</Fact>
          <Fact label={"Add to landed cost"}>{c.addToLandedCost ? 'Yes — spread over the bill’s kg' : 'No — booked as an expense'}</Fact>
          <Fact label={"GST not claimable"}>{c.itcBlocked ? 'Yes — expense bill, GST included (G11)' : 'No'}</Fact>
          <Fact label={"Reverse charge"}>{c.reverseCharge ? 'Yes (G10)' : 'No'}</Fact>
          <Fact label={"Tally ledgers"}>{[c.purchaseLedger ? `Purchase: ${c.purchaseLedger}` : null, c.salesLedger ? `Sales: ${c.salesLedger}` : null].filter(Boolean).join(' · ') || 'Not linked'}</Fact>
          <Fact label={"CA"}>{c.confirmedAt ? `${c.caNote} — ${dayText(c.caDate)} (recorded by ${c.confirmedBy}, ${when(c.confirmedAt)})` : 'Waiting for the CA'}</Fact>
        </Facts>
      </Card>
      {may.history ? (
        <Card title="History" wide>
          <History key={version} endpoint={`/charges/${c.id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}

function ConfirmByCa({ id, version, onDone, onCancel }: { id: number; version: string; onDone: () => Promise<void>; onCancel: () => void }) {
  const f = useForm({ caNote: '', caDate: todayInIndia() }, (v) => {
    const e: Record<string, string> = {};
    if (!v.caNote.trim()) e.caNote = 'Write the CA’s name or a note.';
    if (!v.caDate) e.caDate = 'Enter the date the CA confirmed it.';
    return e;
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  return (
    <div className="card card-wide add-box">
      <h3>Confirmed by the CA</h3>
      <p className="small muted">Once recorded, the SAC, where the charge is used, “GST not claimable” and “Reverse charge” are locked. Only an Owner can reopen it, with a reason (G08).</p>
      <Fields>
        <TextIn f={f} path="caNote" label="CA’s name or note" required wide placeholder="CA R. Mehta, email of 20 Oct" />
        <FormField label="Date the CA confirmed" required error={f.error('caDate')}>
          <input type="date" name="caDate" value={f.value.caDate} max={todayInIndia()} onChange={(e) => f.set('caDate', e.target.value)} />
        </FormField>
      </Fields>
      {problem ? <ProblemNote text={problem} changed={changed} /> : null}
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          disabled={Object.keys(f.clientErrors).length > 0}
          onClick={async () => {
            setProblem(null);
            try {
              await api('POST', `/charges/${id}/confirm`, { ...f.value, version });
              await onDone();
            } catch (err) {
              if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
              setProblem(problemText(err));
              setChanged(changedSinceOpened(err));
            }
          }}
        >
          Record CA confirmation
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
