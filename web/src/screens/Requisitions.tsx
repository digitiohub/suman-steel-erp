// Phase 3a — purchase requisitions (R01, R02, R05–R07): raised by anyone with purchase.requisition.create, saved as
// a draft, submitted without approval (owner, 12 Oct 2026), numbered PR/26-27/0001 at submit. Each line shows what
// is being ordered, ordered, received and still to order. The server checks every permission and rule; the buttons
// only follow what it says each person may do. Quantities travel as text, never as numbers.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { ActButton, Badge, FormField, History, ListPage, ReasonAction, Section } from '../masters/kit';
import { navigate } from '../router';
import { HowToButton } from '../howto/HowTo';
import { Card, Notice, Problem } from '../ui';

export interface PurchaseProduct {
  id: number;
  code: string;
  label: string;
  buyUnit: string;
  unitWord: string;
  per: 'length' | 'piece';
  shape: string;
  millLength: string | null;
  defaultBasis: string;
}

export function usePurchaseProducts(): PurchaseProduct[] {
  const [products, setProducts] = useState<PurchaseProduct[]>([]);
  useEffect(() => {
    api<{ products: PurchaseProduct[] }>('GET', '/purchase/products')
      .then((r) => setProducts(r.products))
      .catch(() => setProducts([]));
  }, []);
  return products;
}

const PROGRESS_KIND: Record<string, 'plain' | 'ok' | 'warn' | 'off' | 'info'> = {
  draft: 'plain',
  submitted: 'info',
  partly_ordered: 'warn',
  ordered: 'ok',
  closed: 'off',
  cancelled: 'off',
};

interface RequisitionRow {
  id: number;
  number: string | null;
  status: string;
  progress: string;
  progressLabel: string;
  requisitionDate: string | null;
  createdOn: string;
  raisedBy: string;
  products: string | null;
  requiredBy: string | null;
  note: string | null;
}

