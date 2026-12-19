// Shared by the sales screens (Phase 4a1): who a quotation, enquiry or call is for — a customer, or a prospect (E02).

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { FormField, Fields } from '../masters/kit';
import { PartyPicker, type PartyRef } from '../masters/party';
import { Problem } from '../ui';
import type { ReadLine } from './lines';

export interface Prospect { id: number; name: string; contactName: string | null; phone: string | null; email: string | null; city: string | null; stateCode: string | null; state: string | null; customerId: number | null; customer: string | null }
export interface Party { customer: PartyRef | null; prospect: Prospect | null }
export const noParty: Party = { customer: null, prospect: null };
export const partyBody = (p: Party) => ({ customerId: p.customer?.id ?? null, prospectId: p.prospect?.id ?? null });

/** Opens a page with the party of the record it came from already chosen: /quotations/new?customer=3 */
export async function partyFromAddress(search: string): Promise<Party> {
  const p = new URLSearchParams(search);
  const c = Number(p.get('customer'));
  const r = Number(p.get('prospect'));
  if (c) {
    const d = await api<{ customer: PartyRef & { legalName?: string; legal_name?: string } }>('GET', `/customers/${c}`);
    return { customer: { id: d.customer.id, code: d.customer.code, legalName: d.customer.legalName ?? d.customer.legal_name ?? '' }, prospect: null };
  }
  if (r) return { customer: null, prospect: (await api<{ prospect: Prospect }>('GET', `/prospects/${r}`)).prospect };
  return noParty;
}

export function PartyChooser({ value, onChange, error, fixed }: { value: Party; onChange: (p: Party) => void; error?: string; fixed?: boolean }) {
  const [kind, setKind] = useState<'customer' | 'prospect'>(value.prospect ? 'prospect' : 'customer');
  useEffect(() => {
    if (value.prospect) setKind('prospect');
    else if (value.customer) setKind('customer');
  }, [value]);
  if (fixed) return <div className="field"><span className="field-label">Customer</span><div className="picked">{value.customer?.legalName ?? value.prospect?.name}</div></div>;
  return (
    <div>
      <div className="row" role="radiogroup" aria-label="Who is it for">
        <label className="check"><input type="radio" name="partyKind" checked={kind === 'customer'} onChange={() => (setKind('customer'), onChange(noParty))} /> Customer</label>
        <label className="check"><input type="radio" name="partyKind" checked={kind === 'prospect'} onChange={() => (setKind('prospect'), onChange(noParty))} /> Prospect (not a customer yet)</label>
      </div>
      {kind === 'customer' ? <PartyPicker kind="customer" label="Customer" value={value.customer} onChange={(customer) => onChange({ customer, prospect: null })} /> : <ProspectPicker value={value.prospect} onChange={(prospect) => onChange({ customer: null, prospect })} />}
      {error ? <span className="field-error" role="alert">{error}</span> : null}
    </div>
  );
}

