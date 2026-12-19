// Phase 3b2 — quality check per bar (Q08, Q09, N06, N07), rejected bars and the return challan to the vendor (Q10),
// the heat number and MTC file (Q07, O08), and the proposed requisitions from the reorder levels (Masters P13).
// A bar is always picked by its own number (typed from the paint on the bar end), never by its row in a list.
// The server checks every permission and rule; the buttons only follow what it says each person may do.
// Weights travel as text, never as numbers; rates and values only reach people who may see them (cost.view).

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { HowToButton } from '../howto/HowTo';
import { ActButton, Badge, Fact, Facts, FormField, ListPage, problemText, ReasonAction, rupees, when } from '../masters/kit';
import { navigate } from '../router';
import { Card, Notice, Problem, SummaryBanner } from '../ui';
import { dayText } from './Requisitions';
import { readFileBase64 } from './Vendors';

// ---------- quality check ----------

interface BarRow {
  id: number;
  number: string;
  oldMarking: string | null;
  product: string;
  productCode: string;
  location: string | null;
  locationLabel: string;
  rack: string | null;
  pieces: number;
  weightKg: string;
  lengthMm: string | null;
  heatNo: string | null;
  mtcPending: boolean;
  source: string;
  grnId: number | null;
  grnNumber: string | null;
  vendorId: number | null;
  vendor: string | null;
  receivedOn: string;
  value: string | null;
  qcStatus: string;
  qcStatusLabel: string;
  lastReason: string | null;
  /** Owner, 17 Nov 2026: "QC not done yet" on a bar received and not checked — usable, with this warning. */
  qcWarning: string | null;
}

export const QC_STATUS_OPTIONS = [
  { value: '', label: 'All in stock' },
  { value: 'waiting', label: 'QC waiting' },
  { value: 'hold', label: 'On QC hold' },
  { value: 'sample', label: 'Samples' },
  { value: 'rejected', label: 'Rejected — to return' },
  { value: 'accepted', label: 'Accepted' },
];

/** How the bar's place reads in a sentence: "This bar is on QC hold". */
const AT: Record<string, string> = { qc_hold: 'on QC hold', samples: 'a sample', rejected: 'rejected (to return to the vendor)' };

export const QC_KIND: Record<string, 'plain' | 'ok' | 'warn' | 'off' | 'info' | 'missing'> = { waiting: 'warn', accepted: 'ok', hold: 'missing', sample: 'info', rejected: 'off', none: 'plain', gone: 'off' };

/** Type the number painted on the bar end (or its old marking): the bar's own page opens. */
function FindBar() {
  const [number, setNumber] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="row"
      aria-label="Find a bar by its number"
      onSubmit={async (e) => {
        e.preventDefault();
        setProblem(null);
        try {
          const r = await api<{ id: number }>('GET', `/qc/find?number=${encodeURIComponent(number.trim())}`);
          navigate(`/qc/bars/${r.id}`);
        } catch (err) {
          setProblem(problemText(err));
        }
      }}
    >
      <FormField label="Bar number" hint="The number painted on the bar end, e.g. 261117004 — or its old marking.">
        <input type="text" name="barNumber" inputMode="numeric" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="261117004" />
      </FormField>
      <button type="submit" className="primary" disabled={!number.trim()}>
        Open the bar
      </button>
      {problem ? <span className="field-error">{problem}</span> : null}
    </form>
  );
}

