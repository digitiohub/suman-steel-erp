# Blueprint — Screens & buttons

Written record of the Screens & buttons rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (29 rules):** 28 agreed · 1 updated from owner's note.

References: SC screens and buttons.


## The whole system

### SC01 — Demo and test buttons  
Status: Agreed · Flag: problem  
**Rule:** None of these in the live system. Training happens in a separate practice copy.  
Prototype today: “Reload Demo”, “Clear Demo” (which can wipe real records), “Test Checklist”, a floating “ERP Test Center” on every screen, “Open the Demo Company” and “Load sample order”.  

### SC02 — Made-up history shown as real  
Status: Agreed · Flag: problem  
**Rule:** Screens show only your real records. An empty screen says so plainly.  
Prototype today: Built-in rate history, cutting jobs, collection tasks, “Top 5 customers” adding up to 133%, and fake files in the document library.  

### SC03 — Buttons that pretend  
Status: Agreed · Flag: problem  
**Rule:** Every button does exactly what its label says. Features not built yet are not shown.  
Prototype today: Header “Tally Sync” and “AI Capture”, “Fetch from Tally”, three “Save & Sync to Tally” buttons that do not sync, a dead “Tally Export”, the challan QR “opens in ERP”, and e-invoice “Generate” buttons.  

### SC04 — Developer text on screen  
Status: Agreed · Flag: problem  
**Rule:** Plain business words only, and no pop-ups at start-up.  
Prototype today: Codes like “§47” and “C-A”, defect numbers, version notes, program variable names, console instructions, start-up pop-ups about new features, 16 “NEW” badges and a sidebar footer.  

### SC05 — Role switch buttons  
Status: Agreed · Flag: problem  
**Rule:** Removed. Your role comes from your login.  
Prototype today: “Working as Owner / Manager / Billing” in Pricing and “View as Administrator / Developer” on the dashboard let anyone change their role.  

### SC06 — Developer menu  
Status: Agreed · Flag: problem  
**Rule:** Not in the menu.  
Prototype today: A “Developer mode” menu group (database notes, integrations) is visible.  

### SC07 — Settings in one place  
Status: Agreed · Flag: problem  
**Rule:** One Settings screen (Owner only), saved permanently.  
Prototype today: Eight modules have their own settings pages, and most settings are lost on reload.  

### SC08 — One inbox for approvals and alerts  
Status: Agreed · Flag: problem  
**Rule:** Every approval and alert goes to one inbox, on computer and phone.  
Prototype today: Approvals sit in four or more places; the Approval Centre shows 0 while Pricing shows 2.  

### SC09 — One reports area  
Status: Agreed · Flag: problem  
**Rule:** One Reports area, organised by module, each register once, exportable to PDF or Excel.  
Prototype today: About 100 registers sit under GRN Reports (including technical ones like “Schema Migration”), and Pricing and Profitability repeat each other.  

### SC10 — Empty “view” tabs  
Status: Agreed · Flag: problem  
**Rule:** Removed; records open from their register.  
Prototype today: “PR View”, “PO View” and “Lead Card” tabs only say “open one from the register”.  


## Dashboard

### SC11 — One figure per thing  
Status: Agreed · Flag: problem  
**Rule:** One dashboard, each figure from one source and always current; alerts in one place.  
Prototype today: The dashboard draws twice with different numbers; stock value appears four ways; an old red invoice banner lists invoices that do not exist; “No critical alerts — all clear” sits under two alert banners.  

### SC12 — Number of tiles  
Status: Updated from owner's note · Flag: decide  
**Rule:** About 8–10 tiles that you choose. GRN tiles move to the GRN screen. No placeholder tiles.  
Example: Today the dashboard opens with 29 boxes. Instead you pick the ones you look at every morning — for example sales today, receipts today, overdue amount, orders to dispatch today, stock value, held stock, approvals waiting, and bank balance once connected. The 12 GRN boxes move to the GRN screen. Mark Correct to choose your own set in Phase 1; Wrong to keep all 29.  
Prototype today: 29 tiles, including a 12-tile GRN panel and placeholders like “Bank balance — add source”.  
Owner's earlier note: “Explain with example”  

### SC13 — Quick actions  
Status: Agreed · Flag: problem  
**Rule:** 4–6 correct shortcuts.  
Prototype today: They repeat the menu, two open the same screen, and “Payment Receipt” opens the wrong page.  


## Sales screens

