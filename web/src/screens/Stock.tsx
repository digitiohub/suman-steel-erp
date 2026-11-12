// Phase 3b1 — racks (Q11), the stock enquiry built from the stock register (RP04), the "rate pending" report (N04)
// and opening stock (N11). Every piece has its own number (P-00123/0007, Q01). Values are shown only to people who
// may "See purchase rates" (cost.view). The server checks every permission and rule; the buttons only follow what it
// says each person may do. Weights, lengths and rates travel as text, never as numbers.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ActButton, Badge, Fact, Facts, FormField, History, ListPage, ReasonAction, Section, when } from '../masters/kit';
import { navigate } from '../router';
import { Card, Notice, Problem, SummaryBanner } from '../ui';
import { dayText } from './Requisitions';

export const LOCATION_OPTIONS = [
  { value: 'main', label: 'Main stock' },
  { value: 'qc_hold', label: 'QC hold' },
  { value: 'samples', label: 'Samples' },
  { value: 'rejected', label: 'Rejected — return to vendor' },
];

/**
 * The actual weight, typed in kg (3 decimals). One shared box for every place an actual weight is entered, so that a
 * weighing scale's reading can be fed in here later without changing the screens [PENDING owner: scale make/model].
 */
export function ActualWeightInput({ name, label, value, onChange, error, disabled }: { name: string; label: string; value: string; onChange: (kg: string) => void; error?: string | null; disabled?: boolean }) {
  return (
    <span className="weight-input">
      <input name={name} aria-label={label} inputMode="decimal" size={10} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} /> <span className="muted">kg</span>
      {error ? <div className="field-error">{error}</div> : null}
    </span>
  );
}

export interface Rack {
  id: number;
  code: string;
  name: string;
  area: string;
  isActive?: boolean;
}

export function RackSelect({ name, label, racks, value, onChange, error }: { name: string; label: string; racks: Rack[]; value: string; onChange: (id: string) => void; error?: string | null }) {
  return (
    <>
      <select name={name} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose the rack…</option>
        {racks.map((r) => (
          <option key={r.id} value={r.id}>
            {r.code} — {r.name}
          </option>
        ))}
      </select>
      {error ? <div className="field-error">{error}</div> : null}
    </>
  );
}

export interface ProductChoice {
  id: number;
  code: string;
  label: string;
  sizeKind: 'length' | 'plate' | 'fixed';
  millLength: string | null;
}

