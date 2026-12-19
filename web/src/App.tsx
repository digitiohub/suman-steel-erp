import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, whoAmI, type Me } from './api';
import { match, navigate, usePath } from './router';
import { BranchesScreen, TransferFormScreen, TransfersScreen, TransferViewScreen } from './screens/Branches';
import { Customer360Screen } from './screens/Customer360';
import { Gstr2bScreen } from './screens/Gstr2b';
import { NestFormScreen, NestsScreen, NestViewScreen } from './screens/Nesting';
import { CustomerMaterialFormScreen, CustomerMaterialScreen, ScrapSaleScreen } from './screens/OwnMaterial';
import { LoginScreen } from './screens/Login';
import { ChangePasswordScreen, SetPasswordScreen } from './screens/Password';
import { EnterCodeScreen, TotpSetupScreen } from './screens/TwoStep';
import { UsersRolesScreen } from './screens/UsersRoles';
import { RolePermissionsScreen } from './screens/RolePermissions';
import { HOW_TO, HowToScreen } from './howto/HowTo';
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
import { GrnFormScreen, GrnsScreen, GrnViewScreen } from './screens/Grns';
import { BillFormScreen, BillsScreen, BillViewScreen } from './screens/PurchaseBills';
import { TransporterBillsScreen } from './screens/TransporterBills';
import { TallyConnectionScreen, TallyReconciliationScreen, TallyVouchersScreen } from './screens/TallyLink';
import { ChallanFormScreen, ChallansScreen, ChallanViewScreen, CreditNoteFormScreen, CreditNotesScreen, CreditNoteViewScreen, CuttingJobScreen, CuttingScreen, InvoicesScreen, InvoiceViewScreen } from './screens/Dispatch';
import { StockControlScreen, StockCountScreen, StockCountsScreen, StockReportScreen } from './screens/StockControl';
import { ComplaintFormScreen, ComplaintsScreen, ComplaintViewScreen } from './screens/Complaints';
import { JobWorkScreen, JobWorkViewScreen } from './screens/JobWork';
import { ReportsScreen } from './screens/Reports';
import { CollectionsScreen } from './screens/Collections';
import { MonthCloseScreen } from './screens/MonthClose';
import { SettingsScreen } from './screens/Settings';
import { OutstandingScreen, PaymentFormScreen, PaymentsScreen, PaymentViewScreen, ReceiptFormScreen, ReceiptsScreen, ReceiptViewScreen } from './screens/Money';
import { DebitNoteFormScreen, DebitNotesScreen, DebitNoteViewScreen } from './screens/DebitNotes';
import { QuotationFormScreen, QuotationsScreen, QuotationViewScreen } from './screens/Quotations';
import { SalesOrderFormScreen, SalesOrdersScreen, SalesOrderViewScreen } from './screens/SalesOrders';
import { RfqFormScreen, RfqsScreen, RfqViewScreen } from './screens/Rfq';
import { PipelineScreen, SalesReportsScreen } from './screens/SalesReports';
import { EnquiriesScreen, EnquiryFormScreen, EnquiryViewScreen, FollowUpsScreen, SalesSettingsScreen } from './screens/Sales';
import { OpeningStockFormScreen, OpeningStockScreen, OpeningStockViewScreen, PieceViewScreen, RacksScreen, RatePendingScreen, StockScreen } from './screens/Stock';
import { MtcFormScreen, MtcScreen, MtcViewScreen, ProposalsScreen, QcBarScreen, QcScreen, VendorReturnFormScreen, VendorReturnsScreen, VendorReturnViewScreen } from './screens/Quality';
import { DemoBanner } from './DemoBanner';
import { DemoDiagnosticsScreen } from './screens/DemoDiagnostics';
import { Centred, Problem } from './ui';
import { Layout } from './shell/Layout';
import { menuItems, permissions, sectionOf } from './shell/menu';
import { DashboardScreen } from './screens/Dashboard';
import { HomeScreen, ImportChooserScreen, importPages } from './screens/Home';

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
  if (me.twoStepLogin && !me.totpSetUp) return <TotpSetupScreen onDone={refresh} onLogout={logout} />;
  if (me.twoStepLogin && !me.totpVerified) return <EnterCodeScreen onVerified={refresh} onLogout={logout} />;

  return <Shell me={me} path={path} onLogout={logout} />;
}

