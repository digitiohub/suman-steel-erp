// The Dashboard (Step 2d: the prototype's look). It shows only what the ERP already has: the counts come from the
// same lists the menu opens (the server checks each permission and answers with the list's total), and the
// status lines from the server's health check and the login. No new figure is worked out here.

import { useEffect, useState } from 'react';
import type { Me } from '../api';
import { navigate } from '../router';
import { COUNTS, mayCount, useCounts } from '../shell/counts';
import { AlertPanel, Card, KpiTile, StatusPanel, SummaryBanner, type NumberTone } from '../ui';

/** The Dashboard's cards: which shared count (shell/counts.ts), and its colours here. */
const CARDS: { key: string; tone: NumberTone; kpi: 'red' | 'navy' | 'green' | 'gold' }[] = [
  { key: 'po-pending', tone: 'red', kpi: 'red' },
  { key: 'po-draft', tone: 'orange', kpi: 'gold' },
  { key: 'pr-to-order', tone: 'lavender', kpi: 'navy' },
  { key: 'customers', tone: 'white', kpi: 'navy' },
  { key: 'vendors', tone: 'white', kpi: 'navy' },
  // O08: pieces received without the MTC their order (or opening row) requires.
  { key: 'mtc-pending', tone: 'orange', kpi: 'gold' },
  // Q09, N07, Q10 (3b2): held stock, samples and rejected bars shown apart from Main stock; bars still to check.
  { key: 'qc-waiting', tone: 'orange', kpi: 'gold' },
  { key: 'qc-hold', tone: 'red', kpi: 'red' },
  { key: 'qc-samples', tone: 'lavender', kpi: 'navy' },
  { key: 'qc-rejected', tone: 'red', kpi: 'red' },
  // P13: products below their reorder level.
  { key: 'proposals', tone: 'lavender', kpi: 'navy' },
  { key: 'products', tone: 'green', kpi: 'green' },
];

const TODAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' });

export function DashboardScreen({ me }: { me: Me }) {
  // Only the counts of lists this person may read; each opens its list with the same filter it counted (Codex review).
  const counts = CARDS.filter((c) => mayCount(me, c.key)).map((c) => ({ ...c, ...COUNTS[c.key]! }));
  const totals = useCounts(me, counts.map((c) => c.key));
  const [health, setHealth] = useState<'checking' | 'ok' | 'no-db' | 'no-server'>('checking');

  useEffect(() => {
    let live = true;
    fetch('/health')
      .then((r) => r.json())
      .then((h: { database: string }) => live && setHealth(h.database === 'reachable' ? 'ok' : 'no-db'))
      .catch(() => live && setHealth('no-server'));
    return () => {
      live = false;
    };
    // The counts depend only on who is logged in.
  }, [me.user.id]);

  const shown = (k: string) => (totals[k] === undefined ? '…' : totals[k] === null ? '—' : String(totals[k]));

  return (
    <>
      {health === 'no-db' || health === 'no-server' ? (
        <AlertPanel title={health === 'no-db' ? 'The database cannot be reached' : 'The server cannot be reached'}>
          <p>Nothing can be saved until it is back. Try again in a minute; if it stays, tell the person who looks after the ERP.</p>
        </AlertPanel>
      ) : null}

      <StatusPanel
        title={`Welcome, ${me.user.fullName}`}
        aside={`${TODAY.format(new Date())} · your day at a glance`}
        rows={[
          { tone: health === 'ok' ? 'green' : health === 'checking' ? 'yellow' : 'red', text: health === 'ok' ? 'Server and database are working' : health === 'checking' ? 'Checking the server…' : 'Server or database not reachable' },
          { tone: 'green', text: 'You are logged in with 2-step verification.' },
          ...(counts.some((c) => c.key === 'po-pending') ? [{ tone: (totals['po-pending'] ? 'red' : 'green') as 'red' | 'green', text: `${shown('po-pending')} purchase order(s) waiting for the Owner’s approval` }] : []),
          ...(counts.some((c) => c.key === 'pr-to-order') ? [{ tone: (totals['pr-to-order'] ? 'yellow' : 'green') as 'yellow' | 'green', text: `${shown('pr-to-order')} requisition(s) still to order (submitted or partly ordered)` }] : []),
        ]}
      />

      {counts.length ? (
        <>
          <SummaryBanner label="Main counts" items={counts.map((c) => ({ label: c.label, value: shown(c.key), tone: c.tone }))} note="Each count is the total of its list, with the filter shown on its tile below." />
          <div className="kpi-grid">
            {counts.map((c) => (
              <KpiTile key={c.key} label={c.label} value={shown(c.key)} note={c.note} tone={c.kpi} onOpen={() => navigate(c.open)} />
            ))}
          </div>
        </>
      ) : (
        <Card title="Nothing to count yet" icon="dashboard">
          <p className="muted">Your role opens no list with counts. The menu on the left shows what you may use.</p>
        </Card>
      )}
    </>
  );
}
