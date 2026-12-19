// Phase 4b — the sales order (S01–S15, H01–H05, N10). One form whatever the order comes from: typed, the customer's own
// PO or Excel read in, an accepted quotation, or an earlier order repeated. The line grid is the quotation's.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, Fields, FormField, History, ListPage, ReasonAction, rupees, Section, when } from '../masters/kit';
import { PartyPicker, type PartyRef } from '../masters/party';
import { navigate } from '../router';
import { partyFromAddress, ReaderBox } from '../sales/common';
import { date, go, LineGrid, LinesTable, TotalsBox, type Line, type Preview, type Shape, type Totals } from '../sales/LineGrid';
import { emptyLine, fromRead, fromSaved, lineBody, withRead, type LineForm } from '../sales/lines';
import { Card, Problem } from '../ui';

const KIND: Record<string, 'plain' | 'ok' | 'off' | 'info' | 'warn'> = { draft: 'plain', confirmed: 'ok', held: 'warn', closed: 'info', cancelled: 'off' };
type May = Record<'edit' | 'confirm' | 'amend' | 'hold' | 'release' | 'cancel' | 'close' | 'repeat' | 'print' | 'askCredit' | 'allowCredit' | 'releaseAdvance' | 'keep' | 'buy' | 'history', boolean>;
interface Order {
  id: number; title: string; number: string | null; revision: number; status: string; statusLabel: string; orderDate: string; deliveryDate: string | null; poNo: string | null; poDate: string | null; verbalBy: string | null;
  freightTerms: string | null; freightLabel: string | null; paymentTerms: string | null; otherTerms: string | null; advancePct: string; isExport: boolean; salesperson: string; salespersonId: number; customerId: number; siteId: number | null;
  billAddressId: number | null; shipAddressId: number | null; sourceLabel: string; quotationId: number | null; quotationNumber: string | null; repeatOf: number | null; repeatOfNumber: string | null; allowWidthMm: string | null; allowLengthMm: string | null;
  allowThickMm: string | null; internalNote: string | null; statusReason: string | null; confirmedBy: string | null; confirmedAt: string | null; creditAskedBy: string | null; creditAskedAt: string | null; creditApprovedBy: string | null;
  creditApprovedUpto: string | null; creditReason: string | null; advanceReleasedBy: string | null; advanceReleaseReason: string | null;
}
interface Detail {
  order: Order; party: { name: string; code: string; gstin: string | null; state: string; plant: string | null; address: string | null; shipTo: string | null }; lines: Line[]; totals: Totals; problems: string[]; confidentialWords: string[];
  credit: { exposure: string | null; creditLimit: string | null; over: boolean; problem: string | null }; advance: { due: string | null; received: string | null; waiting: boolean } | null;
  revisions: { revision: number; reason: string; at: string; by: string | null; grandTotal: string | null }[];
  kept: { id: number; lineNo: number; barNumber: string; product: string; weightKg: string | null; keptBy: string | null; keptAt: string }[]; purchases: { id: number; number: string; vendor: string; status: string }[]; may: May;
}
interface Plant { id: number; name: string; creditBasis: string; creditDays: number | null; creditLimit: string | null; noLimit: boolean; exposure: string; addresses: { id: number; kind: string; text: string; isDefault: boolean }[] }
interface CustomerInfo { overdue: { invoices: number; amount: string; days: number; numbers: string[] } | null; customer: { id: number; name: string; status: string; onHold: boolean; holdReason: string | null }; plants: Plant[]; terms: { paymentTerms: string | null; otherTerms: string | null } }
interface Choices { today: string; usualDelivery: string; me: number; mgShapes: string[]; salespeople: { id: number; name: string }[]; freight: { key: string; name: string }[]; processes: { id: number; name: string; rateBasis: string; sellRate: string | null; faceRule: string | null }[] }

// ---------- the list ----------

