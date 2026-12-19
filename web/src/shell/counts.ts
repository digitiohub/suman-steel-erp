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
  source: { kind: 'list'; list: string; filter: string } | { kind: 'approvals' } | { kind: 'alerts'; only?: string };
  note: string;
}

const list = (key: string, label: string, path: string, filter: string, note: string, apiPath = path): ListCount => ({
  key,
  label,
  open: filter ? `${path}?${filter}` : path,
  source: { kind: 'list', list: apiPath, filter },
  note,
});

/** Every count the ERP shows today, by key. */
export const COUNTS: Record<string, ListCount> = {
  approvals: { key: 'approvals', label: 'Approvals waiting for you', open: '/approvals', source: { kind: 'approvals' }, note: 'Approvals · waiting for your decision (not your own requests)' },
  alerts: { key: 'alerts', label: 'Alerts not yet seen', open: '/alerts', source: { kind: 'alerts' }, note: 'Alerts · not yet marked seen' },
  'low-margin': { key: 'low-margin', label: 'Low-margin quotations', open: '/alerts?kind=low_margin', source: { kind: 'alerts', only: 'low_margin' }, note: 'Alerts · quotations sent with a low margin, not yet seen (E12)' },
  'po-pending': list('po-pending', 'Orders waiting for the Owner', '/purchase-orders', 'approval=pending', 'Purchase orders · Approval: waiting for the Owner'),
  'po-draft': list('po-draft', 'Draft purchase orders', '/purchase-orders', 'status=draft', 'Purchase orders · Status: draft'),
  'grn-waiting': list('grn-waiting', 'GRNs waiting for approval', '/grns', 'status=waiting', 'Goods receipts · Status: waiting for approval'),
  'grn-draft': list('grn-draft', 'Draft GRNs', '/grns', 'status=draft', 'Goods receipts · Status: draft (to finish and submit)'),
  'rate-pending': list('rate-pending', 'Stock with rate pending', '/stock', 'status=rate_pending', 'Stock · Status: rate pending'),
  'mtc-pending': list('mtc-pending', 'Pieces with MTC pending', '/stock', 'status=mtc_pending', 'Stock · Status: MTC pending'),
  'pr-to-order': list('pr-to-order', 'Requisitions to order', '/requisitions', 'status=to_order', 'Requisitions · Status: still to order (submitted or partly ordered)'),
  'pr-draft': list('pr-draft', 'Draft requisitions', '/requisitions', 'status=draft', 'Requisitions · Status: draft (to submit)'),
  customers: list('customers', 'Active customers', '/customers', 'status=active', 'Customers · Status: active'),
  vendors: list('vendors', 'Active vendors', '/vendors', 'status=active', 'Vendors (with transporters) · Status: active'),
  products: list('products', 'Active products', '/products', 'status=active', 'Products · Status: active'),
  // Phase 3b2: the quality check, held stock, rejected bars, proposals and reversals — each the total of its list.
  'qc-waiting': list('qc-waiting', 'Bars waiting for QC', '/qc', 'status=waiting', 'Quality check · QC waiting', '/qc/bars'),
  'qc-hold': list('qc-hold', 'Bars on QC hold', '/qc', 'status=hold', 'Quality check · On QC hold (not sellable)', '/qc/bars'),
  'qc-rejected': list('qc-rejected', 'Rejected bars to return', '/qc', 'status=rejected', 'Quality check · Rejected — to return to the vendor', '/qc/bars'),
  'qc-samples': list('qc-samples', 'Samples', '/qc', 'status=sample', 'Quality check · Samples (not sellable)', '/qc/bars'),
  proposals: list('proposals', 'Proposed requisitions', '/requisitions/proposals', '', 'Products below their reorder level (P13)'),
  // Phase 4a1: the salesperson's calls due, and the enquiries nobody has quoted yet.
  'follow-ups': list('follow-ups', 'Follow-ups due today', '/follow-ups', '', 'My follow-ups · due today or late'),
  'rfq-waiting': list('rfq-waiting', 'RFQ replies waiting', '/rfqs', 'status=waiting', 'Vendor RFQ · Replies waiting'),
  'credit-asked': list('credit-asked', 'Orders waiting for credit', '/sales-orders', 'credit=asked', 'Sales orders · Waiting for credit approval (H01)'),
  'so-to-buy': list('so-to-buy', 'Orders to buy for', '/sales-orders', 'buy=yes', 'Sales orders · the chosen vendor has no purchase order yet'),
  silent: { ...list('silent', 'Quiet customers', '/follow-ups', '', 'My follow-ups · customers with nothing for longer than the set days', '/follow-ups/silent'), open: '/follow-ups?show=quiet' },
  'enquiry-new': list('enquiry-new', 'Enquiries to quote', '/enquiries', 'status=new', 'Enquiries · Status: new'),
  // Phases 4–5: what waits in sales, cutting, dispatch and money — each the total of its list.
  'so-draft': list('so-draft', 'Draft sales orders', '/sales-orders', 'status=draft', 'Sales orders · Status: draft (to confirm)'),
  'cut-open': list('cut-open', 'Cuts planned or on the floor', '/cutting', 'status=open', 'Cutting · Planned or released'),
  'ch-draft': list('ch-draft', 'Draft challans', '/challans', 'status=draft', 'Delivery challans · Status: draft (to post)'),
  'inv-draft': list('inv-draft', 'Invoices to check', '/invoices', 'status=draft', 'Sales invoices · Status: draft (to submit)'),
  'inv-submitted': list('inv-submitted', 'Invoices waiting for approval', '/invoices', 'status=submitted', 'Sales invoices · Waiting for approval'),
  'inv-unpaid': list('inv-unpaid', 'Invoices not yet paid', '/invoices', 'status=unpaid', 'Sales invoices · Posted, not paid'),
  'pay-draft': list('pay-draft', 'Payments waiting for the Owner', '/payments', 'status=draft', 'Vendor payments · Draft (to approve)'),
  'pay-approved': list('pay-approved', 'Approved payments to pay', '/payments', 'status=approved', 'Vendor payments · Approved — to pay'),
  'grn-reversal': list('grn-reversal', 'GRN reversals to decide', '/grns', 'reversal=requested', 'Goods receipts · Reversal asked — waiting for an Owner'),
};

