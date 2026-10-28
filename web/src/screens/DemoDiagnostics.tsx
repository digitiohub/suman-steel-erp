import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { Card, Centred, Problem } from '../ui';

interface Diagnostics {
  erpEnv: string;
  appUrl: string;
  allowed: string[];
  ok: boolean;
  reason: string;
  seen: { origin: string | null; refererOrigin: string | null; secFetchSite: string | null; host: string | null; forwardedHost: string | null; forwardedProto: string | null };
}

/**
 * DEMO preview only (/demo/diagnostics, no login): what the server receives from this page when it
 * saves something, and whether it accepts it. The owner sends a screenshot when a save is refused.
 * Nothing secret is shown: no cookie, token or key.
 */
export function DemoDiagnosticsScreen() {
  const [result, setResult] = useState<Diagnostics | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    // A POST, like every save, so the browser sends exactly what it sends when saving a password.
    api<Diagnostics>('POST', '/demo/diagnostics', {})
      .then(setResult)
      .catch((err) => setProblem(err instanceof ApiError && err.status === 404 ? 'This page exists only on the DEMO preview.' : err instanceof ApiError ? err.message : 'Something went wrong.'));
  }, []);

  const rows: [string, string | null][] = result
    ? [
        ['This page’s address (in the browser)', window.location.origin],
        ['Origin (as the server received it)', result.seen.origin],
        ['Referer, its address part', result.seen.refererOrigin],
        ['Sec-Fetch-Site', result.seen.secFetchSite],
        ['Host', result.seen.host],
        ['X-Forwarded-Host', result.seen.forwardedHost],
        ['X-Forwarded-Proto', result.seen.forwardedProto],
        ['Addresses this preview accepts', result.allowed.join(', ')],
        ['Address in set-up links', result.appUrl],
        ['Server kind (ERP_ENV)', result.erpEnv],
      ]
    : [];

  return (
    <Centred>
      <Card title="DEMO preview — connection check" wide>
        <Problem message={problem} />
        {result ? (
          <>
            <p className={result.ok ? 'notice' : 'notice-warn'} role="status">
              <strong>{result.ok ? 'Saving from this page is accepted.' : 'Saving from this page is refused.'}</strong> Why: {result.reason}.
            </p>
            <table className="results" aria-label="What the server receives">
              <tbody>
                {rows.map(([label, value]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>
                      <code>{value ?? '(none)'}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted">Take a screenshot of this page and send it to the developer. It shows no password, code or key.</p>
          </>
        ) : problem ? null : (
          <p className="muted">Checking…</p>
        )}
      </Card>
    </Centred>
  );
}
