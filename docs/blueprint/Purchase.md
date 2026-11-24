# Blueprint — Purchase

Written record of the Purchase rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (73 rules):** 61 agreed · 12 updated from owner's note.

References: R requisition · O purchase order · N goods receipt · Q bars and QC · B purchase bill · F freight · A approvals · D debit notes.


## Purchase requisition

**Built 31 Oct 2026 (step 3a):** R01, R02, R05–R07 as written, with the owner's decision of 12 Oct 2026 — no approval while the Owners do the buying, so R03 and R04 are not built now. Only "stock" can be chosen as the purpose until sales orders exist (Phase 4). The reorder-level proposal (Masters P13) is built and tested; it is switched on with stock in step 3b. See [`docs/data-model/purchase.md`](../data-model/purchase.md).

### R01 — Raising a requisition  
Status: Agreed · Flag: decide  
**Rule:** Stores and Purchase staff can raise a requisition. It saves as a draft first and goes for approval only when it is submitted.  
Prototype today: Anyone can raise a requisition, and it goes straight to Pending Approval — there is no draft stage.  

### R02 — What a requisition needs  
Status: Agreed · Flag: keep  
**Rule:** Keep: each line needs a product from the product master, a quantity (pcs or kg), a required-by date and a purpose (stock, or a named sales order). It cannot be submitted without them.  
Prototype today: Approval needs a required-by date and complete sizes on every line.  

### R03 — Who approves  
Status: Agreed · Flag: problem  
**Rule:** The Owner or the Purchase Head approves. Nobody can approve their own requisition.  
Prototype today: The Owner or a Manager approves. The person who raised the requisition can approve it themselves.  

### R04 — Rejecting a requisition  
Status: Agreed · Flag: problem  
**Rule:** Only an approver can reject, and a reason is required. An approval or rejection made anywhere shows the same status everywhere.  
Prototype today: Rejecting needs a reason, but there is no check on who rejects when no approval request is open. A decision made in the Approval Centre does not show on the requisition itself.  

### R05 — Requisitions and purchase orders  
Status: Agreed · Flag: decide  
**Rule:** One purchase order can take lines from several approved requisitions for the same vendor, and one requisition can be split across several orders. Each requisition line shows ordered, received and balance quantity.  
Prototype today: A purchase order can take lines from only one requisition. If an order is split, the balance goes back to the queue.  

### R06 — When quantity counts as ordered  
Status: Agreed · Flag: problem  
**Rule:** Quantity counts as ordered only once the purchase order is Confirmed; while it is a draft the requisition shows “being ordered”. Short-closing an order returns the unreceived balance to the requisition, which can then be re-ordered or closed.  
Prototype today: A draft purchase order already counts as ordered and marks the requisition “PO Created”. Closing an order gives the quantity back to the requisition.  

### R07 — Requisition numbering  
Status: Agreed · Flag: problem  
**Rule:** One series, for example PR/26-27/0001, restarting every 1 April. Numbers are never reused.  
Prototype today: There are two different requisition number series. “2026” is fixed in the number and nothing restarts on 1 April.  


## Purchase order

**Built 31 Oct 2026 (step 3a):** O01–O16. Receipt statuses (O09), the MTC warning (O08) and the over-receipt limits (O14, stored now) are used by the GRN in step 3b. See [`docs/data-model/purchase.md`](../data-model/purchase.md) and the questions there.

### O01 — Rate on a new order  
Status: Updated from owner's note · Flag: decide  
**Rule:** The rate starts blank. If this product and size has been ordered before, the last purchase order’s vendor, rate and date are shown beside the rate box for reference. When you repeat an earlier order, its rate is copied.  
Prototype today: The rate is not filled in when an order is made from a requisition; it is typed every time.  
Owner's earlier note: “If not from repeated order, It should be blank. If any last PO has same product and size, just show the last PO rate with Vendor name , Rate and date”  
Earlier wording: ~~The rate fills in from your last purchase order to the same vendor for the same product, showing that order’s date. It can be changed.~~

### O02 — Rate basis  
Status: Agreed · Flag: keep  
**Rule:** Keep all six. The basis chosen on the order carries through to the GRN and the bill, so an order priced per piece is also billed per piece.  
Prototype today: Six rate bases: ₹ per kg (approximate weight × rate), per piece, per bar, per metre (quantity × length × rate), per lot and per service.  

### O03 — Checks before confirming  
Status: Agreed · Flag: problem  
**Rule:** One set of checks wherever an order is confirmed: vendor active and not on hold, GSTIN valid, and every line has rate, basis, unit and (for kg lines) weight.  
Prototype today: Confirming from the order screen checks rate, basis, unit and weight. The “Confirm” button on the order card skips the vendor-on-hold, GSTIN and unit checks.  
**Owner's answer, 12 Nov 2026 (step 2r1):** we buy from unregistered suppliers in India — an order to a vendor marked Unregistered (no GSTIN) is allowed and shows an "Unregistered" badge. Overseas suppliers stay refused until the import questions are answered. **Owner, 13 Nov 2026:** an order to an Unregistered supplier shows **no GST** — rate and amount without tax; the PDF and WhatsApp text say "Unregistered supplier — no GST charged". Reverse charge stays an open question for the CA in step 3c (Q-2r1-RCM).  

