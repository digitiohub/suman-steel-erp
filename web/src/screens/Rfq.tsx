// Phase 4a2 — Vendor RFQ (owner, 28 Nov 2026): ask vendors or brokers, paste their replies, compare the landed ₹ per kg,
// choose one. The message never holds the customer, our rate or another vendor; the server builds it.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { Badge, Fields, FormField, ListPage, ReasonAction, rupees, Section, when } from '../masters/kit';
import { navigate } from '../router';
import { ReaderBox } from '../sales/common';
import { emptyLine, fromRead, fromSaved, lineBody, withRead, type LineForm, type SavedLine } from '../sales/lines';
import { Card, Problem } from '../ui';
import { GradeInput, MakeInput, sizeBoxes, type Shape } from '../sales/LineGrid';

const go = (to: string, text: React.ReactNode) => <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>{text}</a>;
const date = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`));
const UNITS: [string, string][] = [['pcs', 'pcs'], ['kg', 'kg'], ['bar', 'bars'], ['m', 'm']];
interface DeliveryPoint { id: number; name: string; freightPerKg: string | null; isActive: boolean }
interface Choices { vendors: { id: number; name: string; broker: boolean; creditDays: number; brokeragePct: string | null }[]; deliveryPoints: DeliveryPoint[]; conditions: string[] }

// ---------- list, with delivery points and brokerage ----------

interface Row { id: number; number: string; status: string; date: string; customer: string | null; items: string; asked: number; replied: number; lines: number; chosen: number }
export function RfqsScreen() {
  const [tab, setTab] = useState<'list' | 'points'>('list');
  return (
    <>
      <p className="muted">Ask 3 to 5 vendors or brokers, enter what they reply, and compare the true cost per kg. <HowToButton slug="rfq" /></p>
      <div className="row"><button type="button" className="secondary" onClick={() => setTab(tab === 'list' ? 'points' : 'list')}>{tab === 'list' ? 'Delivery points and brokerage' : 'Back to the RFQs'}</button></div>
      {tab === 'points' ? <PointsAndBrokerage /> : (
        <ListPage<Row>
          endpoint="/rfqs" dataKey="rfqs" noun={['RFQ', 'RFQs']} searchHint="Search by number, grade, vendor or customer"
          filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'waiting', label: 'Replies waiting' }, { value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }] }]}
          columns={[
            { key: 'number', label: 'RFQ', render: (r) => <code>{r.number}</code> },
            { key: 'date', label: 'Date', render: (r) => date(r.date) },
            { key: 'items', label: 'Items', render: (r) => r.items },
            { key: 'customer', label: 'For', render: (r) => r.customer ?? '—' },
            { key: 'replied', label: 'Replies', render: (r) => <Badge kind={r.replied === r.asked ? 'ok' : 'info'}>{r.replied} of {r.asked}</Badge> },
            { key: 'chosen', label: 'Chosen', render: (r) => `${r.chosen} of ${r.lines} ${r.lines === 1 ? 'line' : 'lines'}` },
            { key: 'status', label: 'Status', render: (r) => <Badge kind={r.status === 'open' ? 'info' : 'off'}>{r.status === 'open' ? 'Open' : 'Closed'}</Badge> },
          ]}
          open={(r) => `/rfqs/${r.id}`} greyed={(r) => r.status === 'closed'}
          actions={<button type="button" className="primary" onClick={() => navigate('/rfqs/new')}>Ask vendors</button>}
        />
      )}
    </>
  );
}

function PointsAndBrokerage() {
  const [c, setC] = useState<Choices | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [fresh, setFresh] = useState({ name: '', freightPerKg: '' });
  const load = useCallback(() => api<Choices>('GET', '/rfqs/choices').then((r) => (setC(r), setProblem(null))).catch((e) => setProblem(message(e))), []);
  useEffect(() => void load(), [load]);
  const done = (p: Promise<unknown>) => void p.then(() => (toast.success('Saved.'), load())).catch((e) => setProblem(message(e)));
  if (!c) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <>
      <Problem message={problem} />
      <Card title="Delivery points" wide>
        <p className="muted">What it costs per kg to bring steel from here to Vasai. Empty: “freight not set”, and nothing is added.</p>
        <table className="list"><thead><tr><th>Delivery point</th><th>Freight ₹ per kg</th><th></th></tr></thead><tbody>
          {c.deliveryPoints.map((p) => <PointRow key={`${p.id}${p.freightPerKg}${p.isActive}`} p={p} onSave={(b) => done(api('PUT', `/rfqs/delivery-points/${p.id}`, b))} />)}
          <tr><td><input type="text" aria-label="New delivery point" value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} /></td><td><input type="text" aria-label="Freight of the new delivery point" inputMode="decimal" size={8} value={fresh.freightPerKg} onChange={(e) => setFresh({ ...fresh, freightPerKg: e.target.value })} /></td>
            <td><button type="button" className="secondary" disabled={!fresh.name.trim()} onClick={() => done(api('POST', '/rfqs/delivery-points', fresh).then(() => setFresh({ name: '', freightPerKg: '' })))}>Add</button></td></tr>
        </tbody></table>
      </Card>
      <Card title="Usual brokerage" wide>
        {c.vendors.some((v) => v.broker) ? null : <p className="muted">No broker yet: a broker is a vendor of the type “Broker”.</p>}
        <table className="list"><tbody>{c.vendors.filter((v) => v.broker).map((v) => <BrokerRow key={`${v.id}${v.brokeragePct}`} name={v.name} pct={v.brokeragePct} onSave={(brokeragePct) => done(api('PUT', `/rfqs/brokerage/${v.id}`, { brokeragePct }))} />)}</tbody></table>
      </Card>
    </>
  );
}
function PointRow({ p, onSave }: { p: DeliveryPoint; onSave: (b: Record<string, unknown>) => void }) {
  const [f, setF] = useState(p.freightPerKg ?? '');
  return (
    <tr><td>{p.name} {p.isActive ? null : <Badge kind="off">Not used</Badge>}</td><td><input type="text" aria-label={`Freight from ${p.name}`} placeholder="not set" inputMode="decimal" size={8} value={f} onChange={(e) => setF(e.target.value)} /></td>
      <td><button type="button" className="secondary" disabled={f === (p.freightPerKg ?? '')} onClick={() => onSave({ name: p.name, freightPerKg: f, isActive: p.isActive })}>Save</button> <button type="button" className="link-button" onClick={() => onSave({ name: p.name, freightPerKg: p.freightPerKg, isActive: !p.isActive })}>{p.isActive ? 'Stop using' : 'Use again'}</button></td></tr>
  );
}
function BrokerRow({ name, pct, onSave }: { name: string; pct: string | null; onSave: (v: string) => void }) {
  const [f, setF] = useState(pct ?? '');
  return <tr><td>{name}</td><td><input type="text" aria-label={`Brokerage of ${name}`} placeholder="%" inputMode="decimal" size={6} value={f} onChange={(e) => setF(e.target.value)} /> %</td><td><button type="button" className="secondary" disabled={!f || f === (pct ?? '')} onClick={() => onSave(f)}>Save</button></td></tr>;
}

// ---------- ask ----------

type Wanted = LineForm & { makeWanted?: string; conditionWanted?: string };
export function RfqFormScreen() {
  const enquiryId = Number(new URLSearchParams(window.location.search).get('enquiry')) || null;
  const [c, setC] = useState<Choices | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [lines, setLines] = useState<Wanted[]>([emptyLine()]);
  const [items, setItems] = useState('');
  const [vendors, setVendors] = useState<number[]>([]);
  const [find, setFind] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [choices, s] = await Promise.all([api<Choices>('GET', '/rfqs/choices'), api<{ shapes: Shape[] }>('GET', '/shapes')]);
      if (!live) return;
      setShapes(s.shapes);
      if (!enquiryId) return setC(choices);
      // The quotation already made from this enquiry has the lines; else the message itself is read.
      const e = await api<{ enquiry: { items: string }; quotations: { id: number; status: string }[] }>('GET', `/enquiries/${enquiryId}`);
      const q = e.quotations.find((x) => x.status !== 'cancelled');
      const saved = q ? (await api<{ lines: SavedLine[] }>('GET', `/quotations/${q.id}`)).lines : [];
      if (!live) return;
      if (saved.length) setLines(saved.map((l) => ({ ...fromSaved(l), makeWanted: l.make ?? '' })));
      else setItems(e.enquiry.items);
      setC(choices); // the form opens with the enquiry's lines in it, never empty first
    })().catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [enquiryId]);
  if (!c) return <Problem message={problem ?? 'Loading…'} />;
  const set = (key: number, p: Partial<Wanted>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const shown = c.vendors.filter((v) => vendors.includes(v.id) || v.name.toLowerCase().includes(find.trim().toLowerCase()));
  async function save() {
    setErrors({});
    setProblem(null);
    if (lines.some((l) => l.unclear.length)) return setProblem('A line is amber: correct it, then press "I have checked this line".');
    try {
      const r = await api<{ id: number; number: string }>('POST', '/rfqs', { enquiryId, vendorIds: vendors, lines: lines.map((l) => ({ ...lineBody(l), rate: '', mg: false, cutRate: '', cutCount: '', options: [], makeWanted: l.makeWanted ?? '', conditionWanted: l.conditionWanted ?? '' })) });
      toast.success(`${r.number} is made. Copy the message for each vendor.`);
      navigate(`/rfqs/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide po-form">
      <p><HowToButton slug="rfq" /></p>
      <Section title="What to ask for" aside="The vendor sees only this: never the customer, our rate or the other vendors">
        <ReaderBox key={items} start={items} open={Boolean(items)} onRead={(r) => r.lines.length && setLines((all) => withRead(all, r.lines.map((l) => ({ ...fromRead(l), makeWanted: l.make ?? '' }))))} />
        {lines.map((l, i) => {
          const n = i + 1;
          const own = Object.entries(errors).filter(([k]) => k.startsWith(`lines.${n}.`)).map(([, m]) => m);
          return (
            <div key={l.key} className={`mt-1 flex flex-wrap items-center gap-1${l.unclear.length ? ' bg-amber-50' : ''}`} aria-label={`Item ${n}`}>
              <span className="small muted">{n}</span>
              <GradeInput n={n} text={l.gradeText} onChange={(gradeText, gradeId) => set(l.key, { gradeText, gradeId })} />
              <select name={`lines.${n}.shape`} aria-label={`Line ${n} shape`} value={l.shapeCode} onChange={(e) => set(l.key, { shapeCode: e.target.value, dims: {} })}>{shapes.map((s) => (<option key={s.code} value={s.code}>{s.name}</option>))}</select>
              {sizeBoxes(shapes.find((s) => s.code === l.shapeCode)).map((d) => (<input type="text" key={d.key} name={`lines.${n}.${d.key}`} aria-label={`Line ${n} ${d.label}`} title={d.label} placeholder={d.letter} inputMode="decimal" size={6} value={l.dims[d.key] ?? ''} onChange={(e) => set(l.key, { dims: { ...l.dims, [d.key]: e.target.value } })} />))}
              <input type="text" name={`lines.${n}.quantity`} aria-label={`Line ${n} quantity`} placeholder="Qty" inputMode="decimal" size={6} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} />
              <select aria-label={`Line ${n} unit`} value={l.unit} onChange={(e) => set(l.key, { unit: e.target.value })}>{UNITS.map(([v, t]) => (<option key={v} value={v}>{t}</option>))}</select>
              <MakeInput name={`lines.${n}.makeWanted`} label={`Line ${n} make wanted`} gradeId={l.gradeId} value={l.makeWanted ?? ''} onChange={(makeWanted) => set(l.key, { makeWanted })} />
              <select aria-label={`Line ${n} condition wanted`} value={l.conditionWanted ?? ''} onChange={(e) => set(l.key, { conditionWanted: e.target.value })}><option value="">Any condition</option>{c.conditions.map((x) => (<option key={x} value={x}>{x}</option>))}</select>
              {lines.length > 1 ? <button type="button" className="link-button" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>Leave out</button> : null}
              {l.unclear.length ? <div className="notice notice-warn" role="note">{l.unclear.map((m) => (<div key={m}>{m}</div>))}<button type="button" className="secondary" onClick={() => set(l.key, { unclear: [] })}>I have checked this line</button></div> : null}
              {own.map((m) => (<div key={m} className="field-error">{m}</div>))}
            </div>
          );
        })}
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <div className="row"><button type="button" className="secondary" onClick={() => setLines([...lines, emptyLine()])}>Add a line</button></div>
      </Section>
      <Section title="Whom to ask" aside={`${vendors.length} chosen; 3 to 5 is usual`}>
        <FormField label="Find a vendor or broker"><input type="search" name="findVendor" value={find} onChange={(e) => setFind(e.target.value)} /></FormField>
        <div className="max-h-64 overflow-y-auto">
          {shown.map((v) => (<label key={v.id} className="check"><input type="checkbox" aria-label={v.name} checked={vendors.includes(v.id)} onChange={() => setVendors(vendors.includes(v.id) ? vendors.filter((x) => x !== v.id) : [...vendors, v.id])} /> {v.name} {v.broker ? <Badge kind="info">Broker{v.brokeragePct ? ` ${v.brokeragePct} %` : ''}</Badge> : null}</label>))}
          {shown.length === 0 ? <p className="muted">No vendor with this name.</p> : null}
        </div>
        {errors.vendorIds ? <p className="field-error">{errors.vendorIds}</p> : null}
      </Section>
      <Problem message={problem} />
      <div className="row"><button type="button" className="primary" onClick={() => void save()}>Make the RFQ (gives the number)</button><button type="button" className="link-button" onClick={() => navigate(enquiryId ? `/enquiries/${enquiryId}` : '/rfqs')}>Cancel</button></div>
    </section>
  );
}

