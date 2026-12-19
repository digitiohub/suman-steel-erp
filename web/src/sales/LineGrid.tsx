// The lines of a quotation and of a sales order: one grid, so both ask and show the same (Phase 4a1, shared in 4b). The
// server works out every figure while you type; the screen never multiplies.

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, ApiError, message } from '../api';
import { toast } from '../components/ui/sonner';
import { Badge, Fact, FormField, rupees } from '../masters/kit';
import { navigate } from '../router';
import { FACE_WORDS, MG_BASIS } from '../screens/Sales';
import { Problem } from '../ui';
import { applyBulkCut, applyBulkMg, emptyLine, type LineForm } from './lines';

export const BASES: [string, string][] = [['per_kg', '₹ / kg'], ['per_piece', '₹ / piece'], ['per_bar', '₹ / bar'], ['per_metre', '₹ / metre']];
export const BASIS_WORD = Object.fromEntries(BASES);
export const UNITS: [string, string][] = [['pcs', 'pcs'], ['kg', 'kg'], ['bar', 'bars'], ['m', 'm']];
export const CUTS: [string, string][] = [['', 'No cutting charge'], ['per_cut', '₹ per cut'], ['per_piece', '₹ per piece'], ['lump_sum', 'Lump sum']];
export const go = (to: string, text: React.ReactNode) => <a href={to} onClick={(e) => (e.preventDefault(), navigate(to))}>{text}</a>;
export const date = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${iso}T00:00:00Z`));

export interface Margin { costPerKg?: string | null; costSource?: string; marginPct?: string | null; low?: boolean }
export interface Line {
  id?: number; pickedProductId?: number | null; product?: string | null; deliveryDate?: string | null; dispatched?: string;
  lineNo: number; gradeId: number | null; grade: string | null; shapeCode: string; shape: string; dims: Record<string, string>; roughDims: Record<string, string> | null; size: string; roughSize: string | null; make: string | null; unit: string; quantity: string;
  weightTyped: string | null; weightKg: string | null; rate: string | null; rateBasis: string; materialAmount: string | null; mg: boolean; lightCut: boolean; allowWidthMm: string | null; allowLengthMm: string | null; allowThickMm: string | null;
  mgProcessId: number | null; mgProcess: string | null; mgRate: string | null; mgOwnRate: boolean; mgPerPiece: string | null; mgAmount: string | null; cutBasis: string | null; cutRate: string | null; cutCount: number | null; cutAmount: string | null; gstRate: string | null; note: string | null;
  problem?: { field: string; message: string } | null; group?: string; thicknesses?: number; duplicateOf?: number; lastQuoted?: { rate: string; basis: string; number: string; date: string } | null; margin?: Margin; productId: number | null;
  options?: { make: string | null; rate: string | null; amount: string | null }[];
}
export interface Totals { weightKg: string; material: string; mg: string; cutting: string; subTotal: string; gst: string; cgst: string | null; sgst: string | null; igst: string | null; roundOff: string; grandTotal: string }
export interface Preview { lines: Line[]; totals: Totals; interState: boolean | null; isExport: boolean; errors: Record<string, string> }
export interface Shape { code: string; name: string; per: string; dims: { key: string; label: string; letter: string }[]; pieceDims: { key: string; label: string; letter: string }[] }

const gradeKey = (s: string | null | undefined) => (s ?? '').replace(/[^A-Za-z0-9.]/g, '').toUpperCase();
/** The grade as it is spoken (EN-31, en 31): the list offers what it finds; an exact spelling is taken at once. */
export function GradeInput({ n, text, onChange }: { n: number; text: string; onChange: (text: string, id: number | null) => void }) {
  const [found, setFound] = useState<{ id: number; code: string; matchedSpelling: string | null }[]>([]);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (!text.trim()) return;
    let live = true;
    const h = setTimeout(() => {
      api<{ grades: typeof found }>('GET', `/grades/choices?q=${encodeURIComponent(text.trim())}`).then(({ grades }) => {
        if (!live) return;
        setFound(grades);
        const hit = grades.find((g) => gradeKey(g.code) === gradeKey(text) || (g.matchedSpelling && gradeKey(g.matchedSpelling) === gradeKey(text)));
        latest.current(text, hit?.id ?? null);
      }).catch(() => undefined);
    }, 150);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [text]);
  return (
    <>
      <input type="text" name={`lines.${n}.grade`} aria-label={`Line ${n} grade`} list={`grades-${n}`} autoComplete="off" placeholder="Grade" size={8} value={text} onChange={(e) => onChange(e.target.value, null)} />
      <datalist id={`grades-${n}`}>{found.map((g) => (<option key={g.id} value={g.code} />))}</datalist>
    </>
  );
}

/** Makes used earlier for this grade are offered; any other may be typed (E10). */
export function MakeInput({ name, label, gradeId, value, onChange }: { name: string; label: string; gradeId: number | null; value: string; onChange: (v: string) => void }) {
  const [makes, setMakes] = useState<string[]>([]);
  const ask = () => gradeId && api<{ makes: string[] }>('GET', `/quotations/makes?gradeId=${gradeId}`).then((r) => setMakes(r.makes)).catch(() => undefined);
  return (
    <>
      <input type="text" name={name} aria-label={label} list={`${name}-list`} placeholder="Make" size={10} value={value} onFocus={ask} onChange={(e) => onChange(e.target.value)} />
      <datalist id={`${name}-list`}>{makes.map((m) => (<option key={m} value={m} />))}</datalist>
    </>
  );
}

/** The size boxes of a shape: its own, and the length of one piece. A section's kg per metre comes from Products. */
export function sizeBoxes(s: Shape | undefined): { key: string; letter: string; label: string }[] {
  if (!s) return [];
  const boxes = [...s.dims, ...s.pieceDims].filter((d, i, all) => d.key !== 'kgm' && all.findIndex((x) => x.key === d.key) === i);
  return s.per === 'length' && !boxes.some((d) => d.key === 'length') ? [...boxes, { key: 'length', letter: 'L', label: 'Length' }] : boxes;
}

interface GridChoices { mgShapes: string[]; processes: { id: number; name: string; rateBasis: string; sellRate: string | null; faceRule: string | null }[] }
/** `order`: the lines of a sales order — one make, the product a size is cut from (S02), a delivery date of its own (S05). */
export function LineGrid({ label, lines, setLines, shapes, choices, preview, errors, order = false }: { label: string; lines: LineForm[]; setLines: (l: LineForm[]) => void; shapes: Shape[]; choices: GridChoices; preview: Preview | null; errors: Record<string, string>; order?: boolean }) {
  const [bulk, setBulk] = useState({ process: '', rate: '', cutBasis: 'per_cut', cutRate: '', cutCount: '' });
  const now = useRef(lines);
  now.current = lines;
  // Two boxes may answer in the same moment (a grade found while another is typed): always change the newest lines.
  const set = (key: number, p: Partial<LineForm>) => setLines((now.current = now.current.map((l) => (l.key === key ? { ...l, ...p } : l))));
  const shapeOf = (code: string) => shapes.find((s) => s.code === code);
  const worked = new Map((preview?.lines ?? []).map((l) => [l.lineNo, l]));
  const ticked = lines.filter((l) => l.selected).length;
  const reach = ticked ? `${ticked} ticked ${ticked === 1 ? 'line' : 'lines'}` : 'all lines';
  function addLine(from?: LineForm) {
    const l = from ? emptyLine({ ...from, selected: false, id: undefined }) : emptyLine({ gradeText: lines.at(-1)?.gradeText, gradeId: lines.at(-1)?.gradeId, shapeCode: lines.at(-1)?.shapeCode, rateBasis: lines.at(-1)?.rateBasis, unit: lines.at(-1)?.unit });
    // Drawn at once, so the next key typed is already in the new line's grade.
    flushSync(() => setLines([...lines, l]));
    document.querySelector<HTMLInputElement>(`[name="lines.${lines.length + 1}.grade"]`)?.focus();
  }
  return (
    <>
        <div className="overflow-x-auto">
          <table className="lines-table" aria-label={label}>
            <thead><tr><th><input type="checkbox" aria-label="Tick every line" checked={lines.length > 0 && ticked === lines.length} onChange={(e) => setLines(lines.map((l) => ({ ...l, selected: e.target.checked })))} /></th><th>Grade</th><th>Shape and finish size</th><th>Quantity</th><th>Rate</th><th className="num">Kg</th><th className="num">Amount</th><th></th></tr></thead>
            <tbody onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).name.startsWith(`lines.${lines.length}.`)) { e.preventDefault(); addLine(); } }}>
              {lines.map((l, i) => {
                const n = i + 1;
                const w = worked.get(n);
                const found = Object.entries({ ...preview?.errors, ...errors }).filter(([k]) => k.startsWith(`lines.${n}.`)).map(([, m]) => m.replace(`Line ${n}: `, ''));
                const started = l.gradeText || l.quantity || Object.values(l.dims).some(Boolean);
                const noMg = !choices.mgShapes.includes(l.shapeCode);
                return (
                  <tr key={l.key} className={`align-top${l.unclear.length ? ' bg-amber-50' : ''}`}>
                    <td><input type="checkbox" aria-label={`Tick line ${n}`} checked={l.selected} onChange={(e) => set(l.key, { selected: e.target.checked })} /><div className="small muted">{n}</div></td>
                    <td><GradeInput n={n} text={l.gradeText} onChange={(gradeText, gradeId) => set(l.key, { gradeText, gradeId })} /></td>
                    <td>
                      <select name={`lines.${n}.shape`} aria-label={`Line ${n} shape`} value={l.shapeCode} onChange={(e) => set(l.key, { shapeCode: e.target.value, dims: {}, ...(choices.mgShapes.includes(e.target.value) ? {} : { mg: false }) })}>{shapes.map((s) => (<option key={s.code} value={s.code}>{s.name}</option>))}</select>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {sizeBoxes(shapeOf(l.shapeCode)).map((d) => (<input key={d.key} name={`lines.${n}.${d.key}`} aria-label={`Line ${n} ${d.label}`} title={d.label} placeholder={d.letter} inputMode="decimal" size={6} value={l.dims[d.key] ?? ''} onChange={(e) => set(l.key, { dims: { ...l.dims, [d.key]: e.target.value } })} />))}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <label className="check small" title={noMg ? 'No machining for this shape' : undefined}><input type="checkbox" name={`lines.${n}.mg`} aria-label={`Line ${n} machining`} disabled={noMg} checked={l.mg} onChange={(e) => set(l.key, { mg: e.target.checked })} /> M&amp;G</label>
                        {noMg ? <span className="small muted">no machining for this shape</span> : null}
                        {l.mg ? (
                          <>
                            <select name={`lines.${n}.process`} aria-label={`Line ${n} process`} value={l.mgProcessId} onChange={(e) => set(l.key, { mgProcessId: e.target.value, mgRate: '', mgOwnRate: false })}><option value="">Process…</option>{choices.processes.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}</select>
                            <input type="text" name={`lines.${n}.mgRate`} aria-label={`Line ${n} machining rate`} inputMode="decimal" size={7} placeholder={w?.mgRate ?? 'rate'} value={l.mgRate} onChange={(e) => set(l.key, { mgRate: e.target.value, mgOwnRate: e.target.value !== '' })} />
                            <span className="small muted">{MG_BASIS[choices.processes.find((p) => String(p.id) === l.mgProcessId)?.rateBasis ?? '']}</span>
                            {l.mgOwnRate ? <Badge kind="info">Own M&amp;G rate</Badge> : null}
                            <label className="check small"><input type="checkbox" name={`lines.${n}.lightCut`} aria-label={`Line ${n} light cut`} checked={l.lightCut} onChange={(e) => set(l.key, { lightCut: e.target.checked })} /> Light cut</label>
                          </>
                        ) : null}
                      </div>
                      <details className="small" open={Boolean(l.cutBasis || l.make || l.options.length || l.note || l.weightTyped || l.allowWidthMm || l.allowLengthMm || l.allowThickMm || l.deliveryDate) || undefined}>
                        <summary>Make, cutting, note</summary>
                        <div className="mt-1 flex flex-wrap gap-1">
                          <MakeInput name={`lines.${n}.make`} label={`Line ${n} make`} gradeId={l.gradeId} value={l.make} onChange={(make) => set(l.key, { make })} />
                          <select name={`lines.${n}.cutBasis`} aria-label={`Line ${n} cutting`} value={l.cutBasis} onChange={(e) => set(l.key, { cutBasis: e.target.value })}>{CUTS.map(([v, t]) => (<option key={v} value={v}>{t}</option>))}</select>
                          {l.cutBasis ? <input type="text" name={`lines.${n}.cutRate`} aria-label={`Line ${n} cutting rate`} placeholder="₹" inputMode="decimal" size={7} value={l.cutRate} onChange={(e) => set(l.key, { cutRate: e.target.value })} /> : null}
                          {l.cutBasis === 'per_cut' ? <input type="text" name={`lines.${n}.cutCount`} aria-label={`Line ${n} cuts`} placeholder="cuts" inputMode="numeric" size={5} value={l.cutCount} onChange={(e) => set(l.key, { cutCount: e.target.value })} /> : null}
                          <input type="text" name={`lines.${n}.weightTyped`} aria-label={`Line ${n} kg typed`} placeholder="kg, if known" inputMode="decimal" size={9} value={l.weightTyped} onChange={(e) => set(l.key, { weightTyped: e.target.value })} />
                          {l.mg && !l.lightCut ? (['allowWidthMm', 'allowLengthMm', 'allowThickMm'] as const).map((k, j) => (<input key={k} name={`lines.${n}.${k}`} aria-label={`Line ${n} allowance ${'WLT'[j]}`} placeholder={`+${'WLT'[j]} mm`} inputMode="decimal" size={6} value={l[k]} onChange={(e) => set(l.key, { [k]: e.target.value })} />)) : null}
                          {order ? <label className="small">Own delivery date <input type="date" name={`lines.${n}.deliveryDate`} aria-label={`Line ${n} delivery date`} value={l.deliveryDate ?? ''} onChange={(e) => set(l.key, { deliveryDate: e.target.value })} /></label> : null}
                          <input type="text" name={`lines.${n}.note`} aria-label={`Line ${n} note`} placeholder="Note (printed)" value={l.note} onChange={(e) => set(l.key, { note: e.target.value })} />
                        </div>
                        {l.options.map((o, k) => {
                          const change = (p: Partial<typeof o>) => set(l.key, { options: l.options.map((x, j) => (j === k ? { ...x, ...p } : x)) });
                          return (
                            <div key={k} className="mt-1 flex flex-wrap items-center gap-1">
                              <span className="small">or</span>
                              <MakeInput name={`lines.${n}.options.${k + 1}.make`} label={`Line ${n} make ${k + 2}`} gradeId={l.gradeId} value={o.make} onChange={(make) => change({ make })} />
                              <input type="text" name={`lines.${n}.options.${k + 1}.rate`} aria-label={`Line ${n} rate of make ${k + 2}`} placeholder="₹ rate" inputMode="decimal" size={8} value={o.rate} onChange={(e) => change({ rate: e.target.value })} />
                              <span className="small muted">{BASIS_WORD[l.rateBasis]?.replace('₹ ', '')}{w?.options?.[k]?.amount ? ` = ${rupees(w.options[k]!.amount!)}` : ''}</span>
                              <button type="button" className="link-button" onClick={() => set(l.key, { options: l.options.filter((_, j) => j !== k) })}>Remove</button>
                            </div>
                          );
                        })}
                        {!order && l.options.length < 2 ? <button type="button" className="link-button" onClick={() => set(l.key, { options: [...l.options, { make: '', rate: '' }] })}>Offer another make</button> : null}
                      </details>
                      {w?.roughSize && l.mg ? <div className="small muted">Cut to {w.roughSize}</div> : null}
                      {order && l.gradeId && (l.pickedProductId || (w && w.gradeId && !w.productId)) ? <CutFrom n={n} gradeId={l.gradeId} value={l.pickedProductId ?? ''} onChange={(pickedProductId) => set(l.key, { pickedProductId })} /> : null}
                      {w?.group ? <Badge kind="info">{w.group} · Same size · {w.thicknesses} thicknesses</Badge> : null} {w?.duplicateOf ? <Badge kind="warn">Duplicate line? Same as line {w.duplicateOf}</Badge> : null}
                      {l.unclear.length ? <div className="notice notice-warn" role="note">{l.unclear.map((m) => (<div key={m}>{m}</div>))}<button type="button" className="secondary" onClick={() => set(l.key, { unclear: [] })}>I have checked this line</button></div> : null}
                      {found.map((m) => (<div key={m} className="field-error">{m}</div>))}
                      {started && w?.problem && !found.length ? <div className="field-error">{w.problem.message}</div> : null}
                    </td>
                    <td>
                      <input type="text" name={`lines.${n}.quantity`} aria-label={`Line ${n} quantity`} inputMode="decimal" size={6} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} />
                      <select name={`lines.${n}.unit`} aria-label={`Line ${n} unit`} value={l.unit} onChange={(e) => set(l.key, { unit: e.target.value })}>{UNITS.map(([v, t]) => (<option key={v} value={v}>{t}</option>))}</select>
                    </td>
                    <td>
                      <input type="text" name={`lines.${n}.rate`} aria-label={`Line ${n} rate`} inputMode="decimal" size={8} value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} />
                      <select name={`lines.${n}.rateBasis`} aria-label={`Line ${n} rate basis`} value={l.rateBasis} onChange={(e) => set(l.key, { rateBasis: e.target.value })}>{BASES.map(([v, t]) => (<option key={v} value={v}>{t}</option>))}</select>
                      {w?.lastQuoted ? <div className="small muted">Last quoted {rupees(w.lastQuoted.rate)} {BASIS_WORD[w.lastQuoted.basis]?.replace('₹ ', '')}, {date(w.lastQuoted.date)}</div> : null}
                      <MarginNote m={w?.margin} />
                    </td>
                    <td className="num">{w?.weightKg ?? '—'}</td>
                    <td className="num">
                      {w?.materialAmount ? rupees(w.materialAmount) : '—'}
                      {w?.mgAmount ? <div className="small">+ M&amp;G {rupees(w.mgAmount)}<div className="muted">{rupees(w.mgPerPiece!)} / pc</div></div> : null}
                      {w?.cutAmount ? <div className="small">+ Cutting {rupees(w.cutAmount)}</div> : null}
                    </td>
                    <td><button type="button" className="link-button" onClick={() => addLine(l)}>Copy</button>{' '}{lines.length > 1 ? <button type="button" className="link-button" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>Remove</button> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="row"><button type="button" className="secondary" onClick={() => addLine()}>Add a line</button></div>
        <div className="card" aria-label="On many lines at once">
          <div className="row">
            <span className="small">On {reach}:</span>
            <select aria-label="Bulk process" value={bulk.process} onChange={(e) => setBulk({ ...bulk, process: e.target.value, rate: choices.processes.find((p) => String(p.id) === e.target.value)?.sellRate ?? '' })}><option value="">M&amp;G process…</option>{choices.processes.map((p) => (<option key={p.id} value={p.id}>{p.name} ({MG_BASIS[p.rateBasis]}{p.faceRule ? `, ${FACE_WORDS[p.faceRule]!.toLowerCase()}` : ''})</option>))}</select>
            <input type="text" aria-label="Bulk M&G rate" placeholder="₹" inputMode="decimal" size={8} value={bulk.rate} onChange={(e) => setBulk({ ...bulk, rate: e.target.value })} />
            <button type="button" className="secondary" disabled={!bulk.process} onClick={() => { const r = applyBulkMg(lines, bulk.process, bulk.rate, choices.mgShapes); setLines(r.lines); toast.success(`M&G set on ${r.done} ${r.done === 1 ? 'line' : 'lines'}.${r.kept ? ` ${r.kept} kept their own rate.` : ''}${r.noMg ? ` ${r.noMg} cannot be machined.` : ''}`); }}>Set M&amp;G</button>
          </div>
          <div className="row">
            <span className="small">On {reach}:</span>
            <select aria-label="Bulk cutting" value={bulk.cutBasis} onChange={(e) => setBulk({ ...bulk, cutBasis: e.target.value })}>{CUTS.slice(1).map(([v, t]) => (<option key={v} value={v}>{t}</option>))}</select>
            <input type="text" aria-label="Bulk cutting rate" placeholder="₹" inputMode="decimal" size={8} value={bulk.cutRate} onChange={(e) => setBulk({ ...bulk, cutRate: e.target.value })} />
            {bulk.cutBasis === 'per_cut' ? <input type="text" aria-label="Bulk cuts" placeholder="cuts" inputMode="numeric" size={5} value={bulk.cutCount} onChange={(e) => setBulk({ ...bulk, cutCount: e.target.value })} /> : null}
            <button type="button" className="secondary" disabled={!bulk.cutRate} onClick={() => setLines(applyBulkCut(lines, bulk.cutBasis, bulk.cutRate, bulk.cutCount))}>Add cutting charge</button>
          </div>
        </div>
    </>
  );
}

/** S02: a size that is not in Products is cut from one that is: the ones in stock first. Its HSN gives the GST. */
function CutFrom({ n, gradeId, value, onChange }: { n: number; gradeId: number; value: string; onChange: (v: string) => void }) {
  const [products, setProducts] = useState<{ id: number; label: string; stockKg: string }[]>([]);
  useEffect(() => {
    let live = true;
    api<{ products: typeof products }>('GET', `/sales-orders/products?gradeId=${gradeId}`).then((r) => live && setProducts(r.products)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [gradeId]);
  return (
    <label className="small">Cut from{' '}
      <select name={`lines.${n}.pickedProductId`} aria-label={`Line ${n} cut from`} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose the product…</option>
        {products.map((p) => (<option key={p.id} value={p.id}>{p.label}{p.stockKg === '0' ? ' (none in stock)' : ` (${p.stockKg} kg in stock)`}</option>))}
      </select>
    </label>
  );
}

/** Cost for whoever may see purchase rates; the margin for Owners only. The server sends nothing else. */
export function MarginNote({ m }: { m?: Margin }) {
  if (!m) return null;
  const from = m.costSource === 'stock' ? 'stock' : m.costSource === 'rfq' ? 'Vendor RFQ' : 'last order';
  return (
    <div className="small muted">
      {m.costSource === 'none' ? 'No cost known' : `Cost ${rupees(m.costPerKg!)} / kg (${from})`}
      {m.low === undefined ? null : m.low ? <> <Badge kind="warn">{m.marginPct ? `Margin ${m.marginPct} %: low` : 'No margin known'}</Badge></> : ` · margin ${m.marginPct} %`}
    </div>
  );
}

export function TotalsBox({ t, isExport }: { t: Totals; isExport: boolean }) {
  return (
    <dl className="facts totals" aria-label="Totals">
      <Fact label="Weight">{t.weightKg} kg</Fact>
      <Fact label="Material">{rupees(t.material)}</Fact>
      {t.mg !== '0.00' ? <Fact label="Machining and grinding">{rupees(t.mg)}</Fact> : null}
      {t.cutting !== '0.00' ? <Fact label="Cutting">{rupees(t.cutting)}</Fact> : null}
      <Fact label="Sub-total">{rupees(t.subTotal)}</Fact>
      {isExport ? <Fact label="GST">None: overseas customer (to be confirmed by the CA)</Fact> : <Fact label="GST">{rupees(t.gst)} <span className="small muted">{t.igst === null ? 'the state is not known' : t.igst !== '0.00' ? 'IGST' : 'CGST + SGST'}</span></Fact>}
      <Fact label="Round-off">{t.roundOff}</Fact>
      <Fact label="Total"><strong>{rupees(t.grandTotal)}</strong></Fact>
    </dl>
  );
}


export function LinesTable({ lines }: { lines: Line[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="list lines-table">
        <thead><tr><th>#</th><th>Item</th><th>Quantity</th><th className="num">Kg</th><th className="num">Rate</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.lineNo} className="align-top">
              <td>{l.lineNo}</td>
              <td>
                <strong>{l.grade}</strong> {l.size}
                {l.make ? <div className="small">Make: {l.make}</div> : null}
                {l.options?.map((o) => (<div key={o.make} className="small">or make {o.make}: {o.rate ? rupees(o.rate) : '—'} {BASIS_WORD[l.rateBasis]?.replace('₹ ', '')}{o.amount ? ` = ${rupees(o.amount)}` : ''}</div>))}
                {l.note ? <div className="small">{l.note}</div> : null}
                {l.pickedProductId && l.product ? <div className="small muted">Cut from {l.product}</div> : null}
                {l.deliveryDate ? <div className="small">Delivery {date(l.deliveryDate)}</div> : null}
                {l.mg ? <div className="small muted">{l.mgProcess}{l.mgOwnRate ? ' (own rate)' : ''} · {l.lightCut ? 'light cut' : `cut to ${l.roughSize}`}</div> : null}
                {l.group ? <Badge kind="info">{l.group} · Same size · {l.thicknesses} thicknesses</Badge> : null} {l.duplicateOf ? <Badge kind="warn">Duplicate line? Same as line {l.duplicateOf}</Badge> : null}
                {l.problem ? <div className="field-error">{l.problem.message}</div> : null}
              </td>
              <td>{l.quantity} {UNITS.find(([u]) => u === l.unit)?.[1]}</td>
              <td className="num">{l.weightKg ?? '—'}</td>
              <td className="num">{l.rate ? <>{rupees(l.rate)} <span className="small muted">{BASIS_WORD[l.rateBasis]?.replace('₹ ', '')}</span></> : '—'}<MarginNote m={l.margin} /></td>
              <td className="num">
                {l.materialAmount ? rupees(l.materialAmount) : '—'}
                {l.mgAmount ? <div className="small">+ M&amp;G {rupees(l.mgPerPiece!)} × {l.quantity} = {rupees(l.mgAmount)}</div> : null}
                {l.cutAmount ? <div className="small">+ Cutting {rupees(l.cutAmount)}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StepBox({ label, confirm, endpoint, fields, onDone, kind = 'primary', toBody = (f) => f }: { toBody?: (f: Record<string, string>) => unknown; label: string; confirm: string; endpoint: string; fields: { key: string; label: string; required?: boolean; type?: string; options?: [string, string][]; hint?: string }[]; onDone: () => void; kind?: string }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<Record<string, string>>(Object.fromEntries(fields.map((x) => [x.key, x.options?.[0]?.[0] ?? ''])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  if (!open) return <button type="button" className={kind} onClick={() => setOpen(true)}>{label}</button>;
  return (
    <div className="send-box card" aria-label={label}>
      {fields.map((x) => (
        <FormField key={x.key} label={x.label} required={x.required} error={errors[x.key]} hint={x.hint}>
          {x.options ? <select name={x.key} value={f[x.key]} onChange={(e) => setF({ ...f, [x.key]: e.target.value })}>{x.options.map(([v, t]) => (<option key={v} value={v}>{t}</option>))}</select> : <input type={x.type ?? 'text'} name={x.key} value={f[x.key]} onChange={(e) => setF({ ...f, [x.key]: e.target.value })} />}
        </FormField>
      ))}
      <Problem message={problem} />
      <div className="row"><button type="button" className={kind} onClick={() => api('POST', endpoint, toBody(f)).then(() => (setOpen(false), onDone())).catch((err) => (setErrors(err instanceof ApiError ? err.fields : {}), setProblem(message(err))))}>{confirm}</button><button type="button" className="link-button" onClick={() => setOpen(false)}>Cancel</button></div>
    </div>
  );
}

