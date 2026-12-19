// Home (Step 2h): the first page after login and the header logo's page. A greeting, chips for what is waiting, and
// the ERP's modules as app tiles in groups. Only modules that exist and that this person's role may open are shown
// (the server still refuses everything else); a group with no tile is left out. The side menu stays as it is: the
// tiles are a quicker way in. Each later phase adds its tile here (Sales, Quality, Cutting … in docs/design/look.md).

import type { Me } from '../api';
import { HowToButton } from '../howto/HowTo';
import { APP_ICONS } from '../icons/app';
import { navigate } from '../router';
import { badgeFor, COUNTS, mayCount, useCounts, waitsFor } from '../shell/counts';
import { menuItems, permissions } from '../shell/menu';
import { AppTile, StatusChip } from '../ui';

export interface HomeTile {
  /** Its name under the tile (and its name for screen readers). */
  name: string;
  path: string;
  /** The icon's slug in web/src/icons/app (the owner's approved set). */
  icon: string;
  show: boolean;
  /** A count of something waiting, shown as a red badge when above 0 (shell/counts.ts). */
  badge?: string;
}

/** The groups in the owner's order: Overview on top (the Dashboard; Reports joins it later, owner 16 Nov 2026). */
export const HOME_GROUPS = ['Overview', 'Sales', 'Purchase', 'Stock & Operations', 'Masters', 'Control & Accounts'] as const;

/** The pages "Import from Excel" offers this person: every import page their role may open (from the menu). */
export function importPages(me: Me) {
  return menuItems(me).filter((i) => i.show && i.path.startsWith('/import/'));
}

export function homeTiles(me: Me): Record<(typeof HOME_GROUPS)[number], HomeTile[]> {
  const { can, canReadRequisitions, canReadOrders, canApprove, canReadGrns, canReadRacks, canOpening, canReadSales, canReadSalesOrders, canReadBills, canTally, canCutting, canChallans, canInvoices, canReceipts, canPayments, canJobWork, canComplaints } = permissions(me);
  return {
    Overview: [{ name: 'Dashboard', path: '/dashboard', icon: 'dashboard', show: true }],
    Sales: [
      { name: 'Enquiries', path: '/enquiries', icon: 'customers', show: canReadSales, badge: badgeFor(me, 'enquiries') },
      { name: 'Quotations', path: '/quotations', icon: 'quotation', show: can('sales.quotation.create') },
      { name: 'Sales orders', path: '/sales-orders', icon: 'so', show: canReadSalesOrders, badge: badgeFor(me, 'sales-orders') },
      { name: 'Challans', path: '/challans', icon: 'challan', show: canChallans },
      { name: 'Invoices', path: '/invoices', icon: 'invoice', show: canInvoices },
      { name: 'Outstanding', path: '/outstanding', icon: 'receivables', show: canReceipts },
      { name: 'Complaints', path: '/complaints', icon: 'complaints', show: canComplaints },
      { name: 'Pipeline', path: '/pipeline', icon: 'activity', show: canReadSales },
      { name: 'Vendor RFQ', path: '/rfqs', icon: 'requisition', show: can('sales.rfq.create'), badge: badgeFor(me, 'rfqs') },
      { name: 'Sales reports', path: '/sales-reports', icon: 'activity', show: canReadSales },
      { name: 'My follow-ups', path: '/follow-ups', icon: 'activity', show: canReadSales, badge: badgeFor(me, 'follow-ups') },
    ],
    Purchase: [
      { name: 'Requisitions', path: '/requisitions', icon: 'requisition', show: canReadRequisitions, badge: badgeFor(me, 'requisitions') },
      { name: 'Purchase orders', path: '/purchase-orders', icon: 'po', show: canReadOrders, badge: badgeFor(me, 'purchase-orders') },
      { name: 'GRN', path: '/grns', icon: 'grn', show: canReadGrns, badge: badgeFor(me, 'grn') },
      // Phase 3c. The approved icon set has no drawing of their own for these three yet: each borrows the nearest one.
      { name: 'Purchase bills', path: '/purchase-bills', icon: 'invoice', show: canReadBills },
      { name: 'Transporter bills', path: '/transporter-bills', icon: 'challan', show: canReadBills },
      { name: 'Debit notes', path: '/debit-notes', icon: 'payments', show: canReadBills },
    ],
    'Stock & Operations': [
      { name: 'Cutting', path: '/cutting', icon: 'cutting', show: canCutting },
      { name: 'Job work', path: '/job-work', icon: 'jobwork', show: canJobWork },
      { name: 'Stock', path: '/stock', icon: 'stock', show: can('stock.view') },
      // Phase 3b2: quality check per bar (with the return challans and MTCs in its module).
      { name: 'Quality check', path: '/qc', icon: 'qc', show: can('stock.view'), badge: badgeFor(me, 'qc') },
      { name: 'Racks', path: '/racks', icon: 'racks', show: canReadRacks },
      { name: 'Opening stock', path: '/opening-stock', icon: 'opening-stock', show: canOpening },
    ],
    Masters: [
      { name: 'Customers', path: '/customers', icon: 'customers', show: can('customer.view') },
      { name: 'Vendors', path: '/vendors', icon: 'vendors', show: can('vendor.view') },
      { name: 'Products & grades', path: '/products', icon: 'products', show: can('product.view') },
      { name: 'Transporters', path: '/transporters', icon: 'transport', show: can('vendor.view') },
    ],
    'Control & Accounts': [
      { name: 'Tax & HSN', path: '/hsn-codes', icon: 'tax', show: true },
      { name: 'Vendor payments', path: '/payments', icon: 'payments', show: canPayments },
      { name: 'Reports', path: '/reports', icon: 'reports', show: can('report.view') || can('report.profit.view') },
      { name: 'Tally link', path: '/tally', icon: 'tally', show: canTally },
      { name: 'Import from Excel', path: '/import', icon: 'imports', show: importPages(me).length > 0 },
      { name: 'Approvals', path: '/approvals', icon: 'approvals', show: canApprove, badge: badgeFor(me, 'approvals') },
      { name: 'Alerts', path: '/alerts', icon: 'alerts', show: can('alerts.view'), badge: badgeFor(me, 'alerts') },
      { name: 'Activity log', path: '/activity-log', icon: 'activity', show: can('activity.log.view') },
      { name: 'Users & roles', path: '/users', icon: 'users', show: can('user.view') },
      { name: 'Settings', path: '/company', icon: 'settings', show: true },
    ],
  };
}