### O04 — Approval of large orders  
Status: Agreed · Flag: decide  
**Rule:** Orders above a value you set (for example ₹5 lakh) need the Owner’s approval before they can be sent. Below it, Purchase can confirm on its own.  
Prototype today: No approval and no value limit — any order of any value can be confirmed and sent.  
**Owner's answer, 12 Nov 2026 (step 2r1):** an Owner's own order above the limit needs no separate Approve step: his Confirm (or revision) approves it, as elsewhere where Owners are exempt. It is still recorded in the activity log, with him as the approver.  

### O05 — GST on the order  
Status: Agreed · Flag: problem  
**Rule:** GST is taken per line from the product’s HSN. IGST, or CGST + SGST, is decided by comparing the vendor’s state with yours.  
Prototype today: One house rate of 18% is applied to the whole order. HSN is printed per line but not used.  

### O06 — Delivery date  
Status: Updated from owner's note · Flag: decide  
**Rule:** Delivery date defaults to the next working day — if that is a Sunday, it moves to Monday. It can be changed. If it is later than the requisition’s required-by date, a reason is asked for.  
Prototype today: Delivery date defaults to the next day. A date later than the requisition’s required-by date only gives a warning.  
Owner's earlier note: “Default is next day. If next day is sunday then automatically monday”  
Earlier wording: ~~Delivery date must be entered — no default. If it is later than the required-by date, a reason is asked for.~~
**Owner's answer, 12 Nov 2026 (step 2r1):** the Owners keep a list of public holidays (Purchase settings); the next working day skips Sundays and these holidays.  

### O07 — Payment and freight terms  
Status: Agreed · Flag: problem  
**Rule:** Payment terms fill in from the vendor’s credit days and carry to the bill’s due date. Freight terms (Paid, To-Pay, Ex-works) carry to the GRN and decide whether a freight estimate is expected.  
Prototype today: Payment terms and freight terms are printed on the order but do nothing.  

### O08 — Mill test certificate  
Status: Updated from owner's note · Flag: problem  
**Rule:** If the order says MTC required, the GRN can still be posted, with a warning “MTC pending”. The bars stay marked “MTC pending” until the certificate is uploaded.  
Built (17 Nov 2026, step 3b2): the MTC file (PDF/JPG/PNG ≤ 10 MB, kept in the database, type read from its content, every opening logged) is attached to its heat number (by Stores, Purchase or an Owner — `mtc.attach`) and linked to the bars of that heat; it clears "MTC pending" on those bars only. A bar without a heat number may take the heat of the MTC linked to it.  
Built (15 Nov 2026, step 3b1): the order line's "MTC required" is copied by the database onto the GRN line and onto every stock piece made from it ("MTC pending" badge on the GRN, the stock enquiry with its "MTC pending" filter, the piece, and a count on the dashboard). Opening stock has no MTC requirement unless "MTC required" is ticked on its row. Uploading the MTC and clearing the mark come in step 3b2.  
Prototype today: Ticking “MTC required” is not enforced, yet the printed terms tell the vendor that material without an MTC will not be accepted.  
Owner's earlier note: “GRN can be posted with a Warning "MTC is pending "”  
Earlier wording: ~~If the order says MTC required, the GRN cannot be posted without the MTC uploaded — unless the Owner or QC accepts the material “pending MTC”, with a reason.~~

### O09 — Order status steps  
Status: Agreed · Flag: keep  
**Rule:** Keep these steps. Receipt statuses can only ever be set by a GRN, never by hand.  
Prototype today: Draft → Confirmed → Sent. Partially Received and Received are set only by GRNs. Closed at the end.  

### O10 — Sending the order  
Status: Agreed · Flag: problem  
**Rule:** Sending by email, by WhatsApp or by hand (a “mark as sent” button) all record who sent it, how and when.  
Prototype today: Emailing an order marks it Sent; sending it on WhatsApp does not.  

### O11 — Cancelling an order  
Status: Agreed · Flag: keep  
**Rule:** Keep as it is.  
Prototype today: Cancelling needs a reason and is refused once anything has been received.  
Built (24 Nov 2026, step 3b2, Codex): "received" means a posted GRN that is not reversed — even when QC later rejected every bar and the net received quantity is 0. Such an order cannot be cancelled ("A GRN has been posted against this order: it cannot be cancelled. If the vendor will not send the rest, close the order instead"); the server and the database both refuse it. After the GRN is reversed (N08) the order can be cancelled again. A rejected bar is never released into a cancelled order, and into a closed order only by an Owner.  
**Open (24 Nov 2026):** when every bar of the order was rejected (and sent back), the order shows nothing received, so "Close the order" (O12, only for a partly received order) and "Close the balance" of a line are not offered either; the order waits for the replacement. Reported on PR #29 for the owner's decision; nothing new built.  