function Shell({ me, path, onLogout }: { me: Me; path: string; onLogout: () => void }) {
  const { can, canReadRequisitions, canReadOrders, canApprove, canPurchaseSettings, canReadGrns, canReadRacks, canOpening, canReadBills, canTally, canReadSales, canReadSalesOrders, canSalesSettings, canCutting, canChallans, canInvoices, canReceipts, canPayments, canMonths, canJobWork, canComplaints, canReadBranches, canReadTransfers, canOwnMaterial } = permissions(me);
  const items = menuItems(me);

  function route(): { page: ReactNode; title?: string } {
    let m: Record<string, string> | null;
    // Every screen of one record is keyed by that record (and each "new" or import screen by its own key), so
    // opening another record never reuses the form state of the one before: a form starts from its own record.
    // Phase 4a: quotations, sales orders and the sales settings.
    if (path === '/cutting' && canCutting) return { page: <CuttingScreen canPlan={can('stock.cut')} isOwner={me.user.isOwner} /> };
    if ((m = match('/cutting/:id', path)) && canCutting) return { page: <CuttingJobScreen key={m.id} id={Number(m.id)} />, title: 'Cutting job' };
    if (path === '/challans' && canChallans) return { page: <ChallansScreen canCreate={can('sales.delivery.create')} /> };
    if (path === '/challans/new' && can('sales.delivery.create')) return { page: <ChallanFormScreen key={`ch-new${window.location.search}`} />, title: 'Make a challan' };
    if ((m = match('/challans/:id', path)) && canChallans) return { page: <ChallanViewScreen key={m.id} id={Number(m.id)} />, title: 'Delivery challan' };
    if (path === '/invoices' && canInvoices) return { page: <InvoicesScreen /> };
    if ((m = match('/invoices/:id', path)) && canInvoices) return { page: <InvoiceViewScreen key={m.id} id={Number(m.id)} />, title: 'Sales invoice' };
    if (path === '/credit-notes' && canInvoices) return { page: <CreditNotesScreen /> };
    if (path === '/credit-notes/new' && can('sales.invoice.create')) return { page: <CreditNoteFormScreen key={`cn-new${window.location.search}`} />, title: 'Raise a credit note' };
    if ((m = match('/credit-notes/:id', path)) && canInvoices) return { page: <CreditNoteViewScreen key={m.id} id={Number(m.id)} />, title: 'Credit note' };
    if (path === '/receipts' && canReceipts) return { page: <ReceiptsScreen canCreate={can('money.receipt.create')} /> };
    if (path === '/receipts/new' && can('money.receipt.create')) return { page: <ReceiptFormScreen key={`r-new${window.location.search}`} />, title: 'Enter a receipt' };
    if ((m = match('/receipts/:id', path)) && canReceipts) return { page: <ReceiptViewScreen key={m.id} id={Number(m.id)} />, title: 'Receipt' };
    if (path === '/outstanding' && canReceipts) return { page: <OutstandingScreen key={window.location.search} /> };
    if (path === '/payments' && canPayments) return { page: <PaymentsScreen canCreate={can('money.payment.create')} isOwner={me.user.isOwner} /> };
    if (path === '/payments/new' && can('money.payment.create')) return { page: <PaymentFormScreen key="p-new" />, title: 'Enter a payment' };
    if ((m = match('/payments/:id', path)) && canPayments) return { page: <PaymentViewScreen key={m.id} id={Number(m.id)} />, title: 'Vendor payment' };
    if (path === '/settings' && can('company.settings')) return { page: <SettingsScreen /> };
    if (path === '/collections' && canReceipts) return { page: <CollectionsScreen /> };
    if (path === '/months' && canMonths) return { page: <MonthCloseScreen /> };
    // Phase 6: reports.
    if (path === '/reports' && (can('report.view') || can('report.profit.view'))) return { page: <ReportsScreen /> };
    // Phase 5d: job work.
    if (path === '/job-work' && canJobWork) return { page: <JobWorkScreen canCreate={can('purchase.order.create')} /> };
    if ((m = match('/job-work/:id', path)) && canJobWork) return { page: <JobWorkViewScreen key={m.id} id={Number(m.id)} />, title: 'Job-work order' };
    // Phase 5c: complaints.
    if (path === '/complaints' && canComplaints) return { page: <ComplaintsScreen canCreate={can('sales.order.create') || can('sales.delivery.create') || can('sales.invoice.create')} /> };
    if (path === '/complaints/new' && (can('sales.order.create') || can('sales.delivery.create') || can('sales.invoice.create'))) return { page: <ComplaintFormScreen key="mc-new" />, title: 'Record a complaint' };
    if ((m = match('/complaints/:id', path)) && canComplaints) return { page: <ComplaintViewScreen key={m.id} id={Number(m.id)} />, title: 'Complaint' };
    // Phase 5b: stock control.
    if (path === '/stock-control' && can('stock.view')) return { page: <StockControlScreen canAdjust={can('stock.adjust.enter')} canMove={can('stock.rack.manage') || can('stock.adjust.enter')} /> };
    if (path === '/stock-counts' && can('stock.view')) return { page: <StockCountsScreen canStart={can('stock.rack.manage') || can('stock.adjust.enter')} /> };
    if ((m = match('/stock-counts/:id', path)) && can('stock.view')) return { page: <StockCountScreen key={m.id} id={Number(m.id)} />, title: 'Physical count' };
    if (path === '/stock-report' && can('stock.view')) return { page: <StockReportScreen /> };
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
    if (path === '/approvals' && canApprove) return { page: <ApprovalsScreen grades={can('grade.manage')} /> };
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
    // Phase 3b2 (P13): the proposals from the reorder levels, before /requisitions/:id.
    if (path === '/requisitions/proposals' && canReadRequisitions) return { page: <ProposalsScreen />, title: 'Proposed requisitions' };
    if (path === '/requisitions/new' && can('purchase.requisition.create')) return { page: <RequisitionFormScreen key="requisition-new" />, title: 'Raise a requisition' };
    if ((m = match('/requisitions/:id/edit', path)) && can('purchase.requisition.create')) return { page: <RequisitionFormScreen key={`re${m.id}`} id={Number(m.id)} />, title: 'Change the draft requisition' };
    if ((m = match('/requisitions/:id', path)) && canReadRequisitions) return { page: <RequisitionViewScreen key={m.id} id={Number(m.id)} />, title: 'Requisition' };
    if (path === '/purchase-orders' && canReadOrders) return { page: <PurchaseOrdersScreen canCreate={can('purchase.order.create')} /> };
    if (path === '/purchase-orders/new' && can('purchase.order.create')) return { page: <PurchaseOrderFormScreen key={`po-new${window.location.search}`} />, title: 'Make a purchase order' };
    if ((m = match('/purchase-orders/:id/edit', path)) && can('purchase.order.create')) return { page: <PurchaseOrderFormScreen key={`poe${m.id}`} id={Number(m.id)} />, title: 'Change the draft order' };
    if ((m = match('/purchase-orders/:id/revise', path)) && can('purchase.order.create')) return { page: <PurchaseOrderFormScreen key={`por${m.id}`} id={Number(m.id)} revise />, title: 'Revise the purchase order' };
    if ((m = match('/purchase-orders/:id', path)) && canReadOrders) return { page: <PurchaseOrderViewScreen key={m.id} id={Number(m.id)} />, title: 'Purchase order' };
    if (path === '/purchase-settings' && canPurchaseSettings) return { page: <PurchaseSettingsScreen />, title: 'Purchase settings' };
    if (path === '/grns' && canReadGrns) return { page: <GrnsScreen canCreate={can('purchase.receive')} /> };
    if (path === '/grns/new' && can('purchase.receive')) return { page: <GrnFormScreen key="grn-new" canSeeRates={can('cost.view')} />, title: 'Receive goods' };
    if ((m = match('/grns/:id/edit', path)) && can('purchase.receive')) return { page: <GrnFormScreen key={`ge${m.id}`} id={Number(m.id)} canSeeRates={can('cost.view')} />, title: 'Change the draft GRN' };
    if ((m = match('/grns/:id', path)) && canReadGrns) return { page: <GrnViewScreen key={m.id} id={Number(m.id)} />, title: 'Goods receipt' };
    // Phase 6, first slice: the Tally link.
    if (path === '/tally' && canTally) return { page: <TallyConnectionScreen isOwner={me.user.isOwner} />, title: 'Tally connection' };
    if (path === '/tally/vouchers' && canTally) return { page: <TallyVouchersScreen canAct={can('tally.export')} />, title: 'Tally voucher queue' };
    if (path === '/tally/reconciliation' && canTally) return { page: <TallyReconciliationScreen />, title: 'ERP against Tally' };
    // Phase 4a1: enquiries, follow-ups, quotations and the sales settings.
    if (path === '/enquiries' && canReadSales) return { page: <EnquiriesScreen canCreate={can('sales.enquiry.create')} /> };
    if (path === '/enquiries/new' && can('sales.enquiry.create')) return { page: <EnquiryFormScreen key="enq-new" />, title: 'New enquiry' };
    if ((m = match('/enquiries/:id/edit', path)) && can('sales.enquiry.create')) return { page: <EnquiryFormScreen key={`ee${m.id}`} id={Number(m.id)} />, title: 'Change the enquiry' };
    if ((m = match('/enquiries/:id', path)) && canReadSales) return { page: <EnquiryViewScreen key={m.id} id={Number(m.id)} />, title: 'Enquiry' };
    if (path === '/quotations' && can('sales.quotation.create')) return { page: <QuotationsScreen /> };
    if (path === '/quotations/new' && can('sales.quotation.create')) return { page: <QuotationFormScreen key={`q-new${window.location.search}`} />, title: 'New quotation' };
    if ((m = match('/quotations/:id/edit', path)) && can('sales.quotation.create')) return { page: <QuotationFormScreen key={`qe${m.id}`} id={Number(m.id)} />, title: 'Change the quotation' };
    if ((m = match('/quotations/:id', path)) && can('sales.quotation.create')) return { page: <QuotationViewScreen key={m.id} id={Number(m.id)} canHistory={can('activity.log.view')} />, title: 'Quotation' };
    // Phase 4b: the sales order and credit control.
    if (path === '/sales-orders' && canReadSalesOrders) return { page: <SalesOrdersScreen canCreate={can('sales.order.create')} /> };
    if (path === '/sales-orders/new' && can('sales.order.create')) return { page: <SalesOrderFormScreen key={`so-new${window.location.search}`} />, title: 'New sales order' };
    if ((m = match('/sales-orders/:id/edit', path)) && can('sales.order.create')) return { page: <SalesOrderFormScreen key={`soe${m.id}`} id={Number(m.id)} />, title: 'Change the order' };
    if ((m = match('/sales-orders/:id', path)) && canReadSalesOrders) return { page: <SalesOrderViewScreen key={m.id} id={Number(m.id)} />, title: 'Sales order' };
    // Phase 4a2: the pipeline, the Vendor RFQ and the sales reports.
    if (path === '/pipeline' && canReadSales) return { page: <PipelineScreen /> };
    if (path === '/rfqs' && can('sales.rfq.create')) return { page: <RfqsScreen /> };
    if (path === '/rfqs/new' && can('sales.rfq.create')) return { page: <RfqFormScreen key={`r-new${window.location.search}`} />, title: 'Ask vendors' };
    if ((m = match('/rfqs/:id', path)) && can('sales.rfq.create')) return { page: <RfqViewScreen key={m.id} id={Number(m.id)} />, title: 'Vendor RFQ' };
    if (path === '/sales-reports' && canReadSales) return { page: <SalesReportsScreen owner={can('margin.view')} /> };
    if (path === '/follow-ups' && canReadSales) return { page: <FollowUpsScreen /> };
    if (path === '/sales-settings' && canSalesSettings) return { page: <SalesSettingsScreen /> };
    // Phase 3c: the purchase bill, the transporter's bill and debit notes.
    if (path === '/purchase-bills' && canReadBills) return { page: <BillsScreen canCreate={can('purchase.bill.create')} /> };
    if (path === '/purchase-bills/new' && can('purchase.bill.create')) return { page: <BillFormScreen key="bill-new" />, title: 'Enter a purchase bill' };
    if ((m = match('/purchase-bills/:id/edit', path)) && can('purchase.bill.create')) return { page: <BillFormScreen key={`be${m.id}`} id={Number(m.id)} />, title: 'Change the draft bill' };
    if ((m = match('/purchase-bills/:id', path)) && canReadBills) return { page: <BillViewScreen key={m.id} id={Number(m.id)} />, title: 'Purchase bill' };
    if (path === '/transporter-bills' && canReadBills) return { page: <TransporterBillsScreen canCreate={can('purchase.bill.create')} isOwner={me.user.isOwner} canCancel={can('purchase.bill.approve')} />, title: 'Transporter bills' };
    if (path === '/debit-notes' && canReadBills) return { page: <DebitNotesScreen canCreate={can('purchase.bill.create')} />, title: 'Debit notes' };
    if (path === '/debit-notes/new' && can('purchase.bill.create')) return { page: <DebitNoteFormScreen key={`dn-new${window.location.search}`} />, title: 'Raise a debit note' };
    if ((m = match('/debit-notes/:id/edit', path)) && can('purchase.bill.create')) return { page: <DebitNoteFormScreen key={`dne${m.id}`} id={Number(m.id)} />, title: 'Change the draft debit note' };
    if ((m = match('/debit-notes/:id', path)) && canReadBills) return { page: <DebitNoteViewScreen key={m.id} id={Number(m.id)} />, title: 'Debit note' };
    if (path === '/stock' && can('stock.view')) return { page: <StockScreen /> };
    if ((m = match('/stock/pieces/:id', path)) && can('stock.view')) return { page: <PieceViewScreen key={m.id} id={Number(m.id)} />, title: 'Stock piece' };
    // Phase 3b2: quality check per bar, return challans, MTCs.
    if (path === '/qc' && can('stock.view')) return { page: <QcScreen /> };
    if ((m = match('/qc/bars/:id', path)) && can('stock.view')) return { page: <QcBarScreen key={m.id} id={Number(m.id)} />, title: 'Quality check — bar' };
    if (path === '/vendor-returns' && canReadGrns) return { page: <VendorReturnsScreen key="vendor-returns" canCreate={can('vendor_return.create')} /> };
    if (path === '/vendor-returns/new' && can('vendor_return.create')) return { page: <VendorReturnFormScreen key="return-new" />, title: 'New return challan' };
    if ((m = match('/vendor-returns/:id', path)) && canReadGrns) return { page: <VendorReturnViewScreen key={m.id} id={Number(m.id)} />, title: 'Return challan' };
    if (path === '/mtc' && can('stock.view')) return { page: <MtcScreen canAttach={can('mtc.attach')} /> };
    if (path === '/mtc/new' && can('mtc.attach')) return { page: <MtcFormScreen key="mtc-new" />, title: 'Attach an MTC' };
    if ((m = match('/mtc/:id', path)) && can('stock.view')) return { page: <MtcViewScreen key={m.id} id={Number(m.id)} />, title: 'MTC' };
    if (path === '/rate-pending' && can('stock.view')) return { page: <RatePendingScreen /> };
    // Branches and transfers, plate layouts, the customer's own material, scrap sales, GSTR-2B.
    if (path === '/branches' && canReadBranches) return { page: <BranchesScreen /> };
    if (path === '/branch-transfers' && canReadTransfers) return { page: <TransfersScreen canCreate={can('sales.delivery.create')} /> };
    if (path === '/branch-transfers/new' && can('sales.delivery.create')) return { page: <TransferFormScreen key="transfer-new" />, title: 'Send bars to a branch' };
    if ((m = match('/branch-transfers/:id/edit', path)) && can('sales.delivery.create')) return { page: <TransferFormScreen key={`te${m.id}`} id={Number(m.id)} />, title: 'Change the bars' };
    if ((m = match('/branch-transfers/:id', path)) && canReadTransfers) return { page: <TransferViewScreen key={m.id} id={Number(m.id)} />, title: 'Branch transfer' };
    if (path === '/nests' && canCutting) return { page: <NestsScreen canCreate={can('stock.cut')} /> };
    if (path === '/nests/new' && can('stock.cut')) return { page: <NestFormScreen key="nest-new" />, title: 'Lay out a plate' };
    if ((m = match('/nests/:id', path)) && canCutting) return { page: <NestViewScreen key={m.id} id={Number(m.id)} />, title: 'Plate layout' };
    if (path === '/customer-material' && canOwnMaterial) return { page: <CustomerMaterialScreen key="own-material" /> };
    if (path === '/customer-material/new' && can('purchase.receive')) return { page: <CustomerMaterialFormScreen key="own-new" />, title: 'Receive a customer’s material' };
    if (path === '/scrap-sale' && can('sales.delivery.create') && can('stock.view')) return { page: <ScrapSaleScreen key="scrap-sale" />, title: 'Sell scrap' };
    if (path === '/gst-check' && canReadBills) return { page: <Gstr2bScreen /> };
    if ((m = match('/customers/:id/360', path)) && can('customer.view')) return { page: <Customer360Screen key={`c360-${m.id}`} id={Number(m.id)} />, title: 'Customer 360' };
    if (path === '/racks' && canReadRacks) return { page: <RacksScreen /> };
    if (path === '/opening-stock' && canOpening) return { page: <OpeningStockScreen canCreate={can('opening_stock.approve')} canImport={can('opening_stock.approve')} /> };
    if (path === '/opening-stock/new' && can('opening_stock.approve')) return { page: <OpeningStockFormScreen key="opening-new" />, title: 'Enter opening stock' };
    if ((m = match('/opening-stock/:id/edit', path)) && can('opening_stock.approve')) return { page: <OpeningStockFormScreen key={`oe${m.id}`} id={Number(m.id)} />, title: 'Change the opening stock' };
    if ((m = match('/opening-stock/:id', path)) && canOpening) return { page: <OpeningStockViewScreen key={m.id} id={Number(m.id)} />, title: 'Opening stock' };
    if (path === '/import/opening-stock' && can('opening_stock.approve')) return { page: <ImportScreen key="opening" kind="opening-stock" /> };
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
    if (path.startsWith('/how-to/') && HOW_TO[path.slice('/how-to/'.length)]) return { page: <HowToScreen key={path} slug={path.slice('/how-to/'.length)} />, title: 'How to' };
    if (path === '/alerts' && can('alerts.view')) return { page: <AlertsScreen /> };
    if (path === '/activity-log' && can('activity.log.view')) return { page: <ActivityLogScreen /> };
    if (path === '/lists' && can('master.list.manage')) return { page: <ListsScreen /> };
    if (path === '/numbering' && me.user.isOwner) return { page: <NumberingScreen /> };
    if (path === '/session-limits' && me.user.isOwner) return { page: <SessionLimitsScreen /> };
    if (path === '/password') return { page: <ChangePasswordScreen twoStepLogin={me.twoStepLogin} /> };
    if (path === '/dashboard') return { page: <DashboardScreen me={me} />, title: 'Dashboard' };
    // Step 2h: "Import from Excel" on Home — the import pages this person may open.
    if (path === '/import' && importPages(me).length) return { page: <ImportChooserScreen key="import-chooser" me={me} />, title: 'Import from Excel' };
    // Home: after login, from the header logo, and for any page this person may not open.
    return { page: <HomeScreen me={me} />, title: 'Home' };
  }
  const routed = route();
  const section = sectionOf(items, path);
  const title = routed.title ?? items.find((i) => i.path === path && i.show)?.label ?? 'Home';
  return (
    <Layout me={me} path={path} items={items} section={routed.title === 'Home' ? undefined : section} title={title} onLogout={onLogout}>
      {routed.page}
    </Layout>
  );
}
