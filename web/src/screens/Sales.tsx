// Sales: quotations, sales orders and the sales settings. The server checks every rule; the screen only gathers the
// words and shows what the server answers. Amounts and weights travel as text, exactly as typed.

import { useEffect, useState } from 'react';
import { api, ApiError, message, plain } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, History, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';

// ---------------------------------------------------------------------------------------------------------------
// What the forms pick from
// ---------------------------------------------------------------------------------------------------------------
export interface SiteChoice {
  id: number;
  customerId: number;
  code: string;
  customer: string;
  plant: string;
  stateCode: string | null;
  creditHold: boolean;
  creditBasis: string;
  addresses: { id: number; kind: 'billing' | 'delivery'; isDefault: boolean; stateCode: string; text: string }[];
}
interface Choices {
  sites: SiteChoice[];
  products: { id: number; label: string; unit: string; sizeKind: string }[];
  processes: { id: number; name: string; basis: string; rate: string | null }[];
  states: { code: string; name: string }[];
  freight: { value: string; label: string }[];
}
export function useSalesChoices(): Choices | null {
  const [c, setC] = useState<Choices | null>(null);
  useEffect(() => {
    api<Choices>('GET', '/sales/choices').then(setC).catch(() => setC({ sites: [], products: [], processes: [], states: [], freight: [] }));
  }, []);
  return c;
}

