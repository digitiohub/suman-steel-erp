// Cutting, delivery challans, sales invoices and credit notes. The server checks every rule; the screen gathers the
// words and shows the answer. Amounts and weights travel as text, exactly as typed.

import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, message, plain } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';
import { StepBox } from '../sales/LineGrid';
import { siteLabel, useSites } from '../sales/sites';
import { VIA } from './Quotations';

export const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`)) : '—');
export const go = (to: string, text: ReactNode) => (
  <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
    {text}
  </a>
);
export type Tone = 'plain' | 'ok' | 'off' | 'warn' | 'info';

/** Loads a document and reloads it after each step. */
export function useDoc<T>(url: string): [T | null, string | null, () => Promise<void>] {
  const [d, setD] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => api<T>('GET', url).then(setD).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [url]);
  return [d, problem, load];
}

export function Head({ back, title, badge, tone, sub, slug, children }: { back: [string, string]; title: ReactNode; badge: string; tone: Tone; sub?: ReactNode; slug: string; children?: ReactNode }) {
  return (
    <div className="view-head card card-wide">
      <div>
        <div className="small muted">{go(back[0], back[1])}</div>
        <h2>{title}</h2>
        <div>
          <Badge kind={tone}>{badge}</Badge> {sub ? <span className="small muted">{sub}</span> : null}
        </div>
      </div>
      <div className="view-actions">
        <HowToButton slug={slug} />
        {children}
      </div>
    </div>
  );
}

export function Waiting({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <Card title={title} wide>
      <ul>
        {items.map((w) => (
          <li key={w}>{plain(w)}</li>
        ))}
      </ul>
    </Card>
  );
}

// =================================================================================================================
// Cutting
// =================================================================================================================
interface ToCut { orderLineId: number; order: string; lineNo: number; customer: string; product: string; quantity: string; lengthMm: string; widthMm: string | null; finishSize: string | null; roughSize: string | null; lightCut: boolean; nesting: boolean; deliveryDate: string | null; cut: number; planned: number }
interface Choices { machines: { id: number; name: string; kerfMm: string }[]; operators: { id: number; name: string }[] }

function PlanCut({ line, choices, done }: { line: ToCut; choices: Choices; done: () => void }) {
  const left = Math.max(0, Number(line.quantity) - line.cut - line.planned);
  const [machineId, setMachine] = useState(String(choices.machines[0]?.id ?? ''));
  const [pieces, setPieces] = useState(String(left));
  const [length, setLength] = useState(line.lengthMm);
  const [operatorId, setOperator] = useState('');
  const [bars, setBars] = useState<{ pieceId: number; number: string; product: string; lengthMm: string | null; weightKg: string; remnant: boolean }[]>([]);
  const [pieceId, setPiece] = useState('');
  const [barNumber, setBarNumber] = useState('');
  const [skipNest, setSkipNest] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ bars: typeof bars }>('GET', `/cutting/suggest?lineId=${line.orderLineId}&lengthMm=${length}&pieces=${pieces || 1}&machineId=${machineId}`)
      .then((r) => (setBars(r.bars), setPiece(r.bars[0] ? String(r.bars[0].pieceId) : '')))
      .catch(() => setBars([]));
  }, [line.orderLineId, length, pieces, machineId]);
  async function plan() {
    setProblem(null);
    try {
      const body = { orderLineId: line.orderLineId, pieceId: pieceId ? Number(pieceId) : null, barNumber: pieceId ? null : barNumber, machineId: Number(machineId), operatorId: operatorId ? Number(operatorId) : null, cutLengthMm: length, cutWidthMm: line.widthMm, pieces, skipNestReason: line.nesting ? skipNest || null : null };
      const r = await api<{ id: number }>('POST', '/cutting', body);
      toast.success('The cut is planned.');
      navigate(`/cutting/${r.id}`);
      done();
    } catch (err) {
      setProblem(message(err));
    }
  }
  return (
    <div className="row">
      <label className="small">
        Pieces <input type="text" aria-label="Pieces to cut" size={4} inputMode="numeric" value={pieces} onChange={(e) => setPieces(e.target.value)} />
      </label>
      <label className="small">
        Length (mm) <input type="text" aria-label="Length to cut" size={6} inputMode="decimal" value={length} onChange={(e) => setLength(e.target.value)} />
      </label>
      <select aria-label="Machine" value={machineId} onChange={(e) => setMachine(e.target.value)}>
        {choices.machines.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name} ({m.kerfMm} mm blade)
          </option>
        ))}
      </select>
      <select aria-label="Bar to cut" value={pieceId} onChange={(e) => setPiece(e.target.value)}>
        {bars.map((b) => (
          <option key={b.pieceId} value={b.pieceId}>
            {b.number} · {b.lengthMm ?? '?'} mm · {b.weightKg} kg{b.remnant ? ' · remnant' : ''}
          </option>
        ))}
        <option value="">Type a bar number…</option>
      </select>
      {!pieceId ? <input type="text" aria-label="Bar number" placeholder="Bar number" size={12} value={barNumber} onChange={(e) => setBarNumber(e.target.value)} /> : null}
      <select aria-label="Operator" value={operatorId} onChange={(e) => setOperator(e.target.value)}>
        <option value="">Operator…</option>
        {choices.operators.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      {line.nesting ? <input type="text" aria-label="Why no plate layout" placeholder="Why without a plate layout?" size={26} value={skipNest} onChange={(e) => setSkipNest(e.target.value)} /> : null}
      <button type="button" className="primary" onClick={() => void plan()}>
        Plan the cut
      </button>
      <Problem message={problem} />
    </div>
  );
}

export function CuttingScreen({ canPlan, isOwner }: { canPlan: boolean; isOwner: boolean }) {
  const [lines, setLines] = useState<ToCut[] | null>(null);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const load = () => api<{ lines: ToCut[] }>('GET', '/cutting/to-cut').then((r) => setLines(r.lines)).catch(() => setLines([]));
  useEffect(() => {
    void load();
    api<Choices>('GET', '/cutting/choices').then(setChoices).catch(() => setChoices({ machines: [], operators: [] }));
  }, []);
  return (
    <>
      <p className="muted">
        Confirmed orders that need cutting, earliest delivery first. Plan each cut on a bar (remnants first), release it to the floor, then weigh every piece: that is when stock goes down. <HowToButton slug="cutting" />
      </p>
      <Card title="To cut" wide>
        {!lines ? <p className="muted">Loading…</p> : lines.length === 0 ? <p className="muted">Nothing is waiting to be cut.</p> : null}
        <ul className="plain-list">
          {(lines ?? []).map((l) => (
            <li key={l.orderLineId}>
              <strong>{l.order}</strong> line {l.lineNo} · {l.customer} · {l.product} — {l.quantity.replace(/\.0+$/, '')} × {l.lengthMm} mm
              {l.finishSize ? ` (finish ${l.finishSize}${l.roughSize ? `, rough ${l.roughSize}` : ''}${l.lightCut ? ', light cut' : ''})` : ''} · cut {l.cut}, planned {l.planned} · delivery {day(l.deliveryDate)}{' '}
              {canPlan && choices ? (
                open === l.orderLineId ? (
                  <PlanCut line={l} choices={choices} done={() => (setOpen(null), void load())} />
                ) : l.nesting ? (
                  <>
                    <button type="button" className="secondary" onClick={() => navigate('/nests/new')}>Lay it out on a plate</button>
                    {isOwner ? <button type="button" className="link-button" onClick={() => setOpen(l.orderLineId)}>Cut it without a layout</button> : null}
                  </>
                ) : (
                  <button type="button" className="secondary" onClick={() => setOpen(l.orderLineId)}>
                    Plan a cut
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      <ListPage<{ id: number; status: string; statusLabel: string; order: string; lineNo: number; customer: string; product: string; bar: string; pieces: number; lengthMm: string; machine: string; operator: string | null; cutKg: string | null }>
        endpoint="/cutting"
        dataKey="jobs"
        noun={['cutting job', 'cutting jobs']}
        searchHint="Search by order, customer or bar"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'open', label: 'Planned or released' }, { value: 'planned', label: 'Planned' }, { value: 'released', label: 'Released' }, { value: 'weighed', label: 'Cut and weighed' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        columns={[
          { key: 'order', label: 'Order', render: (r) => `${r.order} / ${r.lineNo}` },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'product', label: 'Product', render: (r) => r.product },
          { key: 'bar', label: 'Bar', render: (r) => <code>{r.bar}</code> },
          { key: 'cut', label: 'Cut', render: (r) => `${r.pieces} × ${r.lengthMm} mm` },
          { key: 'operator', label: 'Operator', render: (r) => r.operator ?? '—' },
          { key: 'kg', label: 'Kg', as: 'num', render: (r) => r.cutKg ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={r.status === 'weighed' ? 'ok' : r.status === 'cancelled' ? 'off' : r.status === 'released' ? 'info' : 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/cutting/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
      />
    </>
  );
}

interface JobDetail {
  job: { id: number; status: string; statusLabel: string; order: string; orderId: number; lineNo: number; product: string; customer: string; bar: string; barLengthMm: string | null; machine: string; kerfMm: string; operator: string | null; lengthMm: string; widthMm: string | null; pieces: number; barKg: string | null; cutKg: string | null; remnantKg: string | null; scrapKg: string | null; lossKg: string | null; calcKg: string | null; finishSize: string | null; roughSize: string | null; lightCut: boolean; plannedBy: string; weighedBy: string | null; statusReason: string | null };
  made: { id: number; number: string; source: string; lengthMm: string | null; weightKg: string; location: string | null }[];
  may: { release: boolean; weigh: boolean; cancel: boolean };
}

export function CuttingJobScreen({ id }: { id: number }) {
  const [d, problem, load] = useDoc<JobDetail>(`/cutting/${id}`);
  const [weights, setWeights] = useState<string[]>([]);
  const [remLen, setRemLen] = useState('');
  const [remKg, setRemKg] = useState('');
  const [operators, setOperators] = useState<{ id: number; name: string }[]>([]);
  const [operatorId, setOperator] = useState('');
  useEffect(() => {
    api<Choices>('GET', '/cutting/choices').then((c) => setOperators(c.operators)).catch(() => setOperators([]));
  }, []);
  useEffect(() => {
    if (d) setWeights(Array.from({ length: d.job.pieces }, (_, i) => weights[i] ?? ''));
  }, [d?.job.pieces]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const j = d.job;
  return (
    <div className="view">
      <Head back={['/cutting', 'Cutting']} title={`Cut for ${j.order} / ${j.lineNo}`} badge={j.statusLabel} tone={j.status === 'weighed' ? 'ok' : j.status === 'cancelled' ? 'off' : 'info'} sub={`planned by ${j.plannedBy}${j.weighedBy ? `, weighed by ${j.weighedBy}` : ''}`} slug="cutting">
        {d.may.cancel ? <ReasonAction label="Cancel the cut" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/cutting/${id}/cancel`, { reason }).then(load)} /> : null}
      </Head>
      <Card title="The cut" wide>
        <Facts>
          <Fact label="Customer">{j.customer} · {go(`/sales-orders/${j.orderId}`, j.order)}</Fact>
          <Fact label="Product">{j.product}</Fact>
          <Fact label="Bar">
            <code>{j.bar}</code>
            {j.barLengthMm ? ` · ${j.barLengthMm} mm` : ''}
          </Fact>
          <Fact label="Cut">
            {j.pieces} × {j.lengthMm} mm{j.widthMm ? ` × ${j.widthMm} mm` : ''} · each about {j.calcKg ?? '—'} kg
          </Fact>
          {j.finishSize ? <Fact label="Finish size">{j.finishSize}{j.roughSize ? `, rough ${j.roughSize}` : ''}{j.lightCut ? ' — light cut' : ''}</Fact> : null}
          <Fact label="Machine">{j.machine} ({j.kerfMm} mm blade)</Fact>
          <Fact label="Operator">{j.operator ?? 'Not chosen yet'}</Fact>
          {j.status === 'weighed' ? <Fact label="Weights">bar {j.barKg} kg → cut {j.cutKg} kg, remnant {j.remnantKg} kg, scrap {j.scrapKg} kg, saw loss {j.lossKg} kg</Fact> : null}
          {j.statusReason ? <Fact label="Reason">{j.statusReason}</Fact> : null}
        </Facts>
      </Card>
      {d.may.release ? (
        <Card title="Release to the shop floor" wide>
          <div className="row">
            <select aria-label="Operator" value={operatorId} onChange={(e) => setOperator(e.target.value)}>
              <option value="">The operator chosen…</option>
              {operators.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <ActButton label="Release" kind="primary" run={() => api('POST', `/cutting/${id}/release`, { operatorId: operatorId ? Number(operatorId) : null }).then(load)} />
          </div>
        </Card>
      ) : null}
      {d.may.weigh ? (
        <Card title="Weigh every piece (kg)" wide>
          <div className="row">
            {weights.map((w, i) => (
              <input key={i} aria-label={`Piece ${i + 1} kg`} placeholder={`Piece ${i + 1}`} inputMode="decimal" size={8} value={w} onChange={(e) => setWeights(weights.map((x, k) => (k === i ? e.target.value : x)))} />
            ))}
          </div>
          <div className="row">
            <label className="small">
              What is left: length (mm) <input type="text" aria-label="Remnant length" size={7} inputMode="decimal" value={remLen} onChange={(e) => setRemLen(e.target.value)} />
            </label>
            <label className="small">
              kg <input type="text" aria-label="Remnant kg" size={8} inputMode="decimal" value={remKg} onChange={(e) => setRemKg(e.target.value)} />
            </label>
          </div>
          <p className="small muted">Above the shape’s minimum length what is left becomes a remnant with the bar’s number and a letter; below it, scrap.</p>
          <ActButton label="Save the weights — stock goes down" kind="primary" run={() => api('POST', `/cutting/${id}/weigh`, { weights, remnantLengthMm: remLen || null, remnantKg: remKg || null }).then(load)} />
        </Card>
      ) : null}
      {d.made.length ? (
        <Card title="Pieces made" wide>
          <table className="list">
            <thead>
              <tr><th>Number</th><th>Kind</th><th className="num">Length</th><th className="num">Kg</th><th>Where</th></tr>
            </thead>
            <tbody>
              {d.made.map((p) => (
                <tr key={p.id}>
                  <td><code>{p.number}</code></td>
                  <td>{p.source === 'remnant' ? 'Remnant' : 'Cut piece'}</td>
                  <td className="num">{p.lengthMm ?? '—'}</td>
                  <td className="num">{p.weightKg}</td>
                  <td>{p.location === 'main' ? 'In stock' : p.location ? p.location : 'Sent'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
    </div>
  );
}

// =================================================================================================================
// Delivery challans
// =================================================================================================================
const CH_TONE: Record<string, Tone> = { draft: 'plain', ready: 'info', dispatched: 'info', delivered: 'ok', invoiced: 'ok', cancelled: 'off' };

export function ChallansScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        What goes to the customer: real pieces from stock against confirmed orders. Posting gives the challan its number, takes the pieces out of stock and makes the invoice with the same number. <HowToButton slug="challan" />
      </p>
      <ListPage<{ id: number; number: string | null; status: string; statusLabel: string; customer: string; challanDate: string; pieces: number; weightKg: string | null; value: string; vehicleNo: string | null }>
        endpoint="/challans"
        dataKey="challans"
        noun={['challan', 'challans']}
        searchHint="Search by number, customer, vehicle or LR"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'open', label: 'Not yet invoiced' }, { value: 'invoiced', label: 'Invoiced' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'date', label: 'Date', as: 'line', render: (r) => day(r.challanDate) },
          { key: 'pieces', label: 'Pieces', as: 'num', render: (r) => r.pieces },
          { key: 'kg', label: 'Kg', as: 'num', render: (r) => r.weightKg ?? '—' },
          { key: 'value', label: 'Value', as: 'num', render: (r) => rupees(r.value) },
          { key: 'vehicle', label: 'Vehicle', render: (r) => r.vehicleNo ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={CH_TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/challans/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/challans/new')}>Make a challan</button> : null}
      />
    </>
  );
}

interface ReadyLine { orderLineId: number; order: string; onHold: boolean; lineNo: number; product: string; customerGrade: string | null; quantity: string; unit: string; orderedKg: string | null; sentKg: string; pieces: { pieceId: number; number: string; weightKg: string; lengthMm: string | null; cutForLine: boolean; product: string }[] }

export function ChallanFormScreen() {
  const sites = useSites();
  const params = new URLSearchParams(window.location.search);
  const complaintId = params.get('complaint');
  const [siteId, setSite] = useState(params.get('site') ?? '');
  const [ready, setReady] = useState<ReadyLine[]>([]);
  const [picked, setPicked] = useState<Record<number, { orderLineId: number; printGrade: string }>>({});
  const [deliveryAddressId, setDelivery] = useState('');
  const [vehicleNo, setVehicle] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setPicked({});
    if (!siteId) return setReady([]);
    api<{ lines: ReadyLine[] }>('GET', `/challans/ready?siteId=${siteId}${complaintId ? `&complaintId=${complaintId}` : ''}`).then((r) => setReady(r.lines)).catch((e) => setProblem(message(e)));
  }, [siteId]);
  if (!sites) return <Problem message="Loading…" />;
  const site = sites.find((s) => String(s.id) === siteId);
  async function save() {
    setProblem(null);
    try {
      const lines = Object.entries(picked).map(([pieceId, p]) => ({ pieceId: Number(pieceId), orderLineId: p.orderLineId, printGrade: p.printGrade || null }));
      const r = await api<{ id: number }>('POST', '/challans', { kind: complaintId ? 'replacement' : 'sale', complaintId: complaintId ? Number(complaintId) : null, customerSiteId: Number(siteId), deliveryAddressId: deliveryAddressId ? Number(deliveryAddressId) : null, vehicleNo: vehicleNo || null, lines });
      navigate(`/challans/${r.id}`);
    } catch (err) {
      setProblem(err instanceof ApiError ? message(err) : message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="challan" /></p>
      {complaintId ? <p className="small">A free replacement for complaint {complaintId}: the Owner approves it before it is posted, and it has no invoice.</p> : null}
      <Section title="Customer">
        <FormField label="Customer and plant" required>
          <select name="customerSiteId" value={siteId} disabled={!!complaintId} onChange={(e) => setSite(e.target.value)}>
            <option value="">Choose…</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {siteLabel(s)}
              </option>
            ))}
          </select>
        </FormField>
        {site ? (
          <FormField label="Delivery address" hint="The default when left empty.">
            <select name="deliveryAddressId" value={deliveryAddressId} onChange={(e) => setDelivery(e.target.value)}>
              <option value="">The default</option>
              {site.addresses.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.kind === 'billing' ? 'Billing: ' : ''}
                  {a.text}
                </option>
              ))}
            </select>
          </FormField>
        ) : null}
        <FormField label="Vehicle number">
          <input type="text" name="vehicleNo" value={vehicleNo} onChange={(e) => setVehicle(e.target.value)} />
        </FormField>
      </Section>
      <Section title="Pieces to send" aside="Pieces cut for a line come first; every line is a real piece from stock">
        {siteId && ready.length === 0 ? <p className="muted">This plant has no confirmed order waiting.</p> : null}
        {ready.map((l) => (
          <div key={l.orderLineId} className="section-block">
            <p>
              <strong>{l.order}</strong> line {l.lineNo}: {l.product} — ordered {l.quantity.replace(/\.0+$/, '')} {l.unit}
              {l.orderedKg ? ` (${l.orderedKg} kg)` : ''}, sent {l.sentKg} kg {l.onHold ? <Badge kind="warn">On hold</Badge> : null}
            </p>
            {l.pieces.length === 0 ? <p className="small muted">No free piece of this product in stock.</p> : null}
            <div className="row">
              {l.pieces.map((p) => (
                <label key={p.pieceId} className="small">
                  <input
                    type="checkbox"
                    checked={!!picked[p.pieceId]}
                    onChange={(e) => {
                      const next = { ...picked };
                      if (e.target.checked) next[p.pieceId] = { orderLineId: l.orderLineId, printGrade: l.customerGrade ?? '' };
                      else delete next[p.pieceId];
                      setPicked(next);
                    }}
                  />{' '}
                  {p.number} · {p.weightKg} kg{p.lengthMm ? ` · ${p.lengthMm} mm` : ''}
                  {p.cutForLine ? ' · cut for this line' : ''}
                </label>
              ))}
            </div>
          </div>
        ))}
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" disabled={!Object.keys(picked).length} onClick={() => void save()}>
          Save the draft challan
        </button>
        <button type="button" className="link-button" onClick={() => navigate('/challans')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

interface ChallanDetail {
  challan: { id: number; number: string | null; kind: string; status: string; statusLabel: string; customer: string; plant: string; deliveryAddress: string | null; challanDate: string; freightTerms: string | null; transporter: string | null; transporterId: number | null; vehicleNo: string | null; lrNo: string | null; lrDate: string | null; ewayBillNo: string | null; ewayConsolidatedNo: string | null; ewayNeeded: boolean; receivedNote: string | null; statusReason: string | null; madeBy: string; postedBy: string | null; value: string; problems: string[]; invoiceId: number | null; invoiceStatus: string | null; creditApprovedBy: string | null; overSendApprovedBy: string | null };
  lines: { id: number; lineNo: number; order: string | null; piece: string; product: string; printGrade: string | null; pieces: number; weightKg: string; lengthMm: string | null; heatNo: string | null; amount: string | null; rate: string | null }[];
  scrapLines: { id: number; family: string; hsn: string | null; kg: string; rate: string; amount: string }[];
  ownLines: { id: number; theirChallanNo: string; grade: string; size: string; pieces: number; cutSize: string | null; cutPieces: number | null; cutKg: string | null; leftKg: string | null; weightKg: string; charge: string | null }[];
  may: { edit: boolean; post: boolean; approveCredit: boolean; approveOverSend: boolean; approveKind: boolean; transport: boolean; dispatch: boolean; deliver: boolean; cancel: boolean; print: boolean };
}

export function ChallanViewScreen({ id }: { id: number }) {
  const [d, problem, load] = useDoc<ChallanDetail>(`/challans/${id}`);
  const [t, setT] = useState<{ vehicleNo: string; lrNo: string; lrDate: string; ewayBillNo: string; ewayConsolidatedNo: string } | null>(null);
  const [note, setNote] = useState('');
  const [shortage, setShortage] = useState(false);
  useEffect(() => {
    if (d) setT({ vehicleNo: d.challan.vehicleNo ?? '', lrNo: d.challan.lrNo ?? '', lrDate: d.challan.lrDate ?? '', ewayBillNo: d.challan.ewayBillNo ?? '', ewayConsolidatedNo: d.challan.ewayConsolidatedNo ?? '' });
  }, [d?.challan.id, d?.challan.status]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const c = d.challan;
  return (
    <div className="view">
      <Head back={['/challans', 'Challans']} title={c.number ? <code>{c.number}</code> : 'Draft challan'} badge={c.statusLabel} tone={CH_TONE[c.status] ?? 'plain'} sub={`made by ${c.madeBy}${c.postedBy ? `, posted by ${c.postedBy}` : ''}`} slug="challan">
        {d.may.approveCredit ? <ReasonAction label="Approve the credit" kind="primary" placeholder="Why is it approved?" onConfirm={(reason) => api('POST', `/challans/${id}/approve-credit`, { reason }).then(load)} /> : null}
        {d.may.approveOverSend ? <ReasonAction label="Approve sending more" kind="primary" placeholder="Why?" onConfirm={(reason) => api('POST', `/challans/${id}/approve-over-send`, { reason }).then(load)} /> : null}
        {d.may.approveKind ? <ReasonAction label="Approve this challan" kind="primary" placeholder="Why?" onConfirm={(reason) => api('POST', `/challans/${id}/approve`, { reason }).then(load)} /> : null}
        {d.may.post ? (
          <ConfirmAction label="Post the challan" title="Post this challan?" description="It gets its number, the pieces leave stock, and the invoice with the same number is made as a draft." confirmLabel="Yes, post it"
            onConfirm={() => api<{ number: string }>('POST', `/challans/${id}/post`, {}).then(async (x) => (toast.success(`Challan ${x.number} posted; invoice ${x.number} is waiting as a draft.`), await load()))} />
        ) : null}
        {d.may.print ? <a className="button-link secondary" href={`/challans/${id}/challan.pdf`} target="_blank" rel="noreferrer">Print (PDF)</a> : null}
        {d.may.dispatch ? <ActButton label="Dispatched" run={() => api('POST', `/challans/${id}/dispatched`, {}).then(load)} /> : null}
        {c.invoiceId ? <button type="button" className="secondary" onClick={() => navigate(`/invoices/${c.invoiceId}`)}>Open the invoice</button> : null}
        {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why is it cancelled?" onConfirm={(reason) => api('POST', `/challans/${id}/cancel`, { reason }).then(load)} /> : null}
      </Head>
      {c.status === 'draft' ? <Waiting title="Before it can be posted" items={c.problems} /> : null}
      {c.ewayNeeded && !c.ewayBillNo && c.status !== 'draft' && c.status !== 'cancelled' ? (
        <Card title="e-Way bill needed" wide>
          <p>This challan is above the e-way bill limit: enter the e-way bill number below before printing.</p>
        </Card>
      ) : null}
      <Card title="The challan" wide>
        <Facts>
          <Fact label="Customer">{c.customer} · {c.plant}</Fact>
          <Fact label="Delivered to">{c.deliveryAddress ?? 'The billing address'}</Fact>
          <Fact label="Date">{day(c.challanDate)}</Fact>
          <Fact label="Value with GST">{rupees(c.value)}</Fact>
          <Fact label="Transport">{[c.transporter, c.vehicleNo, c.lrNo ? `LR ${c.lrNo}` : null, c.ewayBillNo ? `e-way ${c.ewayBillNo}` : null, c.ewayConsolidatedNo ? `consolidated ${c.ewayConsolidatedNo}` : null].filter(Boolean).join(' · ') || '—'}</Fact>
          {c.receivedNote ? <Fact label="At the customer">{c.receivedNote}</Fact> : null}
          {c.statusReason ? <Fact label="Reason">{c.statusReason}</Fact> : null}
        </Facts>
        <table className="list">
          <thead>
            <tr><th>#</th><th>Item</th><th>Piece</th><th>Heat</th><th>Order</th><th className="num">Pcs</th><th className="num">Kg</th><th className="num">Value</th></tr>
          </thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>{l.printGrade ?? l.product}{l.lengthMm ? ` × ${l.lengthMm} mm` : ''}</td>
                <td><code>{l.piece}</code></td>
                <td>{l.heatNo ?? '—'}</td>
                <td>{l.order ?? '—'}</td>
                <td className="num">{l.pieces}</td>
                <td className="num">{l.weightKg}</td>
                <td className="num">{l.amount ? rupees(l.amount) : '—'}</td>
              </tr>
            ))}
            {d.scrapLines.map((l, i) => (
              <tr key={`s${l.id}`}>
                <td>{i + 1}</td>
                <td>{l.family} scrap {l.hsn ? <span className="small muted">HSN {l.hsn}</span> : <Badge kind="warn">No HSN code yet</Badge>}</td>
                <td colSpan={3}>at {rupees(l.rate)} per kg</td>
                <td />
                <td className="num">{l.kg}</td>
                <td className="num">{rupees(l.amount)}</td>
              </tr>
            ))}
            {d.ownLines.map((l, i) => (
              <tr key={`o${l.id}`}>
                <td>{i + 1}</td>
                <td>Customer’s own {l.grade} {l.size}{l.cutSize ? ` cut to ${l.cutSize}` : ', not cut'}</td>
                <td colSpan={3}>their challan {l.theirChallanNo}</td>
                <td className="num">{l.cutPieces ?? l.pieces}</td>
                <td className="num">{l.cutKg ? `${l.cutKg}${l.leftKg && l.leftKg !== '0.000' ? ` + ${l.leftKg} left` : ''}` : l.weightKg}</td>
                <td className="num">{l.charge ? `${rupees(l.charge)} cutting` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {d.may.transport && t ? (
        <Card title="Transport and e-way bill" wide>
          <div className="row">
            <input type="text" aria-label="Vehicle number" placeholder="Vehicle" value={t.vehicleNo} onChange={(e) => setT({ ...t, vehicleNo: e.target.value })} size={12} />
            <input type="text" aria-label="LR number" placeholder="LR number" value={t.lrNo} onChange={(e) => setT({ ...t, lrNo: e.target.value })} size={12} />
            <input aria-label="LR date" type="date" value={t.lrDate} onChange={(e) => setT({ ...t, lrDate: e.target.value })} />
            <input type="text" aria-label="e-Way bill number" placeholder="e-Way bill (12 digits)" value={t.ewayBillNo} onChange={(e) => setT({ ...t, ewayBillNo: e.target.value })} size={14} />
            <input type="text" aria-label="Consolidated e-way bill number" placeholder="Consolidated e-way bill (10 digits)" value={t.ewayConsolidatedNo} onChange={(e) => setT({ ...t, ewayConsolidatedNo: e.target.value })} size={16} />
            <ActButton label="Save" run={() => api('POST', `/challans/${id}/transport`, { transporterId: c.transporterId, vehicleNo: t.vehicleNo || null, lrNo: t.lrNo || null, lrDate: t.lrDate || null, ewayBillNo: t.ewayBillNo || null, ewayConsolidatedNo: t.ewayConsolidatedNo || null }).then(load)} />
          </div>
        </Card>
      ) : null}
      {d.may.deliver || c.status === 'invoiced' ? (
        <Card title="Received by the customer" wide>
          <div className="row">
            <input type="text" aria-label="What the customer said" placeholder="Signed, received in full…" value={note} onChange={(e) => setNote(e.target.value)} size={40} />
            <label className="small">
              <input type="checkbox" checked={shortage} onChange={(e) => setShortage(e.target.checked)} /> Short or damaged
            </label>
            <ActButton label="Mark delivered" run={() => api('POST', `/challans/${id}/delivered`, { note: note || null, shortage }).then(load)} />
          </div>
          <p className="small muted">A shortage or damage alerts the Owner at once.</p>
        </Card>
      ) : null}
    </div>
  );
}

// =================================================================================================================
// Sales invoices
// =================================================================================================================
const INV_TONE: Record<string, Tone> = { draft: 'plain', submitted: 'info', posted: 'ok', cancelled: 'off' };

export function InvoicesScreen() {
  return (
    <>
      <p className="muted">
        Each invoice is made with its challan and carries the same number. One person checks and submits it, another approves and posts it; only posted invoices are owed. <HowToButton slug="sales-invoice" />
      </p>
      <ListPage<{ id: number; number: string; status: string; statusLabel: string; customer: string; invoiceDate: string; dueDate: string | null; grandTotal: string; balance: string | null }>
        endpoint="/invoices"
        dataKey="invoices"
        noun={['invoice', 'invoices']}
        searchHint="Search by number or customer"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'submitted', label: 'Waiting for approval' }, { value: 'posted', label: 'Posted' }, { value: 'unpaid', label: 'Posted, not paid' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => <code>{r.number}</code> },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'date', label: 'Date', as: 'line', render: (r) => day(r.invoiceDate) },
          { key: 'due', label: 'Due', as: 'line', render: (r) => day(r.dueDate) },
          { key: 'total', label: 'Total', as: 'num', render: (r) => rupees(r.grandTotal) },
          { key: 'balance', label: 'Still owed', as: 'num', render: (r) => (r.balance === null ? '—' : rupees(r.balance)) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={INV_TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/invoices/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
      />
    </>
  );
}

interface InvoiceDetail {
  invoice: { id: number; number: string; status: string; statusLabel: string; challanId: number; customer: string; plant: string; gstin: string | null; billingAddress: string | null; deliveryAddress: string | null; interState: boolean; invoiceDate: string; dueDate: string | null; challanDate: string; ewayBillNo: string | null; note: string | null; returnNote: string | null; statusReason: string | null; submittedBy: string | null; postedBy: string | null; problems: string[]; balance: string | null; irn: string | null; irnAckNo: string | null; irnAckAt: string | null; irnNeeded: boolean };
  lines: { id: number; lineNo: number; description: string; hsn: string; unit: string; quantity: string; challanKg: string | null; weightKg: string | null; weightReason: string | null; rateBasis: string; orderRate: string | null; rate: string; rateReason: string | null; gstRate: string | null; amount: string | null }[];
  charges: { id: number; chargeId: number; name: string; amount: string; gstRate: string | null }[];
  totals: { taxable: string; cgst: string; sgst: string; igst: string; roundOff: string; grandTotal: string };
  creditNotes: { id: number; number: string | null; status: string; total: string }[];
  sent: { id: number; via: string; sentTo: string; sentBy: string; sentAt: string }[];
  may: { edit: boolean; submit: boolean; return: boolean; post: boolean; cancel: boolean; correct: boolean; creditNote: boolean; print: boolean; approveDiscount?: boolean; irn?: boolean; sent?: boolean };
}

/** I16: the number the government portal gave the invoice, typed from the portal. */
function EInvoiceNumber({ id, done }: { id: number; done: () => void }) {
  const [f, setF] = useState({ irn: '', ackNo: '', ackAt: '' });
  return (
    <Card title="e-Invoice number" wide>
      <p>Register this invoice on the government’s e-invoice portal, then copy the number here. It prints only after that.</p>
      <div className="row">
        <input type="text" aria-label="IRN" placeholder="IRN (64 characters)" size={50} value={f.irn} onChange={(e) => setF({ ...f, irn: e.target.value })} />
        <input type="text" aria-label="Acknowledgement number" placeholder="Acknowledgement no." size={16} value={f.ackNo} onChange={(e) => setF({ ...f, ackNo: e.target.value })} />
        <input type="datetime-local" aria-label="Acknowledgement day and time" value={f.ackAt} onChange={(e) => setF({ ...f, ackAt: e.target.value })} />
        <ActButton label="Save the number" kind="primary" run={() => api('POST', `/invoices/${id}/irn`, f).then(done)} />
      </div>
    </Card>
  );
}

/** I21: the wording of a posted invoice — line descriptions and the note — corrected with a reason. */
function CorrectWording({ id, lines, note, done }: { id: number; lines: { id: number; lineNo: number; description: string }[]; note: string | null; done: () => void }) {
  const [text, setText] = useState<Record<number, string>>(Object.fromEntries(lines.map((l) => [l.id, l.description])));
  const [n, setN] = useState(note ?? '');
  return (
    <Card title="Correct the wording" wide>
      <p className="small muted">Only words change here; anything that changes money goes through a credit note.</p>
      {lines.map((l) => (
        <div key={l.id} className="row"><span className="small">Line {l.lineNo}</span><input type="text" aria-label={`Line ${l.lineNo} wording`} size={60} value={text[l.id] ?? ''} onChange={(e) => setText({ ...text, [l.id]: e.target.value })} /></div>
      ))}
      <div className="row"><span className="small">Note</span><input type="text" aria-label="Invoice note" size={60} value={n} onChange={(e) => setN(e.target.value)} /></div>
      <ReasonAction label="Save the correction" placeholder="Why is it corrected?" onConfirm={(reason) => api('POST', `/invoices/${id}/correct`, { reason, note: n || null, lines: lines.map((l) => ({ id: l.id, description: text[l.id] })) }).then(done)} />
    </Card>
  );
}

export function InvoiceViewScreen({ id }: { id: number }) {
  const [d, problem, load] = useDoc<InvoiceDetail>(`/invoices/${id}`);
  const [edit, setEdit] = useState<{ invoiceDate: string; note: string; lines: Record<number, { weightKg: string; weightReason: string; rate: string; rateReason: string }>; charges: { chargeId: string; amount: string }[] } | null>(null);
  const [chargeList, setChargeList] = useState<{ id: number; name: string }[]>([]);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!d || !d.may.edit) return setEdit(null);
    setEdit({
      invoiceDate: d.invoice.invoiceDate, note: d.invoice.note ?? '',
      lines: Object.fromEntries(d.lines.map((l) => [l.id, { weightKg: l.weightKg ?? '', weightReason: l.weightReason ?? '', rate: l.rate, rateReason: l.rateReason ?? '' }])),
      charges: d.charges.map((c) => ({ chargeId: String(c.chargeId), amount: c.amount })),
    });
    api<{ charges: typeof chargeList }>('GET', '/invoices/charges').then((r) => setChargeList(r.charges)).catch(() => setChargeList([]));
  }, [d]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const v = d.invoice;
  const t = d.totals;
  async function save() {
    setSaveProblem(null);
    try {
      await api('PUT', `/invoices/${id}`, { invoiceDate: edit!.invoiceDate, note: edit!.note, lines: Object.entries(edit!.lines).map(([lid, l]) => ({ id: Number(lid), ...l, weightReason: l.weightReason || null, rateReason: l.rateReason || null })), charges: edit!.charges.filter((c) => c.chargeId) });
      toast.success('Saved.');
      await load();
    } catch (err) {
      setSaveProblem(message(err));
    }
  }
  const setLine = (lid: number, p: Partial<{ weightKg: string; weightReason: string; rate: string; rateReason: string }>) => setEdit({ ...edit!, lines: { ...edit!.lines, [lid]: { ...edit!.lines[lid]!, ...p } } });
  return (
    <div className="view">
      <Head back={['/invoices', 'Invoices']} title={<code>{v.number}</code>} badge={v.statusLabel} tone={INV_TONE[v.status] ?? 'plain'} sub={[v.submittedBy ? `submitted by ${v.submittedBy}` : '', v.postedBy ? `posted by ${v.postedBy}` : ''].filter(Boolean).join(', ')} slug="sales-invoice">
        {d.may.approveDiscount ? <ReasonAction label="Approve the discount" kind="primary" placeholder="Why is it allowed?" onConfirm={(reason) => api('POST', `/invoices/${id}/approve-discount`, { reason }).then(load)} /> : null}
        {d.may.submit ? <ActButton label="Submit for approval" kind="primary" run={() => api('POST', `/invoices/${id}/submit`, {}).then(load)} /> : null}
        {d.may.post ? (
          <ConfirmAction label="Approve and post" title="Post this invoice?" description="It becomes owed by the customer, its due date is fixed and the challan shows as invoiced. A posted invoice is corrected only by a credit note." confirmLabel="Yes, post it"
            onConfirm={() => api('POST', `/invoices/${id}/post`, {}).then(async () => (toast.success('Posted.'), await load()))} />
        ) : null}
        {d.may.return ? <ReasonAction label="Return for correction" placeholder="What has to be corrected?" onConfirm={(reason) => api('POST', `/invoices/${id}/return`, { reason }).then(load)} /> : null}
        {d.may.print ? <a className="button-link secondary" href={`/invoices/${id}/invoice.pdf`} target="_blank" rel="noreferrer">Print (PDF)</a> : null}
        {d.may.creditNote ? <button type="button" className="secondary" onClick={() => navigate(`/credit-notes/new?invoice=${id}`)}>Raise a credit note</button> : null}
        {d.may.cancel ? <ReasonAction label="Cancel the invoice" kind="danger" placeholder="Why is it cancelled?" onConfirm={(reason) => api('POST', `/invoices/${id}/cancel`, { reason }).then(load)} /> : null}
      </Head>
      {v.status === 'draft' || v.status === 'submitted' ? <Waiting title="Before it can be posted" items={v.problems} /> : null}
      {d.may.irn ? <EInvoiceNumber id={id} done={() => void load()} /> : null}
      {v.returnNote ? <Card title="Returned for correction" wide><p>{v.returnNote}</p></Card> : null}
      <Card title="The invoice" wide>
        <Facts>
          <Fact label="Customer">{v.customer} · {v.plant}{v.gstin ? ` · GSTIN ${v.gstin}` : ' · unregistered'}</Fact>
          <Fact label="Billed to">{v.billingAddress ?? '—'}</Fact>
          <Fact label="Delivered to">{v.deliveryAddress ?? 'The billing address'}</Fact>
          <Fact label="Challan">{go(`/challans/${v.challanId}`, `${v.number} of ${day(v.challanDate)}`)}</Fact>
          <Fact label="Date">
            {edit ? <input type="date" aria-label="Invoice date" value={edit.invoiceDate} onChange={(e) => setEdit({ ...edit, invoiceDate: e.target.value })} /> : day(v.invoiceDate)}
          </Fact>
          <Fact label="Due">{v.dueDate ? day(v.dueDate) : 'Fixed when posted'}</Fact>
          <Fact label="GST">{v.interState ? 'IGST' : 'CGST + SGST'}</Fact>
          {v.irn ? <Fact label="e-Invoice"><code>{v.irn}</code>{v.irnAckNo ? ` · acknowledgement ${v.irnAckNo}` : ''}{v.irnAckAt ? ` of ${v.irnAckAt}` : ''}</Fact> : null}
          {v.balance !== null ? <Fact label="Still owed">{rupees(v.balance)}</Fact> : null}
          {v.statusReason ? <Fact label="Reason">{v.statusReason}</Fact> : null}
        </Facts>
        <div className="list-scroll">
          <table className="list lines-table">
            <thead>
              <tr><th>#</th><th>Item</th><th>HSN</th><th className="num">Billed kg</th><th className="num">Rate</th><th className="num">GST</th><th className="num">Value</th></tr>
            </thead>
            <tbody>
              {d.lines.map((l) => {
                const e = edit?.lines[l.id];
                return (
                  <tr key={l.id}>
                    <td>{l.lineNo}</td>
                    <td>{l.description}</td>
                    <td>{l.hsn}</td>
                    <td className="num">
                      {e ? (
                        <>
                          <input type="text" aria-label={`Line ${l.lineNo} billed kg`} size={8} inputMode="decimal" value={e.weightKg} onChange={(x) => setLine(l.id, { weightKg: x.target.value })} />
                          {e.weightKg !== (l.challanKg ?? '') ? <input type="text" aria-label={`Line ${l.lineNo} weight reason`} placeholder="Why?" size={14} value={e.weightReason} onChange={(x) => setLine(l.id, { weightReason: x.target.value })} /> : null}
                          <div className="small muted">challan {l.challanKg ?? '—'}</div>
                        </>
                      ) : (
                        l.weightKg ?? l.quantity
                      )}
                    </td>
                    <td className="num">
                      {e ? (
                        <>
                          <input type="text" aria-label={`Line ${l.lineNo} rate`} size={8} inputMode="decimal" value={e.rate} onChange={(x) => setLine(l.id, { rate: x.target.value })} />
                          {l.orderRate && e.rate !== l.orderRate ? <input type="text" aria-label={`Line ${l.lineNo} rate reason`} placeholder="Why?" size={14} value={e.rateReason} onChange={(x) => setLine(l.id, { rateReason: x.target.value })} /> : null}
                          <div className="small muted">order {l.orderRate ? rupees(l.orderRate) : '—'}</div>
                        </>
                      ) : (
                        rupees(l.rate)
                      )}
                    </td>
                    <td className="num">{l.gstRate ? `${l.gstRate}%` : <Badge kind="warn">HSN not verified</Badge>}</td>
                    <td className="num">{l.amount ? rupees(l.amount) : '—'}</td>
                  </tr>
                );
              })}
              {d.charges.map((c) => (
                <tr key={`c${c.id}`}>
                  <td />
                  <td>{c.name}</td>
                  <td />
                  <td />
                  <td />
                  <td className="num">{c.gstRate ? `${c.gstRate}%` : '—'}</td>
                  <td className="num">{rupees(c.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edit ? (
          <div className="row">
            {edit.charges.map((c, i) => (
              <span key={i}>
                <select aria-label={`Charge ${i + 1}`} value={c.chargeId} onChange={(e) => setEdit({ ...edit, charges: edit.charges.map((x, k) => (k === i ? { ...x, chargeId: e.target.value } : x)) })}>
                  <option value="">Charge…</option>
                  {chargeList.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>
                <input type="text" aria-label={`Charge ${i + 1} amount`} size={8} inputMode="decimal" value={c.amount} onChange={(e) => setEdit({ ...edit, charges: edit.charges.map((x, k) => (k === i ? { ...x, amount: e.target.value } : x)) })} />
              </span>
            ))}
            <button type="button" className="secondary" onClick={() => setEdit({ ...edit, charges: [...edit.charges, { chargeId: '', amount: '' }] })}>
              Add freight or another charge
            </button>
            <button type="button" className="primary" onClick={() => void save()}>
              Save changes
            </button>
          </div>
        ) : null}
        <Problem message={saveProblem} />
        <p>
          Value {rupees(t.taxable)} · {v.interState ? `IGST ${rupees(t.igst)}` : `CGST ${rupees(t.cgst)} + SGST ${rupees(t.sgst)}`} · round-off {t.roundOff} · <strong>Total {rupees(t.grandTotal)}</strong>
        </p>
      </Card>
      {d.may.correct ? <CorrectWording id={id} lines={d.lines} note={v.note} done={() => void load()} /> : null}
      {v.status === 'posted' ? (
        <Card title="Sent to the customer" wide>
          {d.sent.length ? (
            <ul>{d.sent.map((x) => <li key={x.id}>{VIA.find(([k]) => k === x.via)?.[1]} to {x.sentTo} · {x.sentBy}, {new Date(x.sentAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}</li>)}</ul>
          ) : <p className="muted">Not sent yet. Print the PDF, send it, and note it here.</p>}
          {d.may.sent ? <StepBox label="Note that it was sent" confirm="It is sent" endpoint={`/invoices/${id}/sent`} onDone={load} fields={[{ key: 'via', label: 'How', required: true, options: VIA }, { key: 'to', label: 'To whom', required: true, hint: 'A name, number or email' }]} /> : null}
        </Card>
      ) : null}
      {d.creditNotes.length ? (
        <Card title="Credit notes" wide>
          <ul>
            {d.creditNotes.map((n) => (
              <li key={n.id}>
                {go(`/credit-notes/${n.id}`, n.number ?? 'Draft credit note')} · {n.status} · {rupees(n.total)}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

// =================================================================================================================
// Credit notes
// =================================================================================================================
export function CreditNotesScreen() {
  return (
    <>
      <p className="muted">
        Money given back to a customer against a posted invoice: a rate difference, a short supply or returned material. Posted by a second person; it lowers what the invoice still owes. <HowToButton slug="credit-note" />
      </p>
      <ListPage<{ id: number; number: string | null; status: string; statusLabel: string; invoice: string; customer: string; reason: string; noteDate: string; grandTotal: string }>
        endpoint="/credit-notes"
        dataKey="notes"
        noun={['credit note', 'credit notes']}
        searchHint="Search by number, invoice, customer or reason"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'posted', label: 'Posted' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'invoice', label: 'Invoice', render: (r) => r.invoice },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'reason', label: 'Reason', render: (r) => r.reason },
          { key: 'total', label: 'Total', as: 'num', render: (r) => rupees(r.grandTotal) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={r.status === 'posted' ? 'ok' : r.status === 'cancelled' ? 'off' : 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/credit-notes/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
      />
    </>
  );
}

export function CreditNoteFormScreen() {
  const invoiceId = new URLSearchParams(window.location.search).get('invoice') ?? '';
  const complaintId = new URLSearchParams(window.location.search).get('complaint');
  const [inv] = useDoc<InvoiceDetail>(`/invoices/${invoiceId}`);
  const [kind, setKind] = useState('rate_difference');
  const [reason, setReason] = useState('');
  const [rows, setRows] = useState<Record<number, { quantity: string; rate: string }>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  if (!inv) return <Problem message="Loading…" />;
  async function save() {
    setProblem(null);
    try {
      const lines = Object.entries(rows).filter(([, r]) => r.quantity || r.rate).map(([lid, r]) => ({ invoiceLineId: Number(lid), ...r }));
      const r = await api<{ id: number }>('POST', '/credit-notes', { invoiceId: Number(invoiceId), complaintId: complaintId ? Number(complaintId) : null, kind, reason, lines });
      navigate(`/credit-notes/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="credit-note" /></p>
      <Section title={`Against invoice ${inv.invoice.number}`} aside={`Still owed ${inv.invoice.balance ? rupees(inv.invoice.balance) : '—'}`}>
        <FormField label="For" required>
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="rate_difference">Rate difference</option>
            <option value="short_supply">Short supply</option>
            <option value="return">Material returned</option>
            <option value="other">Other</option>
          </select>
        </FormField>
        <FormField label="Reason" required error={errors.reason}>
          <input type="text" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </FormField>
      </Section>
      <Section title="Lines" aside="GST follows the invoice line">
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <table className="list lines-table">
          <thead>
            <tr><th>Invoice line</th><th>Billed</th><th>Kg (or quantity) to credit</th><th>₹ per kg (the difference, or the rate)</th></tr>
          </thead>
          <tbody>
            {inv.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}. {l.description}</td>
                <td>{l.weightKg ?? l.quantity} at {rupees(l.rate)}</td>
                <td><input type="text" aria-label={`Line ${l.lineNo} quantity`} size={8} inputMode="decimal" value={rows[l.id]?.quantity ?? ''} onChange={(e) => setRows({ ...rows, [l.id]: { quantity: e.target.value, rate: rows[l.id]?.rate ?? '' } })} /></td>
                <td><input type="text" aria-label={`Line ${l.lineNo} rate`} size={8} inputMode="decimal" value={rows[l.id]?.rate ?? ''} onChange={(e) => setRows({ ...rows, [l.id]: { quantity: rows[l.id]?.quantity ?? '', rate: e.target.value } })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the draft</button>
        <button type="button" className="link-button" onClick={() => navigate(`/invoices/${invoiceId}`)}>Cancel</button>
      </div>
    </section>
  );
}

export function CreditNoteViewScreen({ id }: { id: number }) {
  const [d, problem, load] = useDoc<{ note: { number: string | null; status: string; statusLabel: string; kind: string; reason: string; statusReason: string | null; invoiceId: number; invoice: string; customer: string; interState: boolean; madeBy: string; postedBy: string | null; invoiceBalance: string }; lines: { id: number; description: string; quantity: string; rate: string; gstRate: string; amount: string }[]; totals: { taxable: string; cgst: string; sgst: string; igst: string; roundOff: string; grandTotal: string }; may: { post: boolean; cancel: boolean } }>(`/credit-notes/${id}`);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const n = d.note;
  return (
    <div className="view">
      <Head back={['/credit-notes', 'Credit notes']} title={n.number ? <code>{n.number}</code> : 'Draft credit note'} badge={n.statusLabel} tone={n.status === 'posted' ? 'ok' : n.status === 'cancelled' ? 'off' : 'plain'} sub={`raised by ${n.madeBy}${n.postedBy ? `, posted by ${n.postedBy}` : ''}`} slug="credit-note">
        {d.may.post ? (
          <ConfirmAction label="Post the credit note" title="Post this credit note?" description="It gets its number and lowers what the invoice still owes. A posted credit note never changes." confirmLabel="Yes, post it"
            onConfirm={() => api('POST', `/credit-notes/${id}/post`, {}).then(async () => (toast.success('Posted.'), await load()))} />
        ) : null}
        {d.may.cancel ? <ReasonAction label="Cancel the draft" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/credit-notes/${id}/cancel`, { reason }).then(load)} /> : null}
      </Head>
      <Card title="The credit note" wide>
        <Facts>
          <Fact label="Customer">{n.customer}</Fact>
          <Fact label="Invoice">{go(`/invoices/${n.invoiceId}`, n.invoice)} · still owes {rupees(n.invoiceBalance)}</Fact>
          <Fact label="Reason">{n.reason}</Fact>
          {n.statusReason ? <Fact label="Cancelled because">{n.statusReason}</Fact> : null}
        </Facts>
        <table className="list">
          <thead><tr><th>Item</th><th className="num">Kg / qty</th><th className="num">Rate</th><th className="num">GST</th><th className="num">Value</th></tr></thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}><td>{l.description}</td><td className="num">{l.quantity}</td><td className="num">{rupees(l.rate)}</td><td className="num">{l.gstRate}%</td><td className="num">{rupees(l.amount)}</td></tr>
            ))}
          </tbody>
        </table>
        <p>Value {rupees(d.totals.taxable)} · {n.interState ? `IGST ${rupees(d.totals.igst)}` : `CGST ${rupees(d.totals.cgst)} + SGST ${rupees(d.totals.sgst)}`} · <strong>Total {rupees(d.totals.grandTotal)}</strong></p>
      </Card>
    </div>
  );
}
