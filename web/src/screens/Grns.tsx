// Phase 3b1 — goods receipt (GRN): one vendor, its challan, lines from that vendor's open order lines (draft orders
// too, N04). Stores opens the GRN, then adds the bars one by one at the unloading bay: the measured length (and width
// for plates), the actual cross-section when it differs, the rack — and the bar gets its number at once (YYMMDD + the
// day's serial, Masters P01, owner 13 Nov 2026), shown large to be painted on the bar end. Three weights and two
// checks (Q03, Q05): within the tolerance it posts; above it Stores posts with a reason and the weighbridge photo and
// an Owner is alerted; above the upper limit an Owner approves first. Above the order (O14) it waits for the right
// person. The server checks every permission and rule; the buttons only follow what it says each person may do.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, message } from '../api';
import { ActButton, Badge, Fact, Facts, FormField, History, ListPage, ReasonAction, rupees, Section, when } from '../masters/kit';
import { navigate } from '../router';
import { Card, Notice, Problem } from '../ui';
import { dayText } from './Requisitions';
import { HowToButton } from '../howto/HowTo';
import { ActualWeightInput, LOCATION_OPTIONS, ProductSearch, RackSelect, type ProductChoice, type Rack } from './Stock';
import { readFileBase64 } from './Vendors';

const STATUS_KIND: Record<string, 'plain' | 'ok' | 'warn' | 'off' | 'info'> = { draft: 'plain', waiting: 'warn', posted: 'ok', cancelled: 'off', reversed: 'off' };

interface GrnRow {
  id: number;
  number: string | null;
  status: string;
  statusLabel: string;
  grnDate: string;
  challanNo: string;
  challanDate: string;
  vendor: string;
  withoutPo: boolean;
  products: string | null;
  orders: string | null;
  actualKg: string;
  value: string | null;
  weightReview: 'pending' | 'claim' | null;
}

export function GrnsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        Goods received from a vendor, against its challan. Each bar gets its own number the moment it is added, and its rack; posting puts it in stock and updates the order. <HowToButton slug="grn" />
      </p>
      <ListPage<GrnRow>
        endpoint="/grns"
        dataKey="grns"
        noun={['GRN', 'GRNs']}
        searchHint="Search by GRN, challan, vendor or product"
        filters={[
          {
            key: 'status',
            label: 'Status',
            options: [
              { value: '', label: 'All' },
              { value: 'draft', label: 'Draft' },
              { value: 'waiting', label: 'Waiting for approval' },
              { value: 'posted', label: 'Posted' },
              { value: 'cancelled', label: 'Cancelled' },
              { value: 'reversed', label: 'Reversed' },
            ],
          },
          { key: 'reversal', label: 'Reversal', options: [{ value: '', label: 'All' }, { value: 'requested', label: 'Asked — waiting for an Owner' }] },
          {
            key: 'weight',
            label: 'Weight difference',
            options: [
              { value: '', label: 'All' },
              { value: 'pending', label: 'Waiting for the Owner’s review' },
              { value: 'claim', label: 'Claim from vendor' },
            ],
          },
        ]}
        dateFilters={[
          { key: 'from', label: 'From' },
          { key: 'to', label: 'To' },
        ]}
        columns={[
          { key: 'number', label: 'GRN', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'date', label: 'Date', as: 'line', render: (r) => dayText(r.grnDate) },
          { key: 'vendor', label: 'Vendor', render: (r) => r.vendor },
          { key: 'challan', label: 'Challan', render: (r) => `${r.challanNo}, ${dayText(r.challanDate)}` },
          { key: 'orders', label: 'Orders', render: (r) => (r.withoutPo ? <Badge kind="warn">Without an order</Badge> : r.orders) },
          { key: 'products', label: 'Products', render: (r) => r.products },
          { key: 'kg', label: 'Actual kg', as: 'num', render: (r) => r.actualKg },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={STATUS_KIND[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
          { key: 'weight', label: 'Weight', render: (r) => (r.weightReview === 'claim' ? <Badge kind="info">Claim from vendor</Badge> : r.weightReview === 'pending' ? <Badge kind="warn">Owner to review</Badge> : null) },
        ]}
        open={(r) => `/grns/${r.id}`}
        greyed={(r) => r.status === 'cancelled'}
        defaultSort="number"
        actions={
          canCreate ? (
            <button type="button" className="primary" onClick={() => navigate('/grns/new')}>
              Receive goods
            </button>
          ) : null
        }
      />
    </>
  );
}

// ---------- the form: the vendor, the challan and the lines (the bars are added one by one on the open GRN) ----------

interface OpenLine {
  poLineId: number;
  poId: number;
  poNumber: string | null;
  poStatus: string;
  lineNo: number;
  productId: number;
  product: string;
  unit: string;
  unitWord: string;
  ordered: string;
  received: string;
  balance: string;
  lengthMm: string | null;
  nominalMm: string | null;
  rate: string | null;
  rateBasis: string | null;
  basisWord: string | null;
  sizeKind: 'length' | 'plate' | 'fixed';
  draft: boolean;
}

interface LineForm {
  /** The saved line's id (when the GRN is changed): its bars stay with it. */
  id: number | null;
  poLineId: number | null;
  product: ProductChoice | null;
  orderText: string;
  unitWord: string;
  poRate: string | null;
  basisWord: string | null;
  rate: string;
  rateBasis: string;
  rateReason: string;
  location: string;
  splitMode: 'length' | 'weighed';
  bundle: boolean;
  vendorWeightKg: string;
  actualWeightKg: string;
  heatNo: string;
  note: string;
  bars: number;
}

const BASES = [
  { value: 'per_kg', label: 'per kg' },
  { value: 'per_piece', label: 'per piece' },
  { value: 'per_bar', label: 'per bar' },
  { value: 'per_metre', label: 'per metre' },
  { value: 'per_lot', label: 'per lot' },
  { value: 'per_service', label: 'per service' },
];

