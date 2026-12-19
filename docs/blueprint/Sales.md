# Blueprint — Sales

Written record of the Sales rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (87 rules):** 60 agreed · 27 updated from owner's note.

References: E quotation · S sales order · H credit control · L delivery challan · I sales invoice · K credit notes.


## Quotation

### E01 — One quotation screen  
Status: Agreed · Flag: problem  
**Rule:** One quotation screen. An enquiry in CRM links to the quotation made from it.  
Prototype today: There are two quotation screens: the main one, and an older one inside CRM with its own number series.  

### E02 — Customer on a quotation  
Status: Updated from owner's note · Flag: decide  
**Rule:** Pick a customer from the master, or type a new customer’s name with whatever details you have — no checks at this stage. A new customer becomes a full customer, with all the Masters checks (C04), when the order is placed.  
Prototype today: You can pick a customer from the master, use a “prospect” card, or just type a name. A quotation with a typed name and a ₹0 rate was accepted.  
Owner's earlier note: “We can also make quotation by typing an initial information of new customer because we wont be having full information.”  
Earlier wording: ~~Pick a customer from the master, or a prospect with name, state and contact (state is needed for GST). A prospect becomes a full customer, with all the Masters checks (C04), when the order is placed.~~

### E03 — What a quotation needs  
Status: Agreed · Flag: problem  
**Rule:** Customer or prospect, a validity date, and every line with product, quantity and rate.  
Prototype today: Only one line is required. Customer, rate and validity can all be missing.  

### E04 — Quotation numbering  
Status: Agreed · Flag: problem  
**Rule:** One series, for example QT/26-27/0001, restarting every 1 April. Settings are locked once the first quotation is issued. Numbers are never reused.  
Prototype today: Numbers look like QT-260004 and never restart on 1 April; the prefix and next number can be edited in Settings. The CRM screen uses a second series, QT/26-27/0001.  

### E05 — Validity  
Status: Updated from owner's note · Flag: problem  
**Rule:** Validity is set once — 7 days by default, can be changed — and printed in one place. After that date the quotation shows as expired; extending it needs a revision.  
Prototype today: “Valid until” is reset to today + 15 days every time the quotation is saved. The validity written in the terms is a separate field and can disagree.  
Owner's earlier note: “7 days should be default”  
Earlier wording: ~~Validity is set once (15 days by default, can be changed) and printed in one place. After that date the quotation expires; extending it needs a revision.~~

### E06 — Changing a sent quotation  
Status: Agreed · Flag: problem  
**Rule:** Once sent, any change to rate, quantity, lines or terms makes a new revision with a reason. The earlier version is kept.  
Prototype today: Some changes after sending make a revision with a reason. But once a quotation shows “Prepared” after sending, edits overwrite it silently, and rates and terms on the card can be changed at any status.  

### E07 — Rate on a quotation  
Status: Agreed · Flag: keep  
**Rule:** Keep as it is.  
Prototype today: Typed by hand. The box shows this customer’s last rate (or the average), a button fills the rate recommended by the pricing screen, and cost comes from vendor quotes or landed cost.  

### E08 — Rate basis (per kg, per piece, per metre)  
Status: Agreed · Flag: problem  
**Rule:** Each line has its basis — kg, piece, bar or metre (Masters P10) — and totals use it. The basis carries to the order, challan and invoice.  
Prototype today: Totals and the printed quotation always use rate × kg. A line priced ₹1,000 per piece × 2 pieces saved ₹2,360 but printed ₹73,160.  

### E09 — GST on a quotation  
Status: Updated from owner's note · Flag: problem  
**Rule:** No HSN on the quotation. GST is shown as one figure at the product’s rate (18% for steel). It is split into IGST or CGST + SGST only when the customer’s state is known.  
Prototype today: One rate (18%) for the whole quotation, with no HSN per line. Choosing “Inclusive of GST” in the terms changes the words but not the maths.  
Owner's earlier note: “HSN is not used in quotation. It has no use. GST calculation should be used no connection with the state if not mentioned.”  
Earlier wording: ~~GST per line from the product’s HSN. IGST, or CGST + SGST, from the customer’s state. If “inclusive of GST” is offered, the figures are worked out that way.~~

### E10 — Alternative options (A / B)  
Status: Agreed · Flag: problem  
**Rule:** Each option has its own total. The customer accepts one option, and only that option becomes the order.  
Prototype today: A quotation can offer alternatives, but the printed grand total adds all options together, and margin is worked out on the combined total.  

### E11 — Terms and the printed header  
Status: Agreed · Flag: problem  
**Rule:** The print shows only the terms chosen on that quotation.  
Prototype today: Seven terms are chosen from lists and print correctly. But the print header always says “Delivery: Ex-works Vasai” and “Payment: as per terms”, which can contradict the chosen terms.  

### E12 — Low-margin quotations  
Status: Agreed · Flag: decide  
**Rule:** Every line’s margin is checked. Below a limit you set, the Owner must approve before the quotation can be sent or printed. A line with no cost entered counts as needing approval.  
**Changed by the owner, 12 Oct 2026 (built so in Phase 4a1):** no approval. The quotation is sent, and the Owners get an alert naming each line below the limit (default 10 %) and each line with no known cost. Margins are shown to Owners only.  
Prototype today: The margin check runs only when sending. The Owner role skips it, a line with no cost is never checked, the request covers only line 1, and printing is never blocked.  

