// Every read and export of the ERP is checked on the server against its view permission from
// docs/security/role_permissions.md — never only by hiding a menu entry (review, Codex P1; owner, 28 Oct 2026).
//
// 1. The server's own list of routes is compared with the table below: a new read route fails this test until
//    its permission is written here, so no read can be added as "anyone logged in" by accident.
// 2. For each group, a person whose role lacks the view permission gets 403 on its list, detail and export.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type DemoUser, type TestApp } from './helpers.js';

/**
 * Reads open to everyone signed in, each by a recorded owner's decision (role_permissions.md): the editable lists,
 * the states and countries (the forms pick from them, 25 Oct 2026); the HSN/SAC codes, charges, Tally ledgers, stock
 * items, GST ledger mapping and company settings (step 2b1, 25 Oct 2026: "later forms pick from them").
 */
const EVERYONE_SIGNED_IN = 'signed_in';

/** Every GET route of the server and the permission it needs (a DEMO-preview-only page, /demo/diagnostics, exists only there). */
const READS: Record<string, string> = {
  '/health': 'public',
  '/auth/me': 'session',
  '/auth/password-rules': 'public',
  '/auth/setup/:token': 'public',
  // Customers (customer.view)
  '/customers': 'customer.view',
  '/customers/export.xlsx': 'customer.view',
  '/customers/gstin-check': 'customer.view',
  '/customers/check': 'customer.view',
  '/customers/:id': 'customer.view',
  '/lists/sales-people': 'customer.view',
  // Vendors and transporters (vendor.view)
  '/vendors': 'vendor.view',
  '/vendors/export.xlsx': 'vendor.view',
  '/vendors/check': 'vendor.view',
  '/vendors/:id': 'vendor.view',
  // A cheque copy: the approvers and the person who attached it (vendor.edit), checked again inside (V08).
  '/bank-documents/:id/:fileName': 'any:vendor.bank.approve|vendor.edit',
  // Products, grades, shapes and materials (product.view)
  '/products': 'product.view',
  '/products/export.xlsx': 'product.view',
  '/products/choices': 'product.view',
  '/products/:id': 'product.view',
  '/grades': 'product.view',
  '/grades/export.xlsx': 'product.view',
  '/grades/choices': 'product.view',
  '/grades/:id': 'product.view',
  '/shapes': 'product.view',
  '/materials': 'product.view',
  '/grade-equivalents/waiting': 'grade.manage',
  // Purchase requisitions and orders (Phase 3a): no separate view permission exists for purchase documents, so the
  // reads go to those who raise requisitions, make or approve orders, or see the operational reports (report.view).
  // Rates and values also need cost.view (checked inside). Proposed in docs/data-model/purchase.md, Q-3a-2.
  '/requisitions': 'any:purchase.requisition.create|purchase.order.create|purchase.order.approve|report.view',
  '/requisitions/export.xlsx': 'any:purchase.requisition.create|purchase.order.create|purchase.order.approve|report.view',
  '/requisitions/:id': 'any:purchase.requisition.create|purchase.order.create|purchase.order.approve|report.view',
  '/requisitions/open-lines': 'purchase.order.create',
  '/tally/status': 'any:tally.export|company.settings',
  '/tally/vouchers': 'any:tally.export|company.settings',
  '/tally/reconciliation': 'any:tally.export|company.settings',
  '/purchase-bills': 'any:purchase.bill.create|purchase.bill.approve',
  '/purchase-bills/:id': 'any:purchase.bill.create|purchase.bill.approve',
  '/purchase-bills/available-grns': 'purchase.bill.create',
  '/purchase-bills/choices': 'any:purchase.bill.create|purchase.bill.approve',
  '/purchase-bills/:id/history': 'activity.log.view',
  '/payables/bills': 'any:purchase.bill.create|purchase.bill.approve',
  '/transporter-bills': 'any:purchase.bill.create|purchase.bill.approve',
  '/transporter-bills/estimate': 'purchase.bill.create',
  '/debit-notes': 'any:purchase.bill.create|purchase.bill.approve',
  '/debit-notes/pending-returns': 'any:purchase.bill.create|purchase.bill.approve',
  '/debit-notes/:id': 'any:purchase.bill.create|purchase.bill.approve',
  '/debit-notes/:id/history': 'activity.log.view',
  // Phase 4a1: enquiries and follow-ups go to those who record them or quote; quotations to those who make them (Owners,
  // Accounts, Sales). Whether the Accounts head and Purchase may read quotations is an open question to the owner.
  '/sales/settings': 'any:sales.quotation.create|sales.enquiry.create|sales.settings.edit|sales.invoice.correct.approve',
  '/customers/:id/selling-terms': 'customer.view',
  '/prospects': 'any:sales.enquiry.create|sales.quotation.create',
  '/prospects/:id': 'any:sales.enquiry.create|sales.quotation.create',
  '/enquiries': 'any:sales.enquiry.create|sales.quotation.create',
  '/enquiries/export.xlsx': 'any:sales.enquiry.create|sales.quotation.create',
  '/enquiries/choices': 'any:sales.enquiry.create|sales.quotation.create',
  '/enquiries/:id': 'any:sales.enquiry.create|sales.quotation.create',
  '/enquiries/:id/history': 'activity.log.view',
  '/enquiry-documents/:id/:name': 'any:sales.enquiry.create|sales.quotation.create',
  '/follow-ups': 'any:sales.enquiry.create|sales.quotation.create',
  '/follow-ups/activities': 'any:sales.enquiry.create|sales.quotation.create',
  // Phase 4a2: the reports, the pipeline and the quiet customers as the enquiries; Ads spend with the margins (Owners);
  // the Vendor RFQ for those who ask vendors for rates (Owners, Accounts, Sales, Purchase).
  '/enquiries/pipeline': 'any:sales.enquiry.create|sales.quotation.create',
  '/follow-ups/silent': 'any:sales.enquiry.create|sales.quotation.create',
  '/sales/ads-spend': 'margin.view',
  '/sales/reports/:name': 'any:sales.enquiry.create|sales.quotation.create',
  '/sales/reports/:name/export.xlsx': 'any:sales.enquiry.create|sales.quotation.create',
  '/sales/reports/:name/export.pdf': 'any:sales.enquiry.create|sales.quotation.create',
  '/rfqs': 'sales.rfq.create',
  '/rfqs/choices': 'sales.rfq.create',
  '/rfqs/:id': 'sales.rfq.create',
  '/rfqs/:id/request.pdf': 'sales.rfq.create',
  // Phase 4b: sales orders go to who makes, allows, sends out or cuts for them (Stores without rates).
  '/sales-orders': 'any:sales.order.create|customer.credit.override|sales.delivery.create|stock.cut',
  '/sales-orders/export.xlsx': 'any:sales.order.create|customer.credit.override|sales.delivery.create|stock.cut',
  '/sales-orders/choices': 'sales.order.create',
  '/sales-orders/customers/:id': 'sales.order.create',
  '/sales-orders/products': 'sales.order.create',
  '/sales-orders/from-quotation/:id': 'sales.order.create',
  '/sales-orders/:id': 'any:sales.order.create|customer.credit.override|sales.delivery.create|stock.cut',
  '/sales-orders/:id/history': 'activity.log.view',
  '/sales-orders/:id/revisions/:revision': 'any:sales.order.create|customer.credit.override|sales.delivery.create|stock.cut',
  '/sales-orders/:id/confirmation.pdf': 'any:sales.order.create|customer.credit.override|sales.invoice.create',
  '/sales-orders/:id/bars': 'any:sales.order.create|stock.cut',
  '/quotations/:id/share-text': 'sales.quotation.create',
  '/quotations/makes': 'any:sales.quotation.create|sales.rfq.create',
  '/quotations': 'sales.quotation.create',
  '/quotations/export.xlsx': 'sales.quotation.create',
  '/quotations/choices': 'sales.quotation.create',
  '/quotations/defaults': 'sales.quotation.create',
  '/quotations/:id': 'sales.quotation.create',
  '/quotations/:id/history': 'activity.log.view',
  '/quotations/:id/revisions/:revision': 'sales.quotation.create',
  '/quotations/:id/quotation.pdf': 'sales.quotation.create',
  '/purchase-orders': 'any:purchase.order.create|purchase.order.approve|report.view',
  '/purchase-orders/export.xlsx': 'any:purchase.order.create|purchase.order.approve|report.view',
  '/purchase-orders/:id': 'any:purchase.order.create|purchase.order.approve|report.view',
  '/purchase-orders/:id/revisions/:revision': 'any:purchase.order.create|purchase.order.approve|report.view',
  '/purchase-orders/:id/order.pdf': 'any:purchase.order.create|purchase.order.approve',
  '/purchase-orders/:id/whatsapp': 'purchase.order.create',
  '/purchase-orders/vendor-choices': 'purchase.order.create',
  '/purchase-orders/defaults': 'purchase.order.create',
  '/purchase-orders/last-rate': 'cost.view',
  '/purchase/products': 'any:purchase.requisition.create|purchase.order.create',
  '/purchase-settings': 'any:purchase.order.create|purchase.order.approve|company.settings',
  '/purchase-settings/holidays': 'any:purchase.order.create|purchase.order.approve|company.settings',
  '/requisitions/:id/history': 'activity.log.view',
  '/purchase-orders/:id/history': 'activity.log.view',
  '/purchase-settings/history': 'activity.log.view',
  // Goods receipt (step 3b1): Stores and Purchase receive (purchase.receive); the register is a report (report.view).
  '/grns': 'any:purchase.receive|report.view',
  '/grns/export.xlsx': 'any:purchase.receive|report.view',
  '/grns/:id': 'any:purchase.receive|report.view',
  '/grns/vendor-choices': 'purchase.receive',
  '/grns/open-lines': 'purchase.receive',
  '/grns/defaults': 'purchase.receive',
  '/grns/:id/history': 'activity.log.view',
  // The weighbridge photo: who receives and who approves the weight (checked again inside, opening logged).
  '/grn-documents/:id/:name': 'any:purchase.receive|grn.weight.review',
  // Racks and stock (stock.view; values only with cost.view)
  '/racks': 'any:stock.view|purchase.receive|stock.rack.manage',
  '/racks/:id/history': 'activity.log.view',
  '/stock': 'stock.view',
  '/stock/export.xlsx': 'stock.view',
  '/stock/rate-pending': 'stock.view',
  '/stock/pieces/:id': 'stock.view',
  // Phase 3b2: quality check per bar and MTCs (stock.view: every role); the pickers of a return challan and an MTC
  // (vendor_return.create, mtc.attach — Stores, Purchase, Owners); return challans, debit-note list and reversals like the GRN register; proposals like requisitions.
  '/qc/bars': 'stock.view',
  '/qc/bars/export.xlsx': 'stock.view',
  '/vendor-returns/export.xlsx': 'any:purchase.receive|report.view',
  '/mtc/export.xlsx': 'stock.view',
  '/qc/find': 'stock.view',
  '/qc/bars/:id': 'stock.view',
  '/vendor-returns/to-return': 'vendor_return.create',
  '/vendor-returns': 'any:purchase.receive|report.view',
  '/vendor-returns/debit-note-pending': 'any:purchase.receive|report.view',
  '/vendor-returns/:id': 'any:purchase.receive|report.view',
  '/mtc': 'stock.view',
  '/mtc/:id': 'stock.view',
  '/mtc/candidates': 'mtc.attach',
  // Opening an MTC is logged (as a weighbridge photo).
  '/mtc-files/:id/:name': 'stock.view',
  '/grn-reversals': 'any:purchase.receive|report.view',
  '/requisitions/proposals': 'any:purchase.requisition.create|purchase.order.create|purchase.order.approve|report.view',
  // Opening stock (N11): who enters it and the Owner who approves it
  '/opening-stock': 'any:opening_stock.approve|opening_stock.value.approve',
  '/opening-stock/:id': 'any:opening_stock.approve|opening_stock.value.approve',
  '/opening-stock/:id/history': 'activity.log.view',
  // Approvals: only those who approve something
  '/approvals': 'any:customer.credit.override|vendor.bank.approve|master.approve|grade.manage',
  // Histories and the activity log (activity.log.view)
  '/activity-log': 'activity.log.view',
  '/activity-log/tables': 'activity.log.view',
  '/activity-log/export.xlsx': 'activity.log.view',
  '/activity-log/export.pdf': 'activity.log.view',
  '/customers/:id/history': 'activity.log.view',
  '/vendors/:id/history': 'activity.log.view',
  '/products/:id/history': 'activity.log.view',
  '/grades/:id/history': 'activity.log.view',
  '/shapes/history': 'activity.log.view',
  '/hsn-codes/:id/history': 'activity.log.view',
  '/charges/:id/history': 'activity.log.view',
  '/stock-items/:id/history': 'activity.log.view',
  '/gst-ledgers/history': 'activity.log.view',
  '/company/history': 'activity.log.view',
  // Imports (master.import)
  '/import-batches': 'master.import',
  '/imports/:kind/template.xlsx': 'any:master.import|opening_stock.approve',
  '/imports/:kind/fields': 'any:master.import|opening_stock.approve',
  // Users, roles, security
  '/users': 'user.view',
  '/roles': 'user.view',
  '/roles/permissions': 'role.manage',
  '/security-log': 'security.log.view',
  '/settings/office-login': 'security.settings',
  '/alerts': 'alerts.view',
  '/numbering': 'owner',
  '/settings/session-limits': 'owner',
  // Everyone signed in, by the owner's decisions above
  '/lists': EVERYONE_SIGNED_IN,
  '/lists/countries': EVERYONE_SIGNED_IN,
  '/parties/states': EVERYONE_SIGNED_IN,
  '/company': EVERYONE_SIGNED_IN,
  '/hsn-codes': EVERYONE_SIGNED_IN,
  '/hsn-codes/export.xlsx': EVERYONE_SIGNED_IN,
  '/hsn-codes/choices': EVERYONE_SIGNED_IN,
  '/hsn-codes/:id': EVERYONE_SIGNED_IN,
  '/hsn-codes/:id/rate-on': EVERYONE_SIGNED_IN,
  '/charges': EVERYONE_SIGNED_IN,
  '/charges/export.xlsx': EVERYONE_SIGNED_IN,
  '/charges/:id': EVERYONE_SIGNED_IN,
  '/tally-ledgers': EVERYONE_SIGNED_IN,
  '/tally-ledgers/export.xlsx': EVERYONE_SIGNED_IN,
  '/tally-ledgers/choices': EVERYONE_SIGNED_IN,
  '/gst-ledgers': EVERYONE_SIGNED_IN,
  '/stock-items': EVERYONE_SIGNED_IN,
  '/stock-items/export.xlsx': EVERYONE_SIGNED_IN,
  '/stock-items/choices': EVERYONE_SIGNED_IN,
  '/stock-items/:id': EVERYONE_SIGNED_IN,
  '/sales/sites': 'any:sales.order.create|sales.delivery.create|sales.invoice.create|purchase.receive',
  // Cutting (Phase 5a), challans and invoices (4b), receipts and payments (4c).
  '/cutting': 'any:stock.cut|stock.view|sales.order.create',
  '/cutting/export.xlsx': 'any:stock.cut|stock.view|sales.order.create',
  '/cutting/to-cut': 'any:stock.cut|stock.view|sales.order.create',
  '/cutting/choices': 'any:stock.cut|stock.view|sales.order.create',
  '/cutting/suggest': 'any:stock.cut|stock.view|sales.order.create',
  '/cutting/:id': 'any:stock.cut|stock.view|sales.order.create',
  '/challans': 'any:sales.delivery.create|sales.invoice.create|sales.order.create|report.view',
  '/challans/export.xlsx': 'any:sales.delivery.create|sales.invoice.create|sales.order.create|report.view',
  '/challans/ready': 'sales.delivery.create',
  '/challans/:id': 'any:sales.delivery.create|sales.invoice.create|sales.order.create|report.view',
  '/challans/:id/challan.pdf': 'any:sales.delivery.create|sales.invoice.create|sales.order.create|report.view',
  '/invoices': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/invoices/export.xlsx': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/invoices/charges': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/invoices/:id': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/invoices/:id/invoice.pdf': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/credit-notes': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/credit-notes/export.xlsx': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/credit-notes/:id': 'any:sales.invoice.create|sales.invoice.correct.approve|sales.invoice.cancel|money.receipt.create|report.view',
  '/receipts': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/receipts/export.xlsx': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/receipts/open-invoices': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/receipts/:id': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/receipts/:id/receipt.pdf': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/receivables': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/receivables/export.xlsx': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/customers/:id/statement.pdf': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/customers/:id/statement.xlsx': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/month-close': 'any:purchase.bill.create|money.receipt.create|sales.invoice.create',
  '/money/choices': 'any:money.receipt.create|money.payment.create|money.payment.approve',
  '/payments': 'any:money.payment.create|money.payment.approve|purchase.bill.approve',
  '/payments/export.xlsx': 'any:money.payment.create|money.payment.approve|purchase.bill.approve',
  '/payments/due': 'any:money.payment.create|money.payment.approve|purchase.bill.approve',
  '/payments/:id': 'any:money.payment.create|money.payment.approve|purchase.bill.approve',
  '/payments/:id/advice.pdf': 'any:money.payment.create|money.payment.approve|purchase.bill.approve',
  '/customers/:id/360': 'customer.view',
  '/settings/all-data.xlsx': 'owner',
  '/gst-check': 'any:purchase.bill.create|purchase.bill.approve',
  '/gst-check/export.xlsx': 'any:purchase.bill.create|purchase.bill.approve',
  // Phase 5: branches, plate nesting, the customer's own material.
  '/branches': 'any:stock.view|sales.delivery.create|purchase.receive|stock.rack.manage|company.settings',
  '/branch-transfers': 'any:sales.delivery.create|stock.view|report.view',
  '/branch-transfers/export.xlsx': 'any:sales.delivery.create|stock.view|report.view',
  '/branch-transfers/bars': 'sales.delivery.create',
  '/branch-transfers/:id': 'any:sales.delivery.create|stock.view|report.view',
  '/branch-transfers/:id/transfer.pdf': 'any:sales.delivery.create|stock.view|report.view',
  '/nests': 'any:stock.cut|stock.view|sales.order.create',
  '/nests/export.xlsx': 'any:stock.cut|stock.view|sales.order.create',
  '/nests/choices': 'stock.cut',
  '/nests/:id': 'any:stock.cut|stock.view|sales.order.create',
  '/customer-material': 'any:sales.delivery.create|stock.cut|sales.invoice.create|report.view',
  '/customer-material/export.xlsx': 'any:sales.delivery.create|stock.cut|sales.invoice.create|report.view',
  // Stock control (Phase 5b): read by whoever sees stock.
  '/stock-adjustments': 'stock.view',
  '/stock-adjustments/export.xlsx': 'stock.view',
  '/stock-control/bar': 'stock.view',
  '/rack-moves': 'stock.view',
  '/stock-counts': 'stock.view',
  '/stock-counts/export.xlsx': 'stock.view',
  '/stock-counts/:id': 'stock.view',
  '/stock-report': 'stock.view',
  '/stock-report/export.xlsx': 'stock.view',
  '/scrap': 'stock.view',
  '/reports': 'any:report.view|report.profit.view',
  '/reports/:name': 'any:report.view|report.profit.view',
  '/reports/:name/export.xlsx': 'any:report.view|report.profit.view',
  '/reports/:name/report.pdf': 'any:report.view|report.profit.view',
  '/reports/morning-summary': 'report.view',
  '/settings/money-stock': 'company.settings',
  '/purchase-bills/:id/job-work': 'any:purchase.bill.create|purchase.bill.approve',
  '/collections': 'any:money.receipt.create|sales.invoice.create|report.view',
  '/interest-claims/:id/working.pdf': 'any:money.receipt.create|sales.invoice.create|report.view',
  // Complaints (Phase 5c).
  '/complaints': 'any:sales.order.create|sales.delivery.create|sales.invoice.create|qc.mark|report.view',
  '/complaints/export.xlsx': 'any:sales.order.create|sales.delivery.create|sales.invoice.create|qc.mark|report.view',
  '/complaints/invoices': 'any:sales.order.create|sales.delivery.create|sales.invoice.create',
  '/complaints/:id': 'any:sales.order.create|sales.delivery.create|sales.invoice.create|qc.mark|report.view',
  // Job work (Phase 5d).
  '/job-work': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
  '/job-work/export.xlsx': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
  '/job-work/to-order': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
  '/job-work/at-vendor': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
  '/job-work/choices': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
  '/job-work/:id': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
  '/job-work-challans/:id/challan.pdf': 'any:purchase.order.create|purchase.receive|sales.order.create|report.view',
};

