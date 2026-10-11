import { useEffect, useState } from 'react';
import { fetchHealth, type HealthResult } from './health';

export function App() {
  const [result, setResult] = useState<HealthResult | null>(null);

  useEffect(() => {
    void fetchHealth().then(setResult);
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', margin: '2rem' }}>
      <h1>SUMAN ERP — foundation</h1>
      <p>Phase 1, step 1.1. Nothing is live yet.</p>
      <h2>Server check</h2>
      {result === null ? <p>Checking…</p> : <HealthView result={result} />}
    </main>
  );
}

function HealthView({ result }: { result: HealthResult }) {
  if (result.kind === 'no-answer') {
    return <p>Server: not reachable ({result.reason})</p>;
  }
  return (
    <ul>
      <li>Server: {result.health.status}</li>
      <li>Database: {result.health.database}</li>
    </ul>
  );
}
