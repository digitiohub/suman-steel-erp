// The Dashboard (Step 2d: the prototype's look). It shows only what the ERP already has: the counts come from the
// same lists the menu opens (the server checks each permission and answers with the list's total), and the
// status lines from the server's health check and the login. No new figure is worked out here.

import { useEffect, useState } from 'react';
import type { Me } from '../api';
import { navigate } from '../router';
import { COUNTS, mayCount, useCounts } from '../shell/counts';
import { AlertPanel, Card, KpiTile, StatusPanel } from '../ui';

/** The Dashboard's cards in their groups: which shared count (shell/counts.ts), and its colour when it is above 0. */
const GROUPS: { title: string; cards: { key: string; kpi: 'red' | 'navy' | 'gold' }[] }[] = [
  {
    title: 'Sales and money',
    cards: [
      { key: 'so-draft', kpi: 'gold' },
      { key: 'cut-open', kpi: 'gold' },
      { key: 'ch-draft', kpi: 'gold' },
      { key: 'inv-submitted', kpi: 'red' },
      { key: 'inv-unpaid', kpi: 'navy' },
      { key: 'pay-draft', kpi: 'red' },
      { key: 'pay-approved', kpi: 'gold' },
    ],
  },
  {
    title: 'Purchase',
    cards: [
      { key: 'po-pending', kpi: 'red' },
      { key: 'po-draft', kpi: 'gold' },
      { key: 'pr-to-order', kpi: 'gold' },
      // P13: products below their reorder level.
      { key: 'proposals', kpi: 'gold' },
    ],
  },
  {
    title: 'Stock and quality',
    cards: [
      // Q09, N07, Q10 (3b2): held stock, samples and rejected bars shown apart from Main stock; bars still to check.
      { key: 'qc-waiting', kpi: 'gold' },
      { key: 'qc-hold', kpi: 'red' },
      { key: 'qc-rejected', kpi: 'red' },
      { key: 'qc-samples', kpi: 'navy' },
      // O08: pieces received without the MTC their order (or opening row) requires.
      { key: 'mtc-pending', kpi: 'gold' },
    ],
  },
  {
    title: 'Masters',
    cards: [
      { key: 'customers', kpi: 'navy' },
      { key: 'vendors', kpi: 'navy' },
      { key: 'products', kpi: 'navy' },
    ],
  },
];

const TODAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function DashboardScreen({ me }: { me: Me }) {
  // Only the counts of lists this person may read; each opens its list with the same filter it counted (Codex review).
  const groups = GROUPS.map((g) => ({ ...g, cards: g.cards.filter((c) => mayCount(me, c.key)).map((c) => ({ ...c, ...COUNTS[c.key]! })) })).filter((g) => g.cards.length);
  const counts = groups.flatMap((g) => g.cards);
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
        aside={TODAY.format(new Date())}
        rows={[
          { tone: health === 'ok' ? 'green' : health === 'checking' ? 'yellow' : 'red', text: health === 'ok' ? 'Server and database are working' : health === 'checking' ? 'Checking the server…' : 'Server or database not reachable' },
          { tone: 'green', text: me.twoStepLogin ? 'You are logged in with 2-step verification.' : 'You are logged in with your password; 2-step verification is off.' },
          ...(counts.some((c) => c.key === 'po-pending') ? [{ tone: (totals['po-pending'] ? 'red' : 'green') as 'red' | 'green', text: `Purchase orders waiting for the Owner’s approval: ${shown('po-pending')}` }] : []),
          ...(counts.some((c) => c.key === 'pr-to-order') ? [{ tone: (totals['pr-to-order'] ? 'yellow' : 'green') as 'yellow' | 'green', text: `Requisitions still to order: ${shown('pr-to-order')}` }] : []),
        ]}
      />

      {counts.length ? (
        <section aria-label="Main counts">
          {groups.map((g) => (
            <div key={g.title}>
              <h2 className="tile-group-title">{g.title}</h2>
              <div className="kpi-grid">
                {g.cards.map((c) => (
                  <KpiTile key={c.key} label={c.label} value={shown(c.key)} note={c.note} tone={totals[c.key] ? c.kpi : 'navy'} onOpen={() => navigate(c.open)} />
                ))}
              </div>
            </div>
          ))}
        </section>
      ) : (
        <Card title="Nothing to count yet" icon="dashboard">
          <p className="muted">Your role opens no list with counts. The menu on the left shows what you may use.</p>
        </Card>
      )}
    </>
  );
}
