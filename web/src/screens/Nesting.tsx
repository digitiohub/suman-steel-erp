// Laying the parts of confirmed orders out on one plate before it is cut. The server works out the layout and checks it;
// the picture here only shows it.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, ReasonAction, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';
import { Head, useDoc, type Tone } from './Dispatch';

const TONE: Record<string, Tone> = { saved: 'info', weighed: 'ok', cancelled: 'off' };
const FORMS: Record<string, string> = { square: 'Square', rectangle: 'Rectangle', circle: 'Circle', ring: 'Ring', custom: 'Custom shape' };
interface Placed { part: number; x: string; y: string; w: string; h: string }

export function NestsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">Several parts laid out on one plate, so less of it is wasted. A saved layout keeps its plate until it is cut and weighed. <HowToButton slug="nesting" /></p>
      <ListPage<{ id: number; status: string; statusLabel: string; plate: string; product: string; lengthMm: string; widthMm: string; machine: string; usedPct: string; pieces: number; orders: string }>
        endpoint="/nests"
        dataKey="nests"
        noun={['plate layout', 'plate layouts']}
        searchHint="Search by plate or machine"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'saved', label: 'To cut' }, { value: 'weighed', label: 'Cut and weighed' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        columns={[
          { key: 'plate', label: 'Plate', render: (r) => <code>{r.plate}</code> },
          { key: 'product', label: 'Product', render: (r) => `${r.product} · ${r.lengthMm} × ${r.widthMm} mm` },
          { key: 'orders', label: 'Orders', render: (r) => r.orders },
          { key: 'pieces', label: 'Pieces', as: 'num', render: (r) => r.pieces },
          { key: 'used', label: 'Plate used', as: 'num', render: (r) => `${r.usedPct}%` },
          { key: 'machine', label: 'Machine', render: (r) => r.machine },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/nests/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/nests/new')}>Lay out a plate</button> : null}
      />
    </>
  );
}

/** The plate to scale, each part in its place with its number. */
function Plate({ lengthMm, widthMm, layout, round }: { lengthMm: string; widthMm: string; layout: Placed[]; round: Set<number> }) {
  const scale = Math.max(Number(lengthMm), Number(widthMm));
  return (
    <svg role="img" aria-label={`Plate ${lengthMm} × ${widthMm} mm with ${layout.length} pieces laid out`} viewBox={`0 0 ${lengthMm} ${widthMm}`} className="nest-plate">
      {layout.map((p, i) => {
        const [x, y, w, h] = [Number(p.x), Number(p.y), Number(p.w), Number(p.h)];
        return (
          <g key={i} className={`nest-part nest-part-${(p.part - 1) % 7}`}>
            {round.has(p.part) ? <circle cx={x + w / 2} cy={y + h / 2} r={w / 2} strokeWidth={scale / 400} /> : <rect x={x} y={y} width={w} height={h} strokeWidth={scale / 400} />}
            <text x={x + w / 2} y={y + h / 2} textAnchor="middle" dominantBaseline="central" fontSize={Math.min(w, h, scale / 12) / 2}>{p.part}</text>
          </g>
        );
      })}
    </svg>
  );
}
const roundParts = (parts: { partNo: number; form: string }[]) => new Set(parts.filter((p) => p.form === 'circle' || p.form === 'ring').map((p) => p.partNo));

interface Line { orderLineId: number; order: string; lineNo: number; customer: string; product: string; lengthMm: string | null; widthMm: string | null; left: number }
interface Choices { plates: { id: number; number: string; product: string; lengthMm: string; widthMm: string; weightKg: string }[]; machines: { id: number; name: string; kerfMm: string }[]; operators: { id: number; name: string }[]; lines: Line[] }
interface Part { orderLineId: number; label: string; form: string; lengthMm: string; widthMm: string; innerMm: string; template: string; quantity: string }

export function NestFormScreen() {
  const [c, setC] = useState<Choices | null>(null);
  const [f, setF] = useState({ pieceId: '', machineId: '', operatorId: '', gapMm: '', marginMm: '5', note: '' });
  const [parts, setParts] = useState<Part[]>([]);
  const [tried, setTried] = useState<{ layout: Placed[]; usedPct: string; plate: { lengthMm: string; widthMm: string } } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<Choices>('GET', `/nests/choices${f.pieceId ? `?pieceId=${f.pieceId}` : ''}`).then(setC).catch((e) => setProblem(message(e)));
  }, [f.pieceId]);
  if (!c) return <Problem message={problem ?? 'Loading…'} />;
  const set = (p: Partial<typeof f>) => (setF({ ...f, ...p }), setTried(null));
  const setPart = (i: number, p: Partial<Part>) => (setParts(parts.map((x, n) => (n === i ? { ...x, ...p } : x))), setTried(null));
  const body = () => ({ ...f, pieceId: Number(f.pieceId) || null, machineId: Number(f.machineId) || null, operatorId: Number(f.operatorId) || null, note: f.note || null, parts });
  async function send(save: boolean) {
    setErrors({});
    setProblem(null);
    try {
      if (save) navigate(`/nests/${(await api<{ id: number }>('POST', '/nests', body())).id}`);
      else setTried(await api<NonNullable<typeof tried>>('POST', '/nests/try', body()));
    } catch (err) {
      setTried(null);
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="nesting" /></p>
      <Section title="The plate">
        <FormField label="Plate" required error={errors.pieceId}>
          <select name="pieceId" value={f.pieceId} onChange={(e) => (setParts([]), set({ pieceId: e.target.value }))}>
            <option value="">Choose…</option>
            {c.plates.map((p) => <option key={p.id} value={p.id}>{p.number} · {p.product} · {p.lengthMm} × {p.widthMm} mm · {p.weightKg} kg</option>)}
          </select>
        </FormField>
        <FormField label="Machine" required error={errors.machineId}>
          <select name="machineId" value={f.machineId} onChange={(e) => set({ machineId: e.target.value, gapMm: c.machines.find((m) => String(m.id) === e.target.value)?.kerfMm ?? f.gapMm })}>
            <option value="">Choose…</option>
            {c.machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </FormField>
        <FormField label="Operator" error={errors.operatorId}>
          <select name="operatorId" value={f.operatorId} onChange={(e) => set({ operatorId: e.target.value })}>
            <option value="">Later</option>
            {c.operators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </FormField>
        <FormField label="Gap between parts (mm)" required error={errors.gapMm} hint="At least the width of the cut."><input type="text" name="gapMm" inputMode="decimal" value={f.gapMm} onChange={(e) => set({ gapMm: e.target.value })} /></FormField>
        <FormField label="Edge left around the plate (mm)" required error={errors.marginMm}><input type="text" name="marginMm" inputMode="decimal" value={f.marginMm} onChange={(e) => set({ marginMm: e.target.value })} /></FormField>
      </Section>
      <Section title="Parts" aside="From confirmed orders for this steel">
        {errors.parts ? <p className="field-error">{errors.parts}</p> : null}
        {!f.pieceId ? <p className="muted">Choose the plate first.</p> : (
          <select aria-label="Add a part from an order" value="" onChange={(e) => {
            const l = c.lines.find((x) => String(x.orderLineId) === e.target.value);
            if (!l) return;
            setParts([...parts, { orderLineId: l.orderLineId, label: `${l.order} / ${l.lineNo} · ${l.customer}`, form: 'rectangle', lengthMm: l.lengthMm ?? '', widthMm: l.widthMm ?? '', innerMm: '', template: '', quantity: String(l.left) }]);
            setTried(null);
          }}>
            <option value="">{c.lines.length ? 'Add a part from an order…' : 'No confirmed order waits for this steel'}</option>
            {c.lines.map((l) => <option key={l.orderLineId} value={l.orderLineId}>{l.order} / {l.lineNo} · {l.customer} · {l.left} × {l.lengthMm ?? '?'} × {l.widthMm ?? '?'} mm</option>)}
          </select>
        )}
        {parts.map((p, i) => {
          const round = p.form === 'circle' || p.form === 'ring';
          const bad = Object.entries(errors).filter(([k]) => k.startsWith(`parts.${i}.`)).map(([, v]) => v);
          const box = (k: 'lengthMm' | 'widthMm' | 'innerMm' | 'quantity' | 'template', label: string, size = 6) => <label className="small">{label} <input type="text" aria-label={`Part ${i + 1} ${label}`} size={size} value={p[k]} onChange={(e) => setPart(i, { [k]: e.target.value })} /></label>;
          return (
            <div key={i}>
              <div className="row">
                <strong>{i + 1}</strong> <span className="small">{p.label}</span>
                <select aria-label={`Part ${i + 1} form`} value={p.form} onChange={(e) => setPart(i, { form: e.target.value })}>{Object.entries(FORMS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                {box('lengthMm', round ? 'diameter (mm)' : p.form === 'square' ? 'side (mm)' : 'length (mm)')}
                {p.form === 'rectangle' || p.form === 'custom' ? box('widthMm', 'width (mm)') : null}
                {p.form === 'ring' ? box('innerMm', 'hole (mm)') : null}
                {p.form === 'custom' ? box('template', 'drawing', 12) : null}
                {box('quantity', 'pieces', 4)}
                <button type="button" className="link-button" onClick={() => (setParts(parts.filter((_, n) => n !== i)), setTried(null))}>Remove</button>
              </div>
              {bad.map((b) => <p key={b} className="field-error">{b}</p>)}
            </div>
          );
        })}
      </Section>
      {tried ? (
        <Section title="The layout" aside={`${tried.usedPct}% of the plate is used`}>
          <Plate {...tried.plate} layout={tried.layout} round={roundParts(parts.map((p, i) => ({ partNo: i + 1, form: p.form })))} />
        </Section>
      ) : null}
      <Problem message={problem} />
      <div className="row">
        <button type="button" className={tried ? 'secondary' : 'primary'} disabled={!parts.length} onClick={() => void send(false)}>Show the layout</button>
        {tried ? <button type="button" className="primary" onClick={() => void send(true)}>Save — the plate is kept for it</button> : null}
        <button type="button" className="link-button" onClick={() => navigate('/nests')}>Cancel</button>
      </div>
    </section>
  );
}

interface NestDetail {
  nest: { id: number; status: string; statusLabel: string; plate: string; product: string; lengthMm: string; widthMm: string; gapMm: string; marginMm: string; layout: Placed[]; usedPct: string; machine: string; operatorId: number | null; operator: string | null; note: string | null; statusReason: string | null; madeBy: string; weighedBy: string | null; plateKg: string };
  parts: { id: number; partNo: number; form: string; lengthMm: string; widthMm: string; innerMm: string | null; template: string | null; quantity: number; order: string; lineNo: number; customer: string; calcKg: string | null; jobId: number | null; made: string[] | null }[];
  result: { cutKg: string; remnantKg: string; scrapKg: string; lossKg: string } | null;
  left: string[];
  may: { weigh: boolean; cancel: boolean };
}

export function NestViewScreen({ id }: { id: number }) {
  const [d, problem, load] = useDoc<NestDetail>(`/nests/${id}`);
  const [weights, setWeights] = useState<Record<string, string[]>>({});
  const [left, setLeft] = useState<{ lengthMm: string; widthMm: string; kg: string }[]>([]);
  const [scrapKg, setScrap] = useState('');
  const [operatorId, setOperator] = useState('');
  const [operators, setOperators] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    if (d?.may.weigh) api<Choices>('GET', '/nests/choices').then((c) => setOperators(c.operators)).catch(() => setOperators([]));
    if (d) setOperator(d.nest.operatorId ? String(d.nest.operatorId) : '');
  }, [d]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const n = d.nest;
  const size = (p: NestDetail['parts'][number]) => (p.form === 'circle' ? `Ø ${p.lengthMm}` : p.form === 'ring' ? `Ø ${p.lengthMm} with a hole of ${p.innerMm}` : `${p.lengthMm} × ${p.widthMm}`);
  const weightOf = (part: number, i: number) => weights[part]?.[i] ?? '';
  return (
    <div className="view">
      <Head back={['/nests', 'Plate layouts']} title={<>Plate <code>{n.plate}</code></>} badge={n.statusLabel} tone={TONE[n.status] ?? 'plain'} sub={`laid out by ${n.madeBy}${n.weighedBy ? `, weighed by ${n.weighedBy}` : ''}`} slug="nesting">
        {d.may.cancel ? <ReasonAction label="Cancel the layout" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/nests/${id}/cancel`, { reason }).then(load)} /> : null}
      </Head>
      <Card title="The layout" wide>
        <Facts>
          <Fact label="Plate">{n.product} · {n.lengthMm} × {n.widthMm} mm · {n.plateKg} kg</Fact>
          <Fact label="Machine">{n.machine} · {n.gapMm} mm between parts, {n.marginMm} mm edge</Fact>
          <Fact label="Operator">{n.operator ?? 'Not chosen yet'}</Fact>
          <Fact label="Plate used">{n.usedPct}%</Fact>
          {d.result ? <Fact label="Weights">cut {d.result.cutKg} kg, kept {d.result.remnantKg} kg, scrap {d.result.scrapKg} kg, lost in cutting {d.result.lossKg} kg</Fact> : null}
          {d.left.length ? <Fact label="Back in stock">{d.left.join('; ')}</Fact> : null}
          {n.note ? <Fact label="Note">{n.note}</Fact> : null}
          {n.statusReason ? <Fact label="Reason">{n.statusReason}</Fact> : null}
        </Facts>
        <Plate lengthMm={n.lengthMm} widthMm={n.widthMm} layout={n.layout} round={roundParts(d.parts)} />
        <table className="list">
          <thead><tr><th>Part</th><th>Order</th><th>Size (mm)</th><th className="num">Pieces</th><th className="num">Each about (kg)</th><th>Pieces made</th></tr></thead>
          <tbody>
            {d.parts.map((p) => (
              <tr key={p.id}>
                <td>{p.partNo} · {FORMS[p.form]}{p.template ? ` (${p.template})` : ''}</td><td>{p.order} / {p.lineNo} · {p.customer}</td><td>{size(p)}</td><td className="num">{p.quantity}</td><td className="num">{p.calcKg ?? '—'}</td>
                <td>{p.made?.join('; ') ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {d.may.weigh ? (
        <Card title="Weigh everything after cutting" wide>
          {d.parts.map((p) => (
            <div key={p.id} className="row">
              <span className="small">Part {p.partNo} ({size(p)} mm)</span>
              {Array.from({ length: p.quantity }, (_, i) => (
                <input key={i} type="text" aria-label={`Part ${p.partNo} piece ${i + 1} kg`} placeholder={`Piece ${i + 1} kg`} inputMode="decimal" size={8} value={weightOf(p.partNo, i)}
                  onChange={(e) => setWeights({ ...weights, [p.partNo]: Array.from({ length: p.quantity }, (__, k) => (k === i ? e.target.value : weightOf(p.partNo, k))) })} />
              ))}
            </div>
          ))}
          {left.map((l, i) => (
            <div key={i} className="row">
              <span className="small">Left over {i + 1}</span>
              {(['lengthMm', 'widthMm', 'kg'] as const).map((k) => (
                <input key={k} type="text" aria-label={`Left over ${i + 1} ${k === 'kg' ? 'kg' : k === 'lengthMm' ? 'length' : 'width'}`} placeholder={k === 'kg' ? 'kg' : k === 'lengthMm' ? 'Length mm' : 'Width mm'} size={8} inputMode="decimal" value={l[k]} onChange={(e) => setLeft(left.map((x, m) => (m === i ? { ...x, [k]: e.target.value } : x)))} />
              ))}
              <button type="button" className="link-button" onClick={() => setLeft(left.filter((_, m) => m !== i))}>Remove</button>
            </div>
          ))}
          <div className="row">
            <button type="button" className="secondary" onClick={() => setLeft([...left, { lengthMm: '', widthMm: '', kg: '' }])}>Add a left-over piece</button>
            <label className="small">Scrap kg <input type="text" aria-label="Scrap kg" size={8} inputMode="decimal" value={scrapKg} onChange={(e) => setScrap(e.target.value)} /></label>
            <select aria-label="Operator" value={operatorId} onChange={(e) => setOperator(e.target.value)}>
              <option value="">Operator…</option>
              {operators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <ActButton label="Save the weights — stock goes down" kind="primary"
              run={() => api('POST', `/nests/${id}/weigh`, { weights: Object.fromEntries(d.parts.map((p) => [p.partNo, Array.from({ length: p.quantity }, (_, i) => weightOf(p.partNo, i))])), left, scrapKg: scrapKg || null, operatorId: operatorId ? Number(operatorId) : null }).then(load)} />
          </div>
          <p className="small muted">A left-over piece big enough to use goes back to stock with the plate’s number and a letter; a smaller one is added to the scrap.</p>
        </Card>
      ) : null}
    </div>
  );
}
