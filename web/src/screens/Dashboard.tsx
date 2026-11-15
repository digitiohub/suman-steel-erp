// The Dashboard (Step 2d: the prototype's look). It shows only what the ERP already has: the counts come from the
// same lists the menu opens (the server checks each permission and answers with the list's total), and the
// status lines from the server's health check and the login. No new figure is worked out here.

import { useEffect, useState } from 'react';
import { api, type Me } from '../api';
import { navigate } from '../router';
import { permissions } from '../shell/menu';
import { AlertPanel, Card, KpiTile, StatusPanel, SummaryBanner, type NumberTone } from '../ui';

interface Count {
  key: string;
  label: string;
  /** The list it counts: "/purchase-orders". */
  list: string;
  /** The list's own filter, as its boxes offer it: "approval=pending". The tile counts with it AND opens the list
   *  with it, so the list shows exactly the rows counted (Codex review); the person can clear it there. */
  filter: string;
  note: string;
  tone: NumberTone;
  kpi: 'red' | 'navy' | 'green' | 'gold';
}

const TODAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' });

export function DashboardScreen({ me }: { me: Me }) {
  const { can, canReadRequisitions, canReadOrders } = permissions(me);
  const counts: Count[] = [
    ...(canReadOrders
      ? [
          { key: 'po-pending', label: 'Orders waiting for the Owner', list: '/purchase-orders', filter: 'approval=pending', note: 'Purchase orders · Approval: waiting for the Owner', tone: 'red' as const, kpi: 'red' as const },
          { key: 'po-draft', label: 'Draft purchase orders', list: '/purchase-orders', filter: 'status=draft', note: 'Purchase orders · Status: draft', tone: 'orange' as const, kpi: 'gold' as const },
        ]
      : []),
    ...(canReadRequisitions
      ? [{ key: 'pr-to-order', label: 'Requisitions to order', list: '/requisitions', filter: 'status=to_order', note: 'Requisitions · Status: still to order (submitted or partly ordered)', tone: 'lavender' as const, kpi: 'navy' as const }]
      : []),
    ...(can('customer.view') ? [{ key: 'customers', label: 'Active customers', list: '/customers', filter: 'status=active', note: 'Customers · Status: active', tone: 'white' as const, kpi: 'navy' as const }] : []),
    ...(can('vendor.view') ? [{ key: 'vendors', label: 'Active vendors', list: '/vendors', filter: 'status=active', note: 'Vendors (with transporters) · Status: active', tone: 'white' as const, kpi: 'navy' as const }] : []),
    // O08: pieces received without the MTC their order (or opening row) requires.
    ...(can('stock.view') ? [{ key: 'mtc-pending', label: 'Pieces with MTC pending', list: '/stock', filter: 'status=mtc_pending', note: 'Stock · Status: MTC pending', tone: 'orange' as const, kpi: 'gold' as const }] : []),
    ...(can('product.view') ? [{ key: 'products', label: 'Active products', list: '/products', filter: 'status=active', note: 'Products · Status: active', tone: 'green' as const, kpi: 'green' as const }] : []),
  ];

  const [totals, setTotals] = useState<Record<string, number | null>>({});
  const [health, setHealth] = useState<'checking' | 'ok' | 'no-db' | 'no-server'>('checking');

  useEffect(() => {
    let live = true;
    fetch('/health')
      .then((r) => r.json())
      .then((h: { database: string }) => live && setHealth(h.database === 'reachable' ? 'ok' : 'no-db'))
      .catch(() => live && setHealth('no-server'));
    for (const c of counts) {
      api<{ total: number }>('GET', `${c.list}?${c.filter}&pageSize=5`)
        .then((r) => live && setTotals((t) => ({ ...t, [c.key]: r.total })))
        .catch(() => live && setTotals((t) => ({ ...t, [c.key]: null })));
    }
    return () => {
      live = false;
    };
    // The counts depend only on who is logged in.
  }, [me.user.id]);

  const shown = (k: string) => (k in totals ? (totals[k] === null ? '—' : String(totals[k])) : '…');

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
              <KpiTile key={c.key} label={c.label} value={shown(c.key)} note={c.note} tone={c.kpi} onOpen={() => navigate(`${c.list}?${c.filter}`)} />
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
