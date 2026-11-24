// Owner alerts: lock-outs, outside-office attempts, and later low margins and
// new products. Every Owner sees the same list.

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { navigate } from '../router';
import { Card, Problem } from '../ui';

interface Alert {
  id: number;
  kind: string;
  ref_table: string | null;
  ref_id: string | number | null;
  message: string;
  created_at: string;
  seen_at: string | null;
}

function when(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

export function AlertsScreen() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const r = await api<{ alerts: Alert[] }>('GET', showAll ? '/alerts?all=true' : '/alerts');
      setAlerts(r.alerts);
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }, [showAll]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function markSeen(id: number) {
    try {
      await api('PUT', `/alerts/${id}/seen`);
      await reload();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  return (
    <Card title="Alerts" wide>
      <p className="small muted">Things the Owners should know about: locked accounts, login attempts from outside the office, goods received with a weight difference (Q05), and later low margins and new products.</p>
      <Problem message={problem} />
      <label className="row small mb-3">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show alerts already seen
      </label>
      {alerts.length === 0 ? (
        <p className="muted">Nothing to show.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Alert</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {alerts.map((a) => (
              <tr key={a.id}>
                <td className="small">{when(a.created_at)}</td>
                <td>
                  {a.message}
                  {a.ref_table === 'grn' && a.ref_id ? (
                    <>
                      {' '}
                      <a href={`/grns/${a.ref_id}`} onClick={(e) => (e.preventDefault(), navigate(`/grns/${a.ref_id}`))}>
                        Open the GRN
                      </a>
                    </>
                  ) : null}
                  {a.ref_table === 'stock_piece' && a.ref_id ? (
                    <>
                      {' '}
                      <a href={`/qc/bars/${a.ref_id}`} onClick={(e) => (e.preventDefault(), navigate(`/qc/bars/${a.ref_id}`))}>
                        Open the bar
                      </a>
                    </>
                  ) : null}
                  {a.seen_at ? <span className="muted small"> — seen {when(a.seen_at)}</span> : null}
                </td>
                <td>
                  {a.seen_at ? null : (
                    <button className="secondary" type="button" onClick={() => markSeen(a.id)}>
                      Seen
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
