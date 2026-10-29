# Blueprint — Operations

Written record of the Operations rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (49 rules):** 39 agreed · 10 updated from owner's note.

References: CT cutting · RM remnants and scrap · SK stock control · JW job work · BT branch transfer · MC complaints.


## Cutting

### CT01 — From order to cutting  
Status: Agreed · Flag: problem  
**Rule:** Only confirmed orders create cutting requirements, and only for lines that need cutting. Whole-bar lines go straight to dispatch.  
Prototype today: Saving a sales order — even a draft — creates a cutting requirement for every line with a grade and size, including whole bars sold without cutting.  

### CT02 — Cutting plan steps  
Status: Agreed · Flag: decide  
**Rule:** Plan → Released to the shop floor → Cut → Weighed. No approval step; the Owner gets an alert when a released plan is changed, with who and why.  
Prototype today: Eight steps from Draft to Completed. The approval step can be skipped, and the planner and approver are always the same person.  

### CT03 — Choosing the bar  
Status: Agreed · Flag: problem  
**Rule:** One way to choose a bar. The system suggests bars of the exact grade or an approved equivalent (Masters P05), never held or reserved bars. A typed or scanned bar number goes through the same checks.  
Example: Order for EN31 Ø50. The list shows only EN31 Ø50 bars and remnants that are free; an EN8 bar never appears, and typing an EN8 bar number is refused.  
Prototype today: Four different screens can allocate a bar, each with different checks. A typed bar code skips every check. Grades are matched on the first word only — “EN 8” matches “EN 31”, “SS 304” matches “SS 316” — and grades written as DIN numbers (1.2379) find no stock at all.  

### CT04 — Remnants first  
Status: Agreed · Flag: decide  
**Rule:** The suggestion offers the smallest piece that fits — remnants first — then the oldest full bar.  
Example: You need 400 mm of EN31 Ø50. A 520 mm remnant is suggested before a 5,500 mm full bar.  
Prototype today: Remnants are offered like any other bar; the suggestion prefers older stock. For plates, leftovers are offered first.  

### CT05 — Saw-blade allowance (kerf)  
Status: Agreed · Flag: problem  
**Rule:** One allowance per machine or blade (for example bandsaw 3 mm), set in the machine master and used everywhere.  
Prototype today: Fixed at 5 mm in one place, 3 mm in another, and the weighing screen types 5 mm directly.  
Owner's note: “It can be different for different machines”  

### CT06 — Rough size and allowance  
Status: Updated from owner's note · Flag: problem  
**Rule:** Allowance works for every shape: +5 mm, +10 mm or a custom figure. A “light cut” tick makes rough = finish on purpose (Sales S03).  
Prototype today: Allowance presets (+5, +10, +15 mm) apply only to flat, plate and round; for square, block and hex the entered size is used as rough size.  
Owner's earlier note: “ A “light cut” tick makes rough = finish on purpose . If not tick,  finish and rough allowance should be +5, +10 or custom”  
Earlier wording: ~~Allowance works for every shape. A “light cut” tick makes rough = finish on purpose (Sales S03).~~

### CT07 — Machine and operator  
Status: Agreed · Flag: problem  
**Rule:** The operator must be chosen. The machine is suggested and can be changed, with a reason.  
Prototype today: The machine is picked from the register (marked “provisional” if its capacity is not checked). If no operator is chosen, the first name in the list is recorded.  

### CT08 — Starting a cut  
Status: Agreed · Flag: problem  
**Rule:** One start button, only for released jobs. Cancelling a plan cancels its jobs.  
Prototype today: Three start buttons; only one checks that the plan was released. Cancelling a plan leaves its jobs on the shop floor, where they can still be started.  

### CT09 — Weighing cut pieces  
Status: Agreed · Flag: problem  
**Rule:** Every piece is weighed (kg, 3 decimals). Outside the tolerance the Owner gets an alert (as Sales L13). One weighing screen, and every bar used is deducted.  
Prototype today: Tolerance ±10%; outside it the operator picks a reason and nobody is told. The check is skipped when the calculated weight is 0. “Combined weighing” skips everything, and in a multi-bar cut only the first bar is deducted.  

