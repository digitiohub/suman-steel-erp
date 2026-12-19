// The customer's own steel, cut by us and sent back, and scrap sold by the kilogram. Both go out on a delivery challan.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, FormField, ListPage, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { siteLabel, useSites } from '../sales/sites';
import { Card, Problem } from '../ui';
import { day, go, type Tone } from './Dispatch';

interface Material { id: number; siteId: number; customer: string; theirChallanNo: string; receivedOn: string; grade: string; size: string; pieces: number; weightKg: string; rack: string | null; cutSize: string | null; cutPieces: number | null; cutKg: string | null; leftKg: string | null; charge: string | null; status: string; statusLabel: string; challanId: number | null; challan: string | null }
const TONE: Record<string, Tone> = { received: 'plain', cut: 'info', returned: 'ok' };

function SiteBox({ value, onChange, error, label }: { value: string; onChange: (v: string) => void; error?: string; label: string }) {
  const sites = useSites();
  return (
    <FormField label={label} required error={error}>
      <select name="customerSiteId" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {(sites ?? []).map((s) => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}
      </select>
    </FormField>
  );
}

/** What the saw made of it, and the charge. */
function RecordCut({ m, done }: { m: Material; done: () => void }) {
  const [f, setF] = useState({ cutSize: m.cutSize ?? '', cutPieces: m.cutPieces ? String(m.cutPieces) : '', cutKg: m.cutKg ?? '', leftKg: m.leftKg ?? '', charge: m.charge ?? '' });
  const box = (k: keyof typeof f, label: string, size: number) => <label className="small">{label} <input type="text" aria-label={label} size={size} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <div className="row">
      {box('cutSize', 'Cut to', 16)}{box('cutPieces', 'Pieces', 4)}{box('cutKg', 'Cut kg', 8)}{box('leftKg', 'Left over kg', 8)}{box('charge', 'Cutting charge (₹)', 8)}
      <ActButton label="Save the cutting" kind="primary" run={() => api('POST', `/customer-material/${m.id}/cut`, f).then(() => (toast.success('Saved.'), done()))} />
    </div>
  );
}

export function CustomerMaterialScreen() {
  const [open, setOpen] = useState<Material[]>([]);
  const [may, setMay] = useState({ receive: false, cut: false, sendBack: false });
  const [cutting, setCutting] = useState<number | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const [vehicleNo, setVehicle] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const load = () =>
    Promise.all([api<{ materials: Material[]; may: typeof may }>('GET', '/customer-material?status=received&pageSize=100'), api<{ materials: Material[] }>('GET', '/customer-material?status=cut&pageSize=100')])
      .then(([a, b]) => (setOpen([...b.materials, ...a.materials]), setMay(a.may), setCutting(null), setTicked([]), setRound((n) => n + 1)))
      .catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, []);
  const site = open.find((m) => ticked.includes(m.id))?.siteId;
  return (
    <>
      <p className="muted">
        Steel a customer sends us only to be cut. It is never part of our stock; it goes back on a challan and the invoice carries only the cutting charge. <HowToButton slug="customer-material" />
      </p>
      <Card title="With us now" wide>
        <Problem message={problem} />
        {open.length === 0 ? <p className="muted">No customer’s material is with us.</p> : null}
        <ul className="plain-list">
          {open.map((m) => (
            <li key={m.id}>
              {may.sendBack ? <input type="checkbox" aria-label={`Send back ${m.grade} ${m.size}`} disabled={site !== undefined && site !== m.siteId} checked={ticked.includes(m.id)} onChange={(e) => setTicked(e.target.checked ? [...ticked, m.id] : ticked.filter((x) => x !== m.id))} /> : null}{' '}
              <strong>{m.customer}</strong> · {m.grade} {m.size} · {m.pieces} pc, {m.weightKg} kg · their challan {m.theirChallanNo}, came {day(m.receivedOn)}{m.rack ? ` · ${m.rack}` : ''} <Badge kind={TONE[m.status] ?? 'plain'}>{m.statusLabel}</Badge>
              {m.cutSize ? <span className="small muted"> {m.cutPieces} × {m.cutSize}, {m.cutKg} kg, {m.leftKg} kg left, {rupees(m.charge ?? '0.00')}</span> : null}{' '}
              {may.cut ? cutting === m.id ? <RecordCut m={m} done={() => void load()} /> : <button type="button" className="link-button" onClick={() => setCutting(m.id)}>{m.cutSize ? 'Correct the cutting' : 'Enter the cutting'}</button> : null}
            </li>
          ))}
        </ul>
        {ticked.length ? (
          <div className="row">
            <input type="text" aria-label="Vehicle number" placeholder="Vehicle" size={12} value={vehicleNo} onChange={(e) => setVehicle(e.target.value)} />
            <ActButton label={`Make the challan back (${ticked.length})`} kind="primary" run={() => api<{ id: number }>('POST', '/challans/own-material', { materialIds: ticked, vehicleNo: vehicleNo || null }).then((r) => navigate(`/challans/${r.id}`))} />
          </div>
        ) : null}
      </Card>
      <ListPage<Material>
        key={round}
        endpoint="/customer-material"
        dataKey="materials"
        noun={['entry', 'entries']}
        searchHint="Search by customer, their challan, grade or size"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'received', label: 'To cut' }, { value: 'cut', label: 'Cut — to send back' }, { value: 'returned', label: 'On a challan back' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'their', label: 'Their challan', render: (r) => r.theirChallanNo },
          { key: 'on', label: 'Received', as: 'line', render: (r) => day(r.receivedOn) },
          { key: 'what', label: 'Material', render: (r) => `${r.grade} ${r.size}` },
          { key: 'kg', label: 'Kg', as: 'num', render: (r) => r.weightKg },
          { key: 'charge', label: 'Cutting', as: 'num', render: (r) => (r.charge ? rupees(r.charge) : '—') },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
          { key: 'back', label: 'Our challan', render: (r) => (r.challanId ? go(`/challans/${r.challanId}`, r.challan ?? 'Draft') : '—') },
        ]}
        open={(r) => (r.challanId ? `/challans/${r.challanId}` : '/customer-material')}
        greyed={(r) => r.status === 'returned'}
        actions={may.receive ? <button type="button" className="primary" onClick={() => navigate('/customer-material/new')}>Receive a customer’s material</button> : null}
      />
    </>
  );
}

