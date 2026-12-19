// Branches and the bars sent between them: a draft keeps its bars, sending it takes them off the racks, and the other
// branch takes each bar in on its own. The server checks every step.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ConfirmAction } from '../components/confirm';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';
import { day, Head, useDoc, Waiting, type Tone } from './Dispatch';

export interface Branch { id: number; name: string; address: string; gstin: string; state: string; isMain: boolean; isActive: boolean; statusReason: string | null; racks: number }

export function BranchesScreen() {
  const [d, problem, load] = useDoc<{ branches: Branch[]; may: { manage: boolean } }>('/branches');
  const empty = { id: 0, name: '', address: '', gstin: '' };
  const [f, setF] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  async function save() {
    setErrors({});
    try {
      await (f.id ? api('PUT', `/branches/${f.id}`, f) : api('POST', '/branches', f));
      toast.success('Branch saved.');
      setF(empty);
      await load();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      throw err;
    }
  }
  return (
    <>
      <p className="muted">Our godowns. Each rack belongs to one branch, so the stock on it does too. <HowToButton slug="branch-transfer" /></p>
      <Card title="Branches" wide>
        <table className="list">
          <thead><tr><th>Name</th><th>Address</th><th>GSTIN</th><th className="num">Racks</th><th /></tr></thead>
          <tbody>
            {d.branches.map((b) => (
              <tr key={b.id} className={b.isActive ? undefined : 'greyed'}>
                <td>{b.name} {b.isMain ? <Badge kind="info">Main godown</Badge> : null} {b.isActive ? null : <Badge kind="off" title={b.statusReason ?? undefined}>Closed</Badge>}</td>
                <td>{b.address}</td>
                <td><code>{b.gstin}</code> <span className="small muted">{b.state}</span></td>
                <td className="num">{b.racks}</td>
                <td>
                  {d.may.manage ? (
                    <span className="row">
                      <button type="button" className="link-button" onClick={() => setF({ id: b.id, name: b.name, address: b.address, gstin: b.gstin })}>Change</button>
                      {b.isActive && !b.isMain ? <ReasonAction label="Close" kind="danger" placeholder="Why is it closed?" onConfirm={(reason) => api('POST', `/branches/${b.id}/deactivate`, { reason }).then(load)} /> : null}
                      {!b.isActive ? <ActButton label="Open again" run={() => api('POST', `/branches/${b.id}/reactivate`, {}).then(load)} /> : null}
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small muted">Put a rack in a branch on the Racks page.</p>
      </Card>
      {d.may.manage ? (
        <Card title={f.id ? `Change ${f.name}` : 'Add a branch'} wide>
          <div className="fields">
            <FormField label="Name" required error={errors.name}><input type="text" name="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></FormField>
            <FormField label="Address" required error={errors.address}><input type="text" name="address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></FormField>
            <FormField label="GSTIN" required error={errors.gstin} hint="The one this branch works under."><input type="text" name="gstin" value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} /></FormField>
          </div>
          <div className="row">
            <ActButton label="Save the branch" kind="primary" run={save} />
            {f.id ? <button type="button" className="link-button" onClick={() => setF(empty)}>Cancel</button> : null}
          </div>
        </Card>
      ) : null}
    </>
  );
}

const TONE: Record<string, Tone> = { draft: 'plain', in_transit: 'info', received: 'ok', cancelled: 'off' };

export function TransfersScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">Bars moved between our own branches. Until the other branch takes a bar in, it shows as on the way and nobody can sell it. <HowToButton slug="branch-transfer" /></p>
      <ListPage<{ id: number; number: string | null; status: string; statusLabel: string; fromBranch: string; toBranch: string; dispatchedOn: string | null; expectedOn: string | null; vehicleNo: string | null; ewayBillNo: string | null; ewayValidTo: string | null; bars: number; toReceive: number; weightKg: string | null; late: boolean; short: boolean; ewayExpiring: boolean }>
        endpoint="/branch-transfers"
        dataKey="transfers"
        noun={['transfer', 'transfers']}
        searchHint="Search by number, branch or vehicle"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'draft', label: 'Draft' }, { value: 'in_transit', label: 'On the way' }, { value: 'delayed', label: 'Late' }, { value: 'short', label: 'A bar is missing' }, { value: 'eway', label: 'e-Way bill running out' }, { value: 'received', label: 'Received' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'way', label: 'From → to', render: (r) => `${r.fromBranch} → ${r.toBranch}` },
          { key: 'sent', label: 'Sent', as: 'line', render: (r) => day(r.dispatchedOn) },
          { key: 'due', label: 'Expected', as: 'line', render: (r) => <>{day(r.expectedOn)} {r.late ? <Badge kind="warn">late</Badge> : null}</> },
          { key: 'bars', label: 'Bars', as: 'num', render: (r) => (r.toReceive ? `${r.bars} (${r.toReceive} to come)` : r.bars) },
          { key: 'kg', label: 'Kg', as: 'num', render: (r) => r.weightKg ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <><Badge kind={TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> {r.short ? <Badge kind="warn">bar missing</Badge> : null} {r.ewayExpiring ? <Badge kind="warn">e-way bill ends {day(r.ewayValidTo)}</Badge> : null}</> },
        ]}
        open={(r) => `/branch-transfers/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/branch-transfers/new')}>Send bars to a branch</button> : null}
      />
    </>
  );
}

const noTransport = { expectedOn: '', vehicleNo: '', ewayBillNo: '', ewayValidTo: '', note: '' };
type Transport = typeof noTransport;
const FIELDS: [keyof Transport, string, 'text' | 'date'][] = [['expectedOn', 'Should arrive on', 'date'], ['vehicleNo', 'Vehicle number', 'text'], ['ewayBillNo', 'e-Way bill (12 digits)', 'text'], ['ewayValidTo', 'e-Way bill valid to', 'date'], ['note', 'Note', 'text']];
const orNull = (t: Transport) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v || null]));
function TransportFields({ t, set, errors }: { t: Transport; set: (t: Transport) => void; errors: Record<string, string> }) {
  return (
    <div className="fields">
      {FIELDS.map(([k, label, type]) => (
        <FormField key={k} label={label} error={errors[k]}><input type={type} name={k} value={t[k]} onChange={(e) => set({ ...t, [k]: e.target.value })} /></FormField>
      ))}
    </div>
  );
}

interface Bar { id: number; number: string; product: string; lengthMm: string | null; weightKg: string; rack: string }
export function TransferFormScreen({ id }: { id?: number }) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [f, setF] = useState({ fromBranchId: '', toBranchId: '' });
  const [t, setT] = useState(noTransport);
  const [bars, setBars] = useState<Bar[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [q, setQ] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ branches: Branch[] }>('GET', '/branches').then((r) => setBranches(r.branches.filter((b) => b.isActive))).catch((e) => setProblem(message(e)));
    if (id) {
      api<TransferDetail>('GET', `/branch-transfers/${id}`).then((d) => {
        setF({ fromBranchId: String(d.transfer.fromBranchId), toBranchId: String(d.transfer.toBranchId) });
        setT(transportOf(d.transfer));
        setPicked(d.lines.map((l) => l.pieceId));
      }).catch((e) => setProblem(message(e)));
    }
  }, [id]);
  useEffect(() => {
    if (!f.fromBranchId) return setBars([]);
    let live = true;
    const h = setTimeout(() => {
      api<{ bars: Bar[] }>('GET', `/branch-transfers/bars?branchId=${f.fromBranchId}&q=${encodeURIComponent(q.trim())}${id ? `&transferId=${id}` : ''}`).then((r) => live && setBars(r.bars)).catch(() => live && setBars([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [f.fromBranchId, q, id]);
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const body = { fromBranchId: Number(f.fromBranchId) || null, toBranchId: Number(f.toBranchId) || null, ...orNull(t), pieceIds: picked };
      const r = await (id ? api<{ id: number }>('PUT', `/branch-transfers/${id}`, body) : api<{ id: number }>('POST', '/branch-transfers', body));
      navigate(`/branch-transfers/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  const branchBox = (k: 'fromBranchId' | 'toBranchId', label: string) => (
    <FormField label={label} required error={errors[k]}>
      <select name={k} value={f[k]} onChange={(e) => (setF({ ...f, [k]: e.target.value }), k === 'fromBranchId' ? setPicked([]) : undefined)}>
        <option value="">Choose…</option>
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </FormField>
  );
  return (
    <section className="card card-wide">
      <p><HowToButton slug="branch-transfer" /></p>
      <Section title="From and to">{branchBox('fromBranchId', 'Sending branch')}{branchBox('toBranchId', 'Receiving branch')}</Section>
      <Section title="Transport" aside="Can be filled in later"><TransportFields t={t} set={setT} errors={errors} /></Section>
      <Section title="Bars to send" aside={`${picked.length} ticked`}>
        {errors.pieceIds ? <p className="field-error">{errors.pieceIds}</p> : null}
        {f.fromBranchId ? (
          <>
            <input type="search" aria-label="Search the bars" placeholder="Bar number, grade or size" value={q} onChange={(e) => setQ(e.target.value)} />
            <table className="list">
              <thead><tr><th aria-label="Send" /><th>Bar</th><th>Product</th><th className="num">Length</th><th className="num">Kg</th><th>Rack</th></tr></thead>
              <tbody>
                {bars.map((b) => (
                  <tr key={b.id}>
                    <td><input type="checkbox" aria-label={`Send ${b.number}`} checked={picked.includes(b.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, b.id] : picked.filter((x) => x !== b.id))} /></td>
                    <td><code>{b.number}</code></td><td>{b.product}</td><td className="num">{b.lengthMm ?? '—'}</td><td className="num">{b.weightKg}</td><td>{b.rack}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {bars.length === 0 ? <p className="muted">No free bar in Main stock here matches.</p> : null}
          </>
        ) : <p className="muted">Choose the sending branch first.</p>}
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the draft — the bars are kept</button>
        <button type="button" className="link-button" onClick={() => navigate('/branch-transfers')}>Cancel</button>
      </div>
    </section>
  );
}

interface TransferDetail {
  transfer: { id: number; number: string | null; status: string; statusLabel: string; fromBranchId: number; fromBranch: string; toBranchId: number; toBranch: string; toAddress: string; expectedOn: string | null; dispatchedOn: string | null; transporterId: number | null; transporter: string | null; vehicleNo: string | null; ewayBillNo: string | null; ewayValidTo: string | null; note: string | null; statusReason: string | null; madeBy: string; dispatchedBy: string | null; value: string | null; problems: string[]; late: boolean };
  lines: { id: number; pieceId: number; number: string; product: string; heatNo: string | null; lengthMm: string | null; pieces: number; weightKg: string; value: string | null; fromRack: string | null; toRack: string | null; receivedBy: string | null; missing: boolean; missingNote: string | null }[];
  racks: { id: number; code: string }[];
  may: { edit: boolean; dispatch: boolean; cancel: boolean; receive: boolean; transport: boolean; print: boolean };
}
const transportOf = (t: TransferDetail['transfer']): Transport => ({ expectedOn: t.expectedOn ?? '', vehicleNo: t.vehicleNo ?? '', ewayBillNo: t.ewayBillNo ?? '', ewayValidTo: t.ewayValidTo ?? '', note: t.note ?? '' });

/** One bar taken in, or reported missing. */
function TakeIn({ line, racks, url, done }: { line: TransferDetail['lines'][number]; racks: { id: number; code: string }[]; url: string; done: () => Promise<void> }) {
  const [rack, setRack] = useState('');
  const [note, setNote] = useState<string | null>(null);
  return (
    <span className="row">
      <select aria-label={`Rack for ${line.number}`} value={rack} onChange={(e) => setRack(e.target.value)}>
        <option value="">Rack…</option>
        {racks.map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
      </select>
      <ActButton label="Received" kind="primary" run={() => api('POST', `${url}/receive`, { lineId: line.id, rackId: rack ? Number(rack) : null }).then(done)} />
      {line.missing ? null : note === null ? (
        <button type="button" className="link-button" onClick={() => setNote('')}>It did not come</button>
      ) : (
        <>
          <input type="text" aria-label={`What is known about ${line.number}`} placeholder="What is known about it" size={24} value={note} onChange={(e) => setNote(e.target.value)} />
          <ActButton label="Report it missing" kind="danger" run={() => api('POST', `${url}/missing`, { lineId: line.id, note }).then(done)} />
        </>
      )}
    </span>
  );
}

export function TransferViewScreen({ id }: { id: number }) {
  const url = `/branch-transfers/${id}`;
  const [d, problem, load] = useDoc<TransferDetail>(url);
  const [t, setT] = useState(noTransport);
  useEffect(() => {
    if (d) setT(transportOf(d.transfer));
  }, [d?.transfer.id, d?.transfer.status]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const x = d.transfer;
  return (
    <div className="view">
      <Head back={['/branch-transfers', 'Branch transfers']} title={x.number ? <code>{x.number}</code> : 'Draft transfer'} badge={x.statusLabel} tone={TONE[x.status] ?? 'plain'} sub={`made by ${x.madeBy}${x.dispatchedBy ? `, sent by ${x.dispatchedBy}` : ''}`} slug="branch-transfer">
        {d.may.dispatch ? (
          <ConfirmAction label="Send the bars" title="Send these bars?" description="The transfer gets its number and the bars leave the racks here. They show as on the way until the other branch takes each one in. The Owner is told." confirmLabel="Yes, send them"
            onConfirm={() => api<{ number: string }>('POST', `${url}/dispatch`, {}).then(async (r) => (toast.success(`Transfer ${r.number} is on the way.`), await load()))} />
        ) : null}
        {d.may.edit ? <button type="button" className="secondary" onClick={() => navigate(`${url}/edit`)}>Change the bars</button> : null}
        {d.may.print ? <a className="button-link secondary" href={`${url}/transfer.pdf`} target="_blank" rel="noreferrer">Print (PDF)</a> : null}
        {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `${url}/cancel`, { reason }).then(load)} /> : null}
      </Head>
      {x.status === 'draft' ? <Waiting title="Before it can be sent" items={x.problems} /> : null}
      <Card title="The transfer" wide>
        <Facts>
          <Fact label="From → to">{x.fromBranch} → {x.toBranch}</Fact>
          <Fact label="Goes to">{x.toAddress}</Fact>
          <Fact label="Sent">{day(x.dispatchedOn)}</Fact>
          <Fact label="Expected">{day(x.expectedOn)} {x.late ? <Badge kind="warn">late</Badge> : null}</Fact>
          <Fact label="Transport">{[x.transporter, x.vehicleNo, x.ewayBillNo ? `e-way ${x.ewayBillNo}${x.ewayValidTo ? ` to ${day(x.ewayValidTo)}` : ''}` : null].filter(Boolean).join(' · ') || '—'}</Fact>
          {x.value ? <Fact label="Value at cost">{rupees(x.value)}</Fact> : null}
          {x.note ? <Fact label="Note">{x.note}</Fact> : null}
          {x.statusReason ? <Fact label="Reason">{x.statusReason}</Fact> : null}
        </Facts>
        <table className="list">
          <thead><tr><th>Bar</th><th>Product</th><th>Heat</th><th className="num">Length</th><th className="num">Pcs</th><th className="num">Kg</th><th>Rack before</th><th>{x.status === 'in_transit' ? 'Take it in' : 'Rack now'}</th></tr></thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td><code>{l.number}</code> {l.missing && !l.receivedBy ? <><Badge kind="warn">Missing</Badge> <span className="small muted">{l.missingNote}</span></> : null}</td>
                <td>{l.product}</td><td>{l.heatNo ?? '—'}</td><td className="num">{l.lengthMm ?? '—'}</td><td className="num">{l.pieces}</td><td className="num">{l.weightKg}</td><td>{l.fromRack ?? '—'}</td>
                <td>{l.receivedBy ? `${l.toRack} · ${l.receivedBy}` : d.may.receive ? <TakeIn line={l} racks={d.racks} url={url} done={load} /> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {d.may.transport ? (
        <Card title="Transport and e-way bill" wide>
          <TransportFields t={t} set={setT} errors={{}} />
          <ActButton label="Save the transport" run={() => api('POST', `${url}/transport`, { ...orNull(t), transporterId: x.transporterId }).then(load)} />
        </Card>
      ) : null}
    </div>
  );
}
