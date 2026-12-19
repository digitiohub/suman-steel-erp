// Phase 4a1 — the enquiry register (E01), "My follow-ups", and the sales settings with the M&G processes (E05, E11, E12,
// E15). The quotation: Quotations.tsx. Amounts travel as text; the server checks every permission.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { Badge, Fact, Facts, Fields, FormField, ListPage, rupees, Section, when } from '../masters/kit';
import { navigate } from '../router';
import { LogCall, LostBox, noParty, partyBody, PartyChooser, partyFromAddress, type Activity, type Party } from '../sales/common';
import { Card, Problem } from '../ui';

type Choices = { sources: { id: number; name: string }[]; lostReasons: { id: number; name: string }[]; salespeople: { id: number; name: string }[] };
export const ENQUIRY_KIND: Record<string, 'plain' | 'ok' | 'off' | 'info' | 'warn'> = { new: 'info', quoted: 'plain', negotiation: 'warn', won: 'ok', lost: 'off' };
const link = (to: string, text: React.ReactNode) => <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>{text}</a>;
const date = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`));

// ---------- enquiries ----------

interface EnquiryRow { id: number; party: string; partyKind: string; customerId: number | null; prospectId: number | null; sourceId: number; source: string; receivedAt: string; salespersonId: number; salesperson: string; items: string; status: string; statusLabel: string; lostReason: string | null; lostNote: string | null; competitorRate: string | null }

export function EnquiriesScreen({ canCreate }: { canCreate: boolean }) {
  const [choices, setChoices] = useState<Choices | null>(null);
  useEffect(() => {
    api<Choices>('GET', '/enquiries/choices').then(setChoices).catch(() => setChoices({ sources: [], lostReasons: [], salespeople: [] }));
  }, []);
  if (!choices) return <p className="muted">Loading…</p>;
  return (
    <>
      <p className="muted">Every enquiry with its source, from the first message to won or lost. A quotation made from it moves it along by itself. <HowToButton slug="enquiry" /></p>
      <ListPage<EnquiryRow>
        endpoint="/enquiries"
        dataKey="enquiries"
        noun={['enquiry', 'enquiries']}
        searchHint="Search by name or what was asked"
        filters={[
          { key: 'status', label: 'Status', options: [['', 'All'], ['open', 'Open'], ['new', 'New'], ['quoted', 'Quoted'], ['negotiation', 'Negotiation'], ['won', 'Won'], ['lost', 'Lost']].map(([value, label]) => ({ value: value!, label: label! })) },
          { key: 'source', label: 'Source', options: [{ value: '', label: 'All' }, ...choices.sources.map((s) => ({ value: String(s.id), label: s.name }))] },
          { key: 'mine', label: 'Whose', options: [{ value: '', label: 'Everyone’s' }, { value: 'yes', label: 'Mine' }] },
        ]}
        dateFilters={[{ key: 'from', label: 'Received from' }, { key: 'to', label: 'to' }]}
        columns={[
          { key: 'id', label: 'No.', render: (r) => <code>{r.id}</code>, narrow: true },
          { key: 'received', label: 'Received', render: (r) => when(r.receivedAt) },
          { key: 'party', label: 'Customer or prospect', render: (r) => <>{r.party} {r.partyKind === 'prospect' ? <Badge kind="info">Prospect</Badge> : null}</> },
          { key: 'items', label: 'Asked for', render: (r) => <span title={r.items}>{r.items.length > 70 ? `${r.items.slice(0, 70)}…` : r.items}</span> },
          { key: 'source', label: 'Source', render: (r) => r.source },
          { key: 'salesperson', label: 'Salesperson', render: (r) => r.salesperson },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={ENQUIRY_KIND[r.status]}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/enquiries/${r.id}`}
        greyed={(r) => r.status === 'lost'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/enquiries/new')}>New enquiry</button> : null}
      />
    </>
  );
}

