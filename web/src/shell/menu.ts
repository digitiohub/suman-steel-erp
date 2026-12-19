// The side menu, the page headings and the module tabs, in one place (Step 2d).
//
// Groups follow the prototype's order (Sales, Purchase, Inventory, Processing, Logistics, Masters, Quality,
// Reports, Documents, …, Control centre, Accounts / Tax, Administration), but a group appears only when one of
// its modules is built: today Sales, Purchase, Logistics, Masters, Control centre, Accounts / Tax and Administration.
// Showing an item is only a convenience: the server checks the permission on every request.

import type { Me } from '../api';

export type Tone = 'red' | 'navy' | 'green' | 'gold' | 'violet' | 'teal' | 'orange';

export interface MenuItem {
  path: string;
  label: string;
  show: boolean;
  group?: string;
  icon: string;
  tone: Tone;
  /** One line under the page title. */
  about: string;
}

/** The prototype's group order; groups with no built module are simply absent. */
export const GROUP_ORDER = ['Sales', 'Purchase', 'Inventory', 'Logistics', 'Masters', 'Finance', 'Control centre', 'Accounts / Tax & compliance', 'Administration'] as const;

export function permissions(me: Me) {
  const can = (p: string) => me.user.isOwner || me.user.permissions.includes(p);
  // Purchase documents have no view permission of their own (docs/data-model/purchase.md, Q-3a-2): the server decides.
  const canReadRequisitions = can('purchase.requisition.create') || can('purchase.order.create') || can('purchase.order.approve') || can('report.view');
  const canReadOrders = can('purchase.order.create') || can('purchase.order.approve') || can('report.view');
  const canApprove = can('customer.credit.override') || can('vendor.bank.approve') || can('master.approve') || can('grade.manage');
  const canPurchaseSettings = can('purchase.order.create') || can('purchase.order.approve') || can('company.settings');
  // Phase 3b1: the GRN register is a report too (report.view); racks are seen by whoever receives or sees stock.
  const canReadGrns = can('purchase.receive') || can('report.view');
  const canReadRacks = can('stock.view') || can('purchase.receive') || can('stock.rack.manage');
  // Opening stock (owner, 13 Nov 2026): Stores keeps the physical part, the Accounts head (or an Owner) the value.
  const canOpening = can('opening_stock.approve') || can('opening_stock.value.approve');
  // Phase 3c: bills, transporter bills and debit notes show money: read by whoever enters or approves them (RP10).
  const canReadBills = can('purchase.bill.create') || can('purchase.bill.approve');
  // The Tally link: whoever may see what was sent to Tally, and the Owners (company settings).
  const canTally = can('tally.export') || can('company.settings');
  // Phase 4a1: enquiries and follow-ups; the sales settings are also read by the Accounts head.
  const canReadSales = can('sales.enquiry.create') || can('sales.quotation.create');
  const canSalesSettings = canReadSales || can('sales.settings.edit') || can('sales.invoice.correct.approve');
  // Phase 4b: who makes, allows, sends out or cuts for an order (Stores sees no rate).
  const canReadSalesOrders = ['sales.order.create', 'customer.credit.override', 'sales.delivery.create', 'stock.cut'].some(can);
  const canCutting = can('stock.cut') || can('stock.view') || can('sales.order.create');
  const canChallans = can('sales.delivery.create') || can('sales.invoice.create') || can('sales.order.create') || can('report.view');
  const canInvoices = can('sales.invoice.create') || can('sales.invoice.correct.approve') || can('sales.invoice.cancel') || can('money.receipt.create') || can('report.view');
  const canReceipts = can('money.receipt.create') || can('sales.invoice.create') || can('report.view');
  // A05: closing a month is for those who enter money, bills or invoices to see; the Accounts head closes it.
  const canMonths = can('purchase.bill.create') || can('money.receipt.create') || can('sales.invoice.create');
  const canPayments = can('money.payment.create') || can('money.payment.approve') || can('purchase.bill.approve');
  const canJobWork = can('purchase.order.create') || can('purchase.receive') || can('sales.order.create') || can('report.view');
  const canReadBranches = can('stock.view') || can('sales.delivery.create') || can('purchase.receive') || can('stock.rack.manage') || can('company.settings');
  const canReadTransfers = can('sales.delivery.create') || can('stock.view') || can('report.view');
  const canOwnMaterial = can('sales.delivery.create') || can('stock.cut') || can('sales.invoice.create') || can('report.view');
  const canComplaints = can('sales.order.create') || can('sales.delivery.create') || can('sales.invoice.create') || can('qc.mark') || can('report.view');
  return { can, canReadRequisitions, canReadOrders, canApprove, canPurchaseSettings, canReadGrns, canReadRacks, canOpening, canReadBills, canTally, canReadSales, canReadSalesOrders, canSalesSettings, canCutting, canChallans, canInvoices, canReceipts, canPayments, canMonths, canJobWork, canComplaints, canReadBranches, canReadTransfers, canOwnMaterial };
}