interface Row { id: number; title: string; customer: string; plant: string | null; poNo: string | null; salesperson: string; date: string; deliveryDate: string | null; late: boolean; creditAsked: boolean; weightKg: string; grandTotal: string | null; status: string; statusLabel: string }
export function SalesOrdersScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">Draft → Confirmed (it gets its number, and credit is checked) → sent out by challan. A confirmed order changes only by an amendment with a reason. <HowToButton slug="sales_order" /></p>
      <ListPage<Row>
        endpoint="/sales-orders"
        dataKey="orders"
        noun={['sales order', 'sales orders']}
        searchHint="Search by number, customer, their PO or grade"
        filters={[
          { key: 'status', label: 'Status', options: [['', 'All'], ['draft', 'Draft'], ['confirmed', 'Confirmed'], ['held', 'On hold'], ['closed', 'Closed'], ['cancelled', 'Cancelled']].map(([value, label]) => ({ value: value!, label: label! })) },
          { key: 'credit', label: 'Credit', options: [{ value: '', label: 'All' }, { value: 'asked', label: 'Waiting for credit approval' }] },
          { key: 'buy', label: 'To buy', options: [{ value: '', label: 'All' }, { value: 'yes', label: 'Purchase order still to make' }] },
          { key: 'mine', label: 'Whose', options: [{ value: '', label: 'Everyone’s' }, { value: 'yes', label: 'Mine' }] },
        ]}
        dateFilters={[{ key: 'from', label: 'Date from' }, { key: 'to', label: 'to' }]}
        columns={[
          { key: 'number', label: 'Order', render: (r) => (r.title === 'Draft' ? <span className="muted">Draft</span> : <code>{r.title}</code>) },
          { key: 'date', label: 'Date', render: (r) => date(r.date) },
          { key: 'customer', label: 'Customer', render: (r) => <>{r.customer}{r.plant ? <div className="small muted">{r.plant}</div> : null}</> },
          { key: 'po', label: 'Their PO', render: (r) => r.poNo ?? '—' },
          { key: 'kg', label: 'Kg', render: (r) => r.weightKg },
          { key: 'total', label: 'Total with GST', render: (r) => rupees(r.grandTotal) },
          { key: 'delivery', label: 'Delivery', render: (r) => (r.deliveryDate ? <>{date(r.deliveryDate)} {r.late ? <Badge kind="warn">Late</Badge> : null}</> : '—') },
          { key: 'salesperson', label: 'Salesperson', render: (r) => r.salesperson },
          { key: 'status', label: 'Status', render: (r) => <><Badge kind={KIND[r.status]}>{r.statusLabel}</Badge> {r.creditAsked ? <Badge kind="warn">Credit asked</Badge> : null}</> },
        ]}
        open={(r) => `/sales-orders/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/sales-orders/new')}>New sales order</button> : undefined}
      />
    </>
  );
}

// ---------- the form ----------

const noHead = { siteId: '', billAddressId: '', shipAddressId: '', salespersonId: '', orderDate: '', deliveryDate: '', poNo: '', poDate: '', verbalBy: '', freightTerms: '', paymentTerms: '', otherTerms: '', advancePct: '', allowWidthMm: '', allowLengthMm: '', allowThickMm: '', internalNote: '' };
const orderLine = (l: Line): LineForm => ({ ...fromSaved(l), pickedProductId: l.pickedProductId ? String(l.pickedProductId) : '', deliveryDate: l.deliveryDate ?? '' });

export function SalesOrderFormScreen({ id }: { id?: number }) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [customer, setCustomer] = useState<PartyRef | null>(null);
  const [info, setInfo] = useState<CustomerInfo | null>(null);
  const [h, setH] = useState(noHead);
  const [from, setFrom] = useState<{ quotationId?: number; repeatOf?: number; title?: string; prospect?: string | null }>({});
  const [source, setSource] = useState('direct');
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineForm[]>([emptyLine()]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  /** A customer brings the first plant, its usual addresses, its advance and the usual terms; boxes already filled stay. */
  const choose = useCallback(async (c: PartyRef | null, keep: Partial<typeof noHead> = {}) => {
    setCustomer(c);
    if (!c) return setInfo(null);
    const i = await api<CustomerInfo>('GET', `/sales-orders/customers/${c.id}`);
    setInfo(i);
    const plant = i.plants.find((p) => String(p.id) === keep.siteId) ?? i.plants[0];
    setH((x) => ({ ...x, ...forPlant(plant), paymentTerms: x.paymentTerms || (i.terms.paymentTerms ?? ''), otherTerms: x.otherTerms || (i.terms.otherTerms ?? ''), ...keep }));
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [c, s] = await Promise.all([api<Choices>('GET', '/sales-orders/choices'), api<{ shapes: Shape[] }>('GET', '/shapes')]);
      if (!live) return;
      setChoices(c);
      setShapes(s.shapes);
      const address = new URLSearchParams(window.location.search);
      const start = { ...noHead, orderDate: c.today, salespersonId: String(c.me) };
      const old = id ?? (Number(address.get('repeat')) || undefined);
      if (old) {
        const d = await api<Detail>('GET', `/sales-orders/${old}`);
        const o = d.order;
        const text = (v: string | number | null) => (v === null ? '' : String(v));
        const usual = { siteId: text(o.siteId), billAddressId: text(o.billAddressId), shipAddressId: text(o.shipAddressId), freightTerms: text(o.freightTerms), paymentTerms: text(o.paymentTerms), otherTerms: text(o.otherTerms), advancePct: o.advancePct === '0' ? '' : o.advancePct, allowWidthMm: text(o.allowWidthMm), allowLengthMm: text(o.allowLengthMm), allowThickMm: text(o.allowThickMm) };
        // A salesperson who has left is not on the list any more: choose another.
        const own = { salespersonId: c.salespeople.some((x) => x.id === o.salespersonId) ? String(o.salespersonId) : '', orderDate: o.orderDate, deliveryDate: text(o.deliveryDate), poNo: text(o.poNo), poDate: text(o.poDate), verbalBy: text(o.verbalBy), internalNote: text(o.internalNote) };
        if (!live) return;
        const keep = id ? { ...usual, ...own } : usual;
        setH({ ...start, ...keep });
        // A repeat is a new order (S15): its lines are copied, never the dates or the bars.
        setLines(d.lines.map((l) => (id ? { ...orderLine(l), id: l.id } : { ...orderLine(l), deliveryDate: '' })));
        if (id) setConfirmed(o.status === 'confirmed');
        else setFrom({ repeatOf: old, title: o.title });
        await choose({ id: o.customerId, code: d.party.code, legalName: d.party.name }, keep);
      } else if (Number(address.get('quotation'))) {
        const q = await api<{ id: number; title: string; customerId: number | null; prospect: string | null; salespersonId: number; poNo: string | null; verbalBy: string | null; paymentTerms: string | null; otherTerms: string | null; allowWidthMm: string | null; allowLengthMm: string | null; allowThickMm: string | null; lines: Line[] }>('GET', `/sales-orders/from-quotation/${Number(address.get('quotation'))}`);
        if (!live) return;
        setFrom({ quotationId: q.id, title: q.title, prospect: q.customerId ? null : q.prospect });
        setH({ ...start, salespersonId: c.salespeople.some((x) => x.id === q.salespersonId) ? String(q.salespersonId) : start.salespersonId, poNo: q.poNo ?? '', verbalBy: q.poNo ? '' : (q.verbalBy ?? ''), paymentTerms: q.paymentTerms ?? '', otherTerms: q.otherTerms ?? '', allowWidthMm: q.allowWidthMm ?? '', allowLengthMm: q.allowLengthMm ?? '', allowThickMm: q.allowThickMm ?? '' });
        setLines(q.lines.map(orderLine));
        if (q.customerId) await choose((await partyFromAddress(`?customer=${q.customerId}`)).customer);
      } else {
        setH(start);
        const p = await partyFromAddress(window.location.search);
        if (p.customer) await choose(p.customer);
      }
      if (live) setLoaded(true);
    })().catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [id, choose]);

  const body = JSON.stringify({ customerId: customer?.id ?? null, ...h, quotationId: from.quotationId, repeatOf: from.repeatOf, source, reason, lines: lines.map(lineBody) });
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const t = setTimeout(() => {
      api<Preview>('POST', '/sales-orders/preview', JSON.parse(body)).then((p) => live && setPreview(p)).catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [body, loaded]);

  if (!loaded || !choices) return <Problem message={problem ?? 'Loading…'} />;
  const plant = info?.plants.find((p) => String(p.id) === h.siteId);
  const text = (key: keyof typeof noHead, label: string, extra: { required?: boolean; hint?: string; type?: string; decimal?: boolean; placeholder?: string } = {}) => (
    <FormField label={label} required={extra.required} hint={extra.hint} error={errors[key]}><input type={extra.type ?? 'text'} name={key} inputMode={extra.decimal ? 'decimal' : undefined} placeholder={extra.placeholder} value={h[key]} onChange={(e) => setH({ ...h, [key]: e.target.value })} /></FormField>
  );
  async function save(confirm: boolean) {
    setErrors({});
    setProblem(null);
    const amber = lines.flatMap((l, i) => (l.unclear.length ? [i + 1] : []));
    if (amber.length) return setProblem(`Line ${amber.join(', ')}: the reader was not sure. Correct it, then press "I have checked this line".`);
    try {
      const data = JSON.parse(body) as Record<string, unknown>;
      const oid = id ? (await api('PUT', `/sales-orders/${id}`, data), id) : (await api<{ id: number }>('POST', '/sales-orders', data)).id;
      if (confirm) await api<{ number: string }>('POST', `/sales-orders/${oid}/confirm`).then((r) => toast.success(`Confirmed as ${r.number}.`)).catch((e) => toast.error(`Saved as a draft: ${message(e)}`));
      navigate(`/sales-orders/${oid}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide po-form">
      <p><HowToButton slug="sales_order" /></p>
      {from.title ? <div className="notice" role="note">{from.quotationId ? `From quotation ${from.title}, accepted by the customer.` : `Repeats order ${from.title}: check the sizes, the rates and the dates.`}{from.prospect ? ` ${from.prospect} is still a prospect: first make them a customer on Customers, then choose them here.` : ''}</div> : null}
      <Section title="Customer">
        {confirmed ? <div className="field"><span className="field-label">Customer</span><div className="picked">{customer?.legalName}</div></div> : <PartyPicker kind="customer" label="Customer" value={customer} onChange={(c) => void choose(c).catch((e) => setProblem(message(e)))} />}
        {errors.customerId ? <span className="field-error" role="alert">{errors.customerId}</span> : null}
        {info?.customer.onHold ? <div className="notice notice-warn" role="note"><strong>{info.customer.name} is on credit hold:</strong> {info.customer.holdReason}. No order is saved until an Owner or the Accounts head releases it.</div> : null}
        {info?.overdue ? <p className="small muted" aria-label="Overdue invoices">{info.overdue.invoices === 1 ? '1 invoice is' : `${info.overdue.invoices} invoices are`} overdue, {rupees(info.overdue.amount)}, up to {info.overdue.days} days late ({info.overdue.numbers.join(', ')}{info.overdue.invoices > info.overdue.numbers.length ? ' …' : ''}). The order can still be made.</p> : null}
        {info ? (
          <Fields>
            <FormField label="Plant" error={errors.siteId}><select name="siteId" value={h.siteId} onChange={(e) => setH({ ...h, ...forPlant(info.plants.find((p) => String(p.id) === e.target.value)) })}><option value="">Choose…</option>{info.plants.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}</select></FormField>
            {(['billAddressId', 'shipAddressId'] as const).map((k) => (
              <FormField key={k} label={k === 'billAddressId' ? 'Billing address' : 'Delivery address'} error={errors[k]}>
                <select name={k} value={h[k]} onChange={(e) => setH({ ...h, [k]: e.target.value })}><option value="">Choose…</option>{plant?.addresses.filter((a) => k === 'shipAddressId' || a.kind === 'billing').map((a) => (<option key={a.id} value={a.id}>{a.text}{a.kind === 'billing' && k === 'shipAddressId' ? ' (billing)' : ''}</option>))}</select>
              </FormField>
            ))}
          </Fields>
        ) : null}
        {plant ? <p className="small muted" aria-label="Credit of this plant">{plant.creditBasis === 'advance' ? 'Buys against advance.' : `Credit ${plant.creditDays ?? 0} days.`} {plant.noLimit ? 'No credit limit.' : plant.creditLimit ? `Limit ${rupees(plant.creditLimit)}, open orders so far ${rupees(plant.exposure)}.` : plant.creditBasis === 'credit' ? 'No credit limit set yet: it is set on the customer before the first order.' : ''}</p> : null}
      </Section>
      <Section title="Their order" aside="A PO number and date, or the name of the person who ordered by word">
        <Fields>
          {text('poNo', 'PO number')}
          {text('poDate', 'PO date', { type: 'date' })}
          {text('verbalBy', 'Or ordered by word by')}
          {text('orderDate', 'Order date', { type: 'date', required: true })}
          {text('deliveryDate', 'Delivery date', { type: 'date', hint: confirmed ? undefined : `Empty: 3 working days after it is confirmed (today that is ${date(choices.usualDelivery)}).` })}
          <FormField label="Salesperson" error={errors.salespersonId}><select name="salespersonId" value={h.salespersonId} onChange={(e) => setH({ ...h, salespersonId: e.target.value })}>{h.salespersonId ? null : <option value="">Choose…</option>}{choices.salespeople.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}</select></FormField>
        </Fields>
      </Section>
      <Section title="Lines" aside="Sizes in mm. Tab moves on; Enter on the last line adds another">
        {confirmed || from.quotationId ? null : <ReaderBox onRead={(r) => {
          if (r.lines.length) setSource('document');
          setLines((all) => withRead(all, r.lines.map(fromRead)).concat(r.lines.length || all.length ? [] : [emptyLine()]));
          if (r.party?.kind === 'customer' && !customer) void partyFromAddress(`?customer=${r.party.id}`).then((p) => choose(p.customer)).then(() => toast.success(`From ${r.party!.name}: found by the phone number or email.`)).catch((e) => setProblem(message(e)));
        }} />}
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <LineGrid label="Order lines" order lines={lines} setLines={setLines} shapes={shapes} choices={choices} preview={preview} errors={errors} />
        {preview ? <TotalsBox t={preview.totals} isExport={preview.isExport} /> : null}
      </Section>
      <Section title="Terms" aside="These are printed on the order confirmation">
        <Fields>
          <FormField label="Freight" error={errors.freightTerms}><select name="freightTerms" value={h.freightTerms} onChange={(e) => setH({ ...h, freightTerms: e.target.value })}><option value="">Choose…</option>{choices.freight.map((f) => (<option key={f.key} value={f.key}>{f.name}</option>))}</select></FormField>
          {text('advancePct', 'Advance %', { decimal: true, hint: 'Empty: no advance. With one, nothing goes out before it is received, unless an Owner lets it.' })}
          {text('paymentTerms', 'Payment')}
        </Fields>
        <FormField label="Other terms" error={errors.otherTerms} wide><textarea name="otherTerms" rows={2} value={h.otherTerms} onChange={(e) => setH({ ...h, otherTerms: e.target.value })} /></FormField>
        <FormField label="Internal note (never printed)" error={errors.internalNote} wide><textarea name="internalNote" rows={2} value={h.internalNote} onChange={(e) => setH({ ...h, internalNote: e.target.value })} /></FormField>
      </Section>
      <Section title="Rough-size allowance for this order (mm)" aside="Empty: the customer’s own, or the company’s"><Fields>{text('allowWidthMm', 'On the width', { decimal: true })}{text('allowLengthMm', 'On the length', { decimal: true })}{text('allowThickMm', 'On the thickness', { decimal: true })}</Fields></Section>
      {confirmed ? <FormField label="Why is the order amended?" required error={errors.reason} wide><input type="text" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} /></FormField> : null}
      <Problem message={problem} />
      <div className="row">
        {confirmed ? <button type="button" className="primary" onClick={() => void save(false)}>Save the amendment</button> : (
          <>
            <button type="button" className="primary" onClick={() => void save(true)}>Save and confirm (gives the number)</button>
            <button type="button" className="secondary" onClick={() => void save(false)}>Save as a draft</button>
          </>
        )}
        <button type="button" className="link-button" onClick={() => navigate(id ? `/sales-orders/${id}` : '/sales-orders')}>Cancel</button>
      </div>
    </section>
  );
}

