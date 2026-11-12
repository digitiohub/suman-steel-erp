// Phase 3b1 — goods receipt (GRN): one vendor, its challan, lines from that vendor's open order lines (draft orders
// too, N04), three weights on every line (Q03), each piece with its rack (Q11), split of the actual weight by length or
// weighed piece by piece (Q04), Nominal or Measured lengths (Q06). Posting takes the GRN number, puts the pieces in
// stock and updates the orders (O09). Outside the weight tolerance (Q05) or above the order (O14) it waits for the
// right person. The server checks every permission and rule; the buttons only follow what it says each person may do.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, message } from '../api';
import { ActButton, Badge, Fact, Facts, FormField, History, ListPage, ReasonAction, rupees, Section, when } from '../masters/kit';
import { navigate } from '../router';
import { Card, Notice, Problem } from '../ui';
import { dayText } from './Requisitions';
import { ActualWeightInput, LOCATION_OPTIONS, ProductSearch, RackSelect, type ProductChoice, type Rack } from './Stock';
import { readFileBase64 } from './Vendors';

const STATUS_KIND: Record<string, 'plain' | 'ok' | 'warn' | 'off' | 'info'> = { draft: 'plain', waiting: 'warn', posted: 'ok', cancelled: 'off' };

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
}

export function GrnsScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">Goods received from a vendor, against its challan. Each piece gets its own number and rack; posting puts it in stock and updates the order (N01, O09).</p>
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
            ],
          },
        ]}
        dateFilters={[
          { key: 'from', label: 'From' },
          { key: 'to', label: 'To' },
        ]}
        columns={[
          { key: 'number', label: 'GRN', render: (r) => (r.number ? <code>{r.number}</code> : <span className="muted">Draft</span>) },
          { key: 'date', label: 'Date', render: (r) => dayText(r.grnDate) },
          { key: 'vendor', label: 'Vendor', render: (r) => r.vendor },
          { key: 'challan', label: 'Challan', render: (r) => `${r.challanNo}, ${dayText(r.challanDate)}` },
          { key: 'orders', label: 'Orders', render: (r) => (r.withoutPo ? <Badge kind="warn">Without an order</Badge> : r.orders) },
          { key: 'products', label: 'Products', render: (r) => r.products },
          { key: 'kg', label: 'Actual kg', render: (r) => r.actualKg },
          { key: 'status', label: 'Status', render: (r) => <Badge kind={STATUS_KIND[r.status] ?? 'plain'}>{r.statusLabel}</Badge> },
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

// ---------- the form ----------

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
  /** The order's length, else the product's first mill length (P09): a bar's length until measured (Q06). */
  nominalMm: string | null;
  rate: string | null;
  rateBasis: string | null;
  basisWord: string | null;
  sizeKind: 'length' | 'plate' | 'fixed';
  draft: boolean;
}

interface PieceForm {
  pieces: string;
  lengthMm: string;
  widthMm: string;
  /** Q06: the length was entered or confirmed (Measured); a length left at the order's mill length is Nominal. */
  lengthMeasured: boolean;
  weighedKg: string;
  rackId: string;
}

interface LineForm {
  poLineId: number | null;
  product: ProductChoice | null;
  orderText: string;
  unitWord: string;
  nominal: string | null;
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
  pieces: PieceForm[];
}

const BASES = [
  { value: 'per_kg', label: 'per kg' },
  { value: 'per_piece', label: 'per piece' },
  { value: 'per_bar', label: 'per bar' },
  { value: 'per_metre', label: 'per metre' },
  { value: 'per_lot', label: 'per lot' },
  { value: 'per_service', label: 'per service' },
];

function newPiece(line: Pick<LineForm, 'nominal' | 'product'>, rackId = ''): PieceForm {
  const hasLength = line.product?.sizeKind === 'length';
  return { pieces: '1', lengthMm: hasLength ? (line.nominal ?? '') : '', widthMm: '', lengthMeasured: false, weighedKg: '', rackId };
}

function lineFromOpen(o: OpenLine): LineForm {
  const product: ProductChoice = { id: o.productId, code: '', label: o.product, sizeKind: o.sizeKind, millLength: o.nominalMm };
  const base = { nominal: o.nominalMm, product };
  return {
    poLineId: o.poLineId,
    product,
    orderText: `${o.poNumber ?? 'Draft order'} line ${o.lineNo}: ordered ${o.ordered} ${o.unitWord}, received ${o.received}, balance ${o.balance}${o.draft ? ' — draft order' : ''}`,
    unitWord: o.unitWord,
    nominal: o.nominalMm,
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
    pieces: [newPiece(base)],
  };
}

const emptyFreeLine = (): LineForm => ({
  poLineId: null,
  product: null,
  orderText: 'Without an order (N03)',
  unitWord: 'kg',
  nominal: null,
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
  pieces: [],
});

const todayText = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function GrnFormScreen({ id, canSeeRates }: { id?: number; canSeeRates: boolean }) {
  const [vendors, setVendors] = useState<{ id: number; code: string; name: string; hasOpen: boolean }[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [tolerance, setTolerance] = useState<string | null>(null);
  const [header, setHeader] = useState({ vendorId: '', challanNo: '', challanDate: todayText(), withoutPo: false, noPoReason: '', note: '' });
  const [open, setOpen] = useState<OpenLine[]>([]);
  const [lines, setLines] = useState<LineForm[]>([]);
  const [addCount, setAddCount] = useState<Record<number, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!id);

  useEffect(() => {
    api<{ vendors: typeof vendors }>('GET', '/grns/vendor-choices')
      .then((r) => setVendors(r.vendors))
      .catch((err) => setProblem(message(err)));
    api<{ racks: Rack[]; settings: { tolerance: string } }>('GET', '/grns/defaults')
      .then((r) => (setRacks(r.racks), setTolerance(r.settings.tolerance)))
      .catch(() => setRacks([]));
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
        poLineId: number | null; productId: number; productCode: string; product: string; sizeKind: 'length' | 'plate' | 'fixed'; unitWord: string; poNumber: string | null; poLineNo: number | null;
        ordered: string | null; nominalMm: string | null; poRate: string | null; basisWord: string | null; rate: string | null; rateBasis: string | null; rateReason: string | null; location: string;
        splitMode: 'length' | 'weighed'; bundle: boolean; vendorWeightKg: string | null; actualWeightKg: string | null; heatNo: string | null; note: string | null;
        pieces: { pieces: number; lengthMm: string | null; widthMm: string | null; lengthMeasured: boolean; weighedKg: string | null; rackId: number | null }[];
      }[];
    }>('GET', `/grns/${id}`)
      .then((r) => {
        if (!live) return;
        const g = r.grn;
        setHeader({ vendorId: String(g.vendorId), challanNo: g.challanNo, challanDate: g.challanDate, withoutPo: g.withoutPo, noPoReason: g.noPoReason ?? '', note: g.note ?? '' });
        setLines(
          r.lines.map((l) => ({
            poLineId: l.poLineId,
            product: { id: l.productId, code: l.productCode, label: l.product, sizeKind: l.sizeKind, millLength: l.nominalMm },
            orderText: l.poLineId ? `${l.poNumber ?? 'Draft order'} line ${l.poLineNo}: ordered ${l.ordered} ${l.unitWord}` : 'Without an order (N03)',
            unitWord: l.unitWord,
            nominal: l.nominalMm,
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
            pieces: l.pieces.map((p) => ({ pieces: String(p.pieces), lengthMm: p.lengthMm ?? '', widthMm: p.widthMm ?? '', lengthMeasured: p.lengthMeasured, weighedKg: p.weighedKg ?? '', rackId: p.rackId ? String(p.rackId) : '' })),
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
  const setPiece = (i: number, k: number, patch: Partial<PieceForm>) => setLine(i, { pieces: lines[i]!.pieces.map((p, j) => (j === k ? { ...p, ...patch } : p)) });

  async function save(thenPost: boolean) {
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
          pieces: l.pieces.map((p) => ({ pieces: p.pieces, lengthMm: p.lengthMm, widthMm: p.widthMm, lengthMeasured: p.lengthMeasured, weighedKg: l.splitMode === 'weighed' ? p.weighedKg : '', rackId: p.rackId })),
        })),
      };
      const grnId = id ? (await api('PUT', `/grns/${id}`, body), id) : (await api<{ id: number }>('POST', '/grns', body)).id;
      if (thenPost) {
        const version = (await api<{ grn: { version: string } }>('GET', `/grns/${grnId}`)).grn.version;
        try {
          await api('POST', `/grns/${grnId}/post`, { version });
        } catch {
          // Saved; the view shows what still stops the posting.
        }
      }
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
      <Section title="Vendor and challan" aside="One vendor per GRN. The same challan number of a vendor is accepted once in a financial year (N02).">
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
            <input name="challanNo" value={header.challanNo} onChange={(e) => setHeader({ ...header, challanNo: e.target.value })} />
          </FormField>
          <FormField label="Challan date" required error={err('challanDate')}>
            <input type="date" name="challanDate" value={header.challanDate} onChange={(e) => setHeader({ ...header, challanDate: e.target.value })} />
          </FormField>
        </div>
        {lines.length > 0 ? <p className="small muted">Remove the lines to choose another vendor.</p> : null}
      </Section>

      {header.vendorId ? (
        <Section title="What is on order from this vendor" aside="Choose the order lines that arrived. Draft orders are listed too (N04).">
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
                  {canSeeRates ? <td>{o.rate ? `${rupees(o.rate)} ${o.basisWord}` : <Badge kind="warn">No rate yet</Badge>}</td> : null}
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
            <input type="checkbox" name="withoutPo" checked={header.withoutPo} onChange={(e) => setHeader({ ...header, withoutPo: e.target.checked })} /> Goods arrived without a purchase order — an Owner must approve it before it is posted (N03)
          </label>
          {header.withoutPo ? (
            <>
              <FormField label="Why without an order?" required error={err('noPoReason')}>
                <input name="noPoReason" value={header.noPoReason} onChange={(e) => setHeader({ ...header, noPoReason: e.target.value })} />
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
        const kind = l.product?.sizeKind;
        return (
          <Section key={i} title={`Line ${i + 1}: ${l.product?.label ?? 'choose the product'}`} aside={l.orderText}>
            {l.poLineId === null ? (
              <FormField label="Product" required error={err(`${at}.productId`)}>
                <ProductSearch name={`${at}.productId`} label={`Line ${i + 1} product`} value={l.product} onChange={(p) => setLine(i, { product: p, nominal: p?.millLength ?? null, pieces: p ? [newPiece({ product: p, nominal: p.millLength })] : [] })} />
              </FormField>
            ) : null}
            {err(`${at}.poLineId`) ? <p className="field-error">{err(`${at}.poLineId`)}</p> : null}
            <div className="fields">
              <FormField label="Vendor’s weight (challan)" error={err(`${at}.vendorWeightKg`)}>
                <ActualWeightInput name={`${at}.vendorWeightKg`} label={`Line ${i + 1} vendor’s weight`} value={l.vendorWeightKg} onChange={(kg) => setLine(i, { vendorWeightKg: kg })} />
              </FormField>
              <FormField label="How the weight is taken" error={err(`${at}.splitMode`)}>
                <select name={`${at}.splitMode`} value={l.splitMode} onChange={(e) => setLine(i, { splitMode: e.target.value as LineForm['splitMode'] })}>
                  <option value="length">Weighed together — split by length / size</option>
                  <option value="weighed">Weighed piece by piece</option>
                </select>
              </FormField>
              {l.splitMode === 'length' ? (
                <FormField label="Actual weight (weighed here)" required error={err(`${at}.actualWeightKg`)} hint={tolerance ? `Outside ${tolerance}% of the vendor’s (or calculated) weight it waits for approval (Q05)` : undefined}>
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
                <input name={`${at}.heatNo`} value={l.heatNo} onChange={(e) => setLine(i, { heatNo: e.target.value })} />
              </FormField>
            </div>
            {canSeeRates ? (
              <div className="fields">
                {l.poLineId ? (
                  <>
                    <FormField label="Rate on this GRN" error={err(`${at}.rate`)} hint={l.poRate ? `Empty = the order’s ₹${l.poRate} ${l.basisWord} (N09)` : 'The order has no rate yet: the value fills in when the order is confirmed (N04)'}>
                      <input name={`${at}.rate`} inputMode="decimal" size={10} value={l.rate} disabled={!l.poRate} onChange={(e) => setLine(i, { rate: e.target.value })} />
                    </FormField>
                    {l.rate && l.rate !== l.poRate ? (
                      <FormField label="Why a different rate?" required error={err(`${at}.rateReason`)}>
                        <input name={`${at}.rateReason`} value={l.rateReason} onChange={(e) => setLine(i, { rateReason: e.target.value })} />
                      </FormField>
                    ) : null}
                  </>
                ) : (
                  <>
                    <FormField label="Rate" required error={err(`${at}.rate`)}>
                      <input name={`${at}.rate`} inputMode="decimal" size={10} value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} />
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
              <input type="checkbox" name={`${at}.bundle`} checked={l.bundle} onChange={(e) => setLine(i, { bundle: e.target.checked })} /> Bundle: several small pieces under one number (Q01)
            </label>
            {err(`${at}.pieces`) ? <p className="field-error">{err(`${at}.pieces`)}</p> : null}
            <table className="lines-table">
              <thead>
                <tr>
                  <th>#</th>
                  {l.bundle ? <th>Pieces</th> : null}
                  {kind === 'plate' ? <th>Width mm</th> : null}
                  {kind !== 'fixed' ? <th>Length mm</th> : null}
                  {l.splitMode === 'weighed' ? <th>Weight</th> : null}
                  <th>Rack</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {l.pieces.map((p, k) => {
                  const pe = (f: string) => err(`${at}.pieces.${k + 1}.${f}`);
                  const nominal = kind === 'length' && !p.lengthMeasured && l.nominal !== null && p.lengthMm === l.nominal;
                  return (
                    <tr key={k}>
                      <td>{k + 1}</td>
                      {l.bundle ? (
                        <td>
                          <input name={`${at}.pieces.${k}.pieces`} aria-label={`Line ${i + 1} piece ${k + 1} count`} inputMode="numeric" size={4} value={p.pieces} onChange={(e) => setPiece(i, k, { pieces: e.target.value })} />
                          {pe('pieces') ? <div className="field-error">{pe('pieces')}</div> : null}
                        </td>
                      ) : null}
                      {kind === 'plate' ? (
                        <td>
                          <input name={`${at}.pieces.${k}.widthMm`} aria-label={`Line ${i + 1} piece ${k + 1} width`} inputMode="decimal" size={7} value={p.widthMm} onChange={(e) => setPiece(i, k, { widthMm: e.target.value })} />
                          {pe('widthMm') ? <div className="field-error">{pe('widthMm')}</div> : null}
                        </td>
                      ) : null}
                      {kind !== 'fixed' ? (
                        <td>
                          <input name={`${at}.pieces.${k}.lengthMm`} aria-label={`Line ${i + 1} piece ${k + 1} length`} inputMode="decimal" size={7} value={p.lengthMm} onChange={(e) => setPiece(i, k, { lengthMm: e.target.value, lengthMeasured: false })} />{' '}
                          {kind === 'length' ? (
                            nominal ? (
                              <>
                                <Badge kind="warn">Nominal</Badge>{' '}
                                <button type="button" className="link-button" onClick={() => setPiece(i, k, { lengthMeasured: true })}>
                                  Confirm measured
                                </button>
                              </>
                            ) : p.lengthMm ? (
                              <Badge kind="ok">Measured</Badge>
                            ) : null
                          ) : null}
                          {pe('lengthMm') ? <div className="field-error">{pe('lengthMm')}</div> : null}
                        </td>
                      ) : null}
                      {l.splitMode === 'weighed' ? (
                        <td>
                          <ActualWeightInput name={`${at}.pieces.${k}.weighedKg`} label={`Line ${i + 1} piece ${k + 1} weight`} value={p.weighedKg} onChange={(kg) => setPiece(i, k, { weighedKg: kg })} error={pe('weighedKg')} />
                        </td>
                      ) : null}
                      <td>
                        <RackSelect name={`${at}.pieces.${k}.rackId`} label={`Line ${i + 1} piece ${k + 1} rack`} racks={racks} value={p.rackId} onChange={(v) => setPiece(i, k, { rackId: v })} error={pe('rackId')} />
                      </td>
                      <td>
                        <button type="button" className="link-button" onClick={() => setLine(i, { pieces: l.pieces.filter((_, j) => j !== k) })}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="row">
              <input aria-label={`Line ${i + 1} how many pieces to add`} inputMode="numeric" size={3} value={addCount[i] ?? '1'} onChange={(e) => setAddCount({ ...addCount, [i]: e.target.value })} />
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  const n = /^\d{1,3}$/.test(addCount[i] ?? '1') ? Number(addCount[i] ?? '1') : 1;
                  setLine(i, { pieces: [...l.pieces, ...Array.from({ length: Math.max(1, n) }, () => newPiece(l))] });
                }}
              >
                Add pieces
              </button>
              <span className="grow" />
              <button type="button" className="link-button" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                Remove this line
              </button>
            </div>
          </Section>
        );
      })}

      <Section title="Note">
        <FormField label="Note" error={err('note')}>
          <input name="note" value={header.note} onChange={(e) => setHeader({ ...header, note: e.target.value })} />
        </FormField>
      </Section>
      <Problem message={problem && Object.keys(errors).length ? 'Some details need correcting. They are marked next to each line.' : problem} />
      <div className="row">
        <button type="button" className="secondary" disabled={busy} onClick={() => void save(false)}>
          Save draft
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => void save(true)}>
          Save and post
        </button>
        <button type="button" className="link-button" onClick={() => navigate(id ? `/grns/${id}` : '/grns')}>
          Cancel
        </button>
      </div>
    </section>
  );
}

// ---------- the view ----------

interface GrnDetail {
  grn: {
    id: number; number: string | null; status: string; statusLabel: string; grnDate: string; vendor: string; vendorCode: string; challanNo: string; challanDate: string;
    withoutPo: boolean; noPoReason: string | null; noPoApprovedBy: string | null; weightApproval: string; weightApprovedBy: string | null; weightNote: string | null;
    overApproval: string; overApprovedBy: string | null; submittedBy: string | null; postedBy: string | null; postedAt: string | null; poNote: string | null; note: string | null;
    statusReason: string | null; createdBy: string; createdAt: string; version: string; problems: string[]; needsWeight: boolean; needsOver: string | null;
    weightOutside: { lineNo: number; label: string; actual: string; reference: string; kind: string; diffPct: string; tolerance: string }[];
    overReceipt: { label: string; ordered: string; before: string; now: string; overPct: string; staffPct: string; ownerPct: string | null }[];
    challanWarnings: string[]; ratePending: boolean;
  };
  lines: {
    id: number; lineNo: number; product: string; poNumber: string | null; poId: number | null; poLineNo: number | null; unitWord: string; basisWord: string | null; rate: string | null;
    poRate: string | null; rateReason: string | null; rateChanged: boolean; locationLabel: string; splitMode: string; bundle: boolean; vendorWeightKg: string | null;
    actualWeightKg: string | null; calcWeightKg: string | null; calcPreviewKg: string | null; received: string; value: string | null; heatNo: string | null;
    pieces: { id: number; seq: number; pieces: number; lengthMm: string | null; widthMm: string | null; lengthMeasured: boolean; rack: string | null; calcKg: string | null; weightKg: string | null; pieceNumber: string | null; lengthStatus: string | null; pieceValue: string | null }[];
  }[];
  documents: { id: number; fileName: string; size: number; uploadedBy: string; uploadedAt: string }[];
  may: { money: boolean; edit: boolean; post: boolean; attach: boolean; approveWeight: boolean; approveOver: boolean; approveNoPo: boolean; reopen: boolean; cancel: boolean; openDocument: boolean; openOrder: boolean; history: boolean };
}

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** A yellow panel that names itself (the order screen's “Before it can be confirmed” panel, the same way). */
function WarnPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="notice notice-warn" role="status" aria-label={title}>
      <strong>{title}:</strong>
      {children}
    </div>
  );
}

export function GrnViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<GrnDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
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
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const g = data.grn;
  const after = async (r: { status: string; number?: string; poNotes?: string[]; needsWeight?: boolean; needsOver?: string | null }) => {
    if (r.status === 'posted') setNotice(`Posted as ${r.number}. The pieces are in stock and the order is updated.${r.poNotes?.length ? ` ${r.poNotes.join(' ')}` : ''}`);
    else
      setNotice(
        `Waiting: ${[r.needsWeight ? 'the weight is outside the tolerance — someone else with permission approves it, with the weighbridge photo (Q05)' : '', r.needsOver ? `more than ordered — ${r.needsOver === 'owner' ? 'only an Owner' : 'Purchase or an Owner'} accepts it (O14)` : ''].filter(Boolean).join('; ')}.`,
      );
    await load();
  };
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/grns" onClick={(e) => (e.preventDefault(), navigate('/grns'))}>
              Goods receipts
            </a>
          </div>
          <h2>{g.number ? <code>{g.number}</code> : 'Draft GRN'}</h2>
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
          {data.may.edit ? (
            <button type="button" className="secondary" onClick={() => navigate(`/grns/${id}/edit`)}>
              Change
            </button>
          ) : null}
          {data.may.approveNoPo ? (
            <ActButton label="Approve receiving without an order" kind="primary" run={() => api('POST', `/grns/${id}/approve-without-po`, { version: g.version }).then(async () => (setNotice('Approved: it can be posted now (N03).'), await load()))} />
          ) : null}
          {data.may.post ? <ActButton label="Post" kind="primary" run={() => api<Parameters<typeof after>[0]>('POST', `/grns/${id}/post`, { version: g.version }).then(after)} /> : null}
          {data.may.approveOver ? <ActButton label="Accept the extra quantity" kind="primary" run={() => api<Parameters<typeof after>[0]>('POST', `/grns/${id}/approve-over`, { version: g.version }).then(after)} /> : null}
          {data.may.reopen ? <ReasonAction label="Take back to draft" placeholder="Why? e.g. weight re-checked" onConfirm={(reason) => api('POST', `/grns/${id}/reopen`, { reason, version: g.version }).then(async () => (setNotice('Back to draft: it can be changed and posted again.'), await load()))} /> : null}
          {data.may.cancel ? <ReasonAction label="Cancel the GRN" kind="danger" placeholder="Why? e.g. goods sent back" onConfirm={(reason) => api('POST', `/grns/${id}/cancel`, { reason }).then(async () => (setNotice('Cancelled. It stays on record.'), await load()))} /> : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {g.challanWarnings.map((w) => (
        <Notice key={w}>{w}</Notice>
      ))}
      {g.status === 'draft' && g.problems.length ? (
        <WarnPanel title="Before it can be posted">
          <ul>
            {g.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </WarnPanel>
      ) : null}
      {g.weightOutside.length ? (
        <WarnPanel title={g.weightApproval === 'approved' ? `Weight approved by ${g.weightApprovedBy}` : 'Weight outside the tolerance (Q05)'}>
          <ul>
            {g.weightOutside.map((w) => (
              <li key={w.lineNo}>
                Line {w.lineNo} ({w.label}): weighed {w.actual} kg against the {w.kind === 'vendor' ? 'vendor’s' : 'calculated'} {w.reference} kg — {w.diffPct}% off (tolerance {w.tolerance}%).
              </li>
            ))}
          </ul>
          {g.status === 'waiting' && g.weightApproval === 'pending' ? <p className="small">A different person with permission approves it, with the weighbridge photo attached below.</p> : null}
          {g.weightNote ? <p className="small">Note: {g.weightNote}</p> : null}
        </WarnPanel>
      ) : null}
      {g.overReceipt.length ? (
        <WarnPanel title={g.overApproval === 'approved' ? `More than ordered — accepted by ${g.overApprovedBy}` : 'More than ordered (O14)'}>
          <ul>
            {g.overReceipt.map((o) => (
              <li key={o.label}>
                {o.label}: ordered {o.ordered}, received before {o.before}, now {o.now} — {o.overPct}% over. Purchase or an Owner may accept up to {o.staffPct}%{o.ownerPct ? `; an Owner up to ${o.ownerPct}%` : '; above it an Owner'}.
              </li>
            ))}
          </ul>
        </WarnPanel>
      ) : null}
      {g.status === 'posted' && g.overApproval === 'approved' ? <Notice>More than ordered — accepted by {g.overApprovedBy} (O14).</Notice> : null}
      {g.status === 'posted' && g.weightApproval === 'approved' ? (
        <Notice>
          Weight outside the tolerance — approved by {g.weightApprovedBy} with the weighbridge photo (Q05){g.weightNote ? `: ${g.weightNote}` : ''}.
        </Notice>
      ) : null}
      {g.poNote ? <Notice>{g.poNote}</Notice> : null}
      {g.withoutPo ? <p className="small">Without an order: {g.noPoReason}{g.noPoApprovedBy ? ` — approved by ${g.noPoApprovedBy}` : ' — waiting for an Owner’s approval (N03)'}</p> : null}
      {data.may.approveWeight || data.may.attach || data.documents.length ? (
        <Card title="Weighbridge photo (Q05)" wide>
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
                  setNotice('Photo attached.');
                  await load();
                }}
              />
            </div>
          ) : null}
          {data.may.approveWeight ? (
            <div className="row">
              <input aria-label="Note with the weight approval" placeholder="Note (optional)" value={weightNote} onChange={(e) => setWeightNote(e.target.value)} />
              <ActButton label="Approve the weight" kind="primary" run={() => api<Parameters<typeof after>[0]>('POST', `/grns/${id}/approve-weight`, { version: g.version, note: weightNote }).then(after)} />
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
            <Fact label="Weights (Q03)">
              Vendor {l.vendorWeightKg ?? '—'} kg · calculated {l.calcWeightKg ?? l.calcPreviewKg ?? '—'} kg · actual <strong>{l.actualWeightKg ?? '—'} kg</strong>
            </Fact>
            <Fact label="Received">
              {l.received} {l.unitWord}
            </Fact>
            <Fact label="Goes to">{l.locationLabel}</Fact>
            {data.may.money ? (
              <Fact label="Rate">
                {l.rate ? `${rupees(l.rate)} ${l.basisWord ?? ''}` : <Badge kind="warn">Rate pending</Badge>}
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
          </Facts>
          <table className="list lines-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Piece number</th>
                <th>Pcs</th>
                <th>Size</th>
                <th>Calculated kg</th>
                <th>kg</th>
                <th>Rack</th>
                {data.may.money ? <th>Value</th> : null}
              </tr>
            </thead>
            <tbody>
              {l.pieces.map((p) => (
                <tr key={p.id}>
                  <td>{p.seq}</td>
                  <td>{p.pieceNumber ? <code>{p.pieceNumber}</code> : <span className="muted small">at posting</span>}</td>
                  <td>{p.pieces > 1 ? <Badge kind="info">Bundle of {p.pieces}</Badge> : p.pieces}</td>
                  <td>
                    {p.widthMm ? `${p.widthMm} × ${p.lengthMm} mm` : p.lengthMm ? `${p.lengthMm} mm` : 'Fixed size'}{' '}
                    {p.lengthMm && !p.widthMm ? <Badge kind={(p.lengthStatus ?? (p.lengthMeasured ? 'measured' : 'nominal')) === 'nominal' ? 'warn' : 'ok'}>{(p.lengthStatus ?? (p.lengthMeasured ? 'measured' : 'nominal')) === 'nominal' ? 'Nominal' : 'Measured'}</Badge> : null}
                  </td>
                  <td>{p.calcKg ?? '—'}</td>
                  <td>{p.weightKg ?? '—'}</td>
                  <td>{p.rack ? <code>{p.rack}</code> : '—'}</td>
                  {data.may.money ? <td>{g.status === 'posted' ? (p.pieceValue ? rupees(p.pieceValue) : <Badge kind="warn">Rate pending</Badge>) : '—'}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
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