function lineFromOpen(o: OpenLine): LineForm {
  return {
    id: null,
    poLineId: o.poLineId,
    product: { id: o.productId, code: '', label: o.product, sizeKind: o.sizeKind, millLength: o.nominalMm },
    orderText: `${o.poNumber ?? 'Draft order'} line ${o.lineNo}: ordered ${o.ordered} ${o.unitWord}, received ${o.received}, balance ${o.balance}${o.draft ? ' — draft order' : ''}`,
    unitWord: o.unitWord,
    poRate: o.rate,
    basisWord: o.basisWord,
    rate: '',
    rateBasis: o.rateBasis ?? '',
    rateReason: '',
    location: 'main',
    splitMode: 'length',
    bundle: o.sizeKind === 'fixed',
    vendorWeightKg: '',
    actualWeightKg: '',
    heatNo: '',
    note: '',
    bars: 0,
  };
}

const emptyFreeLine = (): LineForm => ({
  id: null,
  poLineId: null,
  product: null,
  orderText: 'Without an order',
  unitWord: 'kg',
  poRate: null,
  basisWord: null,
  rate: '',
  rateBasis: 'per_kg',
  rateReason: '',
  location: 'main',
  splitMode: 'length',
  bundle: false,
  vendorWeightKg: '',
  actualWeightKg: '',
  heatNo: '',
  note: '',
  bars: 0,
});