const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`)) : '—');
export { day as dayText };

export function RequisitionsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">A requisition asks Purchase to buy for stock. It is saved as a draft, then submitted — no approval while the Owners do the buying — and gets its number PR/26-27/0001. <HowToButton slug="requisition" /></p>
      <ListPage<RequisitionRow>
        endpoint="/requisitions"
        dataKey="requisitions"
        noun={['requisition', 'requisitions']}
        searchHint="Search by number, product, person or note"
        filters={[
          {
            key: 'status',
            label: 'Status',
            options: [
              { value: '', label: 'All' },
              // Submitted or partly ordered: a balance is left to order (the Dashboard's "Requisitions to order").
              { value: 'to_order', label: 'Still to order' },
              { value: 'draft', label: 'Draft' },
              { value: 'submitted', label: 'Submitted' },
              { value: 'partly_ordered', label: 'Partly ordered' },
              { value: 'ordered', label: 'Ordered' },
              { value: 'closed', label: 'Closed' },
              { value: 'cancelled', label: 'Cancelled' },
            ],
          },
        ]}
        columns={[
          { key: 'number', label: 'Number', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'date', label: 'Date', as: 'line', render: (r) => day(r.requisitionDate ?? r.createdOn) },
          { key: 'raisedBy', label: 'Raised by', render: (r) => r.raisedBy },
          { key: 'products', label: 'Products', render: (r) => r.products },
          { key: 'requiredBy', label: 'Required by', as: 'line', render: (r) => day(r.requiredBy) },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={PROGRESS_KIND[r.progress] ?? 'plain'}>{r.progressLabel}</Badge> },
        ]}
        open={(r) => `/requisitions/${r.id}`}
        greyed={(r) => r.status === 'cancelled' || r.status === 'closed'}
        defaultSort="number"
        actions={
          canCreate ? (
            <button type="button" className="primary" onClick={() => navigate('/requisitions/new')}>
              Raise a requisition
            </button>
          ) : null
        }
      />
    </>
  );
}

interface LineForm {
  productId: string;
  quantity: string;
  requiredBy: string;
  purpose: string;
  note: string;
}

const plusDays = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + n * 86_400_000));
const emptyLine = (): LineForm => ({ productId: '', quantity: '', requiredBy: plusDays(7), purpose: 'stock', note: '' });

export function RequisitionFormScreen({ id }: { id?: number }) {
  const products = usePurchaseProducts();
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<LineForm[]>([emptyLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!id);

  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (!id) return;
    api<{ requisition: { note: string | null }; lines: { productId: number; quantity: string; requiredBy: string; purpose: string; note: string | null }[] }>('GET', `/requisitions/${id}`)
      .then((r) => {
        if (!live) return;
        setNote(r.requisition.note ?? '');
        setLines(r.lines.map((l) => ({ productId: String(l.productId), quantity: l.quantity, requiredBy: l.requiredBy, purpose: l.purpose, note: l.note ?? '' })));
        setLoaded(true);
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);

  const set = (i: number, k: keyof LineForm, value: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: value } : l)));

  async function save(thenSubmit: boolean) {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const body = { note, lines: lines.map((l) => ({ ...l, productId: l.productId ? Number(l.productId) : null })) };
      const reqId = id ? (await api('PUT', `/requisitions/${id}`, body), id) : (await api<{ id: number }>('POST', '/requisitions', body)).id;
      if (thenSubmit) await api('POST', `/requisitions/${reqId}/submit`, {});
      navigate(`/requisitions/${reqId}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <section className="card card-wide">
      <Section title="Lines" aside="Each line needs a product, the quantity in its buying unit, the required-by date and the purpose">
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <table className="lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>Quantity</th>
              <th>Required by</th>
              <th>Purpose</th>
              <th>Note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const prod = products.find((p) => String(p.id) === l.productId);
              const err = (k: string) => errors[`lines.${i + 1}.${k}`];
              return (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    <select name={`lines.${i}.productId`} aria-label={`Line ${i + 1} product`} value={l.productId} onChange={(e) => set(i, 'productId', e.target.value)}>
                      <option value="">Choose…</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    {err('productId') ? <div className="field-error">{err('productId')}</div> : null}
                  </td>
                  <td>
                    <input type="text" name={`lines.${i}.quantity`} aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.quantity} onChange={(e) => set(i, 'quantity', e.target.value)} size={9} />{' '}
                    <span className="muted">{prod?.unitWord ?? ''}</span>
                    {err('quantity') ? <div className="field-error">{err('quantity')}</div> : null}
                  </td>
                  <td>
                    <input type="date" name={`lines.${i}.requiredBy`} aria-label={`Line ${i + 1} required by`} value={l.requiredBy} onChange={(e) => set(i, 'requiredBy', e.target.value)} />
                    {err('requiredBy') ? <div className="field-error">{err('requiredBy')}</div> : null}
                  </td>
                  <td>
                    <select name={`lines.${i}.purpose`} aria-label={`Line ${i + 1} purpose`} value={l.purpose} onChange={(e) => set(i, 'purpose', e.target.value)}>
                      <option value="stock">Stock</option>
                      <option value="sales_order" disabled>
                        A sales order (not available yet)
                      </option>
                    </select>
                  </td>
                  <td>
                    <input type="text" name={`lines.${i}.note`} aria-label={`Line ${i + 1} note`} value={l.note} onChange={(e) => set(i, 'note', e.target.value)} />
                  </td>
                  <td>
                    {lines.length > 1 ? (
                      <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button type="button" className="secondary" onClick={() => setLines([...lines, emptyLine()])}>
          Add a line
        </button>
      </Section>
      <Section title="Note">
        <FormField label="Note for Purchase" error={errors.note}>
          <input type="text" name="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </Section>
      <Problem message={problem && Object.keys(errors).length ? 'Some details need correcting. They are marked next to each line.' : problem} />
      <div className="row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void save(false)}>
          Save draft
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => void save(true)}>
          Save and submit
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/requisitions/${id}` : '/requisitions')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

interface RequisitionLine {
  id: number;
  lineNo: number;
  product: string;
  unitWord: string;
  quantity: string;
  requiredBy: string;
  purpose: string;
  note: string | null;
  ordered: string;
  beingOrdered: string;
  received: string;
  closed: string;
  balance: string;
  free: string;
  orders: { poId: number; number: string; vendor: string; status: string; quantity: string; returned: string }[];
}

export function RequisitionViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{
    requisition: RequisitionRow & { statusReason: string | null; submittedBy: string | null; closedBy: string | null; closedOn: string | null; source: string };
    lines: RequisitionLine[];
    may: { edit: boolean; submit: boolean; cancel: boolean; close: boolean; order: boolean; history: boolean };
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/requisitions/${id}`));
      setVersion((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const r = data.requisition;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/requisitions" onClick={(e) => (e.preventDefault(), navigate('/requisitions'))}>
              Requisitions
            </a>
          </div>
          <h2>{r.number ? <code>{r.number}</code> : 'Draft requisition'}</h2>
          <div>
            <Badge kind={PROGRESS_KIND[r.progress] ?? 'plain'}>{r.progressLabel}</Badge> {r.source === 'reorder' ? <Badge kind="info">From the reorder level</Badge> : null}{' '}
            <span className="small muted">
              Raised by {r.raisedBy}
              {r.requisitionDate ? `, submitted ${day(r.requisitionDate)}` : ''}
            </span>
          </div>
          {r.statusReason ? <div className="small">Reason: {r.statusReason}</div> : null}
        </div>
        <div className="view-actions">
          {data.may.edit ? (
            <button type="button" className="secondary" onClick={() => navigate(`/requisitions/${id}/edit`)}>
              Change
            </button>
          ) : null}
          {data.may.submit ? <ActButton label="Submit" kind="primary" run={() => api<{ number: string }>('POST', `/requisitions/${id}/submit`, {}).then(async (x) => (setNotice(`Submitted as ${x.number}. Purchase can now order it.`), await load()))} /> : null}
          {data.may.order ? (
            <button type="button" className="primary" onClick={() => navigate(`/purchase-orders/new?requisition=${id}`)}>
              Make a purchase order
            </button>
          ) : null}
          {data.may.cancel ? <ReasonAction label="Cancel the draft" confirmLabel="Cancel the draft" placeholder="Why is it not needed?" onConfirm={(reason) => api('POST', `/requisitions/${id}/cancel`, { reason }).then(async () => (setNotice('The draft is cancelled. It stays on record.'), await load()))} /> : null}
          {data.may.close ? <ReasonAction label="Close the balance" placeholder="Why is the rest not needed?" onConfirm={(reason) => api('POST', `/requisitions/${id}/close`, { reason }).then(async () => (setNotice('Closed: what was still to be ordered will not be ordered.'), await load()))} /> : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {r.note ? <p>{r.note}</p> : null}
      <Card title="Lines" wide>
        <table className="list lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>Quantity</th>
              <th>Required by</th>
              <th>Being ordered</th>
              <th>Ordered</th>
              <th>Received</th>
              <th>Balance</th>
              <th>Orders</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>
                  {l.product}
                  <div className="small muted">For {l.purpose === 'stock' ? 'stock' : 'a sales order'}{l.note ? ` · ${l.note}` : ''}</div>
                </td>
                <td>
                  {l.quantity} {l.unitWord}
                </td>
                <td>{day(l.requiredBy)}</td>
                <td>{l.beingOrdered === '0' ? '—' : `${l.beingOrdered} ${l.unitWord}`}</td>
                <td>{l.ordered === '0' ? '—' : `${l.ordered} ${l.unitWord}`}</td>
                <td>{l.received === '0' ? '—' : `${l.received} ${l.unitWord}`}</td>
                <td>
                  <strong>
                    {l.balance} {l.unitWord}
                  </strong>
                  {l.closed !== '0' ? <div className="small muted">{l.closed} closed</div> : null}
                </td>
                <td className="small">
                  {l.orders.map((o) => (
                    <div key={`${o.poId}-${o.number}`}>
                      <a href={`/purchase-orders/${o.poId}`} onClick={(e) => (e.preventDefault(), navigate(`/purchase-orders/${o.poId}`))}>
                        {o.number}
                      </a>{' '}
                      {o.vendor}: {o.quantity}
                      {o.returned !== '0' ? ` (${o.returned} back)` : ''}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {data.may.history ? (
        <Card title="History" wide>
          <History key={version} endpoint={`/requisitions/${id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}