const emptyLine = { grade: '', size: '', pieces: '1', weightKg: '', rackId: '' };
export function CustomerMaterialFormScreen() {
  const [f, setF] = useState({ customerSiteId: '', theirChallanNo: '', theirChallanDate: '', receivedOn: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), note: '' });
  const [lines, setLines] = useState([emptyLine]);
  const [racks, setRacks] = useState<{ id: number; code: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ racks: typeof racks }>('GET', '/racks').then((r) => setRacks(r.racks)).catch(() => setRacks([]));
  }, []);
  const set = (i: number, p: Partial<typeof emptyLine>) => setLines(lines.map((l, n) => (n === i ? { ...l, ...p } : l)));
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      await api('POST', '/customer-material', { ...f, customerSiteId: Number(f.customerSiteId) || null, theirChallanDate: f.theirChallanDate || null, note: f.note || null, lines: lines.map((l) => ({ ...l, rackId: l.rackId ? Number(l.rackId) : null })) });
      toast.success('Received. It is kept apart from our own stock.');
      navigate('/customer-material');
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="customer-material" /></p>
      <Section title="Their challan">
        <SiteBox label="Customer and plant" value={f.customerSiteId} onChange={(customerSiteId) => setF({ ...f, customerSiteId })} error={errors.customerSiteId} />
        <FormField label="Number of their challan" required error={errors.theirChallanNo}><input type="text" name="theirChallanNo" value={f.theirChallanNo} onChange={(e) => setF({ ...f, theirChallanNo: e.target.value })} /></FormField>
        <FormField label="Its date" error={errors.theirChallanDate}><input type="date" name="theirChallanDate" value={f.theirChallanDate} onChange={(e) => setF({ ...f, theirChallanDate: e.target.value })} /></FormField>
        <FormField label="Received on" required error={errors.receivedOn}><input type="date" name="receivedOn" value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} /></FormField>
        <FormField label="Note" error={errors.note} wide><input type="text" name="note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></FormField>
      </Section>
      <Section title="What came in" aside="Weighed on our scale">
        {lines.map((l, i) => (
          <div key={i}>
            <div className="row">
              <input type="text" aria-label={`Line ${i + 1} grade`} placeholder="Grade" size={10} value={l.grade} onChange={(e) => set(i, { grade: e.target.value })} />
              <input type="text" aria-label={`Line ${i + 1} size`} placeholder="Size, for example Ø 80 × 1200" size={24} value={l.size} onChange={(e) => set(i, { size: e.target.value })} />
              <input type="text" aria-label={`Line ${i + 1} pieces`} placeholder="Pieces" size={5} inputMode="numeric" value={l.pieces} onChange={(e) => set(i, { pieces: e.target.value })} />
              <input type="text" aria-label={`Line ${i + 1} kg`} placeholder="Kg" size={9} inputMode="decimal" value={l.weightKg} onChange={(e) => set(i, { weightKg: e.target.value })} />
              <select aria-label={`Line ${i + 1} rack`} value={l.rackId} onChange={(e) => set(i, { rackId: e.target.value })}>
                <option value="">Rack (optional)</option>
                {racks.map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
              </select>
              {lines.length > 1 ? <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, n) => n !== i))}>Remove</button> : null}
            </div>
            {Object.entries(errors).filter(([k]) => k.startsWith(`lines.${i}.`)).map(([k, v]) => <p key={k} className="field-error">{v}</p>)}
          </div>
        ))}
        <button type="button" className="secondary" onClick={() => setLines([...lines, emptyLine])}>Add a line</button>
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the receipt</button>
        <button type="button" className="link-button" onClick={() => navigate('/customer-material')}>Cancel</button>
      </div>
    </section>
  );
}