/** A plant's usual addresses; a plant that buys against advance starts with the whole amount (S09). */
function forPlant(p: Plant | undefined): Partial<typeof noHead> {
  const usual = (kind: string) => p?.addresses.find((a) => a.kind === kind)?.id;
  return { siteId: p ? String(p.id) : '', billAddressId: String(usual('billing') ?? ''), shipAddressId: String(usual('delivery') ?? usual('billing') ?? ''), advancePct: p?.creditBasis === 'advance' ? '100' : '' };
}

// ---------- one order ----------

function OldVersion({ id, revision }: { id: number; revision: number }) {
  const [d, setD] = useState<{ title: string; lines: Line[]; totals: Totals; order: { deliveryDate: string | null } } | null>(null);
  useEffect(() => {
    api<NonNullable<typeof d>>('GET', `/sales-orders/${id}/revisions/${revision}`).then(setD).catch((e) => toast.error(message(e)));
  }, [id, revision]);
  if (!d) return <p className="muted">Loading…</p>;
  return <div className="revision-view" aria-label={d.title}><LinesTable lines={d.lines} /><p>{d.order.deliveryDate ? `Delivery ${date(d.order.deliveryDate)} · ` : ''}Total <strong>{rupees(d.totals.grandTotal)}</strong></p></div>;
}