/** Pick an active product by typing part of its code, grade or size (P12: inactive products are never offered). */
export function ProductSearch({ name, label, value, onChange, error }: { name: string; label: string; value: ProductChoice | null; onChange: (p: ProductChoice | null) => void; error?: string | null }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<ProductChoice[]>([]);
  useEffect(() => {
    let live = true;
    const h = setTimeout(() => {
      api<{ products: ProductChoice[] }>('GET', `/products/choices?q=${encodeURIComponent(q.trim())}`)
        .then((r) => live && setFound(r.products))
        .catch(() => live && setFound([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [q]);
  const shown = value && !found.some((p) => p.id === value.id) ? [value, ...found] : found;
  return (
    <span className="product-search">
      <input type="search" aria-label={`${label}: search`} placeholder="Type code, grade or size" value={q} onChange={(e) => setQ(e.target.value)} size={14} />
      <select name={name} aria-label={label} value={value ? String(value.id) : ''} onChange={(e) => onChange(shown.find((p) => String(p.id) === e.target.value) ?? null)}>
        <option value="">Choose…</option>
        {shown.map((p) => (
          <option key={p.id} value={p.id}>
            {p.code} {p.label}
          </option>
        ))}
      </select>
      {error ? <div className="field-error">{error}</div> : null}
    </span>
  );
}

// ---------- racks (Q11) ----------

export function RacksScreen() {
  const [data, setData] = useState<{ racks: (Rack & { statusReason: string | null; pieces: number })[]; may: { manage: boolean; history: boolean } } | null>(null);
  const [form, setForm] = useState({ code: '', name: '', area: '' });
  const [editing, setEditing] = useState<{ id: number; name: string; area: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', '/racks?all=yes'));
    } catch (err) {
      setProblem(message(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setErrors({});
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      await load();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      throw err;
    }
  };
  return (
    <>
      <p className="muted">Every piece received is put on a rack from this list; nothing is filled in for you (Q11). A rack is never deleted: it is deactivated with a reason.</p>
      {notice ? <Notice>{notice}</Notice> : null}
      {data.may.manage ? (
        <Card title="Add a rack" wide>
          <div className="fields">
            <FormField label="Rack code" required error={errors.code} hint="For example W-A/R12/C3: warehouse A, rack 12, column 3. It never changes.">
              <input name="code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />
            </FormField>
            <FormField label="Name" required error={errors.name}>
              <input name="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </FormField>
            <FormField label="Warehouse or area" required error={errors.area}>
              <input name="area" value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} />
            </FormField>
          </div>
          <ActButton label="Add the rack" kind="primary" run={() => run(() => api('POST', '/racks', form).then(() => setForm({ code: '', name: '', area: '' })), `Rack ${form.code} added.`)} />
        </Card>
      ) : null}
      <Card title="Racks" wide>
        <table className="list">
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Warehouse or area</th>
              <th>Pieces on it</th>
              <th>State</th>
              {data.may.manage ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {data.racks.map((r) => (
              <tr key={r.id} className={r.isActive ? '' : 'greyed'}>
                <td>
                  <code>{r.code}</code>
                </td>
                <td>
                  {editing?.id === r.id ? (
                    <input aria-label={`New name of ${r.code}`} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  ) : (
                    r.name
                  )}
                  {errors.name && editing?.id === r.id ? <div className="field-error">{errors.name}</div> : null}
                </td>
                <td>{editing?.id === r.id ? <input aria-label={`New area of ${r.code}`} value={editing.area} onChange={(e) => setEditing({ ...editing, area: e.target.value })} /> : r.area}</td>
                <td>{r.pieces || '—'}</td>
                <td>{r.isActive ? <Badge kind="ok">In use</Badge> : <Badge kind="off" title={r.statusReason ?? undefined}>Deactivated: {r.statusReason}</Badge>}</td>
                {data.may.manage ? (
                  <td className="row">
                    {editing?.id === r.id ? (
                      <>
                        <ActButton label="Save" kind="primary" run={() => run(() => api('PUT', `/racks/${r.id}`, editing).then(() => setEditing(null)), `Rack ${r.code} renamed.`)} />
                        <button type="button" className="link-button" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button type="button" className="link-button" onClick={() => setEditing({ id: r.id, name: r.name, area: r.area })}>
                        Rename
                      </button>
                    )}
                    {r.isActive ? (
                      <ReasonAction label="Deactivate" placeholder="Why? e.g. rack removed" onConfirm={(reason) => run(() => api('POST', `/racks/${r.id}/deactivate`, { reason }), `Rack ${r.code} deactivated. It stays on record.`)} />
                    ) : (
                      <ActButton label="Use again" run={() => run(() => api('POST', `/racks/${r.id}/reactivate`, {}), `Rack ${r.code} is in use again.`)} />
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
            {data.racks.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  No racks yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
    </>
  );
}

// ---------- the stock enquiry (RP04: from the movements only) ----------

interface StockRow {
  id: number;
  number: string;
  productCode: string;
  product: string;
  grade: string;
  shape: string;
  location: string;
  locationLabel: string;
  rack: string | null;
  pieces: number;
  weightKg: string;
  lengthMm: string | null;
  widthMm: string | null;
  lengthLabel: string;
  totalLengthMm: string | null;
  value: string | null;
  ratePending: boolean;
  heatNo: string | null;
  sourceLabel: string;
  receivedOn: string;
}

const SHAPE_OPTIONS = [
  { value: '', label: 'All' },
  ...[
    ['ROUND', 'Round bar'],
    ['FLAT', 'Flat bar'],
    ['SQUARE', 'Square bar'],
    ['HEX', 'Hex bar'],
    ['PLATE', 'Plate'],
    ['BLOCK', 'Block'],
    ['RING', 'Ring'],
    ['CIRCLE', 'Circle (disc)'],
    ['ROUND_PIPE', 'Round pipe'],
    ['SEAMLESS_TUBE', 'Seamless tube'],
    ['SQUARE_PIPE', 'Square pipe'],
    ['RECT_PIPE', 'Rectangle pipe'],
  ].map(([value, label]) => ({ value: value!, label: label! })),
];

/** "16300.00" mm → "16.3 m" (text arithmetic: no floating point). */
export function metres(mm: string | null): string {
  if (!mm) return '—';
  const [whole, frac = ''] = mm.split('.');
  const w = whole!.padStart(4, '0');
  const m = `${w.slice(0, -3).replace(/^0+(?=\d)/, '')}.${(w.slice(-3) + frac).replace(/0+$/, '')}`.replace(/\.$/, '');
  return `${m} m`;
}

export function StockScreen() {
  const [racks, setRacks] = useState<Rack[]>([]);
  useEffect(() => {
    api<{ racks: Rack[] }>('GET', '/racks')
      .then((r) => setRacks(r.racks))
      .catch(() => setRacks([]));
  }, []);
  return (
    <>
      <p className="muted">
        What is in stock now, piece by piece, worked out from every receipt and movement (RP04). Only Main stock is ever sold. A length marked <strong>Nominal</strong> is the order’s mill length, not yet measured (Q06).
      </p>
      <ListPage<StockRow>
        endpoint="/stock"
        dataKey="pieces"
        noun={['piece', 'pieces']}
        searchHint="Search by piece number, product, grade, heat or GRN"
        filters={[
          { key: 'shape', label: 'Shape', options: SHAPE_OPTIONS },
          { key: 'location', label: 'Location', options: [{ value: '', label: 'All' }, ...LOCATION_OPTIONS] },
          { key: 'rackId', label: 'Rack', options: [{ value: '', label: 'All' }, ...racks.map((r) => ({ value: String(r.id), label: r.code }))] },
          {
            key: 'status',
            label: 'Status',
            options: [
              { value: '', label: 'All' },
              { value: 'rate_pending', label: 'Rate pending' },
              { value: 'nominal', label: 'Length nominal' },
              { value: 'measured', label: 'Length measured' },
              { value: 'bundle', label: 'Bundles' },
              { value: 'heat_missing', label: 'Heat number missing' },
            ],
          },
        ]}
        summary={(reply) => {
          const t = reply.totals as { pieces: string; kg: string; lengthMm: string; value: string | null; ratePending: number };
          const money = (reply.may as { money: boolean }).money;
          return (
            <SummaryBanner
              label="Stock totals"
              items={[
                { label: 'Pieces', value: t.pieces },
                { label: 'Total length of bars', value: metres(t.lengthMm) },
                { label: 'Weight', value: `${t.kg} kg`, tone: 'green' },
                ...(money ? [{ label: 'Value', value: t.value === null ? '—' : `₹${t.value}`, tone: 'lavender' as const }] : []),
                ...(t.ratePending ? [{ label: 'Rate pending', value: t.ratePending, tone: 'orange' as const }] : []),
              ]}
            />
          );
        }}
        columns={[
          { key: 'number', label: 'Piece', render: (r) => <code>{r.number}</code> },
          { key: 'product', label: 'Product', render: (r) => r.product },
          { key: 'size', label: 'Size', render: (r) => (r.widthMm ? `${r.widthMm} × ${r.lengthMm} mm` : r.lengthMm ? `${r.lengthMm} mm` : 'Fixed size') },
          { key: 'length', label: 'Length', render: (r) => (r.lengthLabel ? <Badge kind={r.lengthLabel === 'Nominal' ? 'warn' : 'ok'}>{r.lengthLabel}</Badge> : '—') },
          { key: 'pieces', label: 'Pcs', render: (r) => (r.pieces > 1 ? <Badge kind="info">Bundle of {r.pieces}</Badge> : r.pieces), narrow: true },
          { key: 'kg', label: 'kg', render: (r) => r.weightKg },
          { key: 'location', label: 'Location', render: (r) => r.locationLabel },
          { key: 'rack', label: 'Rack', render: (r) => (r.rack ? <code>{r.rack}</code> : '—') },
          { key: 'value', label: 'Value ₹', render: (r) => (r.ratePending ? <Badge kind="warn">Rate pending</Badge> : (r.value ?? '—')) },
          { key: 'from', label: 'From', render: (r) => <span className="small">{r.sourceLabel}</span> },
        ]}
        open={(r) => `/stock/pieces/${r.id}`}
        greyed={(r) => r.location !== 'main'}
        defaultSort="number"
      />
    </>
  );
}

export function PieceViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{
    piece: { number: string; product: string; productCode: string; pieces: number; lengthMm: string | null; widthMm: string | null; lengthStatus: string | null; weightKg: string; calcWeightKg: string | null; rate: string | null; basisWord: string | null; value: string | null; heatNo: string | null; mtcRef: string | null; grnId: number | null; grnNumber: string | null; opening: boolean; receivedOn: string };
    movements: { id: number; kindLabel: string; onDate: string; pieces: number; weightKg: string; locationLabel: string; rack: string; recordedBy: string | null; grnNumber: string | null }[];
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<NonNullable<typeof data>>('GET', `/stock/pieces/${id}`)
      .then((r) => live && setData(r))
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const p = data.piece;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/stock" onClick={(e) => (e.preventDefault(), navigate('/stock'))}>
              Stock
            </a>
          </div>
          <h2>
            <code>{p.number}</code> {p.product}
          </h2>
          <div>
            {p.pieces > 1 ? <Badge kind="info">Bundle of {p.pieces}</Badge> : null} {p.lengthStatus ? <Badge kind={p.lengthStatus === 'nominal' ? 'warn' : 'ok'}>{p.lengthStatus === 'nominal' ? 'Length nominal' : 'Length measured'}</Badge> : null}{' '}
            {p.value === null && !p.opening ? <Badge kind="warn">Rate pending</Badge> : null}
          </div>
        </div>
      </div>
      <Card title="The piece" wide>
        <Facts>
          <Fact label="Size">{p.widthMm ? `${p.widthMm} × ${p.lengthMm} mm` : p.lengthMm ? `${p.lengthMm} mm` : 'Fixed size'}</Fact>
          <Fact label="Weight">
            {p.weightKg} kg{p.calcWeightKg ? <span className="small muted"> (calculated {p.calcWeightKg} kg)</span> : null}
          </Fact>
          {p.rate !== null ? <Fact label="Rate">₹{p.rate} {p.basisWord ?? ''}</Fact> : null}
          {p.value !== null ? <Fact label="Value">₹{p.value}</Fact> : null}
          <Fact label="Heat number">{p.heatNo ?? <Badge kind="missing">Missing</Badge>}</Fact>
          <Fact label="MTC">{p.mtcRef ?? <Badge kind="missing">Missing</Badge>}</Fact>
          <Fact label="Received">
            {dayText(p.receivedOn)}{' '}
            {p.grnId ? (
              <a href={`/grns/${p.grnId}`} onClick={(e) => (e.preventDefault(), navigate(`/grns/${p.grnId}`))}>
                {p.grnNumber}
              </a>
            ) : (
              'Opening stock'
            )}
          </Fact>
        </Facts>
        <p className="small muted">The label for this piece will be printed from here once label printing is set up (Q02).</p>
      </Card>
      <Card title="Movements" wide>
        <table className="list">
          <thead>
            <tr>
              <th>Date</th>
              <th>What</th>
              <th>Pieces</th>
              <th>kg</th>
              <th>Location</th>
              <th>Rack</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            {data.movements.map((m) => (
              <tr key={m.id}>
                <td>{dayText(m.onDate)}</td>
                <td>
                  {m.kindLabel}
                  {m.grnNumber ? ` — ${m.grnNumber}` : ''}
                </td>
                <td>{m.pieces}</td>
                <td>{m.weightKg}</td>
                <td>{m.locationLabel}</td>
                <td>
                  <code>{m.rack}</code>
                </td>
                <td>{m.recordedBy ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

export function RatePendingScreen() {
  const [rows, setRows] = useState<{ id: number; number: string; product: string; pieces: number; weightKg: string; grnNumber: string; grnId: number; order: string; poId: number | null; vendor: string; receivedOn: string }[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<{ pieces: NonNullable<typeof rows> }>('GET', '/stock/rate-pending')
      .then((r) => live && setRows(r.pieces))
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, []);
  if (!rows) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <>
      <p className="muted">Stock received against a draft order whose rate is not entered yet (N04). When Purchase enters the rates and confirms the order, the value fills in by itself.</p>
      <Card title={`${rows.length} ${rows.length === 1 ? 'piece' : 'pieces'} with rate pending`} wide>
        <table className="list">
          <thead>
            <tr>
              <th>Piece</th>
              <th>Product</th>
              <th>Pcs</th>
              <th>kg</th>
              <th>Received</th>
              <th>Vendor</th>
              <th>Draft order</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => navigate(`/stock/pieces/${r.id}`)}>
                <td>
                  <code>{r.number}</code>
                </td>
                <td>{r.product}</td>
                <td>{r.pieces}</td>
                <td>{r.weightKg}</td>
                <td>
                  {dayText(r.receivedOn)} — {r.grnNumber}
                </td>
                <td>{r.vendor}</td>
                <td>
                  {r.poId ? (
                    <a href={`/purchase-orders/${r.poId}`} onClick={(e) => (e.stopPropagation(), e.preventDefault(), navigate(`/purchase-orders/${r.poId}`))}>
                      {r.order}
                    </a>
                  ) : (
                    r.order
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted">
                  Nothing is waiting for a rate.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
    </>
  );
}

// ---------- opening stock (N11) ----------

const BATCH_STATUS: Record<string, { label: string; kind: 'plain' | 'ok' | 'off' | 'warn' }> = {
  draft: { label: 'Waiting for an Owner', kind: 'warn' },
  approved: { label: 'Approved — in stock', kind: 'ok' },
  cancelled: { label: 'Cancelled', kind: 'off' },
};

export function OpeningStockScreen({ canCreate, canImport }: { canCreate: boolean; canImport: boolean }) {
  const [data, setData] = useState<{ batches: { id: number; status: string; source: string; fileName: string | null; note: string | null; createdBy: string; createdAt: string; approvedBy: string | null; rows: number; kg: string }[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<NonNullable<typeof data>>('GET', '/opening-stock')
      .then((r) => live && setData(r))
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, []);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <>
      <p className="muted">The stock already in the godown on the day the ERP starts. Enter it here or import it from Excel; it counts only after an Owner approves the batch he reviewed. Each row then gets its piece number (N11).</p>
      <div className="row">
        {canCreate ? (
          <button type="button" className="primary" onClick={() => navigate('/opening-stock/new')}>
            Enter opening stock
          </button>
        ) : null}
        {canImport ? (
          <button type="button" className="secondary" onClick={() => navigate('/import/opening-stock')}>
            Import from Excel
          </button>
        ) : null}
      </div>
      <Card title="Batches" wide>
        <table className="list">
          <thead>
            <tr>
              <th>Batch</th>
              <th>Entered</th>
              <th>From</th>
              <th>Rows</th>
              <th>kg</th>
              <th>State</th>
            </tr>
          </thead>
          <tbody>
            {data.batches.map((b) => (
              <tr key={b.id} className={b.status === 'cancelled' ? 'greyed' : ''} onClick={() => navigate(`/opening-stock/${b.id}`)}>
                <td>#{b.id}</td>
                <td className="small">
                  {when(b.createdAt)} — {b.createdBy}
                </td>
                <td className="small">{b.source === 'import' ? `Excel: ${b.fileName}` : 'Entered on screen'}</td>
                <td>{b.rows}</td>
                <td>{b.kg}</td>
                <td>
                  <Badge kind={BATCH_STATUS[b.status]?.kind ?? 'plain'}>{BATCH_STATUS[b.status]?.label ?? b.status}</Badge>
                  {b.approvedBy ? <span className="small muted"> by {b.approvedBy}</span> : null}
                </td>
              </tr>
            ))}
            {data.batches.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  No opening stock yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
    </>
  );
}

interface OpeningRowForm {
  product: ProductChoice | null;
  pieces: string;
  lengthMm: string;
  widthMm: string;
  weightKg: string;
  rate: string;
  location: string;
  rackId: string;
  heatNo: string;
  mtcRef: string;
}
const emptyOpeningRow = (): OpeningRowForm => ({ product: null, pieces: '1', lengthMm: '', widthMm: '', weightKg: '', rate: '', location: 'main', rackId: '', heatNo: '', mtcRef: '' });

export function OpeningStockFormScreen({ id }: { id?: number }) {
  const [rows, setRows] = useState<OpeningRowForm[]>([emptyOpeningRow()]);
  const [note, setNote] = useState('');
  const [racks, setRacks] = useState<Rack[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!id);

  useEffect(() => {
    api<{ racks: Rack[] }>('GET', '/racks')
      .then((r) => setRacks(r.racks))
      .catch(() => setRacks([]));
  }, []);
  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (!id) return;
    api<{ batch: { note: string | null }; lines: { productId: number; productCode: string; product: string; pieces: number; lengthMm: string | null; widthMm: string | null; weightKg: string; rate: string | null; location: string; rackId: number; heatNo: string | null; mtcRef: string | null }[] }>('GET', `/opening-stock/${id}`)
      .then((r) => {
        if (!live) return;
        setNote(r.batch.note ?? '');
        setRows(
          r.lines.map((l) => ({
            product: { id: l.productId, code: l.productCode, label: l.product, sizeKind: l.widthMm ? 'plate' : l.lengthMm ? 'length' : 'fixed', millLength: null },
            pieces: String(l.pieces),
            lengthMm: l.lengthMm ?? '',
            widthMm: l.widthMm ?? '',
            weightKg: l.weightKg,
            rate: l.rate ?? '',
            location: l.location,
            rackId: String(l.rackId),
            heatNo: l.heatNo ?? '',
            mtcRef: l.mtcRef ?? '',
          })),
        );
        setLoaded(true);
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);

  const set = (i: number, patch: Partial<OpeningRowForm>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function save() {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const body = {
        note,
        lines: rows.map((r) => ({ productId: r.product?.id ?? null, pieces: r.pieces, lengthMm: r.lengthMm, widthMm: r.widthMm, weightKg: r.weightKg, rate: r.rate, location: r.location, rackId: r.rackId, heatNo: r.heatNo, mtcRef: r.mtcRef })),
      };
      const batchId = id ? (await api('PUT', `/opening-stock/${id}`, body), id) : (await api<{ id: number }>('POST', '/opening-stock', body)).id;
      navigate(`/opening-stock/${batchId}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <section className="card card-wide">
      <Section title="Rows" aside="One row per piece (or a bundle of small pieces): product, size, weight, a rate above 0 and the rack. Heat number and MTC may be left empty: they are listed as missing.">
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <table className="lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>Pcs</th>
              <th>Length / width (mm)</th>
              <th>Weight</th>
              <th>Rate ₹/kg</th>
              <th>Location and rack</th>
              <th>Heat no. / MTC</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const err = (k: string) => errors[`lines.${i + 1}.${k}`];
              const kind = r.product?.sizeKind;
              return (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    <ProductSearch name={`lines.${i}.productId`} label={`Row ${i + 1} product`} value={r.product} onChange={(p) => set(i, { product: p })} error={err('productId')} />
                  </td>
                  <td>
                    <input name={`lines.${i}.pieces`} aria-label={`Row ${i + 1} pieces`} inputMode="numeric" size={4} value={r.pieces} onChange={(e) => set(i, { pieces: e.target.value })} />
                    {err('pieces') ? <div className="field-error">{err('pieces')}</div> : null}
                  </td>
                  <td>
                    {kind === 'fixed' ? (
                      <span className="muted small">Fixed size</span>
                    ) : (
                      <>
                        {kind === 'plate' ? (
                          <>
                            <input name={`lines.${i}.widthMm`} aria-label={`Row ${i + 1} width`} placeholder="width" inputMode="decimal" size={6} value={r.widthMm} onChange={(e) => set(i, { widthMm: e.target.value })} /> ×{' '}
                          </>
                        ) : null}
                        <input name={`lines.${i}.lengthMm`} aria-label={`Row ${i + 1} length`} placeholder="length" inputMode="decimal" size={7} value={r.lengthMm} onChange={(e) => set(i, { lengthMm: e.target.value })} />
                      </>
                    )}
                    {err('lengthMm') ? <div className="field-error">{err('lengthMm')}</div> : null}
                    {err('widthMm') ? <div className="field-error">{err('widthMm')}</div> : null}
                  </td>
                  <td>
                    <ActualWeightInput name={`lines.${i}.weightKg`} label={`Row ${i + 1} weight`} value={r.weightKg} onChange={(kg) => set(i, { weightKg: kg })} error={err('weightKg')} />
                  </td>
                  <td>
                    <input name={`lines.${i}.rate`} aria-label={`Row ${i + 1} rate`} inputMode="decimal" size={7} value={r.rate} onChange={(e) => set(i, { rate: e.target.value })} />
                    {err('rate') ? <div className="field-error">{err('rate')}</div> : null}
                  </td>
                  <td>
                    <select name={`lines.${i}.location`} aria-label={`Row ${i + 1} location`} value={r.location} onChange={(e) => set(i, { location: e.target.value })}>
                      {LOCATION_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <RackSelect name={`lines.${i}.rackId`} label={`Row ${i + 1} rack`} racks={racks} value={r.rackId} onChange={(v) => set(i, { rackId: v })} error={err('rackId')} />
                  </td>
                  <td>
                    <input name={`lines.${i}.heatNo`} aria-label={`Row ${i + 1} heat number`} placeholder="heat no." size={9} value={r.heatNo} onChange={(e) => set(i, { heatNo: e.target.value })} />
                    <input name={`lines.${i}.mtcRef`} aria-label={`Row ${i + 1} MTC`} placeholder="MTC" size={9} value={r.mtcRef} onChange={(e) => set(i, { mtcRef: e.target.value })} />
                  </td>
                  <td>
                    {rows.length > 1 ? (
                      <button type="button" className="link-button" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button type="button" className="secondary" onClick={() => setRows([...rows, { ...emptyOpeningRow(), location: rows[rows.length - 1]?.location ?? 'main' }])}>
          Add a row
        </button>
      </Section>
      <Section title="Note">
        <FormField label="Note for the Owner" error={errors.note}>
          <input name="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </Section>
      <Problem message={problem && Object.keys(errors).length ? 'Some details need correcting. They are marked next to each row.' : problem} />
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
          Save for the Owner’s approval
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/opening-stock/${id}` : '/opening-stock')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function OpeningStockViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{
    batch: { id: number; status: string; source: string; fileName: string | null; note: string | null; statusReason: string | null; createdBy: string; createdAt: string; approvedBy: string | null; approvedAt: string | null; version: string; totals: { kg: string; value: string | null; pieces: string }; missingCount: number };
    lines: { id: number; lineNo: number; productCode: string; product: string; pieces: number; lengthMm: string | null; widthMm: string | null; weightKg: string; rate: string | null; value: string | null; locationLabel: string; rack: string; heatNo: string | null; mtcRef: string | null; pieceNumber: string | null; missing: string[] }[];
    may: { money: boolean; edit: boolean; approve: boolean; cancel: boolean; history: boolean };
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/opening-stock/${id}`));
      setKey((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const b = data.batch;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/opening-stock" onClick={(e) => (e.preventDefault(), navigate('/opening-stock'))}>
              Opening stock
            </a>
          </div>
          <h2>Opening stock — batch #{b.id}</h2>
          <div>
            <Badge kind={BATCH_STATUS[b.status]?.kind ?? 'plain'}>{BATCH_STATUS[b.status]?.label ?? b.status}</Badge>{' '}
            <span className="small muted">
              {b.source === 'import' ? `Imported from ${b.fileName}` : 'Entered on screen'} by {b.createdBy}, {when(b.createdAt)}
              {b.approvedBy ? `; approved by ${b.approvedBy}, ${when(b.approvedAt!)}` : ''}
            </span>
          </div>
          {b.statusReason ? <div className="small">Reason: {b.statusReason}</div> : null}
        </div>
        <div className="view-actions">
          {data.may.edit ? (
            <button type="button" className="secondary" onClick={() => navigate(`/opening-stock/${id}/edit`)}>
              Change
            </button>
          ) : null}
          {data.may.approve ? (
            <ActButton
              label="Approve — put it in stock"
              kind="primary"
              run={() => api<{ pieces: number }>('POST', `/opening-stock/${id}/approve`, { version: b.version }).then(async (r) => (setNotice(`Approved: ${r.pieces} ${r.pieces === 1 ? 'piece is' : 'pieces are'} now in stock, each with its number.`), await load()))}
            />
          ) : null}
          {data.may.cancel ? <ReasonAction label="Cancel the batch" kind="danger" placeholder="Why? e.g. wrong file" onConfirm={(reason) => api('POST', `/opening-stock/${id}/cancel`, { reason }).then(async () => (setNotice('The batch is cancelled. It stays on record.'), await load()))} /> : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {b.status === 'draft' && data.may.approve ? <p className="small muted">You approve exactly what is shown here. If someone changes it after you opened it, you will be asked to look again.</p> : null}
      <SummaryBanner
        label="Batch totals"
        items={[
          { label: 'Rows', value: data.lines.length },
          { label: 'Pieces', value: b.totals.pieces },
          { label: 'Weight', value: `${b.totals.kg} kg`, tone: 'green' },
          ...(b.totals.value !== null ? [{ label: 'Value', value: `₹${b.totals.value}`, tone: 'lavender' as const }] : []),
          ...(b.missingCount ? [{ label: 'Heat / MTC missing', value: b.missingCount, tone: 'orange' as const }] : []),
        ]}
      />
      {b.note ? <p>{b.note}</p> : null}
      <Card title="Rows" wide>
        <table className="list lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>Pcs</th>
              <th>Size</th>
              <th>kg</th>
              {data.may.money ? <th>Rate ₹/kg</th> : null}
              {data.may.money ? <th>Value ₹</th> : null}
              <th>Location, rack</th>
              <th>Heat / MTC</th>
              <th>Piece number</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>
                  <code>{l.productCode}</code> {l.product}
                </td>
                <td>{l.pieces}</td>
                <td>{l.widthMm ? `${l.widthMm} × ${l.lengthMm} mm` : l.lengthMm ? `${l.lengthMm} mm` : 'Fixed size'}</td>
                <td>{l.weightKg}</td>
                {data.may.money ? <td>{l.rate}</td> : null}
                {data.may.money ? <td>{l.value}</td> : null}
                <td>
                  {l.locationLabel}, <code>{l.rack}</code>
                </td>
                <td className="small">
                  {l.heatNo ?? ''} {l.mtcRef ?? ''}
                  {l.missing.map((m) => (
                    <div key={m}>
                      <Badge kind="missing">{m}</Badge>
                    </div>
                  ))}
                </td>
                <td>{l.pieceNumber ? <code>{l.pieceNumber}</code> : <span className="muted small">after approval</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {data.may.history ? (
        <Card title="History" wide>
          <History key={key} endpoint={`/opening-stock/${id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}
