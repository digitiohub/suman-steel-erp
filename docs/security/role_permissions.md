# What each role may do today

**Status:** first draft, Phase 1 step 1.2 · generated from the seed in `db/schema/002_auth.sql` on 12 October 2026 · for the owner to review

Every screen and action in the ERP sits behind a named permission, for example `customer.create`. A person has the permissions of their roles, and the server checks them on every request. The Owner has everything. Nothing is allowed unless a tick says so.

This table is the first draft. The owner can change it; until the *What each role may do* screen arrives (Phase 1, step 1.3), the developer changes the seed and this table together.

| Permission | What it allows | Owner | Accounts head | Accounts | Sales | Purchase | Stores & dispatch | Cutting operator | View only |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| **Users and security** | |  |  |  |  |  |  |  |  |
| `security.log.view` | Read the security log | ✓ | ✓ |  |  |  |  |  |  |
| `security.settings` | Office-only login: allowed addresses and per-user exceptions | ✓ |  |  |  |  |  |  |  |
| `user.manage` | Add users, assign roles, disable users, reset 2-step verification | ✓ |  |  |  |  |  |  |  |
| `user.view` | See the list of users | ✓ | ✓ |  |  |  |  |  |  |
| **Masters** | |  |  |  |  |  |  |  |  |
| `customer.create` | Add a customer | ✓ |  |  | ✓ |  |  |  |  |
| `customer.edit` | Change a customer | ✓ | ✓ |  | ✓ |  |  |  |  |
| `customer.view` | See customers | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ |
| `master.import` | Import masters from Excel or Tally | ✓ |  |  |  |  |  |  |  |
| `product.create` | Add a product | ✓ |  |  |  | ✓ |  |  |  |
| `product.edit` | Change a product | ✓ |  |  |  |  |  |  |  |
| `product.view` | See products and grades | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `vendor.create` | Add a vendor or transporter | ✓ |  |  |  | ✓ |  |  |  |
| `vendor.edit` | Change a vendor or transporter | ✓ | ✓ |  |  | ✓ |  |  |  |
| `vendor.view` | See vendors and transporters | ✓ | ✓ | ✓ |  | ✓ | ✓ |  | ✓ |
| **Purchase** | |  |  |  |  |  |  |  |  |
| `purchase.bill.approve` | Approve a purchase bill | ✓ | ✓ |  |  |  |  |  |  |
| `purchase.bill.create` | Enter a purchase bill | ✓ |  | ✓ |  | ✓ |  |  |  |
| `purchase.order.approve` | Approve a purchase order | ✓ |  |  |  |  |  |  |  |
| `purchase.order.create` | Make a purchase order | ✓ |  |  |  | ✓ |  |  |  |
| `purchase.receive` | Record goods received | ✓ |  |  |  | ✓ | ✓ |  |  |
| `purchase.requisition.create` | Raise a purchase requisition | ✓ |  |  |  | ✓ |  |  |  |
| **Sales** | |  |  |  |  |  |  |  |  |
| `sales.delivery.create` | Make a delivery challan | ✓ |  |  | ✓ |  | ✓ |  |  |
| `sales.invoice.cancel` | Cancel a sales invoice | ✓ | ✓ |  |  |  |  |  |  |
| `sales.invoice.create` | Make a sales invoice | ✓ |  | ✓ | ✓ |  |  |  |  |
| `sales.order.approve` | Approve a sales order or credit | ✓ | ✓ |  |  |  |  |  |  |
| `sales.order.create` | Make a sales order | ✓ |  |  | ✓ |  |  |  |  |
| `sales.quotation.create` | Make a quotation | ✓ |  |  | ✓ |  |  |  |  |
| **Money** | |  |  |  |  |  |  |  |  |
| `money.payment.approve` | Approve a vendor payment | ✓ | ✓ |  |  |  |  |  |  |
| `money.payment.create` | Prepare a vendor payment | ✓ | ✓ | ✓ |  |  |  |  |  |
| `money.receipt.create` | Record a customer receipt | ✓ | ✓ | ✓ |  |  |  |  |  |
| **Stock and cutting** | |  |  |  |  |  |  |  |  |
| `stock.adjust` | Write stock off or adjust it | ✓ |  |  |  |  |  |  |  |
| `stock.cut` | Record cutting and remnants | ✓ |  |  |  |  | ✓ | ✓ |  |
| `stock.view` | See stock | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **Reports** | |  |  |  |  |  |  |  |  |
| `report.profit.view` | See profit and margin reports | ✓ | ✓ |  |  |  |  |  |  |
| `report.view` | See operational reports | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ |
| **Tally** | |  |  |  |  |  |  |  |  |
| `tally.export` | Send vouchers to Tally | ✓ | ✓ | ✓ |  |  |  |  |  |

## Not in this table (kept for every logged-in person)

- Logging in and out, entering the 2-step code, using a recovery code, and changing one's own password.
- The home page, which shows nothing from the business.

## How to read it

- **Owner** — everything, always; cannot be changed.
- **Accounts head** — the checker: approves purchase bills, sales credit and vendor payments; sees profit reports and the security log; cannot add users.
- **Accounts** — enters bills, invoices, receipts and payments; cannot approve them (maker–checker).
- **Sales** — customers, quotations, orders, challans and invoices; cannot approve credit or cancel an invoice.
- **Purchase** — vendors, requisitions, purchase orders, goods receipt, purchase bills; cannot approve them.
- **Stores & dispatch** — goods receipt, delivery challans, cutting records; no money.
- **Cutting operator** — stock and cutting records only.
- **View only** — looks, never changes.
