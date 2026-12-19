// Customer complaints: recorded against an invoice (or opened by a shortage on delivery), material received back into
// "Returned — QC", inspected by quality, settled by a credit note or a free replacement challan, and closed with its case,
// root cause and profit or loss. The server checks every rule.

import { useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, ReasonAction, rupees, Section } from '../masters/kit';
import { navigate } from '../router';
import { Card, Problem } from '../ui';
import { siteLabel, useSites } from '../sales/sites';

const TONE: Record<string, 'plain' | 'ok' | 'off' | 'warn' | 'info'> = { open: 'warn', inspected: 'info', closed: 'ok', cancelled: 'off' };
const go = (to: string, text: string) => (
  <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>
    {text}
  </a>
);

export function ComplaintsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        What a customer reports after delivery. Material that comes back waits in “Returned — QC” until quality inspects it; the credit note or the free replacement follows the inspection; the complaint closes with its root cause and its profit or loss. <HowToButton slug="complaint" />
      </p>
      <ListPage<{ id: number; status: string; statusLabel: string; kindLabel: string; source: string; customer: string; against: string | null; description: string; reportedOn: string; caseCode: string | null; net: string | null }>
        endpoint="/complaints"
        dataKey="complaints"
        noun={['complaint', 'complaints']}
        searchHint="Search by customer, invoice or what was reported"
        filters={[{ key: 'status', label: 'Status', options: [{ value: '', label: 'All' }, { value: 'open', label: 'Waiting for inspection' }, { value: 'inspected', label: 'Inspected' }, { value: 'closed', label: 'Closed' }, { value: 'cancelled', label: 'Cancelled' }] }]}
        dateFilters={[{ key: 'from', label: 'From' }, { key: 'to', label: 'To' }]}
        columns={[
          { key: 'on', label: 'Reported', as: 'line', render: (r) => r.reportedOn },
          { key: 'customer', label: 'Customer', render: (r) => r.customer },
          { key: 'against', label: 'Invoice / challan', render: (r) => r.against ?? '—' },
          { key: 'what', label: 'What', render: (r) => `${r.kindLabel}: ${r.description}${r.source === 'delivery_shortage' ? ' (from delivery)' : ''}` },
          { key: 'case', label: 'Case', render: (r) => r.caseCode ?? '—' },
          { key: 'net', label: 'Profit / loss', as: 'num', render: (r) => (r.net === null ? '—' : rupees(r.net)) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={TONE[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
        ]}
        open={(r) => `/complaints/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        actions={canCreate ? <button type="button" className="primary" onClick={() => navigate('/complaints/new')}>Record a complaint</button> : null}
      />
    </>
  );
}

export function ComplaintFormScreen() {
  const sites = useSites();
  const [siteId, setSite] = useState('');
  const [invoices, setInvoices] = useState<{ id: number; number: string; invoiceDate: string }[]>([]);
  const [f, setF] = useState({ invoiceId: '', kind: 'quality', description: '', reportedOn: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!siteId) return setInvoices([]);
    api<{ invoices: typeof invoices }>('GET', `/complaints/invoices?siteId=${siteId}`).then((r) => setInvoices(r.invoices)).catch(() => setInvoices([]));
  }, [siteId]);
  if (!sites) return <Problem message="Loading…" />;
  async function save() {
    setErrors({});
    setProblem(null);
    try {
      const r = await api<{ id: number }>('POST', '/complaints', { customerSiteId: Number(siteId) || null, invoiceId: f.invoiceId ? Number(f.invoiceId) : null, kind: f.kind, description: f.description, reportedOn: f.reportedOn || null });
      navigate(`/complaints/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    }
  }
  return (
    <section className="card card-wide">
      <p><HowToButton slug="complaint" /></p>
      <Section title="The complaint">
        <FormField label="Customer and plant" required error={errors.customerSiteId}>
          <select name="customerSiteId" value={siteId} onChange={(e) => setSite(e.target.value)}>
            <option value="">Choose…</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}
          </select>
        </FormField>
        <FormField label="Invoice" error={errors.invoiceId} hint="The credit note, if any, is made from this invoice.">
          <select name="invoiceId" value={f.invoiceId} onChange={(e) => setF({ ...f, invoiceId: e.target.value })}>
            <option value="">Not known yet</option>
            {invoices.map((i) => <option key={i.id} value={i.id}>{i.number} of {i.invoiceDate}</option>)}
          </select>
        </FormField>
        <FormField label="Kind" required error={errors.kind}>
          <select name="kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            <option value="quality">Quality</option>
            <option value="short_weight">Short weight or quantity</option>
            <option value="wrong_size">Wrong size</option>
            <option value="wrong_grade">Wrong grade</option>
            <option value="damage">Damage</option>
            <option value="other">Other</option>
          </select>
        </FormField>
        <FormField label="Reported on" error={errors.reportedOn}><input type="date" name="reportedOn" value={f.reportedOn} onChange={(e) => setF({ ...f, reportedOn: e.target.value })} /></FormField>
        <FormField label="What the customer reports" required error={errors.description} wide>
          <textarea name="description" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </FormField>
      </Section>
      <Problem message={problem} />
      <div className="row">
        <button type="button" className="primary" onClick={() => void save()}>Save the complaint</button>
        <button type="button" className="link-button" onClick={() => navigate('/complaints')}>Cancel</button>
      </div>
    </section>
  );
}