export function QcScreen() {
  return (
    <>
      <p className="muted">
        Check each bar received: type its number, then mark it Accepted, QC hold, Rejected or Sample. A held bar, a sample and a rejected bar cannot be sold, cut, transferred or put on a challan until it is released. <HowToButton slug="qc" />
      </p>
      <Card title="Find a bar" wide>
        <FindBar />
      </Card>
      <ListPage<BarRow>
        endpoint="/qc/bars"
        dataKey="bars"
        noun={['bar', 'bars']}
        searchHint="Search by bar number, old marking, product, heat, GRN or vendor"
        filters={[{ key: 'status', label: 'QC', options: QC_STATUS_OPTIONS }]}
        summary={(reply) => <p className="small muted">Weight of these bars: {String(reply.totalKg)} kg</p>}
        columns={[
          { key: 'number', label: 'Bar number', render: (r) => <code>{r.number}</code> },
          { key: 'product', label: 'Product', render: (r) => r.product },
          { key: 'qc', label: 'QC', render: (r) => (r.qcWarning ? <Badge kind="warn">{r.qcWarning}</Badge> : r.qcStatusLabel ? <Badge kind={QC_KIND[r.qcStatus] ?? 'plain'}>{r.qcStatusLabel}</Badge> : '—') },
          { key: 'reason', label: 'Reason', render: (r) => <span className="small">{r.lastReason ?? ''}</span> },
          { key: 'kg', label: 'kg', as: 'num', render: (r) => r.weightKg },
          { key: 'rack', label: 'Rack', render: (r) => (r.rack ? <code>{r.rack}</code> : '—') },
          { key: 'heat', label: 'Heat', render: (r) => (r.heatNo ?? '') },
          { key: 'mtc', label: 'MTC', render: (r) => (r.mtcPending ? <Badge kind="warn">MTC pending</Badge> : null) },
          { key: 'from', label: 'From', render: (r) => <span className="small">{r.grnNumber ? `${r.grnNumber} — ${r.vendor}` : 'Opening stock'}</span> },
        ]}
        open={(r) => `/qc/bars/${r.id}`}
        greyed={(r) => r.location !== 'main'}
        defaultSort="number"
      />
    </>
  );
}

interface BarDetail {
  bar: BarRow & { version: string; fromOrder: boolean; poNumber: string | null; poId: number | null; returnedOn: { id: number; number: string } | null };
  marks: { id: number; action: string; actionLabel: string; fromLabel: string; toLabel: string; reason: string | null; markedBy: string; markedAt: string }[];
  mtc: { id: number; heatNo: string; fileName: string }[];
  may: { accept: boolean; hold: boolean; reject: boolean; sample: boolean; release: boolean; money: boolean };
}