function ProspectPicker({ value, onChange }: { value: Prospect | null; onChange: (p: Prospect | null) => void }) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<Prospect[] | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const q = typed.trim();
    if (q.length < 2) return setFound(null);
    let live = true;
    const h = setTimeout(() => {
      api<{ prospects: Prospect[] }>('GET', `/prospects?pageSize=8&q=${encodeURIComponent(q)}`).then((r) => live && setFound(r.prospects)).catch(() => live && setFound([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [typed]);
  if (value)
    return (
      <div className="field">
        <span className="field-label">Prospect</span>
        <div className="picked">{value.name}{value.city ? `, ${value.city}` : ''} <button type="button" className="link-button" onClick={() => onChange(null)}>Change</button></div>
      </div>
    );
  if (adding) return <ProspectForm start={typed} onSaved={(p) => (setAdding(false), onChange(p))} onCancel={() => setAdding(false)} />;
  return (
    <div className="field picker">
      <label><span className="field-label">Prospect</span><input type="search" aria-label="Prospect" placeholder="Type a name, phone or city" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
      {found ? (
        <ul className="picker-list" role="listbox" aria-label="Prospect: matches">
          {found.map((p) => (<li key={p.id}><button type="button" role="option" aria-selected={false} onClick={() => onChange(p)}>{p.name}{p.city ? ` — ${p.city}` : ''}{p.phone ? ` · ${p.phone}` : ''}</button></li>))}
          {found.length === 0 ? <li className="muted small">No prospect with this name yet.</li> : null}
        </ul>
      ) : null}
      <button type="button" className="link-button" onClick={() => setAdding(true)}>Add a new prospect</button>
    </div>
  );
}

/** A prospect needs only a name (E02): the GST and Masters checks come when they place an order (Phase 4b). */
export function ProspectForm({ start, existing, onSaved, onCancel }: { start?: string; existing?: Prospect; onSaved: (p: Prospect) => void; onCancel: () => void }) {
  const [f, setF] = useState({ name: existing?.name ?? start ?? '', contactName: existing?.contactName ?? '', phone: existing?.phone ?? '', email: existing?.email ?? '', city: existing?.city ?? '', stateCode: existing?.stateCode ?? '' });
  const [states, setStates] = useState<{ code: string; name: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ states: typeof states }>('GET', '/parties/states').then((r) => setStates(r.states)).catch(() => setStates([]));
  }, []);
  const box = (key: keyof typeof f, label: string, required = false) => (
    <FormField label={label} required={required} error={errors[key]}><input type="text" name={`prospect.${key}`} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></FormField>
  );
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const body = { ...f, customerId: existing?.customerId ?? null };
      const id = existing ? (await api('PUT', `/prospects/${existing.id}`, body), existing.id) : (await api<{ id: number }>('POST', '/prospects', body)).id;
      onSaved((await api<{ prospect: Prospect }>('GET', `/prospects/${id}`)).prospect);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <div className="send-box card" aria-label="New prospect">
      <Fields>
        {box('name', 'Name', true)}
        {box('contactName', 'Contact person')}
        {box('phone', 'Phone')}
        {box('email', 'Email')}
        {box('city', 'City')}
        <FormField label="State" error={errors.stateCode} hint="With the state, GST can be split on the quotation.">
          <select name="prospect.stateCode" value={f.stateCode} onChange={(e) => setF({ ...f, stateCode: e.target.value })}>
            <option value="">Not known</option>
            {states.map((s) => (<option key={s.code} value={s.code}>{s.name}</option>))}
          </select>
        </FormField>
      </Fields>
      <Problem message={problem} />
      <div className="row"><button type="button" className="primary" onClick={() => void save()}>Save the prospect</button><button type="button" className="link-button" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

/** Why it was lost: from the list, with the competitor's rate when known. Used on an enquiry and on a quotation. */
export function LostBox({ endpoint, reasons, onDone, onCancel, openAtStart = false }: { endpoint: string; reasons: { id: number; name: string }[]; onDone: () => void; onCancel?: () => void; openAtStart?: boolean }) {
  const [open, setOpen] = useState(openAtStart);
  const [f, setF] = useState({ lostReasonId: '', competitorRate: '', note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  if (!open) return <button type="button" className="danger" onClick={() => setOpen(true)}>Mark as lost</button>;
  return (
    <div className="send-box card" aria-label="Mark as lost">
      <FormField label="Why was it lost?" required error={errors.lostReasonId}>
        <select name="lostReasonId" value={f.lostReasonId} onChange={(e) => setF({ ...f, lostReasonId: e.target.value })}>
          <option value="">Choose…</option>
          {reasons.map((r) => (<option key={r.id} value={r.id}>{r.name}</option>))}
        </select>
      </FormField>
      <FormField label="Competitor’s rate (₹), if known" error={errors.competitorRate}><input type="text" name="competitorRate" inputMode="decimal" value={f.competitorRate} onChange={(e) => setF({ ...f, competitorRate: e.target.value })} /></FormField>
      <FormField label="Note" error={errors.note}><input type="text" name="lostNote" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></FormField>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="danger" onClick={() => api('POST', endpoint, f).then(() => (setOpen(false), onDone())).catch((err) => (setErrors(err instanceof ApiError ? err.fields : {}), setProblem(message(err))))}>Yes, it is lost</button>
        <button type="button" className="link-button" onClick={() => (setOpen(false), onCancel?.())}>Cancel</button>
      </div>
    </div>
  );
}

export interface Activity { id: number; kind: string; kindLabel: string; note: string; happenedAt: string; followUpOn: string | null; followUpBy: string | null; doneAt: string | null; enquiryId: number | null; quotationId: number | null; quotation: string | null; customerId: number | null; prospectId: number | null; party: string; by: string; phone: string | null }

/** "Log call": what was said, and when to follow up. */
export function LogCall({ about, onDone, openAtStart }: { about: Record<string, number | null>; onDone: () => void; openAtStart?: boolean }) {
  const [open, setOpen] = useState(openAtStart ?? false);
  const [f, setF] = useState({ kind: 'call', note: '', followUpOn: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  if (!open) return <button type="button" className="secondary" onClick={() => setOpen(true)}>Log call</button>;
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      await api('POST', '/follow-ups/activities', { ...about, ...f });
      setOpen(false);
      setF({ kind: 'call', note: '', followUpOn: '' });
      onDone();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <div className="send-box card" aria-label="Log call">
      <FormField label="Kind" error={errors.kind}>
        <select name="activityKind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          <option value="call">Call</option><option value="whatsapp">WhatsApp</option><option value="visit">Visit</option><option value="note">Note</option>
        </select>
      </FormField>
      <FormField label="What was said" required error={errors.note}><textarea name="activityNote" rows={3} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></FormField>
      <FormField label="Follow up on" error={errors.followUpOn} hint="Leave empty when there is nothing more to do."><input type="date" name="followUpOn" value={f.followUpOn} onChange={(e) => setF({ ...f, followUpOn: e.target.value })} /></FormField>
      <Problem message={problem} />
      <div className="row"><button type="button" className="primary" onClick={() => void save()}>Save the call</button><button type="button" className="link-button" onClick={() => setOpen(false)}>Cancel</button></div>
    </div>
  );
}

export interface ReadResult { lines: ReadLine[]; ignored: string[]; text: string; message: string | null; party: { kind: 'customer' | 'prospect'; id: number; name: string } | null }
const base64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(new Error('The file could not be read.'));
  r.readAsDataURL(f);
});

/** The enquiry reader: paste a WhatsApp or email message, or choose an Excel file or a digital PDF. Simple rules, no AI. */
export function ReaderBox({ start = '', onRead, open: openAtStart = false }: { start?: string; onRead: (r: ReadResult) => void; open?: boolean }) {
  const [open, setOpen] = useState(openAtStart);
  const [text, setText] = useState(start);
  const [said, setSaid] = useState<string | null>(null);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  async function read(body: Record<string, string>) {
    setBusy(true);
    setSaid(null);
    try {
      const r = await api<ReadResult>('POST', '/enquiries/read', body);
      const amber = r.lines.filter((l) => l.unclear.length).length;
      setIgnored(r.lines.length ? r.ignored : []);
      setSaid(r.message ?? `${r.lines.length} ${r.lines.length === 1 ? 'line' : 'lines'} read${amber ? `: ${amber} to check, marked amber` : ''}.`);
      onRead(r);
    } catch (err) {
      setSaid(message(err));
    } finally {
      setBusy(false);
    }
  }
  if (!open) return <button type="button" className="secondary" onClick={() => setOpen(true)}>Read an enquiry (paste, Excel or PDF)</button>;
  return (
    <div className="card" aria-label="Read an enquiry">
      <FormField label="The customer’s message" hint="Paste it from WhatsApp or email. Nothing is guessed: what is unclear is marked amber." wide><textarea name="readText" rows={5} value={text} onChange={(e) => setText(e.target.value)} /></FormField>
      <div className="row">
        <button type="button" className="secondary" disabled={busy || !text.trim()} onClick={() => void read({ text })}>Read the lines</button>
        <label className="small">or an Excel file or a PDF: <input type="file" name="readFile" accept=".xlsx,.pdf,.jpg,.jpeg,.png" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void base64(f).then((fileBase64) => read({ fileBase64 })).catch((err) => setSaid(message(err))); }} /></label>
      </div>
      {said ? <p role="status">{said}</p> : null}
      {ignored.length ? <details className="small"><summary>{ignored.length} other {ignored.length === 1 ? 'line' : 'lines'} of the message, not read as steel</summary><ul>{ignored.map((t, i) => (<li key={i}>{t}</li>))}</ul></details> : null}
    </div>
  );
}
