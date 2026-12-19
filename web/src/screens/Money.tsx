// Receipts from customers, what customers owe, and payments to vendors. The server checks every rule; amounts travel
// as text, exactly as typed.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { StepBox } from '../sales/LineGrid';
import { Card, Problem } from '../ui';

const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`)) : '—');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const go = (to: string, text: string) => (
  <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
    {text}
  </a>
);
/** The section, once TDS is typed: on money from a customer and on a payment to a vendor. */
function TdsSection({ amount, value, error, onChange }: { amount: string; value: string; error?: string; onChange: (v: string) => void }) {
  if (!amount) return null;
  return (
    <FormField label="TDS section" required error={error}>
      <select name="tdsSection" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {['194Q', '194C', '194J', '194H'].map((x) => <option key={x}>{x}</option>)}
      </select>
    </FormField>
  );
}
interface MoneyChoices {
  customers: { id: number; code: string; name: string }[];
  vendors: { id: number; code: string; name: string; msme: boolean; transporter: boolean; accounts: { id: number; label: string }[] }[];
  modes: { value: string; label: string }[];
}
function useMoneyChoices(): MoneyChoices | null {
  const [c, setC] = useState<MoneyChoices | null>(null);
  useEffect(() => {
    api<MoneyChoices>('GET', '/money/choices').then(setC).catch(() => setC({ customers: [], vendors: [], modes: [] }));
  }, []);
  return c;
}

// =================================================================================================================
// Receipts
// =================================================================================================================
export function ReceiptsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        Money received from customers. Each receipt is applied to the customer’s invoices — the one, or the group, that matches exactly, else the oldest due first; what is left stays on account for the next invoice. <HowToButton slug="receipt" />
      </p>
      <ListPage<{ id: number; number: string; status: string; statusLabel: string; customer: string; receiptDate: string; modeLabel: string; amount: string; reference: string | null; onAccount: string }>
        endpoint="/receipts"
        dataKey="receipts"
        noun={['receipt', 'receipts']}
        searchHint="Search by number, customer, UTR or cheque"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'posted', label: 'Received' }, { value: 'on_account', label: 'With money on account' }, { value: 'tds_waiting', label: 'TDS not yet in Form 26AS' }, { value: 'bounced', label: 'Bounced' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => <code>{r.number}</code> },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'date', label: 'Date', as: 'line', render: (r) => day(r.receiptDate) },
          { key: 'mode', label: 'Mode', render: (r) => `${r.modeLabel}${r.reference ? ` · ${r.reference}` : ''}` },
          { key: 'amount', label: 'Amount', as: 'num', render: (r) => rupees(r.amount) },
          { key: 'onAccount', label: 'On account', as: 'num', render: (r) => (r.onAccount === '0.00' ? '—' : rupees(r.onAccount)) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={r.status === 'posted' ? 'ok' : r.status === 'bounced' ? 'warn' : 'off'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/receipts/${r.id}`}
        greyed={(r) => r.status !== 'posted'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/receipts/new')}>Enter a receipt</button> : null}
      />
    </>
  );
}