export function QcBarScreen({ id }: { id: number }) {
  const [data, setData] = useState<BarDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/qc/bars/${id}`));
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const b = data.bar;
  // The bar is shown again before the result is said, so the next button carries the bar's current version.
  const markIt = (action: string, reason?: string) =>
    api<{ message: string }>('POST', `/qc/bars/${id}/mark`, { action, version: b.version, ...(reason ? { reason } : {}) }).then(async (r) => {
      await load();
      setNotice(r.message);
    });
  const anything = data.may.accept || data.may.hold || data.may.reject || data.may.sample || data.may.release;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/qc" onClick={(e) => (e.preventDefault(), navigate('/qc'))}>
              Quality check
            </a>
          </div>
          <h2>
            <code>{b.number}</code> {b.product}
          </h2>
          <div>
            {b.qcStatusLabel ? <Badge kind={QC_KIND[b.qcStatus] ?? 'plain'}>{b.qcStatusLabel}</Badge> : null} <Badge kind={b.location === 'main' ? 'ok' : 'off'}>{b.locationLabel}</Badge> {b.mtcPending ? <Badge kind="warn">MTC pending</Badge> : null}
          </div>
        </div>
        <div className="view-actions">
          <HowToButton slug="qc" />
          {data.may.accept ? <ActButton label="Accepted" kind="primary" run={() => markIt('accept')} /> : null}
          {data.may.hold ? <ReasonAction label="QC hold" placeholder="What is wrong? e.g. crack near the end" onConfirm={(reason) => markIt('hold', reason)} /> : null}
          {data.may.reject ? <ReasonAction label="Rejected" kind="danger" placeholder="What is wrong? e.g. crack through the section" onConfirm={(reason) => markIt('reject', reason)} /> : null}
          {data.may.sample ? <ReasonAction label="Sample" placeholder="What is the sample for? e.g. customer trial" onConfirm={(reason) => markIt('sample', reason)} /> : null}
          {data.may.release ? <ReasonAction label="Release to Main stock" kind="primary" placeholder="Why is it fit now? e.g. crack ground out" onConfirm={(reason) => markIt('release', reason)} /> : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {b.qcWarning ? <Notice>{b.qcWarning}: the bar can be used, but nobody has checked it. Mark it Accepted (or Hold, Rejected, Sample) once it is checked.</Notice> : null}
      {b.location && b.location !== 'main' ? (
        <Notice>
          This bar is {AT[b.location] ?? b.locationLabel}: it cannot be sold, cut, transferred or put on a challan until it is released to Main stock{b.location === 'rejected' ? ', or sent back to the vendor on a return challan' : ''}.
        </Notice>
      ) : null}
      {!anything && b.location ? <p className="small muted">Only Stores or an Owner marks the quality of a bar or releases it.</p> : null}
      <Card title="The bar" wide>
        <Facts>
          <Fact label="Where">
            {b.locationLabel}
            {b.rack ? (
              <>
                {' '}
                — rack <code>{b.rack}</code>
              </>
            ) : null}
          </Fact>
          <Fact label="Size and weight">
            {b.lengthMm ? `${b.lengthMm} mm, ` : ''}
            {b.weightKg} kg{b.pieces > 1 ? ` (bundle of ${b.pieces})` : ''}
          </Fact>
          {b.oldMarking ? <Fact label="Old marking">{b.oldMarking}</Fact> : null}
          <Fact label="Heat number">{b.heatNo ?? <Badge kind="missing">Missing</Badge>}</Fact>
          <Fact label="MTC">
            {data.mtc.length
              ? data.mtc.map((m) => (
                  <a key={m.id} href={`/mtc/${m.id}`} onClick={(e) => (e.preventDefault(), navigate(`/mtc/${m.id}`))}>
                    {m.heatNo} — {m.fileName}
                  </a>
                ))
              : b.mtcPending
                ? <Badge kind="warn">MTC pending</Badge>
                : '—'}
          </Fact>
          <Fact label="Received">
            {dayText(b.receivedOn)}{' '}
            {b.grnId ? (
              <a href={`/grns/${b.grnId}`} onClick={(e) => (e.preventDefault(), navigate(`/grns/${b.grnId}`))}>
                {b.grnNumber}
              </a>
            ) : (
              'Opening stock'
            )}
            {b.vendor ? ` — ${b.vendor}` : ''}
            {b.poNumber ? ` (order ${b.poNumber})` : ''}
          </Fact>
          {data.may.money && b.value ? <Fact label="Value">{rupees(b.value)}</Fact> : null}
          {b.returnedOn ? (
            <Fact label="Returned">
              <a href={`/vendor-returns/${b.returnedOn.id}`} onClick={(e) => (e.preventDefault(), navigate(`/vendor-returns/${b.returnedOn!.id}`))}>
                {b.returnedOn.number}
              </a>
            </Fact>
          ) : null}
        </Facts>
        <p className="small">
          <a href={`/stock/pieces/${b.id}`} onClick={(e) => (e.preventDefault(), navigate(`/stock/pieces/${b.id}`))}>
            Every movement of this bar
          </a>
        </p>
      </Card>
      <Card title="QC record" wide>
        <table className="list">
          <thead>
            <tr>
              <th>When</th>
              <th>Decision</th>
              <th>From → to</th>
              <th>Reason</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            {data.marks.map((m) => (
              <tr key={m.id}>
                <td>{when(m.markedAt)}</td>
                <td>{m.actionLabel}</td>
                <td>
                  {m.fromLabel} → {m.toLabel}
                </td>
                <td>{m.reason ?? ''}</td>
                <td>{m.markedBy}</td>
              </tr>
            ))}
            {data.marks.length === 0 ? (
              <tr>
                <td colSpan={5} className="muted">
                  {b.qcStatus === 'waiting' ? 'Not checked yet: QC waiting.' : 'No QC decision recorded.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ---------- rejected bars back to the vendor (Q10) ----------

interface ReturnRow {
  id: number;
  number: string;
  returnDate: string;
  vendor: string;
  vehicleNo: string;
  lrNo: string | null;
  ewayBillNo: string | null;
  settlement: string;
  settlementLabel: string;
  createdBy: string;
  bars: number;
  weightKg: string;
}

export function VendorReturnsScreen({ canCreate }: { canCreate: boolean }) {
  const [pending, setPending] = useState<{ bars: { id: number; number: string; product: string; weightKg: string; returnNumber: string; returnId: number; vendor: string; grnNumber: string; value: string | null }[]; may: { money: boolean } } | null>(null);
  useEffect(() => {
    api<NonNullable<typeof pending>>('GET', '/vendor-returns/debit-note-pending')
      .then(setPending)
      .catch(() => setPending(null));
  }, []);
  return (
    <>
      <p className="muted">
        Rejected bars go back to their vendor on a return challan. If the vendor replaces them, the new bars come on a fresh GRN against the same order; otherwise a debit note follows with the purchase bill. <HowToButton slug="vendor-returns" />
      </p>
      <ListPage<ReturnRow>
        endpoint="/vendor-returns"
        dataKey="returns"
        noun={['return challan', 'return challans']}
        searchHint="Search by challan number, vendor, vehicle or bar number"
        filters={[]}
        actions={
          canCreate ? (
            <button type="button" className="primary" onClick={() => navigate('/vendor-returns/new')}>
              New return challan
            </button>
          ) : null
        }
        columns={[
          { key: 'number', label: 'Challan', render: (r) => <code>{r.number}</code> },
          { key: 'date', label: 'Date', as: 'line', render: (r) => dayText(r.returnDate) },
          { key: 'vendor', label: 'Vendor', render: (r) => r.vendor },
          { key: 'vehicle', label: 'Vehicle', render: (r) => r.vehicleNo },
          { key: 'bars', label: 'Bars', as: 'num', render: (r) => r.bars, narrow: true },
          { key: 'kg', label: 'kg', as: 'num', render: (r) => r.weightKg },
          { key: 'settlement', label: 'Vendor', render: (r) => <Badge kind={r.settlement === 'debit_note' ? 'warn' : 'info'}>{r.settlement === 'debit_note' ? 'Debit note' : 'Replaces'}</Badge> },
        ]}
        open={(r) => `/vendor-returns/${r.id}`}
        greyed={() => false}
        defaultSort="number"
      />
      {pending ? (
        <Card title={`Debit note pending — ${pending.bars.length} ${pending.bars.length === 1 ? 'bar' : 'bars'}`} wide>
          <p className="small muted">Bars sent back for a debit note. The purchase bill raises the debit note from this list.</p>
          <table className="list">
            <thead>
              <tr>
                <th>Bar</th>
                <th>Product</th>
                <th>kg</th>
                <th>Vendor</th>
                <th>GRN</th>
                <th>Returned on</th>
                {pending.may.money ? <th className="num">Value</th> : null}
              </tr>
            </thead>
            <tbody>
              {pending.bars.map((x) => (
                <tr key={`${x.returnId}-${x.id}`} onClick={() => navigate(`/vendor-returns/${x.returnId}`)}>
                  <td>
                    <code>{x.number}</code>
                  </td>
                  <td>{x.product}</td>
                  <td>{x.weightKg}</td>
                  <td>{x.vendor}</td>
                  <td>{x.grnNumber}</td>
                  <td>{x.returnNumber}</td>
                  {pending.may.money ? <td className="num">{rupees(x.value)}</td> : null}
                </tr>
              ))}
              {pending.bars.length === 0 ? (
                <tr>
                  <td colSpan={7} className="muted">
                    Nothing is waiting for a debit note.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
      ) : null}
    </>
  );
}

export function VendorReturnFormScreen() {
  const [bars, setBars] = useState<BarRow[] | null>(null);
  const [vendorId, setVendorId] = useState<number | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [vehicleNo, setVehicleNo] = useState('');
  const [lrNo, setLrNo] = useState('');
  const [ewayBillNo, setEwayBillNo] = useState('');
  const [settlement, setSettlement] = useState('');
  const [note, setNote] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ bars: BarRow[] }>('GET', '/vendor-returns/to-return')
      .then((r) => setBars(r.bars))
      .catch((err) => setProblem(message(err)));
  }, []);
  if (!bars) return <Problem message={problem ?? 'Loading…'} />;
  const vendors = [...new Map(bars.filter((x) => x.vendorId).map((x) => [x.vendorId!, x.vendor!])).entries()];
  const shown = bars.filter((x) => x.vendorId === vendorId);
  return (
    <form
      className="view"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        setFields({});
        try {
          const r = await api<{ id: number }>('POST', '/vendor-returns', { vendorId, vehicleNo, lrNo, ewayBillNo, settlement, note, pieceIds: [...ticked] });
          navigate(`/vendor-returns/${r.id}`);
        } catch (err) {
          if (err instanceof ApiError) setFields(err.fields);
          setProblem(message(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="muted">
        Only rejected bars are offered, by vendor. Saving gives the challan its number (RC/26-27/…) and takes the bars out of stock. <HowToButton slug="vendor-returns" />
      </p>
      <Card title="Vendor and bars" wide>
        {vendors.length === 0 ? <p className="muted">No rejected bar is waiting to go back.</p> : null}
        <FormField label="Vendor" required error={fields.vendorId}>
          <select name="vendorId" aria-label="Vendor" value={vendorId ?? ''} onChange={(e) => (setVendorId(e.target.value ? Number(e.target.value) : null), setTicked(new Set()))}>
            <option value="">Choose the vendor…</option>
            {vendors.map(([vid, name]) => (
              <option key={vid} value={vid}>
                {name}
              </option>
            ))}
          </select>
        </FormField>
        {shown.length ? (
          <table className="list" aria-label="Rejected bars of this vendor">
            <thead>
              <tr>
                <th>Send back</th>
                <th>Bar number</th>
                <th>Product</th>
                <th>kg</th>
                <th>Reason</th>
                <th>GRN</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => (
                <tr key={x.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Send back bar ${x.number}`}
                      checked={ticked.has(x.id)}
                      onChange={(e) => {
                        const next = new Set(ticked);
                        if (e.target.checked) next.add(x.id);
                        else next.delete(x.id);
                        setTicked(next);
                      }}
                    />
                  </td>
                  <td>
                    <code>{x.number}</code>
                  </td>
                  <td>{x.product}</td>
                  <td>{x.weightKg}</td>
                  <td className="small">{x.lastReason}</td>
                  <td>{x.grnNumber}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {fields.bars ? <div className="field-error">{fields.bars}</div> : null}
      </Card>
      <Card title="Transport" wide>
        <FormField label="Vehicle number" required error={fields.vehicleNo}>
          <input type="text" name="vehicleNo" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} placeholder="MH01AB1234" />
        </FormField>
        <FormField label="LR number" error={fields.lrNo}>
          <input type="text" name="lrNo" value={lrNo} onChange={(e) => setLrNo(e.target.value)} />
        </FormField>
        <FormField label="E-way bill number" error={fields.ewayBillNo} hint="12 digits, when an e-way bill is made.">
          <input type="text" name="ewayBillNo" inputMode="numeric" value={ewayBillNo} onChange={(e) => setEwayBillNo(e.target.value)} />
        </FormField>
        <FormField label="What the vendor does" required error={fields.settlement}>
          <select name="settlement" aria-label="What the vendor does" value={settlement} onChange={(e) => setSettlement(e.target.value)}>
            <option value="">Choose…</option>
            <option value="replacement">Replaces the bars (fresh GRN against the same order)</option>
            <option value="debit_note">Debit note (with the purchase bill)</option>
          </select>
        </FormField>
        <FormField label="Note" error={fields.note}>
          <input type="text" name="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </Card>
      {problem ? <Problem message={problem} /> : null}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          Make the return challan
        </button>
        <button type="button" className="link-button" onClick={() => navigate('/vendor-returns')}>
          Back
        </button>
      </div>
    </form>
  );
}

