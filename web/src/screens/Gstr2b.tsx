// The GSTR-2B file of the GST portal beside our purchase bills: what matches, what differs, what is missing on either side.

import { useEffect, useState } from 'react';
import { api, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, rupees } from '../masters/kit';
import { Card, Problem } from '../ui';
import { day, go } from './Dispatch';
import { readBase64 } from './Import';

interface Data {
  month: string | null;
  files: { month: string; fileName: string; importedBy: string; importedOn: string; invoices: number }[];
  rows: { result: string; resultLabel: string; gstin: string; supplier: string | null; invoiceNo: string; invoiceDate: string | null; billId: number | null; billNo: string | null; portalTaxable: string | null; portalGst: string | null; billTaxable: string | null; billGst: string | null }[];
  counts: { key: string; label: string; n: number }[];
  may: { import: boolean };
}
const MEANS: Record<string, string> = {
  differs: 'The value or the GST is not the same: ask the vendor, or correct with a debit note.', no_bill: 'The vendor filed it but no bill is entered here: is a bill missing?',
  not_on_portal: 'The vendor has not filed it: do not claim this GST yet, and remind the vendor.', matched: 'Same value and same GST on both sides.',
};
const pair = (a: string | null, b: string | null) => <>{a ? rupees(a) : '—'}<div className="small muted">{b ? rupees(b) : '—'}</div></>;

export function Gstr2bScreen() {
  const [month, setMonth] = useState('');
  const [d, setD] = useState<Data | null>(null);
  const [show, setShow] = useState('differs');
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = (m: string) => api<Data>('GET', `/gst-check${m ? `?month=${m}` : ''}`).then((r) => {
    setD(r);
    setProblem(null);
    setMonth(m || r.month || '');
    setShow(r.counts.find((c) => c.n > 0)?.key ?? 'differs');
  }).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load('');
  }, []);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const loaded = d.files.find((f) => f.month === month);
  return (
    <>
      <p className="muted">Compare what your vendors filed on the GST portal with the bills entered here, before you claim the GST. <HowToButton slug="gstr-2b" /></p>
      <Card title="Month" wide>
        <div className="row">
          <label className="small">Month <input type="month" aria-label="Month" value={month} onChange={(e) => (setMonth(e.target.value), e.target.value ? void load(e.target.value) : undefined)} /></label>
          {d.may.import ? (
            <>
              <input type="file" aria-label="GSTR-2B file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <ActButton label="Load the file" kind="primary" run={async () => {
                if (!file) throw new Error('Choose the Excel file you downloaded from the portal.');
                const r = await api<{ invoices: number }>('POST', '/gst-check', { month, fileName: file.name, fileBase64: await readBase64(file) });
                toast.success(`${r.invoices} invoices read.`);
                await load(month);
              }} />
            </>
          ) : null}
        </div>
        <p className="small muted">{loaded ? `${loaded.fileName}: ${loaded.invoices} invoices, loaded by ${loaded.importedBy} on ${day(loaded.importedOn)}. Loading the month again replaces it.` : 'No file is loaded for this month yet. On the portal: GSTR-2B → Download → Excel.'}</p>
        <Problem message={problem} />
      </Card>
      {loaded ? (
        <Card title="The check" wide>
          <nav className="chips" aria-label="Result">
            {d.counts.map((c) => <button key={c.key} type="button" className={c.key === show ? 'primary' : 'secondary'} aria-pressed={c.key === show} onClick={() => setShow(c.key)}>{c.label} ({c.n})</button>)}
            <a className="button-link" href={`/gst-check/export.xlsx?month=${month}`}>Export to Excel</a>
          </nav>
          <p className="small muted">{MEANS[show]}</p>
          <table className="list">
            <thead><tr><th>Vendor</th><th>Invoice</th><th>Date</th><th>Our bill</th><th className="num">Value: portal / ours</th><th className="num">GST: portal / ours</th></tr></thead>
            <tbody>
              {d.rows.filter((r) => r.result === show).map((r, i) => (
                <tr key={i}>
                  <td>{r.supplier ?? '—'} <div className="small muted">{r.gstin}</div></td><td>{r.invoiceNo}</td><td>{day(r.invoiceDate)}</td>
                  <td>{r.billId ? go(`/purchase-bills/${r.billId}`, r.billNo) : <Badge kind="warn">none</Badge>}</td>
                  <td className="num">{pair(r.portalTaxable, r.billTaxable)}</td><td className="num">{pair(r.portalGst, r.billGst)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.rows.some((r) => r.result === show) ? null : <p className="muted">None.</p>}
        </Card>
      ) : null}
    </>
  );
}
