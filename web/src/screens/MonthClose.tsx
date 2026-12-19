// Closing a month in accounts. The server refuses any receipt, invoice, bill, note or payment dated in a closed month.

import { HowToButton } from '../howto/HowTo';
import { api } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { Badge, ReasonAction } from '../masters/kit';
import { Card, Problem } from '../ui';
import { useDoc } from './Dispatch';

interface Month { month: string; id: number | null; closedBy: string | null; closedAt: string | null; invoices: number; bills: number; openedAgain: string | null }
const name = (m: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m}-01T00:00:00Z`));

export function MonthCloseScreen() {
  const [d, problem, load] = useDoc<{ months: Month[]; may: { close: boolean; reopen: boolean } }>('/month-close');
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <>
      <p className="muted">After a month is closed, nothing is entered, posted or cancelled with a date in it: no receipt, invoice, credit note, vendor bill, debit note or payment. <HowToButton slug="month-close" /></p>
      <Card title="Months" wide>
        <div className="list-scroll">
          <table className="list">
            <thead><tr><th>Month</th><th>Status</th><th>Still to be posted</th><th /></tr></thead>
            <tbody>
              {d.months.map((m) => (
                <tr key={m.month}>
                  <td>{name(m.month)}</td>
                  <td>
                    {m.id ? <Badge kind="ok">Closed</Badge> : <Badge>Open</Badge>}{' '}
                    {m.id ? <span className="small muted">by {m.closedBy}, {new Date(m.closedAt!).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}</span> : m.openedAgain ? <span className="small muted">opened again: {m.openedAgain}</span> : null}
                  </td>
                  <td>{!m.id && m.invoices + m.bills > 0 ? <Badge kind="warn">{m.invoices} sales invoices, {m.bills} vendor bills</Badge> : '—'}</td>
                  <td>
                    {!m.id && d.may.close ? (
                      <ConfirmAction label="Close" title={`Close ${name(m.month)}?`} description={`Nothing more is entered or changed with a date in ${name(m.month)}. ${m.invoices + m.bills > 0 ? 'Some documents of this month are not posted yet: they will need a later date. ' : ''}Only an Owner can open it again.`} confirmLabel="Yes, close it"
                        onConfirm={() => api('POST', '/month-close', { month: m.month }).then(() => (toast.success(`${name(m.month)} is closed.`), load()))} />
                    ) : null}
                    {m.id && d.may.reopen ? <ReasonAction label="Open again" placeholder="Why?" onConfirm={(reason) => api('POST', `/month-close/${m.id}/reopen`, { reason }).then(load)} /> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
