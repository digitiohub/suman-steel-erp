# Blueprint review — Purchase (round 1 open)

73 lines published to the *ERP Blueprint Review* page on 2 Oct 2026 for the owner to mark. Based on prototype v4_458 research plus the v4_459 changes (PO register per company; weight-priced bill lines need vendor billed kg or a confirmed reason before Submit/Post).

Flags: problem = prototype is wrong or inconsistent today · keep = works, keep it · decide = business choice for the owner.


## Purchase requisition

### R01 — Raising a requisition (decide)  
Today: Anyone can raise a requisition, and it goes straight to Pending Approval — there is no draft stage.  
New system: Stores and Purchase staff can raise a requisition. It saves as a draft first and goes for approval only when it is submitted.

### R02 — What a requisition needs (keep)  
Today: Approval needs a required-by date and complete sizes on every line.  
New system: Keep: each line needs a product from the product master, a quantity (pcs or kg), a required-by date and a purpose (stock, or a named sales order). It cannot be submitted without them.

### R03 — Who approves (problem)  
Today: The Owner or a Manager approves. The person who raised the requisition can approve it themselves.  
New system: The Owner or the Purchase Head approves. Nobody can approve their own requisition.

### R04 — Rejecting a requisition (problem)  
Today: Rejecting needs a reason, but there is no check on who rejects when no approval request is open. A decision made in the Approval Centre does not show on the requisition itself.  
New system: Only an approver can reject, and a reason is required. An approval or rejection made anywhere shows the same status everywhere.

### R05 — Requisitions and purchase orders (decide)  
Today: A purchase order can take lines from only one requisition. If an order is split, the balance goes back to the queue.  
New system: One purchase order can take lines from several approved requisitions for the same vendor, and one requisition can be split across several orders. Each requisition line shows ordered, received and balance quantity.

### R06 — When quantity counts as ordered (problem)  
Today: A draft purchase order already counts as ordered and marks the requisition “PO Created”. Closing an order gives the quantity back to the requisition.  
New system: Quantity counts as ordered only once the purchase order is Confirmed; while it is a draft the requisition shows “being ordered”. Short-closing an order returns the unreceived balance to the requisition, which can then be re-ordered or closed.

### R07 — Requisition numbering (problem)  
Today: There are two different requisition number series. “2026” is fixed in the number and nothing restarts on 1 April.  
New system: One series, for example PR/26-27/0001, restarting every 1 April. Numbers are never reused.


## Purchase order

### O01 — Rate on a new order (decide)  
Today: The rate is not filled in when an order is made from a requisition; it is typed every time.  
New system: The rate fills in from your last purchase order to the same vendor for the same product, showing that order’s date. It can be changed.

### O02 — Rate basis (keep)  
Today: Six rate bases: ₹ per kg (approximate weight × rate), per piece, per bar, per metre (quantity × length × rate), per lot and per service.  
New system: Keep all six. The basis chosen on the order carries through to the GRN and the bill, so an order priced per piece is also billed per piece.

### O03 — Checks before confirming (problem)  
Today: Confirming from the order screen checks rate, basis, unit and weight. The “Confirm” button on the order card skips the vendor-on-hold, GSTIN and unit checks.  
New system: One set of checks wherever an order is confirmed: vendor active and not on hold, GSTIN valid, and every line has rate, basis, unit and (for kg lines) weight.

### O04 — Approval of large orders (decide)  
Today: No approval and no value limit — any order of any value can be confirmed and sent.  
New system: Orders above a value you set (for example ₹5 lakh) need the Owner’s approval before they can be sent. Below it, Purchase can confirm on its own.

### O05 — GST on the order (problem)  
Today: One house rate of 18% is applied to the whole order. HSN is printed per line but not used.  
New system: GST is taken per line from the product’s HSN. IGST, or CGST + SGST, is decided by comparing the vendor’s state with yours.

### O06 — Delivery date (decide)  
Today: Delivery date defaults to the next day. A date later than the requisition’s required-by date only gives a warning.  
New system: Delivery date must be entered — no default. If it is later than the required-by date, a reason is asked for.

### O07 — Payment and freight terms (problem)  
Today: Payment terms and freight terms are printed on the order but do nothing.  
New system: Payment terms fill in from the vendor’s credit days and carry to the bill’s due date. Freight terms (Paid, To-Pay, Ex-works) carry to the GRN and decide whether a freight estimate is expected.

### O08 — Mill test certificate (problem)  
Today: Ticking “MTC required” is not enforced, yet the printed terms tell the vendor that material without an MTC will not be accepted.  
New system: If the order says MTC required, the GRN cannot be posted without the MTC uploaded — unless the Owner or QC accepts the material “pending MTC”, with a reason.

