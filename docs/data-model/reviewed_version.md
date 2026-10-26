# Every approval confirms what the approver saw — design notes

**Status:** Phase 2, step 2b1 · 26 October 2026 (review, Codex P1; owner's instruction) · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/013_reviewed_version.sql`](../../db/schema/013_reviewed_version.sql) · [`server/src/review.ts`](../../server/src/review.ts) · tests in [`db/tests/013_reviewed_version_test.sql`](../../db/tests/013_reviewed_version_test.sql) and `server/test/reviewedVersion.test.ts`

## The problem

An approver opens a record, looks at it and presses Approve. If someone changed the record in between (picked another Tally ledger, attached another cheque copy, changed the plant's credit terms …), the old code approved the *new* state, which nobody had looked at.

## The rule

Every approval or confirmation carries the version of the record that was on the screen. If the record changed since, it is refused: **"This was changed after you opened it — please review again."** The screen then offers **Show the latest**, to review it again.

| Approval | What the version covers | Rule |
|---|---|---|
| GST ledger Confirm | the ledger picked (also sent as `ledgerId`) and the mapping's version | G12 |
| Bank account Approve / Reject | the account and its copies of the cheque or bank letter | V08 |
| Credit terms, customer made active again: Approve / Reject | the request and the plant or customer it changes | C07, C11 |
| Vendor made active again: Approve / Reject | the request and the vendor | V06 |
| "Confirmed by the CA", Reopen | the charge | G08 |
| HSN Verify, rate line Approve or Withdraw | the code and all its rate lines | G04, G05 |
| Freight contract Finalize, Reopen | the contract | T05, T06 |
| Undo an import | the batch and every record Undo would remove; all of them are locked first (`erp.lock_import_batch`), so an edit in progress is waited for and then seen | C16 |

## How it works

1. Each of these records has a `row_version` that goes up by one on every change (trigger `zz_<table>_row_version`). The History never shows it.
2. `erp.review_version(kind, id)` gives the version of what the approver sees. The lists and screens return it as `version`.
3. The screen sends it back. Inside the approval's transaction, after locking the record, the server calls `requireReviewed()`, which runs `erp.require_reviewed(kind, id, version)`. That function refuses an old or missing version, and notes that this record was reviewed.
4. The order is always: **lock, then check the version, then change.** Each approval locks its record first (a request also locks the customer, plant or vendor it changes; Undo locks the batch and then every one of its records, table by table and by id, with `erp.lock_import_batch`). A change saved at that moment is therefore waited for and then seen, so an approval and a change never both go through on different versions. Undo's refusal says "This import was changed after you opened it — please review again."
5. Second line of defence: `erp.review_guard()` (trigger `zz_<table>_review_guard`) refuses the approval itself unless `require_reviewed` was called for that record in the same transaction. As with `require_actor`, it applies whenever someone is acting.

A new kind of approval adds its kind to `erp.review_version()` and to `erp.review_guard()`, and gets a test that changes the record after loading it and shows the approval refused (`AGENTS.md`, P1).

## Not covered on purpose

- **Owner's own direct changes** (an Owner's credit-terms change or reactivation that applies at once; an Owner or the Accounts head marking "replaced by" or correcting a GSTIN). These are edits by the person deciding, not approvals of someone else's entry.
- **Company settings**: an Owner's own edit, not an approval.