### CT10 — Stock out at cutting  
Status: Updated from owner's note · Flag: problem  
**Rule:** At weighing, stock goes down by the actual weight and the actual length of the pieces cut. The difference from the calculated weight is recorded per bar as cutting gain or loss. An unknown bar number is refused.  
Prototype today: Stock is reduced by length, (rough length + 5 mm) × pieces; the scale weight is stored only on the job. If the bar number is not found, stock is silently not reduced.  
Owner's earlier note: “stock goes down by the actual weight of the pieces and even length”  
Earlier wording: ~~As Sales L12: at weighing, stock goes down by the actual weight of the pieces. The difference from the calculated weight is recorded per bar as cutting gain or loss. An unknown bar number is refused.~~

### CT11 — Cutting charges to the customer  
Status: Updated from owner's note · Flag: decide  
**Rule:** Normally cutting cost is internal only, for profit. For labour-only cutting (the customer’s own material, CT13), a cutting charge is set per order line (from your rate list or typed) and carried to the invoice.  
Prototype today: Cutting cost is worked out only for internal profit. A cutting charge to the customer is a hand-typed line on the order or invoice.  
Owner's earlier note: “No, Cutting cost is worked out only for internal profit. Sometimes we takes labour cutting, there we can charge the customer A cutting charge can be set per order line (from your rate list or typed), and it carries to the invoice.”  
Earlier wording: ~~A cutting charge can be set per order line (from your rate list or typed), and it carries to the invoice.~~

### CT12 — Plate nesting  
Status: Updated from owner's note · Flag: decide  
**Built 28 Oct 2026 (step 2b2):** the product master's "Nesting" tick, offered for plates only (owner, 28 Oct 2026; [`products.md`](../data-model/products.md)). Nests and cutting come in Phase 5.  
**Rule:** Nesting is only for plates, for shapes cut out of a plate: square, rectangle, circle, ring (outer and inner diameter) and template or custom forms. The product master has a “nesting” tick; products with it ticked go to nesting automatically. A plate is cut only from a saved nest, unless the Owner skips it.  
Prototype today: Nesting for plates exists and is detailed. Every flat line also goes into the nesting queue. Cutting a plate without an approved nest only shows a warning.  
Owner's earlier note: “Nesting is only for plates where it can be cut in square, rectangle, circle, Ring - with od and id, Template  cutting non-linear or customized geometric forms.
So product master has to have a nesting process tick box , so as soon as it is selected it goes for nesting.”  
Earlier wording: ~~Keep nesting for plates. Flats go to nesting only if the product is marked so. A plate is cut only from a saved nest, unless the Owner skips it.~~

### CT13 — Cutting the customer’s own material (labour cutting)  
Status: Updated from owner's note · Flag: decide  
**Rule:** A customer can send their own bars, flats or blocks for cutting only. They arrive on an inward challan into a “customer material” location — not your stock and not valued. You cut them, return the pieces and leftovers on a challan, and raise an invoice for the cutting charge only (CT11). Your CA confirms the GST treatment.  
Example: Pune Precision sends 2 EN31 bars of their own to be cut into 20 pieces. They are received as customer material, cut, sent back with the leftover on challan 1250, and invoice 1250 bills ₹1,200 for cutting only.  
Prototype today: Not covered: every cut assumes the bar is your own stock.  
Owner's earlier note: “Written from your notes on CT11 and JW03 (labour cutting, no material purchase by the customer).”  


## Remnants and scrap

### RM01 — Remnant numbers  
Status: Agreed · Flag: keep  
**Rule:** Keep: bar number + letter (61005001-A, -B …), keeping the parent’s heat, MTC, GRN, cost and age.  
Prototype today: A remnant gets the parent bar’s number plus a letter (for example 010726001-A) and keeps its heat, MTC, GRN, rate and rack. Offcuts made from the Item Register restart their age at today.  

### RM02 — Minimum usable length  
Status: Agreed · Flag: decide  
**Built 28 Oct 2026 (step 2b2):** one minimum length per shape; for plates a minimum width × length (owner, 28 Oct 2026). Set by an Owner on *Shapes & materials* (`company.settings`), logged; used when cutting in Phase 5.  
**Rule:** One minimum per shape, set by the Owner (for example 100 mm for rounds; for plates by size). Below it, the piece is scrap.  
Prototype today: 300 mm in cutting, 50 mm for manual offcuts. Anyone can change the 300 mm, and it is not saved.  

