// Phase 3c — purchase debit notes (D01–D04): from a posted bill (rate difference, short weight) or from the rejected
// bars of a return challan; freight and other charges can be added (D02). Posted by a second person; each one lowers its
// bill's balance. Amounts travel as text.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { Badge, Fact, Facts, FormField, History, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';

interface Row {
  id: number;
  number: string | null;
  status: string;
  statusLabel: string;
  kindLabel: string;
  vendor: string;
  bill: string | null;
  returnChallan: string | null;
  reason: string;
  date: string;
  grandTotal: string;
}
const KIND_KIND: Record<string, 'plain' | 'ok' | 'off'> = { draft: 'plain', posted: 'ok', cancelled: 'off' };

export function DebitNotesScreen({ canCreate }: { canCreate: boolean }) {
  const [pending, setPending] = useState<{ returnId: number; number: string; vendor: string; vendorId: number; weightKg: string }[]>([]);
  useEffect(() => {
    api<{ returns: typeof pending }>('GET', '/debit-notes/pending-returns').then((r) => setPending(r.returns)).catch(() => setPending([]));
  }, []);
  return (
    <>
      <p className="muted">
        A debit note recovers money from a vendor: for bars sent back, a rate difference or a short weight. It is raised from a posted bill, posted by a second person, and lowers that bill’s balance. <HowToButton slug="debit-note" />
      </p>
      {pending.length ? (
        <Card title="Return challans waiting for their debit note" wide>
          <ul>
            {pending.map((p) => (
              <li key={p.returnId}>
                <code>{p.number}</code> · {p.vendor} · {p.weightKg} kg{' '}
                {canCreate ? (
                  <button type="button" className="secondary" onClick={() => navigate(`/debit-notes/new?return=${p.returnId}&vendor=${p.vendorId}`)}>
                    Raise the debit note
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <ListPage<Row>
        endpoint="/debit-notes"
        dataKey="notes"
        noun={['debit note', 'debit notes']}
        searchHint="Search by number, vendor or reason"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'posted', label: 'Posted' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'vendor', label: 'Vendor', render: (r) => r.vendor },
          { key: 'kind', label: 'For', render: (r) => r.kindLabel },
          { key: 'source', label: 'Against', render: (r) => r.bill ?? r.returnChallan ?? '—' },
          { key: 'total', label: 'Total', as: 'num', render: (r) => rupees(r.grandTotal) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={KIND_KIND[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/debit-notes/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/debit-notes/new')}>Raise a debit note</button> : null}
      />
    </>
  );
}

interface LineForm {
  lineKind: 'material' | 'charge';
  billLineId: number | null;
  description: string;
  hsnId: string;
  weightKg: string;
  rate: string;
}

export function DebitNoteFormScreen({ id }: { id?: number }) {
  const params = new URLSearchParams(window.location.search);
  const [kind, setKind] = useState('rate_difference');
  const [vendorId, setVendorId] = useState(params.get('vendor') ?? '');
  const [billId, setBillId] = useState(params.get('bill') ?? '');
  const [returnId] = useState(params.get('return') ?? '');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineForm[]>([]);
  const [billLines, setBillLines] = useState<{ id: number; lineNo: number; description: string; weightKg: string | null; rate: string }[]>([]);
  const [sacs, setSacs] = useState<{ id: number; code: string; description: string }[]>([]);
  const [vendors, setVendors] = useState<{ id: number; name: string }[]>([]);
  const [postedBills, setPostedBills] = useState<{ id: number; vendorId: number; number: string; invoiceNo: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!id);
  useEffect(() => {
    api<{ sacs: typeof sacs; vendors: typeof vendors }>('GET', '/purchase-bills/choices').then((c) => (setSacs(c.sacs), setVendors(c.vendors)));
    api<{ bills: typeof postedBills }>('GET', '/purchase-bills?status=posted&pageSize=200').then((r) => setPostedBills(r.bills)).catch(() => setPostedBills([]));
    if (returnId) setKind('return');
  }, [returnId]);
  useEffect(() => {
    if (!billId) return setBillLines([]);
    api<{ bill: { vendorId: number }; lines: typeof billLines }>('GET', `/purchase-bills/${billId}`).then((d) => (setBillLines(d.lines), setVendorId(String(d.bill.vendorId)))).catch(() => setBillLines([]));
  }, [billId]);
  useEffect(() => {
    let live = true;
    if (!id) return;
    api<{ note: { kind: string; vendorId: number; billId: number | null; reason: string }; lines: { lineKind: 'material' | 'charge'; billLineId: number | null; description: string; hsnId: number; weightKg: string | null; rate: string }[] }>('GET', `/debit-notes/${id}`)
      .then((d) => {
        if (!live) return;
        setKind(d.note.kind);
        setVendorId(String(d.note.vendorId));
        setBillId(d.note.billId ? String(d.note.billId) : '');
        setReason(d.note.reason);
        setLines(d.lines.map((l) => ({ lineKind: l.lineKind, billLineId: l.billLineId, description: l.description, hsnId: String(l.hsnId), weightKg: l.weightKg ?? '', rate: l.rate })));
        setLoaded(true);
      })
      .catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [id]);
  const setLine = (i: number, p: Partial<LineForm>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  async function save() {
    setProblem(null);
    setErrors({});
    try {
      const body = { kind, vendorId: Number(vendorId) || null, billId: billId ? Number(billId) : null, vendorReturnId: returnId ? Number(returnId) : null, reason, lines: lines.map((l) => ({ ...l, hsnId: l.hsnId ? Number(l.hsnId) : null })) };
      const noteId = id ? (await api('PUT', `/debit-notes/${id}`, body), id) : (await api<{ id: number }>('POST', '/debit-notes', body)).id;
      navigate(`/debit-notes/${noteId}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  if (!loaded) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <section className="card card-wide">
      <p><HowToButton slug="debit-note" /></p>
      <Section title="What the debit note is for">
        <FormField label="Kind" required error={errors.kind}>
          <select name="kind" value={kind} disabled={!!returnId || !!id} onChange={(e) => setKind(e.target.value)}>
            <option value="return">Material returned (rejected bars sent back)</option>
            <option value="rate_difference">Rate difference</option>
            <option value="short_weight">Short weight</option>
          </select>
        </FormField>
        {returnId ? <p className="small">Raised from return challan no. {returnId}: choose the vendor’s posted bill the bars were billed on, so the rate and GST come from it.</p> : null}
        <FormField label="Vendor" required error={errors.vendorId}>
          <select name="vendorId" value={vendorId} disabled={!!id || !!params.get('bill') || !!params.get('vendor')} onChange={(e) => (setVendorId(e.target.value), setBillId(''))}>
            <option value="">Choose…</option>
            {vendors.map((v) => (<option key={v.id} value={v.id}>{v.name}</option>))}
          </select>
        </FormField>
        <FormField label="Posted bill" error={errors.billId} hint="The debit note takes its lines, rates and GST from this bill.">
          <select name="billId" value={billId} disabled={!!id || !!params.get('bill')} onChange={(e) => setBillId(e.target.value)}>
            <option value="">Choose…</option>
            {postedBills.filter((b) => String(b.vendorId) === vendorId).map((b) => (<option key={b.id} value={b.id}>{b.number} · vendor’s invoice {b.invoiceNo}</option>))}
          </select>
        </FormField>
        <FormField label="Reason" required error={errors.reason}><input type="text" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} /></FormField>
      </Section>
      <Section title="Lines" aside="Material lines follow a line of the bill (its rate basis and GST); charges such as freight use a SAC">
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        {lines.map((l, i) => (
          <div key={i} className="row">
            {l.lineKind === 'material' ? (
              <>
                <select name={`lines.${i}.billLineId`} aria-label={`Line ${i + 1} bill line`} value={l.billLineId ?? ''} onChange={(e) => setLine(i, { billLineId: e.target.value ? Number(e.target.value) : null, description: billLines.find((b) => String(b.id) === e.target.value)?.description ?? l.description })}>
                  <option value="">Choose a line of the bill…</option>
                  {billLines.map((b) => (<option key={b.id} value={b.id}>{b.lineNo}. {b.description}</option>))}
                </select>
                <input type="text" name={`lines.${i}.weightKg`} aria-label={`Line ${i + 1} kg`} placeholder="kg" inputMode="decimal" value={l.weightKg} onChange={(e) => setLine(i, { weightKg: e.target.value })} size={9} />
              </>
            ) : (
              <>
                <input type="text" name={`lines.${i}.description`} aria-label={`Line ${i + 1} description`} placeholder="Freight on the returned bar" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                <select name={`lines.${i}.hsnId`} aria-label={`Line ${i + 1} SAC`} value={l.hsnId} onChange={(e) => setLine(i, { hsnId: e.target.value })}>
                  <option value="">SAC…</option>
                  {sacs.map((s) => (<option key={s.id} value={s.id}>{s.code} {s.description}</option>))}
                </select>
              </>
            )}
            <input type="text" name={`lines.${i}.rate`} aria-label={`Line ${i + 1} ${l.lineKind === 'charge' ? 'amount' : 'rate'}`} placeholder={l.lineKind === 'charge' ? 'amount' : 'rate'} inputMode="decimal" value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} size={9} />
            <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>
            {errors[`lines.${i}.rate`] ?? errors[`lines.${i}.weightKg`] ? <div className="field-error">{errors[`lines.${i}.rate`] ?? errors[`lines.${i}.weightKg`]}</div> : null}
          </div>
        ))}
        <button type="button" className="secondary" onClick={() => setLines([...lines, { lineKind: 'material', billLineId: null, description: '', hsnId: '', weightKg: '', rate: '' }])}>Add a material line</button>{' '}
        <button type="button" className="secondary" onClick={() => setLines([...lines, { lineKind: 'charge', billLineId: null, description: '', hsnId: '', weightKg: '', rate: '' }])}>Add freight or another charge</button>
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the draft</button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/debit-notes/${id}` : '/debit-notes')}>Cancel</button>
      </div>
    </section>
  );
}

interface NoteDetail {
  note: { id: number; number: string | null; status: string; statusLabel: string; kindLabel: string; vendor: string; billId: number | null; bill: string | null; returnChallan: string | null; date: string; interState: boolean; reason: string; statusReason: string | null; raisedBy: string; postedBy: string | null };
  lines: { id: number; lineNo: number; lineKind: string; description: string; quantity: string; weightKg: string | null; rate: string; gstRate: string; amount: string | null; cgst: string | null; sgst: string | null; igst: string | null }[];
  totals: { taxable: string; cgst: string; sgst: string; igst: string; roundOff: string; grandTotal: string };
  may: { edit: boolean; post: boolean; cancel: boolean };
}

export function DebitNoteViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<NoteDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => api<NoteDetail>('GET', `/debit-notes/${id}`).then(setData).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const n = data.note;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted"><a href="/debit-notes" onClick={(e) => (e.preventDefault(), navigate('/debit-notes'))}>Debit notes</a></div>
          <h2>{n.number ? <code>{n.number}</code> : 'Draft debit note'}</h2>
          <div><Badge kind={KIND_KIND[n.status] ?? 'plain'}>{n.statusLabel}</Badge> <span className="small muted">{n.kindLabel} · raised by {n.raisedBy}{n.postedBy ? `, posted by ${n.postedBy}` : ''}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="debit-note" />
          {data.may.edit ? <button type="button" className="secondary" onClick={() => navigate(`/debit-notes/${id}/edit`)}>Change</button> : null}
          {data.may.post ? (
            <ConfirmAction
              label="Post the debit note"
              title="Post this debit note?"
              description="It gets its number and lowers the bill’s balance. A posted debit note never changes."
              confirmLabel="Yes, post it"
              onConfirm={() => api<{ number: string }>('POST', `/debit-notes/${id}/post`, {}).then(async (x) => (toast.success(`Posted as ${x.number}. The bill’s balance has gone down.`), await load()))}
            />
          ) : null}
          {data.may.cancel ? <ReasonAction label="Cancel the draft" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/debit-notes/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      <Card title="The debit note" wide>
        <Facts>
          <Fact label="Vendor">{n.vendor}</Fact>
          <Fact label="Against">{n.bill ? <a href={`/purchase-bills/${n.billId}`} onClick={(e) => (e.preventDefault(), navigate(`/purchase-bills/${n.billId}`))}>{n.bill}</a> : n.returnChallan}</Fact>
          <Fact label="Reason">{n.reason}</Fact>
          <Fact label="GST">{n.interState ? 'IGST' : 'CGST + SGST'}</Fact>
        </Facts>
        <table className="list lines-table">
          <thead><tr><th>#</th><th>Item</th><th>Kg / qty</th><th>Rate</th><th>Amount</th><th>GST</th></tr></thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.id}><td>{l.lineNo}</td><td>{l.description}</td><td>{l.weightKg ? `${l.weightKg} kg` : l.quantity}</td><td>{rupees(l.rate)}</td><td>{l.amount ? rupees(l.amount) : '—'}</td><td>{l.gstRate}%</td></tr>
            ))}
          </tbody>
        </table>
        <p>Taxable {rupees(data.totals.taxable)} · {n.interState ? `IGST ${rupees(data.totals.igst)}` : `CGST ${rupees(data.totals.cgst)} + SGST ${rupees(data.totals.sgst)}`} · round-off {data.totals.roundOff} · <strong>Total {rupees(data.totals.grandTotal)}</strong></p>
      </Card>
      <Card title="History" wide><History endpoint={`/debit-notes/${id}/history`} /></Card>
    </div>
  );
}
