// Phase 3c — the purchase bill (B01–B14, F01–F03, A01–A04). Entered from the vendor's GRNs (or as an expense bill),
// submitted, approved by a second person and numbered PV/26-27/0001 at posting. Amounts travel as text, never as
// numbers; the server and the database check every rule — the buttons only follow what the server says each person may do.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { ActButton, Badge, Fact, Facts, FormField, History, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Notice, Problem } from '../ui';

const STATUS_KIND: Record<string, 'plain' | 'ok' | 'warn' | 'off' | 'info'> = { draft: 'plain', submitted: 'info', posted: 'ok', cancelled: 'off' };
const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`)) : '—');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const link = (to: string, text: string) => (
  <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
    {text}
  </a>
);

interface BillRow {
  id: number;
  number: string | null;
  status: string;
  statusLabel: string;
  kind: string;
  vendor: string;
  invoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  grandTotal: string;
  balance: string | null;
  enteredBy: string;
}

export function BillsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        A purchase bill is the vendor’s invoice entered against its GRNs. It is submitted, approved by a second person and numbered PV/26-27/0001. Only posted bills are payable. <HowToButton slug="purchase-bill" />
      </p>
      <p className="small">
        {link('/transporter-bills', 'Transporter bills')} · {link('/debit-notes', 'Debit notes')}
      </p>
      <ListPage<BillRow>
        endpoint="/purchase-bills"
        dataKey="bills"
        noun={['bill', 'bills']}
        searchHint="Search by number, vendor or the vendor’s invoice number"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'submitted', label: 'Waiting for approval' }, { value: 'posted', label: 'Posted' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        columns={[
          { key: 'number', label: 'Our number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'vendor', label: 'Vendor', render: (r) => r.vendor },
          { key: 'invoice', label: 'Vendor’s invoice', render: (r) => `${r.invoiceNo} · ${day(r.invoiceDate)}` },
          { key: 'due', label: 'Due', as: 'line', render: (r) => day(r.dueDate) },
          { key: 'total', label: 'Total', as: 'num', render: (r) => rupees(r.grandTotal) },
          { key: 'balance', label: 'Still to pay', as: 'num', render: (r) => (r.balance === null ? '—' : rupees(r.balance)) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={STATUS_KIND[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/purchase-bills/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        defaultSort="number"
        actions={
          canCreate ? (
            <button type="button" className="primary" onClick={() => navigate('/purchase-bills/new')}>
              Enter a bill
            </button>
          ) : null
        }
      />
    </>
  );
}

interface Choices {
  vendors: { id: number; name: string; stateCode: string; creditDays: number }[];
  transporters: { id: number; name: string }[];
  charges: { id: number; name: string; addToLanded: boolean; itcBlocked: boolean }[];
  sacs: { id: number; code: string; description: string }[];
}
interface AvailableGrn {
  id: number;
  number: string;
  challanNo: string;
  kg: string | null;
  lines: { id: number; lineNo: number; product: string; unit: string; rateBasis: string | null; orderRate: string | null; receivedQty: string | null; vendorKg: string | null; actualKg: string | null }[];
}
interface LineForm {
  grnLineId: number | null;
  label: string;
  description: string;
  hsnId: string;
  quantity: string;
  weightKg: string;
  weightSource: 'vendor' | 'ours';
  weightReason: string;
  rate: string;
  orderRate: string | null;
  gstRateOverride: string;
}
interface ChargeForm {
  chargeId: string;
  amount: string;
  addToLanded: boolean;
}

export function BillFormScreen({ id }: { id?: number }) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const [kind, setKind] = useState<'material' | 'expense'>('material');
  const [vendorId, setVendorId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today());
  const [dueDate, setDueDate] = useState('');
  const [transporterId, setTransporterId] = useState('');
  const [lrNo, setLrNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [remarks, setRemarks] = useState('');
  const [grns, setGrns] = useState<AvailableGrn[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [lines, setLines] = useState<LineForm[]>([]);
  const [charges, setCharges] = useState<ChargeForm[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!id);

  useEffect(() => {
    api<Choices>('GET', '/purchase-bills/choices').then(setChoices).catch((e) => setProblem(message(e)));
  }, []);

  // A draft being changed: its own saved content (the GRNs it holds are loaded again below).
  useEffect(() => {
    let live = true;
    if (!id) return;
    api<BillDetail>('GET', `/purchase-bills/${id}`)
      .then((d) => {
        if (!live) return;
        const b = d.bill;
        setKind(b.kind as 'material' | 'expense');
        setVendorId(String(b.vendorId));
        setInvoiceNo(b.invoiceNo);
        setInvoiceDate(b.invoiceDate);
        setDueDate(b.dueDate);
        setTransporterId(b.transporterId ? String(b.transporterId) : '');
        setLrNo(b.lrNo ?? '');
        setVehicleNo(b.vehicleNo ?? '');
        setRemarks(b.remarks ?? '');
        setPicked(d.grns.map((g) => g.id));
        setLines(d.lines.map((l) => ({ grnLineId: l.grnLineId, label: l.description, description: l.description, hsnId: String(l.hsnId), quantity: l.quantity, weightKg: l.weightKg ?? '', weightSource: l.weightSource as 'vendor' | 'ours', weightReason: l.weightReason ?? '', rate: l.rate, orderRate: l.orderRate, gstRateOverride: l.gstRateOverride ?? '' })));
        setCharges(d.charges.map((c) => ({ chargeId: String(c.chargeId), amount: c.amount, addToLanded: c.addToLanded })));
        setLoaded(true);
      })
      .catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [id]);

  // The GRNs of the chosen vendor that no other bill holds (B02); the ones this draft holds stay on it.
  useEffect(() => {
    if (!vendorId || kind !== 'material') return setGrns([]);
    api<{ grns: AvailableGrn[] }>('GET', `/purchase-bills/available-grns?vendorId=${vendorId}`)
      .then((r) => setGrns(r.grns))
      .catch(() => setGrns([]));
  }, [vendorId, kind]);

  function chooseVendor(v: string) {
    setVendorId(v);
    setPicked([]);
    setLines([]);
    const vendor = choices?.vendors.find((x) => String(x.id) === v);
    if (vendor && !dueDate) setDueDate(plusDays(invoiceDate, vendor.creditDays));
  }
  function toggleGrn(g: AvailableGrn) {
    if (picked.includes(g.id)) {
      setPicked(picked.filter((x) => x !== g.id));
      setLines(lines.filter((l) => !g.lines.some((gl) => gl.id === l.grnLineId)));
      return;
    }
    setPicked([...picked, g.id]);
    setLines([
      ...lines,
      ...g.lines.map((gl) => ({ grnLineId: gl.id, label: `${g.number} · ${gl.product}`, description: gl.product, hsnId: '', quantity: '', weightKg: gl.vendorKg ?? '', weightSource: 'vendor' as const, weightReason: '', rate: gl.orderRate ?? '', orderRate: gl.orderRate, gstRateOverride: '' })),
    ]);
  }
  const setLine = (i: number, patch: Partial<LineForm>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save(thenSubmit: boolean) {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const body = {
        kind, vendorId: vendorId ? Number(vendorId) : null, vendorInvoiceNo: invoiceNo, invoiceDate, dueDate, transporterId: transporterId ? Number(transporterId) : null, lrNo, vehicleNo, remarks,
        grnIds: picked,
        lines: lines.map((l) => ({ grnLineId: l.grnLineId, description: l.description, hsnId: l.hsnId ? Number(l.hsnId) : null, quantity: l.quantity, weightKg: l.weightKg, weightSource: l.weightSource, weightReason: l.weightReason, rate: l.rate, gstRateOverride: l.gstRateOverride, unit: kind === 'expense' ? 'nos' : null })),
        charges: charges.map((c) => ({ chargeId: Number(c.chargeId), amount: c.amount, addToLanded: c.addToLanded })),
      };
      const billId = id ? (await api('PUT', `/purchase-bills/${id}`, body), id) : (await api<{ id: number }>('POST', '/purchase-bills', body)).id;
      if (thenSubmit) await api('POST', `/purchase-bills/${billId}/submit`, {});
      navigate(`/purchase-bills/${billId}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded || !choices) return <Problem message={problem ?? 'Loading…'} />;
  const vendorGrns = [...grns, ...picked.filter((p) => !grns.some((g) => g.id === p)).map((p) => ({ id: p, number: `GRN held by this draft`, challanNo: '', kg: null, lines: [] as AvailableGrn['lines'] }))];
  return (
    <section className="card card-wide">
      <p>
        <HowToButton slug="purchase-bill" />
      </p>
      <Section title="The vendor’s invoice" aside="Every field here is on the vendor’s invoice">
        <FormField label="Kind of bill" error={errors.kind} hint="Material bills are made from GRNs; repairs, rent and other services are expense bills.">
          <select name="kind" value={kind} disabled={!!id} onChange={(e) => (setKind(e.target.value as 'material' | 'expense'), setLines([]), setPicked([]))}>
            <option value="material">Material bill (from GRNs)</option>
            <option value="expense">Expense bill (service, repair, rent)</option>
          </select>
        </FormField>
        <FormField label="Vendor" required error={errors.vendorId}>
          <select name="vendorId" value={vendorId} onChange={(e) => chooseVendor(e.target.value)}>
            <option value="">Choose…</option>
            {choices.vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Vendor’s invoice number" required error={errors.vendorInvoiceNo}>
          <input type="text" name="vendorInvoiceNo" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
        </FormField>
        <FormField label="Invoice date" required error={errors.invoiceDate}>
          <input type="date" name="invoiceDate" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </FormField>
        <FormField label="Due date" required error={errors.dueDate} hint="Compulsory: it feeds payables and the MSME alert.">
          <input type="date" name="dueDate" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </FormField>
        <FormField label="Transporter" error={errors.transporterId}>
          <select name="transporterId" value={transporterId} onChange={(e) => setTransporterId(e.target.value)}>
            <option value="">None</option>
            {choices.transporters.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="LR number" error={errors.lrNo}>
          <input type="text" name="lrNo" value={lrNo} onChange={(e) => setLrNo(e.target.value)} />
        </FormField>
        <FormField label="Vehicle number" error={errors.vehicleNo}>
          <input type="text" name="vehicleNo" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
        </FormField>
        <FormField label="Remarks" error={errors.remarks}>
          <input type="text" name="remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </FormField>
      </Section>

      {kind === 'material' ? (
        <Section title="GRNs on this bill" aside="One GRN is one vendor challan; a bill can cover several GRNs, and a GRN is never split across two bills">
          {errors.grnIds ? <p className="field-error">{errors.grnIds}</p> : null}
          {vendorId && vendorGrns.length === 0 ? <p className="muted">This vendor has no posted GRN waiting to be billed.</p> : null}
          {vendorGrns.map((g) => (
            <label key={g.id} className="row">
              <input type="checkbox" checked={picked.includes(g.id)} onChange={() => toggleGrn(g)} /> <code>{g.number}</code> {g.challanNo ? `· challan ${g.challanNo}` : ''} {g.kg ? `· ${g.kg} kg` : ''}
            </label>
          ))}
        </Section>
      ) : null}

      <Section title="Lines" aside={kind === 'material' ? 'The rate basis and the order’s rate come from the GRN. A kg-priced line needs the vendor’s billed kg' : 'Say what the bill is for and its SAC'}>
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <table className="lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>{kind === 'material' ? 'GRN line' : 'What for'}</th>
              {kind === 'material' ? <th>Vendor’s billed kg</th> : <th>SAC</th>}
              {kind === 'expense' ? <th>Quantity</th> : null}
              <th>Rate</th>
              {kind === 'material' ? <th>Order rate</th> : null}
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const err = (k: string) => errors[`lines.${i}.${k}`];
              return (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    {kind === 'material' ? l.label : <input type="text" name={`lines.${i}.description`} aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />}
                    {err('description') ? <div className="field-error">{err('description')}</div> : null}
                  </td>
                  {kind === 'material' ? (
                    <td>
                      <input type="text" name={`lines.${i}.weightKg`} aria-label={`Line ${i + 1} billed kg`} inputMode="decimal" value={l.weightKg} onChange={(e) => setLine(i, { weightKg: e.target.value })} size={10} />
                      <label className="small">
                        <input type="checkbox" checked={l.weightSource === 'ours'} onChange={(e) => setLine(i, { weightSource: e.target.checked ? 'ours' : 'vendor' })} /> use our weight
                      </label>
                      {l.weightSource === 'ours' ? <input type="text" name={`lines.${i}.weightReason`} aria-label={`Line ${i + 1} why our weight`} placeholder="Why?" value={l.weightReason} onChange={(e) => setLine(i, { weightReason: e.target.value })} /> : null}
                      {err('weightKg') ?? err('weightReason') ? <div className="field-error">{err('weightKg') ?? err('weightReason')}</div> : null}
                    </td>
                  ) : (
                    <>
                      <td>
                        <select name={`lines.${i}.hsnId`} aria-label={`Line ${i + 1} SAC`} value={l.hsnId} onChange={(e) => setLine(i, { hsnId: e.target.value })}>
                          <option value="">Choose…</option>
                          {choices.sacs.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.code} {s.description}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input type="text" name={`lines.${i}.quantity`} aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} size={6} />
                      </td>
                    </>
                  )}
                  <td>
                    <input type="text" name={`lines.${i}.rate`} aria-label={`Line ${i + 1} rate`} inputMode="decimal" value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} size={9} />
                    {err('rate') ? <div className="field-error">{err('rate')}</div> : null}
                  </td>
                  {kind === 'material' ? <td>{l.orderRate ? rupees(l.orderRate) : '—'}{l.orderRate && l.rate && Number(l.rate) > Number(l.orderRate) ? <Badge kind="warn">above the order</Badge> : null}</td> : null}
                  <td>
                    {kind === 'expense' ? (
                      <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {kind === 'expense' ? (
          <button type="button" className="secondary" onClick={() => setLines([...lines, { grnLineId: null, label: '', description: '', hsnId: '', quantity: '1', weightKg: '', weightSource: 'vendor', weightReason: '', rate: '', orderRate: null, gstRateOverride: '' }])}>
            Add a line
          </button>
        ) : null}
      </Section>

      <Section title="Charges on the bill" aside="Each charge is added to the stock cost or booked as an expense, exactly as ticked">
        {charges.map((c, i) => {
          const chosen = choices.charges.find((x) => String(x.id) === c.chargeId);
          return (
            <div key={i} className="row">
              <select name={`charges.${i}.chargeId`} aria-label={`Charge ${i + 1}`} value={c.chargeId} onChange={(e) => setCharges(charges.map((x, j) => (j === i ? { ...x, chargeId: e.target.value, addToLanded: kind === 'material' && !!choices.charges.find((y) => String(y.id) === e.target.value)?.addToLanded } : x)))}>
                <option value="">Choose…</option>
                {choices.charges.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <input type="text" name={`charges.${i}.amount`} aria-label={`Charge ${i + 1} amount`} inputMode="decimal" value={c.amount} onChange={(e) => setCharges(charges.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} size={9} />
              <label className="small">
                <input type="checkbox" disabled={kind !== 'material' || !!chosen?.itcBlocked} checked={c.addToLanded} onChange={(e) => setCharges(charges.map((x, j) => (j === i ? { ...x, addToLanded: e.target.checked } : x)))} /> add to stock cost
              </label>
              {chosen?.itcBlocked ? <Badge kind="warn">GST not claimable: make this an expense bill</Badge> : null}
              <button type="button" className="link-button" onClick={() => setCharges(charges.filter((_, j) => j !== i))}>
                Remove
              </button>
              {errors[`charges.${i}.amount`] ? <div className="field-error">{errors[`charges.${i}.amount`]}</div> : null}
            </div>
          );
        })}
        <button type="button" className="secondary" onClick={() => setCharges([...charges, { chargeId: '', amount: '', addToLanded: false }])}>
          Add a charge
        </button>
      </Section>

      <Problem message={problem && Object.keys(errors).length ? 'Some details need correcting. They are marked next to each field.' : problem} />
      <div className="row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void save(false)}>
          Save draft
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => void save(true)}>
          Save and submit for approval
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/purchase-bills/${id}` : '/purchase-bills')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

interface BillDetail {
  bill: {
    id: number; number: string | null; status: string; statusLabel: string; kind: string; vendorId: number; vendor: string; vendorGstin: string | null; invoiceNo: string; invoiceDate: string; dueDate: string; billDate: string;
    supplyState: string; interState: boolean; gstOverrideReason: string | null; transporterId: number | null; transporter: string | null; lrNo: string | null; vehicleNo: string | null; remarks: string | null;
    returnNote: string | null; statusReason: string | null; enteredBy: string; submittedBy: string | null; postedBy: string | null; balance: string | null; problems: string[];
  };
  grns: { id: number; number: string; challanNo: string }[];
  lines: { id: number; lineNo: number; grnLineId: number | null; grn: string | null; description: string; hsnId: number; unit: string; quantity: string; weightKg: string | null; weightSource: string; weightReason: string | null; rateBasis: string; rate: string; orderRate: string | null; aboveOrder: boolean; rateAccepted: boolean; gstRate: string | null; gstRateOverride: string | null; amount: string | null; cgst: string | null; sgst: string | null; igst: string | null; acceptedKg: string | null; landedCharges: string | null; landedFreight: string | null; landedTotal: string | null; landedPerKg: string | null }[];
  charges: { id: number; chargeId: number; name: string; amount: string; addToLanded: boolean; itcBlocked: boolean; gstRate: string | null }[];
  totals: { taxable: string; cgst: string; sgst: string; igst: string; roundOff: string; grandTotal: string; complete: boolean };
  amendments: { id: number; status: string; reason: string; newInvoiceNo: string | null; newInvoiceDate: string | null; newLrNo: string | null; newVehicleNo: string | null; newRemarks: string | null; requestedBy: string; decidedBy: string | null; decisionNote: string | null }[];
  may: { edit: boolean; submit: boolean; return: boolean; post: boolean; cancel: boolean; amend: boolean; decide: boolean; release: boolean };
}

/** JW10: the jobs received from this vendor that the bill is for, and what they come to at the agreed rate. */
function JobWorkMatch({ id, taxable }: { id: number; taxable: string }) {
  const [d, setD] = useState<{ lines: { id: number; order: string; challan: string; piece: string; backKg: string; jobCost: string | null; receivedOn: string; matched: boolean }[]; expected: string | null; may: { match: boolean } } | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const load = useCallback(() => api<NonNullable<typeof d>>('GET', `/purchase-bills/${id}/job-work`).then((r) => (setD(r), setTicked(r.lines.filter((l) => l.matched).map((l) => l.id)))), [id]);
  useEffect(() => {
    void load().catch(() => setD(null));
  }, [load]);
  if (!d || (!d.lines.length && !d.expected)) return null;
  return (
    <Card title="Job work on this bill" wide>
      <table className="list">
        <thead><tr><th /><th>Job-work order</th><th>Challan</th><th>Piece</th><th>Received</th><th className="num">Kg back</th><th className="num">At the agreed rate</th></tr></thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id}>
              <td><input type="checkbox" aria-label={`Bill piece ${l.piece}`} disabled={!d.may.match} checked={ticked.includes(l.id)} onChange={(e) => setTicked(e.target.checked ? [...ticked, l.id] : ticked.filter((x) => x !== l.id))} /></td>
              <td>{l.order}</td><td>{l.challan}</td><td><code>{l.piece}</code></td><td>{l.receivedOn}</td><td className="num">{l.backKg}</td><td className="num">{l.jobCost ? rupees(l.jobCost) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">
        Jobs ticked come to {d.expected ? rupees(d.expected) : '—'} at the agreed rate; this bill is {rupees(taxable)} before GST.
        {d.expected && d.expected !== taxable ? <> <Badge kind="warn">Different</Badge> The Owner is told when it is posted.</> : null}
      </p>
      {d.may.match ? <ActButton label="Save the jobs ticked" run={() => api('PUT', `/purchase-bills/${id}/job-work`, { lineIds: ticked }).then(load)} /> : null}
    </Card>
  );
}

export function BillViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<BillDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [acceptHigher, setAcceptHigher] = useState(false);
  const [fix, setFix] = useState({ invoiceNo: '', lrNo: '', vehicleNo: '', reason: '' });
  const [showFix, setShowFix] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/purchase-bills/${id}`));
      setVersion((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const b = data.bill;
  const t = data.totals;
  const done = (text: string) => async () => (toast.success(text), await load());
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{link('/purchase-bills', 'Purchase bills')}</div>
          <h2>{b.number ? <code>{b.number}</code> : 'Draft bill'}</h2>
          <div>
            <Badge kind={STATUS_KIND[b.status] ?? 'plain'}>{b.statusLabel}</Badge> <span className="small muted">Entered by {b.enteredBy}{b.submittedBy ? `, submitted by ${b.submittedBy}` : ''}{b.postedBy ? `, approved by ${b.postedBy}` : ''}</span>
          </div>
          {b.returnNote ? <div className="small">Sent back: {b.returnNote}</div> : null}
          {b.statusReason ? <div className="small">Reason: {b.statusReason}</div> : null}
        </div>
        <div className="view-actions">
          <HowToButton slug="purchase-bill" />
          {data.may.edit ? (
            <button type="button" className="secondary" onClick={() => navigate(`/purchase-bills/${id}/edit`)}>
              Change
            </button>
          ) : null}
          {data.may.submit ? <ActButton label="Submit for approval" kind="primary" run={() => api('POST', `/purchase-bills/${id}/submit`, {}).then(done('Submitted. A second person approves it.'))} /> : null}
          {data.may.post ? (
            <>
              {data.lines.some((l) => l.aboveOrder) ? (
                <label className="small">
                  <input type="checkbox" checked={acceptHigher} onChange={(e) => setAcceptHigher(e.target.checked)} /> I accept the rates above the order
                </label>
              ) : null}
              <ConfirmAction
                label="Approve and post"
                title="Post this bill?"
                description={`It gets its number and becomes payable${data.lines.some((l) => l.aboveOrder) && acceptHigher ? ', with the higher rates accepted' : ''}. A posted bill is never edited: corrections are an amendment or a debit note.`}
                confirmLabel="Yes, post the bill"
                onConfirm={() => api<{ number: string }>('POST', `/purchase-bills/${id}/post`, { acceptHigherRates: acceptHigher }).then((x) => (toast.success(`Posted as ${x.number}. It is now payable.`), load()))}
              />
            </>
          ) : null}
          {data.may.return ? <ReasonAction label="Return for correction" placeholder="What has to be corrected?" onConfirm={(reason) => api('POST', `/purchase-bills/${id}/return`, { reason }).then(done('Sent back to the maker.'))} /> : null}
          {data.may.release ? <ReasonAction label="Release its GRNs" placeholder="Why are the GRNs freed?" onConfirm={(reason) => api('POST', `/purchase-bills/${id}/release-grns`, { reason }).then(done('The GRNs are free for another bill.'))} /> : null}
          {data.may.cancel ? <ReasonAction label="Cancel the draft" confirmLabel="Cancel the draft" kind="danger" placeholder="Why is it not needed?" onConfirm={(reason) => api('POST', `/purchase-bills/${id}/cancel`, { reason }).then(done('Cancelled. It stays in the history.'))} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      {b.status === 'draft' && b.problems.length > 0 ? <Notice>Before it can be submitted: {b.problems.join(' ')}</Notice> : null}

      <Card title="The invoice" wide>
        <Facts>
          <Fact label="Vendor">{b.vendor}{b.vendorGstin ? ` · ${b.vendorGstin}` : ''}</Fact>
          <Fact label="Vendor’s invoice">{b.invoiceNo} · {day(b.invoiceDate)}</Fact>
          <Fact label="Due">{day(b.dueDate)}</Fact>
          <Fact label="GST">{b.interState ? 'IGST (another state)' : 'CGST + SGST'} · supplier state {b.supplyState}{b.gstOverrideReason ? ` · Owner’s override: ${b.gstOverrideReason}` : ''}</Fact>
          <Fact label="Transport">{[b.transporter, b.lrNo ? `LR ${b.lrNo}` : null, b.vehicleNo].filter(Boolean).join(' · ') || '—'}</Fact>
          <Fact label="GRNs">{data.grns.length ? data.grns.map((g) => g.number).join(', ') : '—'}</Fact>
          {b.remarks ? <Fact label="Remarks">{b.remarks}</Fact> : null}
          {b.balance !== null ? <Fact label="Still to pay">{rupees(b.balance)}</Fact> : null}
        </Facts>
      </Card>

      <Card title="Lines" wide>
        <table className="list lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Item</th>
              <th>Billed</th>
              <th>Rate</th>
              <th>Amount</th>
              <th>GST</th>
              {b.kind === 'material' ? <th>Landed cost</th> : null}
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>{l.description}{l.grn ? <div className="small muted">{l.grn}</div> : null}</td>
                <td>{l.weightKg ? `${l.weightKg} kg` : `${l.quantity} ${l.unit}`}{l.weightSource === 'ours' ? <div className="small muted">our weight: {l.weightReason}</div> : null}</td>
                <td>
                  {rupees(l.rate)}
                  {l.orderRate ? <div className="small muted">order {rupees(l.orderRate)}</div> : null}
                  {l.aboveOrder ? <Badge kind={l.rateAccepted ? 'ok' : 'warn'}>{l.rateAccepted ? 'higher rate accepted' : 'above the order'}</Badge> : null}
                </td>
                <td>{l.amount === null ? '—' : rupees(l.amount)}</td>
                <td>{l.gstRate ? `${l.gstRate}%` : <Badge kind="warn">no rate</Badge>}</td>
                {b.kind === 'material' ? (
                  <td>
                    {l.landedPerKg ? `${rupees(l.landedPerKg)}/kg` : '—'}
                    <div className="small muted">{l.acceptedKg} kg accepted · charges {rupees(l.landedCharges)} · freight {rupees(l.landedFreight)}</div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
        {data.charges.length ? (
          <ul className="small">
            {data.charges.map((c) => (
              <li key={c.id}>
                {c.name}: {rupees(c.amount)} — {c.addToLanded ? 'added to the stock cost' : 'booked as an expense'}
              </li>
            ))}
          </ul>
        ) : null}
        <p>
          Taxable {rupees(t.taxable)} · {b.interState ? `IGST ${rupees(t.igst)}` : `CGST ${rupees(t.cgst)} + SGST ${rupees(t.sgst)}`} · round-off {t.roundOff} · <strong>Total {rupees(t.grandTotal)}</strong>
        </p>
      </Card>

      {b.kind === 'expense' ? <JobWorkMatch id={id} taxable={t.taxable} /> : null}

      {b.status === 'posted' ? (
        <Card title="Corrections after posting" wide>
          <p className="small muted">Only the transporter, LR, vehicle, invoice number and date, and remarks can be corrected; one person asks and another approves. Any other change is a debit note.</p>
          {data.amendments.map((a) => (
            <div key={a.id} className="row">
              <Badge kind={a.status === 'approved' ? 'ok' : a.status === 'refused' ? 'off' : 'info'}>{a.status}</Badge> {a.reason} — {[a.newInvoiceNo && `invoice no. ${a.newInvoiceNo}`, a.newLrNo && `LR ${a.newLrNo}`, a.newVehicleNo && `vehicle ${a.newVehicleNo}`, a.newRemarks && `remarks`].filter(Boolean).join(', ')} (asked by {a.requestedBy}
              {a.decidedBy ? `, decided by ${a.decidedBy}` : ''})
              {a.status === 'requested' && data.may.decide ? (
                <>
                  <ActButton label="Approve" kind="primary" run={() => api('POST', `/purchase-bill-amendments/${a.id}/decide`, { approve: true }).then(load)} />
                  <ReasonAction label="Refuse" placeholder="Why?" onConfirm={(note) => api('POST', `/purchase-bill-amendments/${a.id}/decide`, { approve: false, note }).then(load)} />
                </>
              ) : null}
            </div>
          ))}
          {data.may.amend ? (
            showFix ? (
              <div>
                <FormField label="Invoice number"><input type="text" name="fixInvoiceNo" value={fix.invoiceNo} onChange={(e) => setFix({ ...fix, invoiceNo: e.target.value })} /></FormField>
                <FormField label="LR number"><input type="text" name="fixLrNo" value={fix.lrNo} onChange={(e) => setFix({ ...fix, lrNo: e.target.value })} /></FormField>
                <FormField label="Vehicle number"><input type="text" name="fixVehicleNo" value={fix.vehicleNo} onChange={(e) => setFix({ ...fix, vehicleNo: e.target.value })} /></FormField>
                <FormField label="Why" required><input type="text" name="fixReason" value={fix.reason} onChange={(e) => setFix({ ...fix, reason: e.target.value })} /></FormField>
                <ActButton label="Ask for the correction" kind="primary" run={() => api('POST', `/purchase-bills/${id}/amendments`, { ...fix }).then(async () => (setShowFix(false), setFix({ invoiceNo: '', lrNo: '', vehicleNo: '', reason: '' }), await load()))} />
              </div>
            ) : (
              <button type="button" className="secondary" onClick={() => setShowFix(true)}>
                Ask for a correction
              </button>
            )
          ) : null}
          <p className="small">
            {link(`/debit-notes/new?bill=${id}`, 'Raise a debit note against this bill')}
          </p>
        </Card>
      ) : null}
      <Card title="History" wide>
        <History key={version} endpoint={`/purchase-bills/${id}/history`} />
      </Card>
    </div>
  );
}
