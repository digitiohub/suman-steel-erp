# Blueprint — Masters

Written record of the Masters rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (64 rules):** 49 agreed · 15 updated from owner's note. **Built in step 2b1 (25 Oct 2026):** G01, G04–G06, G07–G13 (masters only; posting comes in Phases 3–4), C14 (ledger list), P14 (stock items; products are linked in 2b2) — see [`docs/data-model/tax_tally.md`](../data-model/tax_tally.md). **Owner's field review of 25 Oct 2026:** C04, C13, V05, V08 and V11 changed, T03 removed (notes under each rule). **Owner's answers of 25 Oct 2026:** overseas vendors (V03), consignee in India (C04, C12), international phone numbers (C13), vehicle types from a list (T03), the country in duplicate checks (C04, V04). **Owner's answers of 26 Oct 2026:** G04/G05 (verifying and rate approval for Owners and the Accounts head; withdrawing a wrong rate line), G08 (CA columns in the charges import), G12 (reverse charge on its own ledgers). **Built in step 2b2 (28 Oct 2026):** P02–P14 (masters: grades, spellings, equivalent grades, the twelve shapes, products, weights, mill lengths, units, reorder level, Tally stock item link; P05 is stored now and used when cutting in Phase 5) — see [`docs/data-model/products.md`](../data-model/products.md); the owner's answers of 28 Oct 2026 are recorded there.

References: C customers · V vendors · T transporters · P products · G tax.


## Customers

### C01 — Customer code  
Status: Agreed · Flag: problem  
**Rule:** Automatic, unique, never reused and never changed.  
Prototype today: Given automatically (CUS00001, CUS00002…) and cannot be edited. The counter is not checked against codes already used, so a duplicate code is possible.  

### C02 — One customer list  
Status: Agreed · Flag: problem  
**Rule:** One customer master. Every quotation, order, challan, invoice and payment takes the customer from it.  
Prototype today: There are about ten separate customer lists. The sales invoice starts from its own list of four customers, and the same company (ABC Moulds) has three different GSTINs across them.  

### C03 — How documents find their customer  
Status: Agreed · Flag: problem  
**Rule:** Every document stores the customer code. Renaming a customer keeps all its history.  
Prototype today: Invoices and challans store the customer’s name as typed text. The customer card finds them by a loose name match, so “Shree Ganesh Steel” and “Shree Ganesh Steel Traders” would show each other’s invoices, and renaming a customer loses its history.  