export function EnquiryFormScreen({ id }: { id?: number }) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [party, setParty] = useState<Party>(noParty);
  const [f, setF] = useState({ sourceId: '', receivedAt: '', salespersonId: '', items: '' });
  const [quoted, setQuoted] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<Choices>('GET', '/enquiries/choices').then((c) => live && setChoices(c)).catch((e) => live && setProblem(message(e)));
    if (!id) partyFromAddress(window.location.search).then((p) => live && setParty(p)).catch(() => undefined);
    else
      api<{ enquiry: EnquiryRow; quotations: unknown[] }>('GET', `/enquiries/${id}`)
        .then(async ({ enquiry: e, quotations }) => {
          const p = await partyFromAddress(e.customerId ? `?customer=${e.customerId}` : `?prospect=${e.prospectId}`);
          if (!live) return;
          setParty(p);
          setQuoted(quotations.length > 0);
          setF({ sourceId: String(e.sourceId), receivedAt: '', salespersonId: String(e.salespersonId), items: e.items });
        })
        .catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [id]);
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const body = { ...partyBody(party), ...f };
      const eid = id ? (await api('PUT', `/enquiries/${id}`, body), id) : (await api<{ id: number }>('POST', '/enquiries', body)).id;
      if (file) await attach(eid, file).catch((err) => toast.error(`The enquiry is saved, but the file is not: ${message(err)}`));
      navigate(`/enquiries/${eid}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  if (!choices) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <section className="card card-wide">
      <p><HowToButton slug="enquiry" /></p>
      <Section title="Who asked">
        <PartyChooser value={party} onChange={setParty} error={errors.party} fixed={quoted} />
        <Fields>
          <FormField label="Where did it come from?" required error={errors.sourceId}>
            <select name="sourceId" value={f.sourceId} onChange={(e) => setF({ ...f, sourceId: e.target.value })}>
              <option value="">Choose…</option>
              {choices.sources.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
            </select>
          </FormField>
          <FormField label="Received" error={errors.receivedAt} hint={id ? 'Leave empty to keep the saved time.' : 'Leave empty for now.'}><input type="datetime-local" name="receivedAt" value={f.receivedAt} onChange={(e) => setF({ ...f, receivedAt: e.target.value })} /></FormField>
          <FormField label="Salesperson" error={errors.salespersonId}>
            <select name="salespersonId" value={f.salespersonId} onChange={(e) => setF({ ...f, salespersonId: e.target.value })}>
              <option value="">Me</option>
              {choices.salespeople.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
            </select>
          </FormField>
        </Fields>
      </Section>
      <Section title="What they asked for">
        <FormField label="Items" required error={errors.items} hint="Paste the customer’s message, or type the grades, sizes and quantities." wide><textarea name="items" rows={6} value={f.items} onChange={(e) => setF({ ...f, items: e.target.value })} /></FormField>
        {!id ? <FormField label="Their file (PDF, JPG, PNG or Excel, up to 5 MB)"><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></FormField> : null}
      </Section>
      <Problem message={problem} />
      <div className="row"><button type="button" className="primary" onClick={() => void save()}>Save the enquiry</button><button type="button" className="link-button" onClick={() => navigate(id ? `/enquiries/${id}` : '/enquiries')}>Cancel</button></div>
    </section>
  );
}

async function attach(enquiryId: number, file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  await api('POST', `/enquiries/${enquiryId}/documents`, { fileName: file.name, fileBase64: btoa(s) });
}

interface EnquiryDetail {
  enquiry: EnquiryRow;
  documents: { id: number; fileName: string; uploadedAt: string; uploadedBy: string }[];
  activities: Activity[];
  quotations: { id: number; number: string | null; revision: number; status: string; expired: boolean; date: string; grandTotal: string }[];
  rfqs: { id: number; number: string; status: string; asked: number; replied: number }[];
  may: { edit: boolean; quote: boolean; ask: boolean };
}
export function EnquiryViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<EnquiryDetail | null>(null);
  const [reasons, setReasons] = useState<Choices['lostReasons']>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => api<EnquiryDetail>('GET', `/enquiries/${id}`).then(setData).catch((e) => setProblem(message(e))), [id]);
  useEffect(() => {
    void load();
    api<Choices>('GET', '/enquiries/choices').then((c) => setReasons(c.lostReasons)).catch(() => setReasons([]));
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const e = data.enquiry;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{link('/enquiries', 'Enquiries')}</div>
          <h2>Enquiry {e.id} — {e.party}</h2>
          <div><Badge kind={ENQUIRY_KIND[e.status]}>{e.statusLabel}</Badge> <span className="small muted">{e.source} · {when(e.receivedAt)} · {e.salesperson}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="enquiry" />
          {data.may.quote ? <button type="button" className="primary" onClick={() => navigate(`/quotations/new?enquiry=${id}&${e.customerId ? `customer=${e.customerId}` : `prospect=${e.prospectId}`}`)}>Make a quotation</button> : null}
          {data.may.ask ? <button type="button" className="secondary" onClick={() => navigate(`/rfqs/new?enquiry=${id}`)}>Ask vendors</button> : null}
          {data.may.edit ? <button type="button" className="secondary" onClick={() => navigate(`/enquiries/${id}/edit`)}>Change</button> : null}
          <LogCall about={{ enquiryId: id }} onDone={load} />
          {data.may.edit ? <LostBox endpoint={`/enquiries/${id}/lost`} reasons={reasons} onDone={load} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      <Card title="What they asked for" wide>
        <p className="whitespace-pre-wrap">{e.items}</p>
        {e.status === 'lost' ? <Facts><Fact label="Lost because">{e.lostReason}{e.lostNote ? ` — ${e.lostNote}` : ''}</Fact><Fact label="Competitor’s rate">{e.competitorRate ? rupees(e.competitorRate) : '—'}</Fact></Facts> : null}
        {data.documents.length ? <ul>{data.documents.map((d) => (<li key={d.id}><a href={`/enquiry-documents/${d.id}/${encodeURIComponent(d.fileName)}`} target="_blank" rel="noreferrer">{d.fileName}</a> <span className="small muted">{d.uploadedBy}, {when(d.uploadedAt)}</span></li>))}</ul> : null}
        {data.may.edit ? <label className="small">Add a file: <input type="file" accept=".pdf,.jpg,.jpeg,.png,.xlsx" onChange={(ev) => { const x = ev.target.files?.[0]; ev.target.value = ''; if (x) attach(id, x).then(load).catch((err) => setProblem(err instanceof ApiError && err.fields.document ? err.fields.document : message(err))); }} /></label> : null}
      </Card>
      <Card title="Quotations" wide>
        {data.quotations.length === 0 ? <p className="muted">No quotation yet.</p> : (
          <ul>{data.quotations.map((q) => (<li key={q.id}>{link(`/quotations/${q.id}`, <code>{q.number ? `${q.number}${q.revision ? `-R${q.revision}` : ''}` : 'Draft'}</code>)} · {date(q.date)} · {q.expired ? 'expired' : q.status} · {rupees(q.grandTotal)}</li>))}</ul>
        )}
      </Card>
      {data.rfqs.length ? <Card title="Vendor RFQ" wide><ul>{data.rfqs.map((r) => (<li key={r.id}>{link(`/rfqs/${r.id}`, <code>{r.number}</code>)} · {r.replied} of {r.asked} replied{r.status === 'closed' ? ' · closed' : ''}</li>))}</ul></Card> : null}
      <Card title="Calls and follow-ups" wide><ActivityList rows={data.activities} onDone={load} /></Card>
    </div>
  );
}

// ---------- calls and follow-ups ----------

export function ActivityList({ rows, onDone }: { rows: Activity[]; onDone: () => void }) {
  if (rows.length === 0) return <p className="muted">Nothing logged yet.</p>;
  return (
    <table className="list">
      <thead><tr><th>When</th><th>What</th><th>Follow up</th></tr></thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.id}>
            <td data-label="When">{when(a.happenedAt)}<div className="small muted">{a.by}</div></td>
            <td data-label="What"><Badge>{a.kindLabel}</Badge> {a.note}</td>
            <td data-label="Follow up">{a.followUpOn ? (<>{date(a.followUpOn)} <span className="small muted">{a.followUpBy}</span> {a.doneAt ? <Badge kind="ok">Done</Badge> : <button type="button" className="secondary" onClick={() => void api('POST', `/follow-ups/${a.id}/done`).then(onDone).catch((e) => toast.error(message(e)))}>Done</button>}</>) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Customers with no enquiry, quotation or call for longer than the Owner's number of days (Sales settings). */
function QuietCustomers({ whose, only }: { whose: string; only: boolean }) {
  const [d, setD] = useState<{ customers: { id: number; name: string; lastContact: string; days: number; salesperson: string | null }[]; total: number; days: number } | null>(null);
  useEffect(() => {
    let live = true;
    api<NonNullable<typeof d>>('GET', `/follow-ups/silent?whose=${whose}`).then((r) => live && setD(r)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [whose]);
  if (!d || (d.total === 0 && !only)) return null;
  return (
    <details className="card" open={only || undefined} aria-label="Quiet customers">
      <summary><span className={only ? 'count' : undefined}>{d.total} quiet {d.total === 1 ? 'customer' : 'customers'}</span> <span className="small muted">nothing for more than {d.days} days</span></summary>
      <ul>{d.customers.map((c) => (<li key={c.id}>{link(`/customers/${c.id}`, c.name)} · last on {date(c.lastContact)} ({c.days} days){c.salesperson ? ` · ${c.salesperson}` : ''}</li>))}</ul>
    </details>
  );
}

export function FollowUpsScreen() {
  const read = () => new URLSearchParams(window.location.search);
  const [whose, setWhose] = useState(read().get('whose') === 'all' ? 'all' : 'mine');
  const [whenDue, setWhenDue] = useState(read().get('when') === 'all' ? 'all' : 'due');
  const [data, setData] = useState<{ followUps: Activity[]; today: string } | null>(null);
  const [party, setParty] = useState<Party>(noParty);
  const [calling, setCalling] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => api<{ followUps: Activity[]; today: string }>('GET', `/follow-ups?whose=${whose}&when=${whenDue}`).then((d) => (setData(d), setProblem(null))).catch((e) => setProblem(message(e))), [whose, whenDue]);
  useEffect(() => {
    void load();
  }, [load]);
  const chosen = party.customer ?? party.prospect;
  const quiet = read().get('show') === 'quiet';            // opened from the Home chip: its number is the quiet customers'
  return (
    <section className="card card-wide">
      <p className="muted">Who to call today. A follow-up is made by itself 2 working days after a quotation is sent and the day before it expires; two days late, the Owners get an alert. <HowToButton slug="follow-ups" /></p>
      <QuietCustomers whose={whose} only={quiet} />
      <div className="row">
        <label className="filter"><span className="small muted">Whose</span><select value={whose} onChange={(e) => setWhose(e.target.value)}><option value="mine">Mine</option><option value="all">Everyone’s</option></select></label>
        <label className="filter"><span className="small muted">When</span><select value={whenDue} onChange={(e) => setWhenDue(e.target.value)}><option value="due">Due today or late</option><option value="all">All open</option></select></label>
        <button type="button" className="primary" onClick={() => setCalling(!calling)}>Log a call</button>
      </div>
      {calling ? (
        <div className="card">
          <PartyChooser value={party} onChange={setParty} />
          {chosen ? <LogCall key={`${party.customer?.id ?? 'p'}${party.prospect?.id ?? ''}`} about={partyBody(party)} openAtStart onDone={() => (setCalling(false), setParty(noParty), toast.success('Saved.'), void load())} /> : <p className="small muted">Choose who called first.</p>}
        </div>
      ) : null}
      <Problem message={problem} />
      {!data ? <p className="muted">Loading…</p> : data.followUps.length === 0 ? <p className={quiet ? 'muted' : 'count muted'}>0 follow-ups: nothing to do{whenDue === 'due' ? ' today' : ''}.</p> : (
        <>
        <p className={quiet ? 'small muted' : 'count small muted'}>{data.followUps.length} {data.followUps.length === 1 ? 'follow-up' : 'follow-ups'}</p>
        <table className="list">
          <thead><tr><th>Due</th><th>Customer or prospect</th><th>What</th><th>Salesperson</th><th></th></tr></thead>
          <tbody>
            {data.followUps.map((a) => (
              <tr key={a.id}>
                <td data-label="Due">{date(a.followUpOn!)} {a.followUpOn! < data.today ? <Badge kind="warn">Late</Badge> : a.followUpOn === data.today ? <Badge kind="info">Today</Badge> : null}</td>
                <td data-label="Customer or prospect">{a.party}{a.phone ? <div className="small"><a href={`tel:${a.phone}`}>{a.phone}</a></div> : null}</td>
                <td data-label="What">{a.note} {a.quotationId ? link(`/quotations/${a.quotationId}`, 'Open the quotation') : a.enquiryId ? link(`/enquiries/${a.enquiryId}`, 'Open the enquiry') : null}</td>
                <td data-label="Salesperson">{a.followUpBy}</td>
                <td><button type="button" className="secondary" onClick={() => void api('POST', `/follow-ups/${a.id}/done`).then(load).catch((e) => setProblem(message(e)))}>Done</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        </>
      )}
    </section>
  );
}

// ---------- settings ----------

export interface Process { id: number; name: string; rateBasis: string; sellRate: string | null; costRate: string | null; faceRule: string | null; isActive: boolean; statusReason: string | null; chargeId: number | null }
export const MG_BASIS: Record<string, string> = { per_sq_inch: '₹ per sq inch', per_piece: '₹ per piece', per_kg: '₹ per kg' };
export const FACE_WORDS: Record<string, string> = { top: 'Top only', top_bottom: 'Top and bottom', all_six: 'All six faces' };
interface Settings { validityDays: number; marginLimitPct: string; allowWidthMm: string; allowLengthMm: string; allowThickMm: string; paymentTerms: string | null; deliveryTerms: string | null; freightTerms: string | null; otherTerms: string | null; gstRate: string; mgShapes: string[]; confidentialWords: string[] }
const MG_SHAPES: [string, string][] = [['FLAT', 'Flat'], ['SQUARE', 'Square'], ['PLATE', 'Plate'], ['BLOCK', 'Block']];

export function SalesSettingsScreen() {
  const [data, setData] = useState<{ settings: Settings; processes: Process[]; charges: { id: number; name: string }[]; may: { edit: boolean; cost: boolean } } | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [shapes, setShapes] = useState<string[]>([]);
  const [editing, setEditing] = useState<Process | 'new' | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api<NonNullable<typeof data>>('GET', '/sales/settings').then((d) => {
        const s = d.settings;
        setData(d);
        setShapes(s.mgShapes);
        setF({ ...Object.fromEntries(Object.entries(s).filter(([, v]) => !Array.isArray(v)).map(([k, v]) => [k, v === null ? '' : String(v)])), confidentialWords: s.confidentialWords.join(', ') });
      }).catch((e) => setProblem(message(e))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const edit = data.may.edit;
  const box = (key: string, label: string, hint?: string) => (
    <FormField label={label} error={errors[key]} hint={hint}><input type="text" name={key} inputMode="decimal" disabled={!edit} value={f[key] ?? ''} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></FormField>
  );
  const text = (key: string, label: string, hint?: string) => (
    <FormField label={label} error={errors[key]} hint={hint} wide><textarea name={key} rows={2} disabled={!edit} value={f[key] ?? ''} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></FormField>
  );
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      await api('PUT', '/sales/settings', { ...f, mgShapes: shapes, confidentialWords: (f.confidentialWords ?? '').split(',').map((w) => w.trim()).filter(Boolean) });
      toast.success('Saved. New quotations start with these.');
      await load();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <>
      <section className="card card-wide">
        <p className="muted">What every new quotation starts with. {edit ? 'Only an Owner changes these; each change is in the activity log.' : 'Only an Owner can change these.'} <HowToButton slug="sales-settings" /></p>
        <Section title="Quotation">
          <Fields>
            {box('validityDays', 'Valid for (days)', 'E05')}
            {box('marginLimitPct', 'Margin limit (%)', 'Below it, the quotation is still sent and the Owners get an alert.')}
            {box('silentDays', 'A customer is quiet after (days)', 'Then the customer is on the salesperson’s follow-up list.')}
            {box('gstRate', 'GST (%) of a size not in Products', 'A product uses its own HSN’s rate.')}
          </Fields>
        </Section>
        <Section title="Rough-size allowance (mm added to the finish size for machining)" aside="A customer’s own allowance comes first; a quotation or a line can change it">
          <Fields>{box('allowWidthMm', 'On the width')}{box('allowLengthMm', 'On the length')}{box('allowThickMm', 'On the thickness')}</Fields>
          <div className="row"><span className="small">Shapes that may be machined or ground:</span>{MG_SHAPES.map(([code, name]) => (<label key={code} className="check"><input type="checkbox" disabled={!edit} checked={shapes.includes(code)} onChange={(e) => setShapes(e.target.checked ? [...shapes, code] : shapes.filter((s) => s !== code))} /> {name}</label>))}<span className="small muted">Rounds, hexes, pipes, rings and structural sections never.</span></div>
        </Section>
        <Section title="Terms printed on a quotation">
          {text('paymentTerms', 'Payment')}{text('deliveryTerms', 'Delivery')}{text('freightTerms', 'Freight')}{text('otherTerms', 'Other')}
          {text('confidentialWords', 'Confidential words, with a comma between them (E13)', 'A quotation with one of these words is not sent until it is taken out, or an Owner allows it.')}
        </Section>
        <Problem message={problem} />
        {edit ? <button type="button" className="primary" onClick={() => void save()}>Save the settings</button> : null}
      </section>
      <Card title="Machining and grinding (M&G) processes" wide>
        <table className="list">
          <thead><tr><th>Process</th><th>Rate</th>{data.may.cost ? <th>Our cost</th> : null}<th>Faces counted</th><th>Invoiced as</th><th></th></tr></thead>
          <tbody>
            {data.processes.map((p) => (
              <tr key={p.id} className={p.isActive ? '' : 'greyed'}>
                <td data-label="Process">{p.name} {p.isActive ? null : <Badge kind="off" title={p.statusReason ?? undefined}>Off</Badge>}</td>
                <td data-label="Rate">{p.sellRate ? rupees(p.sellRate) : '—'} <span className="small muted">{MG_BASIS[p.rateBasis]}</span></td>
                {data.may.cost ? <td data-label="Our cost">{p.costRate ? rupees(p.costRate) : '—'}</td> : null}
                <td data-label="Faces counted">{p.rateBasis !== 'per_sq_inch' ? <span className="muted">Not needed</span> : p.faceRule ? FACE_WORDS[p.faceRule] : <Badge kind="warn">Face rule not set: cannot be sent</Badge>}</td>
                <td data-label="Invoiced as">{data.charges.find((c) => c.id === p.chargeId)?.name ?? <Badge kind="warn">Charge not chosen: cannot be invoiced</Badge>}</td>
                <td>{edit ? <button type="button" className="secondary" onClick={() => setEditing(p)}>Change</button> : null}</td>
              </tr>
            ))}
            {data.processes.length === 0 ? <tr><td colSpan={6} className="muted">No process yet.</td></tr> : null}
          </tbody>
        </table>
        {edit && !editing ? <button type="button" className="secondary" onClick={() => setEditing('new')}>Add a process</button> : null}
        {editing ? <ProcessForm key={editing === 'new' ? 'new' : editing.id} process={editing === 'new' ? null : editing} charges={data.charges} onDone={() => (setEditing(null), void load())} /> : null}
      </Card>
    </>
  );
}

function ProcessForm({ process, charges, onDone }: { process: Process | null; charges: { id: number; name: string }[]; onDone: () => void }) {
  const [f, setF] = useState({ name: process?.name ?? '', rateBasis: process?.rateBasis ?? 'per_sq_inch', sellRate: process?.sellRate ?? '', costRate: process?.costRate ?? '', chargeId: String(process?.chargeId ?? ''), faceRule: process?.faceRule ?? '', isActive: process?.isActive ?? true, statusReason: process?.statusReason ?? '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="send-box card" aria-label={process ? `Change ${process.name}` : 'New process'}>
      <Fields>
        <FormField label="Process" required error={errors.name}><input type="text" name="processName" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></FormField>
        <FormField label="Rate basis" required error={errors.rateBasis}><select name="processBasis" value={f.rateBasis} onChange={(e) => setF({ ...f, rateBasis: e.target.value })}>{Object.entries(MG_BASIS).map(([k, w]) => (<option key={k} value={k}>{w}</option>))}</select></FormField>
        <FormField label="Selling rate (₹)" error={errors.sellRate}><input type="text" name="processSell" inputMode="decimal" value={f.sellRate} onChange={(e) => setF({ ...f, sellRate: e.target.value })} /></FormField>
        <FormField label="Our cost (₹)" error={errors.costRate} hint="For the Owners’ margin only; never printed."><input type="text" name="processCost" inputMode="decimal" value={f.costRate} onChange={(e) => setF({ ...f, costRate: e.target.value })} /></FormField>
        <FormField label="Invoiced as" error={errors.chargeId} hint="The charge, with its SAC, this work is invoiced under."><select name="processCharge" value={f.chargeId} onChange={(e) => setF({ ...f, chargeId: e.target.value })}><option value="">Not chosen</option>{charges.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}</select></FormField>
        {f.rateBasis === 'per_sq_inch' ? (
          <FormField label="Faces counted" error={errors.faceRule} hint="The area is always the finish size."><select name="processFaces" value={f.faceRule} onChange={(e) => setF({ ...f, faceRule: e.target.value })}><option value="">Not set</option>{Object.entries(FACE_WORDS).map(([k, w]) => (<option key={k} value={k}>{w}</option>))}</select></FormField>
        ) : null}
      </Fields>
      {process ? <label className="check"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> In use</label> : null}
      {!f.isActive ? <FormField label="Why is it switched off?" required error={errors.statusReason}><input type="text" name="processReason" value={f.statusReason} onChange={(e) => setF({ ...f, statusReason: e.target.value })} /></FormField> : null}
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => api(process ? 'PUT' : 'POST', process ? `/sales/processes/${process.id}` : '/sales/processes', f).then(onDone).catch((err) => (setErrors(err instanceof ApiError ? err.fields : {}), setProblem(message(err))))}>Save the process</button>
        <button type="button" className="link-button" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

// ---------- a customer's own selling terms, on the customer's page ----------

export function SellingTerms({ customerId }: { customerId: number }) {
  type Rate = { processId: number; name: string; rateBasis: string; companyRate: string | null; ownRate: string | null };
  const [data, setData] = useState<{ terms: Record<string, string | null>; mgRates: Rate[]; may: { edit: boolean } } | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [rates, setRates] = useState<Record<number, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<NonNullable<typeof data>>('GET', `/customers/${customerId}/selling-terms`).then((d) => {
      if (!live) return;
      setData(d);
      setF(Object.fromEntries(Object.entries(d.terms).map(([k, v]) => [k, v ?? ''])));
      setRates(Object.fromEntries(d.mgRates.map((r) => [r.processId, r.ownRate ?? ''])));
    }).catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [customerId]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const edit = data.may.edit;
  const box = (key: string, label: string, wide = false) => <FormField label={label} error={errors[key]} wide={wide}><input type="text" name={`selling.${key}`} disabled={!edit} value={f[key] ?? ''} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></FormField>;
  return (
    <div>
      <p className="small muted">What this customer’s quotations start with. An empty box means the company’s own setting.</p>
      <Fields>{box('allowWidthMm', 'Allowance on the width (mm)')}{box('allowLengthMm', 'on the length (mm)')}{box('allowThickMm', 'on the thickness (mm)')}</Fields>
      {box('paymentTerms', 'Payment terms', true)}{box('deliveryTerms', 'Delivery terms', true)}{box('freightTerms', 'Freight terms', true)}{box('otherTerms', 'Other terms', true)}
      {data.mgRates.length ? <Fields>{data.mgRates.map((r) => (
        <FormField key={r.processId} label={`${r.name} (${MG_BASIS[r.rateBasis]})`} error={errors[`mgRates.${r.processId}`]} hint={`Company’s rate: ${r.companyRate ? rupees(r.companyRate) : 'not set'}`}><input type="text" name={`selling.mg.${r.processId}`} inputMode="decimal" disabled={!edit} value={rates[r.processId] ?? ''} onChange={(e) => setRates({ ...rates, [r.processId]: e.target.value })} /></FormField>
      ))}</Fields> : null}
      <Problem message={problem} />
      {edit ? <button type="button" className="primary" onClick={() => (setErrors({}), setProblem(null), api('PUT', `/customers/${customerId}/selling-terms`, { ...f, mgRates: data.mgRates.map((r) => ({ processId: r.processId, ownRate: rates[r.processId] ?? '' })) }).then(() => toast.success('Saved for this customer.')).catch((err) => (setErrors(err instanceof ApiError ? err.fields : {}), setProblem(message(err)))))}>Save the selling terms</button> : null}
    </div>
  );
}