/** The chips at the top, in this order: what is waiting. Only those whose list this person may read. */
export const HOME_CHIPS = ['approvals', 'follow-ups', 'silent', 'rfq-waiting', 'low-margin', 'credit-asked', 'so-to-buy', 'inv-submitted', 'pay-draft', 'so-draft', 'cut-open', 'ch-draft', 'inv-draft', 'pay-approved', 'po-pending', 'po-draft', 'grn-waiting', 'grn-reversal', 'qc-waiting', 'qc-hold', 'qc-rejected', 'rate-pending', 'mtc-pending', 'proposals', 'pr-to-order'];

const IST = { timeZone: 'Asia/Kolkata' } as const;
const TODAY = new Intl.DateTimeFormat('en-IN', { ...IST, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** "Good morning" before 12:00 India time, "Good afternoon" before 17:00, then "Good evening". */
export function greeting(now: Date): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { ...IST, hour: '2-digit', hourCycle: 'h23' }).format(now));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

/** The first name, as people are greeted ("DEMO Owner" → "Owner": the demo marker is not a name). */
export function firstName(fullName: string): string {
  return fullName.replace(/^DEMO\s+/i, '').trim().split(/\s+/)[0] ?? fullName;
}

export function HomeScreen({ me }: { me: Me }) {
  const groups = homeTiles(me);
  // A chip shows when the person may read its list and it is theirs to act on (waitsFor, 3b2).
  const chips = HOME_CHIPS.filter((k) => mayCount(me, k) && waitsFor(me, k));
  const badges = HOME_GROUPS.flatMap((g) => groups[g].filter((t) => t.show && t.badge).map((t) => t.badge!));
  const totals = useCounts(me, [...new Set([...chips, ...badges])]);
  const now = new Date();

  return (
    <>
      <section className="home-greeting">
        <div>
          <h2>
            {greeting(now)}, {firstName(me.user.fullName)}
          </h2>
          <p className="muted">{TODAY.format(now)}</p>
        </div>
        <HowToButton slug="home" />
      </section>

      {chips.length ? (
        <nav className="chips" aria-label="What is waiting">
          {chips.map((k) => (
            <StatusChip key={k} label={COUNTS[k]!.label} count={totals[k]} onOpen={() => navigate(COUNTS[k]!.open)} href={COUNTS[k]!.open} />
          ))}
        </nav>
      ) : null}

      {HOME_GROUPS.map((g) => {
        const tiles = groups[g].filter((t) => t.show);
        if (!tiles.length) return null;
        return (
          <section key={g} className="tile-group" aria-label={g}>
            <h2 className="tile-group-title">{g}</h2>
            <div className="tile-grid">
              {tiles.map((t) => {
                const Icon = APP_ICONS[t.icon]!.Icon;
                return <AppTile key={t.path} name={t.name} href={t.path} icon={<Icon />} badge={t.badge ? totals[t.badge] : undefined} onOpen={() => navigate(t.path)} />;
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** "Import from Excel": the import pages this person may open, one tap each (the tile on Home opens this). */
export function ImportChooserScreen({ me }: { me: Me }) {
  const pages = importPages(me);
  return (
    <section className="tile-group" aria-label="Import from Excel">
      <p className="muted">Choose what to load. Each page checks the file first; only the green rows are imported.</p>
      <div className="tile-grid">
        {pages.map((p) => {
          const Icon = APP_ICONS.imports!.Icon;
          return <AppTile key={p.path} name={p.label.replace(/^Import /, '').replace(/^./, (c) => c.toUpperCase())} href={p.path} icon={<Icon />} onOpen={() => navigate(p.path)} />;
        })}
      </div>
    </section>
  );
}
