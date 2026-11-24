# Instructions for Claude working in this repository

This repository holds the production ERP for **SUMAN STEELS INDIA LLP**, a stockist of tool, alloy and die steel in Mumbai (GSTIN 27AEEFS9782F1ZH). It is being rebuilt from a working prototype.

- **Owner:** Naitull Shah. He is not technical. Explain everything to him in plain business language.
- **Builder:** Claude.
- **Reviewer:** an independent developer checks each phase.

## Read first

1. `docs/plan/Production_Rebuild_Plan.md` — the plan of record: phases, technology, security, safeguards.
2. `docs/blueprint/` — the agreed business rules, numbered (C01, V04, P07, R03 …). **These are the specification.**
3. `docs/data-model/` — the database design and the open questions.

## Ground rules

- **No new features before go-live.** Prototype v4_460 plus the owner's corrections in `docs/blueprint/` define the scope. If something is not in the blueprint, add it to the open questions; don't build it.
- **The blueprint wins over the prototype.** The prototype (`blueprint/prototype/`) shows how screens and workflows look and behave. Never copy its code or architecture: it is a single browser file using localStorage, with permission checks done in the browser.
- **A line marked "awaiting re-confirmation"** may still change. Build it so that it is easy to change, and mark it `[PENDING <ref>]`.
- **Every rule gets a test named after the rule**, for example `C06 — Same plant name again is refused`. A phase is done only when its tests pass.
- **Permissions are enforced on the server** for every request, never by hiding buttons. The database repeats the checks it can (constraints, triggers) as a second line of defence.
- **Masters and posted documents are never deleted.** They are deactivated or reversed, with a reason.
- **Money and weights are exact decimals, never floating point.** Read every amount as decimal text and count its decimals on the text: 2 for rupees, 3 for kilograms. Amounts must reach the server as text; a JSON number for money or weight is refused, because it was rounded before the server saw it. Store it in PostgreSQL `numeric`, and calculate in the database, in whole paise or grams (BigInt), or with a decimal library. Never use a JavaScript `number`, `parseFloat`, `toFixed`, `× 100` / `× 1000` tricks or `::float` casts for money or weight. Use `server/src/decimal.ts` and `web/src/masters/decimal.ts`; `server/test/exactMoney.test.ts` scans the code for this.
- **A green import Check never fails at Import.** Check tests every unique rule and every CHECK constraint of the tables the import writes, both against the ERP and against earlier rows of the same file, with a plain reason ("Same PAN as row 7"). Import re-runs the same check and saves only its green rows. A new unique index, CHECK constraint or refusing trigger on those tables must be added to `IMPORT_UNIQUE_RULES`, `IMPORT_CHECK_RULES` or `IMPORT_TRIGGER_RULES` in `server/src/parties/importer.ts` (customers, vendors), to the `TAX_IMPORT_*` lists in `server/src/tax/taxImport.ts` (HSN codes, charges, Tally ledgers, stock items), to the `PRODUCT_IMPORT_*` lists in `server/src/products/productImport.ts` (grades, products), or to the `OPENING_IMPORT_*` lists in `server/src/stock/openingImport.ts` (opening stock), with a test; `server/test/importParity.test.ts` fails until it is.
- **A merged migration is never edited** (owner, 17 Nov 2026). Once a file in `db/schema/` is on `main`, it stays byte for byte the same: a server that applied it refuses a changed file. Any change — even a fix to a function it created — goes in a new migration (`CREATE OR REPLACE …`). `tools/check-merged-migrations.sh` fails CI ("Merged migrations are never edited") if a merged file changes or disappears, and every upgrade test builds the previous version from `main`'s committed files read from git (`db/src/previousVersion.ts`), with their recorded checksums.
- **Every migration that changes how existing data is read comes with an upgrade test.** A new lookup table, unique rule, CHECK constraint, changed column or backfill is tested from the previous version with realistic demo data: a database built up to the migration before it, filled the way the previous version wrote it (`db/tests/upgrade/NNN_before.sql`), then upgraded. `db/tests/upgrade/NNN_after_test.sql` and `server/test/upgrade/` show that the old data is still found, used and imported. Old data the new rules would refuse stops the migration with a plain list of every such row and changes nothing; it is never silently dropped, moved or guessed. `npm run test:upgrade` runs them all, and so does the CI step "Upgrade tests (previous version → this one)".

## Data and secrets

- Use **demo data only** — invented names. Valid-looking GSTINs are generated with a correct check digit.
- Real customer, vendor or financial data never goes into this repository or into Claude. The owner loads real data himself through the import screen.
- **Never commit** passwords, keys, tokens, `.env` files, database dumps or backups. Secrets live in the hosting provider's secret store. If a secret is ever committed, tell the owner at once: it must be changed, not just deleted from the code.
- Never create accounts or enter passwords or payment details on the owner's behalf. The owner does that himself.

## How work flows

- Work on a branch. Open a pull request with a **plain-language summary for the owner**: what changed, which rules it covers, what he should test. Never push straight to `main`.
- Keep `main` working: the schema loads and all tests pass.
- When a phase checkpoint is ready, say in plain words what the owner should try and what result to expect.
- **Recordings are for the owner to watch at his own pace.** In every recorded browser flow, start each step with `step(page, 'Sales asks to make the customer active again')` (plain English, one action and its result). `npm run e2e:record` then pauses 2.5 s after each step and 4 s on the result, shows the caption bar, types visibly, highlights each button before the click, and writes for each flow a GIF under 8 MB, an MP4 and a numbered picture strip (`<flow>-steps.png`). A recorded flow without steps fails. See `tools/e2e/support.ts`.
- **Every new screen ships with its how-to page** (owner, 13 Nov 2026): one simple page in `docs/sop/` (who, when, 5–10 numbered steps, what the colours and warnings mean, 2–4 pictures from the recordings, plain English) and a **How to** button on the screen that opens the same text (`web/src/howto/HowTo.tsx`, one source). `web/test/howto.test.ts` checks that every guide and picture exists.
- **The DEMO preview** (`.devcontainer/`, `docs/ops/demo_preview.md`) lets the owner try a branch in GitHub Codespaces. DEMO data only; it must keep starting with the CI check "DEMO preview starts".

## Technology

| Part | Choice |
|---|---|
| Database | PostgreSQL 16 |
| Server | Node.js + TypeScript |
| Screens | React + TypeScript |
| Hosting | Managed cloud, India region |

TallyPrime remains the books of account. This system feeds Tally; it does not replace it.

## Commands

```bash
db/tests/run.sh       # fresh throwaway database → load db/schema/*.sql → run db/tests/*_test.sql
npm run test:upgrade  # each migration from the previous version with demo data (db/tests/upgrade/, server/test/upgrade/)
```
