// A report as the server sends it (server/src/reports/report.ts): the same rows on the screen, in Excel and as PDF.

import { rupees } from './kit';

type Kind = 'text' | 'number' | 'rupees' | 'kg' | 'date' | 'percent';
export interface Report { title: string; note?: string; columns: { key: string; label: string; kind?: Kind }[]; rows: Record<string, string | number | null>[]; totals?: Record<string, string | number | null> }
const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
function show(v: string | number | null | undefined, kind: Kind = 'text'): string {
  if (v === null || v === undefined || v === '') return '';
  if (kind === 'rupees') return rupees(String(v));
  if (kind === 'percent') return `${v} %`;
  if (kind === 'date') return DATE.format(new Date(`${String(v).slice(0, 10)}T00:00:00Z`));
  return String(v);
}
const num = (k?: Kind) => (k && k !== 'text' && k !== 'date' ? 'num' : undefined);

export function ReportTable({ report, base, query }: { report: Report; base: string; query: string }) {
  return (
    <div className="card card-wide">
      <h3>{report.title}</h3>
      {report.note ? <p className="small muted">{report.note}</p> : null}
      <div className="row"><a className="button-link" href={`${base}/export.pdf?${query}`}>Download PDF</a><a className="button-link" href={`${base}/export.xlsx?${query}`}>Download Excel</a><span className="count small muted">{report.rows.length} {report.rows.length === 1 ? 'row' : 'rows'}</span></div>
      {report.rows.length === 0 ? <p className="muted">Nothing in this period.</p> : (
        <div className="overflow-x-auto">
          <table className="list" aria-label={report.title}>
            <thead><tr>{report.columns.map((c) => (<th key={c.key} className={num(c.kind)}>{c.label}{c.kind === 'kg' ? ' (kg)' : ''}</th>))}</tr></thead>
            <tbody>{report.rows.map((r, i) => (<tr key={i}>{report.columns.map((c) => (<td key={c.key} data-label={c.label} className={num(c.kind)}>{show(r[c.key], c.kind)}</td>))}</tr>))}</tbody>
            {report.totals ? <tfoot><tr>{report.columns.map((c) => (<td key={c.key} className={num(c.kind)}><strong>{show(report.totals![c.key], c.kind)}</strong></td>))}</tr></tfoot> : null}
          </table>
        </div>
      )}
    </div>
  );
}
