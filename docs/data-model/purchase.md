# Purchase requisition and purchase order — design notes (step 3a)

**Status:** Phase 3, step 3a · 31 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/015_purchase.sql`](../../db/schema/015_purchase.sql) · tests in [`db/tests/015_purchase_test.sql`](../../db/tests/015_purchase_test.sql), `server/test/purchase.test.ts`, `server/test/readPermissions.test.ts`, upgrade tests `db/tests/upgrade/015_*` and `server/test/upgrade/015_purchase.test.ts`, browser flows `tools/e2e/purchase.spec.ts` · server code in `server/src/purchase/` and `server/src/routes/{requisitions,purchaseOrders}.ts` · screens in `web/src/screens/{Requisitions,PurchaseOrders}.tsx` · demo data in `db/tests/fixtures/demo_purchase.sql` · recordings in [`docs/screens/phase3a/`](../screens/phase3a/)
**Rules:** R01, R02, R05–R07, O01–O16 ([`Purchase.md`](../blueprint/Purchase.md)); V05, V06, V09, P09, P10, P12, P13, G05, G13 ([`Masters.md`](../blueprint/Masters.md))

## Owner's answers of 12 Nov 2026 (step 2r1, migration 017)

**Files:** [`db/schema/017_po_followups.sql`](../../db/schema/017_po_followups.sql) · tests in [`db/tests/017_po_followups_test.sql`](../../db/tests/017_po_followups_test.sql), `server/test/ownerReview2r1Purchase.test.ts`, upgrade tests `db/tests/upgrade/017_*` and `server/test/upgrade/017_po_followups.test.ts`, browser flow "2R1 flow 4" in `tools/e2e/ownerReview2r1.spec.ts` · recordings in [`docs/screens/step2r1/`](../screens/step2r1/)

| Owner's answer | What the system does |
|---|---|
| A draft PO may be sent before the rate is final (O13, O10) | **Send draft to vendor** on a draft with at least one line and a usable vendor. The first draft send takes **DPO/26-27/0001** from the numbering service (series `purchase_order_draft`, restarts every 1 April) inside the same transaction — a refused send leaves no gap; the reference is stored on the order (`draft_number`), never changes, and is marked cancelled (never reused) if the draft is cancelled. The rate column's wording is chosen per order (`draft_rate_wording`: *As negotiated* / *Through broker*). Every draft send is a `purchase_order_send` row with `draft = true` (who, how, when, note). The draft stays a draft: it can be changed and sent again (same DPO); its **vendor can no longer change** (the DPO went to that vendor). The draft PDF and WhatsApp text: "DRAFT PURCHASE ORDER — rate to be confirmed", the DPO reference, lines with the wording where no rate is entered, **no totals**; never a customer, sales order or requisition number (O15). Confirm is unchanged: every O03 check (a line without a rate is refused), the PO number, O04 at Confirm when the value is known; the order's PDF then says **"Against draft DPO/…"** and is sent again. Step 3b's GRN can find a sent draft by its DPO reference (N04). |
| Unregistered domestic suppliers (O03) | `vendor_po_problem` accepts a vendor marked Unregistered (no GSTIN to check); it is shown with an **Unregistered** badge on the vendor list of the form, the order page and the register. Overseas suppliers stay refused. **Owner, 13 Nov 2026 (migration 018):** such an order shows **no GST**. `purchase_order.no_gst` is set from the vendor while the order is a draft and kept as confirmed afterwards (what the vendor was sent never changes); `purchase_order_line_calc` then splits GST at 0%, so the line values, `po_totals`, the form, the order page, the PDF and the WhatsApp text show the value without tax and the words "Unregistered supplier — no GST charged". The line still keeps its HSN rate line (G05) for the CA's answer on reverse charge. |
| The Owner's own large order (O04) | When a holder of `purchase.order.approve` (an Owner) confirms — or revises upward — an order above the limit, his Confirm records him as the approver (`approval = approved`, note "Confirmed by an Owner: no separate approval needed (O04)"). The database allows this only for the acting Owner himself (`po_owner_confirms`). It is in the activity log like any approval. Purchase's large orders still wait for an Owner. |
| Holidays (O06) | `public_holiday`: date and name, kept by `company.settings` (Owners) on *Purchase settings*; never deleted — removed with a reason; one active entry per day; logged. `next_working_day()` skips Sundays and active holidays. |

### Open question from these answers

- **Q-2r1-RCM — Reverse charge on purchases from unregistered suppliers (for the CA, step 3c).** Answered in part on 13 Nov 2026: the order shows no GST. Still open: is reverse charge to be booked on the purchase bill, for which goods or services, and to which ledgers?

## Owner's decisions that override the blueprint text

- **Requisitions need no approval** while the Owners do the buying (role_permissions.md, 12 Oct 2026). R03 (who approves) and R04 (rejecting) are **not built**; a Purchase head role comes later. A requisition goes Draft → Submitted.
- **Vendor types come from the editable list** (25 Oct 2026). Only a vendor whose type is marked "material purchase" may be used on a purchase order (V05).

## In plain words

### Requisition (R01, R02, R05–R07)

- Anyone with `purchase.requisition.create` (Owners, Accounts head, Accounts, Sales, Purchase, Stores) raises one. It is saved as a **draft** (no number), can be changed, and is **submitted** without approval. At submit it takes **PR/26-27/0001** from the numbering service, inside the same transaction: a refused submit leaves no gap; the series restarts every 1 April (R07).
- Each line needs an **active** product (P12), a quantity in the product's **buying unit** (P10: kg and metres to 3 decimals, pieces and bars whole), a **required-by** date (not in the past) and a **purpose**. The purpose field is ready for "a named sales order", but only **Stock** can be chosen until sales orders exist in Phase 4 (`[PENDING Phase 4]`, refused by the server and the database).
- Each line shows **being ordered** (on draft orders), **ordered** (on confirmed orders, R06), **received** (by GRNs, step 3b), what was **closed**, and the **balance** still to order. The requisition reads *Submitted*, *Partly ordered* or *Ordered* from its lines.
- A draft that is not wanted is **cancelled** with a reason; a submitted requisition's remaining balance is **closed** with a reason (R06). Nothing is ever deleted.
- **Auto requisition (P13)** — `erp.reorder_proposal(product, stock)` and `proposeReorderLines()` (`server/src/purchase/reorder.ts`): given the stock in the reorder level's own unit (mm for bars, pipes and blocks; pieces for rings and circles; kg for plates), they propose the quantity, in the buying unit, that brings the product back to its level (EN31 Ø50, level 30,000 mm, 12,000 mm in stock → 18,000 mm = 277.442 kg). Stock arrives in step 3b, so step 3a uses a **stock stub** that proposes nothing (`NO_STOCK_YET`); tests use a fake stock. Step 3b passes the real stock and adds the button. No placeholder button now.

### Purchase order (O01–O16)

| Rule | What the system does |
|---|---|
| O03, V05, V06, V09 | The vendor must be active, not replaced, **not on purchase hold**, of a "material purchase" type and registered with a valid GSTIN (`erp.vendor_po_problem`). The vendor list on the form shows the ones that cannot be used, greyed, with the reason. |
| R05 | Lines come from **one or more submitted requisitions** (any vendor: a requisition has no vendor) or are added directly. A requisition line can be **split across orders**. A line never takes more than is still free to order — drafts of other orders count as "being ordered" (server, and the database at the end of the transaction). A line from a requisition keeps its product and unit. |
| O01 | The rate **starts blank**. Beside it: the last confirmed order of that product — vendor, rate, basis, date and number. **Repeat order** copies vendor, products, quantities and rates into a new draft. |
| O02, P09, P10 | Six rate bases: per kg (approximate weight × rate), per piece, per bar, per metre (quantity × length × rate), per lot, per service. The basis is stored on the line for the GRN and bill (3b). A bar line fills the product's **first mill length**; its kg is worked out by the product's own weight functions (`erp.line_weight_kg`, 3 decimals). A plate by the piece has no weight until it is typed. |
| O05, G05, G13 | GST per line from the product's **HSN** and the rate line in force on the order date; the line keeps that rate line (so it can never be withdrawn while used). **CGST + SGST** when the vendor is in Maharashtra, **IGST** otherwise (from the vendor's state against ours, decided by the database). Round-off to the nearest rupee, 50 paise up. |
| O06 | Delivery date defaults to the **next working day**; a Sunday moves to Monday. Later than a requisition's required-by date needs a **reason**. |
| O07, O08 | Payment days from the vendor's credit days (can be changed); freight **Paid / To-Pay / Ex-works**; **MTC required** tick (printed on the order; the GRN warns in 3b). |
| O03 | **Confirm runs one set of checks**, in one place: `erp.po_confirm_problems()`. The order page lists them before Confirm; the server refuses with the same list; the database refuses the confirmation while the list is not empty. Checks: vendor (as above), every line has a rate, a basis that fits its unit, and — for a kg line — its weight; the product is active; the HSN has a usable GST rate on the order date; the requisition is still open; the delivery-date reason. |
| O09 | Draft → Confirmed → Sent → Partially received → Received → Closed; Short-closed; Cancelled. The number **PO/26-27/0001** is taken only at Confirm, gap-free. **Receipt statuses and received quantities are set only by a GRN** (step 3b; the database refuses them otherwise). |
| O04 | An order whose total with GST is **above the Owner's limit** (purchase settings; ₹5 lakh until he sets it) is confirmed with "Waiting for the Owner": it **cannot be sent** until an Owner (`purchase.order.approve`) approves **exactly the version on his screen** (013: a changed order is refused, "This was changed after you opened it — please review again"). Within the limit Purchase confirms and sends on its own. |
| O10, O15 | **Download PDF** (our company's name, GSTIN and state; the logo comes with the design step), **WhatsApp text** (with a link that opens WhatsApp), **Mark as sent** with how (email, WhatsApp, by hand, other), when and a note — who, how and when are kept on the order, each time. The PDF and text never show a customer, a sales order or a requisition number. Email from the ERP itself waits for an e-mail server (see questions). |
| O13 | **Revise**: saved as Rev 1, Rev 2 … with a reason; the earlier version is kept exactly (`purchase_order_revision`, opened from "Earlier versions"); the **vendor never changes** after Confirm; a line with goods received keeps its product and never goes below what was received. A **higher rate or quantity** (or a new line) on an order above the limit waits for the Owner again; a sent order goes back to Confirmed, to be sent again. |
| O11 | **Cancel** with a reason; the number is kept (marked cancelled); refused once anything is received. |
| O12, R06 | **Short-close** only from Partially received, with a reason, choosing: **send the unreceived balance back to the requisition** (it is free to order again) or **close it completely**. |
| O14 | Two Owner limits are stored for the GRN of step 3b: up to *x*% extra may be accepted by Purchase or an Owner; above that and up to *y*% only an Owner (empty: no upper limit). |
| O16 | **Order register** with search, status, approval and date filters, and Excel export of every matching row. One company for now. |

## Money and weights

Quantities, lengths, weights and rates travel as text and are counted on the text (kg 3 decimals, rupees 2); a JSON number is refused. Every weight, value, GST amount and total is worked out **in the database** (`erp.line_weight_kg`, `erp.po_line_amount`, `erp.gst_split`, `erp.po_totals`, view `purchase_order_line_calc`) in `numeric`; values are never stored, so they can never go stale. Metres become mm by dividing by 0.001 (exact). The screens only format the text (`exactMoney.test.ts` scans the code).

## What the database itself refuses (second line of defence)

| The database refuses … | Rule |
|---|---|
| A requisition raised or changed without `purchase.requisition.create`; an order made or changed without `purchase.order.create`; approved without `purchase.order.approve` | R01, O04 |
| A requisition or order deleted | — |
| A requisition or order created already numbered; a number, date or maker changed | R07, O09 |
| A submitted requisition's lines changed; a requisition submitted with no line; a line with a deactivated product; a line for a sales order (until Phase 4) | R01, R02, P12 |
| An order to a vendor that is blocked, inactive, replaced, on purchase hold, not of a material-purchase type, overseas or without a valid GSTIN | V05, V06, V09, O03 |
| A line whose HSN is not its product's, or whose GST rate line is not of that HSN | G05 |
| A requisition line ordered beyond its quantity (drafts included) | R05 |
| Confirm while `po_confirm_problems` is not empty, or without saying which version was reviewed; above the limit without "Waiting for the Owner" | O03, O04, 013 |
| Sending (or a send record) while the Owner's approval is pending | O04 |
| A receipt status or received quantity set without a GRN | O09 |
| A confirmed order's lines or terms changed outside a revision; a revision without keeping the earlier version first; the vendor changed after Confirm; a higher rate or quantity above the limit kept "approved" or "not needed" | O13 |
| Cancelling an order with goods received; a cancelled or short-closed order changed | O11, O12 |
| A balance sent back to the requisition outside a short-close | O12 |
| A send record or kept revision changed or deleted | O10, O13 |
| The purchase settings changed without `company.settings`; the Owner's over-receipt limit below Purchase's | O04, O14 |

## Permissions (role_permissions.md, unchanged)

| Action | Permission |
|---|---|
| Raise, change a draft, submit, cancel a draft, close a balance | `purchase.requisition.create` |
| Make, change a draft, confirm, send, revise, cancel, short-close, repeat | `purchase.order.create` (Owners, Purchase) |
| Approve an order above the limit | `purchase.order.approve` (Owners) |
| Set the approval limit and the over-receipt limits | `company.settings` (Owners) |
| See rates, values, totals and the last-rate hint; download the PDF | `cost.view` (and, for the PDF, making or approving orders) |
| Read requisitions | `purchase.requisition.create`, `purchase.order.create`, `purchase.order.approve` or `report.view` — **proposed, Q-3a-2** |
| Read orders and the register | `purchase.order.create`, `purchase.order.approve` or `report.view` — **proposed, Q-3a-2**; without `cost.view` the amounts are blank |
| History of a requisition, order or the settings | `activity.log.view` |

Every route declares its permission and `readPermissions.test.ts` lists every read route with a 403 test.

## A green import Check never fails at Import

No import writes these tables, so `IMPORT_*_RULES` are unchanged.

## Upgrade (CLAUDE.md)

Migration 015 adds tables and replaces two functions (`review_version`, `review_guard`, extended with the new kind only); it changes no existing column or constraint. Its one backfill is a row of purchase settings for our company. The upgrade tests build a database at 014 with a supplier, a transporter, a product with its mill length and reorder level, an HSN rate line and an open approval version; after 015 the supplier and product are used on a requisition and a confirmed order, the transporter is refused, the approval version is unchanged, and the vendor is still "not in use" for a GSTIN correction.

## Questions for the owner

- **Q-3a-1 — Limits.** *(Second part answered 12 Nov 2026: an Owner's own large order is approved by his Confirm.)* The approval limit starts at **₹5,00,000** and over-receipt at **5%** for Purchase with **no upper limit** for an Owner — the blueprint's examples. Please set your own figures on *Purchase settings*. Should an Owner's own large order also wait for an explicit Approve (built so), or count as approved at Confirm?
- **Q-3a-2 — Who may read purchase documents.** The permission table has no "view" permission for requisitions and orders. Built: those who raise requisitions, make or approve orders, or see operational reports (`report.view`, which includes View only) may read them; rates and amounts only with `cost.view`. Say if you want a separate permission.
- **Q-3a-3 — Unregistered and overseas suppliers.** *(Answered 12 Nov 2026: yes, unregistered suppliers are used — built; overseas still waits; tax: Q-2r1-RCM.)* O03 says "GSTIN valid", so an order to an unregistered supplier is refused, and imports wait for your answers on customs and currency (Q-2a2-10, Q-2a2-11). Do you buy from unregistered suppliers? If yes, they would be allowed with no GST charged.
- **Q-3a-4 — Ordering more than requested.** A line from a requisition never takes more than its balance; extra is ordered as a line of its own. Is that right, or may an order line exceed its requisition (for a mill's minimum)?
- **Q-3a-5 — Email.** "Mark as sent — by email" is built; sending the email from the ERP itself needs an e-mail server (SMTP) account, which you create with the hosting. Until then the PDF is downloaded and sent from your own email.
- **Q-3a-6 — Holidays.** *(Answered 12 Nov 2026: yes — the Owners keep a holiday list; built.)* "Next working day" skips Sundays only. Should public holidays be skipped too (a holiday list)?
- **O13 and O14 in the blueprint** are marked "Missing something" by you: please write what is missing.

---

# Phase 3c — purchase bill, freight and landed cost, corrections, debit notes

Migration `db/schema/022_purchase_bill.sql`. Rules: `docs/blueprint/Purchase.md` B01–B14, F01–F05, A01–A04, D01–D04 (Masters G11, G13, T04, T05). Built on 3a, 3b1 and 3b2: nothing already merged is changed except one new column on `purchase_settings`.

## In plain words

- **The bill (B01–B14).** One vendor invoice entered against whole GRNs of that vendor (`purchase_bill`, `purchase_bill_grn`, `purchase_bill_line`, `purchase_bill_charge`). A *material* bill needs a GRN for every line; a service, repair or rent bill is an *expense* bill with no GRN. Draft → Submitted → Posted; cancelled only as a draft, with a reason (B12). It is numbered **PV/26-27/0001** at posting (series `purchase_bill`, from 004). Only posted bills are payable (B13, view `payable_bill`).
- **Whole GRNs, one bill at a time (B02, B11).** A GRN is on at most one live bill (`purchase_bill_grn_held_uq`); the message names the holder. Changing the vendor of a draft clears its GRNs and lines; an Owner can release another person's draft's GRNs. One bill may cover several GRNs; a GRN is never split.
- **Vendor's billed kg (B04).** A kg-priced line cannot be submitted until the vendor's kg is entered, or our kg is used with a reason (`weight_source = 'ours'`). The draft saves without it.
- **Rate against the order (B05).** The order's rate and basis come from the GRN line (the guard sets them). A bill rate above it needs the approver's acceptance, recorded on the line by `bill_post` only — nobody can type it.
- **GST (B06, B07).** CGST+SGST inside our state, IGST across (`inter_state` from our state and the supplier's); the supplier state is checked against the first two digits of the vendor's GSTIN. An Owner may override, with a reason of 8 characters or more (header), and may set a line's GST rate. Round-off to the nearest rupee, always within ₹1.
- **Dates (B08–B10).** Same vendor + invoice number (spaces and capitals ignored) once per financial year, drafts included, cancelled bills excluded (`purchase_bill_invoice_uq`); the invoice date is not in the future and not after the voucher date; the due date is compulsory and not before the invoice date.
- **Two people (A01–A03).** The person who entered or submitted a bill cannot approve it (the guard and a CHECK). A submitted bill is not edited: it is returned for correction with a note, and so approved again (A02). `erp.bill_post` takes the number and posts in one step; a refused step leaves no gap.
- **Charges and landed cost (F01–F03).** Each charge is added to stock cost or booked as an expense, exactly as ticked. A charge whose GST cannot be claimed back is never added to material cost and makes the whole bill an expense bill (F02). View `bill_line_landed`: landed ₹/kg = (material + charges ticked + transporter freight) ÷ kg accepted into stock, rejected and returned bars left out (`piece_billable`). Stock values on the GRN are not touched: the landed cost is read live from the bill, so late freight changes it.
- **Transporter bill (F04, F05, B03).** `transporter_bill` with `transporter_bill_grn`: amount before GST, the estimate from the finalized rate contract (`freight_estimate`), approval by an Owner when above the estimate by more than `purchase_settings.transporter_bill_limit_pct` (10 by default, the Owner's own example). Until approved it is in no cost and not payable (`grn_freight`, `payable_transporter_bill`). Per GRN the choice for rejected bars: *keep* their share in the cost, or *recover* it in the debit note (B03).
- **Corrections after posting (A04).** `purchase_bill_amendment`: only the transporter, LR, vehicle, invoice number and date and remarks; asked by one person, decided by another; the invoice number repeats the duplicate check through the same unique index.
- **Debit notes (D01–D04).** `purchase_debit_note` and lines: from a posted bill, or from the rejected bars on a return challan whose settlement is *debit note* (view `debit_note_pending`). Kinds: material returned, rate difference, short weight; freight and other charges as `charge` lines. GST is split as on the bill. Posted by a second person as **DN/26-27/0001**; it lowers the bill's balance (`bill_balance`) and may not exceed it; kg debited under a return challan may not exceed what it carried.

## Tables, functions, views

Tables `purchase_bill`, `purchase_bill_grn`, `purchase_bill_line`, `purchase_bill_charge`, `transporter_bill`, `transporter_bill_grn`, `purchase_bill_amendment`, `purchase_debit_note`, `purchase_debit_note_line`; column `purchase_settings.transporter_bill_limit_pct`. Functions `piece_billable`, `grn_line_kg`, `grn_kg`, `bill_totals`, `bill_problems`, `bill_post`, `freight_estimate`, `grn_freight`, `debit_note_totals`, `bill_balance`, `debit_note_post`. Views `purchase_bill_line_calc`, `purchase_bill_charge_calc`, `bill_line_landed`, `purchase_debit_note_line_calc`, `debit_note_pending`, `payable_bill`, `payable_transporter_bill`.

## What the database itself refuses (second line of defence)

A bill starting as anything but a draft or numbered before posting; editing a submitted bill or its lines; approving one's own bill; posting with a missing weight, GST rate, due date or a GRN of another vendor; a GRN on two live bills; a charge with blocked GST on stock cost; a higher rate that the approver did not accept; the same invoice number twice in a year; changing a posted bill outside an approved amendment; deleting any of these records; a transporter bill edited (it is cancelled and entered again); an approval by anyone but an Owner; a debit note posted by its maker, above the bill's balance or above the returned kg.

## Permissions

No new permission: `purchase.bill.create` (enter, change a draft, submit, cancel a draft, ask for a correction, raise a debit note, enter a transporter bill) and `purchase.bill.approve` (return, approve and post, decide a correction, post a debit note, cancel a transporter bill) exist since 003; the Owner alone approves a transporter bill above the limit and releases another person's draft GRNs. Reading: those two only — bills show money, so report readers alone (the View-only role) do not see them (RP10).

## A green import Check never fails at Import

No import writes these tables, so `IMPORT_*_RULES` are unchanged.

## Upgrade (CLAUDE.md)

022 adds tables, views and functions and one column with a default; it changes no existing column, constraint or function. `db/tests/upgrade/022_before.sql` / `022_after_test.sql`: the Owner's earlier purchase settings are kept, the new limit starts at 10, an earlier vendor can be billed.

## Questions for the owner

- **Q-3c-1 — Approval of a bill covers what was reviewed.** A submitted bill cannot be edited, so an approval can never be stale; the "reviewed version" check of the other documents is therefore not used here. Is that acceptable?
- **Q-3c-2 — Who may enter bills.** `purchase.bill.create` also belongs to Sales and Accounts (role_permissions.md, 003). Keep, or limit to Purchase and Accounts?
- **Q-3c-3 — Transporter-bill limit.** Starts at 10% (your example, F05); set the real figure. **[PENDING F05-limit]**
- **Q-3c-4 — Stock value.** The stock value on a GRN stays at the order's rate (N09); the landed cost per kg is shown on the bill and in reports, not written back to the bar. Should the bar's value be replaced by its landed cost once the bill is posted?
- **Q-3c-5 — Period lock (A05).** Settled in the Money group: until the month-close button exists, a closed financial year already refuses a new number, and nothing else locks.
- **Q-3c-6 — TDS and MSME on a bill (X01–X03)** are Phase 4 (payments).