### E13 — Confidential words in emails  
Status: Agreed · Flag: problem  
**Rule:** One rule for every email: confidential content is blocked; only the Owner can override, and the reason is recorded.  
Prototype today: Quotation emails are scanned for internal words and costs, but “Send anyway (logged)” writes no log. Sales order emails block outright.  

### E14 — Turning a quotation into an order  
Status: Updated from owner's note · Flag: problem  
**Rule:** An accepted quotation — even an expired one — can become an order (the chosen option). Once confirmed, the order goes through exactly the same checks as a new order.  
Prototype today: One click copies all lines into a confirmed order. Expired, lost or rejected quotations can still be converted, and the new order skips the credit-hold and credit-limit checks.  
Owner's earlier note: “Expired quotation can also become an order. After confirmation  it goes through exactly the same checks as a new order.”  
Earlier wording: ~~Only an accepted, unexpired quotation (the chosen option) can become an order, and it goes through exactly the same checks as a new order.~~

### E15 — Machining and grinding on quotations  
Status: Agreed · Flag: decide  
**Rule:** Each quotation line has an option “with machining / grinding”, which you can tick for all lines at once or for selected lines. A ticked line shows finish size and rough size, the M&G process, and its M&G rate and calculation. The M&G part carries to the order and to the M&G (job-work) module.  
Example: Pune Precision asks for 10 pieces P20, finish size 98×48×200, ground. You tick M&G on that line: the rough size (102×52×205) is worked out, the process “surface grinding, all sides” at ₹45/pc is added, and the quotation shows material plus M&G. Lines without M&G stay plain. You can tick all lines at once.  
Prototype today: Quotation lines can carry machining and grinding (M&G) sell and buy rates, edited on the quotation card.  
Owner's earlier note: “Your note on the Quotation section: “Many customers we give quotation with machining and grinding rates… We can select all lines at once for M&G or selected lines also.””  


### Vendor RFQ (added by the owner, 28 Nov 2026)  
Status: Agreed  
**Rule:** From an enquiry, 3 to 5 vendors or brokers are asked with one message that never names the customer, our rate or the other vendors. Their pasted replies are read into boxes a person checks. Rates are compared by landed ₹ per kg (rate + brokerage + freight from the delivery point). The chosen one is the cost on the quotation while the vendor holds it; choosing one that is not the lowest needs a reason. When the sales order is confirmed, Purchase makes the draft purchase order from it.  


## Sales order

### S01 — Ways to create an order  
Status: Agreed · Flag: problem  
**Rule:** Keep direct entry, PO reading, the Excel template and quotation — all through one save with the same checks. The dead CRM path is removed.  
Prototype today: Direct entry, reading the customer’s PO (text or file), the Excel template, or from a quotation. A fifth path in CRM writes an order nobody can see.  

### S02 — What an order needs  
Status: Agreed · Flag: decide  
**Rule:** A draft can be incomplete. To confirm: customer (plant), the customer’s PO number and date (or “verbal order” with the person’s name), delivery date, and every line with product, quantity, rate and basis.  
Prototype today: Only a customer and one line. Customer PO number and date, rate and delivery date are optional; a confirmed order with ₹0 rate and no PO saved.  

### S03 — Size problems on a line  
Status: Updated from owner's note · Flag: problem  
**Rule:** A “must fix” size problem stops the order from being confirmed. For a light cut before M&G, tick “light cut” on the line: rough size is then deliberately the same as finish size, the check accepts it, and the job card and challan print “light cut”, so nobody mistakes it for an error.  
Prototype today: Red “must fix” size warnings are shown but do not stop saving.  
Owner's earlier note: “Rough size is important or we can have a mechanism where sometimes party say make a light cut for M&G, at that moment we take the rough and finish sizes as same. will there be confusion at coding end ? or make some new system to easily identify it.”  
Earlier wording: ~~Example: a line where the finish size is bigger than the rough size, or a size is missing. Today the order saves anyway. New system: the order cannot be confirmed until it is fixed. You marked this “Missing something” — please write what is missing.~~

### S04 — Order numbering  
Status: Agreed · Flag: problem  
**Rule:** One series, for example SO/26-27/0001, restarting every 1 April. Numbers are never reused.  
Prototype today: SO/26-27/ + the highest number + 1, with “26-27” fixed in the program, so nothing restarts on 1 April. Demo orders use a different length.  

### S05 — Delivery date  
Status: Updated from owner's note · Flag: problem  
**Rule:** Delivery date defaults to 3 working days after the order is confirmed, and can be changed. Cutting is planned by it.  
Prototype today: There is no delivery-date box on the order. Cutting treats the order date as the due date.  
Owner's earlier note: “Atleast minimum 3 working days should be default date after confirmation of SO.”  
Earlier wording: ~~Each order has a delivery date (and a line can have its own). Cutting is planned by it.~~

