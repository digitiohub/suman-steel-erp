# What each role may do — owner-approved (12 Oct 2026, changed 24, 25 and 28 Oct, 13 and 17 Nov 2026)

Agreed by the owner on the *Role Permissions Review* page. Owners (three) always have every permission; one Owner may approve their own action. Everything not ticked is denied. Approvals are always by a different person from the maker, except Owners.

| Permission | What it allows | Owner | Accounts head | Accounts | Sales | Purchase | Stores & dispatch | Cutting operator | View only |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| **Users and security** | | |  |  |  |  |  |  |  |
| `user.manage` | Add users, choose their roles, disable them, reset 2-step verification | ✓ |  |  |  |  |  |  |  |
| `user.view` | See the list of users | ✓ | ✓ |  |  |  |  |  |  |
| `role.manage` | Change what each role may do | ✓ |  |  |  |  |  |  |  |
| `security.log.view` | See the security log: logins, failed logins, lock-outs | ✓ | ✓ |  |  |  |  |  |  |
| `security.settings` | Office-only login: allowed internet addresses and exceptions | ✓ |  |  |  |  |  |  |  |
| `alerts.view` | See Owner alerts (lock-outs, outside-office logins, low margin, new products) | ✓ |  |  |  |  |  |  |  |
| `activity.log.view` | See the activity log: who changed what, with old and new values | ✓ | ✓ |  |  |  |  |  |  |
| `company.settings` | Company settings (name, round-off ledger, rate-wise GST ledgers); record the CA's confirmation of a charge, or reopen it with a reason | ✓ |  |  |  |  |  |  |  |
| **Masters** | | |  |  |  |  |  |  |  |
| `customer.view` | See customers | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ |
| `customer.create` | Add a customer | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `customer.edit` | Change a customer | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `customer.credit.override` | Let an order or challan go over the credit limit; release a credit hold | ✓ | ✓ |  |  |  |  |  |  |
| `vendor.view` | See vendors and transporters | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |
| `vendor.create` | Add a vendor or transporter | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `vendor.edit` | Change a vendor or transporter | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `vendor.bank.approve` | Approve a new or changed vendor bank account before any payment | ✓ |  |  |  |  |  |  |  |
| `product.view` | See products, grades and sizes | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `product.create` | Add a product or size (Owner gets an alert) | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `product.edit` | Change a product (density, HSN, reorder level, Tally link) | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `grade.manage` | Add grades (code, material, DIN number, aliases) and materials; approve or withdraw equivalent grades | ✓ |  |  |  |  |  |  |  |
| `tax.edit` | Add HSN/SAC codes and propose GST rates with a date; charges (until the CA confirms them); Tally stock items; pick the Tally ledger of each GST head | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `tax.approve` | Verify HSN/SAC codes and make proposed GST rates usable; confirm the Tally ledger picked for each GST, TDS and TCS head (posting waits until it is confirmed) | ✓ | ✓ |  |  |  |  |  |  |
| `master.import` | Import masters from Excel or Tally | ✓ | ✓ |  |  |  |  |  |  |
| `master.approve` | Approve making a blocked or inactive vendor active again; correct a GSTIN typed wrongly before the party is used; mark a customer or vendor "Replaced by" another | ✓ | ✓ |  |  |  |  |  |  |
| `master.list.manage` | Add, rename or deactivate entries of the editable lists: customer categories, contact designations, vendor types | ✓ | ✓ |  |  |  |  |  |  |
| **Purchase** | | |  |  |  |  |  |  |  |
| `purchase.requisition.create` | Raise a purchase requisition (no approval needed for now) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `purchase.order.create` | Make and confirm a purchase order | ✓ |  |  |  | ✓ |  |  |  |
| `purchase.order.approve` | Approve a purchase order above your value limit | ✓ |  |  |  |  |  |  |  |
| `purchase.receive` | Record goods received (GRN) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |
| `vendor_return.create` | Make a return challan that sends rejected bars back to their vendor | ✓ |  |  |  | ✓ | ✓ |  |  |
| `mtc.attach` | Attach a mill test certificate (MTC) to its heat number and the bars of that heat | ✓ |  |  |  | ✓ | ✓ |  |  |
| `grn.reversal.request` | Ask for a posted GRN to be reversed, with the reason (an Owner reverses it) | ✓ | ✓ |  |  | ✓ | ✓ |  |  |
| `purchase.grn.reverse` | Reverse a wrong GRN (only if no bar from it is sold or cut) | ✓ |  |  |  |  |  |  |  |
| `grn.weight.post_with_difference` | Post a GRN whose weight is above the tolerance (up to the upper limit), with a reason and the weighbridge photo | ✓ | ✓ |  |  |  | ✓ |  |  |
| `grn.weight.review` | Mark a weight difference Accepted or Claim from vendor; approve a GRN above the upper limit | ✓ |  |  |  |  |  |  |  |
| `purchase.bill.create` | Enter a purchase bill | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `purchase.bill.approve` | Approve a purchase bill (never the person who entered it) | ✓ | ✓ |  |  |  |  |  |  |
| **Sales** | | |  |  |  |  |  |  |  |
| `sales.quotation.create` | Make and send a quotation (low margin only alerts the Owner) | ✓ |  | ✓ | ✓ |  |  |  |  |
| `sales.enquiry.create` | Record enquiries, calls and follow-ups | ✓ |  | ✓ | ✓ |  |  |  |  |
| `sales.settings.edit` | Change the sales settings: terms, rough-size allowance, M&G processes, margin limit | ✓ |  |  |  |  |  |  |  |
| `sales.rfq.create` | Ask vendors for rates (RFQ), enter their replies and choose one | ✓ |  | ✓ | ✓ | ✓ |  |  |  |
| `sales.order.create` | Make and confirm a sales order (no approval needed) | ✓ |  | ✓ | ✓ |  |  |  |  |
| `sales.delivery.create` | Make a delivery challan | ✓ |  | ✓ | ✓ | ✓ |  |  |  |
| `sales.invoice.create` | Post a sales invoice (same number as its challan) | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `sales.invoice.correct.approve` | Approve a wording or HSN correction on a posted invoice | ✓ | ✓ |  |  |  |  |  |  |
| `sales.invoice.cancel` | Cancel a sales invoice, with a reason | ✓ | ✓ |  |  |  |  |  |  |
| **Money** | | |  |  |  |  |  |  |  |
| `money.receipt.create` | Record a customer receipt | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `money.payment.create` | Prepare a vendor payment | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `money.payment.approve` | Approve a vendor payment | ✓ |  |  |  |  |  |  |  |
| **Stock and cutting** | | |  |  |  |  |  |  |  |
| `stock.view` | See stock quantities (bars, remnants, kg) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `stock.cut` | Record cutting, weighing and remnants | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `stock.adjust.enter` | Enter a stock adjustment with a reason | ✓ | ✓ |  |  |  |  |  |  |
| `stock.adjust.approve` | Approve a stock adjustment above your limit | ✓ |  |  |  |  |  |  |  |
| `opening_stock.approve` | Enter, import and approve the physical opening stock: pieces, sizes, weights, racks, old marking | ✓ |  |  |  |  | ✓ |  |  |
| `opening_stock.value.approve` | Enter and approve the value of opening stock (rate per kg of each item) | ✓ | ✓ |  |  |  |  |  |  |
| `stock.rack.manage` | Add racks to the rack list, rename or deactivate them | ✓ | ✓ |  |  |  | ✓ |  |  |
| `qc.mark` | Quality check: pick a bar by its number and mark it Accepted, QC hold, Rejected or Sample, with a reason | ✓ |  |  |  |  | ✓ |  |  |
| `qc.release` | Release a bar from QC hold, Rejected or Samples to Main stock, with a reason (the Owners are alerted) | ✓ |  |  |  |  | ✓ |  |  |
| **Costs, reports and Tally** | | |  |  |  |  |  |  |  |
| `cost.view` | See purchase rates, landed cost and stock value (no margins) | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `margin.view` | See margins on quotations, orders and invoices | ✓ |  |  |  |  |  |  |  |
| `report.profit.view` | See profit and margin reports | ✓ |  |  |  |  |  |  |  |
| `report.view` | See operational reports (registers, ageing, stock) | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ |
| `tally.export` | See what was sent to Tally and resend errors | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |

