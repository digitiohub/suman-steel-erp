// Phase 4a2 — the pipeline board and the sales reports. Every report is also an Excel file and a PDF with the same rows.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { Badge, FormField, rupees } from '../masters/kit';
import { ReportTable, type Report } from '../masters/report';
import { navigate } from '../router';
import { LostBox } from '../sales/common';
import { Card, Problem } from '../ui';

const date = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${iso}T00:00:00Z`));
interface DealCard { id: number; status: string; party: string; items: string; salesperson: string; received: string; quotationId: number | null; number: string | null; revision: number | null; quotationStatus: string | null; value: string | null; followUpOn: string | null; followUpLate: boolean | null; lostReason: string | null }

/** New → Quoted → Negotiation → Won move by themselves with the quotation; a card is dropped on Lost, with the reason. */
export function PipelineScreen() {
  const [mine, setMine] = useState('');
  const [columns, setColumns] = useState<{ key: string; label: string; cards: DealCard[] }[] | null>(null);
  const [reasons, setReasons] = useState<{ id: number; name: string }[]>([]);
  const [losing, setLosing] = useState<DealCard | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => api<{ columns: NonNullable<typeof columns> }>('GET', `/enquiries/pipeline?mine=${mine}`).then((r) => (setColumns(r.columns), setProblem(null))).catch((e) => setProblem(message(e))), [mine]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    api<{ lostReasons: typeof reasons }>('GET', '/enquiries/choices').then((c) => setReasons(c.lostReasons)).catch(() => undefined);
  }, []);
  const all = columns?.flatMap((c) => c.cards) ?? [];
  function drop(to: string, id: string) {
    setOver(null);
    const card = all.find((c) => String(c.id) === id);
    if (!card || card.status === to) return;
    if (to === 'lost' && card.status !== 'won') return setLosing(card);
    toast.error(to === 'lost' ? 'An accepted quotation is not lost.' : 'A card moves here by itself: when its quotation is sent, revised or accepted.');
  }
  // A quotation still a draft or prepared without being sent is closed from its own page.
  const endpoint = losing ? (losing.quotationId && ['prepared', 'sent'].includes(losing.quotationStatus!) ? `/quotations/${losing.quotationId}/lost` : `/enquiries/${losing.id}/lost`) : '';
  return (
    <section>
      <p className="muted">Cards move by themselves when a quotation is sent, revised or accepted. Drag one to Lost, or open it and press “Mark as lost”: the reason is always asked. Won and lost cards stay 30 days. <HowToButton slug="pipeline" /></p>
      <div className="row"><label className="filter"><span className="small muted">Whose</span><select value={mine} onChange={(e) => setMine(e.target.value)}><option value="">Everyone’s</option><option value="yes">Mine</option></select></label></div>
      <Problem message={problem} />
      {losing ? <Card title={`${losing.party}: why was it lost?`} wide><LostBox key={losing.id} endpoint={endpoint} reasons={reasons} openAtStart onDone={() => (setLosing(null), toast.success('Marked as lost.'), void load())} onCancel={() => setLosing(null)} /></Card> : null}
      {!columns ? <p className="muted">Loading…</p> : (
        <div className="grid gap-3 overflow-x-auto md:grid-cols-5">
          {columns.map((c) => (
            <div key={c.key} className={`card min-w-48${over === c.key ? ' ring-2' : ''}`} aria-label={c.label} onDragOver={(e) => (e.preventDefault(), setOver(c.key))} onDragLeave={() => setOver(null)} onDrop={(e) => (e.preventDefault(), drop(c.key, e.dataTransfer.getData('text/plain')))}>
              <h3>{c.label} <span className="muted">{c.cards.length}</span></h3>
              {c.cards.map((x) => (
                <div key={x.id} className="card" draggable={c.key !== 'won' && c.key !== 'lost'} onDragStart={(e) => e.dataTransfer.setData('text/plain', String(x.id))}>
                  <a href={`/enquiries/${x.id}`} draggable={false} onClick={(e) => (e.preventDefault(), navigate(`/enquiries/${x.id}`))}><strong>{x.party}</strong></a>
                  <div className="small">{x.items.split('\n')[0]}</div>
                  <div className="small">{x.value ? <strong>{rupees(x.value)}</strong> : <span className="muted">not quoted</span>}{x.number ? <span className="muted"> · {x.number}{x.revision ? `-R${x.revision}` : ''}</span> : null}</div>
                  <div className="small muted">{x.salesperson} · {date(x.received)}</div>
                  {x.followUpOn ? <Badge kind={x.followUpLate ? 'warn' : 'info'}>Follow up {date(x.followUpOn)}</Badge> : null}
                  {x.lostReason ? <Badge kind="off">{x.lostReason}</Badge> : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const REPORTS: [string, string][] = [['conversion', 'Enquiry to order'], ['months', 'Quotation value per month'], ['response', 'Time from enquiry to quotation'], ['lost', 'Lost: reasons and competitors'], ['customers', 'Top and quiet customers'], ['ads', 'Sources and Google Ads'], ['rfq', 'Vendor RFQ: who replies'], ['rfq-rates', 'Vendor RFQ: rate history']];
export function SalesReportsScreen({ owner }: { owner: boolean }) {
  const start = new URLSearchParams(window.location.search);
  const [name, setName] = useState(REPORTS.some(([k]) => k === start.get('report')) ? start.get('report')! : 'conversion');
  const [by, setBy] = useState('salesperson');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const query = new URLSearchParams({ ...(name === 'conversion' ? { by } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
  useEffect(() => {
    let live = true;
    setReport(null);
    api<Report>('GET', `/sales/reports/${name}?${query}`).then((r) => live && (setReport(r), setProblem(null))).catch((e) => live && setProblem(message(e)));
    return () => {
      live = false;
    };
  }, [name, query, again]);
  return (
    <section>
      <p><HowToButton slug="sales-reports" /></p>
      <div className="row">
        <label className="filter"><span className="small muted">Report</span><select name="report" value={name} onChange={(e) => setName(e.target.value)}>{REPORTS.map(([k, t]) => (<option key={k} value={k}>{t}</option>))}</select></label>
        {name === 'conversion' ? <label className="filter"><span className="small muted">By</span><select name="by" value={by} onChange={(e) => setBy(e.target.value)}><option value="salesperson">Salesperson</option><option value="customer">Customer</option><option value="grade">Grade</option><option value="source">Source</option></select></label> : null}
        <label className="filter"><span className="small muted">From</span><input type="date" name="from" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="filter"><span className="small muted">to</span><input type="date" name="to" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <Problem message={problem} />
      {report ? <ReportTable report={report} base={`/sales/reports/${name}`} query={query} /> : problem ? null : <p className="muted">Loading…</p>}
      {name === 'ads' && owner ? <AdsSpend onSaved={() => setAgain((n) => n + 1)} /> : null}
    </section>
  );
}

function AdsSpend({ onSaved }: { onSaved: () => void }) {
  const [data, setData] = useState<{ spend: { sourceId: number; source: string; month: string; amount: string }[]; sources: { id: number; name: string }[] } | null>(null);
  const [f, setF] = useState({ sourceId: '', month: '', amount: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const load = useCallback(() => api<NonNullable<typeof data>>('GET', '/sales/ads-spend').then((d) => (setData(d), setF((x) => ({ ...x, sourceId: x.sourceId || String(d.sources.find((s) => s.name === 'Google Ads')?.id ?? '') })))).catch((e) => toast.error(message(e))), []);
  useEffect(() => void load(), [load]);
  if (!data) return null;
  const save = () => api('PUT', '/sales/ads-spend', f).then(() => (setErrors({}), toast.success('Saved.'), setF({ ...f, amount: '' }), load(), onSaved())).catch((e) => (setErrors(e instanceof ApiError ? e.fields : {}), toast.error(message(e))));
  return (
    <Card title="What was spent on advertising" wide>
      <div className="row items-end">
        <FormField label="Source" error={errors.sourceId}><select name="adsSource" value={f.sourceId} onChange={(e) => setF({ ...f, sourceId: e.target.value })}>{data.sources.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}</select></FormField>
        <FormField label="Month" error={errors.month}><input type="month" name="adsMonth" value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} /></FormField>
        <FormField label="Amount (₹)" error={errors.amount}><input type="text" name="adsAmount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></FormField>
        <button type="button" className="primary" onClick={() => void save()}>Save the spend</button>
      </div>
      <ul>{data.spend.map((s) => (<li key={`${s.sourceId}${s.month}`}>{s.month} · {s.source} · {rupees(s.amount)}</li>))}</ul>
    </Card>
  );
}