const todayText = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function GrnFormScreen({ id, canSeeRates }: { id?: number; canSeeRates: boolean }) {
  const [vendors, setVendors] = useState<{ id: number; code: string; name: string; hasOpen: boolean }[]>([]);
  const [settings, setSettings] = useState<{ tolerance: string; calcTolerance: string; limit: string } | null>(null);
  const [header, setHeader] = useState({ vendorId: '', challanNo: '', challanDate: todayText(), withoutPo: false, noPoReason: '', note: '' });
  const [open, setOpen] = useState<OpenLine[]>([]);
  const [lines, setLines] = useState<LineForm[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!id);

  useEffect(() => {
    let live = true;
    api<{ vendors: typeof vendors }>('GET', '/grns/vendor-choices')
      .then((r) => live && setVendors(r.vendors))
      .catch((err) => live && setProblem(message(err)));
    api<{ settings: { tolerance: string; calcTolerance: string; limit: string } }>('GET', '/grns/defaults')
      .then((r) => live && setSettings(r.settings))
      .catch(() => live && setSettings(null));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    if (!header.vendorId) return setOpen([]);
    api<{ lines: OpenLine[] }>('GET', `/grns/open-lines?vendorId=${header.vendorId}`)
      .then((r) => live && setOpen(r.lines))
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [header.vendorId]);

  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (!id) return;
    api<{
      grn: { vendorId: number; challanNo: string; challanDate: string; withoutPo: boolean; noPoReason: string | null; note: string | null };
      lines: {
        id: number; poLineId: number | null; productId: number; productCode: string; product: string; sizeKind: 'length' | 'plate' | 'fixed'; unitWord: string; poNumber: string | null; poLineNo: number | null;
        ordered: string | null; nominalMm: string | null; poRate: string | null; basisWord: string | null; rate: string | null; rateBasis: string | null; rateReason: string | null; location: string;
        splitMode: 'length' | 'weighed'; bundle: boolean; vendorWeightKg: string | null; actualWeightKg: string | null; heatNo: string | null; note: string | null; pieces: unknown[];
      }[];
    }>('GET', `/grns/${id}`)
      .then((r) => {
        if (!live) return;
        const g = r.grn;
        setHeader({ vendorId: String(g.vendorId), challanNo: g.challanNo, challanDate: g.challanDate, withoutPo: g.withoutPo, noPoReason: g.noPoReason ?? '', note: g.note ?? '' });
        setLines(
          r.lines.map((l) => ({
            id: l.id,
            poLineId: l.poLineId,
            product: { id: l.productId, code: l.productCode, label: l.product, sizeKind: l.sizeKind, millLength: l.nominalMm },
            orderText: l.poLineId ? `${l.poNumber ?? 'Draft order'} line ${l.poLineNo}: ordered ${l.ordered} ${l.unitWord}` : 'Without an order',
            unitWord: l.unitWord,
            poRate: l.poRate,
            basisWord: l.basisWord,
            rate: l.rateReason ? (l.rate ?? '') : l.poLineId ? '' : (l.rate ?? ''),
            rateBasis: l.rateBasis ?? '',
            rateReason: l.rateReason ?? '',
            location: l.location,
            splitMode: l.splitMode,
            bundle: l.bundle,
            vendorWeightKg: l.vendorWeightKg ?? '',
            actualWeightKg: l.actualWeightKg ?? '',
            heatNo: l.heatNo ?? '',
            note: l.note ?? '',
            bars: l.pieces.length,
          })),
        );
        setLoaded(true);
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);

  const setLine = (i: number, patch: Partial<LineForm>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save() {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const body = {
        vendorId: header.vendorId ? Number(header.vendorId) : null,
        challanNo: header.challanNo,
        challanDate: header.challanDate,
        withoutPo: header.withoutPo,
        noPoReason: header.noPoReason,
        note: header.note,
        lines: lines.map((l) => ({
          ...(l.id ? { id: l.id } : {}),
          poLineId: l.poLineId,
          productId: l.product?.id ?? null,
          ...(canSeeRates ? { rate: l.rate, rateBasis: l.rateBasis, rateReason: l.rateReason } : {}),
          location: l.location,
          splitMode: l.splitMode,
          bundle: l.bundle,
          vendorWeightKg: l.vendorWeightKg,
          actualWeightKg: l.splitMode === 'weighed' ? '' : l.actualWeightKg,
          heatNo: l.heatNo,
          note: l.note,
        })),
      };
      const grnId = id ? (await api('PUT', `/grns/${id}`, body), id) : (await api<{ id: number }>('POST', '/grns', body)).id;
      navigate(`/grns/${grnId}`);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <Problem message={problem ?? 'Loading…'} />;
  const used = new Set(lines.map((l) => l.poLineId));
  const err = (k: string) => errors[k];
  return (
    <section className="card card-wide">
      <Section title="Vendor and challan" aside="One vendor per GRN. The same challan number of a vendor is accepted once in a financial year.">
        <div className="fields">
          <FormField label="Vendor" required error={err('vendorId')}>
            <select name="vendorId" value={header.vendorId} disabled={lines.length > 0} onChange={(e) => setHeader({ ...header, vendorId: e.target.value })}>
              <option value="">Choose…</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.hasOpen ? '' : ' (nothing on order)'}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Vendor’s challan number" required error={err('challanNo')}>
            <input type="text" name="challanNo" value={header.challanNo} onChange={(e) => setHeader({ ...header, challanNo: e.target.value })} />
          </FormField>
          <FormField label="Challan date" required error={err('challanDate')}>
            <input type="date" name="challanDate" value={header.challanDate} onChange={(e) => setHeader({ ...header, challanDate: e.target.value })} />
          </FormField>
        </div>
        {lines.length > 0 ? <p className="small muted">Remove the lines to choose another vendor.</p> : null}
      </Section>

      {header.vendorId ? (
        <Section title="What is on order from this vendor" aside="Choose the order lines that arrived. Draft orders are listed too.">
          <table className="list">
            <thead>
              <tr>
                <th>Order</th>
                <th>Product</th>
                <th>Ordered</th>
                <th>Received</th>
                <th>Balance</th>
                {canSeeRates ? <th>Rate</th> : null}
                <th />
              </tr>
            </thead>
            <tbody>
              {open.map((o) => (
                <tr key={o.poLineId}>
                  <td>
                    {o.poNumber ?? 'Draft'} line {o.lineNo} {o.draft ? <Badge kind="warn">Draft order</Badge> : null}
                  </td>
                  <td>{o.product}</td>
                  <td>
                    {o.ordered} {o.unitWord}
                  </td>
                  <td>{o.received}</td>
                  <td>
                    <strong>{o.balance}</strong>
                  </td>
                  {canSeeRates ? <td>{o.rate ? `${rupees(o.rate)} ${o.basisWord?.replace('₹ ', '') ?? ''}` : <Badge kind="warn">No rate yet</Badge>}</td> : null}
                  <td>
                    {used.has(o.poLineId) ? (
                      <span className="muted small">Added</span>
                    ) : (
                      <button type="button" className="secondary" onClick={() => setLines([...lines, lineFromOpen(o)])}>
                        Receive this
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {open.length === 0 ? (
                <tr>
                  <td colSpan={7} className="muted">
                    Nothing is on order from this vendor.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <label className="small">
            <input type="checkbox" name="withoutPo" checked={header.withoutPo} onChange={(e) => setHeader({ ...header, withoutPo: e.target.checked })} /> Goods arrived without a purchase order — an Owner must approve it before it is posted
          </label>
          {header.withoutPo ? (
            <>
              <FormField label="Why without an order?" required error={err('noPoReason')}>
                <input type="text" name="noPoReason" value={header.noPoReason} onChange={(e) => setHeader({ ...header, noPoReason: e.target.value })} />
              </FormField>
              <button type="button" className="secondary" onClick={() => setLines([...lines, emptyFreeLine()])}>
                Add a line without an order
              </button>
            </>
          ) : null}
        </Section>
      ) : null}

      {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
      {lines.map((l, i) => {
        const at = `lines.${i + 1}`;
        return (
          <Section key={i} title={`Line ${i + 1}: ${l.product?.label ?? 'choose the product'}`} aside={l.orderText}>
            {l.poLineId === null ? (
              <FormField label="Product" required error={err(`${at}.productId`)}>
                <ProductSearch name={`${at}.productId`} label={`Line ${i + 1} product`} value={l.product} onChange={(p) => setLine(i, { product: p })} />
              </FormField>
            ) : null}
            {err(`${at}.poLineId`) ? <p className="field-error">{err(`${at}.poLineId`)}</p> : null}
            <div className="fields">
              <FormField label="Vendor’s weight (challan)" error={err(`${at}.vendorWeightKg`)}>
                <ActualWeightInput name={`${at}.vendorWeightKg`} label={`Line ${i + 1} vendor’s weight`} value={l.vendorWeightKg} onChange={(kg) => setLine(i, { vendorWeightKg: kg })} />
              </FormField>
              <FormField label="How the weight is taken" error={err(`${at}.splitMode`)}>
                <select name={`${at}.splitMode`} value={l.splitMode} onChange={(e) => setLine(i, { splitMode: e.target.value as LineForm['splitMode'] })}>
                  <option value="length">Weighed together — split by calculated weight</option>
                  <option value="weighed">Weighed piece by piece</option>
                </select>
              </FormField>
              {l.splitMode === 'length' ? (
                <FormField
                  label="Actual weight (weighed here)"
                  error={err(`${at}.actualWeightKg`)}
                  hint={settings ? `Checked against the vendor’s weight (${settings.tolerance}%) and the weight calculated from the bars (${settings.calcTolerance}%); above ${settings.limit}% an Owner approves it` : undefined}
                >
                  <ActualWeightInput name={`${at}.actualWeightKg`} label={`Line ${i + 1} actual weight`} value={l.actualWeightKg} onChange={(kg) => setLine(i, { actualWeightKg: kg })} />
                </FormField>
              ) : null}
              <FormField label="Where it goes" error={err(`${at}.location`)}>
                <select name={`${at}.location`} value={l.location} onChange={(e) => setLine(i, { location: e.target.value })}>
                  {LOCATION_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Heat number" error={err(`${at}.heatNo`)}>
                <input type="text" name={`${at}.heatNo`} value={l.heatNo} onChange={(e) => setLine(i, { heatNo: e.target.value })} />
              </FormField>
            </div>
            {canSeeRates ? (
              <div className="fields">
                {l.poLineId ? (
                  <>
                    <FormField label="Rate on this GRN" error={err(`${at}.rate`)} hint={l.poRate ? `Empty = the order’s ₹${l.poRate} ${l.basisWord?.replace('₹ ', '') ?? ''}` : 'The order has no rate yet: the value fills in when the order is confirmed'}>
                      <input type="text" name={`${at}.rate`} inputMode="decimal" size={10} value={l.rate} disabled={!l.poRate} onChange={(e) => setLine(i, { rate: e.target.value })} />
                    </FormField>
                    {l.rate && l.rate !== l.poRate ? (
                      <FormField label="Why a different rate?" required error={err(`${at}.rateReason`)}>
                        <input type="text" name={`${at}.rateReason`} value={l.rateReason} onChange={(e) => setLine(i, { rateReason: e.target.value })} />
                      </FormField>
                    ) : null}
                  </>
                ) : (
                  <>
                    <FormField label="Rate" required error={err(`${at}.rate`)}>
                      <input type="text" name={`${at}.rate`} inputMode="decimal" size={10} value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} />
                    </FormField>
                    <FormField label="Rate basis" required error={err(`${at}.rateBasis`)}>
                      <select name={`${at}.rateBasis`} value={l.rateBasis} onChange={(e) => setLine(i, { rateBasis: e.target.value })}>
                        {BASES.map((b) => (
                          <option key={b.value} value={b.value}>
                            {b.label}
                          </option>
                        ))}
                      </select>
                    </FormField>
                  </>
                )}
              </div>
            ) : null}
            <label className="small">
              <input type="checkbox" name={`${at}.bundle`} checked={l.bundle} onChange={(e) => setLine(i, { bundle: e.target.checked })} /> Bundle: several small pieces under one number
            </label>
            <div className="row">
              <span className="small muted">{l.bars ? `${l.bars} bar${l.bars > 1 ? 's' : ''} added — see the GRN.` : 'The bars are added one by one on the GRN after it is saved: each gets its number at once.'}</span>
              <span className="grow" />
              <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                Remove this line{l.bars ? ' and its bars' : ''}
              </button>
            </div>
          </Section>
        );
      })}

      <Section title="Note">
        <FormField label="Note" error={err('note')}>
          <input type="text" name="note" value={header.note} onChange={(e) => setHeader({ ...header, note: e.target.value })} />
        </FormField>
      </Section>
      <Problem message={problem && Object.keys(errors).length ? 'Some details need correcting. They are marked next to each line.' : problem} />
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
          {id ? 'Save' : 'Open the GRN — then add the bars'}
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/grns/${id}` : '/grns')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

// ---------- the view: the bars, the weight checks, posting and the approvals ----------

interface Bar {
  id: number;
  seq: number;
  pieces: number;
  lengthMm: string | null;
  widthMm: string | null;
  barNumber: string;
  actualSize: string | null;
  weighedKg: string | null;
  rack: string | null;
  heatNo: string | null;
  calcKg: string | null;
  weightKg: string | null;
  pieceValue: string | null;
  mtcPending: boolean | null;
  /** 3b2: the stock piece made from the bar at posting, and where it is now (QC hold, Samples, Rejected …). */
  pieceId: number | null;
  nowLocation: string | null;
  nowLocationLabel: string | null;
}

interface WeightCheck {
  lineId: number;
  lineNo: number;
  label: string;
  actual: string | null;
  vendor: string | null;
  calc: string | null;
  vendorDiffPct: string | null;
  calcDiffPct: string | null;
  vendorTolerance: string;
  calcTolerance: string;
  limitPct: string;
  level: 'ok' | 'difference' | 'limit';
  levelLabel: string;
}

interface GrnLine {
  id: number; lineNo: number; product: string; poNumber: string | null; poId: number | null; poLineNo: number | null; unitWord: string; basisWord: string | null; rate: string | null;
  poRate: string | null; rateReason: string | null; rateChanged: boolean; locationLabel: string; splitMode: 'length' | 'weighed'; bundle: boolean; vendorWeightKg: string | null;
  actualWeightKg: string | null; calcWeightKg: string | null; calcPreviewKg: string | null; received: string; value: string | null; heatNo: string | null;
  sizeKind: 'length' | 'plate' | 'fixed'; sectionFields: { key: string; label: string; ordered: string | null }[];
  mtcRequired: boolean;
  weightReview: 'not_needed' | 'pending' | 'accepted' | 'claim'; weightReviewLabel: string; weightReviewNote: string | null; weightReviewedBy: string | null; mayReview: boolean;
  pieces: Bar[];
}

interface GrnDetail {
  grn: {
    id: number; number: string | null; status: string; statusLabel: string; grnDate: string; vendor: string; vendorCode: string; challanNo: string; challanDate: string;
    withoutPo: boolean; noPoReason: string | null; noPoApprovedBy: string | null; weightApproval: string; weightLevel: string | null; weightApprovedBy: string | null; weightNote: string | null;
    overApproval: string; overApprovedBy: string | null; submittedBy: string | null; postedBy: string | null; postedAt: string | null; poNote: string | null; note: string | null;
    statusReason: string | null; createdBy: string; createdAt: string; version: string; problems: string[]; needsWeight: 'difference' | 'limit' | null; needsWeightLabel: string | null; needsOver: string | null;
    weightChecks: WeightCheck[];
    overReceipt: { label: string; ordered: string; before: string; now: string; overPct: string; staffPct: string; ownerPct: string | null }[];
    challanWarnings: string[]; ratePending: boolean; mtcWarnings: string[];
    reversals: { id: number; status: string; statusLabel: string; number: string | null; reason: string; requestedBy: string; requestedAt: string; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; version: string }[];
    reversalProblems: string[];
  };
  lines: GrnLine[];
  documents: { id: number; fileName: string; size: number; uploadedBy: string; uploadedAt: string }[];
  may: {
    money: boolean; edit: boolean; post: boolean; attach: boolean; postWithDifference: boolean; approveWeight: boolean; addBar: boolean; approveOver: boolean; approveNoPo: boolean;
    reopen: boolean; cancel: boolean; openDocument: boolean; openOrder: boolean; history: boolean; askReversal: boolean; reverse: boolean;
  };
}

type PostResult = { status: string; number?: string; poNotes?: string[]; message?: string; warning?: string; needsWeight?: string | null; needsOver?: string | null };

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const LEVEL_KIND: Record<string, 'ok' | 'warn' | 'missing'> = { ok: 'ok', difference: 'warn', limit: 'missing' };
const REVIEW_KIND: Record<string, 'ok' | 'warn' | 'info'> = { pending: 'warn', accepted: 'ok', claim: 'info' };

/** A yellow panel that names itself (the order screen's “Before it can be confirmed” panel, the same way). */
function WarnPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="notice notice-warn" role="status" aria-label={title}>
      <strong>{title}:</strong>
      {children}
    </div>
  );
}

const pct = (v: string | null) => (v === null ? '—' : `${v.startsWith('-') ? '' : '+'}${v}%`);

/** Q05: the three weights and the two checks of every line, side by side. */
function WeightChecks({ checks, draft }: { checks: WeightCheck[]; draft: boolean }) {
  if (!checks.length) return null;
  const c0 = checks[0]!;
  return (
    <Card title="Weight check" wide>
      <p className="small muted">
        Check A: weighed here against the vendor’s weight (tolerance {c0.vendorTolerance}%). Check B: weighed here against the weight calculated from the bars as measured (tolerance {c0.calcTolerance}%). Above {c0.limitPct}% an Owner approves it before it is posted.
        {draft ? ' While bars are still being added, the calculated weight counts only the bars added so far.' : ''}
      </p>
      <table className="list lines-table" aria-label="Weight check">
        <thead>
          <tr>
            <th>Line</th>
            <th className="num">Vendor kg</th>
            <th className="num">Calculated kg</th>
            <th className="num">Weighed kg</th>
            <th className="num">Check A</th>
            <th className="num">Check B</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr key={c.lineId}>
              <td>
                {c.lineNo}. {c.label}
              </td>
              <td className="num">{c.vendor ?? '—'}</td>
              <td className="num">{c.calc ?? '—'}</td>
              <td className="num">
                <strong>{c.actual ?? '—'}</strong>
              </td>
              <td className="num">{pct(c.vendorDiffPct)}</td>
              <td className="num">{pct(c.calcDiffPct)}</td>
              <td>
                <Badge kind={LEVEL_KIND[c.level] ?? 'plain'}>{c.levelLabel}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** "Add bar" (P01, Q01, Q03): Stores measures the bar, chooses the rack and adds it; the number is shown large at once. */
function AddBar({ grnId, line, racks, onAdded }: { grnId: number; line: GrnLine; racks: Rack[]; onAdded: () => Promise<void> }) {
  const [bar, setBar] = useState({ pieces: '1', lengthMm: '', widthMm: '', weighedKg: '', rackId: '', heatNo: '' });
  const [section, setSection] = useState<Record<string, string>>({});
  const [showSection, setShowSection] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [last, setLast] = useState<{ barNumber: string; calcKg: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const kind = line.sizeKind;
  const n = line.lineNo;
  async function add() {
    setBusy(true);
    setErrors({});
    setProblem(null);
    try {
      const filled = Object.fromEntries(Object.entries(section).filter(([, v]) => v.trim() !== ''));
      const r = await api<{ barNumber: string; calcKg: string | null; message?: string }>('POST', `/grns/${grnId}/lines/${line.id}/bars`, {
        pieces: line.bundle ? bar.pieces : '1',
        lengthMm: kind === 'fixed' ? '' : bar.lengthMm,
        widthMm: kind === 'plate' ? bar.widthMm : '',
        ...(Object.keys(filled).length ? { section: filled } : {}),
        weighedKg: line.splitMode === 'weighed' ? bar.weighedKg : '',
        rackId: bar.rackId,
        heatNo: bar.heatNo,
      });
      // The next bar usually goes to the same rack; its size is measured again.
      setBar({ ...bar, lengthMm: '', widthMm: '', weighedKg: '', pieces: '1' });
      // The GRN is shown again first, so the next Post carries the version that includes this bar; then the number.
      await onAdded();
      setLast(r);
      if (r.message) setProblem(r.message);
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }
  const e = (k: string) => errors[`bar.${k}`];
  return (
    <div className="add-bar" aria-label={`Add a bar to line ${n}`}>
      <div className="fields">
        {line.bundle ? (
          <FormField label="Pieces in the bundle" error={e('pieces')}>
            <input type="text" name={`bar.${n}.pieces`} aria-label={`Line ${n} pieces in the bundle`} inputMode="numeric" size={4} value={bar.pieces} onChange={(x) => setBar({ ...bar, pieces: x.target.value })} />
          </FormField>
        ) : null}
        {kind === 'plate' ? (
          <FormField label="Width measured (mm)" required error={e('widthMm')}>
            <input type="text" name={`bar.${n}.widthMm`} aria-label={`Line ${n} bar width`} inputMode="decimal" size={7} value={bar.widthMm} onChange={(x) => setBar({ ...bar, widthMm: x.target.value })} />
          </FormField>
        ) : null}
        {kind !== 'fixed' ? (
          <FormField label="Length measured (mm)" required error={e('lengthMm')}>
            <input type="text" name={`bar.${n}.lengthMm`} aria-label={`Line ${n} bar length`} inputMode="decimal" size={7} value={bar.lengthMm} onChange={(x) => setBar({ ...bar, lengthMm: x.target.value })} />
          </FormField>
        ) : null}
        {line.splitMode === 'weighed' ? (
          <FormField label="Weight of this bar" required error={e('weighedKg')}>
            <ActualWeightInput name={`bar.${n}.weighedKg`} label={`Line ${n} bar weight`} value={bar.weighedKg} onChange={(kg) => setBar({ ...bar, weighedKg: kg })} />
          </FormField>
        ) : null}
        <FormField label="Rack" required error={e('rackId')}>
          <RackSelect name={`bar.${n}.rackId`} label={`Line ${n} bar rack`} racks={racks} value={bar.rackId} onChange={(v) => setBar({ ...bar, rackId: v })} />
        </FormField>
        <FormField label="Heat number (if different)" error={e('heatNo')}>
          <input type="text" name={`bar.${n}.heatNo`} aria-label={`Line ${n} bar heat number`} size={10} value={bar.heatNo} onChange={(x) => setBar({ ...bar, heatNo: x.target.value })} />
        </FormField>
      </div>
      {line.sectionFields.length ? (
        <label className="small">
          <input type="checkbox" checked={showSection} onChange={(x) => (setShowSection(x.target.checked), x.target.checked ? null : setSection({}))} /> The actual size differs from the ordered one (for example Ø51 instead of Ø50)
        </label>
      ) : null}
      {showSection ? (
        <div className="fields">
          {line.sectionFields.map((f) => (
            <FormField key={f.key} label={`Actual ${f.label} (mm)`} hint={f.ordered ? `Ordered ${f.ordered}` : undefined} error={e(`section.${f.key}`)}>
              <input type="text" name={`bar.${n}.section.${f.key}`} aria-label={`Line ${n} actual ${f.label}`} inputMode="decimal" size={7} value={section[f.key] ?? ''} onChange={(x) => setSection({ ...section, [f.key]: x.target.value })} />
            </FormField>
          ))}
        </div>
      ) : null}
      <Problem message={problem && Object.keys(errors).length ? 'Some details of the bar need correcting.' : problem} />
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => void add()}>
          Add bar
        </button>
      </div>
      {last ? (
        <div className="bar-number" role="status" aria-label="Bar number given">
          <span className="small">Write this number on the bar end with the paint marker:</span>
          <strong>{last.barNumber}</strong>
          {last.calcKg ? <span className="small muted">Calculated {last.calcKg} kg</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Q05: an Owner marks a weight difference posted by Stores — Accepted, or Claim from vendor (with a note for the bill, D03). */
function WeightReview({ grnId, version, line, onDone }: { grnId: number; version: string; line: GrnLine; onDone: () => Promise<void> }) {
  const [note, setNote] = useState('');
  // Given on the GRN as shown (Codex P1 sweep): a GRN changed since is refused and shown again.
  const review = (decision: 'accepted' | 'claim') => api('POST', `/grns/${grnId}/lines/${line.id}/weight-review`, { decision, note, version }).then(onDone);
  return (
    <div className="row" aria-label={`Review the weight difference of line ${line.lineNo}`}>
      <input type="text" aria-label={`Line ${line.lineNo} review note`} placeholder="Note (needed for a claim)" value={note} onChange={(e) => setNote(e.target.value)} />
      <ActButton label="Accepted" run={() => review('accepted')} />
      <ActButton label="Claim from vendor" kind="primary" run={() => review('claim')} />
    </div>
  );
}

export function GrnViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<GrnDetail | null>(null);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [weightReason, setWeightReason] = useState('');
  const [decision, setDecision] = useState<'accepted' | 'claim'>('accepted');
  const [weightNote, setWeightNote] = useState('');
  const [key, setKey] = useState(0);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/grns/${id}`));
      setKey((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const addBar = data?.may.addBar ?? false;
  useEffect(() => {
    let live = true;
    if (!addBar) return;
    api<{ racks: Rack[] }>('GET', '/grns/defaults')
      .then((r) => live && setRacks(r.racks))
      .catch(() => live && setRacks([]));
    return () => {
      live = false;
    };
  }, [addBar]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const g = data.grn;
  // The GRN is shown again before the result is said, so the next button always carries the current version.
  const after = async (r: PostResult) => {
    await load();
    if (r.status === 'posted') setNotice(`Posted as ${r.number}. The bars are in stock and the order is updated.${r.poNotes?.length ? ` ${r.poNotes.join(' ')}` : ''}${r.warning ? ` ${r.warning}` : ''}`);
    else
      setNotice(
        r.message ??
          `Waiting: ${[r.needsWeight ? 'the weight difference is above the upper limit — an Owner approves it, with the weighbridge photo' : '', r.needsOver ? `more than ordered — ${r.needsOver === 'owner' ? 'only an Owner' : 'Purchase or an Owner'} accepts it` : ''].filter(Boolean).join('; ')}.`,
      );
  };
  const difference = g.status === 'draft' && g.needsWeight !== null;
  // N08 (3b2): the reversal waiting for an Owner, if any.
  const waitingReversal = g.reversals.find((r) => r.status === 'requested') ?? null;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/grns" onClick={(e) => (e.preventDefault(), navigate('/grns'))}>
              Goods receipts
            </a>
          </div>
          <h2>{g.number ? <code>{g.number}</code> : g.status === 'draft' ? 'Open GRN (draft)' : 'Draft GRN'}</h2>
          <div>
            <Badge kind={STATUS_KIND[g.status] ?? 'plain'}>{g.statusLabel}</Badge> {g.withoutPo ? <Badge kind="warn">Without an order</Badge> : null} {g.ratePending ? <Badge kind="warn">Rate pending</Badge> : null}{' '}
            <span className="small muted">
              {g.vendor} — challan {g.challanNo} of {dayText(g.challanDate)}. Made by {g.createdBy}
              {g.postedBy ? `, posted by ${g.postedBy} ${when(g.postedAt!)}` : ''}
            </span>
          </div>
          {g.statusReason ? <div className="small">Reason: {g.statusReason}</div> : null}
        </div>
        <div className="view-actions">
          <HowToButton slug="grn" />
          {data.may.edit ? (
            <button type="button" className="secondary" onClick={() => navigate(`/grns/${id}/edit`)}>
              Change the lines
            </button>
          ) : null}
          {data.may.approveNoPo ? (
            <ActButton label="Approve receiving without an order" kind="primary" run={() => api('POST', `/grns/${id}/approve-without-po`, { version: g.version }).then(async () => (await load(), setNotice('Approved: it can be posted now.')))} />
          ) : null}
          {data.may.post && !(g.needsWeight === 'difference' && !data.may.postWithDifference) ? (
            <ActButton label="Post" kind="primary" run={() => api<PostResult>('POST', `/grns/${id}/post`, { version: g.version, weightReason }).then(after)} />
          ) : null}
          {data.may.approveOver ? <ActButton label="Accept the extra quantity" kind="primary" run={() => api<PostResult>('POST', `/grns/${id}/approve-over`, { version: g.version }).then(after)} /> : null}
          {data.may.reopen ? <ReasonAction label="Take back to draft" placeholder="Why? e.g. weight re-checked" onConfirm={(reason) => api('POST', `/grns/${id}/reopen`, { reason, version: g.version }).then(async () => (await load(), setNotice('Back to draft: it can be changed and posted again.')))} /> : null}
          {data.may.askReversal ? (
            <ReasonAction label="Ask to reverse" placeholder="What is wrong? e.g. entered against the wrong vendor" onConfirm={(reason) => api('POST', `/grns/${id}/reversal`, { reason }).then(async () => (await load(), setNotice('Asked: an Owner reverses it or refuses. The Owners have been told.')))} />
          ) : null}
          {data.may.reverse && waitingReversal ? (
            <>
              <ActButton label="Reverse the GRN" kind="danger" run={() => api<{ message: string }>('POST', `/grn-reversals/${waitingReversal.id}/reverse`, { version: waitingReversal.version }).then(async (r) => (await load(), setNotice(r.message)))} />
              <ReasonAction label="Refuse the reversal" placeholder="Why not? e.g. a bar is already sold" onConfirm={(note) => api('POST', `/grn-reversals/${waitingReversal.id}/refuse`, { version: waitingReversal.version, note }).then(async () => (await load(), setNotice('Refused: the GRN stays as it is.')))} />
            </>
          ) : null}
          {data.may.cancel ? <ReasonAction label="Cancel the GRN" kind="danger" placeholder="Why? e.g. goods sent back" onConfirm={(reason) => api('POST', `/grns/${id}/cancel`, { reason }).then(async () => (await load(), setNotice('Cancelled. It stays on record; its bar numbers are kept as void.')))} /> : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {g.challanWarnings.map((w) => (
        <Notice key={w}>{w}</Notice>
      ))}
      {waitingReversal ? (
        <WarnPanel title="Reversal asked for">
          <p className="small">
            {waitingReversal.requestedBy} asked {when(waitingReversal.requestedAt)}: {waitingReversal.reason}. An Owner reverses it — the bars leave stock and the order quantities go back — or refuses it.
          </p>
          {g.reversalProblems.length ? (
            <ul>
              {g.reversalProblems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : (
            <p className="small">Nothing stops it: no bar of this GRN has gone out of stock.</p>
          )}
        </WarnPanel>
      ) : null}
      {g.reversals
        .filter((r) => r.status !== 'requested')
        .map((r) => (
          <Notice key={r.id}>
            {r.status === 'posted'
              ? `Reversed by ${r.number} — ${r.decidedBy}, ${when(r.decidedAt!)}. Reason: ${r.reason}. The bars left stock and the order quantities went back; enter the goods again on a new GRN.`
              : `Reversal refused by ${r.decidedBy}, ${when(r.decidedAt!)}: ${r.decisionNote}. (Asked by ${r.requestedBy}: ${r.reason}.)`}
          </Notice>
        ))}
      {g.mtcWarnings.length ? (
        <WarnPanel title="MTC is pending">
          <ul>
            {g.mtcWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          {g.status === 'draft' ? <p className="small">Posting is allowed. When the MTC comes, attach it on the MTC page: the mark is cleared on the bars of its heat.</p> : null}
        </WarnPanel>
      ) : null}
      {g.status === 'draft' && g.problems.length ? (
        <WarnPanel title="Before it can be posted">
          <ul>
            {g.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </WarnPanel>
      ) : null}
      <WeightChecks checks={g.weightChecks} draft={g.status === 'draft'} />
      {difference ? (
        <WarnPanel title={g.needsWeight === 'limit' ? 'Weight difference above the upper limit' : 'Weight difference above the tolerance'}>
          {g.needsWeight === 'difference' ? (
            data.may.postWithDifference ? (
              <p className="small">Give the reason and attach the weighbridge photo, then post. The stock can be used at once; an Owner is told and later marks it Accepted or Claim from vendor.</p>
            ) : (
              <p className="small">Stores, an Owner or the Accounts head posts it, with the reason and the weighbridge photo.</p>
            )
          ) : (
            <p className="small">Posting sends it to an Owner, who approves it with the weighbridge photo before it counts as stock.</p>
          )}
          {data.may.post && (g.needsWeight === 'limit' || data.may.postWithDifference) ? (
            <FormField label="Reason for the difference" required={g.needsWeight === 'difference'}>
              <input type="text" name="weightReason" value={weightReason} onChange={(e) => setWeightReason(e.target.value)} placeholder="e.g. weighbridge slip shows 515 kg" />
            </FormField>
          ) : null}
        </WarnPanel>
      ) : null}
      {g.status !== 'draft' && g.weightApproval === 'approved' ? (
        <Notice>
          {g.weightLevel === 'limit' ? 'Weight difference above the upper limit — approved by' : 'Weight difference — posted with a reason by'} {g.weightApprovedBy} with the weighbridge photo{g.weightNote ? `: ${g.weightNote}` : ''}.
        </Notice>
      ) : null}
      {g.status === 'waiting' && g.weightApproval === 'pending' ? (
        <WarnPanel title="Waiting for an Owner: the weight difference is above the upper limit">{g.weightNote ? <p className="small">Reason given: {g.weightNote}</p> : null}</WarnPanel>
      ) : null}
      {g.overReceipt.length ? (
        <WarnPanel title={g.overApproval === 'approved' ? `More than ordered — accepted by ${g.overApprovedBy}` : 'More than ordered'}>
          <ul>
            {g.overReceipt.map((o) => (
              <li key={o.label}>
                {o.label}: ordered {o.ordered}, received before {o.before}, now {o.now} — {o.overPct}% over. Purchase or an Owner may accept up to {o.staffPct}%{o.ownerPct ? `; an Owner up to ${o.ownerPct}%` : '; above it an Owner'}.
              </li>
            ))}
          </ul>
        </WarnPanel>
      ) : null}
      {g.status === 'posted' && g.overApproval === 'approved' ? <Notice>More than ordered — accepted by {g.overApprovedBy}.</Notice> : null}
      {g.poNote ? <Notice>{g.poNote}</Notice> : null}
      {g.withoutPo ? <p className="small">Without an order: {g.noPoReason}{g.noPoApprovedBy ? ` — approved by ${g.noPoApprovedBy}` : ' — waiting for an Owner’s approval'}</p> : null}
      {data.may.approveWeight || data.may.attach || data.documents.length ? (
        <Card title="Weighbridge photo" wide>
          {data.documents.length ? (
            <ul>
              {data.documents.map((d) => (
                <li key={d.id}>
                  {data.may.openDocument ? (
                    <a href={`/grn-documents/${d.id}/${encodeURIComponent(d.fileName)}`} target="_blank" rel="noreferrer">
                      {d.fileName}
                    </a>
                  ) : (
                    d.fileName
                  )}{' '}
                  <span className="small muted">
                    attached by {d.uploadedBy}, {when(d.uploadedAt)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No photo attached yet.</p>
          )}
          {data.may.attach ? (
            <div className="row">
              <input type="file" aria-label="Weighbridge photo" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
              <ActButton
                label="Attach the photo"
                run={async () => {
                  if (!photo) throw new Error('Choose the photo first.');
                  if (photo.size > MAX_PHOTO_BYTES) throw new Error('The file is larger than 5 MB.');
                  await api('POST', `/grns/${id}/documents`, { fileName: photo.name, fileBase64: await readFileBase64(photo) });
                  setPhoto(null);
                  // The GRN is shown again first, so a Post right after carries the version with this photo (step 2h,
                  // found by CI: "Photo attached." came before the reload, and an immediate Post was refused as changed).
                  await load();
                  setNotice('Photo attached.');
                }}
              />
            </div>
          ) : null}
          {data.may.approveWeight ? (
            <div className="row" aria-label="Owner’s weight approval">
              <select aria-label="Decision on the weight" value={decision} onChange={(e) => setDecision(e.target.value as 'accepted' | 'claim')}>
                <option value="accepted">Accepted</option>
                <option value="claim">Claim from vendor</option>
              </select>
              <input type="text" aria-label="Note with the weight approval" placeholder={decision === 'claim' ? 'What is claimed (needed)' : 'Note (optional)'} value={weightNote} onChange={(e) => setWeightNote(e.target.value)} />
              <ActButton label="Approve the weight" kind="primary" run={() => api<PostResult>('POST', `/grns/${id}/approve-weight`, { version: g.version, decision, note: weightNote }).then(after)} />
            </div>
          ) : null}
        </Card>
      ) : null}
      {g.note ? <p>{g.note}</p> : null}
      {data.lines.map((l) => (
        <Card key={l.id} title={`Line ${l.lineNo}: ${l.product}`} wide>
          <Facts>
            <Fact label="Order">
              {l.poId && data.may.openOrder ? (
                <a href={`/purchase-orders/${l.poId}`} onClick={(e) => (e.preventDefault(), navigate(`/purchase-orders/${l.poId}`))}>
                  {l.poNumber ?? 'Draft order'} line {l.poLineNo}
                </a>
              ) : l.poId ? (
                `${l.poNumber ?? 'Draft order'} line ${l.poLineNo}`
              ) : (
                'Without an order'
              )}
            </Fact>
            <Fact label="Weights">
              Vendor {l.vendorWeightKg ?? '—'} kg · calculated {l.calcWeightKg ?? l.calcPreviewKg ?? '—'} kg · weighed <strong>{l.actualWeightKg ?? '—'} kg</strong>
            </Fact>
            <Fact label="Received">
              {l.received} {l.unitWord}
            </Fact>
            <Fact label="Goes to">{l.locationLabel}</Fact>
            {data.may.money ? (
              <Fact label="Rate">
                {l.rate ? `${rupees(l.rate)} ${l.basisWord?.replace('₹ ', '') ?? ''}` : <Badge kind="warn">Rate pending</Badge>}
                {l.rateChanged ? (
                  <>
                    {' '}
                    <Badge kind="warn">Differs from the order’s {rupees(l.poRate)}</Badge> <span className="small">{l.rateReason}</span>
                  </>
                ) : null}
              </Fact>
            ) : null}
            {data.may.money && l.value ? <Fact label="Stock value">{rupees(l.value)}</Fact> : null}
            <Fact label="Heat number">{l.heatNo ?? <Badge kind="missing">Missing</Badge>}</Fact>
            {l.mtcRequired ? (
              <Fact label="MTC">
                <Badge kind="warn">MTC required by the order — MTC pending</Badge>
              </Fact>
            ) : null}
            {l.weightReview !== 'not_needed' ? (
              <Fact label="Weight difference">
                <Badge kind={REVIEW_KIND[l.weightReview] ?? 'plain'}>{l.weightReviewLabel}</Badge>
                {l.weightReviewedBy ? <span className="small"> — {l.weightReviewedBy}{l.weightReviewNote ? `: ${l.weightReviewNote}` : ''}</span> : null}
              </Fact>
            ) : null}
          </Facts>
          {l.mayReview ? <WeightReview grnId={id} version={g.version} line={l} onDone={load} /> : null}
          <table className="list lines-table" aria-label={`Bars of line ${l.lineNo}`}>
            <thead>
              <tr>
                <th>#</th>
                <th>Bar number</th>
                <th>Pcs</th>
                <th>Size measured</th>
                <th className="num">Calculated kg</th>
                <th className="num">kg</th>
                <th>Rack</th>
                {g.status !== 'draft' && g.status !== 'waiting' && g.status !== 'cancelled' ? <th>Now</th> : null}
                {data.may.money ? <th className="num">Value</th> : null}
                {data.may.addBar ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {l.pieces.map((p) => (
                <tr key={p.id}>
                  <td>{p.seq}</td>
                  <td>
                    <code>{p.barNumber}</code>
                  </td>
                  <td>{p.pieces > 1 ? <Badge kind="info">Bundle of {p.pieces}</Badge> : p.pieces}</td>
                  <td>
                    {p.mtcPending ? (
                      <>
                        <Badge kind="warn">MTC pending</Badge>{' '}
                      </>
                    ) : null}
                    {p.widthMm ? `${p.widthMm} × ${p.lengthMm} mm` : p.lengthMm ? `${p.lengthMm} mm` : 'Fixed size'}
                    {p.actualSize ? (
                      <>
                        {' '}
                        <Badge kind="info">Actual {p.actualSize}</Badge>
                      </>
                    ) : null}
                  </td>
                  <td className="num">{p.calcKg ?? '—'}</td>
                  <td className="num">{p.weightKg ?? '—'}</td>
                  <td>{p.rack ? <code>{p.rack}</code> : '—'}</td>
                  {g.status !== 'draft' && g.status !== 'waiting' && g.status !== 'cancelled' ? (
                    <td>
                      {p.pieceId ? (
                        <a href={`/qc/bars/${p.pieceId}`} onClick={(e) => (e.preventDefault(), navigate(`/qc/bars/${p.pieceId}`))}>
                          {p.nowLocationLabel}
                        </a>
                      ) : (
                        '—'
                      )}
                    </td>
                  ) : null}
                  {data.may.money ? <td className="num">{g.status === 'posted' ? (p.pieceValue ? rupees(p.pieceValue) : <Badge kind="warn">Rate pending</Badge>) : '—'}</td> : null}
                  {data.may.addBar ? (
                    <td>
                      <ReasonAction
                        label="Remove"
                        kind="secondary"
                        placeholder="Why? The number stays on record as void"
                        onConfirm={(reason) => api<{ message?: string }>('POST', `/grns/${id}/bars/${p.id}/remove`, { reason }).then(async (r) => (await load(), setNotice(`Bar ${p.barNumber} removed: its number is kept as void and never given again.${r.message ? ` ${r.message}` : ''}`)))}
                      />
                    </td>
                  ) : null}
                </tr>
              ))}
              {l.pieces.length === 0 ? (
                <tr>
                  <td colSpan={9} className="muted">
                    No bars yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {data.may.addBar ? <AddBar grnId={id} line={l} racks={racks} onAdded={load} /> : null}
        </Card>
      ))}
      {data.may.history ? (
        <Card title="History" wide>
          <History key={key} endpoint={`/grns/${id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}