### O12 — Short-closing an order  
Status: Updated from owner's note (13 Nov 2026) · Flag: keep  
**Rule:** Short-closing is allowed only from Partially Received, with a reason. When you short-close, you choose: send the unreceived balance back to the requisition so it can be ordered again, or close it completely. **The balance of one line** can also be closed on its own (less than ordered, N05): Purchase or an Owner presses "Close the balance" on that line, gives the reason and makes the same choice — back to the requisition (when the line came from one) or closed. The other lines stay open. When no line is still open, the order is Received. Every closing is in the activity log.  
Example: ordered 300 kg P20 flat, 159.4 kg arrived and the mill has no more. Purchase closes the balance of 140.6 kg on that line with the reason; the order shows "Balance closed — 140.6 kg by DEMO Purchase" and becomes Received.  
Prototype today: Allowed only from Partially Received, with a reason.  
Owner's earlier note: “Need to give an option either  unreceived balance goes back to the requisition or close the PO.” Owner 13 Nov 2026: “Keep the balance open, and allow closing the balance of one PO line with a reason (Purchase or an Owner), choosing return-to-requisition or close.”  
Earlier wording: ~~Keep. The unreceived balance goes back to the requisition (see R06).~~

### O13 — Revising an order  
Status: Agreed · Flag: problem  
**Rule:** Example: you ordered 500 kg EN31 Ø50 at ₹95 from Demo Mills and need 600 kg at ₹98. You revise the order: it is saved as Rev 1 with your reason, and the earlier version is kept. The vendor cannot be changed once the order is confirmed — cancel and raise a new order instead. A higher rate or quantity needs the same approval as a new large order (O04). The revised order is sent to the vendor again. You marked this “Missing something” — please write what is missing.  
Prototype today: Each revision is saved as Rev 1, Rev 2 … with a reason, and received lines are locked. But the vendor and the rates can be changed with no approval.  
Earlier wording: ~~Revisions keep their full history. The vendor cannot be changed once an order is Confirmed — cancel and raise a new one. A rate or quantity increase needs the same approval as a new order above the limit (O04).~~
**Owner 12 Nov 2026 — draft PO may be sent without rates; rates finalised before Confirm.** Rates are often settled later, through a broker or after negotiation. A draft is sent with its lines and no rates: the first send gives it a permanent draft reference DPO/26-27/0001 (gap-free, never reused); the PDF is titled "DRAFT PURCHASE ORDER — rate to be confirmed", the rate column shows "As negotiated" or "Through broker" (chosen per order), and there are no totals. Every draft send is recorded and the draft can be changed and sent again. When the rates are entered, Confirm works as before (O03 checks, the PO number, O04 approval at Confirm); the order's PDF says "against draft DPO/…" and is sent again. A GRN may later be made against a sent draft (N04, step 3b).  

### O14 — Receiving more than ordered  
Status: Agreed · Flag: keep  
**Rule:** Example: you ordered 500 kg. The vendor sends 520 kg (4% extra): the Owner, a Manager or Purchase can accept it. The vendor sends 540 kg (8% extra): only the Owner can accept it. Pieces follow the same rule. You marked this “Missing something” — please write what is missing.  
Prototype today: Up to 5% extra can be accepted by the Owner, a Manager or Purchase; above 5% only the Owner. This works for pieces, but extra kg is only displayed (see N05).  
Earlier wording: ~~Keep the 5% rule, and apply it to kg exactly as to pieces.~~

### O15 — Keeping customers off the order  
Status: Agreed · Flag: keep  
**Rule:** Keep. The link to the customer’s order is kept inside the system but never printed for the vendor.  
Prototype today: A check stops customer names, sales order numbers and requisition numbers from appearing on a purchase order.  

### O16 — Order register and companies  
Status: Agreed · Flag: keep  
**Rule:** Keep.  
Prototype today: Since v4_459 every order belongs to one company. The register shows only the open company’s orders and opens exactly the row you click.  


## Goods receipt (GRN)

### N01 — GRN basics  
Status: Agreed · Flag: keep  
**Rule:** Keep as it is.  
Prototype today: One vendor per GRN. Vendor, challan number and challan date are compulsory. Numbered GRN/26-27/001, never reused.  

### N02 — Same challan entered twice  
Status: Agreed · Flag: decide  
**Rule:** Blocked within the financial year. A match from an earlier year only warns, because many vendors restart challan numbers every April.  
Prototype today: The same vendor + challan number is blocked across all years, ignoring spaces and capitals.  

