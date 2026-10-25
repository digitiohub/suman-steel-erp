// Tally masters (Phase 2b1): the ledger list from Tally with what each ledger
// is linked to (C14, TL04, TL05), the GST ledger mapping with its confirmation
// (G09, G12, G14), and Tally stock items (P14, TL06). The server checks every
// permission; the buttons only follow what it says each person may do.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, message } from '../api';
import { useForm } from '../masters/form';
import { SelectIn, TextIn } from '../masters/inputs';
import { ActButton, Badge, Fields, History, ListPage, problemText, ReasonAction, Section, when } from '../masters/kit';
import { ledgerOptions, rateLabel, useCodeChoices, useLedgerChoices } from '../masters/tax';
import { navigate } from '../router';
import { Card, Notice, Problem } from '../ui';

// ---------- Tally ledgers (C14, TL04, TL05) ----------

interface LedgerRow {
  id: number;
  name: string;
  group: string;
  links: string[];
}

export function TallyLedgersScreen({ canImport }: { canImport: boolean }) {
  const [groups, setGroups] = useState<{ name: string; count: number }[]>([]);
  useEffect(() => {
    api<{ groups: { name: string; count: number }[] }>('GET', '/tally-ledgers?pageSize=5')
      .then((r) => setGroups(r.groups))
      .catch(() => setGroups([]));
  }, []);
  return (
    <>
      <p className="muted">Your ledger list from Tally (TL05). Each customer, vendor, GST head, round-off and charge is linked once to its exact Tally ledger, and every voucher will use only these names (TL04).</p>
      <ListPage<LedgerRow>
        key={groups.length}
        endpoint="/tally-ledgers"
        dataKey="ledgers"
        noun={['ledger', 'ledgers']}
        searchHint="Search by ledger name"
        filters={[
          { key: 'group', label: 'Group', options: [{ value: '', label: 'All groups' }, ...groups.map((g) => ({ value: g.name, label: `${g.name} (${g.count})` }))] },
          { key: 'linked', label: 'Linked', options: [{ value: '', label: 'All' }, { value: 'yes', label: 'Linked' }, { value: 'no', label: 'Not linked' }] },
        ]}
        columns={[
          { key: 'name', label: 'Ledger', render: (r) => <strong>{r.name}</strong> },
          { key: 'group', label: 'Group (Under)', render: (r) => r.group },
          {
            key: 'links',
            label: 'Linked to',
            render: (r) =>
              r.links.length ? (
                <span className="links">
                  {r.links.map((l) => (
                    <Badge key={l} kind="info">
                      {l}
                    </Badge>
                  ))}
                </span>
              ) : (
                <span className="muted">not linked</span>
              ),
          },
        ]}
        open={() => '/tally-ledgers'}
        greyed={() => false}
        defaultSort="name"
        actions={
          canImport ? (
            <button type="button" className="primary" onClick={() => navigate('/import/tally-ledgers')}>
              Import ledger list
            </button>
          ) : null
        }
      />
    </>
  );
}

// ---------- GST ledger mapping (G09, G12, G14) ----------

interface HeadRow {
  head: string;
  /** The version on screen, sent back with the decision: a mapping changed since is refused (013). */
  version: string | null;
  label: string;
  side: 'input' | 'output' | null;
  rate: string | null;
  ledgerId: number | null;
  ledger: string | null;
  group: string | null;
  mappedBy: string | null;
  mappedAt: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
}
interface Mapping {
  rateWise: boolean;
  heads: HeadRow[];
  roundOff: string | null;
  waiting: number;
  may: { pick: boolean; confirm: boolean; settings: boolean; history: boolean };
}