### S06 — Units, quantity and weight  
Status: Updated from owner's note · Flag: problem  
**Rule:** Keep the units. Weights are in kg to 3 decimals everywhere — typing 25.5 is stored and shown as 25.500 kg (this changes Masters P08 from 2 to 3 decimals). The weight shown is the weight billed.  
Prototype today: The unit sets the rate basis and the billing quantity converts automatically — this works. Weight is rounded to 0.5 kg, and a weight typed by hand shows on screen but is not used for per-kg billing.  
Owner's earlier note: “Weight should be actual with 3 decimal Example - 25.500 Kg
MAy be in purchase i have written 2 decimal, Kindly make it 3 decimal.
If Weight is written as 25.5 kg it should directly have a input of 25.500 kg”  
Earlier wording: ~~Keep the units. Weight follows Masters P06 and P08 (calculated to 2 decimals), and the weight shown is the weight billed.~~

### S07 — GST on an order  
Status: Agreed · Flag: problem  
**Rule:** GST per line from the product’s HSN, the same as on the invoice (Masters G06).  
Prototype today: Always 18%, with no HSN per line. The sales-ledger list offers 12%, 5% and Exempt, but tax stays 18%.  

### S08 — When cutting is planned  
Status: Agreed · Flag: problem  
**Rule:** Only a confirmed order creates cutting requirements. Drafts do not.  
Prototype today: Every save — even a draft — creates cutting requirements in the planning queue.  

### S09 — Advance orders  
Status: Agreed · Flag: decide  
**Rule:** For an advance order, cutting may start, but the challan cannot be made until the advance is received — unless the Owner releases it with a reason.  
Prototype today: Payment terms (13 choices, including 100%, 50% and 25% advance) are frozen at confirmation. The advance is only displayed; nothing waits for it.  

### S10 — Freight terms  
Status: Agreed · Flag: problem  
**Rule:** Each order has freight terms — Paid, To-Pay, Ex-works or Door delivery. They carry to the challan and invoice and decide whether a freight charge line is added.  
Prototype today: The transporter comes from the customer master or the last order. There is no freight-terms field; freight is just an “other charge” line.  

### S11 — Printed order and confirmation  
Status: Updated from owner's note · Flag: problem  
**Rule:** Keep the email checks. The customer’s print is only for confirmed orders and shows finish size — plus rough size when machining or grinding is to be done — pieces and kg, and the rate basis in figures (₹/kg, ₹/pc). Never internal fields.  
Prototype today: The confirmation email checks status, contacts and confidential words, and shows no rates — this works. But the printed order prints drafts with rates, shows the rough cutting size (with our allowance) and the internal priority, and the email can say “2 Kg” when 2 means pieces.  
Owner's earlier note: “The customer’s print is only for confirmed orders and shows finish size and rough size if m&G has to be made, pieces - Qty and kg, and the rate basis in numbers.”  
Earlier wording: ~~Keep the email checks. The customer’s print is only for confirmed orders and shows finish size, pieces and kg, and the rate basis in words — never internal fields.~~

### S12 — Changing a confirmed order  
Status: Updated from owner's note · Flag: problem  
**Rule:** A confirmed order changes only through Amend, with a reason. No approval is needed: the Owner gets an alert, and every change is recorded — who, when, old and new values.  
Prototype today: “Amend” asks for a reason and sends big changes to the Owner. But changing the customer or raising the rate is never treated as big, and simply reopening and saving a confirmed order overwrites it with no amendment (“Save Draft” even turns it back into a draft).  
Owner's earlier note: “There is no need of owners approval, just a alert to owners.
but the audit trail should be registered.”  
Earlier wording: ~~A confirmed order changes only through Amend. Changing the customer, quantity, rate (up or down), grade, size, delivery date or terms needs the Owner’s approval. There is no other way to edit it.~~

### S13 — Hold and cancel  
Status: Agreed · Flag: problem  
**Rule:** Hold stops cutting, challan and invoice until released with a reason. Cancel stays Owner-only. Saving never changes the status.  
Prototype today: Cancel is Owner-only and shows the effects first. Anyone can put an order on hold. Saving a held or cancelled order silently makes it Confirmed again, and cutting and dispatch never look at the hold.  

### S14 — Short-closing an order  
Status: Agreed · Flag: problem  
**Rule:** Short close only after something has been dispatched. With nothing dispatched it is a cancel, which is Owner-only.  
Prototype today: Short close needs a reason and records the shortfall. But any role can short-close an order with nothing dispatched — which is a cancel in disguise.  

### S15 — Reopening closed or cancelled orders  
Status: Updated from owner's note · Flag: decide  
**Rule:** Closed and cancelled orders are not reopened. A “repeat order” button copies an earlier order — all lines or only the lines you pick — into a new order. It works even while the earlier order is still in progress.  
Prototype today: “Amend” reopens a closed or cancelled order after one confirmation box.  
Owner's earlier note: “Copy order or repeat order is a good idea with selection of fel line orders also and not a full order.
If order is in process and repeat order has be ordered, make some mechanism also to repeat the order with a complete new order.”  
Earlier wording: ~~Closed and cancelled orders cannot be reopened. Make a new order — a “copy order” button fills it in.~~


## Credit control and approvals

### H01 — Credit limit  
Status: Agreed · Flag: problem  
**Rule:** As Masters C09. Exposure = unpaid invoice balances + challans not yet invoiced + open confirmed orders + this order. Over the limit, the order and the challan stop until the Owner approves.  
Prototype today: Only a yes/no question when saving the order, which anyone can click through. It counts unpaid invoices only — not this order, other open orders, or challans not yet invoiced — and counts part-paid invoices in full.  