let t: TestApp;
const cookies: Record<string, string> = {};
let ids: { customer: number; vendor: number; product: number; grade: number };

beforeAll(async () => {
  t = await makeTestApp();
  const users: [string, string][] = [['owner', 'owner'], ['sales', 'sales'], ['stores', 'stores_dispatch'], ['cutting', 'cutting_operator'], ['viewer', 'view_only'], ['purchase', 'purchase']];
  for (const [name, role] of users) {
    const u: DemoUser = await t.createUser({ fullName: `DEMO ${name}`, email: `${name}@example.test`, roles: [role] });
    cookies[name] = await t.login(u);
  }
  // Records to ask for (setup, nobody acting).
  await t.pool.query(`INSERT INTO erp.hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', 1, now())`);
  await t.pool.query(`INSERT INTO erp.grade (code, material_code) VALUES ('DEMO EN31', 'ALLOY')`);
  await t.pool.query(`INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM erp.grade g, erp.hsn_code h`);
  const one = async (sql: string) => (await t.pool.query<{ id: number }>(sql)).rows[0]?.id ?? 1;
  ids = {
    customer: await one('SELECT 1 AS id'),
    vendor: await one('SELECT 1 AS id'),
    product: await one('SELECT id::int FROM erp.product LIMIT 1'),
    grade: await one('SELECT id::int FROM erp.grade LIMIT 1'),
  };
});
afterAll(() => t.close());

