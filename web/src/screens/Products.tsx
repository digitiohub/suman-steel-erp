// Grades and products (Phase 2b2): products — grade + shape + size — with a
// live weight while typing (P02, P06–P14, CT12); grades with their other
// spellings, DIN number and equivalent grades (P03–P05); the twelve shapes,
// the Owner's minimum usable length (RM02) and the materials with their
// density (P07). The server checks every permission and every rule; the
// buttons only follow what it says each person may do. Sizes, densities and
// weights travel as text, never as numbers.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, message } from '../api';
import { useForm } from '../masters/form';
import { CheckIn, SelectIn, TextIn } from '../masters/inputs';
import { ActButton, Badge, changedSinceOpened, FormField, Fields, History, ListPage, ProblemNote, problemText, ReasonAction, Section, when , Fact, Facts } from '../masters/kit';
import { rateLabel, useCodeChoices } from '../masters/tax';
import { navigate } from '../router';
import { HowToButton } from '../howto/HowTo';
import { Card, Notice, Problem } from '../ui';

// ---------- shared ----------

interface Dim {
  key: string;
  label: string;
  letter: string;
  unit: string;
}
export interface Shape {
  code: string;
  name: string;
  formula: string;
  per: 'length' | 'piece';
  nestingAllowed: boolean;
  minUsableMm: number | null;
  /** Plates only (RM02; owner, 28 Oct 2026). */
  minUsableWidthMm: number | null;
  millLengths: 'required' | 'optional' | 'none';
  /** P13 (owner, 28 Oct 2026): the one unit of a product's reorder level, fixed by its shape. */
  reorderUnit: 'mm' | 'pcs' | 'kg';
  dims: Dim[];
  pieceDims: Dim[];
}

function useShapes(): { shapes: Shape[]; maySettings: boolean; reload: () => Promise<void> } {
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [maySettings, setMay] = useState(false);
  const reload = useCallback(async () => {
    const r = await api<{ shapes: Shape[]; may: { settings: boolean } }>('GET', '/shapes');
    setShapes(r.shapes);
    setMay(r.may.settings);
  }, []);
  useEffect(() => {
    reload().catch(() => setShapes([]));
  }, [reload]);
  return { shapes, maySettings, reload };
}

