// Numbering (Owner only): every number series with its next number, the
// go-live starting number (set once, then locked), and the financial years.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { Card, Notice, Problem } from '../ui';

interface Series {
  key: string;
  name: string;
  prefixPattern: string;
  restartsYearly: boolean;
  padding: number;
  maxLength: number | null;
  documentTypes: string[];
  startNumber: number | null;
  startLocked: boolean;
  lastNumber: number;
  nextNumber: string;
  issued: number;
}

interface Year {
  label: string;
  starts_on: string;
  ends_on: string;
  status: 'open' | 'closed';
  closed_by_name: string | null;
  closed_at: string | null;
  reopened_by_name: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
}

export function NumberingScreen() {
  const [data, setData] = useState<{ series: Series[]; years: Year[]; currentYear: string } | null>(null);
  const [starts, setStarts] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await api('GET', '/numbering'));
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function run(action: () => Promise<unknown>, done: string) {
    setProblem(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await reload();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  if (!data) return <Problem message={problem ?? 'Loading…'} />;

  return (
    <>
      <Problem message={problem} />
      {notice ? <Notice>{notice}</Notice> : null}
      <Card title="Number series" wide>
        <p className="small muted">
          A number is taken only when a document is posted, so numbers are never duplicated or skipped. A cancelled document keeps its number. Year-wise
          series restart on 1 April; continuing series never restart. Every change here goes to the activity log.
        </p>
        <table>
          <thead>
            <tr>
              <th>Series</th>
              <th>For</th>
              <th>Restarts</th>
              <th>Next number</th>
              <th>Issued so far</th>
              <th>Go-live start</th>
            </tr>
          </thead>
          <tbody>
            {data.series.map((s) => (
              <tr key={s.key}>
                <td>{s.name}</td>
                <td className="small muted">{s.documentTypes.map((d) => d.replace(/_/g, ' ')).join(', ')}</td>
                <td className="small">{s.restartsYearly ? 'Every 1 April' : 'Never (continues)'}</td>
                <td>
                  <code>{s.nextNumber}</code>
                </td>
                <td>{s.issued}</td>
                <td>
                  {s.restartsYearly ? (
                    <span className="muted small">—</span>
                  ) : s.startLocked ? (
                    <span className="small">
                      Last number before the ERP: <strong>{s.startNumber}</strong> <span className="tag">locked</span>
                    </span>
                  ) : (
                    <span className="row">
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="last number used"
                        aria-label={`Last number used for ${s.name}`}
                        value={starts[s.key] ?? ''}
                        onChange={(e) => setStarts({ ...starts, [s.key]: e.target.value })}
                        style={{ width: 150 }}
                      />
                      <button
                        className="primary"
                        type="button"
                        disabled={!/^\d+$/.test(starts[s.key] ?? '')}
                        onClick={() => run(() => api('PUT', `/numbering/${s.key}/start`, { lastUsed: Number(starts[s.key]) }), `${s.name}: numbering continues from ${Number(starts[s.key]) + 1}. This is now locked.`)}
                      >
                        Set once
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title="Financial years" wide>
        <p className="small muted">
          Years run 1 April – 31 March. A document's year comes from its date; a year is created when its first document is posted. Only an Owner closes
          a year, after which nothing can be posted in it. Reopening needs a reason and alerts every Owner. The current year is <strong>{data.currentYear}</strong>.
        </p>
        <table>
          <thead>
            <tr>
              <th>Year</th>
              <th>From</th>
              <th>To</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.years.map((y) => (
              <tr key={y.label}>
                <td>{y.label}</td>
                <td>{y.starts_on}</td>
                <td>{y.ends_on}</td>
                <td>
                  {y.status === 'open' ? (
                    <span className="small">
                      <span className="tag">Open</span>
                      {y.reopened_by_name ? ` reopened by ${y.reopened_by_name}: ${y.reopen_reason ?? ''}` : ''}
                    </span>
                  ) : (
                    <span className="tag off">Closed{y.closed_by_name ? ` by ${y.closed_by_name}` : ''}</span>
                  )}
                </td>
                <td>
                  {y.status === 'open' ? (
                    <button className="danger" type="button" onClick={() => run(() => api('POST', `/financial-years/${y.label}/status`, { status: 'closed' }), `Year ${y.label} closed.`)}>
                      Close year
                    </button>
                  ) : (
                    <span className="row">
                      <input
                        type="text"
                        placeholder="reason for reopening"
                        aria-label={`Reason for reopening ${y.label}`}
                        value={reasons[y.label] ?? ''}
                        onChange={(e) => setReasons({ ...reasons, [y.label]: e.target.value })}
                        style={{ width: 220 }}
                      />
                      <button
                        className="secondary"
                        type="button"
                        disabled={!(reasons[y.label] ?? '').trim()}
                        onClick={() => run(() => api('POST', `/financial-years/${y.label}/status`, { status: 'open', reason: (reasons[y.label] ?? '').trim() }), `Year ${y.label} reopened. Every Owner has been alerted.`)}
                      >
                        Reopen
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