/** The counts this person may read: only lists their role opens (the server refuses the rest anyway). */
export function mayCount(me: Me, key: string): boolean {
  const { can, canReadRequisitions, canReadOrders, canApprove, canReadGrns, canReadSales, canReadSalesOrders } = permissions(me);
  switch (key) {
    case 'follow-ups':
    case 'silent':
    case 'enquiry-new':
      return canReadSales;
    case 'credit-asked':
    case 'so-to-buy':
      return canReadSalesOrders;
    case 'rfq-waiting':
      return can('sales.rfq.create');
    case 'approvals':
      return canApprove;
    case 'alerts':
    case 'low-margin':
      return can('alerts.view');
    case 'po-pending':
    case 'po-draft':
      return canReadOrders;
    case 'grn-waiting':
    case 'grn-draft':
      return canReadGrns;
    case 'rate-pending':
    case 'mtc-pending':
      return can('stock.view');
    case 'pr-to-order':
    case 'pr-draft':
      return canReadRequisitions;
    case 'customers':
      return can('customer.view');
    case 'vendors':
      return can('vendor.view');
    case 'products':
      return can('product.view');
    case 'qc-waiting':
    case 'qc-hold':
    case 'qc-rejected':
    case 'qc-samples':
      return can('stock.view');
    case 'proposals':
      return canReadRequisitions;
    case 'grn-reversal':
      return canReadGrns;
    case 'so-draft':
      return can('sales.order.create') || can('report.view');
    case 'cut-open':
      return can('stock.cut') || can('stock.view') || can('sales.order.create');
    case 'ch-draft':
      return can('sales.delivery.create') || can('sales.invoice.create') || can('sales.order.create') || can('report.view');
    case 'inv-draft':
    case 'inv-submitted':
    case 'inv-unpaid':
      return can('sales.invoice.create') || can('sales.invoice.correct.approve') || can('sales.invoice.cancel') || can('money.receipt.create') || can('report.view');
    case 'pay-draft':
    case 'pay-approved':
      return can('money.payment.create') || can('money.payment.approve') || can('purchase.bill.approve');
    default:
      return false;
  }
}

/**
 * Reads one count. Approvals: what the Approvals page offers this person to decide — its four sections, without the
 * person's own requests (the page says "someone else approves it" for those, Step 2h badge rule).
 */