### RM03 — Remnant of a held bar  
Status: Updated from owner's note · Flag: problem  
**Rule:** A hold on a bar — or on its whole heat — also holds every remnant already cut from it and any remnant made later.  
Example: Bar 61005002 was cut last week; its leftover is 61005002-A. Today the mill reports that heat is faulty, and you put the bar on hold. The prototype would leave 61005002-A free to sell. In the new system the hold reaches every piece from that bar, including 61005002-A.  
Prototype today: A remnant of a bar on QC hold is created as not held.  
Owner's earlier note: “Explain with example”  

### RM04 — Remnant cost  
Status: Agreed · Flag: problem  
**Rule:** Remnant value = its actual weight × the parent bar’s landed ₹/kg.  
Prototype today: The remnant copies the vendor rate, not the landed cost, and its value uses theoretical weight.  

### RM05 — Scrap  
Status: Agreed · Flag: problem  
**Rule:** Scrap is weighed once into scrap stock by family — tool steel, alloy, stainless, mild steel — each with its own ₹/kg set by you.  
Prototype today: Scrap can be counted twice (the operator’s entry and the automatic end piece), and every grade is valued at one flat ₹32/kg.  

### RM06 — Selling scrap  
Status: Agreed · Flag: problem  
**Rule:** Scrap is sold on a scrap challan and invoice (Sales I01), which reduces scrap stock.  
Prototype today: Scrap sales are recorded only against an order in profitability and never reduce scrap stock.  


## Stock control

### SK01 — Stock adjustments  
Status: Agreed · Flag: problem  
**Rule:** An adjustment screen: every adjustment has a reason and is logged. Up to a limit you set it goes through with an alert to the Owner; above it the Owner approves.  
Example: A 2.150 kg piece is found rusted and scrapped: Stores records “write-off — rust”, and you get an alert.  
Prototype today: There is no adjustment screen for gain, loss or write-off.  

### SK02 — Physical stock check  
Status: Agreed · Flag: decide  
**Rule:** Count rack by rack (scan or tick from a list). The system shows the differences, and the Owner approves the adjustments. You choose how often — for example one rack a week, or everything every quarter.  
Prototype today: No stock-count feature.  

### SK03 — Moving a bar to another rack  
Status: Agreed · Flag: problem  
**Rule:** Move a bar to another rack from the rack master (Purchase Q11); every move is recorded.  
Prototype today: No way to move a bar between racks, and rack codes are written two ways (A01 and R-A1).  

### SK04 — Hold and release  
Status: Agreed · Flag: problem  
**Rule:** One hold and release, always with a reason (Purchase Q09).  
Prototype today: The Item Register releases a hold in one click without a reason; the newer screen needs a reason.  

### SK05 — Stock value  
Status: Agreed · Flag: problem  
**Rule:** One stock value: available weight × landed ₹/kg per bar. The same figure on every screen.  
Prototype today: Bars are valued at the vendor rate (landed cost is stored but unused), plates at landed cost, and the dashboard still counts used-up bars. Four screens show four different stock values.  

### SK06 — Stock reports  
Status: Agreed · Flag: problem  
**Rule:** Stock by grade, shape and size; ageing; slow-moving (no movement in a number of days you set); remnants; held stock. Exported as PDF or Excel.  
Prototype today: Only a “5 oldest bars” list and an ageing chart.  

### SK07 — Correcting a bar or product  
Status: Updated from owner's note · Flag: problem  
**Rule:** A correction screen with a reason; the Owner gets an alert. Any loss in conversion is recorded as scrap.  
Example: Case 1: a bar entered as 3,000 mm measures 2,950 mm. Stores corrects the length with the reason “measured”; the 50 mm (about 0.98 kg) is recorded as loss and you get an alert. Case 2: a bar entered as EN31 Ø50 is really Ø52. It is converted to the product EN31 Ø52, and the weight difference is recorded.  
Prototype today: Correcting a bar’s length or converting it to another product can only be done by a programmer, with no approval; conversion loss is not recorded.  
Owner's earlier note: “Explain with example”  