### H02 — Overdue invoices  
Status: Updated from owner's note · Flag: decide  
**Rule:** Overdue invoices do not stop orders or challans — only the credit limit does (H01). The customer’s overdue invoices are shown when making an order, for information.  
Prototype today: Not checked anywhere.  
Owner's earlier note: “Unless the credit limit is achieved, till that time do not stop.”  
Earlier wording: ~~If the customer has an invoice overdue by more than a number of days you set, a new order or challan needs the Owner’s approval.~~

### H03 — Credit hold  
Status: Agreed · Flag: problem  
**Rule:** As Masters C08: a hold stops new orders, challans and invoices on every screen. The Owner releases it with a reason.  
Prototype today: The hold really blocks only on one save path of the order. It is not checked on the challan, the invoice, or when a quotation turns into an order.  

### H04 — Approval to confirm an order  
Status: Updated from owner's note · Flag: decide  
**Rule:** No approval to confirm an order. If any line is below your margin limit, the Owner gets an alert.  
Prototype today: None. A separate pricing board exists, but it only blocks the order email — never confirmation or cutting.  
Owner's earlier note: “Dont need an owners approval, it should only sent an alert to owner.”  
Earlier wording: ~~Orders with any line below your margin limit need the Owner’s approval before confirming. Orders at normal margin confirm straight away.~~

### H05 — Who may approve  
Status: Agreed · Flag: problem  
**Rule:** Real logins (Phase 1). Approvals by the Owner or Accounts Head are checked by the server, so no button can skip them.  
Prototype today: Every “Owner only” rule depends on a role button anyone can switch.  


## Delivery challan and dispatch

### L01 — Which challans need an order  
Status: Agreed · Flag: keep  
**Rule:** Keep.  
Prototype today: Customer-delivery challans need a sales order. Branch, material-return, replacement and scrap challans do not.  

### L02 — Choosing the order  
Status: Agreed · Flag: problem  
**Rule:** Any confirmed order with material ready can be chosen.  
Prototype today: The create screen lists only 4 demo orders. Real orders reach a challan only through the “Material Ready” board.  

### L03 — One customer per challan  
Status: Agreed · Flag: decide  
**Rule:** One customer, one plant and one delivery address per challan. Whether several orders may share one challan is set per customer: “one challan per PO” for customers who need it, otherwise several orders of that customer may go together. Mark Correct if this matches what you meant.  
Example: Pune Precision sends PO 4501 and PO 4502. If they need “one challan per PO”, two challans go even on one truck. Otherwise both orders go on one challan. You set this once per customer.  
Prototype today: Checked only on the items ticked in one go, so items from two customers can end up on one challan. Changing the order keeps the old lines. The job-work screen mixes several orders freely.  
Owner's earlier note: “It depends, customer need as per PO also.”  
Earlier wording: ~~One customer, one plant and one delivery address per challan, checked on every line. Several orders of that same customer and address may go on one challan.~~

### L04 — Sending more than ordered  
Status: Updated from owner's note · Flag: problem  
**Rule:** Sending more than ordered: up to 20% extra, the Owner gets an alert; above 20%, the Owner must approve. The 20% can be changed in settings.  
Prototype today: Partial deliveries work, but nothing stops sending more than was ordered.  
Owner's earlier note: “Needs only alerts. If Sending more than ordered more than 20% needs an approval and less than 20% it should send an alerts only.
This input can be change in settings.”  
Earlier wording: ~~Sending more than ordered needs the Owner’s approval.~~

### L05 — Challan and invoice numbers  
Status: Updated from owner's note · Flag: problem  
**Rule:** Challan and invoice share one running number that continues year after year — it does not restart on 1 April. One challan always has exactly one invoice with the same number. At go-live you enter the last number you used, and the system continues from there.  
Example: Your last challan and invoice number today is 1240. At go-live you type 1240; the next challan is 1241 and its invoice is also 1241. If one invoice had to cover challans 1241 and 1242, the numbers could no longer match — that is the clash with I01.  
Prototype today: At least four formats are in use (V-26-27/…, DC/26-27/…, free text, BT/26-27/…). Anyone can type their own number. Numbers are used up just by opening the screen, so gaps appear.  
Owner's earlier note: “one challan one bill. No 2 challans 1 bill
No every 1st april we do not start with new number, it is continuation from years.”  
Earlier wording: ~~Challan and invoice share one running number: the challan gets the next number, and its invoice carries the same number. At go-live you type the last number you used, and the system continues from there. Because the numbers match, one invoice covers one challan. Mark Correct if this is right. In the note, say whether the number restarts every 1 April, and whether one invoice must ever cover several challans.~~

### L06 — Delivery address  
Status: Agreed · Flag: problem  
**Rule:** Choose any delivery address of the customer’s plant (Masters C12). The full address prints.  
Prototype today: Takes the order’s default address; a different address can be typed but only 30 characters are kept.  

### L07 — Transporter, vehicle and LR  
Status: Agreed · Flag: keep  
**Rule:** Keep. LR number and date can be added later, until the challan is invoiced.  
Prototype today: Transporter from the master (or “customer’s tempo / self pick-up”), vehicle from that transporter’s list. LR number and date cannot be added later.  