export function GstLedgersScreen() {
  const [data, setData] = useState<Mapping | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const ledgers = useLedgerChoices();
  const reload = useCallback(async () => {
    try {
      setData(await api('GET', '/gst-ledgers'));
      setVersion((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const done = (text: string) => async () => {
    setNotice(text);
    await reload();
  };
  return (
    <div className="view">
      {data.waiting ? (
        <p className="notice-warn" role="status">
          {data.waiting === 1 ? '1 head is' : `${data.waiting} heads are`} not confirmed yet. From Phase 3, posting a purchase or sale is refused until every head it needs is confirmed by an Owner or the Accounts head (G12).
        </p>
      ) : (
        <Notice>Every head is linked and confirmed.</Notice>
      )}
      {notice ? <Notice>{notice}</Notice> : null}
      <Card title={`GST and other tax ledgers${data.rateWise ? ' (rate-wise)' : ''}`} wide>
        <p className="small muted">
          Each head picks one Tally ledger; then an Owner or the Accounts head confirms it. Input, output and reverse-charge GST never share a ledger. A ledger picked again waits for a new confirmation.
          {data.rateWise ? ' Your GST ledgers are rate-wise: each GST head has one line per rate in force.' : ''}
        </p>
        <table className="list gst-ledgers" aria-label="GST ledger heads">
          <thead>
            <tr>
              <th>Head</th>
              <th>Tally ledger</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.heads.map((h) => (
              <HeadLine key={`${h.head}|${h.rate ?? ''}`} h={h} may={data.may} ledgers={ledgers} onDone={done} />
            ))}
            <tr aria-label="Round-off">
              <td>
                <strong>Round-off</strong>
                <div className="small muted">G13 — kept in Company settings</div>
              </td>
              <td>{data.roundOff ?? <span className="muted">not set</span>}</td>
              <td>{data.roundOff ? <Badge kind="ok">Set by an Owner</Badge> : <Badge kind="warn">Not set</Badge>}</td>
              <td>
                {data.may.settings ? (
                  <button type="button" className="link-button" onClick={() => navigate('/company')}>
                    Company settings
                  </button>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      </Card>
      {data.may.history ? (
        <Card title="History" wide>
          <History key={version} endpoint="/gst-ledgers/history" />
        </Card>
      ) : null}
    </div>
  );
}

function HeadLine({ h, may, ledgers, onDone }: { h: HeadRow; may: Mapping['may']; ledgers: { id: number; name: string; group: string }[]; onDone: (t: string) => () => Promise<void> }) {
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState(h.ledgerId ? String(h.ledgerId) : '');
  const [problem, setProblem] = useState<string | null>(null);
  const label = h.label;
  return (
    <tr aria-label={label}>
      <td>
        <strong>{label}</strong>
        {h.side ? <div className="small muted">{h.side === 'input' ? 'Input (claimed)' : 'Output (charged)'}</div> : null}
      </td>
      <td>
        {picking ? (
          <span className="row">
            <select aria-label={`Ledger for ${label}`} value={choice} onChange={(e) => setChoice(e.target.value)}>
              {ledgerOptions(ledgers, 'Choose…').map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="primary"
              disabled={!choice}
              onClick={async () => {
                setProblem(null);
                try {
                  await api('PUT', '/gst-ledgers', { head: h.head, rate: h.rate, ledgerId: Number(choice) });
                  setPicking(false);
                  await onDone(`${label}: ledger saved — waiting for confirmation.`)();
                } catch (err) {
                  setProblem(err instanceof ApiError && err.fields ? Object.values(err.fields).join(' ') : problemText(err));
                }
              }}
            >
              Save ledger
            </button>
            <button type="button" className="link-button" onClick={() => (setPicking(false), setProblem(null))}>
              Cancel
            </button>
          </span>
        ) : h.ledger ? (
          <>
            {h.ledger} <span className="small muted">— {h.group}</span>
          </>
        ) : (
          <span className="muted">not picked</span>
        )}
        {problem ? <div className="field-error">{problem}</div> : null}
      </td>
      <td>
        {h.confirmedAt ? (
          <>
            <Badge kind="ok">Confirmed</Badge>
            <div className="small muted">
              {h.confirmedBy}, {when(h.confirmedAt)}
            </div>
          </>
        ) : h.ledger ? (
          <>
            <Badge kind="warn">Waiting for confirmation</Badge>
            <div className="small muted">
              picked by {h.mappedBy}
              {h.mappedAt ? `, ${when(h.mappedAt)}` : ''}
            </div>
          </>
        ) : (
          <Badge kind="missing">Not linked</Badge>
        )}
      </td>
      <td>
        <span className="row">
          {may.pick && !picking ? (
            <button type="button" className="secondary" onClick={() => setPicking(true)}>
              {h.ledger ? 'Change' : 'Pick ledger'}
            </button>
          ) : null}
          {may.confirm && h.ledger && !h.confirmedAt ? <ActButton label="Confirm" kind="primary" run={() => api('POST', '/gst-ledgers/confirm', { head: h.head, rate: h.rate, ledgerId: h.ledgerId, version: h.version }).then(onDone(`${label} confirmed.`))} /> : null}
        </span>
      </td>
    </tr>
  );
}

// ---------- Tally stock items (P14, TL06) ----------

interface ItemRow {
  id: number;
  name: string;
  unit: string;
  hsnId: number;
  hsnCode: string;
  hsnDescription: string;
  rateToday: string | null;
  isActive: boolean;
  statusReason: string | null;
  products: number;
}

export function StockItemsScreen({ canEdit, canImport }: { canEdit: boolean; canImport: boolean }) {
  return (
    <>
      <p className="muted">Tally keeps stock by HSN, in kg (TL06): many ERP products share one Tally stock item (products are linked to them in step 2b2). Each stock item carries a verified HSN code (P14).</p>
      <ListPage<ItemRow>
        endpoint="/stock-items"
        dataKey="items"
        noun={['stock item', 'stock items']}
        searchHint="Search by name or HSN"
        filters={[]}
        columns={[
          { key: 'name', label: 'Stock item', render: (r) => <strong>{r.name}</strong> },
          { key: 'hsn', label: 'HSN', render: (r) => <code>{r.hsnCode}</code> },
          { key: 'unit', label: 'Unit', render: (r) => r.unit },
          { key: 'rate', label: 'GST rate today', render: (r) => rateLabel(r.rateToday) },
          { key: 'products', label: 'Products linked', render: (r) => r.products || '' },
          { key: 'status', label: 'Status', render: (r) => (r.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off" title={r.statusReason ?? undefined}>Inactive</Badge>) },
        ]}
        open={(r) => `/stock-items/${r.id}`}
        greyed={(r) => !r.isActive}
        defaultSort="name"
        actions={
          <>
            {canImport ? (
              <button type="button" className="secondary" onClick={() => navigate('/import/stock-items')}>
                Import stock items
              </button>
            ) : null}
            {canEdit ? (
              <button type="button" className="primary" onClick={() => navigate('/stock-items/new')}>
                Add a stock item
              </button>
            ) : null}
          </>
        }
      />
    </>
  );
}

const UNIT_OPTIONS = [
  { value: 'kg', label: 'kg' },
  { value: 'pcs', label: 'pcs' },
  { value: 'nos', label: 'nos' },
  { value: 'mtr', label: 'mtr' },
  { value: 'set', label: 'set' },
];

/** Add a stock item, or (with an id) see and change one: name, HSN and unit; deactivate with a reason. */
export function StockItemScreen({ id, canEdit, canHistory }: { id?: number; canEdit: boolean; canHistory: boolean }) {
  const isNew = id === undefined;
  const hsns = useCodeChoices('HSN');
  const [item, setItem] = useState<ItemRow | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const f = useForm({ name: '', hsnId: '', unit: 'kg' }, (v) => {
    const e: Record<string, string> = {};
    if (!v.name.trim()) e.name = 'Enter the stock item’s name, exactly as in Tally.';
    if (!v.hsnId) e.hsnId = 'Choose the HSN code.';
    return e;
  });
  const load = useCallback(async () => {
    if (isNew) return;
    try {
      const { item: found } = await api<{ item: ItemRow }>('GET', `/stock-items/${id}`);
      setItem(found);
      setVersion((n) => n + 1);
      f.replace({ name: found.name, hsnId: String(found.hsnId), unit: found.unit });
    } catch (err) {
      setProblem(message(err));
    }
  }, [id, isNew]);
  useEffect(() => {
    void load();
  }, [load]);
  const hsnOptions = [{ value: '', label: 'Choose…' }, ...hsns.map((h) => ({ value: String(h.id), label: `${h.code} — ${h.description}${h.rateToday ? ` (${rateLabel(h.rateToday)})` : ''}` }))];
  if (item && !hsns.some((h) => h.id === item.hsnId)) hsnOptions.push({ value: String(item.hsnId), label: `${item.hsnCode} — ${item.hsnDescription}` });
  if (!isNew && !item) return <Problem message={problem ?? 'Loading…'} />;
  return (
    <div className="view">
      {item ? (
        <div className="view-head card card-wide">
          <div>
            <div className="small muted">
              <a href="/stock-items" onClick={(e) => (e.preventDefault(), navigate('/stock-items'))}>
                Tally stock items
              </a>
            </div>
            <h2>{item.name}</h2>
            <div>{item.isActive ? <Badge kind="ok">Active</Badge> : <Badge kind="off">Inactive: {item.statusReason}</Badge>}</div>
          </div>
          {canEdit ? (
            <div className="view-actions">
              {item.isActive ? (
                <ReasonAction label="Deactivate" placeholder="Why?" onConfirm={(reason) => api('POST', `/stock-items/${item.id}/deactivate`, { reason }).then(async () => (setNotice('Stock item deactivated.'), await load()))} />
              ) : (
                <ActButton label="Make active" run={() => api('POST', `/stock-items/${item.id}/activate`, {}).then(async () => (setNotice('Stock item active again.'), await load()))} />
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {canEdit ? (
        <form
          className="card card-wide"
          onSubmit={async (e) => {
            e.preventDefault();
            f.setSubmitted(true);
            if (Object.keys(f.clientErrors).length) return;
            setProblem(null);
            const body = { name: f.value.name, hsnId: Number(f.value.hsnId), unit: f.value.unit };
            try {
              if (isNew) {
                const r = await api<{ id: number }>('POST', '/stock-items', body);
                navigate(`/stock-items/${r.id}`);
              } else {
                await api('PUT', `/stock-items/${id}`, body);
                setNotice('Stock item saved.');
                await load();
              }
            } catch (err) {
              if (err instanceof ApiError && err.fields) f.setServerErrors(err.fields);
              setProblem(problemText(err));
            }
          }}
        >
          <Section title="Stock item">
            <TextIn f={f} path="name" label="Name (exactly as in Tally)" required wide />
            <Fields>
              <SelectIn f={f} path="hsnId" label="HSN code" required options={hsnOptions} hint="Only verified HSN codes (P14)." />
              <SelectIn f={f} path="unit" label="Unit" required options={UNIT_OPTIONS} />
            </Fields>
            {item && item.products > 0 ? <p className="small muted">{item.products} products are linked: the HSN and unit stay as they are (P14).</p> : null}
          </Section>
          <Problem message={problem} />
          <div className="form-actions">
            <button type="submit" className="primary">
              Save stock item
            </button>
            <button type="button" className="secondary" onClick={() => navigate('/stock-items')}>
              {isNew ? 'Cancel' : 'Back to the list'}
            </button>
          </div>
        </form>
      ) : item ? (
        <Card title="Details" wide>
          <dl className="facts">
            <dt>HSN</dt>
            <dd>
              <code>{item.hsnCode}</code> {item.hsnDescription}
            </dd>
            <dt>Unit</dt>
            <dd>{item.unit}</dd>
          </dl>
        </Card>
      ) : null}
      {item && canHistory ? (
        <Card title="History" wide>
          <History key={version} endpoint={`/stock-items/${item.id}/history`} />
        </Card>
      ) : null}
    </div>
  );
}
