# HSN/GST, charges and Tally ledgers — design notes (step 2b1)

**Status:** Phase 2, step 2b1 · 25 October 2026, updated with the owner's answers of 26 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/012_tax_tally.sql`](../../db/schema/012_tax_tally.sql) (the tables themselves are in `001_masters.sql`) · tests in [`db/tests/012_tax_tally_test.sql`](../../db/tests/012_tax_tally_test.sql), `server/test/taxTally.test.ts`, `server/test/importParity.test.ts`, `tools/e2e/taxTally.spec.ts` · server code in `server/src/tax/` and `server/src/routes/tax.ts` · screens in `web/src/screens/{Tax,Tally,Import}.tsx`
**Rules:** G01, G04–G13 ([`Masters.md`](../blueprint/Masters.md)), C14, P14, TL04–TL06 ([`Tally_Reports.md`](../blueprint/Tally_Reports.md)), Purchase F01

## What the system does

| Rule | What the system does | Where |
|---|---|---|
| G01 Our company | *Company settings*: the company name; our GSTIN 27AEEFS9782F1ZH read-only (from setup; the database refuses any change, `company_guard`); our state taken from it. Owners only (`company.settings`). | `012` §2, `PUT /company` |
| G13 Round-off | The round-off ledger is picked there from the Tally ledgers (never a customer's or vendor's). `tax_ledger_for(company, 'ROUND_OFF')` refuses posting while it is not set. | `012` §2, §7 |
| G04 HSN / SAC | Code, HSN or SAC, description, Provisional / Verified. Format: HSN 4, 6 or 8 digits, SAC 6 (spaces and dots removed). Added by `tax.edit` holders; **verified only by `tax.approve`** (Owners, Accounts head — owner, 26 Oct 2026: a wrong verified rate goes onto invoices). Deactivated with a reason, never deleted; code and kind never change; verified never goes back to provisional (`hsn_code_guard`). | `012` §3, `tax/rules.ts` `checkCode` |
| G04, G05 Rate lines | A rate from the fixed list, from a date, open-ended. A line is **proposed** by `tax.edit` (Sales, Accounts) and **usable** only once `tax.approve` approves it (a `tax.approve` holder's own line is usable at once); one proposal per code at a time (`hsn_rate_one_proposal`). A usable rate change starts after the last usable line; the line before ends the day before, in the same transaction. Lines are never edited, moved or deleted; usable lines never overlap (`hsn_rate_no_overlap`) and leave no gap (`hsn_rate_guard`, `hsn_rate_contiguous`). The same rate again is refused (no change). | `012` §4, `addRateLine`, `approveRateLine` |
| G05 Withdrawing a wrong line (owner, 26 Oct 2026) | An Owner withdraws a proposed line, or the latest usable line, with a reason, only while no document uses it (`rate_line_in_use`: any table with a foreign key to `hsn_rate`). The line before runs on again. The withdrawn line stays in the list, greyed, with who, when and why, and is never changed again. **Phase 3 documents must keep a reference to the rate line they used**, so that this check sees them. | `hsn_rate_guard`, `withdrawRateLine` |
| G05, G06 Rate on a date | `gst_rate_on(code, date)`: the usable line covering the date, only for a verified code (proposed and withdrawn lines never count). The screen's "Rate on a date" shows it, or why there is none (provisional, or no line on that date). | `GET /hsn-codes/:id/rate-on` |
| G07, G08, G10, G11, F01 Charges | Code (fixed), name, SAC (a verified, active SAC), used on purchase / sales / both, add to landed cost, GST not claimable, reverse charge, Tally purchase and sales ledgers, active. The list shows the charges still waiting for the CA. | `012` §5, `checkCharge` |
| G08 CA confirmation | An Owner (`company.settings`) records "Confirmed by the CA" with the CA's name or note and date (not in the future). It locks the SAC, GST not claimable, reverse charge and the use; the name, landed cost and ledgers stay editable. An Owner reopens it with a reason (in the History); then it waits for the CA again. A new or imported charge is never born confirmed. | `charge_locked`, `charge_guard` |
| C14, TL04, TL05 Tally ledgers | Imported from Tally (XML or Excel) with their group, Check → Import, no duplicate names (compared as Tally and the database do, without case). The list shows each ledger's links: customer, vendor, GST head, round-off, charge — or "not linked"; filters by group and by linked / not linked. A party's ledger is never a GST head, round-off or charge ledger, and the other way round (`party_ledger_not_tax`, `tax_ledger_not_party`). | `012` §1, §6 |
| G09, G12, G14 GST ledgers | Heads: CGST/SGST/IGST input and output (one line per rate in force when the company keeps rate-wise ledgers), reverse-charge CGST/SGST/IGST, TDS payable, TCS payable, freight inward. `tax.edit` picks the ledger; an Owner or the Accounts head confirms it (`tax.approve`). A ledger picked again clears the confirmation. Input, output and reverse-charge GST never share a ledger (owner, 26 Oct 2026: reverse charge has its own ledgers until the CA says otherwise; `tax_head_class`). The round-off ledger is kept once, in Company settings, and shown on this screen (owner agreed). Never deleted. `tax_heads_unconfirmed()` lists what is still waiting; `tax_ledger_for()` (for posting in later phases) refuses a head that is not confirmed. | `012` §7 |
| P14, TL06 Stock items | Name, HSN (verified, active, goods) and unit (kg, pcs, nos, mtr, set; Tally's "Kgs", "Nos" … understood). Imported from Tally or added on screen. Deactivated with a reason. Once products are linked (2b2), the HSN and unit stay as they are. | `012` §8, `checkStockItem` |

**Approvals confirm what was seen (26 Oct 2026):** verifying a code, approving or withdrawing a rate line, confirming a GST ledger and recording or reopening "Confirmed by the CA" all send the version that was on screen; a record changed since is refused ("This was changed after you opened it — please review again"). See [`reviewed_version.md`](reviewed_version.md).

## Permissions (owner's answers, 25 Oct 2026)

| Permission | Who | Used for |
|---|---|---|
| (signed in) | everyone | See HSN codes, charges, Tally ledgers, stock items, GST ledgers, company settings — later forms pick from them |
| `tax.edit` | Owners, Accounts head, **Accounts, Sales** (changed) | Add HSN/SAC codes and propose rate changes, deactivate; add and change charges (until the CA confirms them); add and change stock items; pick the ledger of a GST head |
| `tax.approve` | Owners, Accounts head (new) | Verify HSN/SAC codes and make proposed rates usable (26 Oct 2026); confirm the ledger of a GST, TDS or TCS head |
| Owner (role) | Owners | Withdraw a wrong rate line with a reason |
| `company.settings` | Owners (new) | Company settings; record the CA's confirmation of a charge, or reopen it with a reason |
| `master.import` | Owners, Accounts head | Import HSN codes, charges, Tally ledgers and stock items |

The server checks each one on every request; the database repeats them (`require_actor` in each guard trigger).

## A green Check never fails at Import

The four new imports use the same screen and steps as customers and vendors: read → Check (nothing saved) → Import the green rows in one transaction, only with the check token of that very file and choices. Every unique rule, CHECK and exclusion constraint and refusing trigger of the tables they write (`hsn_code`, `hsn_rate`, `charge`, `tally_ledger`, `tally_stock_item`) is listed in `TAX_IMPORT_UNIQUE_RULES`, `TAX_IMPORT_CHECK_RULES` and `TAX_IMPORT_TRIGGER_RULES` (`server/src/tax/taxImport.ts`); `importParity.test.ts` compares each list with the database and breaks each unique rule within a file and against the ERP.

- **HSN codes:** one row per rate line. The rows of a code are imported together or not at all (one problem row stops its code, and the other rows say so). A code already in the ERP is "already exists": its rate changes are added on the screen. With `tax.approve`, "Verified = Yes" is allowed and the rate lines are usable at once; without it, a code comes in provisional with one proposed rate line, and "Verified = Yes" or a second rate line is a problem row.
- **Charges:** the SAC must already be verified; ledgers by their Tally name; imported charges wait for the CA, unless the optional columns "Confirmed by the CA — name or note" and "— date" are filled (owner, 26 Oct 2026). Those are accepted only when the person importing has `company.settings` (Owners); for anyone else the row is a problem row: "Only an Owner records the CA’s confirmation". The note is required with the date, at most 300 characters; the date is real and not in the future.
- **Tally ledgers, stock items:** from Tally's XML export or its list in Excel (title lines are skipped). No template: they come from Tally.
- **Undo:** an Owner undoes an import while nothing uses its records (a charge on an imported SAC, a stock item on an imported HSN, a rate added by hand, a ledger linked anywhere …).

## Money and rates

GST rates are exact decimals: sent as text ("18", "0.25"), checked against the fixed list on the text, stored in `numeric(5,2)`, shown as "18%". A JSON number is refused. No floating point anywhere (`exactMoney.test.ts`).

## Questions answered (owner, 26 Oct 2026)

- **Q-2b1-1 — Round-off:** kept once, in Company settings (Owner), and shown on the GST ledgers screen. Agreed.
- **Q-2b1-2 — Reverse-charge ledgers:** their own ledger heads (RCM CGST/SGST/IGST payable), never shared with output or input GST, until the CA says otherwise (on the CA list).
- **Q-2b1-3 — A wrong rate line:** built now (it was small): an Owner withdraws it with a reason while no document uses it; logged.
- **Q-2b1-4 — Rate-wise GST ledgers:** the owner sets the Company settings tick after checking Tally. No code change.
- **Q-2b1-5 — TDS and TCS:** wait for the CA, Phase 3.
- **Q-2b1-6 — Charges already checked by the CA:** optional "Confirmed by the CA" columns in the charges import, for Owners only.
- **Q-2b1-7 — Verification:** changed: only `tax.approve` (Owners, Accounts head) verifies a code or makes a rate usable; Sales and Accounts add codes and propose rates.

## Still open (for the CA)

- **CA-1 — Reverse charge:** may reverse-charge GST payable ever share a ledger with output GST? Until the CA answers: no.
- **CA-2 — TDS and TCS:** which TDS sections apply and whether TCS is needed, before purchase bills are built (Phase 3).

---

# Phase 6, first slice — the Tally link (migration 023)

Rules: `docs/blueprint/Tally_Reports.md` TL01 (a connector on the office computer, automatic), TL02, TL03, TL07, TL10, TL11; Purchase B14, D04. **TallyPrime stays the books of account** (owner's decision, 26 Nov 2026: "mirror Tally, don't rebuild accounting"): the ERP feeds it and mirrors its ledgers and balances; it keeps no second set of books.

## In plain words

- **Tally has no API key.** It is reached on the office computer (its XML/HTTP port, usually 9000). A small **connector program** there (`tools/tally-connector/`) calls out to the ERP with a key the Owner issues on the *Tally connection* page. The key is shown once, only its SHA-256 hash is kept (`tally_connector_key`), and it is revoked with a reason. The ERP never reaches into the office; Tally is never exposed to the internet.
- **The connection** (`tally_connection`): the exact Tally company name, the purchase and purchase-return ledgers, on/off, and **TEST or Live**. It can go Live only after an Owner records that the TEST copy matched the real books (TL03, `tally_connection_live_needs_proof`). Naming a *different* company sends it back to TEST, off, proof cleared. The connector is refused if it reports another company name: nothing is handed over.
- **The voucher queue** (`tally_voucher`): posting a purchase bill or a purchase debit note queues its voucher in the same transaction (trigger `tally_queue_on_post`); one row per document, never two (`tally_voucher_once`, TL07). pending → claimed (the connector has it) → sent (Tally took it) or failed (Tally refused, with its reason). A failed one is retried by a person with `tally.export`; one the connector never answered for (10 minutes) is settled by a person who looked in Tally. A voucher Tally took never changes.
- **The voucher XML** (`server/src/tally/voucherXml.ts`): a bill debits goods (purchase ledger), freight (Freight inward ledger), GST it can claim (CGST/SGST/IGST input, per rate when the company keeps rate-wise ledgers) and the round-off, and credits the vendor's own Tally ledger bill-wise (New Ref = our PV number); a debit note is the same turned round against the bill (Agst Ref). In whole paise; unbalanced by even one paisa it is never made. What is not mapped comes back as plain words ("Link the vendor to its Tally ledger", "Choose the Purchase ledger", "Map and confirm the cgst input ledger"); the voucher is marked refused until fixed and retried.
- **Ledgers and balances come back** (`/tally/connector/masters`): new Tally ledgers are added to the ERP's list (never overwritten, never linked by guess); closing balances go to `tally_balance`, credit positive. The *ERP against Tally* page compares, per vendor with a linked ledger, the ERP's balance (posted bills less debit notes) with Tally's, and shows the difference. It changes nothing on either side.

## Tables and routes

Tables `tally_connection`, `tally_connector_status` (the heartbeat, kept out of the activity log), `tally_connector_key`, `tally_voucher`, `tally_balance`. Routes for the screens `/tally/status`, `/tally/connection`, `/tally/prove`, `/tally/mode`, `/tally/keys`, `/tally/vouchers`, `/tally/reconciliation` (read: `tally.export` or `company.settings`; change: Owner; retry/settle: `tally.export`). Routes for the connector (permission `connector`: a key, no cookie, no browser origin): `/tally/connector/heartbeat`, `claim`, `result`, `masters`.

## What the database itself refuses

A voucher written straight into the queue; the same document queued twice; a voucher's content changed after queuing; a sent voucher changed; a retry without `tally.export`; going Live without proof; an enabled link without a company name; a key stored as anything but a hash, issued by anyone but an Owner, changed except by being revoked once with a reason, or deleted.

## Upgrade

023 adds tables and triggers only. `db/tests/upgrade/023_*.sql`: earlier Tally ledgers and vendor links are untouched, the connection starts off on TEST, an earlier ledger can be chosen.

## Questions for the owner

- **Q-6-1 — Prove it on a TEST copy (TL03).** Please give the developer a TEST copy of the real Tally company and its version (Prime or ERP 9). The XML tags, the sign of balances (credit positive here) and bill-wise references are verified against it before Live. **[PENDING TL03]**
- **Q-6-2 — GRN receipt notes (TL06)** are not sent: a GRN has no money value at posting. Since migration 048 the purchase bill and the sales invoice carry the HSN stock item, its kg and value (`INVENTORYALLOCATIONS`), and so do a return debit note and a return credit note. The item is the product's link (P14), else the only active item of that HSN.
- **Q-6-3 — An invoice number or date corrected after posting (A04)** does not change a voucher Tally already has: correct it in Tally too. Acceptable?
- **Q-6-4 — Charges on a bill** all go to the *Freight inward* ledger. Does the CA want separate ledgers per charge (TL04)?
- **Q-6-5 — Sales, receipts and payments** reach Tally in Phases 4–5 with the same queue; nothing new is needed on the Tally side.