### L08 — Freight terms on the challan  
Status: Agreed · Flag: problem  
**Rule:** Taken from the order (S10) and printed.  
Prototype today: Not on the challan.  

### L09 — Quality before dispatch  
Status: Updated from owner's note · Flag: problem  
**Rule:** No QC step before dispatch. Defects are caught when the cut pieces are weighed, and the challan is made directly. (Bars put on hold at receipt — Purchase Q09 — still cannot be cut or sent.)  
Prototype today: Finished cutting jobs go on a challan whether or not quality approval is done.  
Owner's earlier note: “No QC. If there would be any defect it will be directly checked when weight is measured.
So no approvals, direct making challan.”  
Earlier wording: ~~Only quality-passed pieces and bars can go on a challan. Held bars are excluded (Purchase Q09).~~

### L10 — Grade check  
Status: Updated from owner's note · Flag: problem  
**Rule:** Each challan line may show the ordered grade or the equivalent actually supplied — your choice per line. Stock always comes out of the actual bar that was cut, under its real grade.  
Prototype today: Nothing checks that the grade on the challan matches the order. Hand-typed lines take any grade.  
Owner's earlier note: “Sometimes we deal in equivalent grades but we may write the equivalent grade or ordered grade only. It should be optional but inventory should be managed from the bar it been cut.”  
Earlier wording: ~~Only the ordered grade, or an approved equivalent (Masters P05). No hand-typed lines on customer deliveries.~~

### L11 — Printing an equivalent grade name  
Status: Agreed · Flag: decide  
**Rule:** When the customer ordered by another name (for example 1.2311 for P20), the challan and invoice can print that name, while stock always keeps the real grade.  
Prototype today: The screen offers display names such as “Equivalent” or a make, but the print ignores them and prints our internal grade.  

### L12 — When stock goes down  
Status: Updated from owner's note · Flag: problem  
**Rule:** Stock goes down when the cut piece is weighed after cutting. The challan then sends those pieces. Every challan line is a real stock item or cut piece — no lines typed by hand.  
Prototype today: Only when a cutting job is weighed. Saving or dispatching a challan never touches stock, and hand-typed, adjustment, return and scrap lines never touch it at all.  
Owner's earlier note: “After the cut or weight is measured, it has to be taken out of stock.”  
Earlier wording: ~~Cutting moves material from the bar to “cut — waiting for dispatch”. Dispatching the challan takes it out of stock. Every challan line is a real stock item.~~

### L13 — Weights on the challan  
Status: Updated from owner's note · Flag: problem  
**Rule:** For lines billed by kg, the scale weight is used. Outside the tolerance the Owner gets an alert. The tolerance itself can be changed only with the Owner’s approval.  
Prototype today: The weighed weight from cutting, or estimate × pieces. The ±10% check is only a colour; it never stops anything.  
Owner's earlier note: “Tolerance can be adjusted with owners approval.
Owner should get alert.”  
Earlier wording: ~~Example: a cut EN31 piece is 15.410 kg by calculation, but the scale shows 15.900 kg (+3%). For lines billed by kg, the scale weight is used. Choose what happens when the difference is more than the tolerance you set (say ±2%): Mark Correct = a second person approves. Mark Wrong = the Owner only gets an alert.~~

### L14 — One way to make a challan  
Status: Agreed · Flag: problem  
**Rule:** Today there are two ways to make a challan. The main Challan screen checks that a cut piece is not already on another challan. A “Raise challan” button on the Dispatch board skips that and every other check, ignores holds, and can make the same challan twice. New system: only one way to make a challan, with the same checks wherever you start.  
Prototype today: The main screen stops a cutting job going on two challans. The dispatch board’s “Raise challan” button skips every check, ignores holds and can make duplicates.  
Owner's earlier note: “Please explain”  
Earlier wording: ~~One way to create a challan, with the same checks wherever it starts.~~

### L15 — Credit checks at dispatch  
Status: Agreed · Flag: problem  
**Rule:** Credit hold and credit limit are checked when the challan is made (H01, H03).  
Prototype today: None.  

### L16 — Approval of a challan  
Status: Agreed · Flag: decide  
**Rule:** Normal customer challans need no approval — the credit checks are the gate. Return, scrap and replacement challans need the Owner’s approval.  
Prototype today: No approval step for any challan.  

### L17 — Challan status  
Status: Agreed · Flag: problem  
**Rule:** Keep the steps and add Cancelled. The challan shows Invoiced as soon as its invoice is posted.  
Prototype today: Ready → Vehicle → Dispatched → Delivered → Received → Closed or Invoiced. There is no “Cancelled”, and “Invoiced” is set only when someone presses Close.  

### L18 — Changing or deleting a challan  
Status: Updated from owner's note · Flag: problem  
**Rule:** Until the invoice is made, the challan can be edited — a weight corrected, or a rejected line removed (or handled through Material Complaint) — with a reason recorded. Once invoiced, any change needs a credit note. Challans are cancelled with a reason, never deleted.  
Prototype today: Items can be removed even after dispatch or invoicing. Anyone can delete any challan, including invoiced ones.  
Owner's earlier note: “Before making an invoice, we can edit the challan, sometimes it may have weight difference or if material is rejected before invoice, it may delete the line or we can route through material complaint module but we can edit in challan if invoice is not made and if invoice is made , credit note is compulsory.”  
Earlier wording: ~~Editable until dispatch, then locked. Cancelled with a reason, never deleted. After invoicing, changes only through a credit note.~~

