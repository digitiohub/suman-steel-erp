// Stock control: adjust or correct a bar, move it to another rack, count a rack, and the stock reports. The server checks
// every rule; weights travel as text, exactly as typed.

import { useEffect, useState } from 'react';
import { api, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';

interface Bar { id: number; number: string; product: string; lengthMm: string | null; convertTo?: { id: number; label: string }[]; places: { location: string; pieces: number; weightKg: string; rack: string }[] }
const PLACE: Record<string, string> = { main: 'Main stock', qc_hold: 'QC hold', samples: 'Samples', rejected: 'Rejected', returned_qc: 'Returned — QC', in_transit: 'On the way to a branch' };

/** Look a bar up by its number (typed or scanned). */
function BarLookup({ onBar }: { onBar: (bar: Bar | null, racks: { id: number; code: string; name: string }[]) => void }) {
  const [n, setN] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  async function find() {
    setProblem(null);
    try {
      const r = await api<{ bar: Bar; racks: { id: number; code: string; name: string }[] }>('GET', `/stock-control/bar?number=${encodeURIComponent(n.trim())}`);
      onBar(r.bar, r.racks);
    } catch (err) {
      onBar(null, []);
      setProblem(message(err));
    }
  }
  return (
    <div className="row">
      <input type="text" aria-label="Bar number" placeholder="Bar number (type or scan)" value={n} onChange={(e) => setN(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void find()} />
      <button type="button" className="secondary" onClick={() => void find()}>Find the bar</button>
      <Problem message={problem} />
    </div>
  );
}

function BarFacts({ bar }: { bar: Bar }) {
  return (
    <p className="small">
      <code>{bar.number}</code> · {bar.product}
      {bar.lengthMm ? ` · ${bar.lengthMm} mm` : ''} · {bar.places.length ? bar.places.map((p) => `${PLACE[p.location] ?? p.location}: ${p.pieces} pc, ${p.weightKg} kg on ${p.rack}`).join('; ') : 'not in stock'}
    </p>
  );
}

export function StockControlScreen({ canAdjust, canMove }: { canAdjust: boolean; canMove: boolean }) {
  const [bar, setBar] = useState<Bar | null>(null);
  const [racks, setRacks] = useState<{ id: number; code: string; name: string }[]>([]);
  const [kind, setKind] = useState('loss');
  const [whole, setWhole] = useState(false);
  const [kg, setKg] = useState('');
  const [length, setLength] = useState('');
  const [toProduct, setToProduct] = useState('');
  const [reason, setReason] = useState('');
  const [rackId, setRackId] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const location = bar?.places[0]?.location ?? 'main';
  async function adjust() {
    setProblem(null);
    try {
      const r = await api<{ statusLabel: string }>('POST', '/stock-adjustments', { pieceId: bar?.id ?? null, kind, location, wholeBar: whole, weightKg: whole || kind === 'convert' ? null : kg || null, newWeightKg: kind === 'convert' ? kg || null : null, newProductId: kind === 'convert' ? toProduct || null : null, newLengthMm: length || null, reason });
      toast.success(`Saved — ${r.statusLabel}.`);
      setKg('');
      setLength('');
      setReason('');
      setBar(null);
      setVersion(version + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }
  async function move() {
    setProblem(null);
    try {
      await api('POST', '/rack-moves', { pieceId: bar?.id ?? null, rackId: rackId ? Number(rackId) : null, reason: moveReason || null });
      toast.success('The bar is on its new rack.');
      setBar(null);
      setRackId('');
      setMoveReason('');
    } catch (err) {
      setProblem(message(err));
    }
  }
  return (
    <>
      <p className="muted">
        Write off, correct or move a bar, always with a reason. Below the limit in the stock settings an adjustment goes through and the Owner is told; above it the Owner approves. <HowToButton slug="stock-control" />
      </p>
      {canAdjust || canMove ? (
        <Card title="A bar" wide>
          <BarLookup onBar={(b, r) => (setBar(b), setRacks(r))} />
          {bar ? <BarFacts bar={bar} /> : null}
          {bar && canAdjust ? (
            <Section title="Adjust or correct">
              <FormField label="What happened">
                <select name="kind" value={kind} onChange={(e) => (setKind(e.target.value), setWhole(false))}>
                  <option value="loss">Weight lost (rust, end cut off)</option>
                  <option value="write_off">Write off</option>
                  <option value="gain">Weight found</option>
                  <option value="correction">Correction (measured length or weight)</option>
                  <option value="convert">Really another product (for example Ø52, not Ø50)</option>
                </select>
              </FormField>
              {kind === 'write_off' ? (
                <p className="small"><label><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> The whole bar</label></p>
              ) : null}
              {kind === 'convert' ? (
                <FormField label="The product it really is">
                  <select name="newProductId" value={toProduct} onChange={(e) => setToProduct(e.target.value)}>
                    <option value="">Choose the product</option>
                    {(bar?.convertTo ?? []).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </FormField>
              ) : null}
              {!whole ? <FormField label={kind === 'convert' ? 'Kg weighed now (leave empty if the same)' : kind === 'gain' ? 'Kg found' : 'Kg lost'}><input type="text" name="weightKg" inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} /></FormField> : null}
              {kind === 'correction' ? <FormField label="Length measured (mm)"><input type="text" name="newLengthMm" inputMode="decimal" value={length} onChange={(e) => setLength(e.target.value)} /></FormField> : null}
              <FormField label="Reason" required wide><input type="text" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} /></FormField>
              <button type="button" className="primary" onClick={() => void adjust()}>Save the adjustment</button>
            </Section>
          ) : null}
          {bar && canMove ? (
            <Section title="Move to another rack">
              <FormField label="New rack">
                <select name="rackId" value={rackId} onChange={(e) => setRackId(e.target.value)}>
                  <option value="">Choose…</option>
                  {racks.map((r) => <option key={r.id} value={r.id}>{r.code} {r.name}</option>)}
                </select>
              </FormField>
              <FormField label="Reason"><input type="text" name="moveReason" value={moveReason} onChange={(e) => setMoveReason(e.target.value)} /></FormField>
              <button type="button" className="secondary" onClick={() => void move()}>Move the bar</button>
            </Section>
          ) : null}
          <Problem message={problem} />
        </Card>
      ) : null}
      <ListPage<{ id: number; status: string; statusLabel: string; kindLabel: string; bar: string; product: string; weightKg: string; newLengthMm: string | null; value: string | null; reason: string; enteredBy: string; enteredOn: string; mayDecide: boolean; decisionNote: string | null }>
        key={version}
        endpoint="/stock-adjustments"
        dataKey="adjustments"
        noun={['adjustment', 'adjustments']}
        searchHint="Search by bar or reason"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'pending', label: 'Waiting for the Owner' }, { value: 'posted', label: 'Done' }, { value: 'refused', label: 'Refused' }] }]}
        columns={[
          { key: 'on', label: 'On', as: 'line', render: (r) => r.enteredOn },
          { key: 'bar', label: 'Bar', render: (r) => <><code>{r.bar}</code> <span className="small muted">{r.product}</span></> },
          { key: 'kind', label: 'What', render: (r) => `${r.kindLabel}${r.newLengthMm ? ` · now ${r.newLengthMm} mm` : ''}` },
          { key: 'kg', label: 'Kg', as: 'num', render: (r) => r.weightKg },
          { key: 'value', label: 'Value', as: 'num', render: (r) => (r.value ? rupees(r.value) : '—') },
          { key: 'reason', label: 'Reason', render: (r) => r.reason + (r.decisionNote ? ` — ${r.decisionNote}` : '') },
          { key: 'status', label: 'Status', render: (r) => (r.mayDecide ? (
            <span className="row">
              <ActButton label="Approve" kind="primary" run={() => api('POST', `/stock-adjustments/${r.id}/approve`, {}).then(() => setVersion(version + 1))} />
              <ReasonAction label="Refuse" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/stock-adjustments/${r.id}/refuse`, { reason }).then(() => setVersion(version + 1))} />
            </span>
          ) : <Badge kind={r.status === 'posted' ? 'ok' : r.status === 'refused' ? 'off' : 'warn'}>{r.statusLabel}</Badge>) },
        ]}
        open={() => '/stock-control'}
        greyed={(r) => r.status === 'refused'}
      />
      <ScrapCard />
    </>
  );
}

/** RM05: scrap stock by family — weigh scrap in or out; the Owner sets each family's ₹/kg. */
function ScrapCard() {
  const [d, setD] = useState<{ families: { code: string; name: string; rate: string | null; kg: string; value: string | null; hsnId: number | null; hsn: string | null }[]; hsnCodes: { id: number; code: string }[]; movements: { id: number; family: string; kg: string; onDate: string; note: string | null; by: string | null }[]; may: { weigh: boolean; rates: boolean; sell: boolean } } | null>(null);
  const [f, setF] = useState({ family: 'ALLOY', kg: '', direction: 'in', note: '' });
  const [rates, setRates] = useState<Record<string, string>>({});
  const [hsn, setHsn] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => api<NonNullable<typeof d>>('GET', '/scrap').then((x) => (setD(x), setRates(Object.fromEntries(x.families.map((r) => [r.code, r.rate ?? '']))), setHsn(Object.fromEntries(x.families.map((r) => [r.code, r.hsnId ? String(r.hsnId) : '']))))).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, []);
  if (!d) return <Problem message={problem} />;
  return (
    <Card title="Scrap stock" wide>
      <table className="list">
        <thead><tr><th>Family</th><th>HSN</th><th className="num">Kg</th><th className="num">₹ per kg</th><th className="num">Value</th></tr></thead>
        <tbody>
          {d.families.map((r) => (
            <tr key={r.code}>
              <td>{r.name}</td>
              <td>
                {d.may.rates ? (
                  <select aria-label={`${r.name} HSN code`} value={hsn[r.code] ?? ''} onChange={(e) => setHsn({ ...hsn, [r.code]: e.target.value })}>
                    <option value="">Not chosen</option>
                    {d.hsnCodes.map((h) => <option key={h.id} value={h.id}>{h.code}</option>)}
                  </select>
                ) : r.hsn ?? '—'}
              </td>
              <td className="num">{r.kg}</td>
              <td className="num">
                {d.may.rates ? (
                  <span className="row">
                    <input type="text" aria-label={`${r.name} rate per kg`} size={6} inputMode="decimal" value={rates[r.code] ?? ''} onChange={(e) => setRates({ ...rates, [r.code]: e.target.value })} />
                    <ActButton label="Save" run={() => api('PUT', `/scrap/families/${r.code}`, { rate: rates[r.code], hsnId: hsn[r.code] ? Number(hsn[r.code]) : null }).then(load)} />
                  </span>
                ) : r.rate ? rupees(r.rate) : '—'}
              </td>
              <td className="num">{r.value ? rupees(r.value) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.may.weigh ? (
        <div className="row">
          <select aria-label="Scrap family" value={f.family} onChange={(e) => setF({ ...f, family: e.target.value })}>
            {d.families.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
          </select>
          <select aria-label="In or out" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}>
            <option value="in">Weighed in</option>
            <option value="out">Taken out</option>
          </select>
          <input type="text" aria-label="Scrap kg" placeholder="kg" size={8} inputMode="decimal" value={f.kg} onChange={(e) => setF({ ...f, kg: e.target.value })} />
          <input type="text" aria-label="Scrap note" placeholder="What it is" size={30} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <ActButton label="Save" run={() => api('POST', '/scrap/movements', f).then(() => (setF({ ...f, kg: '', note: '' }), load()))} />
        </div>
      ) : null}
      {d.may.sell ? <p><button type="button" className="secondary" onClick={() => navigate('/scrap-sale')}>Sell scrap</button> <span className="small muted">It goes out on a challan the Owner approves; the HSN code of the family is needed first.</span></p> : null}
      <p className="small muted">Scrap from cuts and from complaints comes in by itself. Last movements: {d.movements.slice(0, 5).map((m) => `${m.onDate} ${m.family} ${m.kg} kg${m.note ? ` (${m.note})` : ''}`).join(' · ') || 'none yet'}.</p>
    </Card>
  );
}

export function StockCountsScreen({ canStart }: { canStart: boolean }) {
  const [racks, setRacks] = useState<{ id: number; code: string; name: string }[]>([]);
  const [rackId, setRackId] = useState('');
  useEffect(() => {
    api<{ racks: { id: number; code: string; name: string }[] }>('GET', '/racks?pageSize=200').then((r) => setRacks(r.racks ?? [])).catch(() => setRacks([]));
  }, []);
  return (
    <>
      <p className="muted">
        Count a rack (or everything): the list shows every bar the system expects; tick each one found or missing, weigh where needed, submit, and the Owner approves the differences. <HowToButton slug="stock-count" />
      </p>
      {canStart ? (
        <Card title="Start a count" wide>
          <div className="row">
            <select aria-label="Rack to count" value={rackId} onChange={(e) => setRackId(e.target.value)}>
              <option value="">Every rack</option>
              {racks.map((r) => <option key={r.id} value={r.id}>{r.code} {r.name}</option>)}
            </select>
            <ActButton label="Start the count" kind="primary" run={() => api<{ id: number }>('POST', '/stock-counts', { rackId: rackId ? Number(rackId) : null }).then((r) => navigate(`/stock-counts/${r.id}`))} />
          </div>
        </Card>
      ) : null}
      <ListPage<{ id: number; status: string; statusLabel: string; rack: string; bars: number; differences: number; startedOn: string; startedBy: string }>
        endpoint="/stock-counts"
        dataKey="counts"
        noun={['count', 'counts']}
        searchHint="Search by rack"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'open', label: 'Being counted' }, { value: 'submitted', label: 'Waiting for the Owner' }, { value: 'approved', label: 'Approved' }] }]}
        columns={[
          { key: 'started', label: 'Started', as: 'line', render: (r) => r.startedOn },
          { key: 'rack', label: 'Rack', render: (r) => r.rack },
          { key: 'bars', label: 'Bars', as: 'num', render: (r) => r.bars },
          { key: 'diff', label: 'Differences', as: 'num', render: (r) => r.differences },
          { key: 'by', label: 'By', render: (r) => r.startedBy },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={r.status === 'approved' ? 'ok' : r.status === 'submitted' ? 'warn' : 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/stock-counts/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
      />
    </>
  );
}

interface CountDetail {
  count: { id: number; status: string; statusLabel: string; rack: string; note: string | null; startedBy: string; approvedBy: string | null; statusReason: string | null };
  lines: { id: number; bar: string; product: string; locationLabel: string; expectedPieces: number; expectedKg: string; found: boolean | null; countedKg: string | null; note: string | null }[];
  may: { tick: boolean; submit: boolean; reopen: boolean; approve: boolean; cancel: boolean };
}

export function StockCountScreen({ id }: { id: number }) {
  const [d, setD] = useState<CountDetail | null>(null);
  const [rows, setRows] = useState<Record<number, { found: boolean | null; countedKg: string; note: string }>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const load = () =>
    api<CountDetail>('GET', `/stock-counts/${id}`)
      .then((x) => (setD(x), setRows(Object.fromEntries(x.lines.map((l) => [l.id, { found: l.found, countedKg: l.countedKg ?? '', note: l.note ?? '' }])))))
      .catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const save = () => api('PUT', `/stock-counts/${id}/lines`, { lines: Object.entries(rows).map(([lid, r]) => ({ id: Number(lid), found: r.found, countedKg: r.countedKg || null, note: r.note || null })) });
  const set = (lid: number, p: Partial<{ found: boolean | null; countedKg: string; note: string }>) => setRows({ ...rows, [lid]: { ...rows[lid]!, ...p } });
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted"><a href="/stock-counts" onClick={(e) => (e.preventDefault(), navigate('/stock-counts'))}>Physical counts</a></div>
          <h2>Count — {d.count.rack}</h2>
          <div><Badge kind={d.count.status === 'approved' ? 'ok' : d.count.status === 'submitted' ? 'warn' : 'plain'}>{d.count.statusLabel}</Badge> <span className="small muted">started by {d.count.startedBy}{d.count.approvedBy ? `, approved by ${d.count.approvedBy}` : ''}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="stock-count" />
          {d.may.tick ? <ActButton label="Save the ticks" run={() => save().then(load)} /> : null}
          {d.may.submit ? <ActButton label="Submit to the Owner" kind="primary" run={() => save().then(() => api('POST', `/stock-counts/${id}/submit`, {})).then(load)} /> : null}
          {d.may.reopen ? <ActButton label="Open it again" run={() => api('POST', `/stock-counts/${id}/reopen`, {}).then(load)} /> : null}
          {d.may.approve ? (
            <ConfirmAction label="Approve the count" title="Approve this count?" description="Every bar marked missing is written off and every weight counted differently is adjusted, in stock." confirmLabel="Yes, approve"
              onConfirm={() => api<{ adjustments: number }>('POST', `/stock-counts/${id}/approve`, {}).then(async (x) => (toast.success(`${x.adjustments} adjustment(s) made.`), await load()))} />
          ) : null}
          {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/stock-counts/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      <Card title="Bars to find" wide>
        <table className="list">
          <thead><tr><th>Bar</th><th>Product</th><th>Place</th><th className="num">Expected kg</th><th>Found?</th><th>Counted kg</th><th>Note</th></tr></thead>
          <tbody>
            {d.lines.map((l) => {
              const r = rows[l.id]!;
              const diff = r.found === false || (r.found && r.countedKg && r.countedKg !== l.expectedKg);
              return (
                <tr key={l.id}>
                  <td><code>{l.bar}</code></td>
                  <td>{l.product}</td>
                  <td>{l.locationLabel}</td>
                  <td className="num">{l.expectedKg}</td>
                  <td>
                    {d.may.tick ? (
                      <span className="row">
                        <label className="small"><input type="radio" name={`f${l.id}`} checked={r.found === true} onChange={() => set(l.id, { found: true })} /> Found</label>
                        <label className="small"><input type="radio" name={`f${l.id}`} checked={r.found === false} onChange={() => set(l.id, { found: false })} /> Missing</label>
                      </span>
                    ) : r.found === null ? '—' : r.found ? 'Found' : <Badge kind="warn">Missing</Badge>}
                  </td>
                  <td>{d.may.tick && r.found ? <input type="text" aria-label={`${l.bar} counted kg`} size={8} inputMode="decimal" value={r.countedKg} onChange={(e) => set(l.id, { countedKg: e.target.value })} /> : r.countedKg || '—'}{diff ? <Badge kind="warn">difference</Badge> : null}</td>
                  <td>{d.may.tick ? <input type="text" aria-label={`${l.bar} note`} value={r.note} onChange={(e) => set(l.id, { note: e.target.value })} /> : r.note ?? ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

export function StockReportScreen() {
  return (
    <>
      <p className="muted">
        Every bar in stock with its age, when it last moved and its value (available kg × the bar’s ₹/kg). Filter held stock, remnants and slow-moving bars; export to Excel. <HowToButton slug="stock-report" />
      </p>
      <ListPage<{ id: number; bar: string; product: string; grade: string; locationLabel: string; rack: string; pieces: number; weightKg: string; lengthMm: string | null; ageDays: number; lastMoved: string | null; value: string | null }>
        endpoint="/stock-report"
        dataKey="rows"
        noun={['bar', 'bars']}
        searchHint="Search by bar, product or grade"
        filters={[{ key: 'status', label: 'Show', options: [{ value: '', label: 'Everything' }, { value: 'main', label: 'Main stock' }, { value: 'held', label: 'Held or rejected' }, { value: 'remnants', label: 'Remnants' }, { value: 'slow', label: 'Slow-moving' }, { value: 'old', label: 'Older than 180 days' }] }]}
        columns={[
          { key: 'bar', label: 'Bar', render: (r) => <code>{r.bar}</code> },
          { key: 'product', label: 'Product', render: (r) => r.product },
          { key: 'place', label: 'Place', render: (r) => `${r.locationLabel} · ${r.rack}` },
          { key: 'length', label: 'Length', as: 'num', render: (r) => (r.lengthMm ? `${r.lengthMm} mm` : '—') },
          { key: 'kg', label: 'Kg', as: 'num', render: (r) => r.weightKg },
          { key: 'age', label: 'Age (days)', as: 'num', render: (r) => r.ageDays },
          { key: 'moved', label: 'Last moved', as: 'line', render: (r) => r.lastMoved ?? '—' },
          { key: 'value', label: 'Value', as: 'num', render: (r) => (r.value ? rupees(r.value) : '—') },
        ]}
        summary={(reply) => {
          const t = reply.totals as { bars: number; kg: string; value?: string } | undefined;
          return t ? <p className="small">Main stock: {t.bars} bars · {t.kg} kg{t.value ? ` · ${rupees(t.value)}` : ''}</p> : null;
        }}
        open={() => '/stock-report'}
        greyed={() => false}
      />
    </>
  );
}
