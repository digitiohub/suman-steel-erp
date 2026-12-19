// One screen pattern for every master, built once (owner, 13 Oct 2026):
//   ListPage  — search, filters, sort, paging, count, export to Excel;
//               inactive and blocked rows greyed with a badge
//   Section / FormField — a form in sections, required fields marked, the
//               error in plain words next to the field
//   Tabs      — the view page (details, plants or bank accounts, history)
//   History   — the record's history from the activity log
// No placeholder buttons: a feature that is not built has no button.

import { Loader2 } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, message } from '../api';
import { navigate } from '../router';
import { Problem } from '../ui';
import { decimalText, groupIndian, RUPEE_PLACES } from './decimal';

// ---------- badges ----------

export function StatusBadge({ status, reason }: { status: string; reason?: string | null }) {
  if (status === 'active') return <span className="tag ok">Active</span>;
  const label = status === 'blocked' ? 'Blocked' : status === 'inactive' ? 'Inactive' : status;
  return (
    <span className="tag off" title={reason ?? undefined}>
      {label}
    </span>
  );
}

export function Badge({ children, kind = 'plain', title }: { children: ReactNode; kind?: 'plain' | 'warn' | 'off' | 'ok' | 'info' | 'missing'; title?: string }) {
  return (
    <span className={`tag ${kind === 'plain' ? '' : kind}`} title={title}>
      {children}
    </span>
  );
}

// ---------- label : value (step 2r1: one style for every view page) ----------

/**
 * The saved values of a record, as "label : value" rows. Labels grey, values dark navy and medium-bold, at the same
 * size as the form's inputs (owner's review, step 2r1). The colours live in styles.css (--label, --value), so one
 * change there recolours every view page.
 */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="facts">{children}</dl>;
}

export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

// ---------- list page ----------

export interface ListColumn<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  sort?: string;
  /** A short column (codes): the theme's narrow width. */
  narrow?: boolean;
  /** "num": a figure (kg, rupees, a count), right-aligned. "line": a date, never broken over two lines. */
  as?: 'num' | 'line';
}

export interface ListFilter {
  key: string;
  label: string;
  options: { value: string; label: string }[];
}

export interface ListPageProps<T extends { id: number }> {
  endpoint: string;
  dataKey: string;
  noun: [singular: string, plural: string];
  columns: ListColumn<T>[];
  filters: ListFilter[];
  /** Date boxes ("from", "to") sent as filters, YYYY-MM-DD (the order register, O16). */
  dateFilters?: { key: string; label: string }[];
  fixed?: Record<string, string>;
  searchHint: string;
  open: (row: T) => string;
  greyed: (row: T) => boolean;
  actions?: ReactNode;
  defaultSort?: string;
  /** Totals the server sends with the page (the stock enquiry's pieces, length, kg and value), shown above the rows. */
  summary?: (reply: Record<string, unknown>) => ReactNode;
}

/**
 * The filters a list starts with, from the page address: a Dashboard tile opens "/purchase-orders?approval=pending"
 * (step 2d, Codex review). Only this list's own filters, and only values its boxes offer; anything else is ignored.
 */
export function filtersFromAddress(search: string, filters: ListFilter[], dateFilters: { key: string }[] = []): Record<string, string> {
  const p = new URLSearchParams(search);
  const out: Record<string, string> = {};
  for (const f of filters) {
    const v = p.get(f.key);
    if (v && f.options.some((o) => o.value === v)) out[f.key] = v;
  }
  for (const f of dateFilters) {
    const v = p.get(f.key);
    if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) out[f.key] = v;
  }
  return out;
}