### L19 — e-Way bill — how it will work  
Status: Updated from owner's note · Flag: problem  
**Rule:** The system works out each invoice’s value. Above the limit — ₹50,000 inter-state, ₹1 lakh within Maharashtra — the e-way bill number is entered before printing for dispatch. The limit is per invoice, not per day. When several invoices go on one truck, the Accounts team decides each time whether to make separate e-way bills or one consolidated e-way bill, and records it.  
Prototype today: The number is typed in. The check can be switched off by anyone, works on a value of ₹0 for cut pieces (so it is always demanded), three different value limits exist, and saving a blank number hides the warning.  
Owner's earlier note: “Not CA, Every time its not possible, All accounts team who are making the invoice can take this decision and make whatever is possible.”  
Earlier wording: ~~The system works out each invoice’s value. If an invoice is above the limit — ₹50,000 inter-state, ₹1 lakh within Maharashtra — the e-way bill number must be entered before printing for dispatch. The limit is per invoice, not per day: three invoices of ₹40,000 each need no e-way bill; one of ₹60,000 does. When several invoices go on one truck, each needs its own e-way bill, and a consolidated e-way bill for the truck can also be recorded. Only the Owner can switch the check off. Your CA confirms the limits.~~

### L20 — Customer receipt and shortages  
Status: Agreed · Flag: problem  
**Rule:** A shortage or damage recorded at receipt starts a complaint automatically.  
Prototype today: Signature, quantity, short or damaged, and photos are recorded. A shortage only shows a message.  


## Sales invoice

### I01 — Invoice from challans  
Status: Updated from owner's note · Flag: problem  
**Rule:** Every invoice is made from one challan and carries the same number (L05). Scrap sales are invoiced from their own challan, with their own HSN.  
Prototype today: An invoice is made only from a challan, and one invoice can cover several challans of the same customer — this works. But scrap-sale challans cannot be invoiced at all.  
Owner's earlier note: “Follows from your L05 note: one challan, one bill.”  
Earlier wording: ~~Keep invoicing from challans (one or several, same customer). Scrap sales can be invoiced from their challan, with their own HSN.~~

### I02 — Which challans can be invoiced  
Status: Updated from owner's note · Flag: problem  
**Rule:** Any challan can be invoiced, before or after dispatch — the material travels with both the challan and the invoice.  
Prototype today: Any customer challan without an invoice, even one not yet dispatched.  
Owner's earlier note: “Any challans can be invoiced because the rule is to send material with invoice and challans both”  
Earlier wording: ~~Only dispatched challans.~~

### I03 — Several challans on one invoice  
Status: Updated from owner's note · Flag: problem  
**Rule:** Not used: one invoice always covers exactly one challan (L05).  
Prototype today: Lines from the 2nd and later challans skip the order rate and product tax, and the “billed twice” check looks only at the first challan.  
Owner's earlier note: “Follows from your L05 note: one challan, one bill.”  
Earlier wording: ~~Every line takes its order rate and product tax, and every challan is checked.~~

### I04 — Billing a challan in parts  
Status: Agreed · Flag: decide  
**Rule:** Because one challan has exactly one invoice with the same number (L05), a challan is always invoiced in full. If less is to be billed, the challan is corrected before invoicing (L18), or a credit note is issued after. Mark Correct if that is right.  
Example: Challan 1241 has 10 pieces. The customer accepts only 8. Before invoicing, the challan is corrected to 8 pieces and invoice 1241 bills 8. If invoice 1241 was already made for 10, a credit note for 2 pieces follows.  
Prototype today: A partly billed challan counts as invoiced, so its balance can never be billed.  
Earlier wording: ~~The unbilled balance stays open for another invoice.~~

### I05 — Invoice numbering  
Status: Updated from owner's note · Flag: keep  
**Rule:** The invoice carries the same number as its challan (L05). The number continues year after year without restarting on 1 April. At go-live you enter the last number you used, and numbering continues automatically. Duplicates are always refused.  
Prototype today: INV/26-27/001, the year taken from the invoice date, restarting every 1 April, locked after the first invoice — this works. A second, unused numbering setting exists.  
Owner's earlier note: “Challan number and invoice number will be same , we are already running currently. after inserting the last number, it should be auto numbered.”  
Earlier wording: ~~Keep one series, for example INV/26-27/0001. Duplicates are always refused.~~

### I06 — Invoice date  
Status: Agreed · Flag: decide  
**Rule:** Today by default. Accounts may choose a date up to a few days back within an open month — never before the challan date and never in the future.  
Prototype today: Always today’s date; it cannot be changed.  