### O09 — Order status steps (keep)  
Today: Draft → Confirmed → Sent. Partially Received and Received are set only by GRNs. Closed at the end.  
New system: Keep these steps. Receipt statuses can only ever be set by a GRN, never by hand.

### O10 — Sending the order (problem)  
Today: Emailing an order marks it Sent; sending it on WhatsApp does not.  
New system: Sending by email, by WhatsApp or by hand (a “mark as sent” button) all record who sent it, how and when.

### O11 — Cancelling an order (keep)  
Today: Cancelling needs a reason and is refused once anything has been received.  
New system: Keep as it is.

### O12 — Short-closing an order (keep)  
Today: Allowed only from Partially Received, with a reason.  
New system: Keep. The unreceived balance goes back to the requisition (see R06).

### O13 — Revising an order (problem)  
Today: Each revision is saved as Rev 1, Rev 2 … with a reason, and received lines are locked. But the vendor and the rates can be changed with no approval.  
New system: Revisions keep their full history. The vendor cannot be changed once an order is Confirmed — cancel and raise a new one. A rate or quantity increase needs the same approval as a new order above the limit (O04).

### O14 — Receiving more than ordered (keep)  
Today: Up to 5% extra can be accepted by the Owner, a Manager or Purchase; above 5% only the Owner. This works for pieces, but extra kg is only displayed (see N05).  
New system: Keep the 5% rule, and apply it to kg exactly as to pieces.

### O15 — Keeping customers off the order (keep)  
Today: A check stops customer names, sales order numbers and requisition numbers from appearing on a purchase order.  
New system: Keep. The link to the customer’s order is kept inside the system but never printed for the vendor.

### O16 — Order register and companies (keep)  
Today: Since v4_459 every order belongs to one company. The register shows only the open company’s orders and opens exactly the row you click.  
New system: Keep.


## Goods receipt (GRN)

### N01 — GRN basics (keep)  
Today: One vendor per GRN. Vendor, challan number and challan date are compulsory. Numbered GRN/26-27/001, never reused.  
New system: Keep as it is.

### N02 — Same challan entered twice (decide)  
Today: The same vendor + challan number is blocked across all years, ignoring spaces and capitals.  
New system: Blocked within the financial year. A match from an earlier year only warns, because many vendors restart challan numbers every April.

### N03 — Receiving without a purchase order (problem)  
Today: Allowed for exceptional types with a reason. The approver’s name is typed in, not checked.  
New system: Allowed only after the Owner or Purchase Head approves it in the system.

### N04 — Receiving against a draft order (problem)  
Today: Draft orders appear on the GRN screen and their kg lines can be received.  
New system: Only Confirmed or Sent orders can be received against.

### N05 — Extra kg received (problem)  
Today: Kg received above the order is shown but not stopped.  
New system: The same 5% rule as pieces (O14).

### N06 — What counts as received (keep)  
Today: Received on the order = received − rejected. Bars on Hold, Rework or Pending count as received.  
New system: Keep. Held bars count as received but are not available to sell (see Q09).

### N07 — Sample receipts (problem)  
Today: Samples received become normal sellable stock.  
New system: Samples go to a separate “Samples” location and cannot be sold unless someone moves them, with a reason.

### N08 — Correcting a posted GRN (decide)  
Today: A posted GRN cannot be edited or cancelled. Only heat number, make and MTC can be added later.  
New system: Stays locked. A wrong GRN is corrected by a reversal, approved by the Owner, and only if no bar from it has been sold or cut. Then it is entered again correctly.

### N09 — Stock value at receipt (decide)  
Today: The GRN makes no accounting entry. Stock value = kg × the line rate; the order rate fills in but can be changed without any check, and the order’s rate basis is ignored.  
New system: The GRN values stock at the order rate on the order’s basis. Changing the rate on the GRN needs a reason and is flagged. The accounting entry is made by the purchase bill.

### N10 — Bars kept for a customer (problem)  
Today: Bars earmarked for a customer are not actually reserved — they can still be picked for another order.  
New system: Bars earmarked against a sales order are reserved and cannot be picked for another order unless released.

### N11 — Opening stock (problem)  
Today: Heat number is optional, there is no MTC, the rate can be 0, and bars imported from CSV get weight 0.  
New system: Opening stock needs product, length, weight and a rate above 0. Heat and MTC are optional but listed as missing. Import uses the same checks.


## Bars, weights and quality check

