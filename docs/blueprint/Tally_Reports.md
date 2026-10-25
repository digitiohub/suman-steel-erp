# Blueprint — Tally & reports

Written record of the Tally & reports rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (24 rules):** 18 agreed · 6 updated from owner's note.

References: TL sending to Tally · RP reports, audit and backup.


## Sending to Tally

### TL01 — How entries reach Tally — file or automatic  
Status: Updated from owner's note · Flag: decide  
**Rule:** Automatic (your choice A, 7 Oct 2026): a small connector program runs on the office computer that has TallyPrime. Every few minutes it takes new entries from the ERP and posts them into Tally, so vouchers appear in Tally almost live. If that computer or Tally is closed, entries wait and go through as soon as it opens. The daily file stays available as a backup. Adds about 2–3 weeks to Phase 6.  
Example: Invoice 1241 is posted at 11:40. With A, it is in Tally by about 11:45, with its GSTIN, HSN and bill reference. If the Tally computer was switched off at lunch, it arrives when the computer and Tally are back on. With B, it reaches Tally when Accounts imports that evening’s file.  
Prototype today: The only real path is an XML file for purchase and sales bills, which a person downloads and imports into TallyPrime. “Sync now”, “Live sync”, “Test connection” and “Activate live sync” are all simulated, and the file has never been tried on a real Tally company.  
Owner's earlier note: “It will not be live synching ??? Every voucher will not be sync live ?”  
Earlier wording: ~~Start with the file: Accounts downloads one file a day (or whenever needed) and imports it into TallyPrime, and the ERP records that it was imported. A live connection can come later; it needs a small connector program on the office computer that runs Tally.~~

### TL02 — Which entries go to Tally  
Status: Agreed · Flag: problem  
**Rule:** All of them: sales, purchase (including job-work and transporter bills), receipts, payments, credit notes, debit notes and journals (Money M12).  
Prototype today: Only purchase and sales bills. Receipts, payments, credit notes, debit notes and journals are never sent, though some screens say they are.  

### TL03 — Proving it on a copy of your Tally  
Status: Updated from owner's note · Flag: problem  
**Rule:** Before go-live, your Tally data is copied to a separate test company. ERP entries are posted only into that copy and checked line by line against your real books. Your real Tally is touched only after the copy matches.  
Example: Accounts takes a backup of your Tally company and restores it on one computer as “Suman Steels — TEST”. One month of ERP entries (say 550 invoices, 250 purchases, receipts and payments) are posted into TEST. Then party balances, GST totals and HSN stock in TEST are compared with your real Tally for that month. Any difference is fixed in the ERP and the test is run again, until they match.  
Prototype today: No file has ever been imported into a real Tally company. A setting for stock could make the sales credit appear twice.  
Owner's earlier note: “Explain with example”  
Earlier wording: ~~Before go-live, every type of entry is imported into a copy of your Tally company and checked line by line (Plan Phase 6).~~

### TL04 — Ledger names  
Status: Agreed · Flag: problem  
**Rule:** Every party, sales, purchase, GST, charge and round-off ledger is linked once to its exact Tally ledger name (Masters C14, G12), and the file uses only those names.  
Example: Customer “Pune Precision Dies Pvt Ltd — Chakan Plant” is linked to your Tally ledger “Pune Precision Dies (Chakan)”. Every invoice for that plant posts to exactly that ledger.  
Prototype today: Four separate mapping lists exist. The file uses the plain customer or supplier name, not the Tally ledger linked in the master. The round-off ledger name is fixed in the program.  

### TL05 — Bringing your Tally lists in  
Status: Agreed · Flag: problem  
**Rule:** Your ledger list and stock items are imported from a Tally export file to set up the links (Masters C16, V12).  
Prototype today: The import screens for customers, vendors and stock items read demo data, not a real Tally file.  

**Built 25 Oct 2026 (step 2b1):** the ledger list (every group) and the stock items are imported from Tally's XML export or its list exported to Excel, with the same Check → Import screen as customers and vendors. A ledger name already in the ERP (compared as Tally does, without case) is "already exists"; the same name twice in a file is a problem row. The *Tally ledgers* screen shows each ledger's group and what it is linked to (customer, vendor, GST head, round-off, charge) or "not linked" (TL04).