// ---------- one RFQ: messages, replies, comparison ----------

interface Reply { id: number; rfqVendorId: number; vendor: string; rate: string | null; rateBasis: string; ratePerKg: string | null; make: string | null; condition: string | null; paymentDays: number | null; brokeragePct: string | null; deliveryPointId: number | null; delivery: string | null; freightPerKg: string | null; validUntil: string | null; expired: boolean | null; landedPerKg: string | null; lowest: boolean }
interface RfqLine { id: number; lineNo: number; grade: string; size: string; quantity: string; unit: string; weightKg: string | null; makeWanted: string | null; conditionWanted: string | null; chosenReplyId: number | null; choiceReason: string | null; chosenBy: string | null; replies: Reply[] }
interface Asked { id: number; vendorId: number; name: string; status: string; statusLabel: string; askedAt: string | null; vendorRef: string | null; replyText: string | null; repliedAt: string | null }
interface Detail { rfq: { id: number; number: string; status: string; statusReason: string | null; createdAt: string; createdBy: string; enquiryId: number | null; customer: string | null }; lines: RfqLine[]; vendors: Asked[]; message: string; may: { edit: boolean } }

export function RfqViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<Detail | null>(null);
  const [c, setC] = useState<Choices | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => Promise.all([api<Detail>('GET', `/rfqs/${id}`).then(setD), api<Choices>('GET', '/rfqs/choices').then(setC)]).then(() => undefined).catch((e) => setProblem(message(e))), [id]);
  useEffect(() => void load(), [load]);
  if (!d || !c) return <Problem message={problem ?? 'Loading…'} />;
  const copy = () => navigator.clipboard.writeText(d.message).then(() => toast.success('Copied: paste it in WhatsApp.')).catch(() => toast.error('Copying is not allowed here: select the text and copy it.'));
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go('/rfqs', 'Vendor RFQ')}{d.rfq.enquiryId ? <> · {go(`/enquiries/${d.rfq.enquiryId}`, `Enquiry ${d.rfq.enquiryId}`)}</> : null}</div>
          <h2><code>{d.rfq.number}</code>{d.rfq.customer ? ` — for ${d.rfq.customer}` : ''}</h2>
          <div><Badge kind={d.rfq.status === 'open' ? 'info' : 'off'}>{d.rfq.status === 'open' ? 'Open' : 'Closed'}</Badge> <span className="small muted">{d.rfq.createdBy} · {when(d.rfq.createdAt)}{d.rfq.statusReason ? ` · ${d.rfq.statusReason}` : ''}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="rfq" />
          {d.rfq.enquiryId ? <button type="button" className="secondary" onClick={() => navigate(`/enquiries/${d.rfq.enquiryId}`)}>Back to the enquiry</button> : null}
          {d.may.edit ? <ReasonAction label="Close the RFQ" placeholder="Why is it finished?" onConfirm={(reason) => api('POST', `/rfqs/${id}/close`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      <Card title="The message for every vendor" wide>
        <p className="small muted">It never names the customer, our rate or the other vendors.</p>
        <pre className="whitespace-pre-wrap" aria-label="Message">{d.message}</pre>
        <div className="row"><button type="button" className="primary" onClick={() => void copy()}>Copy for WhatsApp</button><a className="button-link" href={`/rfqs/${id}/request.pdf`}>Download PDF</a></div>
      </Card>
      <Card title="Vendors and replies" wide>
        {d.vendors.map((v) => <VendorReply key={`${v.id}${v.status}${v.repliedAt}`} rfqId={id} v={v} lines={d.lines} c={c} open={d.may.edit} onDone={load} />)}
      </Card>
      {d.lines.map((l) => (
        <Card key={l.id} title={`Compare: item ${l.lineNo}, ${l.grade} ${l.size}, ${l.quantity} ${l.unit}`} wide>
          {l.replies.length === 0 ? <p className="muted">No rate yet.</p> : (
            <div className="overflow-x-auto">
              <table className="list" aria-label={`Comparison of item ${l.lineNo}`}>
                <thead><tr><th>Vendor</th><th>Rate</th><th>Make</th><th>Condition</th><th>Payment</th><th>Brokerage</th><th>Delivery</th><th>Valid until</th><th className="num">Landed ₹ per kg</th><th></th></tr></thead>
                <tbody>{l.replies.map((r) => (
                  <tr key={r.id}>
                    <td data-label="Vendor">{r.vendor}</td>
                    <td data-label="Rate">{r.rate ? rupees(r.rate) : '—'} {r.rateBasis === 'per_kg' ? 'per kg' : `per piece${r.ratePerKg ? ` (${rupees(r.ratePerKg)} per kg)` : ''}`}</td>
                    <td data-label="Make">{r.make ?? '—'}</td><td data-label="Condition">{r.condition ?? '—'}</td>
                    <td data-label="Payment">{r.paymentDays === null ? '—' : `${r.paymentDays} days`}</td>
                    <td data-label="Brokerage">{r.brokeragePct ? `${r.brokeragePct} %` : '—'}</td>
                    <td data-label="Delivery">{r.delivery ?? '—'}{r.freightPerKg === null ? <div className="small muted">freight not set</div> : <div className="small muted">+ {rupees(r.freightPerKg)} per kg</div>}</td>
                    <td data-label="Valid until">{r.validUntil ? date(r.validUntil) : '—'} {r.expired ? <Badge kind="warn">Over</Badge> : null}</td>
                    <td data-label="Landed" className="num"><strong>{r.landedPerKg ? rupees(r.landedPerKg) : '—'}</strong> {r.lowest ? <Badge kind="ok">Lowest</Badge> : null}</td>
                    <td>{l.chosenReplyId === r.id ? <Badge kind="ok">Chosen</Badge> : d.may.edit ? r.lowest
                      ? <button type="button" className="secondary" onClick={() => void api('POST', `/rfqs/${id}/choose`, { replyId: r.id }).then(() => (toast.success(`${r.vendor} is chosen.`), load())).catch((e) => toast.error(message(e)))}>Choose</button>
                      : <ReasonAction label="Choose" placeholder="Why not the lowest?" onConfirm={(reason) => api('POST', `/rfqs/${id}/choose`, { replyId: r.id, reason }).then(load)} /> : null}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {l.chosenReplyId ? <p className="small">Chosen by {l.chosenBy}{l.choiceReason ? `: ${l.choiceReason}` : ''}. Its landed cost is the cost on the quotation until the vendor’s validity is over.</p> : null}
        </Card>
      ))}
    </div>
  );
}

const noLine = { rate: '', rateBasis: '', make: '', condition: '' };
function VendorReply({ rfqId, v, lines, c, open, onDone }: { rfqId: number; v: Asked; lines: RfqLine[]; c: Choices; open: boolean; onDone: () => Promise<void> }) {
  const usual = c.vendors.find((x) => x.id === v.vendorId);
  const had = lines.flatMap((l) => l.replies.filter((r) => r.rfqVendorId === v.id).map((r) => ({ lineNo: l.lineNo, ...r })));
  const one = had[0];
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(v.replyText ?? '');
  const [f, setF] = useState({ vendorRef: v.vendorRef ?? '', paymentDays: one ? String(one.paymentDays ?? '') : String(usual?.creditDays || ''), brokeragePct: one ? (one.brokeragePct ?? '') : (usual?.brokeragePct ?? ''), deliveryPointId: String(one?.deliveryPointId ?? ''), validUntil: one?.validUntil ?? '' });
  const [rows, setRows] = useState(() => Object.fromEntries(lines.map((l) => { const r = had.find((x) => x.lineNo === l.lineNo); return [l.lineNo, r ? { rate: r.rate ?? '', rateBasis: r.rateBasis, make: r.make ?? '', condition: r.condition ?? '' } : noLine]; })) as Record<number, typeof noLine>);
  const [unclear, setUnclear] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  async function read() {
    try {
      const r = await api<{ vendorRef: string | null; broker: string | null; notAvailable: boolean; paymentDays: string | null; brokeragePct: string | null; deliveryPointId: number | null; validUntil: string | null; unclear: string[]; lines: { lineNo: number; rate: string | null; rateBasis: string | null; make: string | null; condition: string | null; unclear: string[] }[] }>('POST', `/rfqs/${rfqId}/read`, { text });
      setF((x) => ({ vendorRef: r.vendorRef ?? x.vendorRef, paymentDays: r.paymentDays ?? x.paymentDays, brokeragePct: r.brokeragePct ?? x.brokeragePct, deliveryPointId: r.deliveryPointId ? String(r.deliveryPointId) : x.deliveryPointId, validUntil: r.validUntil ?? x.validUntil }));
      setRows(Object.fromEntries(r.lines.map((l) => [l.lineNo, { rate: l.rate ?? '', rateBasis: l.rateBasis ?? '', make: l.make ?? '', condition: l.condition ?? '' }])));
      setUnclear([...(r.notAvailable ? ['The vendor writes that it is not available: press "Not available".'] : []), ...r.unclear, ...r.lines.flatMap((l) => l.unclear.map((u) => (lines.length > 1 ? `Item ${l.lineNo}: ${u}` : u))), ...(r.validUntil || r.notAvailable ? [] : ['Until when is the rate held? Ask, and enter the date: without it the reply cannot be chosen.'])]);
    } catch (err) {
      setProblem(message(err));
    }
  }
  async function save(notAvailable: boolean) {
    setErrors({});
    setProblem(null);
    try {
      await api('POST', `/rfqs/${rfqId}/vendors/${v.id}/reply`, { notAvailable, text, ...f, lines: lines.map((l) => ({ lineNo: l.lineNo, ...rows[l.lineNo] })) });
      await onDone();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  const box = (key: keyof typeof f, label: string, hint?: string) => <FormField label={label} error={errors[key]} hint={hint}><input type={key === 'validUntil' ? 'date' : 'text'} name={key} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></FormField>;
  return (
    <div className="card card-wide" aria-label={v.name}>
      <div className="row">
        <strong>{v.name}</strong> {usual?.broker ? <Badge kind="info">Broker</Badge> : null} <Badge kind={v.status === 'replied' ? 'ok' : v.status === 'not_available' ? 'off' : 'warn'}>{v.statusLabel}</Badge>
        {v.vendorRef ? <span className="small muted">their number {v.vendorRef}</span> : null}
        {v.askedAt ? <span className="small muted">asked {when(v.askedAt)}</span> : open ? <button type="button" className="secondary" onClick={() => void api('POST', `/rfqs/${rfqId}/vendors/${v.id}/asked`, { via: 'whatsapp' }).then(onDone).catch((e) => setProblem(message(e)))}>I have sent it</button> : null}
        {open && !editing ? <button type="button" className="secondary" onClick={() => setEditing(true)}>{v.status === 'waiting' ? 'Enter the reply' : 'Correct the reply'}</button> : null}
      </div>
      {editing ? (
        <div>
          <FormField label="Paste the reply" wide hint="Broker, quotation number, rate, make, condition, payment, brokerage, delivery and validity are read. You can also type below."><textarea name="replyText" rows={4} value={text} onChange={(e) => setText(e.target.value)} /></FormField>
          <div className="row"><button type="button" className="secondary" disabled={!text.trim()} onClick={() => void read()}>Read the reply</button></div>
          {unclear.length ? <div className="notice notice-warn" role="note">{unclear.map((u) => (<div key={u}>{u}</div>))}</div> : null}
          {lines.map((l) => {
            const r = rows[l.lineNo] ?? noLine;
            const change = (p: Partial<typeof noLine>) => setRows({ ...rows, [l.lineNo]: { ...r, ...p } });
            return (
              <div key={l.id} className="mt-1 flex flex-wrap items-center gap-1">
                <span className="small">Item {l.lineNo}: {l.grade} {l.size}</span>
                <input type="text" name={`rate.${l.lineNo}`} aria-label={`Rate of item ${l.lineNo}`} placeholder="₹ rate" inputMode="decimal" size={8} value={r.rate} onChange={(e) => change({ rate: e.target.value })} />
                <select name={`basis.${l.lineNo}`} aria-label={`Basis of item ${l.lineNo}`} value={r.rateBasis} onChange={(e) => change({ rateBasis: e.target.value })}><option value="">per…</option><option value="per_kg">per kg</option><option value="per_piece">per piece</option></select>
                <input type="text" aria-label={`Make of item ${l.lineNo}`} placeholder="Make" size={10} value={r.make} onChange={(e) => change({ make: e.target.value })} />
                <input type="text" aria-label={`Condition of item ${l.lineNo}`} placeholder="Condition" size={12} value={r.condition} onChange={(e) => change({ condition: e.target.value })} />
                {Object.entries(errors).filter(([k]) => k.startsWith(`lines.${l.lineNo}.`)).map(([k, m]) => (<span key={k} className="field-error">{m}</span>))}
              </div>
            );
          })}
          <Fields>
            {box('vendorRef', 'Their quotation number')}
            {box('paymentDays', 'Payment (days)')}
            {box('brokeragePct', 'Brokerage (%)')}
            <FormField label="Delivery point"><select name="deliveryPointId" value={f.deliveryPointId} onChange={(e) => setF({ ...f, deliveryPointId: e.target.value })}><option value="">Not told</option>{c.deliveryPoints.filter((p) => p.isActive || String(p.id) === f.deliveryPointId).map((p) => (<option key={p.id} value={p.id}>{p.name}{p.freightPerKg === null ? ' (freight not set)' : ` (+ ${rupees(p.freightPerKg)} per kg)`}</option>))}</select></FormField>
            {box('validUntil', 'Rate held until')}
          </Fields>
          {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
          <Problem message={problem} />
          <div className="row"><button type="button" className="primary" onClick={() => void save(false)}>Save the reply</button><button type="button" className="secondary" onClick={() => void save(true)}>Not available</button><button type="button" className="link-button" onClick={() => setEditing(false)}>Cancel</button></div>
        </div>
      ) : <Problem message={problem} />}
    </div>
  );
}