export function ReceiptFormScreen() {
  const choices = useMoneyChoices();
  const [f, setF] = useState({ customerId: new URLSearchParams(window.location.search).get('customer') ?? '', receiptDate: today(), amount: '', mode: 'neft', bank: '', chequeNo: '', chequeDate: '', utr: '', tdsAmount: '', tdsSection: '', advanceOrderId: '', note: '' });
  const [open, setOpen] = useState<{ invoices: { id: number; number: string; dueDate: string; balance: string; daysOverdue: number }[]; orders: { id: number; number: string; advanceAmount: string | null }[] }>({ invoices: [], orders: [] });
  const [manual, setManual] = useState(false);
  const [alloc, setAlloc] = useState<Record<number, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!f.customerId) return setOpen({ invoices: [], orders: [] });
    api<typeof open>('GET', `/receipts/open-invoices?customerId=${f.customerId}`).then(setOpen).catch(() => setOpen({ invoices: [], orders: [] }));
  }, [f.customerId]);
  if (!choices) return <Problem message="Loading…" />;
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const allocations = manual ? Object.entries(alloc).filter(([, a]) => a).map(([invoiceId, amount]) => ({ invoiceId: Number(invoiceId), amount })) : 'auto';
      const r = await api<{ id: number; number: string }>('POST', '/receipts', { ...f, customerId: Number(f.customerId) || null, advanceOrderId: f.advanceOrderId ? Number(f.advanceOrderId) : null, chequeDate: f.chequeDate || null, tdsSection: f.tdsSection || null, allocations });
      toast.success(`Receipt ${r.number} saved.`);
      navigate(`/receipts/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="receipt" /></p>
      <Section title="The money">
        <FormField label="Customer" required error={errors.customerId}>
          <select name="customerId" value={f.customerId} onChange={(e) => set({ customerId: e.target.value, advanceOrderId: '' })}>
            <option value="">Choose…</option>
            {choices.customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Date" required error={errors.receiptDate}><input type="date" name="receiptDate" value={f.receiptDate} onChange={(e) => set({ receiptDate: e.target.value })} /></FormField>
        <FormField label="Amount received (₹)" required error={errors.amount}><input type="text" name="amount" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} /></FormField>
        <FormField label="TDS deducted by the customer (₹)" error={errors.tdsAmount}><input type="text" name="tdsAmount" inputMode="decimal" value={f.tdsAmount} onChange={(e) => set({ tdsAmount: e.target.value })} /></FormField>
        <TdsSection amount={f.tdsAmount} value={f.tdsSection} error={errors.tdsSection} onChange={(tdsSection) => set({ tdsSection })} />
        <FormField label="Mode" required error={errors.mode}>
          <select name="mode" value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
            {choices.modes.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Our bank" error={errors.bank}><input type="text" name="bank" value={f.bank} onChange={(e) => set({ bank: e.target.value })} /></FormField>
        {f.mode === 'cheque' ? (
          <>
            <FormField label="Cheque number" required error={errors.chequeNo}><input type="text" name="chequeNo" inputMode="numeric" value={f.chequeNo} onChange={(e) => set({ chequeNo: e.target.value })} /></FormField>
            <FormField label="Cheque date" error={errors.chequeDate}><input type="date" name="chequeDate" value={f.chequeDate} onChange={(e) => set({ chequeDate: e.target.value })} /></FormField>
          </>
        ) : f.mode !== 'cash' ? (
          <FormField label="UTR / reference" error={errors.utr}><input type="text" name="utr" value={f.utr} onChange={(e) => set({ utr: e.target.value })} /></FormField>
        ) : null}
        <FormField label="Advance against an order" hint="An advance stays on account and lets the order’s challan go." error={errors.advanceOrderId}>
          <select name="advanceOrderId" value={f.advanceOrderId} onChange={(e) => set({ advanceOrderId: e.target.value })}>
            <option value="">Not an advance</option>
            {open.orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.number}{o.advanceAmount ? ` · advance ${rupees(o.advanceAmount)}` : ''}
              </option>
            ))}
          </select>
        </FormField>
      </Section>
      {!f.advanceOrderId ? (
        <Section title="Apply to invoices" aside={manual ? 'Type the amount against each invoice' : 'Exact match first (one invoice or a group), else the oldest due'}>
          <p className="small">
            <label><input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} /> I will choose the invoices myself</label>
          </p>
          <table className="list">
            <thead><tr><th>Invoice</th><th>Due</th><th className="num">Still owed</th>{manual ? <th>Apply (₹)</th> : null}</tr></thead>
            <tbody>
              {open.invoices.map((i) => (
                <tr key={i.id}>
                  <td>{i.number}</td>
                  <td>{day(i.dueDate)}{i.daysOverdue > 0 ? <Badge kind="warn">{i.daysOverdue} days late</Badge> : null}</td>
                  <td className="num">{rupees(i.balance)}</td>
                  {manual ? <td><input type="text" aria-label={`Apply to ${i.number}`} size={10} inputMode="decimal" value={alloc[i.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [i.id]: e.target.value })} /></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the receipt</button>
        <button type="button" className="link-button" onClick={() => navigate('/receipts')}>Cancel</button>
      </div>
    </section>
  );
}

export function ReceiptViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<{ moves: { id: number; from: string; reason: string; by: string; on: string }[]; receipt: { number: string; status: string; statusLabel: string; customerId: number; customer: string; receiptDate: string; amount: string; modeLabel: string; bank: string | null; chequeNo: string | null; utr: string | null; tdsAmount: string; tdsSection: string | null; tdsSeenOn: string | null; advanceOrder: string | null; note: string | null; statusReason: string | null; madeBy: string; onAccount: string }; allocations: { id: number; invoiceId: number; invoice: string; amount: string; undone: boolean; undoReason: string | null }[]; may: { allocate: boolean; undo: boolean; bounce: boolean; cancel: boolean; move: boolean; tdsSeen: boolean } } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => api<NonNullable<typeof d>>('GET', `/receipts/${id}`).then(setD).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  const choices = useMoneyChoices();
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const r = d.receipt;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go('/receipts', 'Receipts')}</div>
          <h2><code>{r.number}</code></h2>
          <div><Badge kind={r.status === 'posted' ? 'ok' : 'warn'}>{r.statusLabel}</Badge> <span className="small muted">entered by {r.madeBy}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="receipt" />
          {d.may.allocate ? <ActButton label="Apply what is on account" kind="primary" run={() => api('POST', `/receipts/${id}/allocate`, { allocations: 'auto' }).then(load)} /> : null}
          <a className="button-link secondary" href={`/receipts/${id}/receipt.pdf`} target="_blank" rel="noreferrer">Print (PDF)</a>
          {d.may.bounce ? <ReasonAction label="Cheque bounced" kind="danger" placeholder="Bank’s reason" onConfirm={(reason) => api('POST', `/receipts/${id}/bounce`, { reason }).then(load)} /> : null}
          {d.may.tdsSeen ? <ActButton label="The TDS is in Form 26AS" run={() => api('POST', `/receipts/${id}/tds-seen`, {}).then(load)} /> : null}
          {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/receipts/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Card title="The receipt" wide>
        <Facts>
          <Fact label="Customer">{go(`/outstanding?customer=${r.customerId}`, r.customer)}</Fact>
          <Fact label="Date">{day(r.receiptDate)}</Fact>
          <Fact label="Amount">{rupees(r.amount)}{r.tdsAmount !== '0.00' ? ` + TDS ${rupees(r.tdsAmount)}${r.tdsSection ? ` (${r.tdsSection})` : ''}` : ''} {r.tdsAmount === '0.00' ? null : r.tdsSeenOn ? <Badge kind="ok">TDS seen {day(r.tdsSeenOn)}</Badge> : <Badge kind="warn">TDS not yet in Form 26AS</Badge>}</Fact>
          <Fact label="Mode">{r.modeLabel}{r.chequeNo ? ` ${r.chequeNo}` : ''}{r.utr ? ` · ${r.utr}` : ''}{r.bank ? ` · ${r.bank}` : ''}</Fact>
          {r.advanceOrder ? <Fact label="Advance for">{r.advanceOrder}</Fact> : null}
          <Fact label="On account">{rupees(r.onAccount)}</Fact>
          {r.statusReason ? <Fact label="Reason">{r.statusReason}</Fact> : null}
        </Facts>
        <table className="list">
          <thead><tr><th>Invoice</th><th className="num">Applied</th><th /></tr></thead>
          <tbody>
            {d.allocations.map((a) => (
              <tr key={a.id} className={a.undone ? 'greyed' : undefined}>
                <td>{go(`/invoices/${a.invoiceId}`, a.invoice)}{a.undone ? ` — taken back: ${a.undoReason}` : ''}</td>
                <td className="num">{rupees(a.amount)}</td>
                <td>{d.may.undo && !a.undone ? <ReasonAction label="Take back" placeholder="Why?" onConfirm={(reason) => api('POST', `/receipt-allocations/${a.id}/undo`, { reason }).then(load)} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {d.moves.length ? <p className="small muted">{d.moves.map((m) => <span key={m.id}>Moved here from {m.from} on {day(m.on)} by {m.by}: {m.reason}<br /></span>)}</p> : null}
      {d.may.move && choices?.customers.length ? (
        <Card title="Entered under the wrong customer?" wide>
          <p className="muted">The receipt keeps its number. It comes off this customer’s invoices and goes to the right customer; both statements show the move.</p>
          <StepBox label="Move to the correct customer" confirm="Move it" kind="secondary" endpoint={`/receipts/${id}/move`} onDone={() => void load()} fields={[
            { key: 'customerId', label: 'The money came from', required: true, options: [['', 'Choose…'], ...choices.customers.filter((c) => c.id !== r.customerId).map((c): [string, string] => [String(c.id), c.name])] },
            { key: 'reason', label: 'Why', required: true }]} />
        </Card>
      ) : null}
    </div>
  );
}

// =================================================================================================================
// Outstanding
// =================================================================================================================
export function OutstandingScreen() {
  const customer = new URLSearchParams(window.location.search).get('customer') ?? '';
  const [d, setD] = useState<{ invoices: { id: number; number: string; customer: string; plant: string; customerId: number; invoiceDate: string; dueDate: string; total: string; balance: string; daysOverdue: number; bucket: string }[]; customers: { customerId: number; customer: string; creditHold: boolean; total: string; buckets: Record<string, string> }[]; buckets: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    api<NonNullable<typeof d>>('GET', `/receivables${customer ? `?customerId=${customer}` : ''}`).then(setD).catch((e) => setProblem(message(e)));
  }, [customer]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const period = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
  return (
    <>
      <p className="muted">
        What each customer still owes on posted invoices, after credit notes and receipts, by how late it is. <HowToButton slug="outstanding" />{' '}
        <a className="button-link" href={`/receivables/export.xlsx${customer ? `?customerId=${customer}` : ''}`}>Export to Excel</a>
      </p>
      {customer ? (
        <Card title="Statement of this customer" wide>
          <p className="muted">Every invoice, credit note, receipt and TDS of the period with the running balance. Without dates: from the first document to today. Send the file by email or WhatsApp.</p>
          <div className="row">
            <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <a className="button-link" href={`/customers/${customer}/statement.pdf?${period}`} target="_blank" rel="noreferrer">PDF</a>
            <a className="button-link secondary" href={`/customers/${customer}/statement.xlsx?${period}`}>Excel</a>
          </div>
        </Card>
      ) : null}
      <Card title="By customer and age" wide>
        <div className="list-scroll">
          <table className="list">
            <thead><tr><th>Customer</th>{d.buckets.map((b) => <th key={b} className="num">{b}</th>)}<th className="num">Total</th><th /></tr></thead>
            <tbody>
              {d.customers.map((c) => (
                <tr key={c.customerId}>
                  <td>{go(`/outstanding?customer=${c.customerId}`, c.customer)} {c.creditHold ? <Badge kind="warn">Credit hold</Badge> : null}</td>
                  {d.buckets.map((b) => <td key={b} className="num">{c.buckets[b] ? rupees(c.buckets[b]) : '—'}</td>)}
                  <td className="num"><strong>{rupees(c.total)}</strong></td>
                  <td><a className="button-link" href={`/customers/${c.customerId}/statement.pdf`} target="_blank" rel="noreferrer">Statement</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {d.customers.length === 0 ? <p className="muted">Nothing is owed.</p> : null}
      </Card>
      <Card title="Invoices still owed" wide>
        <table className="list">
          <thead><tr><th>Invoice</th><th>Customer</th><th>Due</th><th>Age</th><th className="num">Total</th><th className="num">Still owed</th></tr></thead>
          <tbody>
            {d.invoices.map((i) => (
              <tr key={i.id}>
                <td>{go(`/invoices/${i.id}`, i.number)}</td>
                <td>{i.customer} · {i.plant}</td>
                <td>{day(i.dueDate)}</td>
                <td>{i.daysOverdue > 0 ? <Badge kind="warn">{i.bucket} days</Badge> : 'Not due'}</td>
                <td className="num">{rupees(i.total)}</td>
                <td className="num">{rupees(i.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}

// =================================================================================================================
// Vendor payments
// =================================================================================================================
const PAY_TONE: Record<string, 'plain' | 'ok' | 'off' | 'warn' | 'info'> = { draft: 'plain', approved: 'info', paid: 'ok', cancelled: 'off' };

export function PaymentsScreen({ canCreate, isOwner }: { canCreate: boolean; isOwner: boolean }) {
  interface DueBill { kind: string; id: number; number: string; vendor: string; dueDate: string; balance: string; msme: boolean; msmeLate: boolean; planned: boolean; held: string | null; onHold: boolean; overdue: boolean; tds: string | null; tdsSection: string | null }
  const [d, setD] = useState<{ bills: DueBill[]; advances: { id: number; number: string; vendor: string; free: string }[]; may: { plan: boolean; hold: boolean; releaseHold: boolean } }>({ bills: [], advances: [], may: { plan: false, hold: false, releaseHold: false } });
  const [drafts, setDrafts] = useState<{ id: number; vendor: string; amount: string; paymentDate: string }[]>([]);
  const [ticked, setTicked] = useState<string[]>([]);
  const [planDate, setPlanDate] = useState(today());
  const [round, setRound] = useState(0);   // the list below is read again after a plan is made or approved
  const load = async () => {
    const [a, b] = await Promise.all([api<typeof d>('GET', '/payments/due'), isOwner ? api<{ payments: typeof drafts }>('GET', '/payments?status=draft&pageSize=100') : { payments: [] }]);
    setD(a);
    setDrafts(b.payments);
    setTicked([]);
    setRound((n) => n + 1);
  };
  useEffect(() => {
    void load().catch(() => undefined);
  }, []);
  const due = d.bills;
  const keyOf = (b: DueBill) => `${b.kind === 'bill' ? 'b' : 't'}${b.id}`;
  return (
    <>
      <p className="muted">
        Payments to vendors: entered by one person, approved by the Owner, then paid with the UTR or cheque. Only approved bank accounts are paid. <HowToButton slug="vendor-payment" />
      </p>
      <Card title="Bills due" wide>
        {due.length === 0 ? <p className="muted">No bill is waiting to be paid.</p> : null}
        <table className="list">
          <thead><tr>{d.may.plan ? <th aria-label="Pay this week" /> : null}<th>Bill</th><th>Vendor</th><th>Due</th><th className="num">TDS to keep back</th><th className="num">Still owed</th>{d.may.hold || d.may.releaseHold ? <th /> : null}</tr></thead>
          <tbody>
            {due.map((b) => (
              <tr key={keyOf(b)}>
                {d.may.plan ? <td><input type="checkbox" aria-label={`Pay ${b.number}`} disabled={b.onHold || b.planned || b.held !== null} checked={ticked.includes(keyOf(b))} onChange={(e) => setTicked(e.target.checked ? [...ticked, keyOf(b)] : ticked.filter((k) => k !== keyOf(b)))} /></td> : null}
                <td>{b.kind === 'bill' ? go(`/purchase-bills/${b.id}`, b.number) : `Transporter bill ${b.number}`}</td>
                <td>{b.vendor} {b.msmeLate ? <Badge kind="warn">MSME — past its days</Badge> : b.msme ? <Badge kind="info">MSME</Badge> : null} {b.planned ? <Badge>On a payment not paid yet</Badge> : null} {b.onHold ? <Badge kind="warn">Payment hold</Badge> : null} {b.held ? <><Badge kind="warn">Bill kept back</Badge> <span className="small muted">{b.held}</span></> : null}</td>
                <td>{day(b.dueDate)} {b.overdue ? <Badge kind="warn">late</Badge> : null}</td>
                <td className="num">{b.tds ? `${rupees(b.tds)} (${b.tdsSection})` : '—'}</td>
                <td className="num">{rupees(b.balance)}</td>
                {d.may.hold || d.may.releaseHold ? (
                  <td>
                    {b.held === null && d.may.hold ? <ReasonAction label="Keep back" placeholder="Why is it not to be paid yet?" onConfirm={(reason) => api('POST', `/payments/due/${b.kind}/${b.id}/hold`, { reason }).then(load)} /> : null}
                    {b.held !== null && d.may.releaseHold ? <ReasonAction label="Release" placeholder="Why may it be paid now?" onConfirm={(reason) => api('POST', `/payments/due/${b.kind}/${b.id}/release`, { reason }).then(load)} /> : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
        {d.may.plan && due.length ? (
          <div className="row">
            <label className="small">Pay on <input type="date" aria-label="Day of the plan" value={planDate} onChange={(e) => setPlanDate(e.target.value)} /></label>
            <ActButton label={`Make the week’s plan${ticked.length ? ` (${ticked.length})` : ''}`} kind="primary"
              run={() => api<{ ids: number[] }>('POST', '/payments/plan', { planDate, bills: ticked.map((k) => (k.startsWith('t') ? { transporterBillId: Number(k.slice(1)) } : { billId: Number(k.slice(1)) })) }).then(async (r) => (toast.success(`${r.ids.length} draft ${r.ids.length === 1 ? 'payment' : 'payments'} made, one per vendor.`), await load()))} />
          </div>
        ) : null}
      </Card>
      {isOwner && drafts.length ? (
        <Card title="Waiting for your approval" wide>
          <ul>{drafts.map((p) => <li key={p.id}>{go(`/payments/${p.id}`, p.vendor)} · {day(p.paymentDate)} · {rupees(p.amount)}</li>)}</ul>
          <ConfirmAction label={`Approve all ${drafts.length}`} title="Approve all these payments?" description="Each gets its number and the bills it pays owe less. If one of them cannot be approved, none is." confirmLabel="Yes, approve all"
            onConfirm={() => api('POST', '/payments/plan/approve', { ids: drafts.map((p) => p.id) }).then(async () => (toast.success('Approved.'), await load()))} />
        </Card>
      ) : null}
      {d.advances.length ? (
        <Card title="Advances not used yet" wide>
          <ul>{d.advances.map((a) => <li key={a.id}>{go(`/payments/${a.id}`, a.number)} · {a.vendor} · {rupees(a.free)} free</li>)}</ul>
        </Card>
      ) : null}
      <ListPage<{ id: number; number: string | null; status: string; statusLabel: string; vendor: string; paymentDate: string; amount: string; reference: string | null; msme: boolean }>
        key={round}
        endpoint="/payments"
        dataKey="payments"
        noun={['payment', 'payments']}
        searchHint="Search by number, vendor or UTR"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'approved', label: 'Approved — to pay' }, { value: 'paid', label: 'Paid' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'vendor', label: 'Vendor', render: (r) => <>{r.vendor} {r.msme ? <Badge kind="info">MSME</Badge> : null}</> },
          { key: 'date', label: 'Date', as: 'line', render: (r) => day(r.paymentDate) },
          { key: 'amount', label: 'Amount', as: 'num', render: (r) => rupees(r.amount) },
          { key: 'ref', label: 'UTR / cheque', render: (r) => r.reference ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={PAY_TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/payments/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/payments/new')}>Enter a payment</button> : null}
      />
    </>
  );
}

export function PaymentFormScreen() {
  const choices = useMoneyChoices();
  const [f, setF] = useState({ vendorId: '', paymentDate: today(), amount: '', tdsAmount: '', tdsSection: '', mode: 'neft', bankAccountId: '', isAdvance: false, note: '' });
  const [due, setDue] = useState<{ kind: string; id: number; number: string; dueDate: string; balance: string; tds: string | null; tdsSection: string | null }[]>([]);
  const [declaredOn, setDeclaredOn] = useState(today());
  const [pay, setPay] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const loadDue = () => api<{ bills: typeof due }>('GET', `/payments/due?vendorId=${f.vendorId}`).then((r) => setDue(r.bills)).catch(() => setDue([]));
  useEffect(() => {
    setPay({});
    if (!f.vendorId) return setDue([]);
    void loadDue();
  }, [f.vendorId]);
  if (!choices) return <Problem message="Loading…" />;
  const vendor = choices.vendors.find((v) => String(v.id) === f.vendorId);
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const bills = Object.entries(pay).filter(([, a]) => a).map(([key, amount]) => (key.startsWith('t') ? { transporterBillId: Number(key.slice(1)), amount } : { billId: Number(key.slice(1)), amount }));
      const r = await api<{ id: number; warning: string | null }>('POST', '/payments', { ...f, vendorId: Number(f.vendorId) || null, bankAccountId: f.bankAccountId ? Number(f.bankAccountId) : null, tdsSection: f.tdsSection || null, bills });
      if (r.warning) toast.warning(r.warning);
      navigate(`/payments/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="vendor-payment" /></p>
      <Section title="The payment">
        <FormField label="Vendor" required error={errors.vendorId}>
          <select name="vendorId" value={f.vendorId} onChange={(e) => set({ vendorId: e.target.value, bankAccountId: '' })}>
            <option value="">Choose…</option>
            {choices.vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}{v.msme ? ' (MSME)' : ''}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Date" required error={errors.paymentDate}><input type="date" name="paymentDate" value={f.paymentDate} onChange={(e) => set({ paymentDate: e.target.value })} /></FormField>
        <FormField label="Amount to pay (₹)" required error={errors.amount}><input type="text" name="amount" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} /></FormField>
        <FormField label="TDS deducted (₹)" error={errors.tdsAmount}><input type="text" name="tdsAmount" inputMode="decimal" value={f.tdsAmount} onChange={(e) => set({ tdsAmount: e.target.value })} /></FormField>
        <TdsSection amount={f.tdsAmount} value={f.tdsSection} error={errors.tdsSection} onChange={(tdsSection) => set({ tdsSection })} />
        <FormField label="Mode" required error={errors.mode}>
          <select name="mode" value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
            {choices.modes.filter((m) => m.value !== 'dd').map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </FormField>
        {f.mode !== 'cash' ? (
          <FormField label="Vendor’s approved bank account" required error={errors.bankAccountId}>
            <select name="bankAccountId" value={f.bankAccountId} onChange={(e) => set({ bankAccountId: e.target.value })}>
              <option value="">Choose…</option>
              {(vendor?.accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </FormField>
        ) : null}
        <p className="small"><label><input type="checkbox" checked={f.isAdvance} onChange={(e) => set({ isAdvance: e.target.checked })} /> Advance (not against a bill yet)</label></p>
        <FormField label="Note" error={errors.note} wide><input type="text" name="note" value={f.note} onChange={(e) => set({ note: e.target.value })} /></FormField>
      </Section>
      {!f.isAdvance ? (
        <Section title="Bills it pays" aside="The bills paid add up to the payment with its TDS">
          {errors.bills ? <p className="field-error">{errors.bills}</p> : null}
          <table className="list">
            <thead><tr><th>Bill</th><th>Due</th><th className="num">TDS to keep back</th><th className="num">Still owed</th><th>Pay (₹)</th></tr></thead>
            <tbody>
              {due.map((b) => {
                const key = `${b.kind === 'bill' ? 'b' : 't'}${b.id}`;
                return (
                  <tr key={key}>
                    <td>{b.kind === 'bill' ? b.number : `Transporter bill ${b.number}`}</td>
                    <td>{day(b.dueDate)}</td>
                    <td className="num">{b.tds ? `${rupees(b.tds)} (${b.tdsSection})` : '—'}</td>
                    <td className="num">{rupees(b.balance)}</td>
                    <td><input type="text" aria-label={`Pay ${b.number}`} size={10} inputMode="decimal" value={pay[key] ?? ''} onChange={(e) => setPay({ ...pay, [key]: e.target.value })} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted">“Pay” is the part of the bill this payment settles: the money paid plus the TDS kept back.</p>
        </Section>
      ) : null}
      {vendor?.transporter ? (
        <Section title="Transporter’s declaration" aside="10 trucks or fewer, with PAN: no TDS">
          <div className="row">
            <label className="small">Declared on <input type="date" aria-label="Declared on" value={declaredOn} onChange={(e) => setDeclaredOn(e.target.value)} /></label>
            <ActButton label="Save the declaration" run={() => api('POST', '/payments/tds-declaration', { vendorId: vendor.id, declaredOn }).then(async () => (toast.success('Saved: no TDS for this year.'), await loadDue()))} />
          </div>
        </Section>
      ) : null}
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the draft</button>
        <button type="button" className="link-button" onClick={() => navigate('/payments')}>Cancel</button>
      </div>
    </section>
  );
}

export function PaymentViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<{ payment: { number: string | null; status: string; statusLabel: string; vendor: string; msme: boolean; paymentDate: string; amount: string; tdsAmount: string; tdsSection: string | null; modeLabel: string; utr: string | null; chequeNo: string | null; isAdvance: boolean; note: string | null; statusReason: string | null; bankAccount: string | null; madeBy: string; approvedBy: string | null; paidBy: string | null; mode: string; vendorId: number; advanceFree: string | null; adviceSentOn: string | null; adviceSentTo: string | null }; bills: { id: number; bill: string; amount: string }[]; may: { approve: boolean; paid: boolean; cancel: boolean; useAdvance: boolean; advice: boolean; adviceSent: boolean } } | null>(null);
  const [open, setOpen] = useState<{ kind: string; id: number; number: string; balance: string }[]>([]);
  const [use, setUse] = useState({ key: '', amount: '' });
  const [sentTo, setSentTo] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [utr, setUtr] = useState('');
  const load = () => api<NonNullable<typeof d>>('GET', `/payments/${id}`).then(setD).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  useEffect(() => {
    if (d?.may.useAdvance) api<{ bills: typeof open }>('GET', `/payments/due?vendorId=${d.payment.vendorId}`).then((r) => setOpen(r.bills)).catch(() => setOpen([]));
  }, [d]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const p = d.payment;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go('/payments', 'Payments')}</div>
          <h2>{p.number ? <code>{p.number}</code> : 'Draft payment'}</h2>
          <div><Badge kind={PAY_TONE[p.status] ?? 'plain'}>{p.statusLabel}</Badge> <span className="small muted">entered by {p.madeBy}{p.approvedBy ? `, approved by ${p.approvedBy}` : ''}{p.paidBy ? `, paid by ${p.paidBy}` : ''}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="vendor-payment" />
          {d.may.approve ? (
            <ConfirmAction label="Approve the payment" title="Approve this payment?" description="It gets its number and the bills it pays owe less. Then it is paid by bank and marked paid with its UTR." confirmLabel="Yes, approve"
              onConfirm={() => api('POST', `/payments/${id}/approve`, {}).then(async () => (toast.success('Approved.'), await load()))} />
          ) : null}
          {d.may.advice ? <a className="button-link secondary" href={`/payments/${id}/advice.pdf`} target="_blank" rel="noreferrer">Payment advice (PDF)</a> : null}
          {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/payments/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Card title="The payment" wide>
        <Facts>
          <Fact label="Vendor">{p.vendor} {p.msme ? <Badge kind="info">MSME</Badge> : null}</Fact>
          <Fact label="Date">{day(p.paymentDate)}</Fact>
          <Fact label="Amount">{rupees(p.amount)}{p.tdsAmount !== '0.00' ? ` + TDS ${rupees(p.tdsAmount)} (${p.tdsSection})` : ''}</Fact>
          <Fact label="Mode">{p.modeLabel}{p.bankAccount ? ` to ${p.bankAccount}` : ''}{p.utr ? ` · UTR ${p.utr}` : ''}{p.chequeNo ? ` · cheque ${p.chequeNo}` : ''}</Fact>
          {p.isAdvance ? <Fact label="Advance">{p.status === 'paid' ? `${rupees(p.advanceFree ?? '0.00')} not used yet` : 'Yes'}</Fact> : null}
          {p.adviceSentOn ? <Fact label="Advice sent">{day(p.adviceSentOn)} to {p.adviceSentTo}</Fact> : null}
          {p.note ? <Fact label="Note">{p.note}</Fact> : null}
          {p.statusReason ? <Fact label="Reason">{p.statusReason}</Fact> : null}
        </Facts>
        <ul>
          {d.bills.map((b) => <li key={b.id}>{b.bill}: {rupees(b.amount)} {d.may.useAdvance ? <ReasonAction label="Take back" placeholder="Why?" onConfirm={(reason) => api('POST', `/payments/${id}/take-back-advance`, { allocationId: b.id, reason }).then(load)} /> : null}</li>)}
        </ul>
      </Card>
      {d.may.useAdvance && p.advanceFree !== '0.00' ? (
        <Card title="Use the advance for a bill" wide>
          <div className="row">
            <select aria-label="Bill to pay from the advance" value={use.key} onChange={(e) => setUse({ ...use, key: e.target.value })}>
              <option value="">Choose the bill…</option>
              {open.map((b) => <option key={`${b.kind}${b.id}`} value={`${b.kind === 'bill' ? 'b' : 't'}${b.id}`}>{b.number} · owed {rupees(b.balance)}</option>)}
            </select>
            <input type="text" aria-label="Amount from the advance" placeholder="₹" size={10} inputMode="decimal" value={use.amount} onChange={(e) => setUse({ ...use, amount: e.target.value })} />
            <ActButton label="Use it" kind="primary" run={() => api('POST', `/payments/${id}/apply-advance`, { [use.key.startsWith('t') ? 'transporterBillId' : 'billId']: Number(use.key.slice(1)) || null, amount: use.amount }).then(() => (setUse({ key: '', amount: '' }), load()))} />
          </div>
        </Card>
      ) : null}
      {d.may.adviceSent && !p.adviceSentOn ? (
        <Card title="Send the advice" wide>
          <p className="small muted">Send the PDF to the vendor yourself, then note here where it went.</p>
          <div className="row">
            <input type="text" aria-label="Advice sent to" placeholder="E-mail or phone" size={28} value={sentTo} onChange={(e) => setSentTo(e.target.value)} />
            <ActButton label="Advice sent" run={() => api('POST', `/payments/${id}/advice-sent`, { to: sentTo }).then(load)} />
          </div>
        </Card>
      ) : null}
      {d.may.paid ? (
        <Card title="Paid" wide>
          <div className="row">
            {p.mode !== 'cash' ? <input type="text" aria-label={p.mode === 'cheque' ? 'Cheque number' : 'UTR'} placeholder={p.mode === 'cheque' ? 'Cheque number' : 'UTR'} value={utr} onChange={(e) => setUtr(e.target.value)} /> : null}
            <ActButton label="Mark paid" kind="primary" run={() => api('POST', `/payments/${id}/paid`, p.mode === 'cheque' ? { chequeNo: utr || null } : { utr: utr || null }).then(load)} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