### C04 — Required to save a customer  
Status: Updated from owner's note · Flag: decide  
**Rule:** Name, GSTIN (or tick “Unregistered”), state, at least one billing address and credit terms are required. A customer can have several billing and several delivery addresses.  
Prototype today: Only the name is required.  
Owner's earlier note: “Multiple billing address and multiple shipping address”  
Earlier wording: ~~Name, GSTIN (or tick “Unregistered”), state, one billing address and credit terms are all required.~~
**Changed 25 Oct 2026 (owner's field review):** a customer is Registered (GSTIN), Unregistered (in India, with its state) or **Overseas (export)**: no GSTIN and no PAN, a country (not India), GST state code 96 (foreign country), and addresses abroad with the country and a free postal code instead of the 6-digit PIN. An overseas customer is never "same PAN" linked. How exports are taxed (zero-rated with LUT, or IGST) and the invoice currency are Phase 4 questions for the owner and the CA (`docs/data-model/parties.md`, open questions). A customer may also have an optional **category** (from the editable list on the *Lists* screen) and an optional **sales person** (an active ERP user).

**Owner's answers, 25 Oct 2026:** (1) two unregistered or overseas customers of the same name are the same party only in the same **country** as well as state and city or PIN — a London in the UK and a London in Canada are two customers (form, database and import). (2) An overseas customer may have **delivery addresses in India** (Indian state and 6-digit PIN), marked "Consignee in India" on the address and the customer page; billing addresses stay abroad. How GST applies to such supplies is decided with the CA in Phase 4 (open question Q-2a2-9); no tax logic is built now.

### C05 — GSTIN check  
Status: Agreed · Flag: problem  
**Rule:** The GSTIN is checked for format and check digit. State and PAN are filled in from it automatically.  
Prototype today: A GSTIN of the wrong length still saves, with only a warning.  

### C06 — Plants under one GSTIN  
Status: Agreed · Flag: problem  
**Rule:** One customer = one GSTIN. Under it you can add several plants — for example “Pune Precision Dies — Bhosari Plant” and “— Chakan Plant” — each with its own name heading, billing and delivery address, contact, credit limit and, if you keep plant-wise ledgers, its own Tally ledger. The same GSTIN with a new plant name is allowed; the same GSTIN and the same plant name is refused. A company’s plants in other states have their own GSTINs; these are linked by PAN so you can see the whole company’s outstanding in one place.  
Example: Pune Precision Dies Pvt Ltd (GSTIN 27…, PAN AAACP1234Q) has two plants in Pune. You enter the company once and add two plants: Bhosari (credit limit ₹3 lakh) and Chakan (₹5 lakh). An order for Chakan prints the Chakan address and uses Chakan’s limit. Their Gujarat factory has its own GSTIN (24…), so it is a separate customer — but because the PAN matches, the outstanding report can show all three together.  
Prototype today: The same exact name is refused. The same GSTIN is refused on the customer screen, but not when a customer is created from CRM or from a quotation.  
Owner's earlier note: “What if same GST no has multiple subsidaries of same company or plant wise ledger is created. Make a proper plan for it.
Either in same company we can register different plant heading names for same GSTIN.”  
Earlier wording: ~~The same GSTIN is refused from every screen. A similar name shows a warning.~~

### C07 — Customer status  
Status: Agreed · Flag: problem  
**Rule:** Status changes save. Inactive and Blocked customers cannot be chosen on any new document. Blocking or deactivating a customer needs a reason. Making a Blocked or Inactive customer Active again needs approval from the Owner or the Accounts Head.  
Example: Demo Dies stops paying. You set it to Blocked with the reason “cheque bounced 12 Oct”. Nobody can now pick Demo Dies on a new quotation, order, challan or invoice; old documents stay as they are. When they pay, Accounts asks to make it Active again, and you or the Accounts Head approve.  
Prototype today: Active, Inactive, Blocked and Prospect exist, but changing the status of an existing customer is silently undone. Nothing stops an inactive customer being used on a new document.  
Owner's earlier note: “If we want to make active customer from inactive or blocked customer, with the approval of Owner or accounts head we can change the status.”  
Earlier wording: ~~Status changes save. Inactive and Blocked customers cannot be chosen on any new document.~~

### C08 — Credit hold  
Status: Agreed · Flag: problem  
**Rule:** One credit hold, on the customer, seen everywhere. It stops new sales orders, challans and invoices. The owner can release it with a reason, which is recorded.  
Prototype today: A hold stops a new sales order (the owner can override with a reason), but not quotation acceptance, the delivery challan or the invoice. Payment Collection keeps a second, separate hold. There is no longer a field to put an existing customer on hold.  

### C09 — Credit limit  
Status: Updated from owner's note · Flag: problem  
**Rule:** A limit must be set before the first order. Going over it stops the sales order and challan unless the Owner approves. For your most reliable customers, the Owner alone can set “No limit”.  
Prototype today: A new customer starts at ₹0, which every screen treats as “no limit”. The sales order’s over-limit warning cannot fire in practice. The invoice asks for a reason when the limit is exceeded.  
Owner's earlier note: “Correct but give a button of no limit also and it can be approved by owner only for most reliable party”  
Earlier wording: ~~A limit must be set before the first order. Going over it stops the sales order and challan unless the owner approves.~~

### C10 — Invoice due date  
Status: Agreed · Flag: problem  
**Rule:** Due date = invoice date + the customer’s credit days. Advance customers are marked “Advance”, not 0 days.  
Prototype today: The due date comes from different places: the customer’s credit days if above 0, otherwise an old built-in list, otherwise 30 days.  

### C11 — Changing credit terms  
Status: Updated from owner's note · Flag: keep  
**Rule:** Changes to credit limit or credit days need approval from the Owner or the Accounts Head.  
Prototype today: Changes to credit limit or credit days go to the owner for approval before they apply.  
Owner's earlier note: “Approval of Owner or accounts head”  
Earlier wording: ~~Same — keep.~~

### C12 — Addresses on documents  
Status: Agreed · Flag: problem  
**Rule:** The default billing and delivery addresses are pre-selected on every document, another can be chosen, and the full address prints.  
Prototype today: A customer can have several billing and delivery addresses. The sales order uses the default ones; the invoice uses the first one and drops the street line; the challan falls back to the billing address.  

### C13 — Contact persons  
Status: Agreed · Flag: keep  
**Rule:** Same — keep, and check mobile numbers and emails for the right format.  
Prototype today: The primary contact fills “Purchaser” on the sales order. Contact emails and WhatsApp numbers are used to send documents and payment reminders.  
**Changed 25 Oct 2026:** a contact's **designation** is picked from the editable list (optional), and the contact has its own **WhatsApp** number, with a "Same as mobile" tick that is ticked by default. Customers and vendors alike.

**Owner's answer, 25 Oct 2026:** a contact of an overseas customer or vendor may have international numbers: + and the country code (for example +971501234567). Indian contacts keep the 10-digit rule.

**Owner's review, step 2r1 (Nov 2026):** contacts, plants and addresses are added on the create and edit forms ("+ Add contact", "+ Add plant", "+ Add address") and saved with one Save, all or nothing; a refused row is named ("Plant 2 › contact 3 › mobile"). A customer's contact has two ticks: **Invoice & DC** and **Outstanding & Ledger** (both, one or neither). A soft warning (never a block) when a plant has no Invoice & DC contact or the customer has no Outstanding & Ledger contact. The ticks are stored now; sending documents to these people comes later. The import has the two columns (Yes/No). **Owner, 13 Nov 2026:** a vendor's contact has two ticks too, **Purchase orders** and **Payments & ledger** — badges, a soft warning when nobody is ticked, and two Yes/No columns in the vendor import.

### C14 — Link to Tally  
Status: Agreed · Flag: problem  
**Rule:** Each customer is linked to its Tally ledger once, and every voucher uses that link.  
Prototype today: The Tally ledger fields on the customer are only displayed. The Tally file uses whatever name was typed on the invoice.  

### C15 — Deleting a customer  
Status: Agreed · Flag: problem  
**Rule:** Customers are never deleted — only deactivated, with a reason.  
Prototype today: There is no delete, and the deactivate option cannot be reached from any screen.  

### C16 — Importing customers  
Status: Updated from owner's note · Flag: problem  
**Rule:** Customers can be imported from Excel or from Tally’s ledger list, with the same checks as the screen.  
Prototype today: There is no Excel import of customers.  
Owner's earlier note: “Excel and Tally both”  
Earlier wording: ~~Customers can be imported from Excel, with the same checks as the screen.~~

### C17 — Fields nobody uses  
Status: Agreed · Flag: decide  
**Rule:** Keep only fields something uses. The preferred transporter fills the sales order. If any of the others matter to you, say which in the note.  
Prototype today: Preferred transporter, warehouse, packing, payment method, risk grade, maximum outstanding, deposit and bank guarantee are recorded, but nothing uses them.  


## Vendors

### V01 — Vendor code  
Status: Agreed · Flag: keep  
**Rule:** Same — keep.  
Prototype today: Given automatically (V-001, V-002…), never changes and is never duplicated.  

### V02 — One vendor list  
Status: Agreed · Flag: problem  
**Rule:** One vendor master, used by every screen.  
Prototype today: There are seven vendor lists. Vendor Payments, the job-work challan and the machining screens read an older copy, and two lists both started at V-001 — so one code once meant two different companies.  

### V03 — Required to save a vendor  
Status: Agreed · Flag: decide  
**Rule:** Name, type, GSTIN (or tick “Unregistered”) and state are required. The GSTIN is checked, and state and PAN are filled in from it.  
Prototype today: Only the name and one vendor type are required. A GSTIN is optional, but if entered it is fully checked.  

**Owner's answer, 25 Oct 2026 ("we do not import now, but will soon — be ready"):** a vendor is Registered (GSTIN), Unregistered (in India) or **Overseas (import)**, exactly like overseas customers: no GSTIN and no PAN, a country (not India), GST state code 96, addresses abroad with the country and a postal code, never same-PAN linked, the country in the duplicate checks; the import template has the columns. Customs, Bill of Entry, IGST on import, currency and foreign bank details come in Phase 3 (open questions Q-2a2-10 to 12) and are not built now.

### V04 — Duplicate vendors  
Status: Updated from owner's note · Flag: problem  
**Rule:** The same GSTIN is refused everywhere. The same PAN with a different GSTIN is allowed — one company's branches in different states — and those vendors are linked by PAN so the total owed to the company shows in one place. A similar name shows a warning. The rules are the same on every screen.  
Prototype today: The same name is refused when creating a vendor but not when renaming one. The same GSTIN is refused. The same PAN only warns on the vendor screen, but is refused in the PO’s “Add vendor” box.  
Owner's earlier note: “Decision on 3 Oct 2026: chose A — allow a vendor's branches in other states, linked by PAN.”  
Earlier wording: ~~The same GSTIN or PAN is refused everywhere. A similar name shows a warning. The rules are the same on every screen.~~

### V05 — Where each vendor type can be used  
Status: Agreed · Flag: problem  
**Rule:** Suppliers on PO, GRN and purchase bill. Machining, grinding and heat-treatment vendors on job-work challans. Transporters on freight. Brokers as brokers.  
Prototype today: 15 vendor types exist. The PO allows almost any type; the GRN and purchase bill allow only suppliers; the job-work challan allows any vendor at all.  
**Changed 25 Oct 2026:** vendor types are an **editable list** (*Lists* screen; Owner or Accounts head add, rename or deactivate; never deleted). Seeded: Supplier, Machining & Grinding, Transporter, Broker, Office supplies, Maintenance. Each type says where it may be used later: material purchase (PO, GRN, purchase bill), job work, freight, broker, expense bills. Old types were mapped: supplier → Supplier; machining, grinding and heat treatment → Machining & Grinding; transporter → Transporter; broker → Broker. The Transporters list, freight contracts and vehicles work off the Transporter type, which can be renamed but not deactivated.

### V06 — Vendor status  
Status: Agreed · Flag: problem  
**Rule:** Status changes save. Blocked or Inactive vendors cannot be used on any new document.  
Prototype today: Inactive and Blocked vendors are hidden on the PO, but can still be used on a GRN and purchase bill, and the bill can be posted. Changing a vendor’s status when editing is not saved.  

### V07 — When a vendor must be paid  
Status: Agreed · Flag: problem  
**Rule:** Due date = vendor’s invoice date + the vendor’s credit days. One calculation, used everywhere.  
Prototype today: The purchase bill fills a due date from the vendor, and Vendor Payments works out its own. They can differ — one counts from the bill date, the other from the vendor’s invoice date.  

### V08 — Vendor bank details  
Status: Agreed · Flag: keep  
**Rule:** Same — keep. This protects you against fake “we have changed our bank” requests.  
Prototype today: A new or changed bank account needs approval, and no payment can go to an unapproved account.  
**Changed 25 Oct 2026:** bank name and branch are required (typed; the screen suggests the bank's name from the IFSC's first 4 letters, without any outside service). A copy of the cancelled cheque or bank letter is **optional** — approval is possible without it. When attached (with the account or later): PDF, JPG or PNG, at most 5 MB, file type checked on its content, kept in the database (so it is in every backup). Only those who approve bank accounts and the person who attached it may open it; every opening is in the activity log. Approvals shows it, or "No cheque copy attached".

**Owner's review, step 2r1 (Nov 2026):** bank accounts are also added on the vendor's create and edit form ("+ Add bank account", one marked default for payments), with the same checks (IFSC, bank, branch, account number typed twice, optional cheque copy). Every new account waits for an Owner (another Owner if an Owner entered it); the vendor can be saved and used for purchases meanwhile; no payment to an account until approved. Changing an approved account's number or IFSC makes a new pending account that replaces the old one only when approved — never a silent edit. The vendor import has optional bank columns; imported accounts always wait for approval.

**Owner, 13 Nov 2026 (Codex review):** only an **approved** account can be the "Default account for payments". An account waiting for approval — new or a replacement — shows "Pending Owner approval — can become default after approval"; the server and the database refuse it as the default, and an approved default is never cleared in favour of a pending one. The default moves only through an Owner's approval: an approved replacement takes the default of the account it replaces; an approved account becomes the default when the vendor has none.

### V09 — Purchase hold and payment hold  
Status: Agreed · Flag: keep  
**Rule:** Same — keep.  
Prototype today: A purchase hold stops new POs; a payment hold stops payments.  

### V10 — Vendor credit limit  
Status: Agreed · Flag: decide  
**Rule:** Remove it — unless you want purchases stopped above a limit. If so, say so in the note.  
Prototype today: A credit limit can be recorded, but nothing checks it.  

### V11 — MSME vendors  
Status: Agreed · Flag: problem  
**Rule:** Each vendor records its Udyam number, its size (Micro, Small or Medium) and its activity (Manufacturing, Services or Trading). The payment alert applies only to Micro and Small vendors in manufacturing or services — not traders, and not Medium. The limit is 15 days from accepting the goods, or up to 45 days if a written agreement says so. A year-end report lists MSME bills unpaid past the limit, for your CA’s tax working.  
Example: Demo Machining Works is registered on Udyam as Micro, Manufacturing. You accept their work on 1 Oct; with no written agreement you must pay by 16 Oct. The system alerts you on 12 Oct. If still unpaid on 31 March, it is on your CA’s year-end list. Demo Traders (Micro, Trading) gets no alert — traders are not covered.  
Prototype today: An MSME 45-day payment alert exists in the code, but nothing switches it on.  
Owner's earlier note: “Just give an alert because if vendor is a trader , i think rule doesnt apply, if he is a hardcore manufacturer then only its required, just check the rule book of msme and udhyam.”  
Earlier wording: ~~For MSME vendors, warn before a bill goes past 45 days unpaid.~~
**Changed 25 Oct 2026 (owner): MSME is information only.** Each vendor still records its Udyam number, size and activity. "Days agreed in writing" is removed, and no payment-days rule or 15/45-day alert is enforced; the vendor shows a plain "MSME" badge. A year-end MSME list for the CA, if wanted, is a later question.

### V12 — Importing vendors  
Status: Updated from owner's note · Flag: problem  
**Rule:** Vendors can be imported from Excel or from Tally’s ledger list, with the same checks as the screen.  
Prototype today: The Excel import only checks for the same name; the GSTIN is not checked.  
Owner's earlier note: “Excel and Tally both”  
Earlier wording: ~~Excel import with the same checks as the screen.~~


## Transporters & freight rates

### T01 — One transporter list  
Status: Agreed · Flag: problem  
**Rule:** One transporter master. Every document picks from it — no typed names.  
Prototype today: Transporters can be created in two places with two code series (T-… and V-…). The GRN accepts a typed name, the challan stores a code, and the purchase bill refuses typed names.  

### T02 — Transporter code and checks  
Status: Agreed · Flag: problem  
**Rule:** Automatic code, never changed. GSTIN checked. Duplicates refused.  
Prototype today: The code can be edited, which breaks the link to past documents. The GSTIN is not checked, and duplicates are not stopped.  

### T03 — Expired insurance or permit  
Status: Updated from owner's note · Flag: problem  
**Rule:** A gentle warning only — never a block. Low priority.  
Prototype today: A transporter with expired documents can still be chosen. Expiry only shows on the dashboard.  
Owner's earlier note: “Not completely required”  
Earlier wording: ~~A warning appears when choosing a transporter whose documents have expired.~~
**Removed 25 Oct 2026 (owner's decision):** insurance and permit valid-to dates are no longer kept — removed from the screen, list, import, template, demo data and badges. Instead a transporter has an optional list of **vehicles** (number in Indian format, e.g. MH04AB1234, and vehicle type such as 407 tempo, truck, trailer), picked later on the GRN and the delivery challan.

**Owner's answer, 25 Oct 2026:** the vehicle type is picked from a fixed list, **Vehicle types**, kept on the *Lists* screen with the same rules as the other lists (Owner or Accounts head; never deleted). Seeded: 407 tempo, Tata Ace, Pickup, Truck, Trailer, Container. Types typed earlier were mapped to the list by name; any that did not match were added to the list.

### T04 — Paying transporters  
Status: Agreed · Flag: problem  
**Rule:** A transporter bill has its own bill number and date, and is either cash or credit. One bill can cover several LRs, each LR linked to the GRN or challan it carried. Credit bills become payables in Vendor Payments; cash bills are recorded as paid on the day.  
Example: Demo Roadways sends bill 556 dated 10 Oct for ₹9,000, covering LR 7788 (Demo Mills material, GRN/26-27/041) and LR 7790 (your delivery to Pune Precision). It is a credit bill, so ₹9,000 shows as payable to Demo Roadways. A ₹600 tempo paid in cash at the gate is a cash bill, recorded as paid that day.  
Prototype today: Transporters created in Transport Management do not appear in Vendor Payments, and freight bills recorded later never become payables.  
Owner's earlier note: “Transporters bill may be a cash paid or credit invoice.
Bill number and LR number are different.
Bill number  will be consolidated of multiple LRs”  
Earlier wording: ~~Every transporter bill becomes a payable, paid through Vendor Payments.~~

### T05 — Freight rate contracts  
Status: Updated from owner's note · Flag: decide  
**Rule:** Freight is calculated automatically from the rate contract as an estimate, for reference. The actual amount always comes from the transporter’s invoice, and the difference is shown.  
Prototype today: Rate contracts are a reference table only — nothing calculates freight from them. A manual “Suggest” button picks the cheapest rate.  
Owner's earlier note: “freight should be calculated automatically, just for reference and actual amount will be decided from Invoice”  
Earlier wording: ~~Keep as a reference table with the Suggest button. If freight should be calculated automatically, say so in the note.~~

### T06 — Contract dates and approval  
Status: Agreed · Flag: problem  
**Rule:** Contracts carry effective-from and effective-to dates. A finalized contract can be changed only by the owner.  
Prototype today: There are no effective dates. “Finalized” only colours the row, and anyone can edit or delete a contract.  


## Products, grades & weight

**Built 28 Oct 2026 (step 2b2):** materials and densities (P07), one grade list with every spelling of a grade (P03, P04; only an Owner adds grades — `grade.manage`, approved by the owner 28 Oct 2026), equivalent grades proposed by anyone who adds products and approved by an Owner on the version reviewed (P04, P05), the twelve shapes of the owner's list of 25 Oct 2026 with their formulas and impossible sizes refused (P06), products — grade + shape + size — with a live weight to 3 decimals in exact decimals (P02, P06–P08), mill lengths (P09), buying, selling and stock units (P10), an Owner alert on every new or changed product (P11), deactivation hidden from pickers (P12), the reorder level in the unit of its shape — mm, pieces or kg (P13) — and the Tally stock item link with the same HSN and unit (P14); grades and products imported from Excel templates. Owner's answers of 28 Oct 2026: plate = grade + thickness, block = grade + width × thickness (its length per piece), ring = grade + OD × ID × H, circle = grade + D × T; the reorder level's unit is fixed by the shape (P13). See [`docs/data-model/products.md`](../data-model/products.md).

### P01 — Bar numbering  
Status: Updated from owner's note (13 Nov 2026) · Flag: problem  
**Rule:** Every bar gets its number the moment Stores adds it to an open (draft) GRN: the GRN day as YYMMDD + the day's serial — 261113001, 261113002 … (13 Nov 2026, bars 001, 002). One counter per day across all vendors and GRNs, so two GRNs open at once never share a number. The serial has at least 3 digits and grows to 4 after 999 (2611131000), never cut short. A number is never given again: a bar removed from a draft, or every bar of a cancelled draft, keeps its number as "void" in the log, and gaps are allowed. A bundle of small pieces has one number with a piece count. Opening stock gets numbers in the same format on the day it is entered, and may keep an optional "Old marking" (the number already painted on the bar), which can be searched. The database guarantees that no two bars share a number. The product keeps its own code (P-00123). A remnant will be the bar number + letter (261113001-A, step 4).  
Example: On 13 Nov 2026 Stores opens a GRN for vendor A and adds a bar: 261113001. A second lorry arrives; its first bar is 261113002. Back on vendor A's GRN the next bar is 261113003.  
Prototype today: At least nine separate lists define products, sizes, grades and densities. They are copied once at start-up and then drift apart.  
Owner's note (13 Nov 2026): “YYMMDD + daily serial, given when the bar is added; never reused; one number per bundle; opening stock in the same format with an old marking.”  
Earlier wording: ~~Every bar gets a number automatically when the GRN is posted, in your current format: year’s last digit + month + day + serial (61005001 = 2026, 5 Oct, bar 001).~~ ~~One product master: grade + shape + size is one product with one code, for example P-00123. Every bar of that product carries the product code plus its own running number — P-00123/0007.~~

### P02 — Duplicate products  
Status: Agreed · Flag: problem  
**Rule:** A product is identified by grade + shape + size. Duplicates are refused.  
Prototype today: Saving a “new” product type with an existing name silently overwrites the old one. The same grade and shape can exist twice under different spellings, such as “SS304” and “SS 304”.  

### P03 — Grade list  
Status: Agreed · Flag: problem  
**Rule:** One approved grade list. Only the owner adds new grades.  
Prototype today: Each material category has a grade list, but the PO’s grade dropdown uses a different one, and an unknown grade is added automatically.  

### P04 — Equivalent grades  
Status: Agreed · Flag: keep  
**Rule:** Same — keep.  
Prototype today: Equivalents are linked by DIN number (P20 = 1.2311, H13 = 1.2344, D2 = 1.2379) and by alias (EN-31 = EN31, C-45 = C45).  

### P05 — Grade matching when cutting  
Status: Agreed · Flag: problem  
**Rule:** Only the exact grade, or an approved equivalent, is offered.  
Prototype today: Cutting suggestions match only the first word of the grade, so SS 304 is offered for SS 316, and P20 1.2311 for P20 1.2738.  

### P06 — Weight formula  
Status: Agreed · Flag: keep  
**Rule:** Same — keep.  
Prototype today: Weight = cross-section × length × density. Round: π/4 × D². Flat: width × thickness. Square: side². Hexagon: 0.866 × A/F².  

### P07 — Density  
Status: Agreed · Flag: decide  
**Rule:** Default density by material: all tool, alloy, carbon and mild steel 7.85; stainless 7.90; aluminium 2.70; brass 8.50; copper 8.96. For any other material — Inconel, Monel, titanium and so on — the density is entered when the product is created.  
Example: EN31 (alloy steel) uses 7.85 automatically, and SS 304 uses 7.90. When you add a new product “Inconel 718 round Ø40”, the system asks for its density and you type 8.19.  
Prototype today: One density per material: every tool, alloy, carbon and mild steel 7.85; stainless 7.90; aluminium 2.70; brass 8.50; copper 8.96. So H13, D2, P20 and EN31 are all weighed at 7.85.  
Owner's earlier note: “One density per material: every tool, alloy, carbon and mild steel 7.85; 
stainless 7.90; 
aluminium 2.70; 
brass 8.50; 
copper 8.96. 
So H13, D2, P20 and EN31 are all weighed at 7.85

This is perfect

If inconel, monel titanium , etc. when we create product master at that time we will write the density.”  
Earlier wording: ~~Keep 7.85 for all steel grades. If any grade must use its own density, name it in the note.~~

### P08 — Weight rounding  
Status: Updated from owner's note · Flag: decide  
**Rule:** One rule everywhere: weights in kg to 3 decimals (25.5 is stored and shown as 25.500 kg). Calculated weights are rounded to 3 decimals; weighed weights are stored exactly as weighed.  
Prototype today: Screens round differently: 0.5 kg on stock and sales orders, 2 decimals on POs, 3 decimals on challans. EN31 Ø50 × 6000 mm shows 92.48 kg on the PO but 92.5 kg in stock.  
Owner's earlier note: “Your note on Sales S06: “Weight should be actual with 3 decimal… Kindly make it 3 decimal.””  
Earlier wording: ~~One rule everywhere: calculated weights to 2 decimals; weighed weights stored exactly as weighed.~~

### P09 — Mill lengths  
Status: Agreed · Flag: decide  
**Rule:** Mill length is set per product (grade + shape + size), because it varies — for example P20 1.2311 flats come in 2,200 mm and EN31 rounds in 5,500 mm. A product can hold more than one mill length; the first one is the default on purchase orders.  
Example: P20 1.2311 flat 100×50 comes in 2,200 mm and sometimes 3,000 mm. The product holds both, 2,200 first, so a new PO line fills 2,200 mm unless you change it. EN31 rounds hold 5,500 mm.  
Prototype today: Every new product type gets mill lengths of 2,500 / 3,000 / 5,800 / 6,000 mm, fixed in the code. Each size can also hold its own.  
Owner's earlier note: “We can change as per product master and sizes.
P20 2311 flats comes in 2200mm
EN 31 rounds comes in 5500mm

It varies from grades and sizes also”  
Earlier wording: ~~Each size holds its own mill lengths, with 6,000 mm as the default.~~

### P10 — Buying unit and selling unit  
Status: Agreed · Flag: problem  
**Rule:** Each product has a buying unit and a selling unit. Example: you buy EN31 rounds by the kg, but sell some P20 blocks by the piece. When you add the product to a purchase order, the line fills in kg; when you add it to a sales order, it fills in pcs. You can still change it on the line.  
Example: EN31 Ø50: buying unit kg, selling unit kg. P20 block 200×100×50: buying unit kg (the mill sells by weight), selling unit pcs (your customer buys 4 blocks). A PO line for that block fills “kg”; a sales order line fills “pcs”.  
Prototype today: Units are Kg, Pcs, Nos, Mtr, Ft and Bar. The product’s purchase and sales units are recorded but do not fill anything in.  
Owner's earlier note: “Couldnt understood properly.”  
Earlier wording: ~~The product’s purchase unit fills PO lines, and its sales unit fills sales lines.~~

### P11 — New products and sizes  
Status: Updated from owner's note · Flag: problem  
**Rule:** No approval is needed to create a product or size. The Owner gets an alert each time one is created. The duplicate check (P02) still applies.  
Prototype today: A new size typed on a PR, PO or GRN is sent for approval, but the requisition’s “quick add” skips the checks for the owner and manager.  
Owner's earlier note: “No approval required. How much time we will be approving it. just a small alert that this product master has been created.”  
Earlier wording: ~~New products and sizes always go through approval, from every screen.~~

### P12 — Inactive products  
Status: Agreed · Flag: problem  
**Rule:** Inactive products are hidden everywhere.  
Prototype today: Deactivating needs owner approval, and inactive types are hidden from product search — but the PO’s manual grade and size dropdowns still show them.  

### P13 — Reorder level  
Status: Updated from owner's note · Flag: decide  
**Changed 28 Oct 2026 (owner, step 2b2):** the reorder level's unit is fixed by the product's shape — mm for bars, pipes and blocks, number of pieces for rings and circles, kg for plates. No choice on the form; mm and pieces are whole numbers, kg has 3 decimals.  
**Rule:** One reorder level per product, set either in length (mm) or in kg — chosen per product. Falling below it raises a requisition.  
Built (17 Nov 2026, step 3b2): switched on with the stock — the "Proposed requisitions" list shows every product whose stock is below its level, in the level's unit (mm, pieces or kg). Main stock and bars on QC hold count, the held part shown as its own column (owner, 17 Nov 2026); Rejected and Samples never count. The quantity is proposed in the buying unit, with what is already asked for. Stores or Purchase tick the lines and make one DRAFT requisition in one click; nothing is submitted automatically.  
Prototype today: Two systems: requisitions are raised automatically from a reorder level in kg, while the product master’s reorder level in bars is only displayed.  
Owner's earlier note: “One reorder level per product, in Length or Kg”  
Earlier wording: ~~One reorder level per product, in kg, which raises the requisition.~~

### P14 — Link to Tally stock item  
Status: Updated from owner's note · Flag: problem  
**Rule:** Each product is linked to one Tally stock item, used by both purchases and sales. The stock item’s HSN and unit (kg or other) must match the product’s.  
Prototype today: The purchase file uses the product’s linked Tally stock item; the sales file uses the line description instead.  
Owner's earlier note: “Tally stock item records in HSN in Kg or any UOM  ”  
Earlier wording: ~~Each product is linked to one Tally stock item, used by both purchases and sales.~~


## Tax, GST & ledgers

**Built 25 Oct 2026 (step 2b1):** Tally stock items are imported from Tally (XML or Excel: name, HSN, unit) or added on screen; each needs a verified HSN code and a unit of kg, pcs, nos, mtr or set. Products are linked to them in step 2b2; once linked, a stock item's HSN and unit stay as they are.

### G01 — Our home state  
Status: Agreed · Flag: problem  
**Rule:** Our state is taken from our GSTIN, 27AEEFS9782F1ZH.  
Prototype today: Our GSTIN is stored, but the GST logic uses “27” and “Maharashtra” written into the code instead.  

**Built 25 Oct 2026 (step 2b1):** *Company settings* shows our GSTIN read-only (it comes from setup, never typed by staff; the database refuses any change) and the state taken from it. Only an Owner changes the settings (`company.settings`).

### G02 — Inter-state on sales  
Status: Agreed · Flag: problem  
**Rule:** Decided from the customer’s GSTIN — or place of supply if unregistered — against our state. An unknown customer is refused, never assumed.  
Prototype today: Decided from the customer’s GSTIN state code against 27. A customer the system cannot find is silently treated as Maharashtra (CGST + SGST).  

### G03 — Inter-state on purchases  
Status: Agreed · Flag: problem  
**Rule:** Decided automatically from the vendor’s GSTIN against ours. Changing the place of supply needs a reason.  
Prototype today: Decided by comparing the state name on the bill with the word “Maharashtra”. It defaults from the vendor record and can be changed. The vendor’s GSTIN is not used.  

### G04 — HSN / SAC master  
Status: Agreed · Flag: keep  
**Rule:** Same rules — keep. Remove the second rate table in Settings, so there is only one.  
Prototype today: One master. Only the owner creates codes. The format is checked (HSN 4, 6 or 8 digits; SAC 6). The rate is picked from a fixed list. New codes stay “Provisional” until verified. A rate change creates a new dated version. A second rate table also exists in Settings.  

**Owner's answer, 25 Oct 2026 (step 2b1):** codes are created and verified, and rates added, by the Owners, the Accounts head, Accounts and Sales (`tax.edit`; "we can assign role permission later also"), not only by the Owner as in the prototype. A code is never deleted (deactivated with a reason); its code and kind never change; a verified code never goes back to provisional. A rate change is a new line from its date, after the last line; the line before ends the day before, so lines never overlap or leave a gap.

**Owner's answers, 26 Oct 2026:** verifying a code, and making a rate line usable, is only for the Owners and the Accounts head (`tax.approve`) — a wrong verified rate goes onto invoices. Sales and Accounts add codes and *propose* rates; a proposed rate is not used until approved, one proposal per code at a time. An Owner may **withdraw** a wrong rate line with a reason, only while no document uses it; the line before runs on again, and the withdrawn line stays visible with the reason (logged).

### G05 — GST rate on purchases  
Status: Agreed · Flag: keep  
**Rule:** Same — keep.  
Prototype today: Taken from product → Tally stock item → HSN → the rate on the bill date. Posting is refused if the HSN is missing or provisional, or the rate does not match.  

### G06 — GST rate on sales  
Status: Agreed · Flag: problem  
**Rule:** Sales take the rate exactly as purchases do. An invoice with an unresolved rate cannot be approved.  
Prototype today: Taken from a copy stored on the product, so a new rate in the HSN master never reaches sales. A blank rate counts as 0%. Tax is checked only at “Sync to Tally”, not when the invoice is approved.  

### G07 — GST on charges in a sale  
Status: Agreed · Flag: problem  
**Rule:** Charges are taxed at their SAC rate, the same as on purchases.  
Prototype today: Every taxable charge on a sales invoice is taxed at a fixed 18%, whatever its SAC says.  

### G08 — Charges and their SAC  
Status: Agreed · Flag: decide  
**Rule:** Your CA confirms each charge’s SAC and rate once; then it is locked.  
Prototype today: 32 charges exist — freight 996511, packing 998540, loading 996719, insurance 997134, testing 998346, job work 998873 / 998898 and others — all set at 18%. Eight have two possible SACs.  

**Built 25 Oct 2026 (step 2b1):** "Confirmed by the CA" is recorded by an Owner (`company.settings`) with the CA's name or note and the date; it locks the SAC, "GST not claimable", "Reverse charge" and where the charge is used. The name, "add to landed cost" and the Tally ledgers stay editable. An Owner reopens a confirmed charge with a reason (in the History). The charges list shows which ones are still waiting for the CA. A charge's SAC must be a verified SAC code.

**Owner's answer, 26 Oct 2026:** the charges import has optional "Confirmed by the CA" columns (note, date). They are accepted only when the person importing is an Owner (`company.settings`); for anyone else the row is a problem row ("Only an Owner records the CA’s confirmation").

### G09 — Freight ledger on purchases  
Status: Agreed · Flag: problem  
**Rule:** Freight inward is mapped to a purchase ledger once, during setup.  
Prototype today: In the real company, freight has no purchase ledger by default, so every purchase bill with freight is blocked until someone maps one.  

### G10 — Reverse charge on freight  
Status: Agreed · Flag: decide  
**Rule:** Reverse-charge tax is calculated and posted. Your CA confirms which freight falls under reverse charge.  
Prototype today: A reverse-charge charge is refused if the bill shows GST, and refused for Tally export. The system does not calculate the reverse-charge tax. A charge left “Not Set” is treated as ordinary.  

### G11 — GST you cannot claim back  
Status: Updated from owner's note · Flag: problem  
**Rule:** Sometimes the GST on a bill cannot be claimed back — the law blocks it, for example on food or catering. That GST is then a real cost: the whole bill including GST is booked as an expense bill, never as material cost and never as GST to claim. Your CA decides which charges this applies to.  
Example: You take a customer to lunch: the hotel bill is ₹1,000 + ₹180 GST. The law does not let you claim back GST on food, so your real cost is ₹1,180. If such a charge is on a purchase bill, the system adds ₹1,180 to cost instead of showing ₹180 as GST to claim. Your steel and freight bills are not affected.  
Prototype today: Marking a charge’s credit as “Blocked” only shows a warning; its GST still goes to Input GST.  
Owner's earlier note: “Aligned with your note on Purchase F02: such bills are expense bills.”  
Earlier wording: ~~Sometimes the GST on a bill cannot be claimed back — the law blocks the credit, for example on food or catering bills. That GST is then a real cost. The new system adds it to the cost of the item instead of counting it as GST you can claim. Your CA decides which charges this applies to.~~

### G12 — GST ledgers  
Status: Agreed · Flag: problem  
**Rule:** Each head is linked to its Tally ledger once and confirmed. Posting is refused until it is.  
Prototype today: Six heads — CGST, SGST and IGST, input and output. Input and output cannot share a ledger. Posting only checks that the names exist, and the names fill in automatically.  

**Built 25 Oct 2026 (step 2b1):** heads CGST/SGST/IGST input and output (one line per rate when the company keeps rate-wise GST ledgers), reverse-charge CGST/SGST/IGST, TDS payable, TCS payable and freight inward (G09). `tax.edit` holders pick the ledger; an Owner or the Accounts head confirms it (`tax.approve`); a ledger picked again waits for a new confirmation. Input and output never share a ledger. A customer's or vendor's ledger is never a GST head (TL04). Posting in later phases asks the database for the head's ledger and is refused until it is confirmed.

**Owner's answers, 26 Oct 2026:** reverse-charge CGST/SGST/IGST payable have their own ledgers, never shared with output or input GST, until the CA says otherwise (on the CA list). The round-off ledger stays in Company settings, shown here. Whether the GST ledgers are rate-wise is the Company settings tick, set by the owner after checking Tally. TDS and TCS wait for the CA (Phase 3).

### G13 — Round-off  
Status: Updated from owner's note · Flag: problem  
**Rule:** Round to the nearest rupee: below 50 paise rounds down, 50 paise and above rounds up. At most ₹1, posted to your own round-off ledger.  
Prototype today: Rounded to the nearest rupee. A purchase is refused if round-off is over ₹1. The ledger is fixed as “Round Off”, and the Settings choice is ignored.  
Owner's earlier note: “If Total amount is less than Rs 0.50 then previous amount should be taken and if more than Rs 0.50 next amount to be taken.”  
Earlier wording: ~~Nearest rupee, at most ₹1, posted to your own round-off ledger.~~

**Built 25 Oct 2026 (step 2b1):** the round-off ledger is picked from the Tally ledgers in *Company settings* (Owners only) and shown on the GST ledgers screen. Posting is refused while it is not set.

### G14 — TDS and TCS  
Status: Agreed · Flag: decide  
**Rule:** TDS is calculated on purchase bills where it applies. Your CA confirms which sections apply to you, and whether TCS is needed.  
Prototype today: TDS details are stored per customer and vendor, but nothing is deducted on purchase bills. TCS is only a tick box.  

### G15 — e-Invoice and e-Way Bill  
Status: Agreed · Flag: keep  
**Rule:** Same for now. A direct link to the government portal can be added later.  
Prototype today: “Generate” only marks the invoice as prepared. You type the IRN, acknowledgement and e-way bill numbers from the portal; their formats are checked; the e-way bill needs the IRN first.  
