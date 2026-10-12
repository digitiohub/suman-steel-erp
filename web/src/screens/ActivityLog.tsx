// Activity log (RP11): who changed what, when, from where, old → new.
// Search, newest first, paged, export to Excel and PDF.

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Card, Field, Problem } from '../ui';

interface Entry {
  id: number;
  at: string;
  user_name: string | null;
  ip: string | null;
  user_agent: string | null;
  table_name: string;
  record_id: string;
  action: string;
  changes: Record<string, { old?: unknown; new?: unknown }>;
  reason: string | null;
}

interface UserOption {
  id: number;
  fullName: string;
}

function when(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));
}

function show(v: unknown): string {
  if (v === undefined || v === null) return '—';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

export function ActivityLogScreen() {
  const [filter, setFilter] = useState({ from: '', to: '', userId: '', table: '', record: '', q: '' });
  const [applied, setApplied] = useState(filter);
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const [data, setData] = useState<{ entries: Entry[]; total: number } | null>(null);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [tables, setTables] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const query = useCallback(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(applied)) if (v) p.set(k, v);
    return p;
  }, [applied]);

  useEffect(() => {
    api<{ users: UserOption[] }>('GET', '/users').then((r) => setUsers(r.users)).catch(() => setUsers([]));
    api<{ tables: string[] }>('GET', '/activity-log/tables').then((r) => setTables(r.tables)).catch(() => setTables([]));
  }, []);

  useEffect(() => {
    const p = query();
    p.set('page', String(page));
    p.set('pageSize', String(pageSize));
    api<{ entries: Entry[]; total: number }>('GET', `/activity-log?${p}`)
      .then((r) => {
        setData(r);
        setProblem(null);
      })
      .catch((err) => setProblem(err instanceof ApiError ? err.message : 'Something went wrong.'));
  }, [query, page]);

  function search(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setApplied(filter);
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  return (
    <Card title="Activity log" wide>
      <p className="small muted">Every change to a record: who, when (India time), from which address and device, and each changed field's old and new value. Nobody can edit or delete this log.</p>
      <form onSubmit={search} className="row" style={{ alignItems: 'flex-end' }}>
        <Field label="From">
          <input type="date" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
        </Field>
        <Field label="To">
          <input type="date" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
        </Field>
        <Field label="User">
          <select value={filter.userId} onChange={(e) => setFilter({ ...filter, userId: e.target.value })}>
            <option value="">Anyone</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Table">
          <select value={filter.table} onChange={(e) => setFilter({ ...filter, table: e.target.value })}>
            <option value="">Any</option>
            {tables.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Record">
          <input type="text" value={filter.record} onChange={(e) => setFilter({ ...filter, record: e.target.value })} style={{ width: 110 }} />
        </Field>
        <Field label="Text">
          <input type="text" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} placeholder="in values or reason" />
        </Field>
        <div className="field">
          <button className="primary" type="submit">
            Search
          </button>
        </div>
      </form>
      <div className="row" style={{ marginBottom: '0.75rem' }}>
        <span className="small muted">{data ? `${data.total} entries` : ''}</span>
        <a className="small" href={`/activity-log/export.xlsx?${query()}`}>
          Export to Excel
        </a>
        <a className="small" href={`/activity-log/export.pdf?${query()}`}>
          Export to PDF
        </a>
      </div>
      <Problem message={problem} />
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>Where</th>
            <th>Record</th>
            <th>Change</th>
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          {data?.entries.map((e) => (
            <tr key={e.id}>
              <td className="small">{when(e.at)}</td>
              <td>{e.user_name ?? <span className="muted">system</span>}</td>
              <td className="small muted">
                {e.ip ?? ''}
                <br />
                {e.user_agent ? e.user_agent.slice(0, 40) : ''}
              </td>
              <td>
                {e.table_name} <span className="muted">{e.record_id}</span>
                <div className="small muted">{e.action}</div>
              </td>
              <td className="small">
                {Object.entries(e.changes).map(([field, v]) => (
                  <div key={field}>
                    <strong>{field}</strong>: {show(v.old)} → {show(v.new)}
                  </div>
                ))}
              </td>
              <td className="small">{e.reason ?? ''}</td>
            </tr>
          ))}
          {data && data.entries.length === 0 ? (
            <tr>
              <td colSpan={6} className="muted">
                Nothing matches.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: '0.75rem' }}>
        <button className="secondary" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Newer
        </button>
        <span className="small muted">
          Page {page} of {pages}
        </span>
        <button className="secondary" type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>
          Older
        </button>
      </div>
    </Card>
  );
}