export async function readCount(me: Me, c: ListCount): Promise<number> {
  if (c.source.kind === 'list') return (await api<{ total: number }>('GET', `${c.source.list}?${c.source.filter ? `${c.source.filter}&` : ''}pageSize=5`)).total;
  if (c.source.kind === 'alerts') {
    const only = c.source.only;
    return (await api<{ alerts: { kind: string }[] }>('GET', '/alerts')).alerts.filter((a) => !only || a.kind === only).length;
  }
  type Item = { requestedById?: number };
  const a = await api<{ me: number; customerRequests?: Item[]; vendorRequests?: Item[]; bankAccounts?: Item[] }>('GET', '/approvals');
  const others = (rows: Item[] = []) => rows.filter((r) => r.requestedById !== a.me).length;
  let n = others(a.customerRequests) + others(a.vendorRequests) + others(a.bankAccounts);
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

/**
 * Phase 3b2 — "waiting for you" (owner, 16 Nov 2026, applied to the new chips): a chip shows only to someone whose
 * job it is to act on that list. Bars waiting for QC: who marks QC (Stores, Owners). Bars on hold and samples: who
 * releases them (Stores, Owners). Rejected bars to return: who marks QC or orders from the vendor (Stores, Purchase,
 * Owners). Proposed requisitions: Stores and Purchase (and Owners), who turn them into a requisition. GRN reversals:
 * the Owners, who decide them. The older chips keep their rule: whoever may read the list.
 */
export function waitsFor(me: Me, key: string): boolean {
  const { can } = permissions(me);
  switch (key) {
    case 'qc-waiting':
      return can('qc.mark');
    case 'qc-hold':
    case 'qc-samples':
      return can('qc.release');
    case 'qc-rejected':
      return can('qc.mark') || can('vendor_return.create');
    case 'proposals':
      return can('purchase.requisition.create') && (can('qc.mark') || can('purchase.order.create'));
    case 'credit-asked':
      return can('customer.credit.override');
    case 'so-to-buy':
      return can('purchase.order.create');
    case 'grn-reversal':
      return can('purchase.grn.reverse');
    case 'so-draft':
      return can('sales.order.create');
    case 'cut-open':
      return can('stock.cut');
    case 'ch-draft':
      return can('sales.delivery.create');
    case 'inv-draft':
      return can('sales.invoice.create');
    case 'inv-submitted':
      return can('sales.invoice.correct.approve');
    case 'inv-unpaid':
      return can('money.receipt.create');
    case 'pay-draft':
      return me.user.isOwner;
    case 'pay-approved':
      return can('money.payment.create');
    default:
      return true;
  }
}

/**
 * The red number on a Home tile (owner, 16 Nov 2026): what is waiting for THIS person to act on, or none.
 *   Purchase orders — may approve (Owners): orders waiting for the Owner's approval; else may make orders: draft orders.
 *   Requisitions    — may order (Purchase, Owners): requisitions still to order; else may raise them: draft requisitions.
 *   GRN             — may review weight differences (Owners): GRNs waiting for approval; else may receive: draft GRNs.
 *   Approvals       — what this person may decide, not their own requests.  Alerts — not yet seen.
 *   Quality check   — may mark QC (Stores, Owners): bars waiting for QC; else may release: bars on hold. (3b2)
 *   Enquiries       — may quote: new enquiries nobody has quoted.  Follow-ups — this person's, due today or late. (4a1)
 *   Sales orders    — may allow credit (Owners, Accounts head): orders waiting for it; else may order: orders to buy for. (4b)
 *   Stock and the other tiles: no badge (rate pending and MTC pending are chips).
 */
export function badgeFor(me: Me, tile: 'purchase-orders' | 'requisitions' | 'grn' | 'approvals' | 'alerts' | 'qc' | 'enquiries' | 'follow-ups' | 'rfqs' | 'sales-orders'): string | undefined {
  const { can, canApprove } = permissions(me);
  switch (tile) {
    case 'purchase-orders':
      return can('purchase.order.approve') ? 'po-pending' : can('purchase.order.create') ? 'po-draft' : undefined;
    case 'requisitions':
      return can('purchase.order.create') ? 'pr-to-order' : can('purchase.requisition.create') ? 'pr-draft' : undefined;
    case 'grn':
      return can('grn.weight.review') ? 'grn-waiting' : can('purchase.receive') ? 'grn-draft' : undefined;
    case 'approvals':
      return canApprove ? 'approvals' : undefined;
    case 'alerts':
      return can('alerts.view') ? 'alerts' : undefined;
    case 'enquiries':
      return can('sales.quotation.create') ? 'enquiry-new' : undefined;
    case 'follow-ups':
      return can('sales.enquiry.create') ? 'follow-ups' : undefined;
    case 'sales-orders':
      return can('customer.credit.override') ? 'credit-asked' : can('purchase.order.create') ? 'so-to-buy' : undefined;
    case 'rfqs':
      return can('sales.rfq.create') ? 'rfq-waiting' : undefined;
    case 'qc':
      return can('qc.mark') ? 'qc-waiting' : can('qc.release') ? 'qc-hold' : undefined;
  }
}