### N03 — Receiving without a purchase order  
Status: Agreed · Flag: problem  
**Rule:** Allowed only after the Owner or Purchase Head approves it in the system. The approval covers exactly the GRN reviewed: any later change to the vendor, lines, products, quantities, rates, rate basis, bars or reason clears it, the GRN waits for the Owner again and the Owners are alerted; the database refuses to post on an approval given to another version (15 Nov 2026). The same holds for every approval on a GRN (weight, extra quantity, the Owner's weight review) and on opening stock (the count, the value).  
Prototype today: Allowed for exceptional types with a reason. The approver’s name is typed in, not checked.  

### N04 — Receiving before the order is confirmed  
Status: Agreed · Flag: problem  
**Rule:** Sometimes material arrives before the purchase order is confirmed. A GRN can then be made against the draft order, and posting the GRN confirms the order automatically, recording who did it. The 5% over-receipt rule still applies (O14).  
Example: Demo Mills sends 2 tonnes of EN31 on Monday while the PO is still a draft because the rate was being settled. Stores makes the GRN against the draft PO. When the GRN is posted, the PO becomes Confirmed automatically, showing “confirmed by GRN/26-27/045 — Ramesh, 6 Oct”.  
Prototype today: Draft orders appear on the GRN screen and their kg lines can be received.  
Owner's earlier note: “It can be confirmed after receiving the material”  
Earlier wording: ~~Only Confirmed or Sent orders can be received against.~~

### N05 — Extra kg received, and less than ordered  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** Extra kg follow the same rule as pieces: up to 5% extra can be accepted by the Owner, a Manager or Purchase; above 5% only with the Owner’s approval. An acceptance counts only for the extra it was given for: if another receipt on the same order line makes the total extra larger, the GRN waits again for the person who may accept the new total. **Less than ordered:** the balance stays open for the next GRN; Purchase or an Owner may close the balance of that line with a reason (O12).  
Prototype today: Kg received above the order is shown but not stopped.  
Owner's earlier note: “It can be accepted after approval of owner if beyond 5% rule”  
Earlier wording: ~~The same 5% rule as pieces (O14).~~

### N06 — What counts as received  
Status: Agreed · Flag: keep  
**Rule:** Example: you ordered 10 bars and 10 arrive. QC rejects 1 and puts 1 on hold. The order then shows 9 received (10 arrived − 1 rejected). The held bar counts as received but cannot be sold until QC releases it. The rejected bar is replaced or debited (Q10).  
Built (17 Nov 2026, step 3b2): every rejection takes the bar off the order's received quantity, and a release of a rejected bar adds it back; the order takes the receipt status that follows (a received order goes back to Partially received, so the replacement comes on a fresh GRN). A held bar counts as received.  
Prototype today: Received on the order = received − rejected. Bars on Hold, Rework or Pending count as received.  
Earlier wording: ~~Keep. Held bars count as received but are not available to sell (see Q09).~~

### N07 — Sample receipts  
Status: Agreed · Flag: problem  
**Rule:** Samples go to a separate “Samples” location and cannot be sold unless someone moves them, with a reason.  
Built (17 Nov 2026, step 3b2): a GRN line can go to "Samples" when the GRN is entered, and any bar can be marked Sample on the Quality check page, with what it is for (`qc.mark`). Moving it to Main stock needs a reason (`qc.release`: Stores or an Owner); the Owners are alerted when Stores does it.  
Prototype today: Samples received become normal sellable stock.  

### N08 — Correcting a posted GRN  
Status: Agreed · Flag: decide  
**Rule:** Stays locked. A wrong GRN is corrected by a reversal, approved by the Owner, and only if no bar from it has been sold or cut. Then it is entered again correctly.  
Built (17 Nov 2026, step 3b2): whoever records GRNs asks for the reversal, with the reason (the Owners are alerted); an Owner reverses it on the version seen, or refuses it with a note. The reversal is its own permanent document, GRR/26-27/0001 (prefix kept by the owner, 17 Nov 2026); Stores, Purchase, the Accounts head or an Owner asks (`grn.reversal.request`); it is refused while any bar of the GRN has gone out (returned to the vendor, and later sold, cut, transferred or on a challan) or an order line's balance has been closed since. The bars leave stock, the order's received quantities go back, the GRN shows "Reversed" and its challan can be entered again. Nothing is deleted.  
Prototype today: A posted GRN cannot be edited or cancelled. Only heat number, make and MTC can be added later.  

### N09 — Stock value at receipt  
Status: Agreed · Flag: decide  
**Rule:** The GRN values stock at the order rate on the order’s basis. Changing the rate on the GRN needs a reason and is flagged. The accounting entry is made by the purchase bill.  
Prototype today: The GRN makes no accounting entry. Stock value = kg × the line rate; the order rate fills in but can be changed without any check, and the order’s rate basis is ignored.  

### N10 — Bars kept for a customer  
Status: Agreed · Flag: problem  
**Rule:** Example: sales order SO-101 needs 2 bars of P20 100×50. Stores marks two particular bars for it. Those 2 bars cannot be picked for another order or cut for another job unless someone releases them with a reason. You marked this “Missing something” — please write what is missing, for example how long a bar may stay kept.  
Prototype today: Bars earmarked for a customer are not actually reserved — they can still be picked for another order.  
Earlier wording: ~~Bars earmarked against a sales order are reserved and cannot be picked for another order unless released.~~

### N11 — Opening stock  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** Opening stock has two parts. **The physical part** — pieces, sizes, lengths, weights, racks, heat number, MTC and the old marking — is entered or imported and approved by Stores (or an Owner). On approval each row becomes a stock piece with its bar number (Masters P01) and counts as stock, "Rate pending". **The value part** — the rate per kg of each item, plus an optional rate on an individual row that overrides it (older stock, another make; owner, 18 Nov 2026) — is entered and approved by the Accounts head or an Owner, on the version they saw; then the pieces are valued at the row's own rate, else the item's. Until then they are listed in the same "Rate pending" report as goods received against a draft order (N04). Heat and MTC are optional but listed as missing. Import uses the same checks (Check = Import).  
Prototype today: Heat number is optional, there is no MTC, the rate can be 0, and bars imported from CSV get weight 0.  
Earlier wording: ~~Opening stock needs product, length, weight and a rate above 0. Heat and MTC are optional but listed as missing. Import uses the same checks.~~

### Q01 — Bar numbers  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** As in Masters P01: the GRN day YYMMDD + the day's serial (261113001), given the moment Stores adds the bar and shown large after "Add bar", so that Stores paints it on the bar end. Never reused; removed or cancelled bars keep their number as void. Bundle mode stays for small sizes: one number with a piece count.  
Prototype today: Bar codes are date + serial number and have nothing to do with the product. Codes typed in by hand are ignored.  
Earlier wording: ~~Product code + running number, as in Masters P01: P-00123/0007. Bundle mode stays for small sizes.~~

### Q02 — Printing bar labels  
Status: Updated from owner's note · Flag: problem  
**Rule:** No bar-label printing for now; bars are marked by hand. Labels can be added later without changing anything else.  
Prototype today: Labels can be printed only before the GRN is posted.  
Owner's earlier note: “You marked Wrong: leave label printing out for now.”  
Earlier wording: ~~A bar label is a sticker with the bar number, grade, size, heat and weight, plus a barcode, put on each bar at receipt so it can be found and scanned later. You don’t use labels today. Mark Correct = include label printing (reprint any time). Mark Wrong = leave it out for now; bars are marked by hand.~~

### Q03 — Three weights  
Status: Updated from owner's note (13 Nov 2026) · Flag: keep  
**Rule:** Keep all three on every line: the vendor's weight, the weight weighed here, and the calculated weight. Stores enters the **actual measured length** of each bar (and the width of a plate), and — only when it differs — the actual cross-section (for example Ø51 instead of the Ø50 ordered). The product stays the ordered one; the actual size is stored and shown. The calculated weight comes from the actual sizes.  
Example: ordered EN31 Ø50; a bar measures Ø51 × 5500 mm: calculated 88.199 kg instead of 84.774 kg.  
Prototype today: Every line keeps three weights: the vendor’s, the calculated one and the actual weighed one.  
Earlier wording: ~~Keep all three on every line.~~

### Q04 — Splitting the actual weight  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** The stock weight of each bar is the weighed weight of the line split in proportion to each bar's calculated weight (from its actual sizes) — or weighed bar by bar when you choose. The parts always add up exactly to the weighed weight.  
Prototype today: Actual weight is entered per line and split equally across the bars, whatever each bar’s length.  
Earlier wording: ~~Split in proportion to each bar’s length — or weighed bar by bar when you choose.~~

### Q05 — Weight tolerance  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** Two checks on every line, shown side by side with the % difference: **check A** — weighed against the vendor's weight; **check B** — weighed against the calculated weight. The Owner sets tolerance A, tolerance B and an upper limit in Purchase settings (defaults 2%, 2% and 5%, confirmed by the owner on 18 Nov 2026). Weights are typed: the weighbridge is not digital (owner, 18 Nov 2026). The levels:  
- **Within both tolerances:** posts normally.  
- **Above a tolerance, up to the upper limit:** Stores (or an Owner, or the Accounts head) may post it with a reason and the weighbridge photo. The stock can be used. An Owner alert is raised at once with the three weights and both differences. The Owner later marks the GRN line "Accepted" or "Claim from vendor" (with a note). Claims are listed for the purchase bill / debit note in step 3c (D03).  
- **Above the upper limit:** waits for an Owner's approval (with the photo) before it is posted.  
An approval counts only for the level it was given at: at posting the level is worked out again; if it is now higher than the approver could accept, the approval is cleared, the GRN waits again with a plain message, and the right approver is alerted. Permissions: `grn.weight.post_with_difference` → Stores, Owners, Accounts head; `grn.weight.review` (Accepted / Claim, and approval above the limit) → Owners.  
Prototype today: Tolerance is ±2% and the operator can change it. “Supervisor approval” is an OK click by the same person. A weighbridge photo is required outside tolerance.  
Earlier wording: ~~Tolerance is set by the Owner in settings. Outside tolerance needs approval by a different person, plus the weighbridge photo.~~

### Q06 — Bar lengths  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** Stores measures every bar at the unloading bay and enters its actual length when adding it (Q03): every length on a GRN is "Measured". The order's mill length (Masters P09) is only the expected length.  
Prototype today: Every length defaults to 3000 mm and is marked “Measured” even if nobody measured it.  
Earlier wording: ~~Length defaults to the order’s mill length (Masters P09) and is marked “Nominal”. It becomes “Measured” only when someone enters or confirms it.~~

### Q07 — Heat number and MTC  
Status: Updated from owner's note · Flag: decide  
**Rule:** Heat number and MTC are optional for every product. When they are available, the heat number is entered and the MTC file uploaded, linked to its heat, and it can be printed with the sales invoice.  
Built (17 Nov 2026, step 3b2): see O08. The MTC stays linked to its bars, ready to be printed with the sales invoice (Phase 4).  
Prototype today: Heat number is optional and not checked. Only the MTC’s file name is kept, not the file.  
Owner's earlier note: “Heat number is optional for every product. Dont keep compulsory, If heat no and MTC is available, we will input the file, heat no. etc”  
Earlier wording: ~~Heat number required for tool, alloy and die steel (your choice for other material). The MTC file itself is stored, linked to its heat, and can be printed with the sales invoice.~~

### Q08 — Marking QC per bar  
Status: Agreed · Flag: problem  
**Rule:** Example: a GRN brings 5 bars, and bar P-00123/0003 has a crack. Today the prototype records QC by position in the list (“3rd row”), which can hit the wrong bar if the list order changes. In the new system you scan or pick bar P-00123/0003 itself and mark it Rejected, so the result is always on the right bar.  
Built (17 Nov 2026, step 3b2, owner's answer of 17 Nov 2026): QC is done by Stores or an Owner (`qc.mark`). The bar is opened by typing the number painted on its end (or its old marking) and marked Accepted, QC hold, Rejected or Sample, with a reason (Accepted needs none), on the version of the bar seen. Hold → location "QC hold"; Rejected → "Rejected — return to vendor". A bar not checked yet stays usable, but every screen that shows or picks it says "QC not done yet" (owner, 17 Nov 2026). A rejected bar may be released, with a reason, until it is on a return challan (owner, 17 Nov 2026). Every decision is a permanent row (who, when, why).  
Prototype today: QC results are given by position in the list, not by choosing the bar.  
Earlier wording: ~~Each QC result is recorded against the bar’s own number — scanned or picked.~~

### Q09 — Hold and release  
Status: Agreed · Flag: problem  
**Rule:** Keep the exclusion. Release needs QC or the Owner and a reason. The dashboard shows held stock separately.  
Built (17 Nov 2026, step 3b2, owner's answer of 17 Nov 2026): release by Stores or an Owner (`qc.release`), always with a reason, on the version seen, in the activity log; when Stores releases, the Owners get an alert (bar number, product, reason, who). The database refuses a sale, cut, transfer or challan movement of a bar that is not in Main stock, so no later step can forget the rule. Held stock is shown apart on the Dashboard, the Home chips and the stock enquiry.  
Prototype today: Held bars are kept out of sales orders, cutting, transfers and challans. Releasing is one click with no reason. Dashboard totals include held bars.  

### Q10 — Rejected bars  
Status: Updated from owner's note · Flag: problem  
**Rule:** Rejected bars go to a “Rejected — return to vendor” location and always go back to the vendor on a delivery challan. If the purchase bill is already made, a debit note is raised as well. If the vendor replaces them, the replacement comes on a fresh GRN against the same order.  
Built (17 Nov 2026, step 3b2): rejected bars are listed under "To return to vendor"; a return challan RC/26-27/0001 (own gap-free series, prefix kept by the owner; made by Stores, Purchase or an Owner — `vendor_return.create`; vehicle, LR, e-way bill number; no customer data) takes only rejected bars of its own vendor out of stock and says what the vendor does: replace them (fresh GRN against the same order) or a debit note. The bars sent for a debit note are kept in a "Debit note pending" list for step 3c.  
Example: 5 P20 bars arrive; QC rejects 1 for a crack. If the bill is already made: a debit note to Demo Mills for that bar’s weight × rate + GST. If Demo Mills replaces it instead: the new bar comes on a fresh GRN against the same PO, the cracked bar goes back on a challan, and no debit note is needed.  
Prototype today: Rejected bars never enter stock, and no debit note is made.  
Owner's earlier note: “If invoice is made it will go on delivery challan with debit note, both scenarios to be considered.”  
Earlier wording: ~~Rejected bars go to a “Rejected — return to vendor” location. If the purchase bill is already made, a debit note is raised (D01). If the vendor replaces them instead, the replacement is received on a new GRN against the same order — the same or nearby weight — and the rejected bars go back on a delivery challan.~~

### Q11 — Rack location  
Status: Updated from owner's note · Flag: problem  
**Rule:** A rack master is created first. Every bar’s rack is chosen from that list. No prefill.  
Prototype today: Every bar is prefilled with rack W-A/R12/C3/L2/P05. There is no list of racks.  
Owner's earlier note: “Rack Master will be created and then there will be a list of Racks.”  
Earlier wording: ~~The rack is chosen from a rack list. No prefill.~~


## Purchase bill

### B01 — Bills without a GRN  
Status: Agreed · Flag: decide  
**Rule:** Material bills always need a GRN. Service and expense bills (job work, repairs, rent) are entered without a GRN as a separate “expense bill” type.  
Prototype today: No bill can be made without a GRN, and only Supplier-type vendors can be billed.  

### B02 — GRNs held by a draft bill  
Status: Agreed · Flag: problem  
**Rule:** Changing the vendor clears the earlier vendor’s GRNs. A GRN held by a draft shows which draft holds it, and the Owner can release it.  
Prototype today: Any bill, even a draft, holds its GRNs so no other bill can use them. Changing the vendor keeps the earlier vendor’s GRNs on the bill.  

### B03 — Rejected bars and their freight  
Status: Agreed · Flag: problem  
**Rule:** Rejected bars are left out of the stock value. Most transporters charge freight for every bar carried, rejected or not. For that freight you choose, case by case: recover it from the vendor in the debit note (D02), or keep it as a cost spread over the accepted bars.  
Example: 10 bars arrive and 1 is rejected. The transporter charges ₹2,000 for all 10. Option (a): recover the rejected bar’s share, ₹200, from Demo Mills in the debit note. Option (b): keep the full ₹2,000 as the cost of the 9 good bars (about ₹222 each).  
Prototype today: Rejected bars stay on the bill line and get a share of landed cost.  
Owner's earlier note: “Transporter may or may not charge the rejected bar, but 90% transporter will be charging it.”  
Earlier wording: ~~Rejected bars are left out of the bill’s stock value. If the vendor billed them, a debit note recovers them (D01).~~

### B04 — Vendor’s billed weight  
Status: Agreed · Flag: keep  
**Rule:** Keep the v4_459 rule.  
Prototype today: Billed weight comes from the vendor’s challan; if missing, ours is used with a warning. Since v4_459 a kg-priced line cannot be submitted or posted until the vendor’s billed kg is entered, or someone confirms ours with a reason. The draft still saves.  

### B05 — Bill rate vs order rate  
Status: Agreed · Flag: problem  
**Rule:** Each line shows order rate beside bill rate. A higher bill rate needs approval before posting. The basis follows the order (O02).  
Prototype today: The bill rate is never compared with the order. The rate basis is lost — everything is billed as kg × rate.  

### B06 — GST on the bill  
Status: Agreed · Flag: keep  
**Rule:** Keep the Owner-only override. Place of supply uses the state code (27 = Maharashtra), checked against the first two digits of the vendor’s GSTIN.  
Prototype today: Only the Owner can override GST, with a reason of at least 8 characters. Place of supply uses the state name.  

### B07 — Round-off  
Status: Agreed · Flag: keep  
**Rule:** Keep, as in Masters G13.  
Prototype today: Round-off above ₹1 stops posting.  

### B08 — Same bill entered twice  
Status: Agreed · Flag: keep  
**Rule:** Keep, checked within the financial year (GST invoice numbers are unique per year).  
Prototype today: The same vendor + invoice number is blocked, including drafts.  

### B09 — Invoice date and numbering  
Status: Agreed · Flag: keep  
**Rule:** Keep as it is.  
Prototype today: Invoice date is required to submit, cannot be in the future or after the voucher date. Numbered PV/26-27/001.  

### B10 — Due date  
Status: Agreed · Flag: problem  
**Rule:** Due date is compulsory. It comes from the order’s payment terms (O07) and feeds payables and the MSME alert (Masters V11).  
Prototype today: Due date = vendor’s basis + credit days, but a bill can be posted without one.  

### B11 — Billing one GRN in parts  
Status: Updated from owner's note · Flag: decide  
**Rule:** One GRN is always for one vendor challan or invoice number. One purchase bill can cover several GRNs; a GRN is never split across two bills.  
Example: One truck brings 3 tonnes from Demo Mills — one GRN — but they send two invoices: 101 for 2 tonnes and 102 for 1 tonne. Correct = you can enter both bills against the same GRN. Wrong = the vendor must send one invoice per delivery.  
Prototype today: Exists inside the program, but there is no screen for it.  
Owner's earlier note: “Wrong because invoice and challan number will be different for both the invoices. We have to make input for one PV can have multiple GRN but 1 GRN will have 1 challan or invoice number which will be linked to PV.”  
Earlier wording: ~~One GRN is always for one vendor and one order — that stays. The question here is different: can one GRN be billed on two or more invoices from that vendor? Example: one truck arrives, but the vendor sends two invoices. Mark Correct = yes, allow it. Mark Wrong = no, one GRN is always one bill.~~

### B12 — Removing a draft bill  
Status: Agreed · Flag: problem  
**Rule:** A draft can be cancelled with a reason. It stays in history and is never erased.  
Prototype today: A draft bill cannot be deleted from the screen.  

### B13 — When a bill becomes payable  
Status: Agreed · Flag: problem  
**Rule:** Only posted bills count in payables.  
Prototype today: Bills count in payables from the Verified stage, before posting.  

### B14 — Sending to Tally  
Status: Agreed · Flag: keep  
**Rule:** Keep posted-only. How it reaches Tally is settled in the Tally group.  
Prototype today: Only posted bills are exported, as a file.  


## Freight and landed cost

### F01 — Charges on a bill  
Status: Agreed · Flag: problem  
**Rule:** Each charge is either added to stock cost (spread by kg) or booked as an expense, exactly as ticked.  
Prototype today: Charges are picked from the charges list and spread by kg. The “add to landed cost” tick is ignored.  

### F02 — GST you cannot claim back  
Status: Updated from owner's note · Flag: problem  
**Rule:** GST that cannot be claimed back (for example on food) is not added to material cost. The whole bill, including that GST, is booked as an expense bill.  
Prototype today: Blocked GST on charges is still counted as GST you can claim.  
Owner's earlier note: “It will not be counted in material but it will be counted as expense bill.”  
Earlier wording: ~~Example: a charge on a purchase bill carries ₹180 GST that the law does not let you claim back (food or catering, for instance). That ₹180 is a real cost, so it is added to the cost of the material instead of being counted as GST you can claim. Your CA decides which charges this applies to. Same rule as Masters G11.~~

### F03 — Landed cost per kg  
Status: Agreed · Flag: decide  
**Rule:** Landed ₹/kg = (material + charges + transporter freight) ÷ kg accepted into stock, leaving out rejected bars.  
Prototype today: Landed ₹/kg = (material + charges) ÷ vendor’s billed kg.  

### F04 — Freight estimate  
Status: Agreed · Flag: problem  
**Rule:** As Masters T05: estimated automatically from the rate contract.  
Prototype today: For To-Pay freight the estimate is typed by hand and only displayed. The rate-contract estimate has no button.  

### F05 — Transporter’s bill (late freight)  
Status: Agreed · Flag: problem  
**Rule:** Example: material from Demo Mills arrives To-Pay with Demo Roadways. A week later the transporter’s bill comes: ₹4,500 for LR 7788. You enter it as a transporter bill (Masters T04), linked to the GRN that LR carried. The ₹4,500 is added to the cost of those bars, shows in Vendor Payments as payable to Demo Roadways, and goes to Tally. If it is more than the estimate by over a limit you set (say 10%), the Owner approves it.  
Prototype today: The transporter’s invoice is recorded, duplicates are blocked and a different person approves it — but the amount never reaches stock cost, payables or Tally, and the difference flag is not enforced.  
Earlier wording: ~~Transporter bill as in Masters T04. Its amount is added to the landed cost of the GRNs it carried, becomes payable, and goes to Tally. A difference above a limit you set needs approval.~~


## Approvals and corrections

### A01 — Who approves a bill  
Status: Agreed · Flag: decide  
**Rule:** Draft → Submitted → Posted. The person who entered the bill cannot approve it.  
Prototype today: Draft → Pending Approval → Posted. “Approve & Post” does both at once, and one person can do every step.  

### A02 — Editing after submitting  
Status: Agreed · Flag: problem  
**Rule:** Any edit after submitting sends the bill back for approval. “Return for correction” works at every stage before posting.  
Prototype today: A bill waiting for approval can be edited without fresh approval. “Return for correction” fails on Verified bills.  

### A03 — Posting  
Status: Agreed · Flag: keep  
**Rule:** Keep.  
Prototype today: Posting runs a check list, undoes everything if one step fails, and keeps a locked copy of the bill.  

### A04 — Corrections after posting  
Status: Agreed · Flag: problem  
**Rule:** Keep the short list and the two-person rule. Changing the invoice number or date repeats the duplicate check.  
Prototype today: Only transporter, LR, vehicle, invoice number/date and remarks can be amended; the person who asks cannot approve. Changing the invoice number does not repeat the duplicate check.  

### A05 — Locking a period  
Status: Agreed · Flag: decide  
**Rule:** Bills lock automatically when you close the month in accounts (settled in the Money group).  
Prototype today: A “Locked” status exists but there is no button for it.  


## Returns and debit notes

### D01 — Where debit notes come from  
Status: Agreed · Flag: problem  
**Rule:** A debit note is raised from a posted bill or from rejected bars on a GRN. It takes lines, rates and GST from that bill, split correctly.  
Prototype today: Debit notes are made in the Material Complaint module at a flat 18%, with no CGST/SGST/IGST split, and are not linked to the bill.  

### D02 — Returning material  
Status: Updated from owner's note · Flag: decide  
**Rule:** Returned bars leave stock on a delivery challan to the vendor. Debit note value = returned kg × billed rate, plus any freight or other charges you add, plus GST.  
Prototype today: Rejected bars never enter stock, so there is nothing to send back on paper.  
Owner's earlier note: “Sometimes Freight or other charges may be added.”  
Earlier wording: ~~Returned bars leave stock on a delivery challan to the vendor. Debit note value = returned kg × billed rate + GST.~~

### D03 — Rate difference or short weight  
Status: Agreed · Flag: decide  
**Rule:** A debit note can also be raised for a rate difference or a weight shortage, with no material movement.  
Prototype today: No separate way — only through Material Complaint.  

### D04 — Adjusting against the bill  
Status: Agreed · Flag: problem  
**Rule:** Each debit note reduces that bill’s balance in payables and is sent to Tally against the same bill.  
Prototype today: Because debit notes are not linked to the bill, payables and Tally cannot adjust them against it.  