interface Detail {
  complaint: { id: number; status: string; statusLabel: string; kindLabel: string; source: string; customerSiteId: number; customer: string; plant: string; invoiceId: number | null; invoice: string | null; challanId: number | null; challan: string | null; description: string; reportedOn: string; decision: string | null; inspectionNote: string | null; inspectedBy: string | null; caseCode: string | null; caseTitle: string | null; caseSteps: string | null; extraCost: string; vendorRecovery: string; rootCause: string | null; statusReason: string | null; madeBy: string; closedBy: string | null };
  returns: { id: number; piece: string; product: string; pieces: number; weightKg: string; rack: string; outcome: string | null }[];
  returnable: { pieceId: number; piece: string; product: string; pieces: number; weightKg: string }[];
  creditNotes: { id: number; number: string | null; status: string; total: string }[];
  challans: { id: number; number: string | null; status: string }[];
  result: { credit: string; replacement: string; extra: string; recovery: string; net: string } | null;
  cases: { code: string; title: string; steps: string }[];
  racks: { id: number; code: string; name: string }[];
  may: { receive: boolean; inspect: boolean; decideReturn: boolean; update: boolean; creditNote: boolean; replacement: boolean; close: boolean; cancel: boolean };
}

export function ComplaintViewScreen({ id }: { id: number }) {
  const [d, setD] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [recv, setRecv] = useState({ pieceId: '', weightKg: '', rackId: '' });
  const [insp, setInsp] = useState({ decision: 'accepted', note: '' });
  const [set, setSet] = useState({ caseCode: '', extraCost: '', vendorRecovery: '', rootCause: '' });
  const load = () =>
    api<Detail>('GET', `/complaints/${id}`)
      .then((x) => (setD(x), setSet({ caseCode: x.complaint.caseCode ?? '', extraCost: x.complaint.extraCost, vendorRecovery: x.complaint.vendorRecovery, rootCause: x.complaint.rootCause ?? '' })))
      .catch((e) => setProblem(message(e)));
  useEffect(() => {
    void load();
  }, [id]);
  if (!d) return <Problem message={problem ?? 'Loading…'} />;
  const c = d.complaint;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">{go('/complaints', 'Complaints')}</div>
          <h2>Complaint {c.id} — {c.customer}</h2>
          <div><Badge kind={TONE[c.status] ?? 'plain'}>{c.statusLabel}</Badge> <span className="small muted">recorded by {c.madeBy}{c.inspectedBy ? `, inspected by ${c.inspectedBy}` : ''}{c.closedBy ? `, closed by ${c.closedBy}` : ''}</span></div>
        </div>
        <div className="view-actions">
          <HowToButton slug="complaint" />
          {d.may.creditNote ? <button type="button" className="secondary" onClick={() => navigate(`/credit-notes/new?invoice=${c.invoiceId}&complaint=${c.id}`)}>Make the credit note</button> : null}
          {d.may.replacement ? <button type="button" className="secondary" onClick={() => navigate(`/challans/new?site=${c.customerSiteId}&complaint=${c.id}`)}>Make the replacement challan</button> : null}
          {d.may.close ? <ActButton label="Close the complaint" kind="primary" run={() => api('POST', `/complaints/${id}/close`, {}).then(load)} /> : null}
          {d.may.cancel ? <ReasonAction label="Cancel" kind="danger" placeholder="Why?" onConfirm={(reason) => api('POST', `/complaints/${id}/cancel`, { reason }).then(load)} /> : null}
        </div>
      </div>
      <Problem message={problem} />
      <Card title="The complaint" wide>
        <Facts>
          <Fact label="Customer">{c.customer} · {c.plant}</Fact>
          <Fact label="Against">{c.invoice ? go(`/invoices/${c.invoiceId}`, `Invoice ${c.invoice}`) : c.challan ? go(`/challans/${c.challanId}`, `Challan ${c.challan}`) : '—'}</Fact>
          <Fact label="Reported">{c.reportedOn}{c.source === 'delivery_shortage' ? ' — opened by the shortage reported on delivery' : ''}</Fact>
          <Fact label="What">{c.kindLabel}: {c.description}</Fact>
          {c.decision ? <Fact label="Inspection">{c.decision === 'accepted' ? 'Accepted' : 'Rejected'} — {c.inspectionNote}</Fact> : null}
          {c.caseTitle ? <Fact label="Settled as">{c.caseCode}: {c.caseTitle}</Fact> : null}
          {c.rootCause ? <Fact label="Root cause">{c.rootCause}</Fact> : null}
          {c.statusReason ? <Fact label="Reason">{c.statusReason}</Fact> : null}
        </Facts>
        {d.result ? (
          <p>
            Credit notes {rupees(d.result.credit)} · free replacement {rupees(d.result.replacement)} · extra costs {rupees(d.result.extra)} · recovered from the vendor {rupees(d.result.recovery)} · <strong>Profit / loss {rupees(d.result.net)}</strong>
          </p>
        ) : null}
      </Card>
      <Card title="Material back from the customer" wide>
        {d.returns.length ? (
          <table className="list">
            <thead><tr><th>Piece</th><th>Product</th><th className="num">Kg</th><th>Rack</th><th>Decision</th></tr></thead>
            <tbody>
              {d.returns.map((r) => (
                <tr key={r.id}>
                  <td><code>{r.piece}</code></td>
                  <td>{r.product}</td>
                  <td className="num">{r.weightKg}</td>
                  <td>{r.rack}</td>
                  <td>
                    {r.outcome ? (r.outcome === 'to_stock' ? 'Back to stock' : <Badge kind="off">Scrapped</Badge>) : d.may.decideReturn ? (
                      <span className="row">
                        <ActButton label="Back to stock" run={() => api('POST', `/complaint-returns/${r.id}/decide`, { outcome: 'to_stock' }).then(load)} />
                        <ActButton label="Scrap" kind="danger" run={() => api('POST', `/complaint-returns/${r.id}/decide`, { outcome: 'scrap' }).then(load)} />
                      </span>
                    ) : <Badge kind="warn">Returned — QC</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted">Nothing has come back.</p>}
        {d.may.receive && d.returnable.length ? (
          <div className="row">
            <select aria-label="Piece received" value={recv.pieceId} onChange={(e) => setRecv({ ...recv, pieceId: e.target.value, weightKg: d.returnable.find((p) => String(p.pieceId) === e.target.value)?.weightKg ?? '' })}>
              <option value="">Piece received…</option>
              {d.returnable.map((p) => <option key={p.pieceId} value={p.pieceId}>{p.piece} · {p.product} · {p.weightKg} kg</option>)}
            </select>
            <input type="text" aria-label="Kg received" placeholder="kg" inputMode="decimal" size={8} value={recv.weightKg} onChange={(e) => setRecv({ ...recv, weightKg: e.target.value })} />
            <select aria-label="Rack" value={recv.rackId} onChange={(e) => setRecv({ ...recv, rackId: e.target.value })}>
              <option value="">Rack…</option>
              {d.racks.map((r) => <option key={r.id} value={r.id}>{r.code} {r.name}</option>)}
            </select>
            <ActButton label="Receive into Returned — QC" run={() => api('POST', `/complaints/${id}/receive`, { pieceId: Number(recv.pieceId) || null, weightKg: recv.weightKg, rackId: Number(recv.rackId) || null }).then(() => (setRecv({ pieceId: '', weightKg: '', rackId: '' }), load()))} />
          </div>
        ) : null}
      </Card>
      {d.may.inspect ? (
        <Card title="Inspection" wide>
          <div className="row">
            <label className="small"><input type="radio" name="decision" checked={insp.decision === 'accepted'} onChange={() => setInsp({ ...insp, decision: 'accepted' })} /> Accepted</label>
            <label className="small"><input type="radio" name="decision" checked={insp.decision === 'rejected'} onChange={() => setInsp({ ...insp, decision: 'rejected' })} /> Rejected</label>
            <input type="text" aria-label="What the inspection found" placeholder="What the inspection found" size={50} value={insp.note} onChange={(e) => setInsp({ ...insp, note: e.target.value })} />
            <ActButton label="Save the decision" kind="primary" run={() => api('POST', `/complaints/${id}/inspect`, insp).then(load)} />
          </div>
        </Card>
      ) : null}
      {d.may.update ? (
        <Card title="How it is settled" wide>
          <FormField label="Case">
            <select name="caseCode" value={set.caseCode} onChange={(e) => setSet({ ...set, caseCode: e.target.value })}>
              <option value="">Choose…</option>
              {d.cases.map((k) => <option key={k.code} value={k.code}>{k.code} — {k.title}</option>)}
            </select>
          </FormField>
          {set.caseCode ? <p className="small muted">{d.cases.find((k) => k.code === set.caseCode)?.steps}</p> : null}
          <div className="row">
            <FormField label="Extra cost (₹)"><input type="text" name="extraCost" inputMode="decimal" value={set.extraCost} onChange={(e) => setSet({ ...set, extraCost: e.target.value })} /></FormField>
            <FormField label="Recovered from the vendor (₹)"><input type="text" name="vendorRecovery" inputMode="decimal" value={set.vendorRecovery} onChange={(e) => setSet({ ...set, vendorRecovery: e.target.value })} /></FormField>
          </div>
          <FormField label="Root cause" wide><input type="text" name="rootCause" value={set.rootCause} onChange={(e) => setSet({ ...set, rootCause: e.target.value })} /></FormField>
          <ActButton label="Save" run={() => api('PUT', `/complaints/${id}`, set).then(async () => (toast.success('Saved.'), await load()))} />
        </Card>
      ) : null}
      {d.creditNotes.length || d.challans.length ? (
        <Card title="Documents made from it" wide>
          <ul>
            {d.creditNotes.map((n) => <li key={`n${n.id}`}>{go(`/credit-notes/${n.id}`, n.number ?? 'Draft credit note')} · {n.status} · {rupees(n.total)}</li>)}
            {d.challans.map((h) => <li key={`h${h.id}`}>{go(`/challans/${h.id}`, h.number ? `Replacement challan ${h.number}` : 'Draft replacement challan')} · {h.status}</li>)}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