export const siteLabel = (s: SiteChoice) => `${s.customer} · ${s.plant}`;
const BASES = [
  { value: 'per_kg', label: '₹ per kg' },
  { value: 'per_piece', label: '₹ per piece' },
  { value: 'per_bar', label: '₹ per bar' },
  { value: 'per_metre', label: '₹ per metre' },
];
const UNITS = ['kg', 'pcs', 'bar', 'm'];
const BASIS_SHORT: Record<string, string> = { per_kg: '/kg', per_piece: '/pc', per_bar: '/bar', per_metre: '/m' };
const trimQty = (s: string | null) => (!s ? '' : s.includes('.') ? s.replace(/\.?0+$/, '') : s);
const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`)) : '—');
const link = (to: string, text: string) => (
  <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
    {text}
  </a>
);

// ---------------------------------------------------------------------------------------------------------------
// The lines, shared by the quotation and the order
// ---------------------------------------------------------------------------------------------------------------
export interface LineForm {
  option: string;
  productId: string;
  customerGrade: string;
  unit: string;
  quantity: string;
  lengthMm: string;
  widthMm: string;
  weightKg: string;
  rate: string;
  rateBasis: string;
  finishSize: string;
  roughSize: string;
  lightCut: boolean;
  mg: boolean;
  mgProcessId: string;
  mgQuantity: string;
  mgRate: string;
  note: string;
}
export const blankLine = (option = 'A'): LineForm => ({
  option, productId: '', customerGrade: '', unit: 'kg', quantity: '', lengthMm: '', widthMm: '', weightKg: '', rate: '', rateBasis: 'per_kg',
  finishSize: '', roughSize: '', lightCut: false, mg: false, mgProcessId: '', mgQuantity: '', mgRate: '', note: '',
});
interface LineData {
  id: number;
  option?: string;
  productId: number;
  customerGrade: string | null;
  unit: string;
  quantity: string | null;
  lengthMm: string | null;
  widthMm: string | null;
  weightKg: string | null;
  rate: string | null;
  rateBasis: string | null;
  finishSize: string | null;
  roughSize: string | null;
  lightCut: boolean;
  mgProcessId: number | null;
  mgQuantity: string | null;
  mgRate: string | null;
  note: string | null;
}
export const formOfLine = (l: LineData): LineForm => ({
  option: l.option ?? 'A', productId: String(l.productId), customerGrade: l.customerGrade ?? '', unit: l.unit, quantity: l.quantity ?? '', lengthMm: l.lengthMm ?? '', widthMm: l.widthMm ?? '',
  weightKg: l.unit === 'kg' ? '' : (l.weightKg ?? ''), rate: l.rate ?? '', rateBasis: l.rateBasis ?? 'per_kg', finishSize: l.finishSize ?? '', roughSize: l.roughSize ?? '', lightCut: l.lightCut,
  mg: !!l.mgProcessId, mgProcessId: l.mgProcessId ? String(l.mgProcessId) : '', mgQuantity: l.mgQuantity ?? '', mgRate: l.mgRate ?? '', note: l.note ?? '',
});
export const lineBody = (l: LineForm) => ({
  ...l, mg: undefined, productId: l.productId ? Number(l.productId) : null, mgProcessId: l.mg && l.mgProcessId ? Number(l.mgProcessId) : null,
  mgQuantity: l.mg ? l.mgQuantity : null, mgRate: l.mg ? l.mgRate : null,
});

function LastRate({ productId, siteId }: { productId: string; siteId: string }) {
  const [r, setR] = useState<{ last: string | null; average: string | null } | null>(null);
  useEffect(() => {
    if (!productId) return setR(null);
    api<{ last: string | null; average: string | null }>('GET', `/sales/last-rate?productId=${productId}${siteId ? `&siteId=${siteId}` : ''}`).then(setR).catch(() => setR(null));
  }, [productId, siteId]);
  if (!r || (!r.last && !r.average)) return null;
  const [rate, basis] = (r.last ?? '').split(' ');
  return (
    <div className="small muted">
      {r.last ? `Last: ${rupees(rate)}${BASIS_SHORT[basis ?? ''] ?? ''}` : ''}
      {r.average ? `${r.last ? ' · ' : ''}average ${rupees(r.average)}/kg` : ''}
    </div>
  );
}

export function LinesEditor({ lines, setLines, choices, errors, options, siteId }: { lines: LineForm[]; setLines: (l: LineForm[]) => void; choices: Choices; errors: Record<string, string>; options: boolean; siteId: string }) {
  const set = (i: number, p: Partial<LineForm>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const err = (i: number, f: string) => errors[`lines.${i}.${f}`];
  const allMg = lines.length > 0 && lines.every((l) => l.mg);
  return (
    <>
      {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
      <p className="small">
        <label>
          <input type="checkbox" checked={allMg} onChange={(e) => setLines(lines.map((l) => ({ ...l, mg: e.target.checked })))} /> With machining / grinding on every line
        </label>
      </p>
      <table className="lines-table">
        <thead>
          <tr>
            <th>#</th>
            {options ? <th>Option</th> : null}
            <th>Product</th>
            <th>Quantity</th>
            <th>Length × width (mm)</th>
            <th>Weight (kg)</th>
            <th>Rate (₹)</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => {
            const n = i + 1;
            const pieces = l.unit === 'pcs' || l.unit === 'bar';
            const problems = ['productId', 'unit', 'quantity', 'lengthMm', 'widthMm', 'weightKg', 'rate', 'rateBasis', 'finishSize', 'roughSize', 'mgProcessId', 'mgQuantity', 'mgRate'].map((f) => err(i, f)).filter(Boolean);
            return (
              <tr key={i}>
                <td>{n}</td>
                {options ? (
                  <td>
                    <select aria-label={`Line ${n} option`} value={l.option} onChange={(e) => set(i, { option: e.target.value })}>
                      {['A', 'B', 'C', 'D', 'E'].map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  </td>
                ) : null}
                <td>
                  <select
                    name={`lines.${i}.productId`}
                    aria-label={`Line ${n} product`}
                    value={l.productId}
                    onChange={(e) => {
                      const p = choices.products.find((x) => String(x.id) === e.target.value);
                      set(i, { productId: e.target.value, unit: p?.unit && UNITS.includes(p.unit) ? p.unit : l.unit });
                    }}
                  >
                    <option value="">Choose…</option>
                    {choices.products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <input aria-label={`Line ${n} customer’s grade name`} placeholder="Their grade name" value={l.customerGrade} onChange={(e) => set(i, { customerGrade: e.target.value })} />
                  <label className="small">
                    <input type="checkbox" aria-label={`Line ${n} with machining or grinding`} checked={l.mg} onChange={(e) => set(i, { mg: e.target.checked })} /> Machining / grinding
                  </label>
                  {l.mg ? (
                    <div className="row">
                      <input aria-label={`Line ${n} finish size`} placeholder="Finish size, e.g. 98x48x200" value={l.finishSize} onChange={(e) => set(i, { finishSize: e.target.value })} size={14} />
                      <input aria-label={`Line ${n} rough size`} placeholder="Rough size" value={l.roughSize} onChange={(e) => set(i, { roughSize: e.target.value })} size={12} disabled={l.lightCut} />
                      <label className="small">
                        <input type="checkbox" aria-label={`Line ${n} light cut`} checked={l.lightCut} onChange={(e) => set(i, { lightCut: e.target.checked, roughSize: e.target.checked ? l.finishSize : l.roughSize })} /> Light cut
                      </label>
                      <select aria-label={`Line ${n} process`} value={l.mgProcessId} onChange={(e) => set(i, { mgProcessId: e.target.value, mgRate: l.mgRate || (choices.processes.find((p) => String(p.id) === e.target.value)?.rate ?? '') })}>
                        <option value="">Process…</option>
                        {choices.processes.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <input aria-label={`Line ${n} machining quantity`} placeholder="Qty" inputMode="decimal" value={l.mgQuantity} onChange={(e) => set(i, { mgQuantity: e.target.value })} size={5} />
                      <input aria-label={`Line ${n} machining rate`} placeholder="₹ rate" inputMode="decimal" value={l.mgRate} onChange={(e) => set(i, { mgRate: e.target.value })} size={7} />
                    </div>
                  ) : null}
                </td>
                <td>
                  <input aria-label={`Line ${n} quantity`} inputMode="decimal" size={7} value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />{' '}
                  <select aria-label={`Line ${n} unit`} value={l.unit} onChange={(e) => set(i, { unit: e.target.value, rateBasis: e.target.value === 'kg' ? 'per_kg' : l.rateBasis })}>
                    {UNITS.map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </select>
                </td>
                <td>
                  {pieces ? (
                    <>
                      <input aria-label={`Line ${n} length`} placeholder="Length" inputMode="decimal" size={6} value={l.lengthMm} onChange={(e) => set(i, { lengthMm: e.target.value })} />{' '}
                      <input aria-label={`Line ${n} width`} placeholder="Width" inputMode="decimal" size={5} value={l.widthMm} onChange={(e) => set(i, { widthMm: e.target.value })} />
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>{l.unit === 'kg' ? <span className="muted">{l.quantity || '—'}</span> : <input aria-label={`Line ${n} weight`} placeholder="worked out" inputMode="decimal" size={8} value={l.weightKg} onChange={(e) => set(i, { weightKg: e.target.value })} />}</td>
                <td>
                  <input aria-label={`Line ${n} rate`} inputMode="decimal" size={8} value={l.rate} onChange={(e) => set(i, { rate: e.target.value })} />{' '}
                  <select aria-label={`Line ${n} rate basis`} value={l.rateBasis} onChange={(e) => set(i, { rateBasis: e.target.value })}>
                    {BASES.map((b) => (
                      <option key={b.value} value={b.value}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                  <LastRate productId={l.productId} siteId={siteId} />
                </td>
                <td>
                  <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </td>
                {problems.length ? (
                  <td className="field-error" colSpan={2}>
                    {problems.join(' ')}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" className="secondary" onClick={() => setLines([...lines, blankLine(lines.at(-1)?.option ?? 'A')])}>
        Add a line
      </button>
    </>
  );
}

interface LineView {
  id: number;
  lineNo: number;
  option?: string;
  product: string;
  customerGrade: string | null;
  unit: string;
  quantity: string | null;
  lengthMm: string | null;
  weightKg: string | null;
  rate: string | null;
  rateBasis: string | null;
  finishSize: string | null;
  roughSize: string | null;
  lightCut: boolean;
  mgProcess: string | null;
  mgAmount: string;
  amount: string | null;
  gstRate: string | null;
  sizeProblem: string | null;
  marginPct?: string | null;
  lowMargin?: boolean;
}
function LinesTable({ lines, margin }: { lines: LineView[]; margin?: boolean }) {
  return (
    <div className="list-scroll">
      <table className="list lines-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Product</th>
            <th className="num">Quantity</th>
            <th className="num">Kg</th>
            <th className="num">Rate</th>
            <th className="num">Value</th>
            <th className="num">GST</th>
            {margin ? <th className="num">Margin</th> : null}
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td>{l.option ? `${l.option}${l.lineNo}` : l.lineNo}</td>
              <td>
                {l.product}
                {l.customerGrade ? <span className="muted"> ({l.customerGrade})</span> : null}
                {l.finishSize ? (
                  <div className="small muted">
                    Finish {l.finishSize}
                    {l.roughSize ? `, rough ${l.roughSize}` : ''}
                    {l.lightCut ? ', light cut' : ''}
                    {l.mgProcess ? ` · ${l.mgProcess} ${rupees(l.mgAmount)}` : ''}
                  </div>
                ) : null}
                {l.sizeProblem ? <div className="field-error">{l.sizeProblem}</div> : null}
              </td>
              <td className="num">
                {trimQty(l.quantity)} {l.unit}
                {l.lengthMm ? ` × ${l.lengthMm} mm` : ''}
              </td>
              <td className="num">{l.weightKg ?? '—'}</td>
              <td className="num">{l.rate ? `${rupees(l.rate)}${BASIS_SHORT[l.rateBasis ?? ''] ?? ''}` : '—'}</td>
              <td className="num">{l.amount ? rupees(l.amount) : '—'}</td>
              <td className="num">{l.gstRate ? `${l.gstRate}%` : <Badge kind="warn">no GST rate</Badge>}</td>
              {margin ? <td className="num">{l.lowMargin ? <Badge kind="warn">{l.marginPct ? `${l.marginPct}%` : 'no cost'}</Badge> : `${l.marginPct}%`}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Quotations
// ---------------------------------------------------------------------------------------------------------------
const Q_KIND: Record<string, 'plain' | 'ok' | 'off' | 'warn' | 'info'> = { draft: 'plain', sent: 'info', accepted: 'ok', lost: 'off' };

export function QuotationsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        Prices offered to a customer. A quotation is numbered when it is sent; after its valid-until date it shows as expired. The accepted option becomes a sales order. <HowToButton slug="quotation" />
      </p>
      <ListPage<{ id: number; number: string | null; revision: number; status: string; statusLabel: string; expired: boolean; customer: string; quoteDate: string; validUntil: string; grandTotal: string; options: number }>
        endpoint="/quotations"
        dataKey="quotations"
        noun={['quotation', 'quotations']}
        searchHint="Search by number or customer"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'sent', label: 'Sent' }, { value: 'expired', label: 'Expired' }, { value: 'accepted', label: 'Accepted' }, { value: 'lost', label: 'Lost' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}{r.revision ? ` Rev ${r.revision}` : ''}</code> : <span className="muted">Draft</span>) },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'date', label: 'Date', as: 'line', render: (r) => day(r.quoteDate) },
          { key: 'valid', label: 'Valid until', as: 'line', render: (r) => day(r.validUntil) },
          { key: 'total', label: 'Total', as: 'num', render: (r) => `${rupees(r.grandTotal)}${r.options > 1 ? ` (A of ${r.options})` : ''}` },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={r.expired ? 'warn' : (Q_KIND[r.status] ?? 'plain')}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/quotations/${r.id}`}
        greyed={(r) => r.status === 'lost'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/quotations/new')}>Make a quotation</button> : null}
      />
    </>
  );
}

