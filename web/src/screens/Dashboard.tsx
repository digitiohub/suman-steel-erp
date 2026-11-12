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
  /** The list it comes from, with the same filter the list screen offers. */
  endpoint: string;
  open: string;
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
          { key: 'po-pending', label: 'Orders waiting for the Owner', endpoint: '/purchase-orders?approval=pending', open: '/purchase-orders', note: 'Purchase orders · Approval: waiting for the Owner', tone: 'red' as const, kpi: 'red' as const },
          { key: 'po-draft', label: 'Draft purchase orders', endpoint: '/purchase-orders?status=draft', open: '/purchase-orders', note: 'Purchase orders · Status: draft', tone: 'orange' as const, kpi: 'gold' as const },
        ]
      : []),
    ...(canReadRequisitions
      ? [{ key: 'pr-submitted', label: 'Requisitions to order', endpoint: '/requisitions?status=submitted', open: '/requisitions', note: 'Requisitions · Status: submitted', tone: 'lavender' as const, kpi: 'navy' as const }]
      : []),
    ...(can('customer.view') ? [{ key: 'customers', label: 'Active customers', endpoint: '/customers?status=active', open: '/customers', note: 'Customers · Status: active', tone: 'white' as const, kpi: 'navy' as const }] : []),
    ...(can('vendor.view') ? [{ key: 'vendors', label: 'Active vendors', endpoint: '/vendors?status=active', open: '/vendors', note: 'Vendors (with transporters) · Status: active', tone: 'white' as const, kpi: 'navy' as const }] : []),
    ...(can('product.view') ? [{ key: 'products', label: 'Active products', endpoint: '/products?status=active', open: '/products', note: 'Products · Status: active', tone: 'green' as const, kpi: 'green' as const }] : []),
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
      api<{ total: number }>('GET', `${c.endpoint}&pageSize=5`)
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
          ...(counts.some((c) => c.key === 'pr-submitted') ? [{ tone: (totals['pr-submitted'] ? 'yellow' : 'green') as 'yellow' | 'green', text: `${shown('pr-submitted')} submitted requisition(s) still to be ordered` }] : []),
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