## Decisions recorded with the table

- `role.manage` — New: the grid screen you asked for. Owner only.
- `security.log.view` — Decided: Accounts head and Owners.
- `alerts.view` — New in step 1.3. With three Owners, every Owner sees the alerts.
- `activity.log.view` — New in step 1.3. Suggested: Owners and Accounts head.
- `customer.credit.override` — Decided: Accounts head and Owners.
- `vendor.bank.approve` — Added as you decided: Accounts head or Owner. **Changed 24 Oct 2026: Owners only.** An account entered by an Owner is approved by a different Owner.
- `master.approve` — New, 24 Oct 2026: a blocked or inactive vendor is made active again only with the approval of an Owner or the Accounts head (like customers, V06), and a GSTIN typed wrongly is corrected by them, with a reason, before the party is used on any document.
- `customer.credit.override` — 24 Oct 2026: the Accounts head may also release a credit hold, with a reason (C08).
- `master.list.manage` — New, 25 Oct 2026: the *Lists* screen under Administration. The owner decided that the Owner and the Accounts head add, rename or deactivate entries of the editable lists; an entry is never deleted, and every change is in the activity log. Everyone signed in sees the lists, because the forms pick from them.
- `product.edit` — Decided: Accounts head, Accounts, Sales and Purchase; every change alerts the Owners.
  - Owner's note: Owner gets alerts