export function QuotationFormScreen({ id }: { id?: number }) {
  const choices = useSalesChoices();
  const [siteId, setSiteId] = useState('');
  const [prospectName, setProspectName] = useState('');
  const [prospectContact, setProspectContact] = useState('');
  const [prospectState, setProspectState] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [freightTerms, setFreightTerms] = useState('');
  const [terms, setTerms] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<LineForm[]>([blankLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!id);
  useEffect(() => {
    if (!id) return;
    api<{ quotation: { customerSiteId: number | null; prospectName: string | null; prospectContact: string | null; prospectState: string | null; validUntil: string; freightTerms: string | null; terms: string | null; note: string | null }; lines: LineData[] }>('GET', `/quotations/${id}`)
      .then((d) => {
        const q = d.quotation;
        setSiteId(q.customerSiteId ? String(q.customerSiteId) : '');
        setProspectName(q.prospectName ?? '');
        setProspectContact(q.prospectContact ?? '');
        setProspectState(q.prospectState ?? '');
        setValidUntil(q.validUntil);
        setFreightTerms(q.freightTerms ?? '');
        setTerms(q.terms ?? '');
        setNote(q.note ?? '');
        setLines(d.lines.map(formOfLine));
        setLoaded(true);
      })
      .catch((e) => setProblem(message(e)));
  }, [id]);
  async function save() {
    setProblem(null);
    setErrors({});
    try {
      const body = { customerSiteId: siteId ? Number(siteId) : null, prospectName, prospectContact, prospectState, validUntil: validUntil || null, freightTerms: freightTerms || null, terms, note, lines: lines.map(lineBody) };
      const qid = id ? (await api('PUT', `/quotations/${id}`, body), id) : (await api<{ id: number }>('POST', '/quotations', body)).id;
      navigate(`/quotations/${qid}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  if (!loaded || !choices) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <section className="card card-wide">
      <p>
        <HowToButton slug="quotation" />
      </p>
      <Section title="Customer">
        <FormField label="Customer and plant" error={errors.customerSiteId} hint="Or leave it empty and type a new customer’s name below.">
          <select name="customerSiteId" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="">A new customer (type the name)…</option>
            {choices.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {siteLabel(s)}
              </option>
            ))}
          </select>
        </FormField>
        {!siteId ? (
          <>
            <FormField label="New customer’s name" error={errors.prospectName}>
              <input name="prospectName" value={prospectName} onChange={(e) => setProspectName(e.target.value)} />
            </FormField>
            <FormField label="Contact (name, phone)" error={errors.prospectContact}>
              <input name="prospectContact" value={prospectContact} onChange={(e) => setProspectContact(e.target.value)} />
            </FormField>
            <FormField label="State" hint="GST is split into CGST + SGST or IGST only when the state is known.">
              <select name="prospectState" value={prospectState} onChange={(e) => setProspectState(e.target.value)}>
                <option value="">Not known yet</option>
                {choices.states.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
            </FormField>
          </>
        ) : null}
        <FormField label="Valid until" error={errors.validUntil} hint="Empty: the usual validity from the sales settings.">
          <input type="date" name="validUntil" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </FormField>
        <FormField label="Freight" error={errors.freightTerms}>
          <select name="freightTerms" value={freightTerms} onChange={(e) => setFreightTerms(e.target.value)}>
            <option value="">Not stated</option>
            {choices.freight.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </FormField>
      </Section>
      <Section title="Lines" aside="Give options B, C… to offer alternatives: each option has its own total">
        <LinesEditor lines={lines} setLines={setLines} choices={choices} errors={errors} options siteId={siteId} />
      </Section>
      <Section title="Terms and note">
        <FormField label="Terms printed on this quotation" error={errors.terms} wide>
          <textarea name="terms" rows={3} value={terms} onChange={(e) => setTerms(e.target.value)} />
        </FormField>
        <FormField label="Our note (never printed)" error={errors.note} wide>
          <input name="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>
          Save the draft
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/quotations/${id}` : '/quotations')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

interface QuoteDetail {
  quotation: {
    id: number; number: string | null; revision: number; status: string; statusLabel: string; expired: boolean; customer: string | null; plant: string | null; prospectName: string | null; prospectContact: string | null;
    customerSiteId: number | null; quoteDate: string; validUntil: string; freightTerms: string | null; terms: string | null; note: string | null; acceptedOption: string | null; statusReason: string | null;
    marginApprovedBy: string | null; madeBy: string; lowMarginLines: number; orderId: number | null; interState: boolean | null; stateCode: string | null;
  };
  lines: LineView[];
  options: string[];
  totals: Record<string, { taxable: string; gst: string; roundOff: string; grandTotal: string }>;
  revisions: { revision: number; reason: string; madeBy: string; madeAt: string }[];
  may: { edit: boolean; send: boolean; approveMargin: boolean; revise: boolean; accept: boolean; lost: boolean; print: boolean; seeCost: boolean };
}

export function QuotationViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<QuoteDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [option, setOption] = useState('A');
  const [acceptSite, setAcceptSite] = useState('');
  const choices = useSalesChoices();
  const load = () => api<QuoteDetail>('GET', `/quotations/${id}`).then(setD).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const q = d.quotation;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{link('/quotations', 'Quotations')}</div>
          <h2>{q.number ? <code>{q.number}{q.revision ? ` Rev ${q.revision}` : ''}</code> : 'Draft quotation'}</h2>
          <div>
            <Badge kind={q.expired ? 'warn' : (Q_KIND[q.status] ?? 'plain')}>{q.statusLabel}</Badge> <span className="small muted">made by {q.madeBy}{q.marginApprovedBy ? `, margin approved by ${q.marginApprovedBy}` : ''}</span>
          </div>
        </div>
        <div className="view-actions">
          <HowToButton slug="quotation" />
          {d.may.edit ? <button type="button" className="secondary" onClick={() => navigate(`/quotations/${id}/edit`)}>Change</button> : null}
          {d.may.approveMargin ? <ActButton label="Approve the low margin" kind="primary" run={() => api('POST', `/quotations/${id}/approve-margin`, {}).then(load)} /> : null}
          {d.may.send ? (
            <ConfirmAction label="Mark as sent" title="Mark this quotation as sent?" description="It gets its number. After this, any change makes a new revision with a reason." confirmLabel="Yes, it is sent"
              onConfirm={() => api<{ number: string }>('POST', `/quotations/${id}/send`, { via: 'email' }).then(async (x) => (toast.success(`Quotation ${x.number} sent.`), await load()))} />
          ) : null}
          {d.may.print ? <a className="button-link secondary" href={`/quotations/${id}/quotation.pdf`} target="_blank" rel="noreferrer">Print (PDF)</a> : null}
          {d.may.revise ? <ReasonAction label="Revise" placeholder="Why is it revised?" onConfirm={(reason) => api('POST', `/quotations/${id}/revise`, { reason }).then(() => navigate(`/quotations/${id}/edit`))} /> : null}
          {d.may.lost ? <ReasonAction label="Mark lost" kind="danger" placeholder="Why was it lost?" onConfirm={(reason) => api('POST', `/quotations/${id}/lost`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      {q.status === 'draft' && q.lowMarginLines > 0 && !q.marginApprovedBy ? (
        <Card title="Waiting for the Owner" wide>
          <p>{q.lowMarginLines} line(s) are below your margin limit, or their cost is not known yet. An Owner approves before the quotation is sent or printed.</p>
        </Card>
      ) : null}
      <Card title="The quotation" wide>
        <Facts>
          <Fact label="Customer">{q.customer ? `${q.customer} · ${q.plant}` : `${q.prospectName} (new customer)`}</Fact>
          {q.prospectContact ? <Fact label="Contact">{q.prospectContact}</Fact> : null}
          <Fact label="Date">{day(q.quoteDate)}</Fact>
          <Fact label="Valid until">{day(q.validUntil)}{q.expired ? ' — expired' : ''}</Fact>
          <Fact label="GST">{q.stateCode ? (q.interState ? 'IGST' : 'CGST + SGST') : 'One figure until the state is known'}</Fact>
          {q.acceptedOption ? <Fact label="Accepted">Option {q.acceptedOption}{q.orderId ? <> — {link(`/sales-orders/${q.orderId}`, 'open the order')}</> : null}</Fact> : null}
          {q.statusReason ? <Fact label="Reason">{q.statusReason}</Fact> : null}
          {q.terms ? <Fact label="Terms">{q.terms}</Fact> : null}
        </Facts>
        <LinesTable lines={d.lines} margin={d.may.seeCost} />
        {d.options.map((o) => (
          <p key={o}>
            {d.options.length > 1 ? <strong>Option {o}: </strong> : null}
            Value {rupees(d.totals[o]!.taxable)} · GST {rupees(d.totals[o]!.gst)} · <strong>Total {rupees(d.totals[o]!.grandTotal)}</strong>
          </p>
        ))}
      </Card>
      {d.may.accept ? (
        <Card title="The customer accepted" wide>
          <div className="row">
            {d.options.length > 1 ? (
              <label>
                Option{' '}
                <select value={option} onChange={(e) => setOption(e.target.value)}>
                  {d.options.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            ) : null}
            {!q.customerSiteId && choices ? (
              <label>
                Customer in the master{' '}
                <select aria-label="Customer in the master" value={acceptSite} onChange={(e) => setAcceptSite(e.target.value)}>
                  <option value="">Choose…</option>
                  {choices.sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {siteLabel(s)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <ActButton label="Make the sales order" kind="primary" run={() => api<{ orderId: number }>('POST', `/quotations/${id}/accept`, { option, customerSiteId: acceptSite ? Number(acceptSite) : null }).then((r) => navigate(`/sales-orders/${r.orderId}`))} />
          </div>
          {!q.customerSiteId ? <p className="small muted">A new customer is added in Customers first, with all its checks; then choose it here.</p> : null}
        </Card>
      ) : null}
      {d.revisions.length ? (
        <Card title="Earlier versions" wide>
          <ul>
            {d.revisions.map((r) => (
              <li key={r.revision}>
                Rev {r.revision} kept on {r.madeAt} by {r.madeBy}: {r.reason}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card title="History" wide>
        <History endpoint={`/quotations/${id}/history`} />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sales orders
// ---------------------------------------------------------------------------------------------------------------
const O_KIND: Record<string, 'plain' | 'ok' | 'off' | 'warn' | 'info'> = { draft: 'plain', confirmed: 'ok', closed: 'info', short_closed: 'info', cancelled: 'off' };

export function SalesOrdersScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        The customer’s order: a draft may be incomplete; confirmed orders are numbered and go to cutting and dispatch. Over the credit limit an Owner approves first. <HowToButton slug="sales-order" />
      </p>
      <ListPage<{ id: number; number: string | null; status: string; statusLabel: string; onHold: boolean; customer: string; poNo: string | null; orderDate: string; deliveryDate: string | null; grandTotal: string; products: string | null }>
        endpoint="/sales-orders"
        dataKey="orders"
        noun={['sales order', 'sales orders']}
        searchHint="Search by number, customer or PO"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'confirmed', label: 'Confirmed' }, { value: 'hold', label: 'On hold' }, { value: 'closed', label: 'Closed' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'po', label: 'Customer PO', render: (r) => r.poNo ?? '—' },
          { key: 'products', label: 'Products', render: (r) => r.products ?? '—' },
          { key: 'delivery', label: 'Delivery', as: 'line', render: (r) => day(r.deliveryDate) },
          { key: 'total', label: 'Total', as: 'num', render: (r) => rupees(r.grandTotal) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={r.onHold ? 'warn' : (O_KIND[r.status] ?? 'plain')}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/sales-orders/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/sales-orders/new')}>Make a sales order</button> : null}
      />
    </>
  );
}

interface Credit { creditBasis: string; creditDays: number | null; creditLimit: string | null; noLimit: boolean; creditHold: boolean; creditHoldReason: string | null; used: string }
function CreditPanel({ credit }: { credit: Credit | null }) {
  if (!credit) return null;
  return (
    <p className="small">
      {credit.creditHold ? <Badge kind="warn">Credit hold: {credit.creditHoldReason}</Badge> : null}{' '}
      {credit.creditBasis === 'advance' ? 'Advance customer.' : `Credit ${credit.creditDays} days · limit ${credit.noLimit ? 'none (Owner)' : credit.creditLimit ? rupees(credit.creditLimit) : 'not set'} · open orders ${rupees(credit.used)}`}
    </p>
  );
}

export function SalesOrderFormScreen({ id, amend }: { id?: number; amend?: boolean }) {
  const choices = useSalesChoices();
  const [siteId, setSiteId] = useState('');
  const [billingAddressId, setBilling] = useState('');
  const [deliveryAddressId, setDelivery] = useState('');
  const [poNo, setPoNo] = useState('');
  const [poDate, setPoDate] = useState('');
  const [verbal, setVerbal] = useState(false);
  const [verbalBy, setVerbalBy] = useState('');
  const [deliveryDate, setDeliveryDate] = useState('');
  const [freightTerms, setFreightTerms] = useState('');
  const [advanceAmount, setAdvance] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineForm[]>([blankLine()]);
  const [credit, setCredit] = useState<Credit | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!id);
  useEffect(() => {
    if (!id) return;
    api<{ order: { customerSiteId: number; billingAddressId: number | null; deliveryAddressId: number | null; poNo: string | null; poDate: string | null; verbalBy: string | null; deliveryDate: string | null; freightTerms: string | null; advanceAmount: string | null; note: string | null }; lines: LineData[] }>('GET', `/sales-orders/${id}`)
      .then((d) => {
        const o = d.order;
        setSiteId(String(o.customerSiteId));
        setBilling(o.billingAddressId ? String(o.billingAddressId) : '');
        setDelivery(o.deliveryAddressId ? String(o.deliveryAddressId) : '');
        setPoNo(o.poNo ?? '');
        setPoDate(o.poDate ?? '');
        setVerbal(!!o.verbalBy);
        setVerbalBy(o.verbalBy ?? '');
        setDeliveryDate(o.deliveryDate ?? '');
        setFreightTerms(o.freightTerms ?? '');
        setAdvance(o.advanceAmount ?? '');
        setNote(o.note ?? '');
        setLines(d.lines.map(formOfLine));
        setLoaded(true);
      })
      .catch((e) => setProblem(message(e)));
  }, [id]);
  useEffect(() => {
    if (!siteId) return setCredit(null);
    api<{ credit: Credit }>('GET', `/sales/credit?siteId=${siteId}`).then((r) => setCredit(r.credit)).catch(() => setCredit(null));
  }, [siteId]);
  const site = choices?.sites.find((s) => String(s.id) === siteId);
  async function save() {
    setProblem(null);
    setErrors({});
    try {
      const body = {
        customerSiteId: siteId ? Number(siteId) : null, billingAddressId: billingAddressId ? Number(billingAddressId) : null, deliveryAddressId: deliveryAddressId ? Number(deliveryAddressId) : null,
        poNo: verbal ? null : poNo, poDate: verbal ? null : poDate || null, verbalBy: verbal ? verbalBy : null, deliveryDate: deliveryDate || null, freightTerms: freightTerms || null,
        advanceAmount: advanceAmount || null, note, lines: lines.map(lineBody), reason,
      };
      if (amend) await api('POST', `/sales-orders/${id}/amend`, body);
      else if (id) await api('PUT', `/sales-orders/${id}`, body);
      const oid = id ?? (await api<{ id: number }>('POST', '/sales-orders', body)).id;
      navigate(`/sales-orders/${oid}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  if (!loaded || !choices) return <Problem message={problem ?? 'Loading…'} />;
  const addresses = (kind: 'billing' | 'delivery') => site?.addresses.filter((a) => a.kind === kind) ?? [];
  return (
    <section className="card card-wide">
      <p>
        <HowToButton slug="sales-order" />
      </p>
      {amend ? <p className="small">Amending a confirmed order: the order as it is now is kept, with your reason, and the Owner gets an alert.</p> : null}
      <Section title="Customer">
        <FormField label="Customer and plant" required error={errors.customerSiteId}>
          <select name="customerSiteId" value={siteId} disabled={amend} onChange={(e) => (setSiteId(e.target.value), setBilling(''), setDelivery(''))}>
            <option value="">Choose…</option>
            {choices.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {siteLabel(s)}
                {s.creditHold ? ' — credit hold' : ''}
              </option>
            ))}
          </select>
        </FormField>
        <CreditPanel credit={credit} />
        {site ? (
          <>
            <FormField label="Billing address" error={errors.billingAddressId} hint="The default is chosen when left empty.">
              <select name="billingAddressId" value={billingAddressId} onChange={(e) => setBilling(e.target.value)}>
                <option value="">The default</option>
                {addresses('billing').map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.text}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Delivery address" error={errors.deliveryAddressId} hint="Decides CGST + SGST or IGST.">
              <select name="deliveryAddressId" value={deliveryAddressId} onChange={(e) => setDelivery(e.target.value)}>
                <option value="">The default</option>
                {addresses('delivery').map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.text}
                  </option>
                ))}
              </select>
            </FormField>
          </>
        ) : null}
      </Section>
      <Section title="The customer’s order">
        <p className="small">
          <label>
            <input type="checkbox" checked={verbal} onChange={(e) => setVerbal(e.target.checked)} /> Verbal order (no PO)
          </label>
        </p>
        {verbal ? (
          <FormField label="Who gave the verbal order" error={errors.verbalBy}>
            <input name="verbalBy" value={verbalBy} onChange={(e) => setVerbalBy(e.target.value)} />
          </FormField>
        ) : (
          <>
            <FormField label="Customer’s PO number" error={errors.poNo}>
              <input name="poNo" value={poNo} onChange={(e) => setPoNo(e.target.value)} />
            </FormField>
            <FormField label="PO date" error={errors.poDate}>
              <input type="date" name="poDate" value={poDate} onChange={(e) => setPoDate(e.target.value)} />
            </FormField>
          </>
        )}
        <FormField label="Delivery date" error={errors.deliveryDate} hint="Empty: 3 working days after confirming (sales settings).">
          <input type="date" name="deliveryDate" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
        </FormField>
        <FormField label="Freight" error={errors.freightTerms}>
          <select name="freightTerms" value={freightTerms} onChange={(e) => setFreightTerms(e.target.value)}>
            <option value="">Not stated</option>
            {choices.freight.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Advance asked (₹)" error={errors.advanceAmount} hint="With an advance, the challan waits until it is received or an Owner releases the order.">
          <input name="advanceAmount" inputMode="decimal" value={advanceAmount} onChange={(e) => setAdvance(e.target.value)} />
        </FormField>
      </Section>
      <Section title="Lines">
        <LinesEditor lines={lines} setLines={setLines} choices={choices} errors={errors} options={false} siteId={siteId} />
      </Section>
      <Section title="Note">
        <FormField label="Note" error={errors.note} wide>
          <input name="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
        {amend ? (
          <FormField label="Why is the order amended?" required error={errors.reason} wide>
            <input name="reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </FormField>
        ) : null}
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>
          {amend ? 'Save the amendment' : 'Save the draft'}
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/sales-orders/${id}` : '/sales-orders')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

interface OrderDetail {
  order: {
    id: number; number: string | null; status: string; statusLabel: string; onHold: boolean; holdReason: string | null; customer: string; plant: string; customerId: number; billingAddress: string | null; deliveryAddress: string | null;
    interState: boolean; orderDate: string; poNo: string | null; poDate: string | null; verbalBy: string | null; deliveryDate: string | null; freightTerms: string | null; advanceAmount: string | null;
    advanceReleasedBy: string | null; advanceReleaseReason: string | null; creditApprovedBy: string | null; quotationId: number | null; quotation: string | null; repeatOfId: number | null; repeatOf: string | null;
    note: string | null; statusReason: string | null; madeBy: string; confirmedBy: string | null; problems: string[]; creditProblem: string | null;
  };
  lines: LineView[];
  totals: { taxable: string; cgst: string; sgst: string; igst: string; roundOff: string; grandTotal: string };
  amendments: { seq: number; reason: string; madeBy: string; madeAt: string }[];
  credit: Credit | null;
  may: { edit: boolean; confirm: boolean; approveCredit: boolean; amend: boolean; hold: boolean; release: boolean; releaseAdvance: boolean; cancel: boolean; shortClose: boolean; repeat: boolean; print: boolean };
}
const FREIGHT_LABELS: Record<string, string> = { paid: 'Paid', to_pay: 'To-Pay', ex_works: 'Ex-works', door: 'Door delivery' };

export function SalesOrderViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<OrderDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const load = () => api<OrderDetail>('GET', `/sales-orders/${id}`).then(setD).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const o = d.order;
  const t = d.totals;
  const waiting = [...o.problems, ...(o.creditProblem ? [o.creditProblem] : [])].map(plain);
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{link('/sales-orders', 'Sales orders')}</div>
          <h2>{o.number ? <code>{o.number}</code> : 'Draft sales order'}</h2>
          <div>
            <Badge kind={o.onHold ? 'warn' : (O_KIND[o.status] ?? 'plain')}>{o.statusLabel}</Badge> <span className="small muted">made by {o.madeBy}{o.confirmedBy ? `, confirmed by ${o.confirmedBy}` : ''}</span>
          </div>
        </div>
        <div className="view-actions">
          <HowToButton slug="sales-order" />
          {d.may.edit ? <button type="button" className="secondary" onClick={() => navigate(`/sales-orders/${id}/edit`)}>Change</button> : null}
          {d.may.approveCredit ? <ReasonAction label="Approve the credit" kind="primary" placeholder="Why is it approved?" onConfirm={(reason) => api('POST', `/sales-orders/${id}/approve-credit`, { reason }).then(load)} /> : null}
          {d.may.confirm ? (
            <ConfirmAction label="Confirm the order" title="Confirm this order?" description="It gets its number and goes to cutting and dispatch. After this it changes only through Amend, with a reason." confirmLabel="Yes, confirm it"
              onConfirm={() => api<{ number: string }>('POST', `/sales-orders/${id}/confirm`, {}).then(async (x) => (toast.success(`Order ${x.number} confirmed.`), await load()))} />
          ) : null}
          {d.may.print ? <a className="button-link secondary" href={`/sales-orders/${id}/order.pdf`} target="_blank" rel="noreferrer">Print (PDF)</a> : null}
          {d.may.amend ? <button type="button" className="secondary" onClick={() => navigate(`/sales-orders/${id}/amend`)}>Amend</button> : null}
          {d.may.hold ? <ReasonAction label="Hold" placeholder="Why is it held?" onConfirm={(reason) => api('POST', `/sales-orders/${id}/hold`, { reason }).then(load)} /> : null}
          {d.may.release ? <ReasonAction label="Release the hold" placeholder="Why is it released?" onConfirm={(reason) => api('POST', `/sales-orders/${id}/release`, { reason }).then(load)} /> : null}
          {d.may.releaseAdvance ? <ReasonAction label="Release without the advance" placeholder="Why?" onConfirm={(reason) => api('POST', `/sales-orders/${id}/release-advance`, { reason }).then(load)} /> : null}
          {d.may.shortClose ? <ReasonAction label="Short-close" placeholder="Why is the rest not sent?" onConfirm={(reason) => api('POST', `/sales-orders/${id}/short-close`, { reason }).then(load)} /> : null}
          {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why is it cancelled?" onConfirm={(reason) => api('POST', `/sales-orders/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      {o.status === 'draft' && waiting.length ? (
        <Card title="Before it can be confirmed" wide>
          <ul>
            {waiting.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Card>
      ) : null}
      {o.onHold ? (
        <Card title="On hold" wide>
          <p>{o.holdReason} — cutting, challans and invoices wait until the hold is released.</p>
        </Card>
      ) : null}
      <Card title="The order" wide>
        <Facts>
          <Fact label="Customer">{link(`/customers/${o.customerId}`, `${o.customer} · ${o.plant}`)}</Fact>
          <Fact label="Billing address">{o.billingAddress ?? '—'}</Fact>
          <Fact label="Delivered to">{o.deliveryAddress ?? 'The billing address'}</Fact>
          <Fact label="Customer’s order">{o.poNo ? `PO ${o.poNo}${o.poDate ? ` of ${day(o.poDate)}` : ''}` : o.verbalBy ? `Verbal order from ${o.verbalBy}` : '—'}</Fact>
          <Fact label="Delivery by">{o.deliveryDate ? day(o.deliveryDate) : '3 working days after confirming'}</Fact>
          <Fact label="Freight">{o.freightTerms ? FREIGHT_LABELS[o.freightTerms] : '—'}</Fact>
          {o.advanceAmount ? <Fact label="Advance asked">{rupees(o.advanceAmount)}{o.advanceReleasedBy ? ` — released by ${o.advanceReleasedBy}: ${o.advanceReleaseReason}` : ''}</Fact> : null}
          {o.creditApprovedBy ? <Fact label="Credit">Approved above the limit by {o.creditApprovedBy}</Fact> : null}
          {o.quotation ? <Fact label="From quotation">{link(`/quotations/${o.quotationId}`, o.quotation)}</Fact> : null}
          {o.repeatOf ? <Fact label="Repeat of">{link(`/sales-orders/${o.repeatOfId}`, o.repeatOf)}</Fact> : null}
          {o.statusReason ? <Fact label="Reason">{o.statusReason}</Fact> : null}
          {o.note ? <Fact label="Note">{o.note}</Fact> : null}
        </Facts>
        <CreditPanel credit={d.credit} />
        <LinesTable lines={d.lines} />
        <p>
          Value {rupees(t.taxable)} · {o.interState ? `IGST ${rupees(t.igst)}` : `CGST ${rupees(t.cgst)} + SGST ${rupees(t.sgst)}`} · round-off {t.roundOff} · <strong>Total {rupees(t.grandTotal)}</strong>
        </p>
      </Card>
      {d.may.repeat ? (
        <Card title="Repeat this order" wide>
          <p className="small muted">Copies the lines into a new draft order. Tick lines to copy only those; none ticked copies every line.</p>
          <div className="row">
            {d.lines.map((l) => (
              <label key={l.id} className="small">
                <input type="checkbox" checked={picked.includes(l.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, l.id] : picked.filter((x) => x !== l.id))} /> {l.lineNo}. {l.product}
              </label>
            ))}
          </div>
          <ActButton label="Repeat order" run={() => api<{ orderId: number }>('POST', `/sales-orders/${id}/repeat`, { lineIds: picked }).then((r) => navigate(`/sales-orders/${r.orderId}`))} />
        </Card>
      ) : null}
      {d.amendments.length ? (
        <Card title="Amendments" wide>
          <ul>
            {d.amendments.map((a) => (
              <li key={a.seq}>
                {a.madeAt} by {a.madeBy}: {a.reason}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card title="History" wide>
        <History endpoint={`/sales-orders/${id}/history`} />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sales settings (Owner)
// ---------------------------------------------------------------------------------------------------------------
const SETTING_FIELDS: [string, string, string][] = [
  ['quoteValidityDays', 'Quotation valid for (days)', 'Printed on each quotation; after it the quotation shows as expired.'],
  ['deliveryDays', 'Delivery after confirming (working days)', 'The delivery date an order gets when none is typed.'],
  ['marginLimitPct', 'Margin limit (%)', 'Below it a quotation waits for an Owner; an order or invoice sends an alert.'],
  ['overSendPct', 'Sending more than ordered (%)', 'Up to this, an alert; above it, an Owner approves the challan.'],
  ['weightTolerancePct', 'Weight tolerance (%)', 'A scale weight further than this from the worked-out weight sends an alert.'],
  ['discountLimitPct', 'Discount limit (%)', 'A larger discount on an invoice needs an Owner.'],
  ['invoiceBackDays', 'Invoice may be dated back (days)', 'Within an open month, never before the challan.'],
  ['ewayInterLimit', 'e-Way bill above, between states (₹)', 'The e-way bill number is entered before printing.'],
  ['ewayIntraLimit', 'e-Way bill above, within Maharashtra (₹)', ''],
];

export function SalesSettingsScreen() {
  const [s, setS] = useState<Record<string, string | number> | null>(null);
  const [processes, setProcesses] = useState<{ id: number; name: string; basis: string; rate: string | null; chargeId: number | null }[]>([]);
  const [charges, setCharges] = useState<{ id: number; name: string }[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ settings: Record<string, string | number>; processes: typeof processes; charges: typeof charges; may: { edit: boolean } }>('GET', '/sales-settings')
      .then((r) => (setS(r.settings), setProcesses(r.processes), setCharges(r.charges ?? []), setCanEdit(r.may.edit)))
      .catch((e) => setProblem(message(e)));
  }, []);
  if (!s) return <Problem message={problem ?? 'Loading…'} />;
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      await api('PUT', '/sales-settings', Object.fromEntries(Object.entries(s!).map(([k, v]) => [k, String(v)])));
      toast.success('Sales settings saved.');
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p className="muted">The limits the sales rules use. Only an Owner changes them; every change is in the history.</p>
      <Section title="Limits">
        {SETTING_FIELDS.map(([k, label, hint]) => (
          <FormField key={k} label={label} hint={hint || undefined} error={errors[k]}>
            <input name={k} inputMode="decimal" disabled={!canEdit} value={String(s[k] ?? '')} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
          </FormField>
        ))}
      </Section>
      <Section title="Machining and grinding processes" aside="Each process needs its charge (with its SAC) to be invoiced to the customer">
        <table className="list">
          <thead><tr><th>Process</th><th>Basis</th><th>Charge on the invoice</th><th>Usual rate (₹)</th><th /></tr></thead>
          <tbody>
            {processes.map((p, i) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{p.basis === 'per_pc' ? 'per piece' : p.basis === 'per_kg' ? 'per kg' : 'per square inch'}</td>
                <td>
                  <select aria-label={`${p.name} charge`} disabled={!canEdit} value={p.chargeId ?? ''} onChange={(e) => setProcesses(processes.map((x, k) => (k === i ? { ...x, chargeId: e.target.value ? Number(e.target.value) : null } : x)))}>
                    <option value="">Not chosen</option>
                    {charges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </td>
                <td><input aria-label={`${p.name} rate`} size={8} inputMode="decimal" disabled={!canEdit} value={p.rate ?? ''} onChange={(e) => setProcesses(processes.map((x, k) => (k === i ? { ...x, rate: e.target.value } : x)))} /></td>
                <td>{canEdit ? <ActButton label="Save" run={() => api('PUT', `/sales-settings/processes/${p.id}`, { chargeId: p.chargeId, rate: p.rate || null })} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Problem message={problem} />
      {canEdit ? (
        <button type="button" className="primary" onClick={() => void save()}>
          Save the settings
        </button>
      ) : null}
    </section>
  );
}