### TL06 — Stock in Tally  
Status: Updated from owner's note · Flag: decide  
**Rule:** Tally keeps stock as you do today: by HSN code, with quantity (kg) and value. The ERP keeps the full detail — grade, size and every bar. Each ERP product is linked to its HSN stock item in Tally (Masters P14), so many products share one Tally stock item.  
Prototype today: An optional setting decides whether Tally also keeps stock; it is not saved, and by default only values are sent.  
Owner's earlier note: “Tally stock can be maintained as per HSN. Right now we are maintaining with HSN and qty. Not with grade.
Let me know”  
Earlier wording: ~~Recommended: Tally keeps the accounts (values), and the ERP keeps bar-level stock. Or, if your CA prefers, Tally also keeps stock items by quantity. Mark Correct for the recommendation.~~

### TL07 — Sending an entry twice  
Status: Agreed · Flag: problem  
**Rule:** Each document is sent once, with a unique ID. A changed document sends an alteration. The export history shows what was sent and when.  
Example: Invoice 1241 is exported on Monday. On Tuesday Accounts exports again: 1241 is not in the file. If 1241 is corrected on Wednesday, Wednesday’s file carries “alter 1241”.  
Prototype today: Exporting again sends every invoice again, with nothing to stop Tally creating duplicates.  

### TL08 — Cancelled documents  
Status: Agreed · Flag: problem  
**Rule:** A cancelled document sends a cancellation to Tally in the next file.  
Prototype today: Cancelling changes the status only; nothing reaches Tally.  

### TL09 — GST details in each entry  
Status: Agreed · Flag: problem  
**Rule:** Every entry carries the party GSTIN, place of supply, and HSN and GST rate per line, so Tally’s GST reports match the ERP.  
Prototype today: Sales entries carry no party GSTIN, HSN or place of supply; purchase entries carry place of supply only if filled.  

### TL10 — Bill-wise details  
Status: Agreed · Flag: problem  
**Rule:** Receipts and payments carry the bill-wise split against the invoices they settle (Money J01, J02), so party ledgers in Tally show what is still open.  
Prototype today: Sales and purchase entries carry the bill reference; receipts carry none.  

### TL11 — Checking ERP against Tally  
Status: Agreed · Flag: decide  
**Rule:** Once a month: Accounts imports Tally’s party balances and GST totals; the ERP lists any difference, party by party.  
Prototype today: The reconciliation screen compares the ERP with made-up Tally figures.  

### TL12 — The Tally screen  
Status: Agreed · Flag: problem  
**Rule:** One honest screen: waiting to export, exported, confirmed imported, errors (Screens SC28).  
Prototype today: Two tab bars and fake states such as “Healthy”, “Live sync” and “In step with Tally” next to “not exported”.  


## GST reports

### RP01 — GSTR-1 data  
Status: Agreed · Flag: decide  
**Rule:** Your CA keeps filing from Tally. The ERP gives a GSTR-1 cross-check in Excel — B2B, B2C, credit notes, exports and HSN summary — to compare before filing.  
Prototype today: Not found. A function for the HSN summary exists but no screen uses it.  

### RP02 — GSTR-3B summary  
Status: Agreed · Flag: decide  
**Rule:** A monthly summary of output GST and input credit from the ERP, as a cross-check against Tally before filing.  
Prototype today: Not found.  

### RP03 — Matching purchase credit (GSTR-2B)  
Status: Agreed · Flag: decide  
**Rule:** Accounts imports the GSTR-2B file from the GST portal. The ERP matches it with your purchase bills and lists bills missing on the portal, and portal entries with no bill.  
Example: October 2B shows 46 supplier invoices; the ERP has 48 purchase bills. The report lists the 2 bills not yet uploaded by the suppliers, so Accounts can chase them before claiming that credit.  
Prototype today: Not found; listed only as a future idea.  

