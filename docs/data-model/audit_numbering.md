# Activity log, financial years and numbering — design notes

**Status:** Phase 1, step 1.3b · 12 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/004_audit_numbering.sql`](../../db/schema/004_audit_numbering.sql) · tests in [`db/tests/004_audit_numbering_test.sql`](../../db/tests/004_audit_numbering_test.sql), `server/test/activityLog.test.ts`, `server/test/numbering.test.ts` · server code in `server/src/audit.ts`, `server/src/numbering.ts`
**Rules:** RP11 (activity log), L05 and I05 (challan and invoice numbers), E04, S04, R07, N01, M05, W02, K04, BT07, JW05 (number series)

---

## Activity log (RP11) — in plain words

Every change to a business record is written to a log that nobody can edit, delete or empty — not even an Owner. Each entry says who made the change, when (shown in India time), from which internet address and device, which record it was, what was done (added, changed, removed), the old and the new value of each field that changed, and the reason when one was given. Passwords and 2-step secrets never appear in it.

It is one mechanism: a single trigger function, switched on for a table with one line (`SELECT erp.enable_audit('sales_invoice');`). It is already on for every master in `001_masters.sql`, for users, roles, role permissions and settings, and for the numbering tables. Later phases add their documents with one line each.

**Who** comes from the server: every write runs inside `withActor(...)`, one transaction in which the user, address, device and reason are set for that transaction only (`set_config(..., true)`); the trigger reads them. A write made outside the server (for example by the developer in psql) is logged with no user.

The *Activity log* screen (`activity.log.view`: Owners and Accounts head) searches by date range, user, table and record, and free text; newest first; paged, with no limit on the total; exports every matching row to Excel and PDF.

## Financial years

1 April – 31 March, labelled `26-27`. A document's year comes from its date; the year is created, open, when its first document is posted. Only an Owner closes (or reopens) a year — the server checks, and the database checks again — and nothing can be posted in a closed year. Reopening a closed year needs a reason and raises an alert that every Owner sees on the *Alerts* screen, naming the year, the person and the reason (owner decision, 12 Oct 2026); the reason is also in the activity log.

## Numbering

One service for every future document. A series is a row in `number_series`: a prefix pattern (`QT/{fy}/`, where `{fy}` becomes the year label), whether it restarts every 1 April or continues, the padding, the longest number allowed (16 characters for GST documents, checked when the series is set up), and which document types share it.

A number is taken only at posting, inside the posting transaction: `erp.next_document_number(series, type, date)` locks the series row, adds one to the counter and records the number in `document_number`. Two postings at the same instant therefore queue and get consecutive numbers; a posting that fails rolls its number back, so there is no gap. Numbers are never reused (unique per series and year) and a GST number is unique per financial year. A cancelled document keeps its number: only its status changes; `document_number` rows are never deleted and a number never changes.

**Challan and invoice (L05, I05)** share one continuing series with no prefix: the next challan after go-live is 1241 if the Owner entered 1240 as the last number used. That starting number is entered once on the *Numbering* screen and then locks (server and database). When a challan is posted and its sales order has rates, a **draft** invoice with the same number is created at once for Accounts to check and post (owner decision, 12 Oct 2026); `postChallanNumber()` in `server/src/numbering.ts` is the function the Phase 4 challan will call.

| Series | Example | Restarts | For |
|---|---|---|---|
| Delivery challan and sales invoice | `1241` | never (go-live start set once) | delivery challan, sales invoice |
| Branch transfer | `BT/0001` | never | branch transfer |
| Job-work challan | `JW/0001` | never | job-work challan |
| Job-work order | `JWO/26-27/0001` | every 1 April | job-work order (JW02) |
| Quotation | `QT/26-27/0001` | every 1 April | quotation |
| Sales order | `SO/26-27/0001` | every 1 April | sales order |
| Purchase requisition | `PR/26-27/0001` | every 1 April | purchase requisition |
| Purchase order | `PO/26-27/0001` | every 1 April | purchase order |
| Goods receipt | `GRN/26-27/0001` | every 1 April | GRN |
| Purchase bill | `PV/26-27/0001` | every 1 April | purchase bill — our own voucher number (B09); the vendor's invoice number is a separate field |
| Customer receipt | `RCT/26-27/0001` | every 1 April | receipt |
| Vendor payment | `VP/26-27/0001` | every 1 April | vendor payment |
| Sales credit note | `CN/26-27/0001` | every 1 April | credit note |
| Sales debit note | `SDN/26-27/0001` | every 1 April | sales debit note |
| Purchase debit note | `DN/26-27/0001` | every 1 April | purchase debit note |

The prefixes not given in the blueprint (BT, JW, JWO, PO, PV, CN, SDN, DN) and the three separate note series were approved by the owner on 12 Oct 2026. Activity-log exports have no size limit (owner decision, same date).

## Session limits

Idle 15–240 minutes (default 60) and absolute 4–24 hours (default 12), on the *Session limits* screen (Owner only). The database refuses values outside the range; every change goes to the security log and to the activity log.

## What the database itself refuses

| The database refuses… | Test |
|---|---|
| Changing, deleting or truncating the activity log; the application role has no such privilege | RP11 — the activity log cannot be changed / deleted / truncated |
| A financial year not starting on 1 April; closing or reopening a year by a non-Owner; reopening without a reason; posting in a closed year | FY — … |
| Changing the go-live start once set; setting it after numbers were issued; a yearly series without `{fy}`; a prefix with characters GST does not allow; a series whose longest number exceeds its limit | L05 / Numbering — … |
| Reusing, changing or deleting a document number | Numbering — … |
| Session limits outside 15–240 minutes or 4–24 hours | Session limits — … |