/** N10: bars kept for a line, so that no other order takes them. */
function KeepBars({ id, lines, onDone }: { id: number; lines: Line[]; onDone: () => Promise<void> }) {
  const [line, setLine] = useState('');
  const [bars, setBars] = useState<{ id: number; barNumber: string; product: string; pieces: number; weightKg: string; lengthMm: string | null; rack: string | null; sameGrade: boolean; keptFor: string | null }[] | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const show = (n: string) => {
    setLine(n);
    setBars(null);
    setTicked(new Set());
    if (n) api<{ bars: NonNullable<typeof bars> }>('GET', `/sales-orders/${id}/bars?line=${n}`).then((r) => setBars(r.bars)).catch((e) => toast.error(message(e)));
  };
  return (
    <div>
      <label className="filter"><span className="small muted">Keep bars for</span>
        <select name="keepLine" value={line} onChange={(e) => show(e.target.value)}><option value="">Choose a line…</option>{lines.map((l) => (<option key={l.lineNo} value={l.lineNo}>Line {l.lineNo}: {l.grade} {l.roughSize ?? l.size}</option>))}</select>
      </label>
      {bars && bars.length === 0 ? <p className="muted">No bar of this grade is in stock.</p> : null}
      {bars?.length ? (
        <>
          <table className="list"><thead><tr><th></th><th>Bar</th><th>Product</th><th className="num">Length mm</th><th className="num">Kg</th><th>Rack</th></tr></thead>
            <tbody>{bars.map((b) => (
              <tr key={b.id} className={b.keptFor ? 'muted' : undefined}>
                <td><input type="checkbox" aria-label={`Keep bar ${b.barNumber}`} disabled={Boolean(b.keptFor)} checked={ticked.has(b.id)} onChange={() => setTicked((t) => { const n = new Set(t); if (!n.delete(b.id)) n.add(b.id); return n; })} /></td>
                <td><code>{b.barNumber}</code> {b.keptFor ? <Badge kind="info">Kept for {b.keptFor}</Badge> : null}</td><td>{b.product} {b.sameGrade ? null : <Badge kind="warn">Equivalent grade</Badge>}</td><td className="num">{b.lengthMm ?? '—'}</td><td className="num">{b.weightKg}</td><td>{b.rack ?? '—'}</td>
              </tr>
            ))}</tbody></table>
          <ActButton label={`Keep ${ticked.size} ${ticked.size === 1 ? 'bar' : 'bars'} for this line`} kind="primary" run={() => (ticked.size ? api('POST', `/sales-orders/${id}/keep`, { line: Number(line), pieceIds: [...ticked] }).then(async () => (show(''), await onDone())) : Promise.reject(new Error('Tick the bars to keep.')))} />
        </>
      ) : null}
    </div>
  );
}