export function VendorReturnViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{
    challan: ReturnRow & { note: string | null; vendorGstin: string | null; createdAt: string };
    lines: { lineNo: number; pieceId: number; number: string; product: string; productCode: string; pieces: number; weightKg: string; lengthMm: string | null; heatNo: string | null; grnNumber: string; grnId: number; challanNo: string; poNumber: string | null; rejectReason: string | null }[];
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<NonNullable<typeof data>>('GET', `/vendor-returns/${id}`)
      .then(setData)
      .catch((err) => setProblem(message(err)));
  }, [id]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const c = data.challan;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/vendor-returns" onClick={(e) => (e.preventDefault(), navigate('/vendor-returns'))}>
              Return challans
            </a>
          </div>
          <h2>
            Return challan <code>{c.number}</code>
          </h2>
          <div className="small muted">
            {dayText(c.returnDate)} — made by {c.createdBy}, {when(c.createdAt)}
          </div>
        </div>
        <div className="view-actions">
          <HowToButton slug="vendor-returns" />
          <button type="button" className="secondary" onClick={() => window.print()}>
            Print
          </button>
        </div>
      </div>
      <Card title="Sent back to" wide>
        <Facts>
          <Fact label="Vendor">{c.vendor}</Fact>
          {c.vendorGstin ? <Fact label="Vendor GSTIN">{c.vendorGstin}</Fact> : null}
          <Fact label="Vehicle">{c.vehicleNo}</Fact>
          <Fact label="LR number">{c.lrNo ?? '—'}</Fact>
          <Fact label="E-way bill number">{c.ewayBillNo ?? '—'}</Fact>
          <Fact label="What the vendor does">{c.settlementLabel}</Fact>
          {c.note ? <Fact label="Note">{c.note}</Fact> : null}
        </Facts>
      </Card>
      <Card title={`${data.lines.length} ${data.lines.length === 1 ? 'bar' : 'bars'}, ${c.weightKg} kg`} wide>
        <table className="list">
          <thead>
            <tr>
              <th>#</th>
              <th>Bar number</th>
              <th>Product</th>
              <th>Length</th>
              <th>kg</th>
              <th>Heat</th>
              <th>Received on</th>
              <th>Why rejected</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.lineNo}>
                <td>{l.lineNo}</td>
                <td>
                  <code>{l.number}</code>
                </td>
                <td>{l.product}</td>
                <td>{l.lengthMm ? `${l.lengthMm} mm` : ''}</td>
                <td>{l.weightKg}</td>
                <td>{l.heatNo ?? ''}</td>
                <td>
                  {l.grnNumber} (challan {l.challanNo}){l.poNumber ? `, order ${l.poNumber}` : ''}
                </td>
                <td className="small">{l.rejectReason ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ---------- heat number and MTC (Q07, O08) ----------

interface MtcRow {
  id: number;
  heatNo: string;
  fileName: string;
  size: number;
  note: string | null;
  uploadedBy: string;
  uploadedAt: string;
  bars: number;
  products: string | null;
}

export function MtcScreen({ canAttach }: { canAttach: boolean }) {
  return (
    <>
      <p className="muted">
        The mill test certificate (MTC) of each heat, kept as a PDF, JPG or PNG and linked to the bars of that heat. Attaching it clears “MTC pending” on those bars. <HowToButton slug="mtc" />
      </p>
      <ListPage<MtcRow>
        endpoint="/mtc"
        dataKey="mtcs"
        noun={['MTC', 'MTCs']}
        searchHint="Search by heat number, file name or bar number"
        filters={[]}
        actions={
          canAttach ? (
            <button type="button" className="primary" onClick={() => navigate('/mtc/new')}>
              Attach an MTC
            </button>
          ) : null
        }
        columns={[
          { key: 'heat', label: 'Heat number', render: (r) => <strong>{r.heatNo}</strong> },
          { key: 'file', label: 'File', render: (r) => r.fileName },
          { key: 'bars', label: 'Bars', as: 'num', render: (r) => r.bars, narrow: true },
          { key: 'products', label: 'Products', render: (r) => <span className="small">{r.products ?? ''}</span> },
          { key: 'by', label: 'Attached by', render: (r) => `${r.uploadedBy}, ${when(r.uploadedAt)}` },
        ]}
        open={(r) => `/mtc/${r.id}`}
        greyed={() => false}
        defaultSort="heat"
      />
    </>
  );
}

const MAX_MTC_BYTES = 10 * 1024 * 1024;

/** The bars of a heat (and bars with no heat number yet), ticked to link; those "MTC pending" come ticked. */
function HeatBars({ heat, ticked, onTicked }: { heat: string; ticked: Set<number>; onTicked: (t: Set<number>) => void }) {
  const [bars, setBars] = useState<(BarRow & { noHeat: boolean })[] | null>(null);
  useEffect(() => {
    let live = true;
    const h = setTimeout(() => {
      if (!heat.trim()) return setBars(null);
      api<{ bars: (BarRow & { noHeat: boolean })[] }>('GET', `/mtc/candidates?heat=${encodeURIComponent(heat.trim())}`)
        .then((r) => {
          if (!live) return;
          setBars(r.bars);
          onTicked(new Set(r.bars.filter((b) => !b.noHeat).map((b) => b.id)));
        })
        .catch(() => live && setBars([]));
    }, 300);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // Only the heat typed decides which bars are offered.
  }, [heat]);
  if (!heat.trim()) return <p className="muted">Type the heat number first: the bars of that heat are listed here.</p>;
  if (!bars) return <p className="muted">Looking for the bars of heat {heat}…</p>;
  if (!bars.length) return <p className="muted">No bar of heat {heat} is in stock, and no bar without a heat number.</p>;
  return (
    <table className="list" aria-label={`Bars of heat ${heat}`}>
      <thead>
        <tr>
          <th>Link</th>
          <th>Bar number</th>
          <th>Product</th>
          <th>Heat</th>
          <th>MTC</th>
          <th>GRN</th>
        </tr>
      </thead>
      <tbody>
        {bars.map((b) => (
          <tr key={b.id}>
            <td>
              <input
                type="checkbox"
                aria-label={`Link bar ${b.number}`}
                checked={ticked.has(b.id)}
                onChange={(e) => {
                  const next = new Set(ticked);
                  if (e.target.checked) next.add(b.id);
                  else next.delete(b.id);
                  onTicked(next);
                }}
              />
            </td>
            <td>
              <code>{b.number}</code>
            </td>
            <td>{b.product}</td>
            <td>{b.heatNo ?? <Badge kind="missing">No heat number — takes this heat</Badge>}</td>
            <td>
              {b.mtcPending ? <Badge kind="warn">MTC pending</Badge> : ''} {b.qcWarning ? <Badge kind="warn">{b.qcWarning}</Badge> : null}
            </td>
            <td className="small">{b.grnNumber ?? 'Opening stock'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function MtcFormScreen() {
  const [heat, setHeat] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [fields, setFields] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="view"
      onSubmit={async (e) => {
        e.preventDefault();
        setProblem(null);
        setFields({});
        if (!file) return setFields({ document: 'Choose the MTC file.' });
        if (file.size > MAX_MTC_BYTES) return setFields({ document: 'The file is larger than 10 MB. Scan it again at a lower resolution.' });
        setBusy(true);
        try {
          const r = await api<{ id: number }>('POST', '/mtc', { heatNo: heat, fileName: file.name, fileBase64: await readFileBase64(file), note, pieceIds: [...ticked] });
          navigate(`/mtc/${r.id}`);
        } catch (err) {
          if (err instanceof ApiError) setFields(err.fields);
          setProblem(message(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="muted">
        Type the heat number printed on the certificate, choose the file, and tick the bars of that heat. <HowToButton slug="mtc" />
      </p>
      <Card title="The certificate" wide>
        <FormField label="Heat number" required error={fields.heatNo}>
          <input type="text" name="heatNo" value={heat} onChange={(e) => setHeat(e.target.value)} placeholder="H 4471" />
        </FormField>
        <FormField label="MTC file" required error={fields.document} hint="PDF, JPG or PNG, at most 10 MB.">
          <input type="file" aria-label="MTC file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </FormField>
        <FormField label="Note" error={fields.note}>
          <input type="text" name="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </Card>
      <Card title="Bars of this heat" wide>
        <HeatBars heat={heat} ticked={ticked} onTicked={setTicked} />
        {fields.bars ? <div className="field-error">{fields.bars}</div> : null}
      </Card>
      {problem ? <Problem message={problem} /> : null}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          Attach the MTC
        </button>
        <button type="button" className="link-button" onClick={() => navigate('/mtc')}>
          Back
        </button>
      </div>
    </form>
  );
}

export function MtcViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{ mtc: MtcRow; bars: BarRow[]; may: { attach: boolean } } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [more, setMore] = useState<Set<number>>(new Set());
  const [adding, setAdding] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/mtc/${id}`));
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const m = data.mtc;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/mtc" onClick={(e) => (e.preventDefault(), navigate('/mtc'))}>
              MTC
            </a>
          </div>
          <h2>MTC of heat {m.heatNo}</h2>
          <div className="small muted">
            Attached by {m.uploadedBy}, {when(m.uploadedAt)}
          </div>
        </div>
        <div className="view-actions">
          <HowToButton slug="mtc" />
          <a className="button-link" href={`/mtc-files/${m.id}/${encodeURIComponent(m.fileName)}`} target="_blank" rel="noreferrer">
            Open the certificate
          </a>
          {data.may.attach && !adding ? (
            <button type="button" className="secondary" onClick={() => setAdding(true)}>
              Link more bars
            </button>
          ) : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      <p className="small muted">Opening the certificate is recorded in the activity log. {m.note ?? ''}</p>
      {adding ? (
        <Card title="Link more bars of this heat" wide>
          <HeatBars heat={m.heatNo} ticked={more} onTicked={setMore} />
          <div className="row">
            <ActButton
              label="Link the ticked bars"
              kind="primary"
              run={() =>
                api<{ linked: number }>('POST', `/mtc/${id}/link`, { pieceIds: [...more] }).then(async (r) => {
                  setAdding(false);
                  await load();
                  setNotice(`${r.linked} ${r.linked === 1 ? 'bar' : 'bars'} linked; “MTC pending” is cleared on them.`);
                })
              }
            />
          </div>
        </Card>
      ) : null}
      <Card title={`${data.bars.length} ${data.bars.length === 1 ? 'bar' : 'bars'} of this heat`} wide>
        <table className="list">
          <thead>
            <tr>
              <th>Bar number</th>
              <th>Product</th>
              <th>Where</th>
              <th>kg</th>
              <th>GRN</th>
            </tr>
          </thead>
          <tbody>
            {data.bars.map((b) => (
              <tr key={b.id} onClick={() => navigate(`/qc/bars/${b.id}`)}>
                <td>
                  <code>{b.number}</code>
                </td>
                <td>{b.product}</td>
                <td>{b.locationLabel}</td>
                <td>{b.weightKg}</td>
                <td className="small">{b.grnNumber ?? 'Opening stock'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ---------- proposed requisitions (Masters P13) ----------

interface Proposal {
  productId: number;
  /** On QC hold, in the level's unit: counted as stock and shown apart (owner, 17 Nov 2026). */
  held: string;
  product: string;
  quantity: string;
  unit: string;
  shortfall: string;
  shortfallUnit: string;
  openRequisitions: string | null;
  openOrders: string | null;
}

const LEVEL_UNIT: Record<string, string> = { mm: 'mm', pcs: 'pieces', kg: 'kg' };

export function ProposalsScreen() {
  const [data, setData] = useState<{ proposals: Proposal[]; may: { create: boolean } } | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<NonNullable<typeof data>>('GET', '/requisitions/proposals')
      .then((r) => {
        setData(r);
        // Products already on a requisition or order start unticked: nobody asks twice without seeing it.
        setTicked(new Set(r.proposals.filter((x) => !x.openRequisitions && !x.openOrders).map((x) => x.productId)));
      })
      .catch((err) => setProblem(message(err)));
  }, []);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <>
      <p className="muted">
        Products whose stock is below their reorder level: bars, pipes and blocks counted in mm, rings and circles in pieces, plates in kg. Main stock and bars on QC hold count (the held part is shown apart); samples and rejected bars do not. Tick what to ask for: one click makes a draft requisition, which you check and submit. <HowToButton slug="reorder" />
      </p>
      <p className="small muted count">{`${data.proposals.length} ${data.proposals.length === 1 ? 'product' : 'products'}`}</p>
      <SummaryBanner label="Proposed requisitions" items={[{ label: 'Below the reorder level', value: data.proposals.length, tone: data.proposals.length ? 'orange' : 'green' }]} />
      <Card title="Below the reorder level" wide>
        <table className="list" aria-label="Proposed requisitions">
          <thead>
            <tr>
              {data.may.create ? <th>Ask</th> : null}
              <th>Product</th>
              <th>Below the level by</th>
              <th>Of the stock, on QC hold</th>
              <th>Proposed</th>
              <th>Already asked for</th>
            </tr>
          </thead>
          <tbody>
            {data.proposals.map((x) => (
              <tr key={x.productId}>
                {data.may.create ? (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Ask for ${x.product}`}
                      checked={ticked.has(x.productId)}
                      onChange={(e) => {
                        const next = new Set(ticked);
                        if (e.target.checked) next.add(x.productId);
                        else next.delete(x.productId);
                        setTicked(next);
                      }}
                    />
                  </td>
                ) : null}
                <td>{x.product}</td>
                <td>
                  {x.shortfall} {LEVEL_UNIT[x.shortfallUnit] ?? x.shortfallUnit}
                </td>
                <td>{x.held === '0' ? '—' : `${x.held} ${LEVEL_UNIT[x.shortfallUnit] ?? x.shortfallUnit}`}</td>
                <td>
                  <strong>
                    {x.quantity} {x.unit}
                  </strong>
                </td>
                <td className="small">{[x.openRequisitions, x.openOrders].filter(Boolean).join(', ') || '—'}</td>
              </tr>
            ))}
            {data.proposals.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  Every product is at or above its reorder level.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {data.may.create && data.proposals.length ? (
          <div className="row">
            <ActButton
              label="Make a draft requisition"
              kind="primary"
              run={async () => {
                if (!ticked.size) throw new Error('Tick at least one product.');
                const r = await api<{ id: number }>('POST', '/requisitions/from-proposals', { productIds: [...ticked] });
                navigate(`/requisitions/${r.id}`);
              }}
            />
          </div>
        ) : null}
      </Card>
    </>
  );
}