const get = (who: string, url: string) => t.request({ method: 'GET', url, cookie: cookies[who] });

describe('Permissions — every read and export is checked on the server (review, Codex P1)', () => {
  it('Permissions — every GET route of the server needs exactly the view permission written for it (role_permissions.md); a new read route must be added here', () => {
    const declared = Object.fromEntries(
      t.app.routeDeclarations
        .filter((r) => (Array.isArray(r.method) ? r.method : [r.method]).includes('GET') && !r.url.startsWith('/__'))
        .map((r) => [r.url, String(r.permission)]),
    );
    expect(declared).toEqual(READS);
  });

  it('Permissions — "everyone signed in" is used only where the owner decided so (lists, states, countries, tax and Tally masters)', () => {
    const open = Object.entries(READS).filter(([, p]) => p === EVERYONE_SIGNED_IN).map(([u]) => u.split('/')[1]);
    expect([...new Set(open)].sort()).toEqual(['charges', 'company', 'gst-ledgers', 'hsn-codes', 'lists', 'parties', 'stock-items', 'tally-ledgers']);
  });

  const refused = async (who: string, urls: string[]) => {
    for (const url of urls) expect((await get(who, url)).statusCode, `${who} ${url}`).toBe(403);
  };

  it('Customers — without customer.view (Purchase, Cutting operator): list, detail, export, checks and sales people → 403', async () => {
    for (const who of ['purchase', 'cutting']) await refused(who, ['/customers', `/customers/${ids.customer}`, '/customers/export.xlsx', '/customers/gstin-check?gstin=27AAACP1234Q1Z5', '/customers/check?name=x', '/lists/sales-people']);
    expect((await get('viewer', '/customers')).statusCode).toBe(200);
  });

  it('Vendors and transporters — without vendor.view (Cutting operator): list, detail, export, checks → 403', async () => {
    await refused('cutting', ['/vendors', '/vendors?transporters=1', `/vendors/${ids.vendor}`, '/vendors/export.xlsx', '/vendors/check?name=x']);
    expect((await get('viewer', '/vendors')).statusCode).toBe(200);
  });

  it('Products — without product.view: list, detail, export, choices of products and grades, shapes, materials → 403', async () => {
    await t.pool.query(`DELETE FROM erp.role_permission WHERE permission_key = 'product.view' AND role_id = (SELECT id FROM erp.role WHERE key = 'cutting_operator')`);
    try {
      await refused('cutting', ['/products', `/products/${ids.product}`, '/products/export.xlsx', '/products/choices', '/grades', `/grades/${ids.grade}`, '/grades/export.xlsx', '/grades/choices', '/shapes', '/materials']);
    } finally {
      await t.pool.query(`INSERT INTO erp.role_permission (role_id, permission_key) SELECT id, 'product.view' FROM erp.role WHERE key = 'cutting_operator'`);
    }
    expect((await get('cutting', '/products')).statusCode).toBe(200);
  });

  it('Approvals — someone who approves nothing (Sales, Stores) → 403; equivalents waiting → only grade.manage', async () => {
    await refused('sales', ['/approvals', '/grade-equivalents/waiting']);
    await refused('stores', ['/approvals']);
    expect((await get('owner', '/approvals')).statusCode).toBe(200);
  });

  it('Activity log and Histories — without activity.log.view (Sales): the log, its exports and every History → 403', async () => {
    await refused('sales', ['/activity-log', '/activity-log/tables', '/activity-log/export.xlsx', '/activity-log/export.pdf', `/customers/${ids.customer}/history`, `/vendors/${ids.vendor}/history`, `/products/${ids.product}/history`, `/grades/${ids.grade}/history`, '/shapes/history', '/hsn-codes/1/history', '/charges/1/history', '/stock-items/1/history', '/gst-ledgers/history', '/company/history']);
  });

  it('Imports — without master.import (Sales): past imports, templates and fields → 403', async () => {
    await refused('sales', ['/import-batches', '/imports/customers/template.xlsx', '/imports/products/template.xlsx', '/imports/customers/fields']);
  });

  it('Users and security — without user.view, role.manage, security.log.view, alerts.view (Sales): → 403', async () => {
    await refused('sales', ['/users', '/roles', '/roles/permissions', '/security-log', '/settings/office-login', '/alerts', '/numbering', '/settings/session-limits']);
  });

  it('Cheque copies — someone who neither approves bank accounts nor changes vendors (View only) → 403', async () => {
    await refused('viewer', ['/bank-documents/1/cheque.pdf']);
  });

  it('Purchase — without any purchase permission or report.view (Cutting operator): requisitions, orders, their exports, PDF, pickers and settings → 403', async () => {
    await refused('cutting', ['/requisitions', '/requisitions/1', '/requisitions/export.xlsx', '/requisitions/open-lines', '/purchase-orders', '/purchase-orders/1',
      '/purchase-orders/export.xlsx', '/purchase-orders/1/revisions/0', '/purchase-orders/1/order.pdf', '/purchase-orders/1/whatsapp', '/purchase-orders/vendor-choices',
      '/purchase-orders/defaults', '/purchase-orders/last-rate?productId=1', '/purchase/products', '/purchase-settings', '/purchase-settings/holidays']);
    // View only reads the register (report.view) but makes nothing and sees no rates (cost.view).
    expect((await get('viewer', '/purchase-orders')).statusCode).toBe(200);
    expect((await get('viewer', '/requisitions')).statusCode).toBe(200);
    await refused('viewer', ['/purchase-orders/1/order.pdf', '/purchase-orders/last-rate?productId=1', '/requisitions/open-lines', '/purchase/products']);
    // Sales raises requisitions and reads the register (report.view) but makes no orders.
    await refused('sales', ['/purchase-orders/vendor-choices', '/requisitions/open-lines', '/requisitions/1/history', '/purchase-orders/1/history', '/purchase-settings/history']);
    expect((await get('sales', '/requisitions')).statusCode).toBe(200);
  });

  it('Goods receipt and opening stock — without purchase.receive or report.view (Cutting operator) no GRNs; without opening_stock.approve or opening_stock.value.approve (Sales) no opening stock → 403', async () => {
    await refused('cutting', ['/grns', '/grns/1', '/grns/export.xlsx', '/grns/vendor-choices', '/grns/open-lines?vendorId=1', '/grns/defaults', '/grn-documents/1/weighbridge.pdf']);
    // Phase 3b2: return challans, the debit-note list, reversals and proposals follow the GRN register and requisitions;
    // the pickers of a return challan and an MTC need purchase.receive (View only reads but makes nothing).
    await refused('cutting', ['/vendor-returns', '/vendor-returns/1', '/vendor-returns/debit-note-pending', '/grn-reversals', '/vendor-returns/to-return', '/mtc/candidates?heat=H1', '/requisitions/proposals']);
    await refused('viewer', ['/vendor-returns/to-return', '/mtc/candidates?heat=H1']);
    // Owner, 17 Nov 2026: Sales receives goods but makes no return challan and attaches no MTC.
    await refused('sales', ['/vendor-returns/to-return', '/mtc/candidates?heat=H1']);
    for (const url of ['/vendor-returns', '/grn-reversals', '/requisitions/proposals', '/qc/bars', '/mtc']) expect((await get('viewer', url)).statusCode, url).toBe(200);
    // View only reads the GRN register (report.view) but receives nothing.
    expect((await get('viewer', '/grns')).statusCode).toBe(200);
    await refused('viewer', ['/grns/vendor-choices', '/grns/open-lines?vendorId=1', '/grns/defaults', '/grn-documents/1/weighbridge.pdf']);
    await refused('sales', ['/opening-stock', '/opening-stock/1', '/grns/1/history', '/racks/1/history', '/opening-stock/1/history']);
    // Opening stock (owner, 13 Nov 2026): Stores keeps the physical part, the Accounts head the value; Purchase neither.
    await refused('purchase', ['/opening-stock', '/opening-stock/1']);
    expect((await get('stores', '/opening-stock')).statusCode).toBe(200);
    // Stores reads only the opening-stock import, no other import.
    await refused('stores', ['/imports/customers/template.xlsx', '/imports/products/fields', '/import-batches']);
    // Stock is seen by every role (stock.view), the cutting operator included.
    for (const url of ['/stock', '/stock/rate-pending', '/racks']) expect((await get('cutting', url)).statusCode, url).toBe(200);
  });

  it('Tax, Tally and lists — everyone signed in reads them, as the owner decided (View only, Cutting operator: 200)', async () => {
    for (const who of ['viewer', 'cutting']) {
      for (const url of ['/hsn-codes', '/charges', '/tally-ledgers', '/gst-ledgers', '/stock-items', '/company', '/lists', '/parties/states']) {
        expect((await get(who, url)).statusCode, `${who} ${url}`).toBe(200);
      }
    }
  });
});
