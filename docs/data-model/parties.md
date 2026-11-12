# Customers, vendors, transporters and import — design notes

**Status:** Phase 2, step 2a · 23 October 2026, changed for the owner's answers of 24 October 2026 and the owner's field review of 25 October 2026 (step 2a2) · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/010_owner_field_review.sql`](../../db/schema/010_owner_field_review.sql) and [`011_owner_answers_overseas.sql`](../../db/schema/011_owner_answers_overseas.sql) (step 2a2), [`db/schema/005_parties.sql`](../../db/schema/005_parties.sql) [`006_parties_owner_changes.sql`](../../db/schema/006_parties_owner_changes.sql) and [`007_replaced_by_approver.sql`](../../db/schema/007_replaced_by_approver.sql) (the tables are in `001_masters.sql`) · tests in [`db/tests/005_parties_test.sql`](../../db/tests/005_parties_test.sql), [`006_parties_owner_changes_test.sql`](../../db/tests/006_parties_owner_changes_test.sql), `server/test/{customers,vendors,replace,imports,demoLock}.test.ts`, `db/test/demoLoad.test.ts`, `tools/e2e/*.spec.ts` · server code in `server/src/parties/` and `server/src/routes/{customers,vendors,imports}.ts` · screens in `web/src/screens/{Customers,Vendors,Approvals,Import}.tsx` and `web/src/masters/`
**Rules:** C01–C17, V01–V12, T01–T06 ([`docs/blueprint/Masters.md`](../blueprint/Masters.md))

## The owner's review, batch 1 (step 2r1, migration 016)

| Owner's decision | What the system does | Where |
|---|---|---|
| Add contacts, plants and addresses while creating | The customer and vendor forms carry rows ("+ Add contact", "+ Add plant", "+ Add address"); one Save stores everything in one database transaction. Any refusal (a form rule or a database constraint) undoes the whole save; the message names the row and field (`Plant 2, contact 3: …`, field keys like `plants.1.contacts.2.mobile`). At most 50 rows per save. The edit form adds rows the same way; saved rows are deactivated on the record's page, as before. | `rules.ts` `checkContacts`, `checkExtraAddresses`; `customers.ts` `insertPlant`, `atRow`; `routes/customers.ts` `savePlantChanges` |
| Contact purposes (customers) | `contact.for_invoice_dc`, `contact.for_outstanding` (default false). A vendor's contact may not be ticked (`contact_purposes_customer_only`). Soft warnings, computed on the server (`purposeWarnings`) and on the form; never a block. Import columns "Invoice & DC contact (Yes/No)" and "Outstanding & Ledger contact (Yes/No)". | `016`, `customers.ts`, `importer.ts` |
| Bank accounts on the vendor form | `vendor_bank_account.is_default` (one live default per vendor, `vendor_bank_default_uq`; backfilled: oldest approved, else oldest pending), `replaces_id` (a pending account that replaces an approved one of the same vendor; one at a time, `vendor_bank_replacement_uq`; on approval the old one is retired "Replaced by the account ending NNNN" and the default moves — trigger `bank_replacement_approved`), `import_batch_id`. Approval unchanged (`vendor.bank.approve`, maker-checker between Owners). `bank_account_usable_for_payment()` is true only for approved accounts. Vendor import: optional columns Bank name, Bank branch, Name on the bank account, Bank account number, IFSC; imported accounts are pending; undo removes them while nobody has decided them or attached a copy. | `016`, `vendors.ts` `saveBankAccounts`, `importer.ts` |
| Vendor contact ticks (owner, 13 Nov 2026; migration 018) | `contact.for_purchase_orders`, `contact.for_payments` (default false); a customer's contact may not carry them (`contact_purposes_vendor_only`), as a vendor's may not carry the customer ticks. Badges on the vendor page; soft warnings (`vendorPurposeWarnings`, never a block); vendor import columns "Purchase orders contact (Yes/No)" and "Payments & ledger contact (Yes/No)". | `018`, `rules.ts` `checkContact` (`purposes: 'vendor'`), `vendors.ts`, `importer.ts` |
| Pending accounts are never the default (owner, 13 Nov 2026; migration 019) | `vendor_bank_guard` refuses `is_default` on a pending account on INSERT and UPDATE; `saveBankAccounts` refuses it with the owner's words before changing anything; the form offers "Default account for payments" only for approved accounts. `bank_replacement_approved` moves the default on approval (replacement → takes the replaced account's default; any approved account → becomes the default when the vendor has none in use). 019 lists, then clears, the pending defaults 016's backfill had set; each gets the default back the moment it is approved, so payments never change. Tests 2R1-24, `db/tests/upgrade/019_*`. | `019`, `vendors.ts` `saveBankAccounts`, `web/src/screens/Vendors.tsx` |
| Codex review fixes (2r1) | An existing contact keeps a designation deactivated since (`savedDesignations`, the `keep` value of `checkChoice`, as `contact_designation_guard` allows; the edit-form picker still offers it). The edit form ticks "Same as mobile" only when the saved WhatsApp number equals the mobile, so a saved contact with no WhatsApp number keeps none. | `common.ts`, `rules.ts`, `web/src/masters/inputs.tsx` |
| Values in one style | View pages use one shared `<Facts>`/`<Fact label>` (label : value) in `web/src/masters/kit.tsx`. Values are the size of the form's inputs (never smaller), dark navy, medium weight; labels grey. The colour is one theme setting, `--value` in `web/src/styles.css`; red stays for errors, Blocked and warnings. Browser test `2R1-17` checks every master list and view page. | `kit.tsx`, `styles.css`, `tools/e2e/ownerReview2r1.spec.ts` |

## The owner's field review of 25 Oct 2026 (step 2a2)

| Owner's decision | What the system does | Where |
|---|---|---|
| Editable lists | One table `list_entry` holds customer categories, contact designations and vendor types. The *Lists* screen (Administration) lets holders of `master.list.manage` (Owners, Accounts head — the one new permission) add, rename, deactivate or reactivate an entry. Never deleted (database trigger). The same name twice in a list is refused (`list_entry_name_uq`, any case). A deactivated entry is never offered for a new choice; records that carry it keep it (trigger `list_entry_choice`). Every change is in the activity log. | `010`, `server/src/routes/lists.ts`, `web/src/screens/Lists.tsx` |
| Vendor types say where they are used | `uses`: material purchase, job work, freight, broker, expense bills — at least one. The Transporter type has `system_key = 'transporter'`: the Transporters list, freight contracts and vehicles work off it; it can be renamed, never deactivated, and stays used for freight. A vendor's types are `vendor.type_ids` (one or more, each once, from the list — `vendor_types_guard`). The old fixed types were mapped by the migration as the owner decided (heat treatment → Machining & Grinding). | `010` |
| Customer category, sales person | Both optional. The category from its list; the sales person an active ERP user (`/lists/sales-people`). One chosen earlier stays after it is deactivated or the person leaves. | `customer.category_id`, `customer.sales_person_id` |
| Overseas (export) customers | Exactly one of: GSTIN, Unregistered, Overseas (`customer_registration`). Overseas: no GSTIN, no PAN, a country other than India, GST state code 96 (`customer_overseas`); its addresses are abroad with a country and a free postal code (`address_india_or_abroad`, `address_country_guard`); its country never changes (like a GSTIN). The same overseas party is found as an unregistered one: name + state 96 + city. Never "same PAN" linked (no PAN). | `010`, `rules.ts` `checkRegistration`, `checkAddress` |
| Contacts | Designation from the list (optional); WhatsApp number with "Same as mobile", ticked by default (`whatsappSameAsMobile`; in the import, an empty WhatsApp column means the same). | `rules.ts` `checkContact` |
| MSME information only | `msme_agreed_days` and `msme_protected` are gone; Udyam number, size and activity stay. A plain "MSME" badge. | `010` |
| Transporter papers removed (T03) | `insurance_valid_to` and `permit_valid_to` are gone. Vehicles: `vendor_vehicle` (number in Indian format, type), deactivated with a reason, never edited or deleted; one active record per vehicle number. | `010` |
| Bank name and branch; cheque copy | Bank name and branch required (`bank_name_given`, `bank_branch_given`), never edited. The copy (`vendor_bank_document`): optional, PDF/JPG/PNG read from the first bytes on the server and again by the database (`bank_document_content`), at most 5 MB (`bank_document_size`), in the database, never changed or deleted, never in the activity log's values (`enable_audit(…, ARRAY['content'])`). Opened at `/bank-documents/:id/:name` only by holders of `vendor.bank.approve` and the uploader; each opening is an activity-log entry with action `view` ("opened"). | `010`, `server/src/routes/vendors.ts` |

### The owner's answers of 25 Oct 2026 (same step, migration 011)

| Owner's answer | What the system does | Where |
|---|---|---|
| Review fix — overseas duplicates by country | The same unregistered or overseas party is name + state + **country** + city (or PIN). "DEMO London Tools Ltd" in London (United Kingdom) and in London (Canada) are two parties; the same in the UK twice is refused. Done in all three places: the form (`sameUnregistered()` compares `country_code`), the database guard (`erp.unregistered_twin()`, `IS NOT DISTINCT FROM`), and the import (`unregisteredClashes()` key includes the country). | `011`, `identity.ts`, `importer.ts` |
| Overseas (import) vendors | Registered, Unregistered or **Overseas (import)**, exactly as for customers: no GSTIN, no PAN, a country other than India, GST state code 96 (`vendor_registration`, `vendor_overseas`); the country never changes on Edit (`vendor_country_guard`); its addresses are abroad with a country and a postal code; never same-PAN linked; the country is in the duplicate checks. Import: columns "Overseas / import (Yes/No)" and "Country (overseas only)"; the template's Lists sheet lists the countries. Customs, Bill of Entry, IGST on import, currency and foreign bank details are Phase 3 (open questions below) — not built. | `011`, `rules.ts` `checkVendor`, `importer.ts` |
| Consignee in India | An overseas customer's **delivery** address may be in India (Indian state and 6-digit PIN, no country): marked "Consignee in India" on the address and on the customer page. Billing addresses stay abroad (`address_country_guard`, which now also fires when the kind changes). Import: "Delivery state" and "Delivery country (overseas only)" = India. No tax logic: the GST treatment is Phase 4 with the CA (Q-2a2-9). | `011`, `rules.ts` `checkAddress`, `checkPlant` |
| International phone numbers | A contact of an overseas customer or vendor may have a mobile or WhatsApp number with + and the country code (E.164: + then 7–15 digits, e.g. +971501234567; spaces and a leading 00 are tidied). Indian contacts keep the 10-digit rule. The database repeats both: `contact_mobile_format`, `contact_whatsapp_format` (shape) and `contact_phone_guard` (international only for an overseas party). | `011`, `rules.ts` `checkContact` |
| Lists never deleted | Kept as built: a typing mistake is renamed. | — |
| Vehicle type from a list | A fourth editable list, **Vehicle types**, on the *Lists* screen, same rules as the others (`master.list.manage`, never deleted, deactivated entries not offered). Seeded: 407 tempo, Tata Ace, Pickup, Truck, Trailer, Container. `vendor_vehicle.vehicle_type_id` replaces the typed `vehicle_type`; the migration mapped every typed value to the list by name (any case), and a typed value not in the list became a new list entry, so nothing was lost. On the demo data both vehicles (407 tempo, Truck) matched; no live database exists yet. Freight contracts keep their typed vehicle type for now (it may be "any"; Phase 3). | `011` |
| Heat treatment; export tax and currency | Kept as built; export tax and currency stay Phase 4 with the CA. | — |

`party_in_use` treats vehicles and cheque copies as parts of the vendor, never as documents, so they never block a GSTIN correction.

### Open questions for the owner (and the CA)

- **Q-2a2-1 (Phase 4, owner and CA) — How are exports taxed?** Zero-rated supply under a Letter of Undertaking (LUT, no IGST charged), or IGST charged and refunded later? Where is the LUT number and its year kept? Not built now.
- **Q-2a2-2 (Phase 4, owner and CA) — In which currency are export invoices made?** Rupees only, or US dollars / dirhams with an exchange rate (from which source and date)? Not built now.
- **Q-2a2-3 — Heat treatment merged into Machining & Grinding.** Agreed by the owner (25 Oct 2026). If heat treatment is ever wanted separately, add a type on the *Lists* screen.
- **Q-2a2-4 — Phone numbers abroad.** Answered 25 Oct 2026: international numbers allowed for contacts of overseas parties. Built.
- **Q-2a2-5 — Delivery to India for an overseas customer.** Answered 25 Oct 2026: allowed now, as "Consignee in India". Built (no tax logic).
- **Q-2a2-6 — Overseas vendors.** Answered 25 Oct 2026: "be ready". Built as Overseas (import).
- **Q-2a2-7 — Unused list entries.** Answered 25 Oct 2026: never deleted; rename a typing mistake. Kept.
- **Q-2a2-8 — Vehicle type.** Answered 25 Oct 2026: a fixed list on the *Lists* screen. Built.
- **Q-2a2-9 (Phase 4, owner and CA) — GST on goods for an overseas customer delivered to a consignee in India.** Is it an export at all (the goods do not leave India), a supply to the Indian consignee "on the direction of" the foreign buyer (bill-to / ship-to), or a deemed export? Which GSTIN and place of supply go on the invoice? Not built now.
- **Q-2a2-10 (Phase 3, owner and CA) — Imports from an overseas vendor.** How is a Bill of Entry recorded (number, date, port code), and is it needed before the GRN? How are basic customs duty, social welfare surcharge and IGST on import (paid to customs, claimed as input credit) entered, and against which vendor (customs, the clearing agent)? Not built now.
- **Q-2a2-11 (Phase 3, owner) — Currency of an import.** Purchase orders and bills in euros or dollars: which exchange rate (customs notification, bank rate on payment), and how are exchange gains and losses passed to Tally? Not built now.
- **Q-2a2-12 (Phase 3, owner) — Paying an overseas vendor.** A foreign bank account has no IFSC: SWIFT/BIC, IBAN or account number, bank address. Today an overseas vendor's bank account follows the Indian form (IFSC); it should not be used until this is answered. Not built now.

## One set of rules for forms and import

`server/src/parties/rules.ts` holds every check a customer or vendor goes through (GSTIN format and check digit, state and PAN from the GSTIN, required fields, PIN, mobile, email, credit terms, MSME, bank account, freight contract). The forms call it, and the import calls exactly the same functions for every row — so the import cannot accept what the form refuses (C16, V12). The checks that need the database (same GSTIN, same plant name, a Tally ledger already linked, "No limit" by an Owner) are in `customers.ts` and `vendors.ts`, again shared by both.

## What the database repeats (second line of defence)

The server sets `erp.user_id` for every write (`withActor`). When it is set, the database checks again:

| The database refuses, when a person is acting… | Rule | Test |
|---|---|---|
| Making a Blocked/Inactive customer active, unless the person holds `customer.credit.override` | C07 | C07 — Sales cannot make a blocked customer active again |
| Releasing a credit hold without `customer.credit.override` (Owners, Accounts head; 24 Oct 2026) | C08 | C08 — Sales cannot release a credit hold; the Accounts head can |
| "No limit" set by anyone but an Owner, or recorded as approved by a non-Owner | C09 | C09 — The Accounts head cannot set "No limit" |
| Changing a plant's credit terms without `customer.credit.override` | C11 | C11 — Sales cannot change credit days directly |
| Deciding a change request as someone other than the recorded decider; deciding twice | C07, C11 | C11 — … |
| Changing a GSTIN, except a typing-mistake correction by a holder of `master.approve` while the party is not used on any document | C06, 2A-REPL | 2A-REPL — … |
| Making a vendor active again without `master.approve` | V06 | V06 — Sales cannot make a vendor active directly |
| Making a replaced party active again; a "Replaced by" link set without `master.approve`, changed, points to an inactive or replaced party, or sits on an active party | 2A-REPL | 2A-REPL — … |
| A bank account entered as already approved; editing an account's number; approving without `vendor.bank.approve` (Owners only since 24 Oct 2026); the same account pending or approved twice (a rejected or retired account may be entered again as a new pending record, `008`); an Owner approving the account they entered; reusing a rejected or retired account | V08 | V08 — … |
| Finalizing or reopening a freight contract by anyone but an Owner | T06 | T06 — Only an Owner finalizes / reopens |

`005` first refused a second unregistered party with the same name in the same state (marked `[PENDING Q-2a-1]` in its comments). The owner's answer of 24 Oct 2026 replaced that rule, so `006` drops those two indexes and the server applies the new one (below). A migration that has already run is never edited, so the old comments stay in `005`.

All the checks of `001_masters.sql` still apply (codes never change, never deleted, GSTIN check digit, same GSTIN refused, overlapping freight dates refused…). `005` also gives every one of our functions its own `search_path`, because several functions in `001` named tables without `erp.` and failed when called by the server.

## Which records are the same party (owner, 24 Oct 2026)

- **Registered:** the GSTIN decides (C06, V04).
- **Unregistered or overseas, on the form:** the same party only when name + state + country + city (or PIN) match (the country since 25 Oct 2026: a London in the UK and a London in Canada are two places). The same name and state in another city is another party, saved with a "similar name" warning. Checked by `server/src/parties/identity.ts` (`sameUnregistered()`), when the party is added and again after every rename, new plant or new address (`unregisteredTwinAfterChange()`, in the same transaction): editing can never make two masters of one party. The database repeats it at the end of every transaction (`009_unregistered_twin_guard.sql`: deferred constraint triggers on customer, vendor and address).
- **Unregistered, in an import (owner, 24 Oct 2026):** the import never joins an unregistered row to an existing party or to another row of the file. A row whose name + state + country (`erp.name_key()` + state + country) matches any unregistered party in the ERP, or any other unregistered row of the same file, is a problem row: "A similar unregistered customer already exists (C-00012 …) and is in row 3 — add this plant or customer on the screen instead." There, the form's full rule decides. Unregistered rows with no such match import as new parties; registered rows (GSTIN) are unchanged (`unregisteredClashes()` in `importer.ts`).
- **Values in an import file** go to the form's rules as written. Only a Tally file (XML, or Tally's ledger list in Excel) has Tally's own ways turned round first: a debit limit "-500000.00 Dr" is ₹500000.00, "30 Days" is 30, GST registration words (Regular, Composition…) mean registered or not, and the ledger's name is the contact person when only a mobile is given. In our template, -1000 is refused ("Credit limit cannot be negative"), as on the form. Plant names and Tally ledgers are compared with the database's own `lower()`, the function of its unique indexes.
- **Similar names** are a warning, never a refusal, for customers and vendors. Names are compared without case, spaces, punctuation and the words Pvt, Private, Ltd, Limited, LLP and M/s (`erp.name_key()`, mirrored by `nameKey()` on the server).

## A changed GSTIN or name: "Replaced by" (2A-REPL)

- **A typing mistake** in a GSTIN is corrected by an Owner or the Accounts head (`master.approve`), with a reason, logged, and only while the party is not used on any document. "Used" is found the same way as for import undo: any foreign key from a table that is not itself a master (`erp.party_in_use`).
- **A real change** (new GSTIN, new firm, or an unregistered party that registers): the user adds the new party. Then an Owner or the Accounts head (`master.approve`) marks the old one "Replaced by → new code" with a reason; others see the button disabled with "Ask an Owner or the Accounts head". The old one becomes Inactive at once. The database repeats the permission check (`007_replaced_by_approver.sql`).
- **Correct GSTIN** is only for a typing mistake on a registered party; an unregistered party that registers is always handled with "Replaced by". The link is set once and never changed; a replaced party is never made active again. Both records show the link ("Replaced by C-00078" / "Replaces C-00012").
- **Pickers** for new documents offer only active parties. Typing the name or code of a replaced party shows one greyed line: "C-00012 Old Name — inactive, replaced by C-00078 New Name", with a button to pick the new one.
- **What still works on an old party:** receipts and payments against its old documents, credit and debit notes against them, statements and reports. Nothing new can be started on it: no quotation, order, challan, invoice, PO or job work. The database function `erp.party_usable_for_new_document(kind, id)` answers "may a new document use it?" (active, not replaced). The document tables of Phases 3–4 will call it in their own checks, and their tests will cover both lists. Until then, the rule is recorded here and tested on the function and the pickers.

## Tally ledgers on imported plants (C14)

A ledger named on every plant of a new customer is linked once, to the customer. Otherwise each plant needs its own ledger: a ledger repeated on some plants only is a problem row at *Check the file*, never a refused import. Check and Import use the same linking plan (`customerLevelLedger()` in `importer.ts`), and Import re-runs the check on the same file, so a file that checks green imports exactly its green rows.

## A green Check never fails at Import (C16, V12)

`IMPORT_UNIQUE_RULES` in `server/src/parties/importer.ts` lists every unique index on the tables the import writes, and how Check covers it, against the ERP and within the file:

| Unique rule | Against the ERP | Within the file |
|---|---|---|
| `customer_gstin_uq` | joins the customer as a plant; another name → problem row | rows join one customer; another name → "Same GSTIN as row N" |
| `customer_site_name_uq` | "already in the ERP" | "Same GSTIN and plant name as row N" |
| `customer_ledger_one_party`, `vendor_ledger_ledger_id_key` | "already linked to …" (customer or vendor) | "Same Tally ledger as row N"; "named on two plants" |
| `vendor_gstin_uq` | "already in the ERP" | "Same GSTIN as row N" |
| `vendor_pan_unregistered_uq` | "already in the ERP" | "Same PAN as row N" |
| `customer_ledger_uq`, `tally_ledger_name_uq`, codes, plant numbers, default address, main contact | by construction (one link per customer; an existing ledger is reused; generated; one of each per new record) | by construction |

Rows of the file that resolve to the same customer in the ERP (an unregistered customer with plants in two cities) are keyed by that customer, so the plant-name and ledger checks see them together. Plant numbers run from 01 to 99: Check counts the plants already in the ERP and those the file adds, and refuses the rows beyond 99.

`IMPORT_CHECK_RULES` lists every CHECK constraint on the same tables and the shared rule in `rules.ts` that covers it (the form uses the same rules). Since step 2a2, `IMPORT_TRIGGER_RULES` does the same for every trigger that can refuse a row (the list-entry checks, the overseas address check, the twin guards…): an inactive category, designation or vendor type, or a disabled sales person, is a problem row at Check, exactly as on the form.

The import reads the list columns by name (any case): *Customer category*, *Sales person* (the user's full name), *Contact designation*, *Types* (several, separated by commas; the old words machining, grinding and heat treatment still read as Machining & Grinding), and *Overseas / export (Yes/No)* with *Country*; for an overseas row the *PIN code* column holds the free postal code. A name not in a list is a problem row naming the entries to use. The template's *Lists* sheet shows today's names.

`server/test/importParity.test.ts` compares both lists with the database, and breaks each rule a file can break once within a file and once against the ERP. Import re-runs the same check on the same file and saves only its green rows.

## Money is exact

Credit limits, freight rates and minimum charges must reach the server as text (a JSON number is refused: it was rounded before the server saw it), are read as decimal text (at most 2 decimals, counted on the text), checked against their column's size, stored in `numeric` and returned as text ("300000.10"). Nothing is converted to a floating-point number (`server/src/decimal.ts`, `web/src/masters/decimal.ts`).

In an imported file, an Excel number cell (typed, or a formula's result) is read from its stored value by its shortest exact form (`String(v)`), never rounded (`toPrecision`, number formats) before the decimals are counted. Too many decimals is a problem row that says what to type instead, worked out on the digits: "Credit limit 300000.1000000001 has more than 2 decimals — round it in Excel to 300000.10." A kilogram column, when one is imported, follows the same path with 3 decimals (`parseKg`, `tooManyDecimals`).

## Import batches and undo

Every import is a row in `import_batch` (who, when, file name, source, counts) and every imported customer, plant, vendor and Tally ledger carries its batch number. All imported rows are written in one transaction: all or none.

"Undo this import" (`erp.undo_import_batch`, Owners only, with a reason) is the **only** removal the system allows. It is refused while any record of the batch is used: the function looks up, in the database catalogue, every foreign key from any other table to a customer, plant, vendor, address, contact or ledger, so every future document table (quotation, order, challan, invoice…) is covered without changing it. A plant, address or contact added by hand afterwards to an imported record, a change request, a bank account or a freight contract also count as "used" (imported addresses and contacts carry the batch number, so nothing entered by hand is ever removed). The rows are removed with the database's own delete guard switched off for exactly that batch's rows; every removal and the undo itself are in the activity log. The application's database role has no DELETE privilege on these tables; the function runs with its owner's rights.

Check returns a token made from the file, its name and the cleaned column choices (shared values included); Import is refused unless it brings the token of exactly those inputs ("The file or the choices changed after Check — press Check the file again"). The screen locks the file and the choices while Check or Import runs, and drops a check result as soon as either changes.

Files are read in memory (base64 in the request body, 5 MB at most, `.xlsx` or `.xml` only), never written to disk; the browser keeps the file between "Check" and "Import". XML files that declare their own entities are refused. A row whose GSTIN is already in the ERP under another name is refused, never attached to that customer. Formulas are read as their values. Our template is generated by the server (`/imports/:kind/template.xlsx`); no `.xlsx` is committed.

## Demo data

See [`docs/ops/demo_data.md`](../ops/demo_data.md). `erp.demo_rows()` lists every row whose name starts with "DEMO "; `server/src/demoLock.ts` refuses to start with `ERP_ENV=test` or `live` while it returns anything.

## Permissions used (owner's table of 12 Oct 2026, changed 24 Oct 2026)

| Action | Permission |
|---|---|
| See / add / change customers, plants, addresses, contacts; put a credit hold; ask for reactivation or new credit terms | `customer.view` / `customer.create` / `customer.edit` |
| Approve reactivation and credit-terms requests | `customer.credit.override` (Owners, Accounts head) |
| Release a credit hold | `customer.credit.override` (Owners, Accounts head), with a reason (C08) |
| "No limit" | Owner only |
| See / add / change vendors and transporters, holds, addresses, contacts, bank accounts (entering), freight contracts (draft) | `vendor.view` / `vendor.create` / `vendor.edit` |
| Approve or reject a bank account | `vendor.bank.approve` — **Owners only**; an account an Owner entered is approved by another Owner. Bank accounts are never imported, and appear on Approvals only for Owners (V08) |
| Approve or reject a request to make a vendor active again; correct a GSTIN typing mistake | `master.approve` (Owners, Accounts head), never the person who asked; an Owner's own reactivation applies at once (V06) |
| Mark a party "Replaced by" | `master.approve` (Owners, Accounts head), with a reason, logged |
| Finalize or reopen a freight contract; undo an import | Owner only |
| Import customers or vendors | `master.import` |
| Add, rename, deactivate entries of the editable lists (step 2a2) | `master.list.manage` (Owners, Accounts head) — new |
| Read the lists (for the pickers) | anyone signed in; sales people: `customer.view` |
| Add a vehicle, deactivate it; attach a cheque copy | `vendor.edit` |
| Open a cheque copy | `vendor.bank.approve` (Owners), or the person who attached it; logged |
| A record's History tab | `activity.log.view` — in plain words: people by name, parties and plants by code and name, India time, no internal ids |