interface StockItemChoice {
  id: number;
  name: string;
  hsnId: number;
  hsnCode: string;
  unit: string;
}
function useStockItems(): StockItemChoice[] {
  const [items, setItems] = useState<StockItemChoice[]>([]);
  useEffect(() => {
    api<{ items: StockItemChoice[] }>('GET', '/stock-items/choices')
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, []);
  return items;
}

const UNIT_OPTIONS = ['kg', 'pcs', 'bar', 'm'].map((u) => ({ value: u, label: u }));
const STOCK_UNIT_OPTIONS = ['kg', 'pcs', 'nos', 'mtr', 'set'].map((u) => ({ value: u, label: u }));
const ALL_DIMS = ['dia', 'width', 'thickness', 'side', 'af', 'od', 'id', 'height', 'wall', 'length', 'kgm'];
const UNIT_WORDS: Record<string, string> = { mm: 'mm', pcs: 'pieces', kg: 'kg' };

/** "15.413 kg per metre". */
function weightText(kg: string | null, per: 'length' | 'piece' | string): string {
  if (!kg) return '—';
  return `${kg} kg ${per === 'length' || per === 'metre' ? 'per metre' : 'per piece'}`;
}

// ---------- the live weight (P06–P08) ----------

interface Weight {
  weightKg?: string;
  per?: 'metre' | 'piece';
  label?: string;
  density?: string;
  densityFrom?: 'product' | 'material';
  material?: string | null;
  formula?: string;
  working?: string;
  /** A block piece of the length typed: its weight too (owner, 28 Oct 2026). */
  piece?: { lengthMm: string; weightKg: string; working: string } | null;
  problem?: string;
}

/** Asks the server for the weight a moment after the last key; the number comes from the database's own formula. */
function WeightPreview({ body }: { body: Record<string, unknown> | null }) {
  const [w, setW] = useState<Weight | null>(null);
  const key = JSON.stringify(body);
  useEffect(() => {
    if (!body) return;
    let live = true;
    const h = setTimeout(() => {
      api<Weight>('POST', '/products/weight', body)
        .then((r) => live && setW(r))
        .catch((err) => live && setW({ problem: message(err) }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [key]);
  return (
    <div className="weight-preview" role="status" aria-label="Weight">
      {!w ? (
        <span className="muted">The weight shows here while you type.</span>
      ) : w.problem ? (
        <span className="muted">{w.problem}</span>
      ) : (
        <>
          <div>
            <strong className="weight">{w.weightKg} kg</strong> {w.per === 'metre' ? 'per metre' : 'per piece'} — {w.label}
          </div>
          <div className="small muted">
            {w.working} = {w.weightKg} kg (density {w.density} g/cm³{w.densityFrom === 'material' && w.material ? `, the ${w.material.toLowerCase()} default` : ', this product’s own'}; rounded to 3 decimals, P08)
          </div>
          {w.piece ? (
            <div>
              A piece of {w.piece.lengthMm} mm: <strong className="weight">{w.piece.weightKg} kg</strong> <span className="small muted">({w.piece.working} = {w.piece.weightKg} kg)</span>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// ---------- products ----------

interface ProductRow {
  id: number;
  code: string;
  label: string;
  size: string;
  gradeId: number;
  grade: string;
  shapeCode: string;
  shape: string;
  per: 'length' | 'piece';
  material: string;
  density: string;
  ownDensity: string | null;
  hsnId: number;
  hsnCode: string;
  hsnDescription: string;
  buyUnit: string;
  sellUnit: string;
  stockUnit: string;
  reorderBasis: 'mm' | 'pcs' | 'kg' | null;
  reorderLevel: string | null;
  nesting: boolean;
  weight: string | null;
  millLengths: string | null;
  stockItemId: number | null;
  stockItem: string | null;
  isActive: boolean;
  statusReason: string | null;
}

export function ProductsScreen({ canCreate, canImport }: { canCreate: boolean; canImport: boolean }) {
  const { shapes } = useShapes();
  return (
    <>
      <p className="muted">A product is a grade + shape + size, with its own code (P02). Its weight comes from the shape’s formula and the material’s density (P06, P07), to 3 decimals (P08). <HowToButton slug="products" /></p>
      <ListPage<ProductRow>
        endpoint="/products"
        dataKey="products"
        noun={['product', 'products']}
        searchHint="Search by code, grade (any spelling) or size"
        filters={[
          { key: 'shape', label: 'Shape', options: [{ value: '', label: 'All shapes' }, ...shapes.map((s) => ({ value: s.code, label: s.name }))] },
          {
            key: 'status',
            label: 'Show',
            options: [
              { value: '', label: 'All' },
              { value: 'active', label: 'Active' },
              { value: 'inactive', label: 'Inactive' },
              { value: 'unlinked', label: 'Not linked to Tally' },
            ],
          },
        ]}
        columns={[
          { key: 'code', label: 'Code', render: (r) => <code>{r.code}</code> },
          { key: 'grade', label: 'Grade', render: (r) => <strong>{r.grade}</strong> },
          { key: 'size', label: 'Shape and size', render: (r) => r.size },
          { key: 'weight', label: 'Weight', render: (r) => weightText(r.weight, r.per) },
          { key: 'hsn', label: 'HSN', render: (r) => <code>{r.hsnCode}</code> },
          { key: 'units', label: 'Buy / sell', render: (r) => `${r.buyUnit} / ${r.sellUnit}` },
          { key: 'tally', label: 'Tally stock item', render: (r) => r.stockItem ?? <Badge kind="warn">Not linked</Badge> },
          { key: 'status', label: 'Status', render: (r) => (r.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off" title={r.statusReason ?? undefined}>Inactive</Badge>) },
        ]}
        open={(r) => `/products/${r.id}`}
        greyed={(r) => !r.isActive}
        defaultSort="code"
        actions={
          <>
            {canImport ? (
              <button type="button" className="secondary" onClick={() => navigate('/import/products')}>
                Import products
              </button>
            ) : null}
            {canCreate ? (
              <button type="button" className="primary" onClick={() => navigate('/products/new')}>
                Add a product
              </button>
            ) : null}
          </>
        }
      />
    </>
  );
}

interface ProductForm {
  grade: string;
  shapeCode: string;
  dims: Record<string, string>;
  density: string;
  hsnId: string;
  buyUnit: string;
  sellUnit: string;
  stockUnit: string;
  millLengths: string[];
  reorderLevel: string;
  nesting: boolean;
  stockItemId: string;
}
const emptyDims = () => Object.fromEntries(ALL_DIMS.map((k) => [k, '']));

interface GradeChoice {
  id: number;
  code: string;
  material: string;
  density: string | null;
  din: string | null;
  matchedSpelling: string | null;
}

/** The grade, typed as it is spoken (EN-31, en 31, 535A99 …): the list offers the grades it finds. */
function GradeBox({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const [choices, setChoices] = useState<GradeChoice[]>([]);
  useEffect(() => {
    let live = true;
    const h = setTimeout(() => {
      api<{ grades: GradeChoice[] }>('GET', `/grades/choices?q=${encodeURIComponent(value.trim())}`)
        .then((r) => live && setChoices(r.grades))
        .catch(() => live && setChoices([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [value]);
  // As the server compares spellings: only letters, digits and dots, in capitals (EN-31 = EN 31 = EN31).
  const key = (s: string | null | undefined) => (s ?? '').replace(/[^A-Za-z0-9.]/g, '').toUpperCase();
  const exact = choices.find((c) => key(c.code) === key(value) || (c.matchedSpelling && key(c.matchedSpelling) === key(value)));
  return (
    <FormField
      label="Grade"
      required
      error={error}
      hint={exact ? `${exact.code} — ${exact.material}${exact.density ? `, ${exact.density} g/cm³` : ''}${exact.din ? `, DIN ${exact.din}` : ''}` : 'Type the grade as you write it (EN-31, en 31 and EN31 are the same); pick from the list.'}
    >
      <input type="text" name="grade" list="grade-choices" autoComplete="off" value={value} aria-invalid={Boolean(error)} onChange={(e) => onChange(e.target.value)} />
      <datalist id="grade-choices">
        {choices.map((c) => (
          <option key={c.id} value={c.code}>
            {`${c.code} — ${c.material}${c.matchedSpelling ? ` (also written ${c.matchedSpelling})` : ''}`}
          </option>
        ))}
      </datalist>
    </FormField>
  );
}

/** Add a product, or (with an id) change one: its grade, shape and size never change (P02). */
export function ProductFormScreen({ id }: { id?: number }) {
  const isNew = id === undefined;
  const { shapes } = useShapes();
  const hsns = useCodeChoices('HSN');
  const items = useStockItems();
  const [product, setProduct] = useState<(ProductRow & { dims: Record<string, string> }) | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [piece, setPiece] = useState<Record<string, string>>({});
  const f = useForm<ProductForm>(
    { grade: '', shapeCode: 'ROUND', dims: emptyDims(), density: '', hsnId: '', buyUnit: 'kg', sellUnit: 'kg', stockUnit: 'kg', millLengths: [''], reorderLevel: '', nesting: false, stockItemId: '' },
    (v) => {
      const e: Record<string, string> = {};
      if (isNew && !v.grade.trim()) e.grade = 'Choose the grade.';
      if (!v.hsnId) e.hsnId = 'Choose the HSN code.';
      return e;
    },
  );
  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (isNew) return;
    api<{ product: ProductRow & { dims: Record<string, string> } }>('GET', `/products/${id}`)
      .then(({ product: p }) => {
        if (!live) return;
        setProduct(p);
        f.replace({
          grade: p.grade,
          shapeCode: p.shapeCode,
          dims: { ...emptyDims(), ...p.dims },
          density: p.ownDensity ?? '',
          hsnId: String(p.hsnId),
          buyUnit: p.buyUnit,
          sellUnit: p.sellUnit,
          stockUnit: p.stockUnit,
          millLengths: p.millLengths ? p.millLengths.split(', ') : [''],
          reorderLevel: p.reorderLevel ?? '',
          nesting: p.nesting,
          stockItemId: p.stockItemId ? String(p.stockItemId) : '',
        });
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id, isNew]);
  const shape = shapes.find((s) => s.code === f.value.shapeCode);
  if (!isNew && !product) return <Problem message={problem ?? 'Loading…'} />;
  const dimsOf = (s: Shape | undefined) => Object.fromEntries((s?.dims ?? []).map((d) => [d.key, f.value.dims[d.key] ?? '']));
  const previewBody = shape
    ? { gradeId: product?.gradeId, grade: product ? undefined : f.value.grade, shapeCode: shape.code, dims: { ...dimsOf(shape), ...Object.fromEntries(shape.pieceDims.map((d) => [d.key, piece[d.key] ?? ''])) }, density: f.value.density || undefined }
    : null;
  const hsnOptions = [{ value: '', label: 'Choose…' }, ...hsns.map((h) => ({ value: String(h.id), label: `${h.code} — ${h.description}${h.rateToday ? ` (${rateLabel(h.rateToday)})` : ''}` }))];
  if (product && !hsns.some((h) => h.id === product.hsnId)) hsnOptions.push({ value: String(product.hsnId), label: `${product.hsnCode} — ${product.hsnDescription}` });
  const itemOptions = [{ value: '', label: 'Not linked yet' }, ...items.map((i) => ({ value: String(i.id), label: `${i.name} — HSN ${i.hsnCode}, ${i.unit}` }))];
  if (product?.stockItemId && !items.some((i) => i.id === product.stockItemId)) itemOptions.push({ value: String(product.stockItemId), label: product.stockItem ?? '' });

  return (
    <form
      className="card card-wide"
      onSubmit={async (e) => {
        e.preventDefault();
        f.setSubmitted(true);
        if (Object.keys(f.clientErrors).length) return;
        setProblem(null);
        const v = f.value;
        const body = {
          grade: v.grade,
          shapeCode: v.shapeCode,
          dims: dimsOf(shape),
          density: v.density,
          hsnId: v.hsnId ? Number(v.hsnId) : null,
          buyUnit: v.buyUnit,
          sellUnit: v.sellUnit,
          stockUnit: v.stockUnit,
          millLengths: shape && shape.millLengths !== 'none' ? v.millLengths.filter((m) => m.trim()) : [],
          // The unit is the shape's own (P13; owner, 28 Oct 2026). An empty box removes the reorder level, unit and all.
          reorderLevel: v.reorderLevel,
          nesting: shape?.nestingAllowed ? v.nesting : false,
          stockItemId: v.stockItemId ? Number(v.stockItemId) : null,
        };
        try {
          if (isNew) {
            const r = await api<{ id: number }>('POST', '/products', body);
            navigate(`/products/${r.id}`);
          } else {
            await api('PUT', `/products/${id}`, body);
            navigate(`/products/${id}`);
          }
        } catch (err) {
          if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
          setProblem(problemText(err));
        }
      }}
    >
      <Section title="Grade, shape and size" aside={isNew ? 'They identify the product and never change (P02)' : 'They never change (P02)'}>
        {isNew ? (
          <>
            <Fields>
              <GradeBox value={f.value.grade} onChange={(v) => f.set('grade', v)} error={f.error('grade')} />
              <SelectIn f={f} path="shapeCode" label="Shape" required options={shapes.map((s) => ({ value: s.code, label: s.name }))} />
            </Fields>
            {shape ? <p className="small muted">Formula: {shape.formula}{shape.dims.some((d) => d.key === 'kgm') ? '' : ' (mm) × density ÷ 1,000,000'} = kg.</p> : null}
            <Fields>
              {shape?.dims.map((d) => <TextIn key={`${shape.code}-${d.key}`} f={f} path={`dims.${d.key}`} label={`${d.label} (${d.unit})`} required inputMode="text" size="sm" hint={d.key === 'kgm' ? 'From the supplier’s or the IS 808 table, for example 9.560.' : undefined} />)}
            </Fields>
          </>
        ) : (
          <p>
            <strong>{product!.grade}</strong> — {product!.size}
          </p>
        )}
        {!isNew && shape?.dims.some((d) => d.key === 'kgm') ? (
          <TextIn f={f} path="dims.kgm" label="Weight per metre (kg)" required size="sm" hint="Correct it here if it was typed wrongly; the change is logged and the Owners are told." />
        ) : null}
        {shape && shape.pieceDims.length ? (
          <>
            <p className="small muted">
              A {shape.name.toLowerCase()} is one product whatever its {shape.pieceDims.map((d) => d.label.replace(/^./, (c) => c.toLowerCase())).join(' and ')}: each piece’s {shape.pieceDims.length > 1 ? 'size' : 'length'} is recorded in stock when it is received (Phase 3). Type a piece’s {shape.pieceDims.length > 1 ? 'size' : 'length'} here to see its weight; it is not saved.
            </p>
            <Fields>
              {shape.pieceDims.map((d) => (
                <FormField key={d.key} label={`Example piece: ${d.label} (mm)`}>
                  <input type="text" name={`piece.${d.key}`} value={piece[d.key] ?? ''} className="w-xs" onChange={(e) => setPiece({ ...piece, [d.key]: e.target.value })} />
                </FormField>
              ))}
            </Fields>
          </>
        ) : null}
        <WeightPreview body={previewBody} />
      </Section>
      <Section title="Density, tax and units">
        <Fields>
          <TextIn f={f} path="density" label="Density g/cm³ (only if not the material’s)" hint="Leave empty for the material’s density (steel 7.85, stainless 7.90 …). Needed for Inconel, Monel, titanium …" size="sm" />
          <SelectIn f={f} path="hsnId" label="HSN code" required options={hsnOptions} hint="Only verified HSN codes." />
        </Fields>
        <Fields>
          <SelectIn f={f} path="buyUnit" label="Buying unit" options={UNIT_OPTIONS} hint="Fills purchase orders (P10)." />
          <SelectIn f={f} path="sellUnit" label="Selling unit" options={UNIT_OPTIONS} hint="Fills sales orders (P10)." />
          <SelectIn f={f} path="stockUnit" label="Stock unit (as in Tally)" options={STOCK_UNIT_OPTIONS} hint="The Tally stock item’s unit (P14)." />
        </Fields>
      </Section>
      {shape && shape.millLengths !== 'none' ? (
        <Section title="Mill lengths (P09)" aside={shape.millLengths === 'optional' ? `Optional for a ${shape.name.toLowerCase()}; the first is the default on purchase orders` : 'The first is the default on purchase orders'}>
          {f.value.millLengths.map((m, i) => (
            <div className="row" key={i}>
              <TextIn f={f} path={`millLengths.${i}`} label={i === 0 ? 'Mill length mm (default)' : `Mill length mm (${i + 1})`} required={i === 0 && shape.millLengths === 'required'} size="sm" />
              {i > 0 ? (
                <button type="button" className="link-button" onClick={() => f.set('millLengths', f.value.millLengths.filter((_, j) => j !== i))}>
                  Remove
                </button>
              ) : null}
            </div>
          ))}
          {f.error('millLengths') ? <span className="field-error">{f.error('millLengths')}</span> : null}
          <button type="button" className="secondary" onClick={() => f.set('millLengths', [...f.value.millLengths, ''])}>
            Add another mill length
          </button>
        </Section>
      ) : null}
      <Section title="Stock and Tally">
        <Fields>
          {shape ? (
            <TextIn
              f={f}
              path="reorderLevel"
              label={`Reorder level (${UNIT_WORDS[shape.reorderUnit]})`}
              size="sm"
              hint={`P13: for a ${shape.name.toLowerCase()} in ${UNIT_WORDS[shape.reorderUnit]}${shape.reorderUnit === 'kg' ? ' (up to 3 decimals)' : ' (a whole number)'}. Empty: no reorder level.`}
            />
          ) : null}
        </Fields>
        {shape?.nestingAllowed ? <CheckIn f={f} path="nesting" label="Nesting: cut from a saved nest (CT12)" hint="Shapes are cut out of this plate only from a saved nest, unless the Owner skips it." /> : null}
        <SelectIn f={f} path="stockItemId" label="Tally stock item" options={itemOptions} hint="It must have the same HSN and unit as this product (P14)." />
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button type="submit" className="primary">
          Save product
        </button>
        <button type="button" className="secondary" onClick={() => navigate(isNew ? '/products' : `/products/${id}`)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ProductViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<{ product: ProductRow & { dims: Record<string, string>; createdBy: string | null; createdAt: string; materialDensity: string | null }; may: { edit: boolean; history: boolean } } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/products/${id}`));
      setVersion((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const p = data.product;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/products" onClick={(e) => (e.preventDefault(), navigate('/products'))}>
              Products
            </a>
          </div>
          <h2>
            <code>{p.code}</code> {p.label}
          </h2>
          <div>
            {p.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off">Inactive: {p.statusReason}</Badge>} {p.stockItem ? null : <Badge kind="warn">Not linked to Tally</Badge>} {p.nesting ? <Badge kind="info">Nesting</Badge> : null}
          </div>
        </div>
        {data.may.edit ? (
          <div className="view-actions">
            <button type="button" className="primary" onClick={() => navigate(`/products/${p.id}/edit`)}>
              Change
            </button>
            {p.isActive ? (
              <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `/products/${p.id}/deactivate`, { reason }).then(async () => (setNotice('Product deactivated: it is hidden from every new document (P12).'), await load()))} />
            ) : (
              <ActButton label="Make active" run={() => api('POST', `/products/${p.id}/activate`, {}).then(async () => (setNotice('Product active again.'), await load()))} />
            )}
          </div>
        ) : null}
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      <Card title="Details" wide>
        <Facts>
          <Fact label={"Grade"}>
            <a href={`/grades/${p.gradeId}`} onClick={(e) => (e.preventDefault(), navigate(`/grades/${p.gradeId}`))}>
              {p.grade}
            </a>{' '}
            ({p.material})
          </Fact>
          <Fact label={"Shape and size"}>{p.size}</Fact>
          <Fact label={"Weight"}>{p.weight ? weightText(p.weight, p.per) : 'Each plate’s weight comes from its own width × length in stock (Phase 3).'}</Fact>
          <Fact label={"Density"}>{p.density} g/cm³ {p.ownDensity ? '(this product’s own)' : `(the ${p.material.toLowerCase()} default)`}</Fact>
          <Fact label={"HSN"}>
            <code>{p.hsnCode}</code> {p.hsnDescription}
          </Fact>
          <Fact label={"Units"}>
            Buy in {p.buyUnit}, sell in {p.sellUnit}, stock (Tally) in {p.stockUnit}
          </Fact>
          {p.millLengths || ['ROUND', 'FLAT', 'SQUARE', 'HEX', 'ROUND_PIPE', 'SEAMLESS_TUBE', 'SQUARE_PIPE', 'RECT_PIPE', 'CHANNEL', 'ANGLE', 'BEAM'].includes(p.shapeCode) ? (
            <>
              <Fact label={"Mill lengths"}>{p.millLengths ? `${p.millLengths} mm (the first is the default)` : '—'}</Fact>
            </>
          ) : null}
          <Fact label={"Reorder level"}>{p.reorderBasis ? `${p.reorderLevel} ${UNIT_WORDS[p.reorderBasis]}` : 'None'}</Fact>
          <Fact label={"Tally stock item"}>{p.stockItem ?? 'Not linked yet'}</Fact>
          <Fact label={"Added"}>
            {when(p.createdAt)}
            {p.createdBy ? ` by ${p.createdBy}` : ''}
          </Fact>
        </Facts>
      </Card>
      {data.may.history ? (
        <Card title="History" wide>
          <History key={version} endpoint={`/products/${p.id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}

// ---------- grades (P03–P05) ----------

interface GradeRow {
  id: number;
  code: string;
  materialCode: string;
  material: string;
  density: string | null;
  din: string | null;
  description: string | null;
  isActive: boolean;
  statusReason: string | null;
  aliases: string | null;
  products: number;
  equivalents: string | null;
  equivalentWaiting: boolean;
}

interface Material {
  code: string;
  name: string;
  density: string | null;
  grades: number;
}
function useMaterials(): { materials: Material[]; mayManage: boolean; reload: () => Promise<void> } {
  const [materials, setMaterials] = useState<Material[]>([]);
  const [mayManage, setMay] = useState(false);
  const reload = useCallback(async () => {
    const r = await api<{ materials: Material[]; may: { manage: boolean } }>('GET', '/materials');
    setMaterials(r.materials);
    setMay(r.may.manage);
  }, []);
  useEffect(() => {
    reload().catch(() => setMaterials([]));
  }, [reload]);
  return { materials, mayManage, reload };
}
const materialLabel = (m: Material) => `${m.name}${m.density ? ` (${m.density})` : ' (density on each product)'}`;

export function GradesScreen({ canManage, canImport }: { canManage: boolean; canImport: boolean }) {
  const { materials } = useMaterials();
  return (
    <>
      <p className="muted">One approved grade list (P03): only an Owner adds a grade. Each grade has its material (which gives the density, P07), its DIN number and its other spellings — EN-31, EN 31 and EN31 are always the same grade (P04).</p>
      <ListPage<GradeRow>
        endpoint="/grades"
        dataKey="grades"
        noun={['grade', 'grades']}
        searchHint="Search by any spelling, DIN number or description"
        filters={[
          { key: 'material', label: 'Material', options: [{ value: '', label: 'All materials' }, ...materials.map((m) => ({ value: m.code, label: m.name }))] },
          {
            key: 'status',
            label: 'Show',
            options: [
              { value: '', label: 'All' },
              { value: 'active', label: 'Active' },
              { value: 'inactive', label: 'Inactive' },
              { value: 'waiting', label: 'Equivalent waiting for an Owner' },
            ],
          },
        ]}
        columns={[
          { key: 'code', label: 'Grade', render: (r) => <strong>{r.code}</strong> },
          { key: 'material', label: 'Material', render: (r) => `${r.material}${r.density ? ` · ${r.density}` : ''}` },
          { key: 'din', label: 'DIN', render: (r) => r.din ?? '' },
          { key: 'aliases', label: 'Other spellings', render: (r) => r.aliases ?? '' },
          { key: 'eq', label: 'Equivalent grades', render: (r) => <>{r.equivalents ?? ''} {r.equivalentWaiting ? <Badge kind="warn">Waiting</Badge> : null}</> },
          { key: 'products', label: 'Products', render: (r) => r.products || '' },
          { key: 'status', label: 'Status', render: (r) => (r.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off" title={r.statusReason ?? undefined}>Inactive</Badge>) },
        ]}
        open={(r) => `/grades/${r.id}`}
        greyed={(r) => !r.isActive}
        defaultSort="code"
        actions={
          <>
            {canImport ? (
              <button type="button" className="secondary" onClick={() => navigate('/import/grades')}>
                Import grades
              </button>
            ) : null}
            {canManage ? (
              <button type="button" className="primary" onClick={() => navigate('/grades/new')}>
                Add a grade
              </button>
            ) : null}
          </>
        }
      />
    </>
  );
}

export function GradeNewScreen() {
  const { materials } = useMaterials();
  const [problem, setProblem] = useState<string | null>(null);
  const f = useForm({ code: '', materialCode: '', din: '', description: '', aliases: '' }, (v) => {
    const e: Record<string, string> = {};
    if (!v.code.trim()) e.code = 'Enter the grade’s code, for example EN31.';
    if (!v.materialCode) e.materialCode = 'Choose the material.';
    if (v.din.trim() && !/^\d\.\d{4}$/.test(v.din.trim())) e.din = 'A DIN number is written like 1.2311.';
    return e;
  });
  return (
    <form
      className="card card-wide"
      onSubmit={async (e) => {
        e.preventDefault();
        f.setSubmitted(true);
        if (Object.keys(f.clientErrors).length) return;
        setProblem(null);
        try {
          const r = await api<{ id: number }>('POST', '/grades', { ...f.value, aliases: f.value.aliases.split(/[;,]/).map((a) => a.trim()).filter(Boolean) });
          navigate(`/grades/${r.id}`);
        } catch (err) {
          if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
          setProblem(problemText(err));
        }
      }}
    >
      <Section title="Grade" aside="Only an Owner adds a grade (P03)">
        <Fields>
          <TextIn f={f} path="code" label="Grade code" required hint="As you write it: EN31, P20, D2, SS 304. It never changes." />
          <SelectIn f={f} path="materialCode" label="Material" required options={[{ value: '', label: 'Choose…' }, ...materials.map((m) => ({ value: m.code, label: materialLabel(m) }))]} hint="It gives the density (P07)." />
          <TextIn f={f} path="din" label="DIN number" hint="Optional, like 1.2311 (P04)." size="sm" />
        </Fields>
        <TextIn f={f} path="aliases" label="Other spellings (aliases)" hint="Optional, separated by “;” — for example 535A99; SAE 52100. EN-31, EN 31 and EN31 need none: they are already the same." wide />
        <TextIn f={f} path="description" label="Description" wide />
      </Section>
      <Problem message={problem} />
      <div className="form-actions">
        <button type="submit" className="primary">
          Save grade
        </button>
        <button type="button" className="secondary" onClick={() => navigate('/grades')}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface Equivalent {
  id: number;
  otherId: number;
  other: string;
  otherDin: string | null;
  basis: 'din' | 'chosen';
  status: 'proposed' | 'approved' | 'rejected' | 'withdrawn';
  note: string | null;
  proposedBy: string | null;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  withdrawnBy: string | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
  mine: boolean;
  /** The version on screen, sent back with the decision: a grade changed since is refused (013). */
  version: string;
}
interface GradeView {
  grade: GradeRow & { createdAt: string | null; createdBy: string | null };
  spellings: { alias: string; key: string; isCode: boolean }[];
  equivalents: Equivalent[];
  sameDin: { id: number; code: string }[];
  may: { manage: boolean; propose: boolean; history: boolean; isOwner: boolean };
}

const STATUS_WORDS: Record<Equivalent['status'], string> = { proposed: 'Waiting for an Owner', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };

export function GradeViewScreen({ id }: { id: number }) {
  const { materials } = useMaterials();
  const [data, setData] = useState<GradeView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState(false);
  const [alias, setAlias] = useState('');
  const [aliasProblem, setAliasProblem] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [otherNote, setOtherNote] = useState('');
  const [proposeProblem, setProposeProblem] = useState<string | null>(null);
  const f = useForm({ materialCode: '', din: '', description: '' }, () => ({}));
  const load = useCallback(async () => {
    try {
      const r = await api<GradeView>('GET', `/grades/${id}`);
      setData(r);
      f.replace({ materialCode: r.grade.materialCode, din: r.grade.din ?? '', description: r.grade.description ?? '' });
      setVersion((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const done = (text: string) => async () => {
    setNotice(text);
    await load();
  };
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const g = data.grade;
  const propose = async (body: { other?: string; otherId?: number; note?: string }) => {
    setProposeProblem(null);
    try {
      await api('POST', '/grade-equivalents', { gradeId: g.id, ...body });
      setOther('');
      setOtherNote('');
      await done('Proposed: an Owner approves it before it is used (P04).')();
    } catch (err) {
      setProposeProblem(problemText(err));
    }
  };
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a href="/grades" onClick={(e) => (e.preventDefault(), navigate('/grades'))}>
              Grades
            </a>
          </div>
          <h2>{g.code}</h2>
          <div>
            {g.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off">Inactive: {g.statusReason}</Badge>} {g.material}
            {g.density ? ` · ${g.density} g/cm³` : ' · density entered on each product'}
            {g.din ? ` · DIN ${g.din}` : ''}
          </div>
        </div>
        {data.may.manage ? (
          <div className="view-actions">
            {!editing ? (
              <button type="button" className="secondary" onClick={() => setEditing(true)}>
                Change details
              </button>
            ) : null}
            {g.isActive ? (
              <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `/grades/${g.id}/deactivate`, { reason }).then(done('Grade deactivated: no new product can use it.'))} />
            ) : (
              <ActButton label="Make active" run={() => api('POST', `/grades/${g.id}/activate`, {}).then(done('Grade active again.'))} />
            )}
          </div>
        ) : null}
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {editing ? (
        <form
          className="card card-wide"
          onSubmit={async (e) => {
            e.preventDefault();
            setProblem(null);
            try {
              await api('PUT', `/grades/${g.id}`, f.value);
              setEditing(false);
              await done('Grade saved.')();
            } catch (err) {
              if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
              setProblem(problemText(err));
            }
          }}
        >
          <Section title="Details" aside="The code never changes">
            <Fields>
              <SelectIn f={f} path="materialCode" label="Material" options={materials.map((m) => ({ value: m.code, label: materialLabel(m) }))} hint={g.products ? 'Products use this grade: its material stays as it is (P07).' : undefined} />
              <TextIn f={f} path="din" label="DIN number" size="sm" />
            </Fields>
            <TextIn f={f} path="description" label="Description" wide />
          </Section>
          <Problem message={problem} />
          <div className="form-actions">
            <button type="submit" className="primary">
              Save grade
            </button>
            <button type="button" className="secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <Card title="Details" wide>
          <Facts>
            <Fact label={"Description"}>{g.description ?? '—'}</Fact>
            <Fact label={"Products"}>{g.products}</Fact>
            <Fact label={"Added"}>
              {g.createdAt ? when(g.createdAt) : 'Before update 014 (date not recorded)'}
              {g.createdBy ? ` by ${g.createdBy}` : ''}
            </Fact>
          </Facts>
        </Card>
      )}
      <Card title="Spellings (P04)" wide>
        <p className="small muted">Every way this grade is written. Spaces, dashes and capitals never matter (EN-31 = EN 31 = EN31). A spelling belongs to one grade only, so a second grade with it is refused.</p>
        <ul className="spellings">
          {data.spellings.map((s) => (
            <li key={s.key}>
              <strong>{s.alias}</strong> {s.isCode ? <span className="small muted">(the grade’s code)</span> : null}
              {!s.isCode && data.may.manage ? (
                <ActButton label="Remove" kind="link-button" run={() => api('POST', `/grades/${g.id}/aliases/remove`, { alias: s.alias }).then(done(`Spelling “${s.alias}” removed.`))} />
              ) : null}
            </li>
          ))}
        </ul>
        {data.may.manage ? (
          <div className="row">
            <FormField label="Add a spelling" error={aliasProblem}>
              <input type="text" name="alias" value={alias} onChange={(e) => setAlias(e.target.value)} />
            </FormField>
            <button
              type="button"
              className="secondary"
              disabled={!alias.trim()}
              onClick={async () => {
                setAliasProblem(null);
                try {
                  await api('POST', `/grades/${g.id}/aliases`, { alias });
                  setAlias('');
                  await done(`Spelling “${alias}” added.`)();
                } catch (err) {
                  setAliasProblem(problemText(err));
                }
              }}
            >
              Add spelling
            </button>
          </div>
        ) : null}
      </Card>
      <Card title="Equivalent grades (P04, P05)" wide>
        <p className="small muted">An approved equivalent may be offered when cutting (P05). Anyone who adds products may propose one; an Owner approves it — on exactly what was on screen.</p>
        {data.equivalents.length ? (
          <table>
            <thead>
              <tr>
                <th>Equivalent</th>
                <th>By</th>
                <th>State</th>
                <th>Proposed</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.equivalents.map((e) => (
                <tr key={e.id} className={e.status === 'rejected' || e.status === 'withdrawn' ? 'greyed' : ''}>
                  <td>
                    <a href={`/grades/${e.otherId}`} onClick={(ev) => (ev.preventDefault(), navigate(`/grades/${e.otherId}`))}>
                      {e.other}
                    </a>
                    {e.otherDin ? <span className="small muted"> DIN {e.otherDin}</span> : null}
                  </td>
                  <td>{e.basis === 'din' ? 'Same DIN number' : 'Chosen pair'}</td>
                  <td className="small">
                    <Badge kind={e.status === 'approved' ? 'ok' : e.status === 'proposed' ? 'warn' : 'off'}>{STATUS_WORDS[e.status]}</Badge>
                    {e.decidedBy ? ` ${e.decidedBy}, ${when(e.decidedAt!)}` : ''}
                    {e.decisionNote ? ` — ${e.decisionNote}` : ''}
                    {e.withdrawnBy ? ` · withdrawn by ${e.withdrawnBy}, ${when(e.withdrawnAt!)}: ${e.withdrawReason}` : ''}
                  </td>
                  <td className="small">
                    {e.proposedBy}, {when(e.proposedAt)}
                    {e.note ? ` — ${e.note}` : ''}
                  </td>
                  <td>
                    {data.may.manage && e.status === 'proposed' ? (
                      e.mine && !data.may.isOwner ? (
                        <span className="small muted">Your own proposal: an Owner decides.</span>
                      ) : (
                        <span className="row">
                          <ActButton label="Approve" kind="primary" run={() => api('POST', `/grade-equivalents/${e.id}/approve`, { version: e.version }).then(done(`Approved: ${g.code} = ${e.other}.`))} />
                          <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/grade-equivalents/${e.id}/reject`, { note, version: e.version }).then(done(`Rejected: ${g.code} = ${e.other}.`))} />
                        </span>
                      )
                    ) : null}
                    {data.may.manage && e.status === 'approved' ? (
                      <ReasonAction label="Withdraw" kind="danger" placeholder="Why is it wrong?" onConfirm={(reason) => api('POST', `/grade-equivalents/${e.id}/withdraw`, { reason, version: e.version }).then(done(`Withdrawn: ${g.code} = ${e.other}.`))} />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No equivalent grades yet.</p>
        )}
        {data.may.propose && g.isActive ? (
          <>
            {data.sameDin.length ? (
              <p className="small">
                Same DIN number ({g.din}):{' '}
                {data.sameDin.map((s) => (
                  <ActButton key={s.id} label={`Propose ${s.code} as equivalent`} kind="secondary" run={() => propose({ otherId: s.id })} />
                ))}
              </p>
            ) : null}
            <div className="row">
              <FormField label="Propose an equivalent grade" error={proposeProblem}>
                <input type="text" name="other" value={other} placeholder="Grade, any spelling" onChange={(e) => setOther(e.target.value)} />
              </FormField>
              <FormField label="Note (optional)">
                <input type="text" name="otherNote" value={otherNote} placeholder="e.g. mill certificate" onChange={(e) => setOtherNote(e.target.value)} />
              </FormField>
              <button type="button" className="secondary" disabled={!other.trim()} onClick={() => void propose({ other, note: otherNote })}>
                Propose
              </button>
            </div>
          </>
        ) : null}
      </Card>
      {data.may.history ? (
        <Card title="History" wide>
          <History key={version} endpoint={`/grades/${g.id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}

/** Equivalent grades waiting for an Owner, on the Approvals screen (grade.manage). */
export function EquivalentApprovals() {
  const [rows, setRows] = useState<
    { id: number; gradeAId: number; gradeA: string; dinA: string | null; gradeBId: number; gradeB: string; dinB: string | null; basis: string; note: string | null; proposedBy: string; proposedAt: string; version: string }[] | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const load = useCallback(async () => {
    try {
      setRows((await api<{ equivalents: NonNullable<typeof rows> }>('GET', '/grade-equivalents/waiting')).equivalents);
    } catch (err) {
      setProblem(message(err));
      setChanged(changedSinceOpened(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const done = (text: string) => async () => {
    setNotice(text);
    await load();
  };
  const open = (path: string) => (e: { preventDefault(): void }) => (e.preventDefault(), navigate(path));
  return (
    <Card title={`Equivalent grades (${rows?.length ?? 0})`} wide>
      {notice ? <Notice>{notice}</Notice> : null}
      {problem ? <ProblemNote text={problem} changed={changed} /> : null}
      {!rows || rows.length === 0 ? (
        <p className="muted">Nothing is waiting.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Grades</th>
              <th>By</th>
              <th>Proposed by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <a href={`/grades/${r.gradeAId}`} onClick={open(`/grades/${r.gradeAId}`)}>
                    {r.gradeA}
                  </a>
                  {r.dinA ? ` (${r.dinA})` : ''} ={' '}
                  <a href={`/grades/${r.gradeBId}`} onClick={open(`/grades/${r.gradeBId}`)}>
                    {r.gradeB}
                  </a>
                  {r.dinB ? ` (${r.dinB})` : ''}
                </td>
                <td>{r.basis === 'din' ? 'Same DIN number' : 'Chosen pair'}</td>
                <td className="small">
                  {r.proposedBy}
                  <br />
                  {when(r.proposedAt)}
                  {r.note ? ` — ${r.note}` : ''}
                </td>
                <td>
                  <span className="row">
                    <ActButton label="Approve" kind="primary" run={() => api('POST', `/grade-equivalents/${r.id}/approve`, { version: r.version }).then(done(`Approved: ${r.gradeA} = ${r.gradeB}.`))} />
                    <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/grade-equivalents/${r.id}/reject`, { note, version: r.version }).then(done(`Rejected: ${r.gradeA} = ${r.gradeB}.`))} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

// ---------- shapes (P06), the minimum usable size (RM02) and materials (P07) ----------

/** RM02: one minimum length; for plates a minimum width × length (owner, 28 Oct 2026). Owners only, logged. */
function MinUsable({ s, onDone }: { s: Shape; onDone: (t: string) => Promise<void> }) {
  const plate = s.code === 'PLATE';
  const text = (n: number | null) => (n === null ? '' : String(n));
  const [mm, setMm] = useState(text(s.minUsableMm));
  const [width, setWidth] = useState(text(s.minUsableWidthMm));
  const [problem, setProblem] = useState<string | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else {
      setMm(text(s.minUsableMm));
      setWidth(text(s.minUsableWidthMm));
    }
  }, [s.minUsableMm, s.minUsableWidthMm]);
  return (
    <span className="row">
      {plate ? (
        <>
          <input type="text" aria-label={`Minimum usable width of ${s.name} (mm)`} value={width} className="w-2xs" onChange={(e) => setWidth(e.target.value)} /> ×
        </>
      ) : null}
      <input type="text" aria-label={`Minimum usable length of ${s.name} (mm)`} value={mm} className="w-2xs" onChange={(e) => setMm(e.target.value)} />
      <button
        type="button"
        className="secondary"
        onClick={async () => {
          setProblem(null);
          try {
            await api('PUT', `/shapes/${s.code}/min-usable`, plate ? { mm, widthMm: width } : { mm });
            await onDone(`${s.name}: minimum usable ${plate ? 'size' : 'length'} ${mm ? `${plate ? `${width} × ` : ''}${mm} mm` : 'cleared'}.`);
          } catch (err) {
            setProblem(problemText(err));
          }
        }}
      >
        Save
      </button>
      {problem ? <span className="field-error">{problem}</span> : null}
    </span>
  );
}

export function ShapesScreen({ canHistory }: { canHistory: boolean }) {
  const { shapes, maySettings, reload } = useShapes();
  const { materials, mayManage, reload: reloadMaterials } = useMaterials();
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const m = useForm({ name: '', density: '' }, () => ({}));
  const onDone = async (t: string) => {
    setNotice(t);
    await reload();
  };
  return (
    <>
      {notice ? <Notice>{notice}</Notice> : null}
      <Card title="Shapes and their weight (P06)" wide>
        <p className="small muted">
          Every weight: volume in mm³ × density in g/cm³ ÷ 1,000,000 = kg, rounded to 3 decimals (P08). Bars, pipes and blocks are weighed per metre (a block’s length is recorded per piece); plates, rings and circles per piece. The reorder level of each product is in its
          shape’s unit (P13). The minimum usable size (RM02) is set by an Owner: a piece smaller than it is scrap (used when cutting, Phase 5); for plates it is a width × a length.
        </p>
        <table>
          <thead>
            <tr>
              <th>Shape</th>
              <th>Sizes (mm)</th>
              <th>Formula</th>
              <th>Weighed</th>
              <th>Mill lengths</th>
              <th>Reorder level in</th>
              <th>Nesting</th>
              <th>Minimum usable size (mm)</th>
            </tr>
          </thead>
          <tbody>
            {shapes.map((s) => (
              <tr key={s.code}>
                <td>
                  <strong>{s.name}</strong>
                </td>
                <td className="small">
                  {s.dims.map((d) => d.label).join(', ')}
                  {s.pieceDims.length ? <div className="muted">per piece in stock: {s.pieceDims.map((d) => d.label).join(', ')}</div> : null}
                </td>
                <td>
                  <code>{s.formula}</code>
                </td>
                <td>{s.per === 'length' ? 'per metre' : 'per piece'}</td>
                <td>{s.millLengths === 'required' ? 'Yes' : s.millLengths === 'optional' ? 'Optional' : 'No'}</td>
                <td>{UNIT_WORDS[s.reorderUnit]}</td>
                <td>{s.nestingAllowed ? 'Offered' : ''}</td>
                <td>
                  {maySettings ? (
                    <MinUsable s={s} onDone={onDone} />
                  ) : s.minUsableMm === null ? (
                    <span className="muted">not set</span>
                  ) : (
                    `${s.minUsableWidthMm !== null ? `${s.minUsableWidthMm} × ` : ''}${s.minUsableMm}`
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Materials and their density (P07)" wide>
        <table>
          <thead>
            <tr>
              <th>Material</th>
              <th>Default density (g/cm³)</th>
              <th>Grades</th>
            </tr>
          </thead>
          <tbody>
            {materials.map((x) => (
              <tr key={x.code}>
                <td>{x.name}</td>
                <td>{x.density ?? <span className="muted">entered on each product</span>}</td>
                <td>{x.grades || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {mayManage ? (
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              setProblem(null);
              try {
                await api('POST', '/materials', m.value);
                setNotice(`Material “${m.value.name}” added.`);
                m.replace({ name: '', density: '' });
                await reloadMaterials();
              } catch (err) {
                if (err instanceof ApiError && err.fields) m.setServerErrors(err.fields);
                setProblem(problemText(err));
              }
            }}
          >
            <TextIn f={m} path="name" label="New material" />
            <TextIn f={m} path="density" label="Default density g/cm³ (empty: on each product)" size="sm" />
            <button type="submit" className="secondary">
              Add material
            </button>
          </form>
        ) : null}
        <Problem message={problem} />
      </Card>
      {canHistory ? (
        <Card title="History of the minimum usable lengths" wide>
          <History endpoint="/shapes/history" />
        </Card>
      ) : null}
    </>
  );
}