export function menuItems(me: Me): MenuItem[] {
  const { can, canReadRequisitions, canReadOrders, canApprove, canPurchaseSettings, canReadGrns, canReadRacks, canOpening, canReadBills, canTally, canReadSales, canReadSalesOrders, canSalesSettings, canCutting, canChallans, canInvoices, canReceipts, canPayments, canMonths, canJobWork, canComplaints, canReadBranches, canReadTransfers, canOwnMaterial } = permissions(me);
  const owner = me.user.isOwner;
  const fromExcel = 'Check the file first; only the green rows are imported.';
  return [
    { path: '/dashboard', label: 'Dashboard', show: true, icon: 'dashboard', tone: 'red', about: 'Your day at a glance: what is waiting and the main counts.' },

    { path: '/enquiries', label: 'Enquiries', show: canReadSales, group: 'Sales', icon: 'list', tone: 'navy', about: 'Every enquiry with its source: new, quoted, in negotiation, won or lost.' },
    { path: '/pipeline', label: 'Pipeline', show: canReadSales, group: 'Sales', icon: 'list', tone: 'gold', about: 'Every open enquiry on a board: new, quoted, negotiation, won, lost.' },
    { path: '/quotations', label: 'Quotations', show: can('sales.quotation.create'), group: 'Sales', icon: 'order', tone: 'red', about: 'Quotations to customers and prospects: kg, machining, cutting, GST and terms worked out; every sent version kept.' },
    { path: '/sales-orders', label: 'Sales orders', show: canReadSalesOrders, group: 'Sales', icon: 'order', tone: 'navy', about: 'Customer orders: credit checked when confirmed, amendments with a reason, bars kept, purchase orders made for them.' },
    { path: '/challans', label: 'Delivery challans', show: canChallans, group: 'Sales', icon: 'truck', tone: 'green', about: 'Pieces sent to the customer against confirmed orders; posting makes the invoice with the same number.' },
    { path: '/invoices', label: 'Sales invoices', show: canInvoices, group: 'Sales', icon: 'rupee', tone: 'navy', about: 'One invoice per challan, same number: checked by one person, posted by another.' },
    { path: '/credit-notes', label: 'Credit notes', show: canInvoices, group: 'Sales', icon: 'rupee', tone: 'orange', about: 'Money given back against a posted invoice: rate difference, short supply, returns.' },
    { path: '/complaints', label: 'Complaints', show: canComplaints, group: 'Sales', icon: 'alerts', tone: 'red', about: 'What customers report after delivery: inspection, credit note or free replacement, root cause and profit or loss.' },
    { path: '/follow-ups', label: 'My follow-ups', show: canReadSales, group: 'Sales', icon: 'activity', tone: 'green', about: 'Who to call today, and what was said last time.' },
    { path: '/rfqs', label: 'Vendor RFQ', show: can('sales.rfq.create'), group: 'Sales', icon: 'requisition', tone: 'green', about: 'Ask vendors and brokers for rates, and compare the true cost per kg.' },
    { path: '/sales-reports', label: 'Sales reports', show: canReadSales, group: 'Sales', icon: 'activity', tone: 'navy', about: 'Conversion, value per month, lost reasons, customers, sources and Google Ads, vendor replies.' },
    { path: '/sales-settings', label: 'Sales settings', show: canSalesSettings, group: 'Sales', icon: 'settings', tone: 'gold', about: 'Validity, terms, rough-size allowance, margin limit, and the machining and grinding processes.' },

    { path: '/requisitions', label: 'Requisitions', show: canReadRequisitions, group: 'Purchase', icon: 'requisition', tone: 'red', about: 'Ask Purchase to buy for stock; each requisition is ordered on a purchase order.' },
    { path: '/purchase-orders', label: 'Purchase orders', show: canReadOrders, group: 'Purchase', icon: 'order', tone: 'navy', about: 'Orders to vendors: draft, the Owner’s approval above the limit, sent, received.' },
    { path: '/requisitions/proposals', label: 'Proposed requisitions', show: canReadRequisitions, group: 'Purchase', icon: 'requisition', tone: 'orange', about: 'Products below their reorder level: tick them and make a draft requisition in one click.' },
    { path: '/purchase-bills', label: 'Purchase bills', show: canReadBills, group: 'Purchase', icon: 'order', tone: 'green', about: 'The vendor’s invoice against its GRNs: entered by one person, approved by another, then payable.' },
    { path: '/transporter-bills', label: 'Transporter bills', show: canReadBills, group: 'Purchase', icon: 'truck', tone: 'orange', about: 'The transporter’s own bill: its freight joins the cost of the bars it carried and is payable to the transporter.' },
    { path: '/debit-notes', label: 'Debit notes', show: canReadBills, group: 'Purchase', icon: 'rupee', tone: 'red', about: 'Money recovered from a vendor for bars sent back, a rate difference or a short weight.' },
    { path: '/purchase-settings', label: 'Purchase settings', show: canPurchaseSettings && !can('company.settings'), group: 'Purchase', icon: 'settings', tone: 'gold', about: 'Approval limit, usual terms and holidays used on purchase orders.' },

    { path: '/grns', label: 'Goods receipts', show: canReadGrns, group: 'Inventory', icon: 'receive', tone: 'green', about: 'Goods received against the vendor’s challan: each piece numbered, weighed and put on its rack.' },
    { path: '/cutting', label: 'Cutting', show: canCutting, group: 'Inventory', icon: 'shapes', tone: 'red', about: 'Confirmed order lines to cut: plan on a bar, release, weigh every piece — stock goes down at weighing.' },
    { path: '/nests', label: 'Plate layouts', show: canCutting, group: 'Inventory', icon: 'shapes', tone: 'teal', about: 'Parts of several orders laid out on one plate, cut and weighed together.' },
    { path: '/customer-material', label: 'Customer’s material', show: canOwnMaterial, group: 'Inventory', icon: 'receive', tone: 'violet', about: 'A customer’s own steel: received, cut for a charge and sent back; never part of our stock.' },
    { path: '/stock', label: 'Stock', show: can('stock.view'), group: 'Inventory', icon: 'boxes', tone: 'navy', about: 'What is in stock now, piece by piece: length, kg, location and rack.' },
    { path: '/qc', label: 'Quality check', show: can('stock.view'), group: 'Inventory', icon: 'approvals', tone: 'green', about: 'Check each bar by its number: Accepted, QC hold, Rejected or Sample; release a held bar with a reason.' },
    { path: '/vendor-returns', label: 'Return challans', show: canReadGrns, group: 'Inventory', icon: 'truck', tone: 'red', about: 'Rejected bars sent back to their vendor, and the bars waiting for a debit note.' },
    { path: '/mtc', label: 'MTC (test certificates)', show: can('stock.view'), group: 'Inventory', icon: 'list', tone: 'violet', about: 'The mill test certificate of each heat, linked to the bars of that heat.' },
    { path: '/rate-pending', label: 'Rate pending', show: can('stock.view'), group: 'Inventory', icon: 'rupee', tone: 'orange', about: 'Stock received against a draft order whose rate is not entered yet.' },
    { path: '/job-work', label: 'Job work', show: canJobWork, group: 'Inventory', icon: 'shapes', tone: 'violet', about: 'Machining and grinding by a vendor: job-work orders, challans, pieces at the vendor and back.' },
    { path: '/stock-control', label: 'Stock control', show: can('stock.view'), group: 'Inventory', icon: 'boxes', tone: 'orange', about: 'Write off, correct or move a bar with a reason; the Owner approves above the limit.' },
    { path: '/stock-counts', label: 'Physical count', show: can('stock.view'), group: 'Inventory', icon: 'list', tone: 'green', about: 'Count a rack: tick each bar found or missing; the Owner approves the differences.' },
    { path: '/stock-report', label: 'Stock reports', show: can('stock.view'), group: 'Inventory', icon: 'list', tone: 'navy', about: 'Stock by grade and shape with age, last movement and value; held, remnants, slow-moving.' },
    { path: '/racks', label: 'Racks', show: canReadRacks, group: 'Inventory', icon: 'rack', tone: 'teal', about: 'The racks pieces are put on, by warehouse and area.' },
    { path: '/opening-stock', label: 'Opening stock', show: canOpening, group: 'Inventory', icon: 'requisition', tone: 'gold', about: 'The stock already in the godown when the ERP starts: counted and approved by Stores, valued by the Accounts head.' },
    { path: '/import/opening-stock', label: 'Import opening stock', show: can('opening_stock.approve'), group: 'Inventory', icon: 'import', tone: 'green', about: `Load opening stock from an Excel file. ${fromExcel}` },

    { path: '/branch-transfers', label: 'Branch transfers', show: canReadTransfers, group: 'Logistics', icon: 'truck', tone: 'navy', about: 'Bars sent between our branches: kept, sent, on the way, taken in bar by bar.' },
    { path: '/branches', label: 'Branches', show: canReadBranches, group: 'Logistics', icon: 'company', tone: 'teal', about: 'Our godowns, with their address and GSTIN.' },
    { path: '/transporters', label: 'Transporters', show: can('vendor.view'), group: 'Logistics', icon: 'truck', tone: 'orange', about: 'Transport companies with their vehicles and freight contracts.' },

    { path: '/products', label: 'Products', show: can('product.view'), group: 'Masters', icon: 'product', tone: 'violet', about: 'Every product we buy and sell: grade, shape, size and weight.' },
    { path: '/customers', label: 'Customers', show: can('customer.view'), group: 'Masters', icon: 'customers', tone: 'navy', about: 'Every customer with plants, contacts, credit terms and GST details.' },
    { path: '/vendors', label: 'Vendors', show: can('vendor.view'), group: 'Masters', icon: 'vendors', tone: 'teal', about: 'Every supplier with contacts, bank accounts and GST details.' },
    { path: '/grades', label: 'Grades', show: can('product.view'), group: 'Masters', icon: 'grade', tone: 'gold', about: 'Steel grades and their equivalent names.' },
    { path: '/shapes', label: 'Shapes & materials', show: can('product.view'), group: 'Masters', icon: 'shapes', tone: 'green', about: 'Shapes and materials, and how each shape’s weight is worked out.' },
    { path: '/import/customers', label: 'Import customers', show: can('master.import'), group: 'Masters', icon: 'import', tone: 'green', about: `Load customers from an Excel file. ${fromExcel}` },
    { path: '/import/vendors', label: 'Import vendors', show: can('master.import'), group: 'Masters', icon: 'import', tone: 'green', about: `Load vendors from an Excel file. ${fromExcel}` },
    { path: '/import/grades', label: 'Import grades', show: can('master.import') && can('grade.manage'), group: 'Masters', icon: 'import', tone: 'green', about: `Load grades from an Excel file. ${fromExcel}` },
    { path: '/import/products', label: 'Import products', show: can('master.import') && can('product.create'), group: 'Masters', icon: 'import', tone: 'green', about: `Load products from an Excel file. ${fromExcel}` },

    { path: '/approvals', label: 'Approvals', show: canApprove, group: 'Control centre', icon: 'approvals', tone: 'green', about: 'Changes waiting for a second person: credit, bank accounts, masters, grade names.' },
    { path: '/alerts', label: 'Alerts', show: can('alerts.view'), group: 'Control centre', icon: 'alerts', tone: 'red', about: 'Locked accounts and logins tried from outside the office.' },
    { path: '/receipts', label: 'Receipts', show: canReceipts, group: 'Finance', icon: 'rupee', tone: 'green', about: 'Money from customers, applied to their invoices; what is left stays on account.' },
    { path: '/collections', label: 'Collections', show: canReceipts, group: 'Finance', icon: 'approvals', tone: 'orange', about: 'Reminders due today, promises to pay, post-dated cheques, write-offs, interest on late payment and the credit hold.' },
    { path: '/outstanding', label: 'Outstanding', show: canReceipts, group: 'Finance', icon: 'list', tone: 'red', about: 'What each customer still owes, by age, with the statement.' },
    { path: '/payments', label: 'Vendor payments', show: canPayments, group: 'Finance', icon: 'rupee', tone: 'gold', about: 'Bills due and payments to vendors: entered, approved by the Owner, paid.' },
    { path: '/months', label: 'Closing a month', show: canMonths, group: 'Finance', icon: 'approvals', tone: 'gold', about: 'Close a month in accounts: after that nothing is entered or changed with a date in it.' },
    { path: '/reports', label: 'Reports', show: can('report.view') || can('report.profit.view'), group: 'Finance', icon: 'list', tone: 'navy', about: 'Sales and purchase registers, GST cross-checks, ageing, stock by HSN, profit (Owners) and the morning summary.' },
    { path: '/tally', label: 'Tally connection', show: canTally, group: 'Finance', icon: 'ledger', tone: 'navy', about: 'Connect the ERP to TallyPrime: the connector’s key, which Tally company and ledgers, and TEST before Live.' },
    { path: '/tally/vouchers', label: 'Tally voucher queue', show: canTally, group: 'Finance', icon: 'rupee', tone: 'orange', about: 'Every posted bill, debit note, sales invoice, credit note, receipt and payment as a voucher: waiting, with the connector, in Tally or refused.' },
    { path: '/tally/reconciliation', label: 'ERP against Tally', show: canTally, group: 'Finance', icon: 'approvals', tone: 'green', about: 'What the ERP says you owe each vendor beside what Tally says on its ledger.' },
    { path: '/activity-log', label: 'Activity log', show: can('activity.log.view'), group: 'Control centre', icon: 'activity', tone: 'navy', about: 'Every change to a record: who, when and what changed. Nobody can edit it.' },

    { path: '/gst-check', label: 'GSTR-2B check', show: canReadBills, group: 'Accounts / Tax & compliance', icon: 'approvals', tone: 'green', about: 'What vendors filed on the GST portal beside the bills entered here.' },
    { path: '/hsn-codes', label: 'HSN / SAC codes', show: true, group: 'Accounts / Tax & compliance', icon: 'tax', tone: 'red', about: 'HSN and SAC codes with their GST rate from each date.' },
    { path: '/charges', label: 'Charges', show: true, group: 'Accounts / Tax & compliance', icon: 'rupee', tone: 'gold', about: 'Freight, packing and other charges, with their GST and Tally ledger.' },
    { path: '/tally-ledgers', label: 'Tally ledgers', show: true, group: 'Accounts / Tax & compliance', icon: 'ledger', tone: 'navy', about: 'Your ledger list from TallyPrime, and what is linked to each ledger.' },
    { path: '/gst-ledgers', label: 'GST ledgers', show: true, group: 'Accounts / Tax & compliance', icon: 'ledger', tone: 'teal', about: 'Which Tally ledger takes each GST head on purchases and sales.' },
    { path: '/stock-items', label: 'Tally stock items', show: true, group: 'Accounts / Tax & compliance', icon: 'boxes', tone: 'violet', about: 'Stock items as they are in TallyPrime, linked to our products.' },
    { path: '/import/hsn-codes', label: 'Import HSN codes', show: can('master.import'), group: 'Accounts / Tax & compliance', icon: 'import', tone: 'green', about: `Load HSN codes and rates from an Excel file. ${fromExcel}` },
    { path: '/import/charges', label: 'Import charges', show: can('master.import'), group: 'Accounts / Tax & compliance', icon: 'import', tone: 'green', about: `Load charges from an Excel file. ${fromExcel}` },
    { path: '/import/tally-ledgers', label: 'Import Tally ledgers', show: can('master.import'), group: 'Accounts / Tax & compliance', icon: 'import', tone: 'green', about: `Load the ledger list exported from TallyPrime. ${fromExcel}` },
    { path: '/import/stock-items', label: 'Import stock items', show: can('master.import'), group: 'Accounts / Tax & compliance', icon: 'import', tone: 'green', about: `Load stock items exported from TallyPrime. ${fromExcel}` },

    { path: '/settings', label: 'Settings', show: can('company.settings'), group: 'Administration', icon: 'settings', tone: 'navy', about: 'Every setting in one place: company, sales, purchase, money and stock limits.' },
    { path: '/company', label: 'Company settings', show: true, group: 'Administration', icon: 'company', tone: 'red', about: 'Our company’s name, GSTIN, state and other details.' },
    { path: '/users', label: 'Users & roles', show: can('user.view'), group: 'Administration', icon: 'users', tone: 'navy', about: 'Who may log in, their roles, 2-step verification and office access.' },
    { path: '/roles', label: 'What each role may do', show: can('role.manage'), group: 'Administration', icon: 'roles', tone: 'violet', about: 'The permissions of each role.' },
    { path: '/lists', label: 'Lists', show: can('master.list.manage'), group: 'Administration', icon: 'list', tone: 'teal', about: 'The short lists offered on forms, such as categories and vehicle types.' },
    { path: '/numbering', label: 'Numbering', show: owner, group: 'Administration', icon: 'numbering', tone: 'gold', about: 'How document numbers are made in each financial year.' },
    { path: '/session-limits', label: 'Session limits', show: owner, group: 'Administration', icon: 'session', tone: 'orange', about: 'How long a person stays logged in.' },
    { path: '/password', label: 'Change my password', show: true, group: 'Administration', icon: 'key', tone: 'navy', about: 'Choose a new password for your own login.' },
  ];
}

