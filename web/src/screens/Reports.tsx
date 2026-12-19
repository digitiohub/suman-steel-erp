// Reports (RP01, RP02, RP04–RP09): choose a report and a period, see it, export it to PDF or Excel. The server runs every
// report and checks who may see it; profit is for Owners only. Amounts come as exact decimal text.

import { useEffect, useState } from 'react';
import { api, message, plain } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ActButton, rupees } from '../masters/kit';
import { Card, Problem } from '../ui';

interface ReportInfo { name: string; title: string; about: string; option: { key: string; label: string; choices: [string, string][] } | null }
interface ReportData { title: string; about: string; from: string; to: string; columns: [string, string, string?][]; rows: Record<string, string | null>[]; totals: Record<string, string> | null }
type Summary = Record<string, string | number | boolean>;

const show = (v: string | null | undefined, kind?: string) => (v == null || v === '' ? '—' : kind === 'money' ? rupees(v) : v);

/** RP08: the morning summary. */
function MorningSummary() {
  const [s, setS] = useState<Summary | null>(null);
  useEffect(() => {
    api<{ summary: Summary }>('GET', '/reports/morning-summary').then((r) => setS(r.summary)).catch(() => setS(null));
  }, []);
  if (!s) return null;
  return (
    <Card title="This morning" wide>
      <p>
        Yesterday: sales {rupees(String(s.sales))} · receipts {rupees(String(s.receipts))} · payments {rupees(String(s.payments))}.
        Today: {s.toDispatch} challans ready to dispatch, {s.ordersDue} orders due. Overdue from customers: {rupees(String(s.overdue))}.
      </p>
      <p className="small muted">
        Stock alerts: {s.heldBars} bars held or returned for checking; {s.jobWorkOver300} pieces at a job-work vendor for 300 days or more. Approvals waiting: {s.approvalsWaiting}.
      </p>
      {Number(s.msmeLate) > 0 ? (
        <p className={s.march ? 'field-error' : 'small'}>
          {s.msmeLate} MSME {s.msmeLate === 1 ? 'bill is' : 'bills are'} past the days to pay{s.march ? ' — pay before 31 March: what is still unpaid then is added to the income of the year' : ''}. See the report “MSME dues”.
        </p>
      ) : null}
    </Card>
  );
}

export function ReportsScreen() {
  const [list, setList] = useState<ReportInfo[]>([]);
  const [name, setName] = useState('sales-register');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [option, setOption] = useState('');
  const [d, setD] = useState<ReportData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ reports: ReportInfo[] }>('GET', '/reports').then((r) => setList(r.reports)).catch((e) => setProblem(message(e)));
  }, []);
  const info = list.find((r) => r.name === name);
  const query = () => new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(info?.option && option ? { [info.option.key]: option } : {}) }).toString();
  const run = () =>
    api<ReportData>('GET', `/reports/${name}?${query()}`).then((r) => {
      setD(r);
      setProblem(null);
      setFrom(r.from);
      setTo(r.to);
    });

  return (
    <>
      <p className="muted">
        Registers, GST cross-checks to compare with Tally before filing, ageing, stock by HSN and profit. Choose a report and the dates. <HowToButton slug="reports" />
      </p>
      <MorningSummary />
      <Card title="Run a report" wide>
        <div className="row">
          <select aria-label="Report" value={name} onChange={(e) => (setName(e.target.value), setD(null))}>
            {list.map((r) => <option key={r.name} value={r.name}>{r.title}</option>)}
          </select>
          <label className="small">From <input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="small">To <input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {info?.option ? (
            <label className="small">
              {info.option.label}{' '}
              <select aria-label={info.option.label} value={option} onChange={(e) => setOption(e.target.value)}>
                {info.option.choices.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          ) : null}
          <ActButton label="Show" kind="primary" run={run} />
        </div>
        {info ? <p className="small muted">{plain(info.about)}</p> : null}
        <Problem message={problem} />
      </Card>
      {d ? (
        <Card title={`${d.title} · ${d.from} to ${d.to}`} wide>
          <p className="row">
            <a href={`/reports/${name}/report.pdf?${query()}`}>PDF</a>
            <a href={`/reports/${name}/export.xlsx?${query()}`}>Excel</a>
            <span className="small muted">{d.rows.length} rows</span>
          </p>
          <table className="list">
            <thead><tr>{d.columns.map(([l, k, kind]) => <th key={k} className={kind === 'money' || kind === 'kg' ? 'num' : undefined}>{l}</th>)}</tr></thead>
            <tbody>
              {d.rows.map((row, i) => (
                <tr key={i}>{d.columns.map(([, k, kind]) => <td key={k} className={kind === 'money' || kind === 'kg' ? 'num' : undefined}>{show(row[k], kind)}</td>)}</tr>
              ))}
              {d.totals ? (
                <tr className="total">{d.columns.map(([, k, kind], i) => <td key={k} className={kind === 'money' || kind === 'kg' ? 'num' : undefined}>{i === 0 ? 'Total' : show(d.totals![k], kind)}</td>)}</tr>
              ) : null}
            </tbody>
          </table>
          {!d.rows.length ? <p className="muted">Nothing in this period.</p> : null}
        </Card>
      ) : null}
    </>
  );
}
