// What is waiting, counted ONE way for the Dashboard, the Home page's chips and its tile badges (Step 2h).
// Each count is the total of a list the person can open, with the same filter that list offers: the number on a
// chip, tile or Dashboard card is always the number of rows that list shows when opened from it. The server checks
// the permission on every count; a person is only asked for counts of lists they may read.

import { useEffect, useState } from 'react';
import { api, type Me } from '../api';
import { permissions } from './menu';

export interface ListCount {
  key: string;
  /** "Orders waiting for the Owner" */
  label: string;
  /** The page it opens: "/purchase-orders?approval=pending". The count comes from the same list and filter. */
  open: string;
  /** Where the number comes from. */
  source: { kind: 'list'; list: string; filter: string } | { kind: 'approvals' } | { kind: 'alerts' };
  note: string;
}

const list = (key: string, label: string, path: string, filter: string, note: string): ListCount => ({
  key,
  label,
  open: `${path}?${filter}`,
  source: { kind: 'list', list: path, filter },
  note,
});

/** Every count the ERP shows today, by key. */
export const COUNTS: Record<string, ListCount> = {
  approvals: { key: 'approvals', label: 'Approvals waiting', open: '/approvals', source: { kind: 'approvals' }, note: 'Approvals · everything waiting for you' },
  alerts: { key: 'alerts', label: 'Alerts not yet seen', open: '/alerts', source: { kind: 'alerts' }, note: 'Alerts · not yet marked seen' },
  'po-pending': list('po-pending', 'Orders waiting for the Owner', '/purchase-orders', 'approval=pending', 'Purchase orders · Approval: waiting for the Owner'),
  'po-draft': list('po-draft', 'Draft purchase orders', '/purchase-orders', 'status=draft', 'Purchase orders · Status: draft'),
  'grn-waiting': list('grn-waiting', 'GRNs waiting for approval', '/grns', 'status=waiting', 'Goods receipts · Status: waiting for approval'),
  'rate-pending': list('rate-pending', 'Stock with rate pending', '/stock', 'status=rate_pending', 'Stock · Status: rate pending'),
  'mtc-pending': list('mtc-pending', 'Pieces with MTC pending', '/stock', 'status=mtc_pending', 'Stock · Status: MTC pending'),
  'pr-to-order': list('pr-to-order', 'Requisitions to order', '/requisitions', 'status=to_order', 'Requisitions · Status: still to order (submitted or partly ordered)'),
  customers: list('customers', 'Active customers', '/customers', 'status=active', 'Customers · Status: active'),
  vendors: list('vendors', 'Active vendors', '/vendors', 'status=active', 'Vendors (with transporters) · Status: active'),
  products: list('products', 'Active products', '/products', 'status=active', 'Products · Status: active'),
};

/** The counts this person may read: only lists their role opens (the server refuses the rest anyway). */
export function mayCount(me: Me, key: string): boolean {
  const { can, canReadRequisitions, canReadOrders, canApprove, canReadGrns } = permissions(me);
  switch (key) {
    case 'approvals':
      return canApprove;
    case 'alerts':
      return can('alerts.view');
    case 'po-pending':
    case 'po-draft':
      return canReadOrders;
    case 'grn-waiting':
      return canReadGrns;
    case 'rate-pending':
    case 'mtc-pending':
      return can('stock.view');
    case 'pr-to-order':
      return canReadRequisitions;
    case 'customers':
      return can('customer.view');
    case 'vendors':
      return can('vendor.view');
    case 'products':
      return can('product.view');
    default:
      return false;
  }
}

/** Reads one count. Approvals: every item the Approvals page lists for this person (its four sections). */
export async function readCount(me: Me, c: ListCount): Promise<number> {
  if (c.source.kind === 'list') return (await api<{ total: number }>('GET', `${c.source.list}?${c.source.filter}&pageSize=5`)).total;
  if (c.source.kind === 'alerts') return (await api<{ alerts: unknown[] }>('GET', '/alerts')).alerts.length;
  const a = await api<{ customerRequests?: unknown[]; vendorRequests?: unknown[]; bankAccounts?: unknown[] }>('GET', '/approvals');
  let n = (a.customerRequests?.length ?? 0) + (a.vendorRequests?.length ?? 0) + (a.bankAccounts?.length ?? 0);
  if (permissions(me).can('grade.manage')) n += (await api<{ equivalents: unknown[] }>('GET', '/grade-equivalents/waiting')).equivalents.length;
  return n;
}

/** The numbers for these keys (only those this person may read). undefined = still loading, null = could not be read. */
export function useCounts(me: Me, keys: string[]): Record<string, number | null | undefined> {
  const [totals, setTotals] = useState<Record<string, number | null | undefined>>({});
  const wanted = keys.filter((k) => COUNTS[k] && mayCount(me, k)).join(',');
  useEffect(() => {
    let live = true;
    setTotals({});
    for (const k of wanted ? wanted.split(',') : []) {
      readCount(me, COUNTS[k]!)
        .then((n) => live && setTotals((t) => ({ ...t, [k]: n })))
        .catch(() => live && setTotals((t) => ({ ...t, [k]: null })));
    }
    return () => {
      live = false;
    };
    // The counts depend only on who is logged in and which counts are shown.
  }, [me.user.id, wanted]);
  return totals;
}