export function ListPage<T extends { id: number }>(props: ListPageProps<T>) {
  const [q, setQ] = useState('');
  const [typed, setTyped] = useState('');
  const fromAddress = () => filtersFromAddress(window.location.search, props.filters, props.dateFilters);
  const [filters, setFiltersState] = useState<Record<string, string>>(fromAddress);
  // Choosing the list again from the menu (a plain address) starts it with no filter.
  useEffect(() => {
    const again = () => (setFiltersState(fromAddress()), setPage(1));
    window.addEventListener('popstate', again);
    return () => window.removeEventListener('popstate', again);
  });
  /** A filter changed by hand: the address no longer names the tile's filter, so a reload shows what is on screen. */
  function setFilters(next: Record<string, string>) {
    setFiltersState(next);
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }
  const filtered = Object.values(filters).some(Boolean);
  const [sort, setSort] = useState(props.defaultSort ?? 'name');
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [data, setData] = useState<{ rows: T[]; total: number; reply: Record<string, unknown> } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const h = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(h);
  }, [typed]);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    for (const [k, v] of Object.entries({ ...filters, ...(props.fixed ?? {}) })) if (v) p.set(k, v);
    p.set('sort', sort);
    p.set('dir', dir);
    return p;
  }, [q, filters, sort, dir, props.fixed]);

  useEffect(() => {
    const p = new URLSearchParams(query);
    p.set('page', String(page));
    p.set('pageSize', String(pageSize));
    let live = true;
    api<Record<string, unknown>>('GET', `${props.endpoint}?${p}`)
      .then((r) => {
        if (!live) return;
        setData({ rows: r[props.dataKey] as T[], total: r.total as number, reply: r });
        setProblem(null);
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [query, page, props.endpoint, props.dataKey]);

  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  function sortBy(key: string) {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc');
    else {
      setSort(key);
      setDir('asc');
    }
    setPage(1);
  }

  return (
    <section className="card card-wide list-page">
      <div className="list-tools">
        <input
          type="search"
          className="search"
          aria-label={`Search ${props.noun[1]}`}
          placeholder={props.searchHint}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        {props.filters.map((f) => (
          <label key={f.key} className="filter">
            <span className="small muted">{f.label}</span>
            <select value={filters[f.key] ?? ''} onChange={(e) => (setFilters({ ...filters, [f.key]: e.target.value }), setPage(1))}>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        {(props.dateFilters ?? []).map((f) => (
          <label key={f.key} className="filter">
            <span className="small muted">{f.label}</span>
            <input type="date" aria-label={f.label} value={filters[f.key] ?? ''} onChange={(e) => (setFilters({ ...filters, [f.key]: e.target.value }), setPage(1))} />
          </label>
        ))}
        {filtered ? (
          <button type="button" className="link-button" onClick={() => (setFilters({}), setPage(1))}>
            Clear filters
          </button>
        ) : null}
        <div className="list-actions">
          <a className="button-link" href={`${props.endpoint}/export.xlsx?${query}`}>
            Export to Excel
          </a>
          {props.actions}
        </div>
      </div>
      <p className="small muted count">{data ? `${data.total} ${data.total === 1 ? props.noun[0] : props.noun[1]}` : 'Loading…'}</p>
      {data && props.summary ? props.summary(data.reply) : null}
      <Problem message={problem} />
      <div className="list-scroll">
      <table className="list">
        <thead>
          <tr>
            {props.columns.map((c) => (
              <th key={c.key} className={[c.narrow ? 'col-narrow' : '', c.as ?? ''].join(' ').trim() || undefined}>
                {c.sort ? (
                  <button type="button" className="sort" onClick={() => sortBy(c.sort!)}>
                    {c.label}
                    {sort === c.sort ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data?.rows.map((row) => (
            <tr key={row.id} className={props.greyed(row) ? 'greyed' : ''} onClick={() => navigate(props.open(row))}>
              {props.columns.map((c) => (
                <td key={c.key} data-label={c.label} className={c.as}>{c.render(row)}</td>
              ))}
            </tr>
          ))}
          {data && data.rows.length === 0 ? (
            <tr>
              <td colSpan={props.columns.length} className="muted">
                {q || Object.values(filters).some(Boolean) ? 'Nothing matches the search.' : `No ${props.noun[1]} yet.`}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      </div>
      {pages > 1 ? (
        <div className="row pager">
          <button className="secondary" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span className="small muted">
            Page {page} of {pages}
          </span>
          <button className="secondary" type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      ) : null}
    </section>
  );
}

// ---------- forms ----------

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <fieldset className="section">
      <legend>
        {title}
        {aside ? <span className="section-aside">{aside}</span> : null}
      </legend>
      {children}
    </fieldset>
  );
}

export function FormField({ label, required, error, hint, children, wide }: { label: string; required?: boolean; error?: string | null; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`field${error ? ' has-error' : ''}${wide ? ' wide' : ''}`}>
      <label>
        <span className="field-label">
          {label}
          {required ? (
            <span className="required" aria-label="required">
              {' '}
              *
            </span>
          ) : null}
        </span>
        {children}
      </label>
      {error ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </div>
  );
}

/** A row of fields side by side. */
export function Fields({ children }: { children: ReactNode }) {
  return <div className="fields">{children}</div>;
}

// ---------- tabs ----------

export function Tabs({ tabs, initial }: { tabs: { key: string; label: string; content: ReactNode }[]; initial?: string }) {
  const [active, setActive] = useState(initial ?? tabs[0]?.key);
  const current = tabs.find((t) => t.key === active) ?? tabs[0];
  return (
    <div className="tabs">
      <div className="tab-bar" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === current?.key} className={t.key === current?.key ? 'active' : ''} onClick={() => setActive(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">{current?.content}</div>
    </div>
  );
}

// ---------- an action that needs a reason ----------

export function ReasonAction({
  label,
  confirmLabel,
  placeholder,
  kind = 'secondary',
  onConfirm,
}: {
  label: string;
  confirmLabel?: string;
  placeholder: string;
  kind?: 'secondary' | 'danger' | 'primary';
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const close = () => (setOpen(false), setReason(''), setProblem(null));
  // shadcn/ui Popover (Radix): opens beside its button, keeps focus inside, closes with Escape or a click outside.
  return (
    <Popover open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <PopoverTrigger asChild>
        {/* While the box is open its own button carries the name; the trigger steps out of the accessibility tree so the page never offers two buttons of one name. */}
        <button type="button" className={kind} aria-hidden={open || undefined} tabIndex={open ? -1 : undefined}>
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="reason-box"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          input.current?.focus();
        }}
      >
        <input ref={input} type="text" className="w-full" aria-label={`Reason: ${label}`} placeholder={placeholder} value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={kind}
            disabled={!reason.trim() || busy}
            onClick={async () => {
              setBusy(true);
              setProblem(null);
              try {
                await onConfirm(reason.trim());
                close();
              } catch (err) {
                setProblem(problemText(err));
                setChanged(changedSinceOpened(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            {confirmLabel ?? label}
          </button>
          <button type="button" className="link-button" onClick={close}>
            Cancel
          </button>
        </div>
        {problem ? <ProblemNote text={problem} changed={changed} /> : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Every approval sends the version that was on screen; a record changed since is refused (013). Then the
 * person is offered the latest version to review again, instead of pressing Approve on the old one.
 */
export function changedSinceOpened(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'changed_since_opened';
}

export function ProblemNote({ text, changed }: { text: string; changed: boolean }) {
  return (
    <span className="field-error">
      {text}
      {changed ? (
        <>
          {' '}
          <button type="button" className="link-button" onClick={() => window.location.reload()}>
            Show the latest
          </button>
        </>
      ) : null}
    </span>
  );
}

/** What went wrong, in the server's own words: the per-field messages when a form was refused. */
export function problemText(err: unknown): string {
  return err instanceof ApiError && Object.keys(err.fields).length ? Object.values(err.fields).join(' ') : message(err);
}

// ---------- history from the activity log ----------

// The server words every entry (owner, 24 Oct 2026): people by name, parties
// and plants by code and name, India time, no internal ids.
interface HistoryEntry {
  id: number;
  at: string;
  userName: string | null;
  tableName: string;
  action: string;
  recordLabel: string;
  changes: Record<string, { old?: string; new?: string }>;
  reason: string | null;
}

const ACTION_WORDS: Record<string, string> = { insert: 'added', update: 'changed', delete: 'removed', view: 'opened' };

/** "23 Oct 2026, 23:49", India time. */
export function when(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

export function Changes({ action, changes }: { action: string; changes: Record<string, { old?: string; new?: string }> }) {
  return (
    <>
      {Object.entries(changes).map(([field, v]) => (
        <div key={field}>
          <strong>{field}</strong>: {action === 'update' ? `${v.old ?? '—'} → ${v.new ?? '—'}` : (v.new ?? v.old ?? '—')}
        </div>
      ))}
    </>
  );
}

export function History({ endpoint }: { endpoint: string }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api<{ entries: HistoryEntry[] }>('GET', endpoint)
      .then((r) => setEntries(r.entries))
      .catch((err) => setProblem(message(err)));
  }, [endpoint]);
  if (problem) return <Problem message={problem} />;
  if (!entries) return <p className="muted">Loading…</p>;
  return (
    <table className="history">
      <thead>
        <tr>
          <th>When</th>
          <th>Who</th>
          <th>What</th>
          <th>Change</th>
          <th>Reason</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td className="small line">{when(e.at)}</td>
            <td>{e.userName ?? <span className="muted">system</span>}</td>
            <td>
              {e.recordLabel}
              <div className="small muted">{ACTION_WORDS[e.action] ?? e.action}</div>
            </td>
            <td className="small">
              <Changes action={e.action} changes={e.changes} />
            </td>
            <td className="small">{e.reason ?? ''}</td>
          </tr>
        ))}
        {entries.length === 0 ? (
          <tr>
            <td colSpan={5} className="muted">
              No history yet.
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}

// ---------- GSTIN (the server checks again) ----------

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinLooksRight(g: string): boolean {
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z][0-9A-Z][0-9A-Z]$/.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = GSTIN_CHARS.indexOf(g[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === g[14];
}

export interface State {
  code: string;
  name: string;
}

export function useStates(): State[] {
  const [states, setStates] = useState<State[]>([]);
  useEffect(() => {
    api<{ states: State[] }>('GET', '/parties/states')
      .then((r) => setStates(r.states))
      .catch(() => setStates([]));
  }, []);
  return states;
}

/** "₹3,00,000" or "₹3,00,000.10" from the exact decimal text the server sends; never through a float. */
export function rupees(n: string | number | null | undefined): string {
  if (n === null || n === undefined || n === '') return '—';
  const text = decimalText(String(n), RUPEE_PLACES);
  if (text === null || text === 'bad') return String(n);
  const [whole, paise] = text.split('.') as [string, string];
  return `₹${groupIndian(whole)}${paise === '00' ? '' : `.${paise}`}`;
}

export const PIN = /^[1-9][0-9]{5}$/;
export const MOBILE = /^(\+?91[\s-]?|0)?[6-9][0-9]{4}[\s-]?[0-9]{5}$/;
export const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ---------- a button that runs a request and says if it failed ----------

export function ActButton({ label, kind = 'secondary', run }: { label: string; kind?: 'primary' | 'secondary' | 'danger' | 'link-button'; run: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  return (
    <span className="act">
      <button
        type="button"
        className={kind}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setProblem(null);
          try {
            await run();
          } catch (err) {
            setProblem(message(err));
            setChanged(changedSinceOpened(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        {label}
      </button>
      {problem ? <ProblemNote text={problem} changed={changed} /> : null}
    </span>
  );
}
