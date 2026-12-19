// Collections (Money M12, M14, U05–U08): reminders due today, promises to pay, post-dated cheques, write-offs, interest
// claims and the credit hold. The server checks every rule; amounts travel as text, exactly as typed.

import { useEffect, useState } from 'react';
import { api, message } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, ReasonAction, rupees } from '../masters/kit';
import { Card, Problem } from '../ui';

type Row = Record<string, string | number | boolean | null>;
interface Data {
  reminders: Row[]; promises: Row[]; cheques: Row[]; claims: Row[]; writeoffs: Row[];
  settings: { interestRate: string; writeoffLimit: string };
  may: { work: boolean; final: boolean; decide: boolean; hold: boolean; release: boolean };
}
interface Customer { id: number; name: string }
interface OpenInvoice { id: number; number: string; balance: string; dueDate: string }

const KIND_WORDS: Record<string, string> = { bank_charges: 'Bank charges', cash_discount: 'Cash discount', round_off: 'Round-off', other: 'Other' };
const STATUS_WORDS: Record<string, string> = {
  open: 'Open', kept: 'Kept', withdrawn: 'Withdrawn', held: 'Held', deposited: 'Deposited', cleared: 'Cleared', returned: 'Returned unpaid', cancelled: 'Cancelled',
  claimed: 'Worked out', approved: 'Approved', waived: 'Waived', settled: 'Settled', pending: 'Waiting for the Owner', posted: 'Posted', refused: 'Refused',
};
const text = (v: unknown) => String(v ?? '');

