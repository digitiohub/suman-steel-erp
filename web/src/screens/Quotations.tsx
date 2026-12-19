// Phase 4a1 — the quotation (E01–E09, E11–E13, E15): one grid, keyboard first. The server works out every figure while
// you type (the same function that saves it), so the screen never multiplies. Sent quotations change by revision only.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { Badge, Fact, Facts, Fields, FormField, History, ListPage, ReasonAction, rupees, Section, when } from '../masters/kit';
import { navigate } from '../router';
import { LogCall, LostBox, noParty, partyBody, PartyChooser, partyFromAddress, ReaderBox, type Activity, type Party } from '../sales/common';
import { date, go, LineGrid, LinesTable, StepBox, TotalsBox, type Line, type Shape, type Totals } from '../sales/LineGrid';
import { emptyLine, fromRead, fromSaved, lineBody, withRead, type LineForm } from '../sales/lines';
import { Card, Problem } from '../ui';
import { ActivityList } from './Sales';

const KIND: Record<string, 'plain' | 'ok' | 'off' | 'info' | 'warn'> = { draft: 'plain', prepared: 'info', sent: 'info', accepted: 'ok', lost: 'off', cancelled: 'off', expired: 'warn' };
export const VIA: [string, string][] = [['whatsapp', 'WhatsApp'], ['email', 'Email'], ['hand', 'By hand'], ['other', 'Other']];

interface Head {
  orderId: number | null; id: number; title: string; number: string | null; revision: number; status: string; shownStatus: string; statusLabel: string; quoteDate: string; validUntil: string; interState: boolean | null; isExport: boolean; paymentTerms: string | null; deliveryTerms: string | null; freightTerms: string | null; otherTerms: string | null;
  printRoughSize: boolean; salesperson: string; salespersonId: number; customerId: number | null; prospectId: number | null; enquiryId: number | null; allowWidthMm: string | null; allowLengthMm: string | null; allowThickMm: string | null; internalNote: string | null;
  sentAt: string | null; sentBy: string | null; sentTo: string | null; sentViaLabel: string | null; wordsAllowedBy: string | null; wordsAllowedReason: string | null; acceptedOn: string | null; acceptedByName: string | null; customerPoRef: string | null; lostReason: string | null; competitorRate: string | null; statusReason: string | null; createdBy: string;
}
interface Detail {
  quotation: Head; party: { name: string; code: string | null; gstin: string | null; state: string | null; address: string | null }; lines: Line[]; totals: Totals; problems: string[]; confidentialWords: string[];
  revisions: { revision: number; reason: string; at: string; by: string | null; grandTotal: string }[]; may: Record<'edit' | 'prepare' | 'send' | 'revise' | 'accept' | 'lost' | 'cancel' | 'allowWords' | 'order', boolean>;
}
interface Choices { today: string; validUntil: string; me: number; mgShapes: string[]; salespeople: { id: number; name: string }[]; lostReasons: { id: number; name: string }[]; processes: { id: number; name: string; rateBasis: string; sellRate: string | null; faceRule: string | null }[] }

// ---------- the list ----------

