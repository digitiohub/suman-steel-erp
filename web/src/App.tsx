import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, whoAmI, type Me } from './api';
import { match, navigate, usePath } from './router';
import { LoginScreen } from './screens/Login';
import { ChangePasswordScreen, SetPasswordScreen } from './screens/Password';
import { EnterCodeScreen, TotpSetupScreen } from './screens/TwoStep';
import { UsersRolesScreen } from './screens/UsersRoles';
import { RolePermissionsScreen } from './screens/RolePermissions';
import { AlertsScreen } from './screens/Alerts';
import { ActivityLogScreen } from './screens/ActivityLog';
import { NumberingScreen } from './screens/Numbering';
import { SessionLimitsScreen } from './screens/SessionLimits';
import { CustomerEditScreen, CustomerNewScreen, CustomersScreen, CustomerViewScreen } from './screens/Customers';
import { VendorFormScreen, VendorsScreen, VendorViewScreen } from './screens/Vendors';
import { ApprovalsScreen } from './screens/Approvals';
import { ImportScreen } from './screens/Import';
import { ListsScreen } from './screens/Lists';
import { ChargeFormScreen, ChargesScreen, ChargeViewScreen, CompanyScreen, HsnCodesScreen, HsnNewScreen, HsnViewScreen } from './screens/Tax';
import { GstLedgersScreen, StockItemScreen, StockItemsScreen, TallyLedgersScreen } from './screens/Tally';
import { GradeNewScreen, GradesScreen, GradeViewScreen, ProductFormScreen, ProductsScreen, ProductViewScreen, ShapesScreen } from './screens/Products';
import { PurchaseOrderFormScreen, PurchaseOrdersScreen, PurchaseOrderViewScreen, PurchaseSettingsScreen } from './screens/PurchaseOrders';
import { RequisitionFormScreen, RequisitionsScreen, RequisitionViewScreen } from './screens/Requisitions';
import { DemoBanner } from './DemoBanner';
import { DemoDiagnosticsScreen } from './screens/DemoDiagnostics';
import { Card, Centred, Problem } from './ui';

type Who = { state: 'loading' } | { state: 'out' } | { state: 'in'; me: Me };

export function App() {
  return (
    <>
      <DemoBanner />
      <Screens />
    </>
  );
}

