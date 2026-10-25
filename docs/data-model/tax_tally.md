# HSN/GST, charges and Tally ledgers — design notes (step 2b1)

**Status:** Phase 2, step 2b1 · 25 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/012_tax_tally.sql`](../../db/schema/012_tax_tally.sql) (the tables themselves are in `001_masters.sql`) · tests in [`db/tests/012_tax_tally_test.sql`](../../db/tests/012_tax_tally_test.sql), `server/test/taxTally.test.ts`, `server/test/importParity.test.ts`, `tools/e2e/taxTally.spec.ts` · server code in `server/src/tax/` and `server/src/routes/tax.ts` · screens in `web/src/screens/{Tax,Tally,Import}.tsx`
**Rules:** G01, G04–G13 ([`Masters.md`](../blueprint/Masters.md)), C14, P14, TL04–TL06 ([`Tally_Reports.md`](../blueprint/Tally_Reports.md)), Purchase F01

## What the system does

| Rule | What the system does | Where |
|---|---|---|
| G01 Our company | *Company settings*: the company name; our GSTIN 27AEEFS9782F1ZH read-only (from setup; the database refuses any change, `company_guard`); our state taken from it. Owners only (`company.settings`). | `012` §2, `PUT /company` |
| G13 Round-off | The round-off ledger is picked there from the Tally ledgers (never a customer's or vendor's). `tax_ledger_for(company, 'ROUND_OFF')` refuses posting while it is not set. | `012` §2, §7 |
| G04 HSN / SAC | Code, HSN or SAC, description, Provisional / Verified. Format: HSN 4, 6 or 8 digits, SAC 6 (spaces and dots removed). Created, verified and rated by `tax.edit` holders (owner's answer). Deactivated with a reason, never deleted; code and kind never change; verified never goes back to provisional (`hsn_code_guard`). | `012` §3, `tax/rules.ts` `checkCode` |
| G04, G05 Rate lines | A rate from the fixed list, from a date, open-ended. A rate change is a new line starting after the last one; the line before ends the day before, in the same transaction. Lines are never edited, moved or deleted; they never overlap (`hsn_rate_no_overlap`) and leave no gap (`hsn_rate_guard`, `hsn_rate_contiguous`). The same rate again is refused (no change). | `012` §4, `addRateLine` |
| G05, G06 Rate on a date | `gst_rate_on(code, date)` (001): the line covering the date, only for a verified code. The screen's "Rate on a date" shows it, or why there is none (provisional, or no line on that date). | `GET /hsn-codes/:id/rate-on` |
| G07, G08, G10, G11, F01 Charges | Code (fixed), name, SAC (a verified, active SAC), used on purchase / sales / both, add to landed cost, GST not claimable, reverse charge, Tally purchase and sales ledgers, active. The list shows the charges still waiting for the CA. | `012` §5, `checkCharge` |
| G08 CA confirmation | An Owner (`company.settings`) records "Confirmed by the CA" with the CA's name or note and date (not in the future). It locks the SAC, GST not claimable, reverse charge and the use; the name, landed cost and ledgers stay editable. An Owner reopens it with a reason (in the History); then it waits for the CA again. A new or imported charge is never born confirmed. | `charge_locked`, `charge_guard` |
| C14, TL04, TL05 Tally ledgers | Imported from Tally (XML or Excel) with their group, Check → Import, no duplicate names (compared as Tally and the database do, without case). The list shows each ledger's links: customer, vendor, GST head, round-off, charge — or "not linked"; filters by group and by linked / not linked. A party's ledger is never a GST head, round-off or charge ledger, and the other way round (`party_ledger_not_tax`, `tax_ledger_not_party`). | `012` §1, §6 |
| G09, G12, G14 GST ledgers | Heads: CGST/SGST/IGST input and output (one line per rate in force when the company keeps rate-wise ledgers), reverse-charge CGST/SGST/IGST, TDS payable, TCS payable, freight inward. `tax.edit` picks the ledger; an Owner or the Accounts head confirms it (`tax.approve`). A ledger picked again clears the confirmation. Input and output never share a ledger. Never deleted. `tax_heads_unconfirmed()` lists what is still waiting; `tax_ledger_for()` (for posting in later phases) refuses a head that is not confirmed. | `012` §7 |
| P14, TL06 Stock items | Name, HSN (verified, active, goods) and unit (kg, pcs, nos, mtr, set; Tally's "Kgs", "Nos" … understood). Imported from Tally or added on screen. Deactivated with a reason. Once products are linked (2b2), the HSN and unit stay as they are. | `012` §8, `checkStockItem` |

## Permissions (owner's answers, 25 Oct 2026)

| Permission | Who | Used for |
|---|---|---|
| (signed in) | everyone | See HSN codes, charges, Tally ledgers, stock items, GST ledgers, company settings — later forms pick from them |
| `tax.edit` | Owners, Accounts head, **Accounts, Sales** (changed) | Add and verify HSN/SAC codes, add rate changes, deactivate; add and change charges (until the CA confirms them); add and change stock items; pick the ledger of a GST head |
| `tax.approve` | Owners, Accounts head (new) | Confirm the ledger of a GST, TDS or TCS head |
| `company.settings` | Owners (new) | Company settings; record the CA's confirmation of a charge, or reopen it with a reason |
| `master.import` | Owners, Accounts head | Import HSN codes, charges, Tally ledgers and stock items |

The server checks each one on every request; the database repeats them (`require_actor` in each guard trigger).

## A green Check never fails at Import

The four new imports use the same screen and steps as customers and vendors: read → Check (nothing saved) → Import the green rows in one transaction, only with the check token of that very file and choices. Every unique rule, CHECK and exclusion constraint and refusing trigger of the tables they write (`hsn_code`, `hsn_rate`, `charge`, `tally_ledger`, `tally_stock_item`) is listed in `TAX_IMPORT_UNIQUE_RULES`, `TAX_IMPORT_CHECK_RULES` and `TAX_IMPORT_TRIGGER_RULES` (`server/src/tax/taxImport.ts`); `importParity.test.ts` compares each list with the database and breaks each unique rule within a file and against the ERP.

- **HSN codes:** one row per rate line. The rows of a code are imported together or not at all (one problem row stops its code, and the other rows say so). A code already in the ERP is "already exists": its rate changes are added on the screen. "Verified = Yes" only when the person importing may verify.
- **Charges:** the SAC must already be verified; ledgers by their Tally name; imported charges wait for the CA.
- **Tally ledgers, stock items:** from Tally's XML export or its list in Excel (title lines are skipped). No template: they come from Tally.
- **Undo:** an Owner undoes an import while nothing uses its records (a charge on an imported SAC, a stock item on an imported HSN, a rate added by hand, a ledger linked anywhere …).

## Money and rates

GST rates are exact decimals: sent as text ("18", "0.25"), checked against the fixed list on the text, stored in `numeric(5,2)`, shown as "18%". A JSON number is refused. No floating point anywhere (`exactMoney.test.ts`).

## Open questions for the owner (and the CA)

- **Q-2b1-1 — Round-off.** You asked for the round-off ledger both in Company settings (Owner) and on the GST ledgers screen (confirmed by an Owner or the Accounts head). To keep one value, it is set in Company settings by an Owner and shown on the GST ledgers screen as "Set by an Owner". Is that right?
- **Q-2b1-2 (CA) — Reverse-charge ledgers.** Today only input and output GST are kept apart. May reverse-charge CGST/SGST/IGST payable post to the same ledgers as output GST, or must they be their own ledgers?
- **Q-2b1-3 — A wrong rate line.** A rate line is never edited or removed, and a rate change must start after the last one. If someone enters a wrong rate change (wrong date or rate) before any document uses it, what should happen? Proposal: an Owner may withdraw a line that no document has used yet, with a reason (Phase 3, once documents exist).
- **Q-2b1-4 — Rate-wise GST ledgers.** Are your GST ledgers in Tally kept per rate (Input CGST 9%, Input CGST 2.5% …) or one per head? The screen supports both (Company settings).
- **Q-2b1-5 (CA) — TDS and TCS.** The heads exist (G14); which TDS sections apply, and whether TCS is needed, is for the CA before purchase bills are built (Phase 3).
- **Q-2b1-6 — Charges already checked by your CA.** Imported charges always wait for the CA; an Owner then records "Confirmed by the CA" on each. If your CA has already approved a list, should the import offer a "Confirmed by the CA" column for an Owner (with one note and date for the file)?
- **Q-2b1-7 — Verification by Sales.** As you decided, Sales and Accounts may also verify HSN codes. A verified code's rate is used on every document. Keep it so, or should verifying stay with the Owners and the Accounts head (the roles screen can change it at any time)?
