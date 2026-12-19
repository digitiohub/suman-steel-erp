// One customer on one page: what they buy and at what rate, this year, what they owe, complaints, people, and when the
// next order should come. Read only; a part someone may not see elsewhere is not sent to them here.

import { useEffect, useState } from 'react';
import { api, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, rupees } from '../masters/kit';
import { BASIS_WORD } from '../sales/LineGrid';
import { Card, Problem } from '../ui';
import { day, go, useDoc } from './Dispatch';

interface Data {
  customer: { id: number; code: string; name: string; gstin: string | null; status: string; creditHold: boolean; oneChallanPerPo: boolean; graceDays: string | null; usualGraceDays: string; year: string };
  buys: { product: string; times: number; kg: string | null; mg: boolean; lastOn: string; lastRate: string | null; basis: string | null }[] | null;
  year: { quotations: number; accepted: number; orders: number; turnover: string } | null;
  money: { outstanding: string; overdue: string; oldestDays: number } | null;
  complaints: { id: number; status: string; reportedOn: string; description: string }[] | null;
  contacts: { name: string; designation: string | null; mobile: string | null; email: string | null; plant: string }[];
  next: { orders: number; lastOn: string; everyDays: number | null; nextOn: string | null; late: boolean } | null;
  may: { dispatchRule: boolean; graceDays: boolean };
}

export function Customer360Screen({ id }: { id: number }) {
  const [d, problem, load] = useDoc<Data>(`/customers/${id}/360`);
  const [rule, setRule] = useState(false);
  const [grace, setGrace] = useState('');
  useEffect(() => {
    if (!d) return;
    setRule(d.customer.oneChallanPerPo);
    setGrace(d.customer.graceDays ?? '');
  }, [d]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const c = d.customer;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go(`/customers/${id}`, 'Customer record')}</div>
          <h2>{c.name}</h2>
          <div><code>{c.code}</code> {c.creditHold ? <Badge kind="warn">Credit hold</Badge> : null} {c.status === 'active' ? null : <Badge kind="off">{c.status}</Badge>} {c.gstin ? <span className="small muted">GSTIN {c.gstin}</span> : null}</div>
        </div>
        <div className="view-actions"><HowToButton slug="customer-360" /></div>
      </div>
      {d.next || d.year || d.money ? (
        <Card title="At a glance" wide>
          <Facts>
            {d.money ? <Fact label="Owes now">{go(`/outstanding?customer=${id}`, rupees(d.money.outstanding))}{d.money.overdue !== '0.00' ? <> <Badge kind="warn">{rupees(d.money.overdue)} late, up to {d.money.oldestDays} days</Badge></> : null}</Fact> : null}
            {d.year ? <Fact label={`Sales ${c.year}`}>{rupees(d.year.turnover)} before GST</Fact> : null}
            {d.year ? <Fact label={`Quotations ${c.year}`}>{d.year.quotations}, of which {d.year.accepted} accepted · {d.year.orders} orders</Fact> : null}
            {d.next ? <Fact label="Next order expected">{d.next.nextOn ? <>about {day(d.next.nextOn)} — they order every {d.next.everyDays} days {d.next.late ? <Badge kind="warn">past: call them</Badge> : null}</> : `Too few orders to say; the last was on ${day(d.next.lastOn)}`}</Fact> : null}
          </Facts>
        </Card>
      ) : null}
      {d.buys ? (
        <Card title="What they buy" wide>
          <table className="list">
            <thead><tr><th>Product</th><th className="num">Times</th><th className="num">Kg</th><th>Last ordered</th><th className="num">Last rate</th></tr></thead>
            <tbody>
              {d.buys.map((b) => (
                <tr key={b.product}><td>{b.product} {b.mg ? <Badge>machined or ground</Badge> : null}</td><td className="num">{b.times}</td><td className="num">{b.kg ?? '—'}</td><td>{day(b.lastOn)}</td><td className="num">{b.lastRate ? `${rupees(b.lastRate)} ${BASIS_WORD[b.basis ?? '']?.replace('₹ ', '') ?? ''}` : '—'}</td></tr>
              ))}
            </tbody>
          </table>
          {d.buys.length === 0 ? <p className="muted">No confirmed order yet.</p> : null}
        </Card>
      ) : null}
      {d.complaints ? (
        <Card title="Complaints" wide>
          {d.complaints.length === 0 ? <p className="muted">None.</p> : <ul>{d.complaints.map((x) => <li key={x.id}>{go(`/complaints/${x.id}`, day(x.reportedOn))} · {x.description}</li>)}</ul>}
        </Card>
      ) : null}
      <Card title="People" wide>
        {d.contacts.length === 0 ? <p className="muted">No contact entered.</p> : (
          <ul>{d.contacts.map((k, i) => <li key={i}>{k.name}{k.designation ? `, ${k.designation}` : ''} · {k.plant}{k.mobile ? ` · ${k.mobile}` : ''}{k.email ? ` · ${k.email}` : ''}</li>)}</ul>
        )}
      </Card>
      <Card title="Sending goods" wide>
        <label><input type="checkbox" disabled={!d.may.dispatchRule} checked={rule} onChange={(e) => {
          const on = e.target.checked;
          setRule(on);
          api('PUT', `/customers/${id}/dispatch-rule`, { oneChallanPerPo: on }).then(() => (toast.success('Saved.'), load())).catch((err) => (setRule(!on), toast.error(message(err))));
        }} /> One challan for each purchase order of this customer (orders are never joined on one challan)</label>
      </Card>
      <Card title="Grace days" wide>
        <p className="muted">Days after the due date before an invoice of this customer counts as late. Empty takes the usual {c.usualGraceDays} days of the settings.</p>
        {d.may.graceDays ? (
          <div className="row">
            <input type="text" aria-label="Grace days of this customer" inputMode="numeric" size={4} value={grace} onChange={(e) => setGrace(e.target.value)} />
            <ActButton label="Save the grace days" run={() => api('PUT', `/customers/${id}/grace-days`, { graceDays: grace }).then(() => (toast.success('Saved.'), load()))} />
          </div>
        ) : <p>{c.graceDays ?? `${c.usualGraceDays} (usual)`}</p>}
      </Card>
    </div>
  );
}
