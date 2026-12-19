// Job work: jobs from confirmed M&G order lines, job-work orders to the vendor, the challan that sends the pieces, and
// receiving them back. The server checks every rule; weights and rates travel as text.

import { useEffect, useState } from 'react';
import { api, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, ListPage, ReasonAction, rupees } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';

const TONE: Record<string, 'plain' | 'ok' | 'off' | 'warn' | 'info'> = { draft: 'plain', sent: 'info', closed: 'ok', cancelled: 'off' };
const BASIS: Record<string, string> = { per_piece: '/pc', per_kg: '/kg', per_sq_inch: '/sq.inch' };
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

interface ToOrder { orderLineId: number; order: string; lineNo: number; product: string; processId: number; process: string; basis: string; rate: string | null; quantity: string; finishSize: string | null; deliveryDate: string | null }

function MakeOrder({ line, vendors }: { line: ToOrder; vendors: { id: number; name: string }[] }) {
  const [vendorId, setVendor] = useState('');
  const [rate, setRate] = useState(line.rate ?? '');
  const [returnBy, setReturnBy] = useState(inDays(7));
  const [problem, setProblem] = useState<string | null>(null);
  async function make() {
    setProblem(null);
    try {
      const r = await api<{ id: number }>('POST', '/job-work', { vendorId: vendorId ? Number(vendorId) : null, orderLineId: line.orderLineId, processId: line.processId, finishSize: line.finishSize, quantity: line.quantity, rate, returnBy });
      navigate(`/job-work/${r.id}`);
    } catch (err) {
      setProblem(message(err));
    }
  }
  return (
    <div className="row">
      <select aria-label="Vendor" value={vendorId} onChange={(e) => setVendor(e.target.value)}>
        <option value="">Vendor…</option>
        {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
      </select>
      <label className="small">₹ <input type="text" aria-label="Agreed rate" size={7} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /> {BASIS[line.basis]}</label>
      <label className="small">Back by <input aria-label="Return by" type="date" value={returnBy} onChange={(e) => setReturnBy(e.target.value)} /></label>
      <button type="button" className="primary" onClick={() => void make()}>Make the job-work order</button>
      <Problem message={problem} />
    </div>
  );
}

export function JobWorkScreen({ canCreate }: { canCreate: boolean }) {
  const [lines, setLines] = useState<ToOrder[]>([]);
  const [vendors, setVendors] = useState<{ id: number; name: string }[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [atVendor, setAtVendor] = useState<{ lineId: number; challan: string; vendor: string; piece: string; product: string; weightKg: string; daysOut: number; over300: boolean; rejected: boolean; returnBy: string; value: string | null }[]>([]);
  useEffect(() => {
    api<{ lines: ToOrder[] }>('GET', '/job-work/to-order').then((r) => setLines(r.lines)).catch(() => setLines([]));
    api<{ vendors: typeof vendors }>('GET', '/job-work/choices').then((r) => setVendors(r.vendors)).catch(() => setVendors([]));
    api<{ pieces: typeof atVendor }>('GET', '/job-work/at-vendor').then((r) => setAtVendor(r.pieces)).catch(() => setAtVendor([]));
  }, []);
  return (
    <>
      <p className="muted">
        Machining and grinding done by a vendor. Each confirmed order line ticked for M&G becomes a job; the job-work order goes to the vendor, the pieces go on a job-work challan and stay “At vendor” until they come back. <HowToButton slug="job-work" />
      </p>
      <Card title="Jobs to order" wide>
        {lines.length === 0 ? <p className="muted">No confirmed order line is waiting for job work.</p> : null}
        <ul className="plain-list">
          {lines.map((l) => (
            <li key={l.orderLineId}>
              <strong>{l.order}</strong> line {l.lineNo} · {l.product} · {l.process} · {l.quantity.replace(/\.0+$/, '')}{l.finishSize ? ` to ${l.finishSize}` : ''}{' '}
              {canCreate ? (open === l.orderLineId ? <MakeOrder line={l} vendors={vendors} /> : <button type="button" className="secondary" onClick={() => setOpen(l.orderLineId)}>Order it</button>) : null}
            </li>
          ))}
        </ul>
      </Card>
      <Card title="At the vendor" wide>
        {atVendor.length === 0 ? <p className="muted">Nothing is at a vendor.</p> : (
          <table className="list">
            <thead><tr><th>Piece</th><th>Vendor</th><th>Challan</th><th className="num">Kg</th><th className="num">Value</th><th className="num">Days out</th><th>Back by</th></tr></thead>
            <tbody>
              {atVendor.map((a) => (
                <tr key={a.lineId}>
                  <td><code>{a.piece}</code> <span className="small muted">{a.product}</span> {a.rejected ? <Badge kind="warn">rejected — rework</Badge> : null}</td>
                  <td>{a.vendor}</td>
                  <td>{a.challan}</td>
                  <td className="num">{a.weightKg}</td>
                  <td className="num">{a.value ? rupees(a.value) : '—'}</td>
                  <td className="num">{a.over300 ? <Badge kind="warn">{a.daysOut} — one-year rule</Badge> : a.daysOut}</td>
                  <td>{a.returnBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <ListPage<{ id: number; number: string | null; status: string; statusLabel: string; vendor: string; process: string; quantity: string; rate: string; rateBasis: string; returnBy: string; salesOrder: string | null; atVendor: number }>
        endpoint="/job-work"
        dataKey="orders"
        noun={['job-work order', 'job-work orders']}
        searchHint="Search by number, vendor or sales order"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'sent', label: 'With the vendor' }, { value: 'closed', label: 'All back' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'vendor', label: 'Vendor', render: (r) => r.vendor },
          { key: 'process', label: 'Process', render: (r) => `${r.process} · ${r.quantity.replace(/\.0+$/, '')}` },
          { key: 'rate', label: 'Rate', as: 'num', render: (r) => `${rupees(r.rate)}${BASIS[r.rateBasis] ?? ''}` },
          { key: 'so', label: 'For order', render: (r) => r.salesOrder ?? '—' },
          { key: 'back', label: 'Back by', as: 'line', render: (r) => r.returnBy },
          { key: 'at', label: 'At vendor', as: 'num', render: (r) => r.atVendor },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/job-work/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
      />
    </>
  );
}

interface Detail {
  order: { id: number; number: string | null; status: string; statusLabel: string; vendor: string; process: string; finishSize: string | null; quantity: string; rate: string; rateBasis: string; returnBy: string; note: string | null; statusReason: string | null; salesOrderId: number | null; salesOrder: string | null; lineNo: number | null; product: string | null; madeBy: string };
  lines: { id: number; challanId: number; challan: string; sentOn: string; piece: string; product: string; pieces: number; weightKg: string; backKg: string | null; rejected: boolean; rejectReason: string | null; jobCost: string | null; received: boolean; daysOut: number }[];
  free: { id: number; number: string; product: string; weightKg: string; lengthMm: string | null }[];
  may: { send: boolean; sendPieces: boolean; receive: boolean; cancel: boolean; print: boolean };
}

export function JobWorkViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [vehicle, setVehicle] = useState('');
  const [back, setBack] = useState<Record<number, string>>({});
  const load = () => api<Detail>('GET', `/job-work/${id}`).then((x) => (setD(x), setPicked([]))).catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const o = d.order;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted"><a href="/job-work" onClick={(e) => (e.preventDefault(), navigate('/job-work'))}>Job work</a></div>
          <h2>{o.number ? <code>{o.number}</code> : 'Draft job-work order'}</h2>
          <div><Badge kind={TONE[o.status] ?? 'plain'}>{o.statusLabel}</Badge> <span className="small muted">made by {o.madeBy}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="job-work" />
          {d.may.send ? (
            <ConfirmAction label="Send to the vendor" title="Send this job-work order?" description="It gets its number; then the pieces go on a job-work challan." confirmLabel="Yes, send it"
              onConfirm={() => api<{ number: string }>('POST', `/job-work/${id}/send`, {}).then(async (x) => (toast.success(`Job-work order ${x.number}.`), await load()))} />
          ) : null}
          {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/job-work/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      <Card title="The job" wide>
        <Facts>
          <Fact label="Vendor">{o.vendor}</Fact>
          <Fact label="Process">{o.process}{o.finishSize ? ` to ${o.finishSize}` : ''} · {o.quantity.replace(/\.0+$/, '')} at {rupees(o.rate)}{BASIS[o.rateBasis]}</Fact>
          {o.salesOrder ? <Fact label="For">{o.salesOrder} line {o.lineNo} · {o.product}</Fact> : null}
          <Fact label="Back by">{o.returnBy}</Fact>
          {o.statusReason ? <Fact label="Reason">{o.statusReason}</Fact> : null}
        </Facts>
      </Card>
      {d.may.sendPieces && d.free.length ? (
        <Card title="Send pieces on a job-work challan" wide>
          <div className="row">
            {d.free.map((p) => (
              <label key={p.id} className="small">
                <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((x) => x !== p.id))} /> {p.number} · {p.weightKg} kg{p.lengthMm ? ` · ${p.lengthMm} mm` : ''}
              </label>
            ))}
          </div>
          <div className="row">
            <input type="text" aria-label="Vehicle number" placeholder="Vehicle" value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
            <ActButton label="Make the job-work challan" kind="primary" run={() => api<{ number: string }>('POST', `/job-work/${id}/challan`, { pieceIds: picked, vehicleNo: vehicle || null }).then(async (x) => (toast.success(`Challan ${x.number}: the pieces are at the vendor.`), await load()))} />
          </div>
        </Card>
      ) : null}
      {d.lines.length ? (
        <Card title="Pieces sent" wide>
          <table className="list">
            <thead><tr><th>Challan</th><th>Piece</th><th className="num">Kg sent</th><th className="num">Kg back</th><th className="num">Job cost</th><th>Status</th></tr></thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.challan} <a className="small" href={`/job-work-challans/${l.challanId}/challan.pdf`} target="_blank" rel="noreferrer">PDF</a></td>
                  <td><code>{l.piece}</code> <span className="small muted">{l.product}</span></td>
                  <td className="num">{l.weightKg}</td>
                  <td className="num">{l.backKg ?? '—'}</td>
                  <td className="num">{l.jobCost ? rupees(l.jobCost) : '—'}</td>
                  <td>
                    {l.received ? 'Back in stock' : d.may.receive ? (
                      <span className="row">
                        {l.rejected ? <Badge kind="warn">Rejected: {l.rejectReason}</Badge> : null}
                        <input type="text" aria-label={`${l.piece} kg back`} placeholder="kg back" size={7} inputMode="decimal" value={back[l.id] ?? ''} onChange={(e) => setBack({ ...back, [l.id]: e.target.value })} />
                        <ActButton label="Received" run={() => api('POST', `/job-work-lines/${l.id}/receive`, { backKg: back[l.id] ?? '' }).then(load)} />
                        {!l.rejected ? <ReasonAction label="Rejected" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/job-work-lines/${l.id}/receive`, { rejected: true, reason }).then(load)} /> : null}
                      </span>
                    ) : `At vendor · ${l.daysOut} days`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
    </div>
  );
}