## Job work (machining, grinding, heat treatment)

### JW01 — When a job is created  
Status: Updated from owner's note · Flag: problem  
**Rule:** Only a confirmed order creates jobs, from the lines ticked for M&G (Sales E15).  
Example: Order SO/0150 has 3 lines; line 2 is ticked for grinding. While the order is a draft, nothing goes to the job list. When you confirm the order, one grinding job for line 2 appears, ready to send to the vendor. Today a draft already creates the job, so cancelled drafts leave jobs behind.  
Prototype today: Every sales order save — even a draft — creates an M&G job for each ticked line. Quotations never create jobs.  
Owner's earlier note: “You asked for an example.”  

### JW02 — Job-work order to the vendor  
Status: Agreed · Flag: problem  
**Rule:** A job-work order to the vendor: process, finish size, quantity, agreed rate and return date, with its own number series.  
Example: Order SO/0150 needs 10 P20 blocks ground to 98×48×200. A job-work order goes to Demo Grinding: surface grinding, 10 pcs, ₹45/pc, return by 15 Oct.  
Prototype today: There is no order to the vendor — only a printed job card, whose number is not saved. The vendor’s rate stays 0 until the bill comes.  

### JW03 — Processes  
Status: Updated from owner's note · Flag: problem  
**Rule:** The six machining and grinding processes stay, plus “cutting labour” for bars, flats and blocks. No heat treatment.  
Prototype today: Six machining and grinding processes are fixed in the program; heat treatment cannot be ordered.  
Owner's earlier note: “Six machining and grinding processes are fixed in the program.
We do not do heat treatment.
Only cutting labour process can be selected for cutting bar, flat or block - no material purchase by customer.”  
Earlier wording: ~~A process list you keep (Owner), including heat treatment.~~

### JW04 — Job-work rate basis  
Status: Agreed · Flag: decide  
**Rule:** Each vendor process has its basis: ₹/pc, ₹/kg or ₹/sq.inch — your choice per process.  
Prototype today: Cost is worked out as width × length in square inches × rate (thickness ignored), or a flat ₹/pc.  

### JW05 — Sending material out  
Status: Agreed · Flag: problem  
**Rule:** A job-work challan where you pick the pieces. It follows the challan rules: its own number series and an e-way bill when the material value is above the limit.  
Prototype today: The dispatch screen sends all of a vendor’s pending jobs at once, marks them dispatched straight away with no e-way check, and its number counter is not saved. A second “Sent” button sends without any challan.  

### JW06 — Material at the vendor  
Status: Agreed · Flag: problem  
**Rule:** Sent pieces move to an “At vendor — name” location and show in stock with the number of days out.  
Prototype today: Sent material does not move anywhere in stock.  

### JW07 — One-year return rule  
Status: Agreed · Flag: problem  
**Rule:** The job-work challan shows the material value. Each piece is tracked against the GST one-year return limit, with an alert at 300 days, and a job-work register (ITC-04) is kept. Your CA confirms.  
Prototype today: Not tracked, and the job-work challan shows no value.  

### JW08 — Receiving back  
Status: Agreed · Flag: problem  
**Rule:** Receive against the job-work challan: pieces and weight back, machining loss, rejections and partial returns. The rest stays “at vendor”.  
Example: 10 blocks sent at 78.500 kg; 9 come back at 70.200 kg, 1 rejected. The rejected block stays open for rework.  
Prototype today: One click records only today’s date — no weight, quantity, loss, rejection or partial return.  

### JW09 — Rework and rejection  
Status: Agreed · Flag: problem  
**Rule:** A rejection is recorded with a reason. Rework goes back to the same vendor on a new challan — free, or with a debit note.  
Prototype today: Choosing “Rejected / Rework” silently puts the job back to pending.  

### JW10 — Vendor’s job-work bill  
Status: Agreed · Flag: problem  
**Rule:** Job-work bills are entered in the purchase bill screen like any bill, matched to jobs received, checked against the agreed rate (difference → alert), with TDS 194C (Money X01) and the SAC your CA sets.  
Prototype today: Bill “OCR” is simulated; a hand-entered bill is auto-verified and pushed to Tally; it overwrites the agreed rate; jobs can be billed before they return; the default SAC is invalid; TDS is not deducted; three different cost formulas.  