interface Row { id: number; title: string; party: string; partyKind: string; salesperson: string; date: string; validUntil: string; subTotal: string; grandTotal: string; weightKg: string; shownStatus: string; statusLabel: string }
export function QuotationsScreen() {
  return (
    <>
      <p className="muted">Draft → Prepared (it gets its number) → Sent → Accepted or Lost. After sending, a change is a revision: the earlier version is kept. <HowToButton slug="quotation" /></p>
      <ListPage<Row>
        endpoint="/quotations"
        dataKey="quotations"
        noun={['quotation', 'quotations']}
        searchHint="Search by number, customer, grade or PO reference"
        filters={[
          { key: 'status', label: 'Status', options: [['', 'All'], ['draft', 'Draft'], ['prepared', 'Prepared'], ['sent', 'Sent'], ['expired', 'Expired'], ['accepted', 'Accepted'], ['lost', 'Lost'], ['cancelled', 'Cancelled']].map(([value, label]) => ({ value: value!, label: label! })) },
          { key: 'mine', label: 'Whose', options: [{ value: '', label: 'Everyone’s' }, { value: 'yes', label: 'Mine' }] },
        ]}
        dateFilters={[{ key: 'from', label: 'Date from' }, { key: 'to', label: 'to' }]}
        columns={[
          { key: 'number', label: 'Quotation', render: (r) => (r.title === 'Draft' ? <span className="muted">Draft</span> : <code>{r.title}</code>) },
          { key: 'date', label: 'Date', render: (r) => date(r.date) },
          { key: 'party', label: 'Customer or prospect', render: (r) => <>{r.party} {r.partyKind === 'prospect' ? <Badge kind="info">Prospect</Badge> : null}</> },
          { key: 'kg', label: 'Kg', render: (r) => r.weightKg },
          { key: 'total', label: 'Total with GST', render: (r) => rupees(r.grandTotal) },
          { key: 'valid', label: 'Valid until', render: (r) => date(r.validUntil) },
          { key: 'salesperson', label: 'Salesperson', render: (r) => r.salesperson },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={KIND[r.shownStatus]}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/quotations/${r.id}`}
        greyed={(r) => r.shownStatus === 'lost' || r.shownStatus === 'cancelled'}
        actions={<button type="button" className="primary" onClick={() => navigate('/quotations/new')}>New quotation</button>}
      />
    </>
  );
}

// ---------- the form ----------

/** "Repeat last quotation" and "Copy": the lines of an earlier one, all or only the ticked ones. The old one never changes. */
function EarlierQuotations({ party, except, onCopy }: { party: Party; except?: number; onCopy: (lines: LineForm[], from: string) => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState<Detail | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const who = party.customer ? `customerId=${party.customer.id}` : party.prospect ? `prospectId=${party.prospect.id}` : '';
  useEffect(() => {
    setOpen(null);
    if (!who) return setRows([]);
    let live = true;
    api<{ quotations: Row[] }>('GET', `/quotations?${who}&pageSize=10`).then((r) => live && setRows(r.quotations.filter((q) => q.id !== except && q.shownStatus !== 'cancelled'))).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [who, except]);
  if (!rows.length) return null;
  const show = (qid: number) => api<Detail>('GET', `/quotations/${qid}`).then((d) => (setOpen(d), setTicked(new Set(d.lines.map((l) => l.lineNo))))).catch((e) => toast.error(message(e)));
  const repeat = () => api<Detail>('GET', `/quotations/${rows[0]!.id}`).then((d) => onCopy(d.lines.map(fromSaved), d.quotation.title)).catch((e) => toast.error(message(e)));
  return (
    <div aria-label="Earlier quotations">
      <div className="row">
        <button type="button" className="secondary" onClick={() => void repeat()}>Repeat the last quotation ({rows[0]!.title}, {date(rows[0]!.date)})</button>
        <label className="filter"><span className="small muted">or copy lines from</span>
          <select name="copyFrom" value={open?.quotation.id ?? ''} onChange={(e) => (e.target.value ? void show(Number(e.target.value)) : setOpen(null))}>
            <option value="">Choose a quotation…</option>
            {rows.map((r) => (<option key={r.id} value={r.id}>{r.title} · {date(r.date)} · {rupees(r.grandTotal)} · {r.statusLabel}</option>))}
          </select>
        </label>
      </div>
      {open ? (
        <div className="card">
          {open.lines.map((l) => (<label key={l.lineNo} className="check"><input type="checkbox" aria-label={`Copy line ${l.lineNo}`} checked={ticked.has(l.lineNo)} onChange={() => setTicked((t) => { const n = new Set(t); if (!n.delete(l.lineNo)) n.add(l.lineNo); return n; })} /> {l.grade} {l.size}, {l.quantity} {l.unit}{l.rate ? ` at ${rupees(l.rate)}` : ''}</label>))}
          <div className="row"><button type="button" className="secondary" disabled={ticked.size === 0} onClick={() => (onCopy(open.lines.filter((l) => ticked.has(l.lineNo)).map(fromSaved), open.quotation.title), setOpen(null))}>Copy {ticked.size} {ticked.size === 1 ? 'line' : 'lines'}</button></div>
        </div>
      ) : null}
    </div>
  );
}

export function QuotationFormScreen({ id }: { id?: number }) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [party, setParty] = useState<Party>(noParty);
  const [h, setH] = useState({ quoteDate: '', validUntil: '', salespersonId: '', allowWidthMm: '', allowLengthMm: '', allowThickMm: '', paymentTerms: '', deliveryTerms: '', freightTerms: '', otherTerms: '', printRoughSize: false, internalNote: '' });
  const [usual, setUsual] = useState<Record<string, string | null>>({});
  const [enquiryId, setEnquiryId] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [numbered, setNumbered] = useState(false);
  const [lines, setLines] = useState<LineForm[]>([emptyLine()]);
  const [preview, setPreview] = useState<{ lines: Line[]; totals: Totals; interState: boolean | null; isExport: boolean; errors: Record<string, string> } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [enquiryText, setEnquiryText] = useState('');

  useEffect(() => {
    let live = true;
    void (async () => {
      const [c, s] = await Promise.all([api<Choices>('GET', '/quotations/choices'), api<{ shapes: Shape[] }>('GET', '/shapes')]);
      if (!live) return;
      setChoices(c);
      setShapes(s.shapes);
      if (!id) {
        const p = await partyFromAddress(window.location.search);
        if (!live) return;
        const address = new URLSearchParams(window.location.search);
        const enq = Number(address.get('enquiry')) || null;
        setEnquiryId(enq);
        if (enq) setEnquiryText((await api<{ enquiry: { items: string } }>('GET', `/enquiries/${enq}`)).enquiry.items);
        if (Number(address.get('copy'))) setLines((await api<Detail>('GET', `/quotations/${Number(address.get('copy'))}`)).lines.map(fromSaved));
        if (!live) return;
        setH((x) => ({ ...x, quoteDate: c.today, validUntil: c.validUntil, salespersonId: String(c.me) }));
        await chooseParty(p);
      } else {
        const d = await api<Detail>('GET', `/quotations/${id}`);
        const q = d.quotation;
        const p = await partyFromAddress(q.customerId ? `?customer=${q.customerId}` : `?prospect=${q.prospectId}`);
        const u = await api<Record<string, string | null>>('GET', `/quotations/defaults?customerId=${q.customerId ?? ''}`);
        if (!live) return;
        setParty(p);
        setUsual(u);
        setEnquiryId(q.enquiryId);
        setRevision(q.revision);
        setNumbered(q.number !== null);
        setH({ quoteDate: q.quoteDate, validUntil: q.validUntil, salespersonId: String(q.salespersonId), allowWidthMm: q.allowWidthMm ?? '', allowLengthMm: q.allowLengthMm ?? '', allowThickMm: q.allowThickMm ?? '', paymentTerms: q.paymentTerms ?? '', deliveryTerms: q.deliveryTerms ?? '', freightTerms: q.freightTerms ?? '', otherTerms: q.otherTerms ?? '', printRoughSize: q.printRoughSize, internalNote: q.internalNote ?? '' });
        setLines(d.lines.map(fromSaved));
      }
      if (live) setLoaded(true);
    })().catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [id]);

  /** E11: another customer brings their own terms; terms already typed by hand are only replaced when they are still the usual ones. */
  async function chooseParty(p: Party) {
    setParty(p);
    const u = await api<Record<string, string | null>>('GET', `/quotations/defaults?customerId=${p.customer?.id ?? ''}`);
    setH((x) => {
      const next = { ...x };
      for (const k of ['paymentTerms', 'deliveryTerms', 'freightTerms', 'otherTerms'] as const) if (next[k] === '' || next[k] === (usual[k] ?? '')) next[k] = u[k] ?? '';
      return next;
    });
    setUsual(u);
  }

  const body = JSON.stringify({ id, ...partyBody(party), ...h, enquiryId, lines: lines.map(lineBody) });
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const t = setTimeout(() => {
      api<NonNullable<typeof preview>>('POST', '/quotations/preview', JSON.parse(body)).then((p) => live && setPreview(p)).catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [body, loaded]);

  if (!loaded || !choices) return <Problem message={problem ?? 'Loading…'} />;
  async function save(prepare: boolean) {
    setErrors({});
    setProblem(null);
    const amber = lines.flatMap((l, i) => (l.unclear.length ? [i + 1] : []));
    if (amber.length) return setProblem(`Line ${amber.join(', ')}: the reader was not sure. Correct it, then press "I have checked this line".`);
    try {
      const data = JSON.parse(body) as Record<string, unknown>;
      const qid = id ? (await api('PUT', `/quotations/${id}`, data), id) : (await api<{ id: number }>('POST', '/quotations', data)).id;
      if (prepare) await api<{ number: string }>('POST', `/quotations/${qid}/prepare`).then((r) => toast.success(`Saved as ${r.number}.`)).catch((e) => toast.error(`Saved as a draft: ${message(e)}`));
      navigate(`/quotations/${qid}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  const box = (key: 'allowWidthMm' | 'allowLengthMm' | 'allowThickMm', label: string) => (
    <FormField label={label} error={errors[key]}><input type="text" name={key} inputMode="decimal" placeholder={usual[key] ?? '0'} value={h[key]} onChange={(e) => setH({ ...h, [key]: e.target.value })} /></FormField>
  );
  return (
    <section className="card card-wide po-form">
      <p><HowToButton slug="quotation" /></p>
      <Section title="For">
        <PartyChooser value={party} onChange={(p) => void chooseParty(p).catch((e) => setProblem(message(e)))} error={errors.party} fixed={revision > 0 || Boolean(enquiryId)} />
        <Fields>
          <FormField label="Date" required error={errors.quoteDate}><input type="date" name="quoteDate" value={h.quoteDate} onChange={(e) => setH({ ...h, quoteDate: e.target.value })} /></FormField>
          <FormField label="Valid until" required error={errors.validUntil}><input type="date" name="validUntil" value={h.validUntil} onChange={(e) => setH({ ...h, validUntil: e.target.value })} /></FormField>
          <FormField label="Salesperson" error={errors.salespersonId}><select name="salespersonId" value={h.salespersonId} onChange={(e) => setH({ ...h, salespersonId: e.target.value })}>{choices.salespeople.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}</select></FormField>
        </Fields>
      </Section>

      <Section title="Lines" aside="Sizes in mm. Tab moves on; Enter on the last line adds another">
        {numbered ? null : <ReaderBox key={enquiryText} start={enquiryText} open={Boolean(enquiryText)} onRead={(r) => {
          setLines((all) => withRead(all, r.lines.map(fromRead)).concat(r.lines.length ? [] : all.length ? [] : [emptyLine()]));
          if (r.party && !party.customer && !party.prospect) void partyFromAddress(`?${r.party.kind}=${r.party.id}`).then((p) => chooseParty(p)).then(() => toast.success(`From ${r.party!.name}: found by the phone number or email.`)).catch((e) => setProblem(message(e)));
        }} />}
        {revision === 0 ? <EarlierQuotations party={party} except={id} onCopy={(copied, from) => (setLines((all) => withRead(all, copied)), toast.success(`${copied.length} ${copied.length === 1 ? 'line' : 'lines'} copied from ${from}. Check the rates.`))} /> : null}
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <LineGrid label="Quotation lines" lines={lines} setLines={setLines} shapes={shapes} choices={choices} preview={preview} errors={errors} />
        {preview ? <TotalsBox t={preview.totals} isExport={preview.isExport} /> : null}
      </Section>

      <Section title="Rough-size allowance for this quotation (mm)" aside="Empty: the customer’s own, shown in grey, or the company’s"><Fields>{box('allowWidthMm', 'On the width')}{box('allowLengthMm', 'On the length')}{box('allowThickMm', 'On the thickness')}</Fields></Section>
      <Section title="Terms" aside="Only what is written here is printed">
        {([['paymentTerms', 'Payment'], ['deliveryTerms', 'Delivery'], ['freightTerms', 'Freight'], ['otherTerms', 'Other']] as const).map(([k, label]) => (<FormField key={k} label={label} error={errors[k]} wide><textarea name={k} rows={k === 'otherTerms' ? 3 : 1} value={h[k]} onChange={(e) => setH({ ...h, [k]: e.target.value })} /></FormField>))}
        <label className="check"><input type="checkbox" name="printRoughSize" checked={h.printRoughSize} onChange={(e) => setH({ ...h, printRoughSize: e.target.checked })} /> Print the rough size too (only when the customer asked for it)</label>
        <FormField label="Internal note (never printed)" error={errors.internalNote} wide><textarea name="internalNote" rows={2} value={h.internalNote} onChange={(e) => setH({ ...h, internalNote: e.target.value })} /></FormField>
      </Section>
      <Problem message={problem} />
      <div className="row">
        {numbered ? <button type="button" className="primary" onClick={() => void save(false)}>Save the changes</button> : (
          <>
            <button type="button" className="primary" onClick={() => void save(true)}>Save and prepare (gives the number)</button>
            <button type="button" className="secondary" onClick={() => void save(false)}>Save as a draft</button>
          </>
        )}
        <button type="button" className="link-button" onClick={() => navigate(id ? `/quotations/${id}` : '/quotations')}>Cancel</button>
      </div>
    </section>
  );
}

// ---------- one quotation ----------

/** "Share on WhatsApp" (owner, 13 Nov 2026): a short text to copy; the PDF goes with it, from your own phone. */
function ShareBox({ id }: { id: number }) {
  const [text, setText] = useState<string | null>(null);
  if (text === null) return <button type="button" className="secondary" onClick={() => void api<{ text: string }>('GET', `/quotations/${id}/share-text`).then((r) => setText(r.text)).catch((e) => toast.error(message(e)))}>Share on WhatsApp</button>;
  return (
    <div className="send-box card" aria-label="Share on WhatsApp">
      <FormField label="Text for WhatsApp" hint="Copy it, paste it in WhatsApp, and attach the PDF. Then press Mark as sent."><textarea name="shareText" rows={10} readOnly value={text} /></FormField>
      <div className="row"><button type="button" className="primary" onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success('Copied.')).catch(() => toast.error('Copying is not allowed here: select the text and copy it.'))}>Copy the text</button><button type="button" className="link-button" onClick={() => setText(null)}>Close</button></div>
    </div>
  );
}

function OldVersion({ id, revision }: { id: number; revision: number }) {
  const [d, setD] = useState<{ title: string; lines: Line[]; totals: Totals; quotation: { validUntil: string; isExport: boolean; paymentTerms: string | null } } | null>(null);
  useEffect(() => {
    api<NonNullable<typeof d>>('GET', `/quotations/${id}/revisions/${revision}`).then(setD).catch((e) => toast.error(message(e)));
  }, [id, revision]);
  if (!d) return <p className="muted">Loading…</p>;
  return (
    <div className="revision-view" aria-label={d.title}>
      <LinesTable lines={d.lines} />
      <p>Valid until {date(d.quotation.validUntil)} · Total <strong>{rupees(d.totals.grandTotal)}</strong> · <a className="button-link" href={`/quotations/${id}/quotation.pdf?revision=${revision}`}>Download this version</a></p>
    </div>
  );
}

export function QuotationViewScreen({ id, canHistory }: { id: number; canHistory: boolean }) {
  const [data, setData] = useState<Detail | null>(null);
  const [calls, setCalls] = useState<Activity[]>([]);
  const [reasons, setReasons] = useState<{ id: number; name: string }[]>([]);
  const [old, setOld] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const d = await api<Detail>('GET', `/quotations/${id}`);
      setData(d);
      const who = d.quotation.customerId ? `customerId=${d.quotation.customerId}` : `prospectId=${d.quotation.prospectId}`;
      setCalls((await api<{ activities: Activity[] }>('GET', `/follow-ups/activities?${who}`)).activities.filter((a) => a.quotationId === id));
    } catch (e) {
      setProblem(message(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
    api<Choices>('GET', '/quotations/choices').then((c) => setReasons(c.lostReasons)).catch(() => setReasons([]));
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const q = data.quotation;
  const may = data.may;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go('/quotations', 'Quotations')}{q.enquiryId ? <> · {go(`/enquiries/${q.enquiryId}`, `Enquiry ${q.enquiryId}`)}</> : null}</div>
          <h2>{q.number ? <code>{q.title}</code> : 'Draft quotation'} — {data.party.name}</h2>
          <div><Badge kind={KIND[q.shownStatus]}>{q.statusLabel}</Badge> <span className="small muted">{q.salesperson} · {date(q.quoteDate)} · valid until {date(q.validUntil)}</span></div>
          {q.sentAt ? <div className="small">Sent {when(q.sentAt)}, {q.sentViaLabel?.toLowerCase()}, to {q.sentTo}{q.sentBy ? ` (${q.sentBy})` : ''}</div> : null}
          {q.acceptedOn ? <div className="small">Accepted on {date(q.acceptedOn)} by {q.acceptedByName}{q.customerPoRef ? `, their PO ${q.customerPoRef}` : ''}</div> : null}
          {q.lostReason ? <div className="small">Lost: {q.lostReason}{q.competitorRate ? `, competitor at ${rupees(q.competitorRate)}` : ''}{q.statusReason ? ` — ${q.statusReason}` : ''}</div> : q.statusReason ? <div className="small">{q.statusReason}</div> : null}
        </div>
        <div className="view-actions">
          <HowToButton slug="quotation" />
          {may.prepare ? <ConfirmAction label="Prepare" title="Give this quotation its number?" description="It takes the next number of the year and keeps it. You can still change it until it is sent." confirmLabel="Yes, prepare it" onConfirm={() => api<{ number: string }>('POST', `/quotations/${id}/prepare`).then(async (r) => (toast.success(`Prepared as ${r.number}.`), await load()))} /> : null}
          {may.edit ? <button type="button" className="secondary" onClick={() => navigate(`/quotations/${id}/edit`)}>Change</button> : null}
          {q.status !== 'cancelled' ? <a className="button-link" href={`/quotations/${id}/quotation.pdf`}>Download {q.status === 'draft' ? 'draft ' : ''}PDF</a> : null}
          {q.number && q.status !== 'cancelled' ? <ShareBox id={id} /> : null}
          <button type="button" className="secondary" onClick={() => navigate(`/quotations/new?copy=${id}&${q.customerId ? `customer=${q.customerId}` : `prospect=${q.prospectId}`}`)}>Copy to a new quotation</button>
          {may.send ? <StepBox label="Mark as sent" confirm="It is sent" endpoint={`/quotations/${id}/send`} onDone={load} fields={[{ key: 'via', label: 'How', required: true, options: VIA }, { key: 'to', label: 'To whom', required: true, hint: 'A name, number or email. The ERP does not send it: you do, with the PDF.' }]} /> : null}
          {may.accept ? <StepBox label="Accepted" confirm="The customer accepted it" endpoint={`/quotations/${id}/accept`} onDone={load} toBody={(f) => ({ ...f, makes: Object.fromEntries(data.lines.filter((l) => l.options?.length).map((l) => [l.lineNo, f[`make.${l.lineNo}`]])) })} fields={[...data.lines.filter((l) => l.options?.length).map((l) => ({ key: `make.${l.lineNo}`, label: `Make they chose for line ${l.lineNo}`, required: true, options: [['', 'Choose…'], ...[l.make, ...l.options!.map((o) => o.make)].map((m, k) => [String(k + 1), `${m} at ${rupees((k ? l.options![k - 1]!.rate : l.rate)!)}`])] as [string, string][] })), { key: 'byName', label: 'Who accepted it', required: true }, { key: 'on', label: 'On', type: 'date', hint: 'Empty: today.' }, { key: 'poRef', label: 'Their PO number, if any' }]} /> : null}
          {may.order ? <button type="button" className="primary" onClick={() => navigate(`/sales-orders/new?quotation=${id}`)}>Make the sales order</button> : null}
          {q.orderId ? <button type="button" className="secondary" onClick={() => navigate(`/sales-orders/${q.orderId}`)}>Open the sales order</button> : null}
          {may.revise ? <ReasonAction label="Make a revision" placeholder="Why does it change?" onConfirm={(reason) => api('POST', `/quotations/${id}/revise`, { reason }).then(() => navigate(`/quotations/${id}/edit`))} /> : null}
          {may.lost ? <LostBox endpoint={`/quotations/${id}/lost`} reasons={reasons} onDone={load} /> : null}
          {may.cancel ? <ReasonAction label="Cancel the draft" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/quotations/${id}/cancel`, { reason }).then(load)} /> : null}
          <LogCall about={{ quotationId: id, enquiryId: q.enquiryId }} onDone={load} />
        </div>
      </div>
      <Problem message={problem} />
      {data.problems.length ? <div className="notice notice-warn" role="note"><strong>Before it can be sent:</strong><ul>{data.problems.map((p) => (<li key={p}>{p}</li>))}</ul></div> : null}
      {data.confidentialWords.length ? (
        <div className="notice notice-warn" role="note">
          Confidential words: <strong>{data.confidentialWords.join(', ')}</strong>.{' '}
          {q.wordsAllowedBy ? `Allowed by ${q.wordsAllowedBy}: ${q.wordsAllowedReason}` : 'Take them out, or an Owner allows them with a reason.'}{' '}
          {may.allowWords && !q.wordsAllowedBy ? <ReasonAction label="Allow these words" placeholder="Why are they fine here?" onConfirm={(reason) => api('POST', `/quotations/${id}/allow-words`, { reason }).then(load)} /> : null}
        </div>
      ) : null}
      <Card title="Lines" wide><LinesTable lines={data.lines} /><TotalsBox t={data.totals} isExport={q.isExport} /></Card>
      <Card title="Customer and terms" wide>
        <Facts>
          <Fact label="For">{data.party.name}{data.party.code ? ` (${data.party.code})` : ' (prospect)'}</Fact>
          {data.party.address ? <Fact label="Address">{data.party.address}</Fact> : null}
          {data.party.gstin ? <Fact label="GSTIN">{data.party.gstin}</Fact> : null}
          {q.paymentTerms ? <Fact label="Payment">{q.paymentTerms}</Fact> : null}
          {q.deliveryTerms ? <Fact label="Delivery">{q.deliveryTerms}</Fact> : null}
          {q.freightTerms ? <Fact label="Freight">{q.freightTerms}</Fact> : null}
          {q.otherTerms ? <Fact label="Other">{q.otherTerms}</Fact> : null}
          {q.internalNote ? <Fact label="Internal note (never printed)">{q.internalNote}</Fact> : null}
        </Facts>
      </Card>
      {data.revisions.length ? (
        <Card title="Earlier versions" wide>
          <ul>{data.revisions.map((r) => (<li key={r.revision}>{r.revision === 0 ? 'First version' : `R${r.revision}`} · {rupees(r.grandTotal)} · changed because: {r.reason} <span className="small muted">({r.by}, {when(r.at)})</span> <button type="button" className="link-button" onClick={() => setOld(old === r.revision ? null : r.revision)}>{old === r.revision ? 'Close' : 'Show'}</button>{old === r.revision ? <OldVersion id={id} revision={r.revision} /> : null}</li>))}</ul>
        </Card>
      ) : null}
      <Card title="Calls and follow-ups" wide><ActivityList rows={calls} onDone={load} /></Card>
      {canHistory ? <Card title="History" wide><History endpoint={`/quotations/${id}/history`} /></Card> : null}
    </div>
  );
}