### RP04 — HSN stock and no negative stock  
Status: Updated from owner's note · Flag: keep  
**Rule:** Stock is kept in the ERP bar by bar; each product carries its HSN, so the stock of an HSN is the total of all bars of products with that HSN. Every GRN adds, every weighed cut or dispatch takes away, and the same quantities go to Tally on the purchase and sales entries (TL06). Stock can never go below zero — for a bar, a product or an HSN: anything that would take more than is available is refused. Differences found at a stock count are corrected only through a stock adjustment (Operations SK01). The HSN-wise sales and purchase registers move to the Reports area.  
Example: HSN 7228 (alloy steel bars) starts the month at 10,000.000 kg. A GRN of EN31 adds 2,000.000 kg → 12,000.000 kg. Cut pieces of 1,500.000 kg are dispatched → 10,500.000 kg. Tally shows the same figures for its HSN 7228 stock item. If someone tries to dispatch 600 kg of a size with only 500 kg in stock, the system refuses it; it never shows −100 kg.  
Prototype today: They exist and use each document’s own rate, but they are hidden deep in the HSN/SAC screen.  
Owner's earlier note: “We need to maintain proper.HSN Negative stock needs to be updated and we can't use that negative stock. So it has to be stopped immediately after getting around zero. No negative stock allowed. Need to be very careful. How will hsn, quantity, inventory will be linked and maintain sales and purchase inventory explain with example”  
Earlier wording: ~~Keep, in the Reports area.~~


## Business reports

### RP05 — Sales and purchase registers  
Status: Agreed · Flag: problem  
**Rule:** Registers for any period, posted documents by default, with a status column; PDF or Excel.  
Prototype today: The exports include drafts and cancelled documents with no status column, CSV only.  

### RP06 — Ageing figures  
Status: Updated from owner's note · Flag: problem  
**Rule:** One ageing everywhere (Money U01, U02). For each bill: bill date, credit days, due date, and whether it is not yet due or overdue — then the overdue ageing columns. Ageing is counted from the due date; counting from the bill date is an option on the report.  
Prototype today: The sales invoice dashboard and Payment Collection work out ageing differently, so their figures differ.  
Owner's earlier note: “I want column with not due and due with due date, credit days for each bill, after over due ageing.
I can check with bill date also but this should only by option for report.”  
Earlier wording: ~~One ageing everywhere (Money U01, U02).~~

### RP07 — Profit reports  
Status: Updated from owner's note · Flag: keep  
**Rule:** Keep, with job-work cost included (Operations JW11). Profit reports are for the Owner only.  
Prototype today: By order, customer, grade, shape and month, on one cost basis, shown to the Owner only.  
Owner's earlier note: “Only owners”  
Earlier wording: ~~Keep, with job-work cost included (Operations JW11).~~

### RP08 — Morning summary  
Status: Agreed · Flag: decide  
**Rule:** Each morning you get a short summary — yesterday’s sales, receipts and payments, today’s dispatches, overdue amount, stock alerts and approvals waiting — on screen and by WhatsApp or email.  
Prototype today: A morning brief exists on the dashboard; bank and cash tiles are placeholders.  

### RP09 — Exporting reports  
Status: Agreed · Flag: problem  
**Rule:** Every report exports to PDF (default) or Excel (Money U04).  
Prototype today: Mostly CSV; PDF only through the browser’s print; the main Reports page has no export.  

### RP10 — Who sees costs and margins  
Status: Agreed · Flag: problem  
**Rule:** Only the Owner, and roles you allow, enforced by login.  
Prototype today: Hidden by a role button anyone can switch.  


## Audit and backup

### RP11 — Activity log (audit trail)  
Status: Agreed · Flag: problem  
**Rule:** A tamper-proof log of every document: who, when, from which device, and the old and new values. Searchable and exportable; nobody can edit or delete it — not even the Owner.  
Example: Invoice 1241’s rate was changed from ₹180 to ₹175. The log shows: Ravi (Accounts), 6 Oct 11:42, from the office PC, rate 180 → 175, reason “agreed discount”.  
Prototype today: One combined log, but many records are left out, only 300 rows show, every row says the same user, and it cannot be exported.  

### RP12 — Backups  
Status: Agreed · Flag: problem  
**Rule:** Automatic daily backups plus a separate locked copy (Plan), and a restore drill every quarter. The Owner can also download all data to Excel at any time.  
Prototype today: A download backup exists, but it leaves out customers, receipts, orders, credit notes and the audit log; those are also lost on refresh.  