### Q01 — Bar numbers (problem)  
Today: Bar codes are date + serial number and have nothing to do with the product. Codes typed in by hand are ignored.  
New system: Product code + running number, as in Masters P01: P-00123/0007. Bundle mode stays for small sizes.

### Q02 — Printing labels (problem)  
Today: Labels can be printed only before the GRN is posted.  
New system: Labels can be printed or re-printed at any time; re-prints are marked “Reprint”.

### Q03 — Three weights (keep)  
Today: Every line keeps three weights: the vendor’s, the calculated one and the actual weighed one.  
New system: Keep all three on every line.

### Q04 — Splitting the actual weight (problem)  
Today: Actual weight is entered per line and split equally across the bars, whatever each bar’s length.  
New system: Split in proportion to each bar’s length — or weighed bar by bar when you choose.

### Q05 — Weight tolerance (problem)  
Today: Tolerance is ±2% and the operator can change it. “Supervisor approval” is an OK click by the same person. A weighbridge photo is required outside tolerance.  
New system: Tolerance is set by the Owner in settings. Outside tolerance needs approval by a different person, plus the weighbridge photo.

### Q06 — Bar lengths (problem)  
Today: Every length defaults to 3000 mm and is marked “Measured” even if nobody measured it.  
New system: Length defaults to the order’s mill length (Masters P09) and is marked “Nominal”. It becomes “Measured” only when someone enters or confirms it.

### Q07 — Heat number and MTC (decide)  
Today: Heat number is optional and not checked. Only the MTC’s file name is kept, not the file.  
New system: Heat number required for tool, alloy and die steel (your choice for other material). The MTC file itself is stored, linked to its heat, and can be printed with the sales invoice.

### Q08 — Marking QC per bar (problem)  
Today: QC results are given by position in the list, not by choosing the bar.  
New system: Each QC result is recorded against the bar’s own number — scanned or picked.

### Q09 — Hold and release (problem)  
Today: Held bars are kept out of sales orders, cutting, transfers and challans. Releasing is one click with no reason. Dashboard totals include held bars.  
New system: Keep the exclusion. Release needs QC or the Owner and a reason. The dashboard shows held stock separately.

### Q10 — Rejected bars (problem)  
Today: Rejected bars never enter stock, and no debit note is made.  
New system: Rejected bars go to a “Rejected — return to vendor” location and a draft debit note starts automatically (see D-section).

### Q11 — Rack location (problem)  
Today: Every bar is prefilled with rack W-A/R12/C3/L2/P05. There is no list of racks.  
New system: The rack is chosen from a rack list. No prefill.


## Purchase bill

### B01 — Bills without a GRN (decide)  
Today: No bill can be made without a GRN, and only Supplier-type vendors can be billed.  
New system: Material bills always need a GRN. Service and expense bills (job work, repairs, rent) are entered without a GRN as a separate “expense bill” type.

### B02 — GRNs held by a draft bill (problem)  
Today: Any bill, even a draft, holds its GRNs so no other bill can use them. Changing the vendor keeps the earlier vendor’s GRNs on the bill.  
New system: Changing the vendor clears the earlier vendor’s GRNs. A GRN held by a draft shows which draft holds it, and the Owner can release it.

### B03 — Rejected bars on the bill (problem)  
Today: Rejected bars stay on the bill line and get a share of landed cost.  
New system: Rejected bars are left out of the bill’s stock value. If the vendor billed them, a debit note recovers them (D01).

### B04 — Vendor’s billed weight (keep)  
Today: Billed weight comes from the vendor’s challan; if missing, ours is used with a warning. Since v4_459 a kg-priced line cannot be submitted or posted until the vendor’s billed kg is entered, or someone confirms ours with a reason. The draft still saves.  
New system: Keep the v4_459 rule.

### B05 — Bill rate vs order rate (problem)  
Today: The bill rate is never compared with the order. The rate basis is lost — everything is billed as kg × rate.  
New system: Each line shows order rate beside bill rate. A higher bill rate needs approval before posting. The basis follows the order (O02).

### B06 — GST on the bill (keep)  
Today: Only the Owner can override GST, with a reason of at least 8 characters. Place of supply uses the state name.  
New system: Keep the Owner-only override. Place of supply uses the state code (27 = Maharashtra), checked against the first two digits of the vendor’s GSTIN.

### B07 — Round-off (keep)  
Today: Round-off above ₹1 stops posting.  
New system: Keep, as in Masters G13.

### B08 — Same bill entered twice (keep)  
Today: The same vendor + invoice number is blocked, including drafts.  
New system: Keep, checked within the financial year (GST invoice numbers are unique per year).