- `grade.manage` — **New, 28 Oct 2026 (step 2b2), approved by the owner on 28 Oct 2026:** blueprint P03 says "only the owner adds new grades", and no permission in this table covered it, so this one is added for the Owners only. It also covers the materials (P07: an Owner may add a material, with its density), the other spellings of a grade (EN-31, 535A99 …) and approving or withdrawing equivalent grades (P04). Anyone who may add a product (`product.create`) may *propose* two grades as equivalent; an Owner approves. You can tick it for another role later on the *What each role may do* screen.
- `tax.edit` — New. GST rate changes are entered here with an effective date. **Changed 25 Oct 2026 (step 2b1):** the owner decided that Sales and Accounts also add and verify HSN/SAC codes and rates, with the Accounts head and the Owners ("we can assign role permission later also" — the *What each role may do* screen). The same permission covers charges until the CA confirms them, Tally stock items, and picking the Tally ledger of each GST head.
- `tax.approve` — New, 25 Oct 2026 (step 2b1): confirming the Tally ledger of each GST, TDS and TCS head stays with the Owners and the Accounts head. Posting in later phases is refused until a head is confirmed (G12). **Changed 26 Oct 2026:** verifying an HSN/SAC code and making a proposed GST rate usable also need `tax.approve`, because a wrong verified rate goes onto invoices. Sales and Accounts (`tax.edit`) add codes and propose rates.
- `company.settings` — New, 25 Oct 2026 (step 2b1), Owners only: the company settings (company name, round-off ledger, whether GST ledgers are kept rate-wise; the GSTIN itself comes from setup and is never typed by staff, G01), and recording the CA's confirmation of a charge or reopening it with a reason (G08).
- `purchase.requisition.create` — You decided: no approval while Owners do the buying. Stores can raise it too, as in the blueprint.
- `purchase.grn.reverse` — Added as you decided: Owner only.
- `sales.quotation.create` — You decided: no approval for low margin, only an alert to the Owner.
- `sales.enquiry.create`, `sales.settings.edit` — New, Phase 4a1 (Phase 4 plan, 24 Nov 2026): Owners, Accounts and Sales record enquiries and follow-ups; only Owners change the sales settings.
- `sales.rfq.create` — New, Phase 4a2 (owner, 28 Nov 2026): Owners, Accounts, Sales and Purchase ask vendors or brokers for rates, enter the replies and choose one. The rates and the landed cost also need `cost.view`; margins stay with `margin.view`. Purchase does not see the customer on an RFQ (it may not read enquiries).
- `sales.order.create` — You decided: Sales confirms orders themselves.
- `sales.delivery.create` — Decided: Stores only weighs and dispatches; Accounts, Sales and Purchase make the challan.
- `sales.invoice.create` — Decided: when a challan is posted and its sales order has rates, a draft invoice with the same number is made automatically; Accounts checks and posts it.
  - Owner's note: If Sales order has rates mentioned, Invoice can be automatically made but kept as a draft, when the challan is posted, for Accounts to check and post.
- `sales.invoice.correct.approve` — Example: invoice 1241 is posted with HSN 7224 instead of 7228, or the customer's PO number is mistyped. Nothing about money changes, so the invoice is corrected with a reason and approval, and the old version is kept. A change in rate, quantity or amount is never corrected this way; it needs a credit or debit note.
  - Owner's note: Please give an example to underdstand
- `money.payment.approve` — Decided: Owners only.
- `stock.adjust.enter` — Split as you decided: Stores enters, the Owner approves above the limit (or the Owner adjusts directly).
- `stock.adjust.approve` — Owner only.
- `cost.view` — Decided: Sales and Purchase are coordinators, so they may see purchase rates and stock value. Margins stay Owners only.
  - Owner's note: Margins of any type should be visible to only owners.