/** The menu item a page belongs to: the item itself, or the item whose path the page's path starts with. */
export function sectionOf(items: MenuItem[], path: string): MenuItem | undefined {
  // Home ("/") is not in the menu: the header logo opens it.
  // An item of its own wins over its parent ("/requisitions/proposals" before "/requisitions").
  const shown = items.filter((i) => i.show);
  return shown.find((i) => path === i.path) ?? shown.find((i) => path.startsWith(`${i.path}/`));
}

export interface ModuleTab {
  label: string;
  path: string;
  icon: string;
}

/**
 * The tabs under a module's heading (prototype: Dashboard, New, List, Card, Reports — as each module has them).
 * Only pages that exist and that this person may open. A record page adds its own tab, shown as the current one.
 * Tab names never repeat a menu name ("Customer list", not "Customers"), so each name points to one place.
 */
export function moduleTabs(me: Me, path: string): ModuleTab[] {
  const { can, canReadRequisitions, canReadOrders, canReadGrns, canOpening, canReadSales, canReadSalesOrders, canChallans, canReceipts, canPayments, canCutting, canReadTransfers, canOwnMaterial } = permissions(me);
  const imp = can('master.import');
  const mod = (base: string, list: [string, boolean], create: [string, boolean, string?], importPath: [string, boolean] | null) => ({
    base,
    tabs: [
      list[1] ? { label: list[0], path: base, icon: 'list' } : null,
      create[1] ? { label: create[0], path: create[2] ?? `${base}/new`, icon: 'plus' } : null,
      importPath && importPath[1] ? { label: 'Import from Excel', path: importPath[0], icon: 'import' } : null,
    ].filter((t): t is ModuleTab => t !== null),
  });
  const modules = [
    mod('/customers', ['Customer list', can('customer.view')], ['New customer', can('customer.create')], ['/import/customers', imp]),
    mod('/vendors', ['Vendor list', can('vendor.view')], ['New vendor', can('vendor.create')], ['/import/vendors', imp]),
    mod('/transporters', ['Transporter list', can('vendor.view')], ['New transporter', can('vendor.create')], null),
    mod('/products', ['Product list', can('product.view')], ['New product', can('product.create')], ['/import/products', imp && can('product.create')]),
    mod('/grades', ['Grade list', can('product.view')], ['New grade', can('grade.manage')], ['/import/grades', imp && can('grade.manage')]),
    mod('/enquiries', ['Enquiry list', canReadSales], ['New enquiry', can('sales.enquiry.create')], null),
    mod('/quotations', ['Quotation list', can('sales.quotation.create')], ['New quotation', can('sales.quotation.create')], null),
    mod('/sales-orders', ['Order list', canReadSalesOrders], ['New order', can('sales.order.create')], null),
    mod('/challans', ['Challan list', canChallans], ['New challan', can('sales.delivery.create')], null),
    mod('/nests', ['Layout list', canCutting], ['Lay out a plate', can('stock.cut')], null),
    mod('/customer-material', ['Material list', canOwnMaterial], ['Receive material', can('purchase.receive')], null),
    mod('/branch-transfers', ['Transfer list', canReadTransfers], ['New transfer', can('sales.delivery.create')], null),
    mod('/receipts', ['Receipt list', canReceipts], ['New receipt', can('money.receipt.create')], null),
    mod('/payments', ['Payment list', canPayments], ['New payment', can('money.payment.create')], null),
    mod('/requisitions', ['Requisition list', canReadRequisitions], ['New requisition', can('purchase.requisition.create')], null),
    mod('/purchase-orders', ['Order list', canReadOrders], ['New order', can('purchase.order.create')], null),
    mod('/grns', ['GRN list', canReadGrns], ['Receive goods', can('purchase.receive')], null),
    mod('/vendor-returns', ['Return challan list', canReadGrns], ['New return challan', can('vendor_return.create')], null),
    mod('/mtc', ['MTC list', can('stock.view')], ['Attach an MTC', can('mtc.attach')], null),
    mod('/opening-stock', ['Batch list', canOpening], ['Enter opening stock', can('opening_stock.approve')], ['/import/opening-stock', can('opening_stock.approve')]),
    mod('/hsn-codes', ['Code list', true], ['New code', can('tax.edit')], ['/import/hsn-codes', imp]),
    mod('/charges', ['Charge list', true], ['New charge', can('tax.edit')], ['/import/charges', imp]),
    mod('/tally-ledgers', ['Ledger list', true], ['', false], ['/import/tally-ledgers', imp]),
    mod('/stock-items', ['Item list', true], ['New item', can('tax.edit')], ['/import/stock-items', imp]),
  ];
  const found = modules.find((m) => path === m.base || path.startsWith(`${m.base}/`) || m.tabs.some((t) => t.path === path));
  // A module with a single page needs no tabs.
  return found && found.tabs.length > 1 ? found.tabs : [];
}