### B09 — Invoice date and numbering (keep)  
Today: Invoice date is required to submit, cannot be in the future or after the voucher date. Numbered PV/26-27/001.  
New system: Keep as it is.

### B10 — Due date (problem)  
Today: Due date = vendor’s basis + credit days, but a bill can be posted without one.  
New system: Due date is compulsory. It comes from the order’s payment terms (O07) and feeds payables and the MSME alert (Masters V11).

### B11 — Billing one GRN in parts (decide)  
Today: Exists inside the program, but there is no screen for it.  
New system: Your choice: allow one GRN to be billed on two or more vendor invoices — yes or no.

### B12 — Removing a draft bill (problem)  
Today: A draft bill cannot be deleted from the screen.  
New system: A draft can be cancelled with a reason. It stays in history and is never erased.

### B13 — When a bill becomes payable (problem)  
Today: Bills count in payables from the Verified stage, before posting.  
New system: Only posted bills count in payables.

### B14 — Sending to Tally (keep)  
Today: Only posted bills are exported, as a file.  
New system: Keep posted-only. How it reaches Tally is settled in the Tally group.


## Freight and landed cost

### F01 — Charges on a bill (problem)  
Today: Charges are picked from the charges list and spread by kg. The “add to landed cost” tick is ignored.  
New system: Each charge is either added to stock cost (spread by kg) or booked as an expense, exactly as ticked.

### F02 — GST you cannot claim back (problem)  
Today: Blocked GST on charges is still counted as GST you can claim.  
New system: As Masters G11 (awaiting your re-confirmation).

### F03 — Landed cost per kg (decide)  
Today: Landed ₹/kg = (material + charges) ÷ vendor’s billed kg.  
New system: Landed ₹/kg = (material + charges + transporter freight) ÷ kg accepted into stock, leaving out rejected bars.

### F04 — Freight estimate (problem)  
Today: For To-Pay freight the estimate is typed by hand and only displayed. The rate-contract estimate has no button.  
New system: As Masters T05: estimated automatically from the rate contract.

### F05 — Transporter’s bill (late freight) (problem)  
Today: The transporter’s invoice is recorded, duplicates are blocked and a different person approves it — but the amount never reaches stock cost, payables or Tally, and the difference flag is not enforced.  
New system: Transporter bill as in Masters T04. Its amount is added to the landed cost of the GRNs it carried, becomes payable, and goes to Tally. A difference above a limit you set needs approval.


## Approvals and corrections

### A01 — Who approves a bill (decide)  
Today: Draft → Pending Approval → Posted. “Approve & Post” does both at once, and one person can do every step.  
New system: Draft → Submitted → Posted. The person who entered the bill cannot approve it.

### A02 — Editing after submitting (problem)  
Today: A bill waiting for approval can be edited without fresh approval. “Return for correction” fails on Verified bills.  
New system: Any edit after submitting sends the bill back for approval. “Return for correction” works at every stage before posting.

### A03 — Posting (keep)  
Today: Posting runs a check list, undoes everything if one step fails, and keeps a locked copy of the bill.  
New system: Keep.

### A04 — Corrections after posting (problem)  
Today: Only transporter, LR, vehicle, invoice number/date and remarks can be amended; the person who asks cannot approve. Changing the invoice number does not repeat the duplicate check.  
New system: Keep the short list and the two-person rule. Changing the invoice number or date repeats the duplicate check.

### A05 — Locking a period (decide)  
Today: A “Locked” status exists but there is no button for it.  
New system: Bills lock automatically when you close the month in accounts (settled in the Money group).


## Returns and debit notes

### D01 — Where debit notes come from (problem)  
Today: Debit notes are made in the Material Complaint module at a flat 18%, with no CGST/SGST/IGST split, and are not linked to the bill.  
New system: A debit note is raised from a posted bill or from rejected bars on a GRN. It takes lines, rates and GST from that bill, split correctly.

### D02 — Returning material (decide)  
Today: Rejected bars never enter stock, so there is nothing to send back on paper.  
New system: Returned bars leave stock on a delivery challan to the vendor. Debit note value = returned kg × billed rate + GST.

### D03 — Rate difference or short weight (decide)  
Today: No separate way — only through Material Complaint.  
New system: A debit note can also be raised for a rate difference or a weight shortage, with no material movement.

### D04 — Adjusting against the bill (problem)  
Today: Because debit notes are not linked to the bill, payables and Tally cannot adjust them against it.  
New system: Each debit note reduces that bill’s balance in payables and is sent to Tally against the same bill.