function Screens() {
  const path = usePath();
  const [who, setWho] = useState<Who>({ state: 'loading' });
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const me = await whoAmI();
      setWho(me ? { state: 'in', me } : { state: 'out' });
      setProblem(null);
    } catch (err) {
      setWho({ state: 'out' });
      setProblem(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function logout() {
    try {
      await api('POST', '/auth/logout');
    } finally {
      navigate('/');
      await refresh();
    }
  }

  // DEMO preview only (the server answers nothing elsewhere): no login needed, so it works before the first login.
  if (path === '/demo/diagnostics') return <DemoDiagnosticsScreen />;

  const setupToken = path.startsWith('/setup/') ? path.slice('/setup/'.length) : null;
  if (setupToken) {
    return (
      <SetPasswordScreen
        token={setupToken}
        onDone={() => {
          navigate('/');
          void refresh();
        }}
      />
    );
  }

  if (who.state === 'loading') {
    return (
      <Centred>
        <p className="muted">Loading…</p>
      </Centred>
    );
  }
  if (who.state === 'out') {
    return (
      <>
        {problem ? (
          <Centred>
            <Problem message={problem} />
          </Centred>
        ) : null}
        <LoginScreen onLoggedIn={refresh} />
      </>
    );
  }

  const { me } = who;
  if (!me.totpSetUp) return <TotpSetupScreen onDone={refresh} onLogout={logout} />;
  if (!me.totpVerified) return <EnterCodeScreen onVerified={refresh} onLogout={logout} />;

  return <Shell me={me} path={path} onLogout={logout} />;
}

interface MenuItem {
  path: string;
  label: string;
  show: boolean;
  group?: string;
}

function Shell({ me, path, onLogout }: { me: Me; path: string; onLogout: () => void }) {
  const can = (p: string) => me.user.isOwner || me.user.permissions.includes(p);
  // Purchase documents have no view permission of their own (docs/data-model/purchase.md, Q-3a-2): the server decides.
  const canReadRequisitions = can('purchase.requisition.create') || can('purchase.order.create') || can('purchase.order.approve') || can('report.view');
  const canReadOrders = can('purchase.order.create') || can('purchase.order.approve') || can('report.view');
  const items: MenuItem[] = [
    { path: '/', label: 'Home', show: true },
    { path: '/customers', label: 'Customers', show: can('customer.view'), group: 'Masters' },
    { path: '/vendors', label: 'Vendors', show: can('vendor.view'), group: 'Masters' },
    { path: '/transporters', label: 'Transporters', show: can('vendor.view'), group: 'Masters' },
    { path: '/approvals', label: 'Approvals', show: can('customer.credit.override') || can('vendor.bank.approve') || can('master.approve') || can('grade.manage'), group: 'Masters' },
    { path: '/import/customers', label: 'Import customers', show: can('master.import'), group: 'Masters' },
    { path: '/import/vendors', label: 'Import vendors', show: can('master.import'), group: 'Masters' },
    { path: '/products', label: 'Products', show: can('product.view'), group: 'Products' },
    { path: '/grades', label: 'Grades', show: can('product.view'), group: 'Products' },
    { path: '/shapes', label: 'Shapes & materials', show: can('product.view'), group: 'Products' },
    { path: '/import/grades', label: 'Import grades', show: can('master.import') && can('grade.manage'), group: 'Products' },
    { path: '/import/products', label: 'Import products', show: can('master.import') && can('product.create'), group: 'Products' },
    { path: '/requisitions', label: 'Requisitions', show: canReadRequisitions, group: 'Purchase' },
    { path: '/purchase-orders', label: 'Purchase orders', show: canReadOrders, group: 'Purchase' },
    { path: '/purchase-settings', label: 'Purchase settings', show: can('purchase.order.create') || can('purchase.order.approve') || can('company.settings'), group: 'Purchase' },
    { path: '/hsn-codes', label: 'HSN / SAC codes', show: true, group: 'Tax & Tally' },
    { path: '/charges', label: 'Charges', show: true, group: 'Tax & Tally' },
    { path: '/tally-ledgers', label: 'Tally ledgers', show: true, group: 'Tax & Tally' },
    { path: '/gst-ledgers', label: 'GST ledgers', show: true, group: 'Tax & Tally' },
    { path: '/stock-items', label: 'Tally stock items', show: true, group: 'Tax & Tally' },
    { path: '/import/hsn-codes', label: 'Import HSN codes', show: can('master.import'), group: 'Tax & Tally' },
    { path: '/import/charges', label: 'Import charges', show: can('master.import'), group: 'Tax & Tally' },
    { path: '/import/tally-ledgers', label: 'Import Tally ledgers', show: can('master.import'), group: 'Tax & Tally' },
    { path: '/import/stock-items', label: 'Import stock items', show: can('master.import'), group: 'Tax & Tally' },
    { path: '/company', label: 'Company settings', show: true, group: 'Administration' },
    { path: '/users', label: 'Users & roles', show: can('user.view'), group: 'Administration' },
    { path: '/roles', label: 'What each role may do', show: can('role.manage'), group: 'Administration' },
    { path: '/alerts', label: 'Alerts', show: can('alerts.view'), group: 'Administration' },
    { path: '/activity-log', label: 'Activity log', show: can('activity.log.view'), group: 'Administration' },
    { path: '/lists', label: 'Lists', show: can('master.list.manage'), group: 'Administration' },
    { path: '/numbering', label: 'Numbering', show: me.user.isOwner, group: 'Administration' },
    { path: '/session-limits', label: 'Session limits', show: me.user.isOwner, group: 'Administration' },
    { path: '/password', label: 'Change my password', show: true, group: 'Me' },
  ];

  function route(): { page: ReactNode; title?: string } {
    let m: Record<string, string> | null;
    // Every screen of one record is keyed by that record (and each "new" or import screen by its own key), so
    // opening another record never reuses the form state of the one before: a form starts from its own record.
    if (path === '/customers' && can('customer.view')) return { page: <CustomersScreen canCreate={can('customer.create')} /> };
    if (path === '/customers/new' && can('customer.create')) return { page: <CustomerNewScreen key="customer-new" isOwner={me.user.isOwner} />, title: 'Add a customer' };
    if ((m = match('/customers/:id/edit', path)) && can('customer.edit')) return { page: <CustomerEditScreen key={`ce${m.id}`} id={Number(m.id)} />, title: 'Edit customer' };
    if ((m = match('/customers/:id', path)) && can('customer.view')) return { page: <CustomerViewScreen key={m.id} id={Number(m.id)} />, title: 'Customer' };
    if (path === '/vendors' && can('vendor.view')) return { page: <VendorsScreen canCreate={can('vendor.create')} /> };
    if (path === '/transporters' && can('vendor.view')) return { page: <VendorsScreen canCreate={can('vendor.create')} transporters /> };
    if (path === '/vendors/new' && can('vendor.create')) return { page: <VendorFormScreen key="vendor-new" />, title: 'Add a vendor' };
    // A transporter opened from Transporters keeps "Transporters" highlighted (owner, 24 Oct 2026).
    if (path === '/transporters/new' && can('vendor.create')) return { page: <VendorFormScreen key="transporter-new" home="/transporters" startTransporter />, title: 'Add a transporter' };
    if ((m = match('/transporters/:id/edit', path)) && can('vendor.edit')) return { page: <VendorFormScreen key={`te${m.id}`} id={Number(m.id)} home="/transporters" />, title: 'Edit transporter' };
    if ((m = match('/transporters/:id', path)) && can('vendor.view')) return { page: <VendorViewScreen key={`t${m.id}`} id={Number(m.id)} home="/transporters" />, title: 'Transporter' };
    if ((m = match('/vendors/:id/edit', path)) && can('vendor.edit')) return { page: <VendorFormScreen key={`e${m.id}`} id={Number(m.id)} />, title: 'Edit vendor' };
    if ((m = match('/vendors/:id', path)) && can('vendor.view')) return { page: <VendorViewScreen key={m.id} id={Number(m.id)} />, title: 'Vendor' };
    if (path === '/approvals' && (can('customer.credit.override') || can('vendor.bank.approve') || can('master.approve') || can('grade.manage'))) return { page: <ApprovalsScreen grades={can('grade.manage')} /> };
    if (path === '/import/customers' && can('master.import')) return { page: <ImportScreen key="customers" kind="customers" /> };
    if (path === '/import/vendors' && can('master.import')) return { page: <ImportScreen key="vendors" kind="vendors" /> };
    if (path === '/products' && can('product.view')) return { page: <ProductsScreen canCreate={can('product.create')} canImport={can('master.import') && can('product.create')} /> };
    if (path === '/products/new' && can('product.create')) return { page: <ProductFormScreen key="product-new" />, title: 'Add a product' };
    if ((m = match('/products/:id/edit', path)) && can('product.edit')) return { page: <ProductFormScreen key={`pe${m.id}`} id={Number(m.id)} />, title: 'Change product' };
    if ((m = match('/products/:id', path)) && can('product.view')) return { page: <ProductViewScreen key={m.id} id={Number(m.id)} />, title: 'Product' };
    if (path === '/grades' && can('product.view')) return { page: <GradesScreen canManage={can('grade.manage')} canImport={can('master.import') && can('grade.manage')} /> };
    if (path === '/grades/new' && can('grade.manage')) return { page: <GradeNewScreen key="grade-new" />, title: 'Add a grade' };
    if ((m = match('/grades/:id', path)) && can('product.view')) return { page: <GradeViewScreen key={m.id} id={Number(m.id)} />, title: 'Grade' };
    if (path === '/shapes' && can('product.view')) return { page: <ShapesScreen canHistory={can('activity.log.view')} /> };
    if (path === '/import/grades' && can('master.import') && can('grade.manage')) return { page: <ImportScreen key="grades" kind="grades" /> };
    if (path === '/import/products' && can('master.import') && can('product.create')) return { page: <ImportScreen key="products" kind="products" /> };
    if (path === '/requisitions' && canReadRequisitions) return { page: <RequisitionsScreen canCreate={can('purchase.requisition.create')} /> };
    if (path === '/requisitions/new' && can('purchase.requisition.create')) return { page: <RequisitionFormScreen key="requisition-new" />, title: 'Raise a requisition' };
    if ((m = match('/requisitions/:id/edit', path)) && can('purchase.requisition.create')) return { page: <RequisitionFormScreen key={`re${m.id}`} id={Number(m.id)} />, title: 'Change the draft requisition' };
    if ((m = match('/requisitions/:id', path)) && canReadRequisitions) return { page: <RequisitionViewScreen key={m.id} id={Number(m.id)} />, title: 'Requisition' };
    if (path === '/purchase-orders' && canReadOrders) return { page: <PurchaseOrdersScreen canCreate={can('purchase.order.create')} /> };
    if (path === '/purchase-orders/new' && can('purchase.order.create')) return { page: <PurchaseOrderFormScreen key={`po-new${window.location.search}`} />, title: 'Make a purchase order' };
    if ((m = match('/purchase-orders/:id/edit', path)) && can('purchase.order.create')) return { page: <PurchaseOrderFormScreen key={`poe${m.id}`} id={Number(m.id)} />, title: 'Change the draft order' };
    if ((m = match('/purchase-orders/:id/revise', path)) && can('purchase.order.create')) return { page: <PurchaseOrderFormScreen key={`por${m.id}`} id={Number(m.id)} revise />, title: 'Revise the purchase order' };
    if ((m = match('/purchase-orders/:id', path)) && canReadOrders) return { page: <PurchaseOrderViewScreen key={m.id} id={Number(m.id)} />, title: 'Purchase order' };
    if (path === '/purchase-settings' && (can('purchase.order.create') || can('purchase.order.approve') || can('company.settings'))) return { page: <PurchaseSettingsScreen />, title: 'Purchase settings' };
    if (path === '/hsn-codes') return { page: <HsnCodesScreen canEdit={can('tax.edit')} canImport={can('master.import')} /> };
    if (path === '/hsn-codes/new' && can('tax.edit')) return { page: <HsnNewScreen />, title: 'Add an HSN / SAC code' };
    if ((m = match('/hsn-codes/:id', path))) return { page: <HsnViewScreen key={m.id} id={Number(m.id)} />, title: 'HSN / SAC code' };
    if (path === '/charges') return { page: <ChargesScreen canEdit={can('tax.edit')} canImport={can('master.import')} /> };
    if (path === '/charges/new' && can('tax.edit')) return { page: <ChargeFormScreen key="charge-new" />, title: 'Add a charge' };
    if ((m = match('/charges/:id/edit', path)) && can('tax.edit')) return { page: <ChargeFormScreen key={`ce${m.id}`} id={Number(m.id)} />, title: 'Edit charge' };
    if ((m = match('/charges/:id', path))) return { page: <ChargeViewScreen key={m.id} id={Number(m.id)} />, title: 'Charge' };
    if (path === '/tally-ledgers') return { page: <TallyLedgersScreen canImport={can('master.import')} /> };
    if (path === '/gst-ledgers') return { page: <GstLedgersScreen /> };
    if (path === '/stock-items') return { page: <StockItemsScreen canEdit={can('tax.edit')} canImport={can('master.import')} /> };
    if (path === '/stock-items/new' && can('tax.edit')) return { page: <StockItemScreen key="item-new" canEdit canHistory={false} />, title: 'Add a Tally stock item' };
    if ((m = match('/stock-items/:id', path))) return { page: <StockItemScreen key={m.id} id={Number(m.id)} canEdit={can('tax.edit')} canHistory={can('activity.log.view')} />, title: 'Tally stock item' };
    if (path === '/import/hsn-codes' && can('master.import')) return { page: <ImportScreen key="hsn" kind="hsn-codes" /> };
    if (path === '/import/charges' && can('master.import')) return { page: <ImportScreen key="charges" kind="charges" /> };
    if (path === '/import/tally-ledgers' && can('master.import')) return { page: <ImportScreen key="ledgers" kind="tally-ledgers" /> };
    if (path === '/import/stock-items' && can('master.import')) return { page: <ImportScreen key="items" kind="stock-items" /> };
    if (path === '/company') return { page: <CompanyScreen />, title: 'Company settings' };
    if (path === '/users' && can('user.view')) return { page: <UsersRolesScreen myId={me.user.id} /> };
    if (path === '/roles' && can('role.manage')) return { page: <RolePermissionsScreen /> };
    if (path === '/alerts' && can('alerts.view')) return { page: <AlertsScreen /> };
    if (path === '/activity-log' && can('activity.log.view')) return { page: <ActivityLogScreen /> };
    if (path === '/lists' && can('master.list.manage')) return { page: <ListsScreen /> };
    if (path === '/numbering' && me.user.isOwner) return { page: <NumberingScreen /> };
    if (path === '/session-limits' && me.user.isOwner) return { page: <SessionLimitsScreen /> };
    if (path === '/password') return { page: <ChangePasswordScreen /> };
    return { page: <HomeScreen me={me} items={items} />, title: 'Home' };
  }
  const routed = route();
  const page = routed.page;
  let title = routed.title;
  title ??= items.find((i) => i.path === path && i.show)?.label ?? 'Home';
  const section = items.filter((i) => i.show && i.path !== '/').find((i) => path === i.path || path.startsWith(`${i.path}/`))?.path;
  const groups = [...new Set(items.filter((i) => i.show && i.group).map((i) => i.group!))];

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <span className="brand-mark">SS</span>
          <span>SUMAN STEELS ERP</span>
        </div>
        <nav className="menu">
          <button type="button" className={path === '/' ? 'active' : ''} onClick={() => navigate('/')}>
            Home
          </button>
          {groups.map((g) => (
            <div key={g} className="menu-group">
              <span className="menu-heading">{g}</span>
              {items
                .filter((i) => i.show && i.group === g)
                .map((i) => (
                  <button key={i.path} type="button" className={i.path === section ? 'active' : ''} onClick={() => navigate(i.path)}>
                    {i.label}
                  </button>
                ))}
            </div>
          ))}
          <button type="button" onClick={onLogout}>
            Log out
          </button>
        </nav>
        <div className="side-user">
          <strong>{me.user.fullName}</strong>
          {me.user.roles.join(', ')}
        </div>
      </aside>
      <main className="main">
        <h1>{title}</h1>
        {page}
      </main>
    </div>
  );
}

function HomeScreen({ me, items }: { me: Me; items: MenuItem[] }) {
  const [health, setHealth] = useState<string>('Checking…');
  useEffect(() => {
    fetch('/health')
      .then((r) => r.json())
      .then((h: { database: string }) => setHealth(h.database === 'reachable' ? 'Server and database are working' : 'Database not reachable'))
      .catch(() => setHealth('Server not reachable'));
  }, []);
  const masters = items.filter((i) => i.show && i.group === 'Masters');
  return (
    <Card title={`Welcome, ${me.user.fullName}`}>
      <ul className="status-list">
        <li>{health}</li>
        <li>You are logged in with 2-step verification.</li>
      </ul>
      {masters.length ? (
        <div className="row">
          {masters.map((i) => (
            <button key={i.path} type="button" className="secondary" onClick={() => navigate(i.path)}>
              {i.label}
            </button>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
