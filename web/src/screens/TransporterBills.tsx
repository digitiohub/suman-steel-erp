// Phase 3c — the transporter's bill, late freight (F04, F05, B03). Linked to the GRNs the LR carried; its amount is added to
// the cost of those bars and becomes payable to the transporter. Above the estimate by more than the Owner's limit it waits
// for an Owner. Amounts travel as text.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { Problem } from '../ui';

interface Row {
  id: number;
  transporter: string;
  billNo: string;
  billDate: string;
  lrNo: string;
  amount: string;
  gstRate: string;
  estimate: string | null;
  status: string;
  approval: string;
  grns: string | null;
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function TransporterBillsScreen({ canCreate, isOwner, canCancel }: { canCreate: boolean; isOwner: boolean; canCancel: boolean }) {
  const [version, setVersion] = useState(0);
  const [showForm, setShowForm] = useState(false);
  return (
    <>
      <p className="muted">
        The transporter’s own bill, linked to the GRNs its LR carried. Its amount joins the cost of those bars and is payable to the transporter. <HowToButton slug="transporter-bill" />
      </p>
      {showForm ? <TransporterBillForm onSaved={() => (setShowForm(false), setVersion((n) => n + 1))} /> : null}
      <ListPage<Row>
        key={version}
        endpoint="/transporter-bills"
        dataKey="bills"
        noun={['transporter bill', 'transporter bills']}
        searchHint="Search by bill number, LR or transporter"
        filters={[]}
        columns={[
          { key: 'billNo', label: 'Bill', render: (r) => <code>{r.billNo}</code> },
          { key: 'transporter', label: 'Transporter', render: (r) => r.transporter },
          { key: 'lr', label: 'LR', render: (r) => r.lrNo },
          { key: 'grns', label: 'GRNs', render: (r) => r.grns ?? '—' },
          { key: 'amount', label: 'Amount (before GST)', as: 'num', render: (r) => rupees(r.amount) },
          { key: 'estimate', label: 'Estimate', as: 'num', render: (r) => (r.estimate ? rupees(r.estimate) : '—') },
          {
            key: 'status',
            label: 'Status',
            render: (r) =>
              r.status === 'cancelled' ? (
                <Badge kind="off">Cancelled</Badge>
              ) : r.approval === 'pending' ? (
                <span>
                  <Badge kind="warn">Waiting for an Owner</Badge>{' '}
                  {isOwner ? <ActButton label="Approve" kind="primary" run={() => api('POST', `/transporter-bills/${r.id}/approve`, {}).then(() => setVersion((n) => n + 1))} /> : null}
                </span>
              ) : (
                <span>
                  <Badge kind="ok">In the cost and payable</Badge>{' '}
                  {canCancel ? <ReasonAction label="Cancel" placeholder="Why is it cancelled?" onConfirm={(reason) => api('POST', `/transporter-bills/${r.id}/cancel`, { reason }).then(() => setVersion((n) => n + 1))} /> : null}
                </span>
              ),
          },
        ]}
        actions={
          canCreate ? (
            <button type="button" className="primary" onClick={() => setShowForm(!showForm)}>
              {showForm ? 'Close the form' : 'Enter a transporter bill'}
            </button>
          ) : null
        }
        open={() => '/transporter-bills'}
        greyed={(r) => r.status === 'cancelled'}
      />
    </>
  );
}

function TransporterBillForm({ onSaved }: { onSaved: () => void }) {
  const [transporters, setTransporters] = useState<{ id: number; name: string }[]>([]);
  const [f, setF] = useState({ transporterId: '', billNo: '', billDate: today(), lrNo: '', amount: '', gstRate: '0', fromCity: '', toCity: '' });
  const [vendorId, setVendorId] = useState('');
  const [grns, setGrns] = useState<{ id: number; number: string; challanNo: string; kg: string | null }[]>([]);
  const [picked, setPicked] = useState<Record<number, 'keep' | 'recover'>>({});
  const [estimate, setEstimate] = useState<string | null>(null);
  const [vendors, setVendors] = useState<{ id: number; name: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ transporters: { id: number; name: string }[]; vendors: { id: number; name: string }[] }>('GET', '/purchase-bills/choices').then((c) => (setTransporters(c.transporters), setVendors(c.vendors)));
  }, []);
  useEffect(() => {
    if (vendorId) api<{ grns: typeof grns }>('GET', `/purchase-bills/available-grns?vendorId=${vendorId}`).then((r) => setGrns(r.grns)).catch(() => setGrns([]));
  }, [vendorId]);
  // F04: the estimate from the rate contract, worked out by the server for the ticked GRNs.
  useEffect(() => {
    const ids = Object.keys(picked).join(',');
    if (!f.transporterId || !f.fromCity || !f.toCity || !ids) return setEstimate(null);
    api<{ estimate: string | null }>('GET', `/transporter-bills/estimate?transporterId=${f.transporterId}&fromCity=${encodeURIComponent(f.fromCity)}&toCity=${encodeURIComponent(f.toCity)}&date=${f.billDate}&grnIds=${ids}`).then((r) => setEstimate(r.estimate)).catch(() => setEstimate(null));
  }, [f.transporterId, f.fromCity, f.toCity, f.billDate, picked]);
  async function save() {
    setProblem(null);
    setErrors({});
    try {
      await api('POST', '/transporter-bills', { ...f, transporterId: Number(f.transporterId) || null, grns: Object.entries(picked).map(([grnId, rejectedFreight]) => ({ grnId: Number(grnId), rejectedFreight })) });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  return (
    <section className="card card-wide">
      <Section title="The transporter’s bill">
        <FormField label="Transporter" required error={errors.transporterId}>
          <select name="transporterId" value={f.transporterId} onChange={(e) => set('transporterId', e.target.value)}>
            <option value="">Choose…</option>
            {transporters.map((t) => (<option key={t.id} value={t.id}>{t.name}</option>))}
          </select>
        </FormField>
        <FormField label="Bill number" required error={errors.billNo}><input type="text" name="billNo" value={f.billNo} onChange={(e) => set('billNo', e.target.value)} /></FormField>
        <FormField label="Bill date" required error={errors.billDate}><input type="date" name="billDate" value={f.billDate} onChange={(e) => set('billDate', e.target.value)} /></FormField>
        <FormField label="LR number" required error={errors.lrNo}><input type="text" name="lrNo" value={f.lrNo} onChange={(e) => set('lrNo', e.target.value)} /></FormField>
        <FormField label="Amount before GST" required error={errors.amount}><input type="text" name="amount" inputMode="decimal" value={f.amount} onChange={(e) => set('amount', e.target.value)} /></FormField>
        <FormField label="GST %" error={errors.gstRate}><input type="text" name="gstRate" inputMode="decimal" value={f.gstRate} onChange={(e) => set('gstRate', e.target.value)} size={5} /></FormField>
        <FormField label="From city (for the estimate)"><input type="text" name="fromCity" value={f.fromCity} onChange={(e) => set('fromCity', e.target.value)} /></FormField>
        <FormField label="To city (for the estimate)"><input type="text" name="toCity" value={f.toCity} onChange={(e) => set('toCity', e.target.value)} /></FormField>
        {estimate ? <p className="small">Estimate from the rate contract: <strong>{rupees(estimate)}</strong>. A bill above it by more than the Owner’s limit waits for an Owner.</p> : null}
      </Section>
      <Section title="GRNs this LR carried" aside="Rejected bars: choose whether their share of the freight is recovered from the vendor or kept in the cost">
        <FormField label="Vendor of the material">
          <select name="vendorId" value={vendorId} onChange={(e) => (setVendorId(e.target.value), setPicked({}))}>
            <option value="">Choose…</option>
            {vendors.map((v) => (<option key={v.id} value={v.id}>{v.name}</option>))}
          </select>
        </FormField>
        {errors.grns ? <p className="field-error">{errors.grns}</p> : null}
        {grns.map((g) => (
          <div key={g.id} className="row">
            <label>
              <input type="checkbox" checked={g.id in picked} onChange={(e) => { const p = { ...picked }; if (e.target.checked) p[g.id] = 'keep'; else delete p[g.id]; setPicked(p); }} /> <code>{g.number}</code> {g.kg ? `· ${g.kg} kg` : ''}
            </label>
            {g.id in picked ? (
              <select aria-label={`Rejected bars on ${g.number}`} value={picked[g.id]} onChange={(e) => setPicked({ ...picked, [g.id]: e.target.value as 'keep' | 'recover' })}>
                <option value="keep">Keep the freight of rejected bars in the cost</option>
                <option value="recover">Recover it from the vendor in the debit note</option>
              </select>
            ) : null}
          </div>
        ))}
      </Section>
      <Problem message={problem} />
      <button type="button" className="primary" onClick={() => void save()}>Save the bill</button>
    </section>
  );
}