- `margin.view` — From your note: margins of any type are visible only to Owners.
  - Owner's note: No one else other than Owners

## Changes to earlier blueprint rules (12 Oct 2026)

- E12: a low-margin quotation needs no approval; Owners get an alert.
- R rules: purchase requisitions need no approval while the Owners do the buying; a Purchase head role comes later.
- Three Owners: each has their own login; any one Owner may approve, including their own action.
- Margins and profit (margin.view, report.profit.view): Owners only. Purchase rates and stock value (cost.view): Accounts head, Accounts, Sales and Purchase (coordinators).
- Stores & dispatch weigh and dispatch; Accounts, Sales and Purchase make delivery challans.
- Invoice from challan: when a challan is posted and its sales order has rates, a draft invoice with the same number is made automatically; Accounts checks and posts it.
- Blank or reserved challan numbers: not built now (numbers are taken when a challan is posted). Revisit with the CA if needed.

## Changes of 24 Oct 2026

- Vendor bank accounts: approved only by an Owner, and never by the person who entered the account — not even an Owner (another of the three Owners approves).
- Vendors made active again: approved by an Owner or the Accounts head (`master.approve`), never by the person who asked; an Owner's own change applies at once — the same as customers (C07).
- Credit hold: the Accounts head may also release it, with a reason (C08).
- GSTIN typed wrongly: corrected by an Owner or the Accounts head (`master.approve`), with a reason, only before the party is used on any document. Only for a registered party.
- "Replaced by" (second answer of 24 Oct 2026): marked only by an Owner or the Accounts head (`master.approve`), with a reason, logged. Others see the button disabled with "Ask an Owner or the Accounts head". An unregistered customer who later registers is handled the same way: add the registered customer, mark the old one "Replaced by".

## Changes of 25 Oct 2026

- Editable lists (customer categories, contact designations, vendor types): changed by an Owner or the Accounts head (`master.list.manage`, the only new permission), on the *Lists* screen.
- Copy of a vendor's cancelled cheque or bank letter: opened only by those who approve bank accounts (`vendor.bank.approve`, Owners) and by the person who attached it. Every opening is in the activity log. No new permission: attaching it is part of entering the account (`vendor.edit`).
- A customer's sales person is chosen from the active ERP users by anyone who may change the customer (`customer.edit`).

## Changes of 25 Oct 2026 — step 2b1 (HSN/GST, charges and Tally ledgers)

