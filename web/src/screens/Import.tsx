// Import customers or vendors (C16, V12) from our Excel template or from
// Tally (Excel or XML). Step 1 checks every row with the same rules as the
// form and saves nothing; step 2 imports the good rows, all or none. The file
// stays in this browser between the steps; the server keeps nothing of it.

import { useCallback, useEffect, useState } from 'react';
import { api, downloadPost, message } from '../api';
import { ActButton, Badge, ReasonAction, when } from '../masters/kit';
import { navigate } from '../router';
import { Card, Notice, Problem } from '../ui';

export type ImportKind = 'customers' | 'vendors' | 'hsn-codes' | 'charges' | 'tally-ledgers' | 'stock-items' | 'grades' | 'products' | 'opening-stock';
type Kind = ImportKind;

/** What each import is about (Phase 2b1 added HSN codes, charges, Tally ledgers and stock items: G04, G08, TL05, TL06). */
const KINDS: Record<Kind, { noun: string; batchKind: string; rowLabel: string; showGstin: boolean; template: boolean; source: string }> = {
  customers: { noun: 'customers', batchKind: 'customer', rowLabel: 'Customer — plant', showGstin: true, template: true, source: 'or export the ledger list from Tally (Sundry Debtors) to Excel or XML.' },
  vendors: { noun: 'vendors', batchKind: 'vendor', rowLabel: 'Vendor', showGstin: true, template: true, source: 'or export the ledger list from Tally (Sundry Creditors) to Excel or XML.' },
  'hsn-codes': { noun: 'HSN / SAC codes', batchKind: 'hsn', rowLabel: 'Code', showGstin: false, template: true, source: 'one row per rate line: a code whose rate changed has one row per rate, each with the date it starts.' },
  charges: { noun: 'charges', batchKind: 'charge', rowLabel: 'Charge', showGstin: false, template: true, source: 'the SAC codes must already be in the ERP and verified; ledgers are named exactly as in Tally.' },
  'tally-ledgers': { noun: 'Tally ledgers', batchKind: 'tally_ledger', rowLabel: 'Ledger', showGstin: false, template: false, source: '' },
  'stock-items': { noun: 'Tally stock items', batchKind: 'tally_stock_item', rowLabel: 'Stock item', showGstin: false, template: false, source: '' },
  grades: { noun: 'grades', batchKind: 'grade', rowLabel: 'Grade', showGstin: false, template: true, source: 'one row per grade, with its material, DIN number and other spellings. Only an Owner imports grades (P03).' },
  'opening-stock': { noun: 'opening stock', batchKind: 'opening_stock', rowLabel: 'Product — rack', showGstin: false, template: true, source: 'one row per piece (or bundle): product code, length or width × length, weight, a rate above 0 and the rack code. The rows become one batch that counts only after an Owner approves it (N11).' },
  products: { noun: 'products', batchKind: 'product', rowLabel: 'Product', showGstin: false, template: true, source: 'one row per product (grade + shape + size); fill only the size columns of its shape (the Shapes sheet says which). The grades, HSN codes and Tally stock items must already be in the ERP.' },
};
type MappingEntry = { column: string } | { value: string } | null;
interface ImportBody {
  fileName: string;
  fileBase64: string;
  mapping: Record<string, MappingEntry>;
}

interface FieldInfo {
  key: string;
  label: string;
  required: boolean;
  help: string;
  tallyOnly: boolean;
}
interface ReadResult {
  source: 'excel' | 'tally_excel' | 'tally_xml';
  headers: string[];
  rowCount: number;
  sample: Record<string, string>[];
  fields: FieldInfo[];
  mapping: Record<string, MappingEntry>;
}
interface RowResult {
  rowNumber: number;
  status: 'ready' | 'problem' | 'exists' | 'skipped';
  label: string;
  gstin: string;
  reasons: string[];
  note: string | null;
}
interface CheckResult {
  checkToken: string;
  counts: Record<RowResult['status'], number>;
  rows: RowResult[];
}
interface Batch {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string | null;
  kind: string;
  source: string;
  fileName: string;
  rowsInFile: number;
  imported: number;
  alreadyExisted: number;
  problems: number;
  createdAt: string;
  createdBy: string;
  undoneAt: string | null;
  undoneBy: string | null;
  undoReason: string | null;
  inUse: string | null;
}