### JW11 — Job-work cost in piece cost  
Status: Updated from owner's note · Flag: problem  
**Rule:** Job-work cost is added to the cost of the pieces, so the profit on each order is right.  
Example: 10 P20 blocks cost ₹20,000 in material, and grinding costs ₹45 a piece (₹450). Each block’s cost becomes ₹2,045 instead of ₹2,000, so the profit report for that order shows the true margin. Today the grinding cost is left out, so profit looks ₹450 higher than it really is.  
Prototype today: Job-work cost is not added to the piece’s cost.  
Owner's earlier note: “Explain with example”  

### JW12 — M&G charge on the customer invoice  
Status: Agreed · Flag: keep  
**Rule:** Keep, always from the same order line — never another customer’s.  
Prototype today: The invoice takes the M&G charge frozen on the order, per piece. But if a line has no order link, it may take another customer’s charge.  


## Branch transfer

### BT01 — Branches and godowns  
Status: Agreed · Flag: problem  
**Rule:** A branch and godown master with address, state and GSTIN.  
Prototype today: Branches are a short list fixed in the program, with no GSTIN, and a different list exists elsewhere.  

### BT02 — Branch in another state  
Status: Agreed · Flag: problem  
**Rule:** Same GSTIN → transfer challan (not a sale). Different GSTIN (another state) → tax invoice at transfer value, as GST requires. Your CA confirms.  
Prototype today: No difference is made: every transfer prints “not a sale”.  

### BT03 — One way to transfer  
Status: Agreed · Flag: problem  
**Rule:** Only the branch-transfer module.  
Prototype today: Three ways: a challan type, the branch-transfer module, and a GRN receipt type — which can count the same stock twice.  

### BT04 — Approval  
Status: Agreed · Flag: decide  
**Rule:** No approval; the Owner gets an alert for each transfer (your usual preference).  
Prototype today: Anyone can approve, including the person who asked, and approval can be switched off in settings.  

### BT05 — Reserved and in-transit stock  
Status: Agreed · Flag: problem  
**Rule:** Transferred bars are reserved. On dispatch they move to “In transit” and neither branch can use them until received.  
Prototype today: Reserving bars for a transfer is ignored by other screens, and while on the road the bars still show at the sending branch.  

### BT06 — Receiving at the branch  
Status: Agreed · Flag: problem  
**Rule:** Received piece by piece. Missing pieces stay “in transit” and start a complaint. A dispatched transfer cannot be cancelled.  
Prototype today: Quantity and weight are typed once for the whole transfer, everything moves even if short, and a transfer in transit can be cancelled.  

### BT07 — Numbering and e-way bill  
Status: Agreed · Flag: problem  
**Rule:** Its own continuing number series (like L05). The e-way bill follows the Sales L19 rule on the real material value.  
Prototype today: The number counter is not saved and can be switched to hand-typed. The e-way value uses the bar rate, and hand-typed lines count as ₹0.  

### BT08 — Transfer reports and alerts  
Status: Agreed · Flag: keep  
**Rule:** Keep.  
Prototype today: Reports for in transit, delayed, heat movement and shortages; alerts for late arrival and expiring e-way bills.  


## Customer complaints

### MC01 — Complaint handling  
Status: Agreed · Flag: keep  
**Rule:** Keep.  
Prototype today: Twelve resolution cases, each making only the documents it needs (credit note, debit note, extra invoice, replacement challan), with a profit/loss and a root cause.  

### MC02 — When the credit note is made  
Status: Agreed · Flag: problem  
**Rule:** The credit note is made only after the inspection decision, from the invoice (Sales K05).  
Prototype today: The credit note is made as soon as the complaint is saved — before inspection — and it can come out at ₹0 because it takes the rate from the challan.  

### MC03 — Replacement challan  
Status: Agreed · Flag: problem  
**Rule:** The replacement challan is made from the complaint, numbered automatically, free of charge and linked to it.  
Prototype today: A replacement opens the challan screen with a blank number to type by hand.  