### I07 — Rate on the invoice  
Status: Agreed · Flag: problem  
**Rule:** The rate comes from the order, or from the pricing and rate module when the order has none. No price lists written inside the program. The rate basis follows the order. If the rate is changed on the invoice, a reason is recorded and the Owner gets an alert.  
Example: The order says ₹180/kg, so the invoice fills ₹180/kg. If Accounts changes it to ₹175, they must type why (“agreed discount, phone call 6 Oct”) and you get an alert. If the order had no rate, the invoice takes the rate from the pricing and rate screen.  
Prototype today: Taken from the order; if the order has none, from the challan or an old price list written into the program. The rate basis is lost — everything bills as kg × rate. A changed rate needs a reason, but there is no box to give one.  
Owner's earlier note: “Rate will be coming from order or from pricingand rate module.”  
Earlier wording: ~~Rate and basis always from the order (E08). A change needs a reason and the Owner’s approval. No price lists inside the program.~~

### I08 — Billed weight  
Status: Updated from owner's note · Flag: keep  
**Rule:** Billed weight starts from the challan weight. Lowering it needs a reason. Raising it is allowed with a short reason, and the Owner gets an alert.  
Example: Challan weight 500.000 kg. Accounts bills 495.000 kg → a reason is needed. Accounts bills 505.000 kg → in your version no reason is needed; in the suggested version a short reason is typed and you get an alert.  
Prototype today: The challan weight. It can be lowered with a reason, never raised.  
Owner's earlier note: “You chose the suggestion.”  
Earlier wording: ~~Billed weight starts from the challan weight. Lowering it needs a reason; raising it does not.~~

### I09 — Charges on the invoice  
Status: Agreed · Flag: problem  
**Rule:** Charges are taxed at their SAC rate (Masters G07).  
Prototype today: Freight, cutting, packing and others are picked from a list with their SAC — this works — but GST on them is always 18%, whatever the SAC.  

### I10 — Discounts  
Status: Agreed · Flag: decide  
**Rule:** A discount above a % you set needs the Owner’s approval.  
Prototype today: A % per line with no limit. The “discount approval” ticks are saved but do nothing.  

### I11 — Margin check on the invoice  
Status: Agreed · Flag: problem  
**Rule:** Following your choice for orders (H04): a low margin on the invoice does not stop it; the Owner gets an alert. Mark Correct if that is right, Wrong if invoices should still wait for approval.  
Example: Landed cost ₹160/kg, sold at ₹165/kg — below your margin limit. Correct: the invoice goes ahead and you get an alert. Wrong: the invoice waits until you approve it.  
Prototype today: A low margin raises an approval request, but approving and posting ignore it.  
Earlier wording: ~~An invoice waiting for margin approval cannot be approved.~~

### I12 — Round-off  
Status: Agreed · Flag: problem  
**Rule:** As Masters G13: at most ₹1, calculated in one place.  
Example: Invoice total ₹1,23,456.40 → ₹1,23,456 (round-off −0.40). Total ₹1,23,456.50 → ₹1,23,457 (+0.50). Never more than ₹1, posted to your round-off ledger in Tally.  
Prototype today: Nearest rupee, with no limit, worked out in two places in slightly different ways.  

### I13 — GST rate per line — explained  
Status: Agreed · Flag: problem  
**Rule:** Each product has an HSN code (for example 7228 for alloy steel bars), and each HSN code has a GST rate (18%). The invoice takes each line’s rate from that. If a product has no HSN, or the HSN has not been verified, the system cannot know the rate — today it quietly uses 0%. In the new system, such an invoice cannot be approved until the HSN is fixed, and the printed labels show the real rate.  
Prototype today: Taken from the product. If it cannot be found the line shows 0% “unresolved”, but saving and posting are not stopped. Printed labels always say “@18%” or “@9%”.  
Owner's earlier note: “Explain it . couldnt understood”  
Earlier wording: ~~As Masters G06: an unresolved rate stops approval. Labels print the real rate.~~

### I14 — Place of supply  
Status: Agreed · Flag: problem  
**Rule:** Decided by the GST rule for where the goods are delivered, including bill-to / ship-to cases (Masters G02). Our state comes from our GSTIN. Your CA confirms the cases.  
Prototype today: Decided only from the customer’s state against a fixed “27”. The delivery address is ignored.  

### I15 — Unregistered and special customers  
Status: Updated from owner's note · Flag: decide  
**Rule:** Unregistered (B2C) invoices are allowed, with state required. Exports, SEZ supplies and supplies to merchant exporters at 0.1% GST are supported. TCS as Masters G14. Your CA confirms the documents each needs (LUT, shipping bill and so on).  
Prototype today: Unregistered customers fail the GST check. There is no export, SEZ or TCS handling, and “Reverse charge: No” is printed in every case.  
Owner's earlier note: “We sell to export countries and SEZ both and even to  export house charging 0.1% GST.”  
Earlier wording: ~~Unregistered (B2C) invoices are allowed, with state required. TCS as Masters G14. Export and SEZ only if you sell that way — tell us in the note.~~

### I16 — e-Invoice  
Status: Agreed · Flag: keep  
**Rule:** Keep (Masters G15), only for registered customers, using the threshold setting.  
Prototype today: The system prepares the e-invoice; the IRN from the government portal is typed in, which then locks the invoice. The turnover threshold setting is never used.  

### I17 — Due date  
Status: Agreed · Flag: problem  
**Rule:** One: invoice date + the plant’s credit days, frozen when the invoice is issued. Advance customers are marked “Advance” (Masters C10).  
Prototype today: Three different formulas in three screens.  