/** Scrap sold by family: a challan the Owner approves; posting it takes the kilograms out of the scrap stock. */
export function ScrapSaleScreen() {
  const [families, setFamilies] = useState<{ code: string; name: string; kg: string; rate: string | null; hsn: string | null }[]>([]);
  const [f, setF] = useState({ customerSiteId: '', vehicleNo: '' });
  const [v, setV] = useState<Record<string, { kg: string; rate: string }>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ families: typeof families }>('GET', '/scrap').then((r) => setFamilies(r.families)).catch((e) => setProblem(message(e)));
  }, []);
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const lines = families.filter((x) => v[x.code]?.kg).map((x) => ({ family: x.code, kg: v[x.code]!.kg, rate: v[x.code]!.rate || x.rate }));
      const r = await api<{ id: number }>('POST', '/challans/scrap', { customerSiteId: Number(f.customerSiteId) || null, vehicleNo: f.vehicleNo || null, lines });
      navigate(`/challans/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="scrap-sale" /></p>
      <Section title="The buyer">
        <SiteBox label="Buyer" value={f.customerSiteId} onChange={(customerSiteId) => setF({ ...f, customerSiteId })} error={errors.customerSiteId} />
        <FormField label="Vehicle number" error={errors.vehicleNo}><input type="text" name="vehicleNo" value={f.vehicleNo} onChange={(e) => setF({ ...f, vehicleNo: e.target.value })} /></FormField>
      </Section>
      <Section title="The scrap" aside="Weighed when it is loaded">
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <table className="list">
          <thead><tr><th>Family</th><th className="num">In stock (kg)</th><th>Sold (kg)</th><th>₹ per kg</th></tr></thead>
          <tbody>
            {families.map((x) => (
              <tr key={x.code}>
                <td>{x.name} {x.hsn ? null : <Badge kind="warn">No HSN code yet</Badge>}</td>
                <td className="num">{x.kg}</td>
                <td><input type="text" aria-label={`${x.name} kg`} size={9} inputMode="decimal" value={v[x.code]?.kg ?? ''} onChange={(e) => setV({ ...v, [x.code]: { rate: v[x.code]?.rate ?? x.rate ?? '', kg: e.target.value } })} /></td>
                <td><input type="text" aria-label={`${x.name} rate`} size={7} inputMode="decimal" value={v[x.code]?.rate ?? x.rate ?? ''} onChange={(e) => setV({ ...v, [x.code]: { kg: v[x.code]?.kg ?? '', rate: e.target.value } })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {Object.entries(errors).filter(([k]) => k.startsWith('lines.')).map(([k, t]) => <p key={k} className="field-error">{t}</p>)}
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the draft challan</button>
        <button type="button" className="link-button" onClick={() => navigate('/stock-control')}>Cancel</button>
      </div>
    </section>
  );
}