### SC14 — Quotation help text  
Status: Agreed · Flag: problem  
**Rule:** Short, correct help; leaving the quotation clears the mode.  
Prototype today: Help refers to tabs that do not exist, and “quotation mode” stays on after you leave.  

### SC15 — Sales order hints and Rate Advisor  
Status: Agreed · Flag: problem  
**Rule:** Hint removed; rate advice opens beside the line without leaving the order.  
Prototype today: Every tab says “tabs 6–14…” though there are 6 tabs; the floating Rate Advisor leaves the half-filled order.  

### SC16 — Invoice buttons  
Status: Agreed · Flag: problem  
**Rule:** One of each (Sales I22, Money M01, Sales K01).  
Prototype today: Two Cancel buttons, a one-click “Record Receipt”, two Credit Note buttons and doubled send/print buttons.  

### SC17 — Dispatch screens  
Status: Agreed · Flag: problem  
**Rule:** One dispatch board; “Raise challan” opens the challan screen already filled (Sales L14).  
Prototype today: Two dispatch dashboards, a static 12-step timeline, “Raise challan” that skips the challan screen, and “8 challan types” where 5 exist.  

### SC18 — Dummy lines on challans  
Status: Agreed · Flag: problem  
**Rule:** Removed — real items only (Sales L12).  
Prototype today: “Dummy / adjustment line” and a free “Add item” block add lines with no stock.  


## Money screens

### SC19 — Collection screen  
Status: Agreed · Flag: problem  
**Rule:** About 8 tiles, one reminder list (Money U06), and Receivables & Finance as an Owner tab inside Collection.  
Prototype today: About 30 tiles with repeats, two reminder systems, “Receivables & Finance” as a separate module, and code notes above the receipt form.  

### SC20 — Vendor payments screen  
Status: Agreed · Flag: problem  
**Rule:** Two cycles shown; any buffer shown clearly or removed; limits live in Settings.  
Prototype today: 8 empty Saturday cycles, a hidden 25% buffer added to the weekly need, and a standing “limits are defaults” banner.  


## Purchase screens

### SC21 — Clean lists  
Status: Agreed · Flag: problem  
**Rule:** Lists show only the right type of party (Masters V05) with clean names, and each grade once (Masters P03).  
Prototype today: The PR supplier list includes transporters, the PO supplier list shows internal codes, and the grade list repeats grades (P20, P20 1.2311, 1.2311…).  

### SC22 — Print template designer  
Status: Agreed · Flag: problem  
**Rule:** Moved to Settings, Owner only.  
Prototype today: A page designer (margins, fonts, watermark) sits inside the PO module.  

### SC23 — Second bill entry  
Status: Agreed · Flag: problem  
**Rule:** One bill entry, in Purchase (Operations JW10).  
Prototype today: Machining & Grinding has its own “Purchase Invoices” entry with OCR and push to Tally.  


## Cutting and stock screens

### SC24 — Two cutting systems  
Status: Agreed · Flag: problem  
**Rule:** One cutting system (Operations CT08).  
Prototype today: One 15-tab screen holds the old cutting system (on built-in jobs) and the new one (empty).  

### SC25 — Machines, blades, allocation, tracing  
Status: Agreed · Flag: problem  
**Rule:** One machine register, one blade screen, one allocation, one trace screen.  
Prototype today: Machine counts disagree in four places; blades on two screens; allocation three ways; bar tracing three ways.  

### SC26 — Imports  
Status: Agreed · Flag: problem  
**Rule:** One import screen per master, with a real template (Masters C16, V12).  
Prototype today: “Download Excel template” only shows a message; stock and product imports also sit in a second place.  


## Masters, Tally and settings screens

### SC27 — Unused master fields  
Status: Agreed · Flag: problem  
**Rule:** Removed (Masters C17).  
Prototype today: Risk category, security deposit, bank guarantee, credit review date and preferred warehouse are saved but used nowhere.  

### SC28 — Tally page  
Status: Agreed · Flag: problem  
**Rule:** One page, honestly named “Tally export” (settled in the Tally group).  
Prototype today: Two full tab bars (12 old tabs and 5 new ones), and “Sync now” runs against a simulated Tally.  

### SC29 — Exception centre  
Status: Agreed · Flag: problem  
**Rule:** Setup items go to a separate setup checklist; exceptions show only real problems.  
Prototype today: Opens with 21 “live” items, 19 of them machine-setup notes, plus a false critical item.  