### I18 — Advance received  
Status: Agreed · Flag: problem  
**Rule:** Advances are receipts adjusted against specific invoices (settled in the Money group).  
Prototype today: An old routine copies the customer’s whole advance onto every invoice, and the invoice list subtracts it again.  

### I19 — When an invoice counts as owed  
Status: Agreed · Flag: problem  
**Rule:** Only posted invoices count — in outstanding, credit checks and sales alike.  
Prototype today: A draft counts in outstanding and in the credit check, but not in sales.  

### I20 — Approving and posting  
Status: Agreed · Flag: problem  
**Rule:** Draft → Submitted → Posted. The person who made the invoice cannot approve it. GST, margin and credit checks run again at posting.  
Prototype today: No role check, no second person, no GST check, and holds are ignored. Anyone can approve and post in two clicks.  

### I21 — Corrections after posting  
Status: Updated from owner's note · Flag: keep  
**Rule:** Posted invoices are locked. Wording and HSN corrections need a reason and the approval of the Owner or the Accounts Head, and keep their history. Anything that changes money goes through a credit or debit note.  
Prototype today: Posted invoices are locked. Wording and HSN corrections need a reason and keep history; anything that changes money goes through a credit or debit note. The Owner can still change HSN directly.  
Owner's earlier note: “Owner or accounts head approval”  
Earlier wording: ~~Keep, with the Owner also going through the correction screen.~~

### I22 — Cancelling an invoice  
Status: Agreed · Flag: problem  
**Rule:** Only the Owner or the Accounts Head can cancel, with a reason. GST rule: an e-invoice can be cancelled on the government portal only within 24 hours of generating it; after that, it must be reversed with a credit note. An invoice without an e-invoice can be cancelled later. The number stays used, and Tally gets the reversal. Your CA confirms.  
Example: Invoice 1241 is e-invoiced at 10 am Monday. Cancelled before 10 am Tuesday: allowed on the portal, and number 1241 stays used. On Wednesday: the portal will not cancel it, so you issue a credit note for the full amount instead.  
Prototype today: Two cancel buttons; the old one needs no reason and works even on e-invoiced invoices. No 24-hour check, and nothing is reversed in Tally.  
Owner's earlier note: “We can cancel later mostly from goverment portal but it can be done by only owner or account head”  
Earlier wording: ~~One cancel: reason required, Owner or Accounts Head only, within 24 hours of the e-invoice (after that, a credit note). The number stays used, and Tally gets the reversal.~~

### I23 — Printing and sending  
Status: Agreed · Flag: problem  
**Rule:** Original for Recipient, Duplicate for Transporter, Triplicate for Supplier. Drafts print “DRAFT”. The invoice PDF is sent by email or WhatsApp, recording who sent it and when.  
Prototype today: One copy only, and drafts print as “TAX INVOICE”. WhatsApp sends only a text link; email only writes “sent” in a log.  

### I24 — Sending invoices to Tally  
Status: Agreed · Flag: problem  
**Rule:** Only posted invoices, each exported once, using the customer’s linked Tally ledger (Masters C14).  
Prototype today: Only Approved, Posted or Closed invoices are exported — e-invoiced ones are left out, and unposted Approved ones are included. Exporting again makes duplicates. The party ledger is the plain customer name, not the linked Tally ledger.  


## Credit notes and sales returns

### K01 — Where credit notes come from  
Status: Agreed · Flag: problem  
**Rule:** A credit note is raised from a posted invoice, or from a complaint linked to it. One button only.  
Prototype today: Real credit notes are made in Material Complaint. A second “Credit Note” button only writes a log line with a made-up number.  

### K02 — GST on credit notes  
Status: Agreed · Flag: problem  
**Rule:** Taken from the invoice lines and split correctly.  
Prototype today: A flat 18%, with no CGST / SGST / IGST split.  

### K03 — Limits on a credit note  
Status: Agreed · Flag: problem  
**Rule:** A credit note cannot exceed the invoice balance and is allowed only against posted invoices.  
Prototype today: Nothing checks that the note is within the invoice value, or that the invoice is posted.  

### K04 — Credit and debit note numbering  
Status: Agreed · Flag: problem  
**Rule:** Separate series for sales credit notes, sales debit notes and purchase debit notes, each restarting every 1 April.  
Prototype today: Customer and supplier notes share one counter with “26-27” fixed in the program.  

### K05 — Linking a return to the invoice  
Status: Agreed · Flag: problem  
**Rule:** A return is linked to its invoice and reduces that invoice’s balance.  
Prototype today: The sales-return screen lists challan numbers in the “Invoice” box, so the note is linked to a challan and outstanding ignores it.  

### K06 — Returned material  
Status: Agreed · Flag: problem  
**Rule:** Returned bars come back on a return receipt into a “Returned — QC” location. QC decides: back to stock, rework or scrap.  
Prototype today: Returned material never comes back into stock; only a log line is written.  

### K07 — Rate difference and short supply  
Status: Agreed · Flag: decide  
**Rule:** A credit note can be raised for a rate difference or a short supply without any material coming back.  
Prototype today: No separate way — only through Material Complaint.  

### K08 — Credit notes in Tally  
Status: Agreed · Flag: problem  
**Rule:** Exported as credit-note vouchers against the original invoice.  
Prototype today: Not exported at all; a “synced” flag is just set.  