export function SalesOrderViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<Detail | null>(null);
  const [old, setOld] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => api<Detail>('GET', `/sales-orders/${id}`).then(setData).catch((e) => setProblem(message(e))), [id]);
  useEffect(() => void load(), [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const { order: o, may, credit, advance } = data;
  const step = (path: string, label: string, placeholder: string, kind: 'secondary' | 'danger' | 'primary' = 'secondary') => <ReasonAction label={label} kind={kind} placeholder={placeholder} onConfirm={async (reason) => { await api('POST', `/sales-orders/${id}/${path}`, { reason }); await load(); }} />;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go('/sales-orders', 'Sales orders')}{o.quotationId ? <> · {go(`/quotations/${o.quotationId}`, `Quotation ${o.quotationNumber}`)}</> : null}{o.repeatOf ? <> · repeats {go(`/sales-orders/${o.repeatOf}`, o.repeatOfNumber ?? `order ${o.repeatOf}`)}</> : null}</div>
          <h2>{o.number ? <code>{o.title}</code> : 'Draft order'} — {data.party.name}</h2>
          <div><Badge kind={KIND[o.status]}>{o.statusLabel}</Badge> <span className="small muted">{o.salesperson} · {date(o.orderDate)}{o.deliveryDate ? ` · delivery ${date(o.deliveryDate)}` : ''} · {o.sourceLabel}</span></div>
          {o.confirmedAt ? <div className="small">Confirmed {when(o.confirmedAt)} by {o.confirmedBy}</div> : null}
          {o.statusReason && o.status !== 'confirmed' ? <div className="small">Why: {o.statusReason}</div> : null}
        </div>
        <div className="view-actions">
          <HowToButton slug="sales_order" />
          {may.confirm ? <ConfirmAction label="Confirm the order" title="Confirm this order?" description="It takes the next number of the year and is checked against the customer’s credit. After that it changes only by an amendment." confirmLabel="Yes, confirm it" onConfirm={() => api<{ number: string }>('POST', `/sales-orders/${id}/confirm`).then(async (r) => (toast.success(`Confirmed as ${r.number}.`), await load()))} /> : null}
          {may.edit || may.amend ? <button type="button" className="secondary" onClick={() => navigate(`/sales-orders/${id}/edit`)}>{may.edit ? 'Change' : 'Amend the order'}</button> : null}
          {may.print ? <a className="button-link" href={`/sales-orders/${id}/confirmation.pdf`}>Download the confirmation</a> : null}
          {may.repeat ? <button type="button" className="secondary" onClick={() => navigate(`/sales-orders/new?repeat=${id}`)}>Repeat this order</button> : null}
          {may.hold ? step('hold', 'Put on hold', 'Why does it wait?') : null}
          {may.release ? step('release', 'Release the hold', 'Why can it go on?', 'primary') : null}
          {may.close ? step('close', 'Close it short', 'Why is the rest not sent?') : null}
          {may.cancel ? step('cancel', 'Cancel the order', 'Why?', 'danger') : null}
        </div>
      </div>
      <Problem message={problem} />
      {data.problems.length ? <div className="notice notice-warn" role="note"><strong>Before it can be confirmed:</strong><ul>{data.problems.map((p) => (<li key={p}>{p}</li>))}</ul></div> : null}
      {data.confidentialWords.length ? <div className="notice notice-warn" role="note">Confidential words: <strong>{data.confidentialWords.join(', ')}</strong>. Take them out before the order is printed.</div> : null}
      {credit.problem && ['draft', 'held', 'confirmed'].includes(o.status) ? (
        <div className={`notice ${o.status === 'confirmed' ? '' : 'notice-warn'}`} role="note" aria-label="Credit">
          {credit.problem} {o.creditAskedBy && !o.creditApprovedBy ? <em>Asked by {o.creditAskedBy}, {when(o.creditAskedAt!)}.</em> : null}{' '}
          {may.askCredit ? <ActButton label="Ask for credit approval" kind="primary" run={() => api('POST', `/sales-orders/${id}/ask-credit`).then(load)} /> : null}
          {may.allowCredit ? step('allow-credit', 'Allow this order', 'Why may it go over the limit?', 'primary') : null}
        </div>
      ) : null}
      {o.creditApprovedBy ? <div className="notice" role="note">Over the limit, allowed up to {rupees(o.creditApprovedUpto)} by {o.creditApprovedBy}: {o.creditReason}</div> : null}
      {advance ? (
        <div className={`notice ${advance.waiting ? 'notice-warn' : ''}`} role="note" aria-label="Advance">
          Advance {o.advancePct} %: {rupees(advance.due)} due, {rupees(advance.received)} received. {o.advanceReleasedBy ? `${o.advanceReleasedBy} lets it go without the advance: ${o.advanceReleaseReason}` : advance.waiting ? 'Nothing goes out until it is received.' : ''}{' '}
          {may.releaseAdvance ? step('release-advance', 'Let it go without the advance', 'Why?') : null}
        </div>
      ) : null}
      <Card title="Lines" wide><LinesTable lines={data.lines} />{data.totals.grandTotal === null ? <p>Weight {data.totals.weightKg} kg</p> : <TotalsBox t={data.totals} isExport={o.isExport} />}</Card>
      {may.keep || data.kept.length ? (
        <Card title="Bars kept for this order" wide>
          {data.kept.length ? <ul>{data.kept.map((k) => (<li key={k.id}>Line {k.lineNo}: <code>{k.barNumber}</code> {k.product}{k.weightKg ? `, ${k.weightKg} kg` : ''} <span className="small muted">({k.keptBy}, {when(k.keptAt)})</span> {may.keep ? <ReasonAction label="Release" placeholder="Why is it released?" onConfirm={async (reason) => { await api('POST', `/sales-orders/${id}/free`, { reservationId: k.id, reason }); await load(); }} /> : null}</li>))}</ul> : <p className="muted">None yet.</p>}
          {may.keep ? <KeepBars id={id} lines={data.lines} onDone={load} /> : null}
        </Card>
      ) : null}
      {may.buy || data.purchases.length ? (
        <Card title="Bought for this order" wide>
          {data.purchases.length ? <ul>{data.purchases.map((p) => (<li key={p.id}>{may.buy || p.number ? go(`/purchase-orders/${p.id}`, p.number) : p.number} · {p.vendor}</li>))}</ul> : null}
          {may.buy ? <p>The Vendor RFQ has a chosen vendor for this order. <ActButton label="Make the draft purchase order" kind="primary" run={() => api<{ purchaseOrders: number[] }>('POST', `/sales-orders/${id}/buy`).then(async (r) => (toast.success(`${r.purchaseOrders.length} draft ${r.purchaseOrders.length === 1 ? 'purchase order' : 'purchase orders'} made. Check and submit ${r.purchaseOrders.length === 1 ? 'it' : 'them'} on Purchase orders.`), await load()))} /></p> : null}
        </Card>
      ) : null}
      <Card title="Customer and terms" wide>
        <Facts>
          <Fact label="Customer">{data.party.name} ({data.party.code}){data.party.plant ? `, ${data.party.plant}` : ''}</Fact>
          {data.party.gstin ? <Fact label="GSTIN">{data.party.gstin}</Fact> : null}
          <Fact label="Their order">{o.poNo ? `PO ${o.poNo}${o.poDate ? ` of ${date(o.poDate)}` : ''}` : o.verbalBy ? `By word, ${o.verbalBy}` : '—'}</Fact>
          {data.party.address ? <Fact label="Billing address">{data.party.address}</Fact> : null}
          {data.party.shipTo ? <Fact label="Delivery address">{data.party.shipTo}</Fact> : null}
          {o.freightLabel ? <Fact label="Freight">{o.freightLabel}</Fact> : null}
          {o.paymentTerms ? <Fact label="Payment">{o.paymentTerms}</Fact> : null}
          {o.otherTerms ? <Fact label="Other terms">{o.otherTerms}</Fact> : null}
          {o.internalNote ? <Fact label="Internal note (never printed)">{o.internalNote}</Fact> : null}
        </Facts>
      </Card>
      {data.revisions.length ? (
        <Card title="Earlier versions" wide>
          <ul>{data.revisions.map((r) => (<li key={r.revision}>{r.revision === 0 ? 'First version' : `R${r.revision}`} · {rupees(r.grandTotal)} · changed because: {r.reason} <span className="small muted">({r.by}, {when(r.at)})</span> <button type="button" className="link-button" onClick={() => setOld(old === r.revision ? null : r.revision)}>{old === r.revision ? 'Close' : 'Show'}</button>{old === r.revision ? <OldVersion id={id} revision={r.revision} /> : null}</li>))}</ul>
        </Card>
      ) : null}
      {may.history ? <Card title="History" wide><History endpoint={`/sales-orders/${id}/history`} /></Card> : null}
    </div>
  );
}