/** A customer, and for invoice forms one of their unpaid invoices. */
function CustomerPick({ customers, value, onChange }: { customers: Customer[]; value: string; onChange: (v: string) => void }) {
  return (
    <select aria-label="Customer" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose the customer</option>
      {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}
function InvoicePick({ customerId, value, onChange }: { customerId: string; value: string; onChange: (v: string) => void }) {
  const [list, setList] = useState<OpenInvoice[]>([]);
  useEffect(() => {
    if (customerId) void api<{ invoices: OpenInvoice[] }>('GET', `/receipts/open-invoices?customerId=${customerId}`).then((r) => setList(r.invoices));
  }, [customerId]);
  return (
    <select aria-label="Invoice" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose the invoice</option>
      {list.map((i) => <option key={i.id} value={i.id}>{i.number} · owes {rupees(i.balance)} · due {i.dueDate}</option>)}
    </select>
  );
}

export function CollectionsScreen() {
  const [d, setD] = useState<Data | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [promise, setPromise] = useState({ customerId: '', promisedDate: '', amount: '', note: '' });
  const [cheque, setCheque] = useState({ customerId: '', chequeNo: '', bank: '', chequeDate: '', amount: '' });
  const [wo, setWo] = useState({ customerId: '', invoiceId: '', amount: '', kind: 'bank_charges', reason: '' });
  const [claim, setClaim] = useState({ customerId: '', invoiceId: '', toDate: '' });
  const [hold, setHold] = useState({ customerId: '' });
  const load = () => api<Data>('GET', '/collections').then(setD).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
    api<{ customers: Customer[] }>('GET', '/money/choices').then((r) => setCustomers(r.customers)).catch(() => setCustomers([]));
  }, []);
  if (!d) return <Problem message={problem} />;
  const act = (method: 'POST', url: string, body: unknown = {}) => api(method, url, body).then(load);

  return (
    <>
      <p className="muted">
        Who to remind today, promises to pay, post-dated cheques, small write-offs and interest on late payment. <HowToButton slug="collections" />
      </p>

      <Card title="Reminders due today" wide>
        <table className="list">
          <thead><tr><th>Customer</th><th>Invoice</th><th>Due</th><th className="num">Still owed</th><th>Step</th><th>Sent by</th></tr></thead>
          <tbody>
            {d.reminders.map((r) => (
              <tr key={`${text(r.invoiceId)}-${text(r.stage)}`}>
                <td>{text(r.customer)}</td><td>{text(r.number)}</td><td>{text(r.dueDate)}</td><td className="num">{rupees(text(r.balance))}</td>
                <td>{r.stage === 'final' ? <Badge kind="warn">{text(r.stageLabel)}</Badge> : text(r.stageLabel)}</td>
                <td>
                  {d.may.work && (r.stage !== 'final' || d.may.final) ? (
                    <span className="row">
                      {(['whatsapp', 'email', 'phone'] as const).map((c) => (
                        <ActButton key={c} label={c === 'whatsapp' ? 'WhatsApp' : c === 'email' ? 'Email' : 'Phone'} run={() => act('POST', '/reminders', { invoiceId: r.invoiceId, stage: r.stage, channel: c })} />
                      ))}
                    </span>
                  ) : r.stage === 'final' ? <span className="small muted">The Owner or the Accounts head sends a final notice</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!d.reminders.length ? <p className="muted">No reminders due today.</p> : null}
      </Card>

      <Card title="Promises to pay" wide>
        <table className="list">
          <thead><tr><th>Customer</th><th>Promised for</th><th className="num">Amount</th><th>Note</th><th>Status</th><th /></tr></thead>
          <tbody>
            {d.promises.map((p) => (
              <tr key={text(p.id)}>
                <td>{text(p.customer)}</td><td>{text(p.promisedDate)}</td><td className="num">{rupees(text(p.amount))}</td><td>{text(p.note)}</td>
                <td>{p.missed ? <Badge kind="warn">Missed</Badge> : STATUS_WORDS[text(p.status)]}</td>
                <td>{p.status === 'open' && d.may.work ? <ReasonAction label="Withdraw" placeholder="Why is it withdrawn?" onConfirm={(reason) => act('POST', `/promises/${text(p.id)}/withdraw`, { reason })} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {d.may.work ? (
          <div className="row">
            <CustomerPick customers={customers} value={promise.customerId} onChange={(v) => setPromise({ ...promise, customerId: v })} />
            <input type="date" aria-label="Promised for" value={promise.promisedDate} onChange={(e) => setPromise({ ...promise, promisedDate: e.target.value })} />
            <input type="text" aria-label="Promised amount" placeholder="₹" size={10} inputMode="decimal" value={promise.amount} onChange={(e) => setPromise({ ...promise, amount: e.target.value })} />
            <input type="text" aria-label="Promise note" placeholder="Who promised, how" size={24} value={promise.note} onChange={(e) => setPromise({ ...promise, note: e.target.value })} />
            <ActButton label="Note the promise" run={() => act('POST', '/promises', promise).then(() => setPromise({ customerId: '', promisedDate: '', amount: '', note: '' }))} />
          </div>
        ) : null}
        <p className="small muted">A receipt from the customer closes their open promise by itself.</p>
      </Card>

      <Card title="Post-dated cheques" wide>
        <table className="list">
          <thead><tr><th>Customer</th><th>Cheque</th><th>Bank</th><th>Dated</th><th className="num">Amount</th><th>Status</th><th /></tr></thead>
          <tbody>
            {d.cheques.map((c) => (
              <tr key={text(c.id)}>
                <td>{text(c.customer)}</td><td>{text(c.chequeNo)}</td><td>{text(c.bank)}</td><td>{text(c.chequeDate)}</td><td className="num">{rupees(text(c.amount))}</td>
                <td>{c.depositToday ? <Badge kind="info">Deposit today</Badge> : STATUS_WORDS[text(c.status)]}{c.receipt ? ` · ${text(c.receipt)}` : ''}</td>
                <td>
                  {d.may.work && c.status === 'held' ? (
                    <span className="row">
                      {c.depositToday ? <ActButton label="Deposited" run={() => act('POST', `/pdc-cheques/${text(c.id)}/deposit`)} /> : null}
                      <ReasonAction label="Cancel" placeholder="Why is it cancelled?" onConfirm={(reason) => act('POST', `/pdc-cheques/${text(c.id)}/cancel`, { reason })} />
                    </span>
                  ) : null}
                  {d.may.work && c.status === 'deposited' ? (
                    <span className="row">
                      <ActButton label="Cleared" kind="primary" run={() => act('POST', `/pdc-cheques/${text(c.id)}/clear`)} />
                      <ReasonAction label="Returned unpaid" kind="danger" placeholder="What did the bank say?" onConfirm={(reason) => act('POST', `/pdc-cheques/${text(c.id)}/return`, { reason })} />
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {d.may.work ? (
          <div className="row">
            <CustomerPick customers={customers} value={cheque.customerId} onChange={(v) => setCheque({ ...cheque, customerId: v })} />
            <input type="text" aria-label="Cheque number" placeholder="Cheque no." size={8} inputMode="numeric" value={cheque.chequeNo} onChange={(e) => setCheque({ ...cheque, chequeNo: e.target.value })} />
            <input type="text" aria-label="Bank" placeholder="Bank" size={14} value={cheque.bank} onChange={(e) => setCheque({ ...cheque, bank: e.target.value })} />
            <input type="date" aria-label="Cheque date" value={cheque.chequeDate} onChange={(e) => setCheque({ ...cheque, chequeDate: e.target.value })} />
            <input type="text" aria-label="Cheque amount" placeholder="₹" size={10} inputMode="decimal" value={cheque.amount} onChange={(e) => setCheque({ ...cheque, amount: e.target.value })} />
            <ActButton label="Add to the register" run={() => act('POST', '/pdc-cheques', cheque).then(() => setCheque({ customerId: '', chequeNo: '', bank: '', chequeDate: '', amount: '' }))} />
          </div>
        ) : null}
        <p className="small muted">A cleared cheque becomes a receipt, applied to the oldest unpaid invoices.</p>
      </Card>

      <Card title="Write-offs" wide>
        <table className="list">
          <thead><tr><th>Customer</th><th>Invoice</th><th className="num">Amount</th><th>Kind</th><th>Reason</th><th>Status</th><th /></tr></thead>
          <tbody>
            {d.writeoffs.map((w) => (
              <tr key={text(w.id)}>
                <td>{text(w.customer)}</td><td>{text(w.invoice)}</td><td className="num">{rupees(text(w.amount))}</td><td>{KIND_WORDS[text(w.kind)]}</td><td>{text(w.reason)}</td>
                <td>{w.status === 'pending' ? <Badge kind="warn">{STATUS_WORDS.pending}</Badge> : STATUS_WORDS[text(w.status)]}</td>
                <td>
                  {d.may.decide && w.status === 'pending' ? (
                    <span className="row">
                      <ActButton label="Approve" kind="primary" run={() => act('POST', `/writeoffs/${text(w.id)}/approve`)} />
                      <ReasonAction label="Refuse" kind="danger" placeholder="Why is it refused?" onConfirm={(reason) => act('POST', `/writeoffs/${text(w.id)}/refuse`, { reason })} />
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {d.may.work ? (
          <div className="row">
            <CustomerPick customers={customers} value={wo.customerId} onChange={(v) => setWo({ ...wo, customerId: v, invoiceId: '' })} />
            <InvoicePick customerId={wo.customerId} value={wo.invoiceId} onChange={(v) => setWo({ ...wo, invoiceId: v })} />
            <input type="text" aria-label="Write-off amount" placeholder="₹" size={8} inputMode="decimal" value={wo.amount} onChange={(e) => setWo({ ...wo, amount: e.target.value })} />
            <select aria-label="Kind" value={wo.kind} onChange={(e) => setWo({ ...wo, kind: e.target.value })}>
              {Object.entries(KIND_WORDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input type="text" aria-label="Write-off reason" placeholder="Reason" size={24} value={wo.reason} onChange={(e) => setWo({ ...wo, reason: e.target.value })} />
            <ActButton label="Write off" run={() => act('POST', '/writeoffs', wo).then(() => setWo({ customerId: '', invoiceId: '', amount: '', kind: 'bank_charges', reason: '' }))} />
          </div>
        ) : null}
        <p className="small muted">Up to {rupees(d.settings.writeoffLimit)} it is posted at once; above that the Owner approves. Each write-off goes to Tally as a journal.</p>
      </Card>

      <Card title="Interest on late payment" wide>
        <table className="list">
          <thead><tr><th>Customer</th><th>Invoice</th><th>From</th><th>To</th><th className="num">Days</th><th className="num">Rate %</th><th className="num">Amount due</th><th className="num">Interest</th><th>Status</th><th /></tr></thead>
          <tbody>
            {d.claims.map((k) => (
              <tr key={text(k.id)}>
                <td>{text(k.customer)}</td><td>{text(k.invoice)}</td><td>{text(k.fromDate)}</td><td>{text(k.toDate)}</td><td className="num">{text(k.days)}</td><td className="num">{text(k.rate)}</td>
                <td className="num">{rupees(text(k.principal))}</td><td className="num">{rupees(text(k.amount))}</td><td>{STATUS_WORDS[text(k.status)]}</td>
                <td>
                  <span className="row">
                    <a href={`/interest-claims/${text(k.id)}/working.pdf`}>Working (PDF)</a>
                    {d.may.decide && k.status === 'claimed' ? <ActButton label="Approve" kind="primary" run={() => act('POST', `/interest-claims/${text(k.id)}/approve`)} /> : null}
                    {d.may.decide && (k.status === 'claimed' || k.status === 'approved') ? <ReasonAction label="Waive" placeholder="Why is it waived?" onConfirm={(reason) => act('POST', `/interest-claims/${text(k.id)}/waive`, { reason })} /> : null}
                    {d.may.work && k.status === 'approved' ? <ReasonAction label="Settled" placeholder="How was it settled?" onConfirm={(reason) => act('POST', `/interest-claims/${text(k.id)}/settle`, { reason })} /> : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {d.may.work ? (
          <div className="row">
            <CustomerPick customers={customers} value={claim.customerId} onChange={(v) => setClaim({ ...claim, customerId: v, invoiceId: '' })} />
            <InvoicePick customerId={claim.customerId} value={claim.invoiceId} onChange={(v) => setClaim({ ...claim, invoiceId: v })} />
            <label className="small">Up to <input type="date" aria-label="Interest up to" value={claim.toDate} onChange={(e) => setClaim({ ...claim, toDate: e.target.value })} /></label>
            <ActButton label="Work out the interest" run={() => act('POST', '/interest-claims', claim).then(() => setClaim({ customerId: '', invoiceId: '', toDate: '' }))} />
          </div>
        ) : null}
        <p className="small muted">At {d.settings.interestRate}% a year from the due date to the day it was paid (or today). Send the working PDF; if the customer agrees, the interest is settled.</p>
      </Card>

      {d.may.hold ? (
        <Card title="Credit hold" wide>
          <div className="row">
            <CustomerPick customers={customers} value={hold.customerId} onChange={(v) => setHold({ customerId: v })} />
            <ReasonAction label="Put on credit hold" kind="danger" placeholder="Why? For example: 60 days overdue" onConfirm={(reason) => act('POST', `/collections/customers/${hold.customerId}/hold`, { reason })} />
          </div>
          <p className="small muted">A payment does not lift the hold by itself: the Owner lifts it on the customer’s page with a reason.</p>
        </Card>
      ) : null}
    </>
  );
}