const SOURCE_WORDS = { excel: 'our Excel template', tally_excel: 'a Tally ledger list (Excel)', tally_xml: 'a Tally export (XML)' };
const STATUS: Record<RowResult['status'], { label: string; kind: 'ok' | 'off' | 'plain' | 'warn' }> = {
  ready: { label: 'Ready', kind: 'ok' },
  problem: { label: 'Problem', kind: 'off' },
  exists: { label: 'Already exists', kind: 'plain' },
  skipped: { label: 'Skipped', kind: 'plain' },
};
const MAX_BYTES = 5 * 1024 * 1024;

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('The file could not be read.'));
    r.readAsDataURL(file);
  });
}

export function ImportScreen({ kind }: { kind: Kind }) {
  const info = KINDS[kind];
  const noun = info.noun;
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [read, setRead] = useState<ReadResult | null>(null);
  const [mapping, setMapping] = useState<Record<string, MappingEntry>>({});
  // A check result belongs to the exact file and mapping it was made for. When either changes (even while a
  // check is still running) the result is no longer shown, and Import always sends the inputs that were checked.
  const [checked, setChecked] = useState<{ key: string; body: ImportBody; result: CheckResult } | null>(null);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [batches, setBatches] = useState<{ batches: Batch[]; mayUndo: boolean } | null>(null);

  const loadBatches = useCallback(async () => {
    // Opening stock is imported by Stores (opening_stock.approve), who does not see the master imports: its batches
    // are on the Opening stock screen instead (owner, 13 Nov 2026).
    if (kind === 'opening-stock') return setBatches({ batches: [], mayUndo: false });
    try {
      setBatches(await api('GET', '/import-batches'));
    } catch (err) {
      setProblem(message(err));
    }
  }, [kind]);
  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);
  useEffect(() => {
    setFile(null);
    setRead(null);
    setChecked(null);
    setNotice(null);
    setProblem(null);
  }, [kind]);

  async function choose(f: File | undefined) {
    setProblem(null);
    setNotice(null);
    setRead(null);
    setChecked(null);
    if (!f) return;
    if (!/\.(xlsx|xml)$/i.test(f.name)) return setProblem('Only Excel (.xlsx) files and Tally XML (.xml) files can be imported.');
    if (f.size > MAX_BYTES) return setProblem('The file is larger than 5 MB. Split it into smaller files.');
    setBusy(true);
    try {
      const base64 = await toBase64(f);
      setFile({ name: f.name, base64 });
      const r = await api<ReadResult>('POST', `/imports/${kind}/read`, { fileName: f.name, fileBase64: base64 });
      setRead(r);
      setMapping(r.mapping);
    } catch (err) {
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  const body = (): ImportBody => ({ fileName: file!.name, fileBase64: file!.base64, mapping });
  const inputKey = file ? JSON.stringify([kind, file.name, file.base64.length, mapping]) : '';
  const check = checked && checked.key === inputKey ? checked.result : null;

  async function runCheck() {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    const key = inputKey;
    const sent = body();
    try {
      setChecked({ key, body: sent, result: await api<CheckResult>('POST', `/imports/${kind}/check`, sent) });
    } catch (err) {
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function runImport() {
    setBusy(true);
    setProblem(null);
    try {
      // The very file and mapping whose check result is on the screen, never inputs changed since.
      const reviewed = checked!;
      const r = await api<{ batchId: number; openingBatchId?: number; imported: number; exists: number; problems: number }>('POST', `/imports/${kind}/commit`, { ...reviewed.body, checkToken: reviewed.result.checkToken });
      // Opening stock becomes one draft batch for the Owner's approval (N11): open it.
      if (r.openingBatchId) return navigate(`/opening-stock/${r.openingBatchId}`);
      setNotice(`Imported ${r.imported} ${r.imported === 1 ? 'row' : 'rows'} as import #${r.batchId}.${r.problems ? ` ${r.problems} problem rows were not imported: download them, fix them and upload them again.` : ''}`);
      setChecked({ ...reviewed, result: await api<CheckResult>('POST', `/imports/${kind}/check`, reviewed.body) });
      await loadBatches();
    } catch (err) {
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }

  function setEntry(key: string, choice: string) {
    setMapping({ ...mapping, [key]: choice === '' ? null : choice === '__value' ? { value: '' } : { column: choice } });
  }

  const shown = check ? (onlyProblems ? check.rows.filter((r) => r.status === 'problem') : check.rows) : [];
  const missingRequired = read ? read.fields.filter((f) => f.required && !mapping[f.key]) : [];

  return (
    <>
      <Card title={`Import ${noun}`} wide>
        <ol className="steps">
          {info.template ? (
            <li>
              <a className="button-link" href={`/imports/${kind}/template.xlsx`}>
                Download blank template
              </a>{' '}
              and fill it in Excel — {info.source}
            </li>
          ) : kind === 'tally-ledgers' ? (
            <li>In Tally, open the list of ledgers (Gateway → Display More Reports → List of Accounts) and export it as XML or Excel. Every ledger comes with its group (Sundry Debtors, Duties &amp; Taxes, Indirect Expenses …).</li>
          ) : (
            <li>In Tally, open the list of stock items and export it as XML or Excel, with the HSN code and the unit. Every HSN code must already be in the ERP and verified (P14).</li>
          )}
          <li>Choose the file. Check that each field takes the right column. Then press “Check the file”: every row is checked with exactly the same rules as the form. Nothing is saved yet.</li>
          <li>Import the green rows — all of them, or none if anything goes wrong. Download the red rows, fix them in Excel and upload that file again. Rows already in the ERP are never added twice.</li>
        </ol>
        <label className="file-pick">
          <span className="field-label">File (.xlsx or .xml, at most 5 MB)</span>
          <input type="file" accept=".xlsx,.xml" aria-label="File to import" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />
        </label>
        {busy ? <p className="muted">Working…</p> : null}
        <Problem message={problem} />
        {notice ? <Notice>{notice}</Notice> : null}
      </Card>

      {read && file ? (
        <Card title="Which column feeds which field" wide>
          <p className="small muted">
            {file.name}: {SOURCE_WORDS[read.source]}, {read.rowCount} rows. Change any choice that is wrong. “Same value for every row” fills a field the file does not have, for example the city or the vendor type.
          </p>
          <table className="mapping">
            <thead>
              <tr>
                <th>Field</th>
                <th>Taken from</th>
                <th>First row</th>
              </tr>
            </thead>
            <tbody>
              {read.fields.map((f) => {
                const m = mapping[f.key];
                const choice = !m ? '' : 'column' in m ? m.column : '__value';
                return (
                  <tr key={f.key}>
                    <td>
                      {f.label}
                      {f.required ? <span className="required"> *</span> : null}
                      <div className="small muted">{f.help}</div>
                    </td>
                    <td>
                      <select aria-label={`Column for ${f.label}`} value={choice} disabled={busy} onChange={(e) => setEntry(f.key, e.target.value)}>
                        <option value="">— not in the file —</option>
                        {read.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                        <option value="__value">Same value for every row…</option>
                      </select>
                      {m && 'value' in m ? (
                        <input
                          type="text"
                          aria-label={`Value for ${f.label}`}
                          placeholder="value for every row"
                          value={m.value}
                          disabled={busy}
                          onChange={(e) => setMapping({ ...mapping, [f.key]: { value: e.target.value } })}
                        />
                      ) : null}
                    </td>
                    <td className="small">{m && 'column' in m ? (read.sample[0]?.[m.column] ?? '') : m && 'value' in m ? m.value : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void runCheck()}>
              Check the file
            </button>
            {missingRequired.length ? <span className="small muted">Not in the file: {missingRequired.map((f) => f.label).join(', ')} — those rows will show a problem unless you choose a column or a value.</span> : null}
          </div>
        </Card>
      ) : null}

      {check && file ? (
        <Card title="Check result" wide>
          <p className="counts">
            <Badge kind="ok">{check.counts.ready} ready</Badge>
            <Badge kind="off">{check.counts.problem} with a problem</Badge>
            <Badge>{check.counts.exists} already exist</Badge>
            {check.counts.skipped ? <Badge>{check.counts.skipped} skipped</Badge> : null}
          </p>
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy || check.counts.ready === 0} onClick={() => void runImport()}>
              Import {check.counts.ready} good {check.counts.ready === 1 ? 'row' : 'rows'}
            </button>
            {check.counts.problem ? (
              <ActButton label="Download problem rows" run={() => downloadPost(`/imports/${kind}/problems.xlsx`, checked!.body, 'problem-rows.xlsx')} />
            ) : null}
            <label className="small">
              <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Show only the rows with a problem
            </label>
          </div>
          <table className="results">
            <thead>
              <tr>
                <th>Row</th>
                <th>Status</th>
                <th>{info.rowLabel}</th>
                {info.showGstin ? <th>GSTIN</th> : null}
                <th>Reason or note</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.rowNumber} className={`result-${r.status}`}>
                  <td>{r.rowNumber}</td>
                  <td>
                    <Badge kind={STATUS[r.status].kind}>{STATUS[r.status].label}</Badge>
                  </td>
                  <td>{r.label}</td>
                  {info.showGstin ? (
                    <td>
                      <code>{r.gstin}</code>
                    </td>
                  ) : null}
                  <td className="small">
                    {r.reasons.join(' ')}
                    {r.note ? <div className="muted">{r.note}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {kind === 'opening-stock' ? null : (
      <Card title="Past imports" wide>
        {batches && batches.batches.filter((b) => b.kind === info.batchKind).length ? (
          <table>
            <thead>
              <tr>
                <th>Import</th>
                <th>When, who</th>
                <th>File</th>
                <th>Rows</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {batches.batches
                .filter((b) => b.kind === info.batchKind)
                .map((b) => (
                  <tr key={b.id} className={b.undoneAt ? 'greyed' : ''}>
                    <td>#{b.id}</td>
                    <td className="small">
                      {when(b.createdAt)}
                      <br />
                      {b.createdBy}
                    </td>
                    <td className="small">{b.fileName}</td>
                    <td className="small">
                      {b.imported} imported · {b.alreadyExisted} already existed · {b.problems} problems
                    </td>
                    <td className="small">
                      {b.undoneAt ? (
                        <>
                          <Badge>Undone</Badge> {when(b.undoneAt)} by {b.undoneBy}: {b.undoReason}
                        </>
                      ) : b.inUse ? (
                        <span className="muted">Cannot be undone: {b.inUse}.</span>
                      ) : batches.mayUndo ? (
                        <ReasonAction
                          label="Undo this import"
                          kind="danger"
                          placeholder="Why? e.g. wrong file"
                          onConfirm={async (reason) => {
                            await api('POST', `/import-batches/${b.id}/undo`, { reason, version: b.version });
                            setNotice(`Import #${b.id} undone: its records were removed and the undo is in the activity log.`);
                            await loadBatches();
                          }}
                        />
                      ) : (
                        <span className="muted">An Owner can undo it while none of its records is used.</span>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No {noun} imported yet.</p>
        )}
      </Card>
      )}
    </>
  );
}