- `tax.edit` now also for Accounts and Sales (owner's answer): HSN/SAC codes are created, and GST rates proposed, by the Owner, the Accounts head, Accounts and Sales. This differs from the prototype note in blueprint G04 ("only the owner creates codes"); the owner's answer wins.
- New `tax.approve` (Owners, Accounts head): confirm the GST ledger mapping.
- New `company.settings` (Owners): company settings, and the CA's confirmation of a charge (or reopening it with a reason).
- Everyone signed in sees HSN codes, charges, Tally ledgers, stock items, the GST ledger mapping and the company settings: later forms pick from them.

## Changes of 26 Oct 2026 — step 2b1, owner's answers

- Verifying an HSN/SAC code, and making a proposed GST rate line usable, moved from `tax.edit` to `tax.approve` (Owners, Accounts head): a wrong verified rate goes onto invoices, so a senior person decides. Sales and Accounts still add codes and propose rate lines.
- Withdrawing a GST rate line (with a reason, only while no document uses it): Owners only. Logged.
- Importing charges with the CA's confirmation already filled in: only those who may record it on screen (`company.settings`, Owners).

## Changes of 28 Oct 2026 — step 2b2 (grades and products)

- New `grade.manage`, Owners only (**approved by the owner, 28 Oct 2026**): add grades and their spellings, add a material, approve or withdraw equivalent grades. Importing grades needs it too (besides `master.import`).
- `product.create` (unchanged) also lets a person *propose* two grades as equivalent (an Owner approves) and import products (with `master.import`).
- The minimum usable length of each shape (RM02) is an Owner setting: `company.settings`.
- Materials, grades, shapes and products are seen with `product.view` (every role has it today), checked by the server on every read and export.

## Reads are checked on the server too (28 Oct 2026)

Every list, record page, Excel or PDF export, picker and History asks the server for its view permission from this table: customers `customer.view`; vendors and transporters `vendor.view`; products, grades, shapes and materials `product.view`; users and roles `user.view`; the activity log and every History `activity.log.view`; imports `master.import`; the security log, alerts, office login, numbering and session limits as in the table. The Approvals screen opens only for someone who approves something (`customer.credit.override`, `vendor.bank.approve`, `master.approve` or `grade.manage`); a cheque copy only for `vendor.bank.approve` holders and the person who attached it. Taking a view permission away on *What each role may do* therefore stops the reads as well, not only the menu entry.

Open to everyone signed in, by the decisions recorded above: the editable lists, states and countries (the forms pick from them), and the HSN/SAC codes, charges, Tally ledgers, stock items, GST ledger mapping and company settings (step 2b1). There is no separate view permission for these; if you want one, say so and it is a small change.

## Changes of 15 Nov 2026 — step 3b1, with the owner's answers of 13 Nov 2026

Five permissions for goods receipt, weights, racks and opening stock, as the owner decided (13 Nov 2026):

- `grn.weight.post_with_difference` — **Stores & dispatch, Owners, Accounts head.** Q05: a weight above the tolerance (vendor's weight or calculated weight) but within the upper limit is posted with a reason and the weighbridge photo; the stock can be used, and an Owner alert is raised at once.
- `grn.weight.review` — **Owners.** Mark a weight difference *Accepted* or *Claim from vendor* (with a note — listed for the purchase bill / debit note in step 3c, D03), and approve a GRN whose weight is above the upper limit before it is posted.
- `opening_stock.approve` — **Stores & dispatch, Owners.** N11: the physical part of opening stock — pieces, sizes, lengths, weights, racks, old marking — entered or imported and approved by Stores.
- `opening_stock.value.approve` — **Accounts head, Owners.** N11: the value part — the rate per kg of each item — entered and approved; until then the pieces are in stock as "Rate pending".
- `stock.rack.manage` — **Owners, Accounts head, Stores & dispatch** (Q11, as built).
- The owner's own names are kept; permission names may now have an underscore in any part (`opening_stock.approve`).
- The earlier proposals `purchase.weight.approve` (a different person approves the weight) and `stock.opening.approve` are replaced by these.
- No new permission for the rest, which existing ones already cover: recording and posting a GRN, and adding its bars, is `purchase.receive`; accepting goods above the order up to the first limit is `purchase.order.create` (Purchase, Owners), above it an Owner (O14); closing the balance of one order line when less arrived is `purchase.order.create` (Purchase, Owners); receiving without a purchase order is approved by an Owner, `purchase.order.approve` (N03); stock enquiry is `stock.view`, its value only with `cost.view`; GRN lists and pages need `purchase.receive` or `report.view`.

## Changes of 17 Nov 2026 — step 3b2, with the owner's answers of 17 Nov 2026

Two permissions for the quality check, as the owner decided (17 Nov 2026):

- `qc.mark` — **Stores & dispatch, Owners.** Q08: QC is done on one bar, picked by its own number (typed from the number painted on the bar end, or its old marking): Accepted, QC hold (→ location "QC hold"), Rejected (→ "Rejected — return to vendor") or Sample (→ "Samples", N07), with a reason (Accepted needs none). Never by a row's position in a list.
- `qc.release` — **Stores & dispatch, Owners.** Q09, N07: a bar on QC hold, a sample, or a bar rejected by mistake goes back to Main stock only with a reason, on the version of the bar the person saw. When anyone who is not an Owner releases a bar, the Owners get an alert with the bar number, product, reason and who (the database writes it, so it cannot be skipped).
- `vendor_return.create` — **Stores & dispatch, Purchase, Owners** (owner's answer, 17 Nov 2026). Q10: the return challan that sends rejected bars back to their vendor. Not Sales or Accounts.
- `mtc.attach` — **Stores & dispatch, Purchase, Owners** (owner's answer, 17 Nov 2026). Q07, O08: attach the MTC to its heat and link it to the bars of that heat.
- `grn.reversal.request` — **Stores & dispatch, Purchase, Accounts head, Owners** (owner's answer, 17 Nov 2026). N08: ask for a posted GRN to be reversed, with the reason. Reversing it, or refusing the request, stays `purchase.grn.reverse` (Owners).
- Turning proposed requisitions into a draft requisition is `purchase.requisition.create` (no new permission).
- Reads: the QC lists, a bar's QC page and the MTCs need `stock.view` (every role); opening an MTC file is in the activity log. Return challans, the "debit note pending" list and GRN reversals need `purchase.receive` or `report.view`, like the GRN register; rates and values in them only with `cost.view`. The pickers of a return challan and an MTC need `vendor_return.create` and `mtc.attach`. The proposed requisitions are read by whoever reads requisitions.
