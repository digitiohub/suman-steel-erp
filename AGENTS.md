# AGENTS.md — for AI agents working in this repository

`CLAUDE.md` holds the ground rules for anyone building here: read it first. This file adds what the AI reviewer must check on every pull request.

## Review guidelines

**The specification is `docs/blueprint/`.** Rule references in code, tests and pull requests (C06, L05, P08, RP04 …) must match it: the same reference, the same meaning. A reference that points at the wrong rule, or a rule that is implemented differently from the blueprint, is a finding.

### P1 — serious: the pull request must not be merged until fixed

- A permission check done only in the screens (`web/`) and not on the server (`server/`).
- A read or export route (list, detail, Excel or PDF export, picker, history) that does not require its view permission from `docs/security/role_permissions.md` on the server — `customer.view`, `vendor.view`, `product.view`, `user.view`, `activity.log.view`, `master.import` … — but only "signed in". "Everyone signed in" is allowed only where that file records the owner's decision (the editable lists, states and countries, and the tax and Tally masters). Every GET route is listed with its permission in `server/test/readPermissions.test.ts`, which fails for a new route until it is added there, with a test that a role without the permission gets 403 on its list, detail and export (owner, 28 Oct 2026).
- SQL built by joining strings. Every value goes in as a parameter.
- Any secret, password, key, token or real customer, vendor or financial data in the code, tests, configuration or history.
- A master record or a posted document that can be deleted. They are deactivated or reversed, with a reason.
- A rule changed without a test named after the rule (for example `C06 — Same plant name again is refused`).
- Weights not kept to 3 decimals (P08).
- Stock that can go below zero (RP04).
- Money or weights validated, stored or calculated with floating-point numbers: a JavaScript `number` used for rupees or kilograms, `parseFloat`, `toFixed`, `× 100` / `× 1000` to check decimals, a `::float` cast, a `real` / `double precision` column, or an API that accepts money or weight as a JSON number (it must be text). Money and weights are exact decimals: decimal text with its decimals counted on the text (2 for rupees, 3 for kg), PostgreSQL `numeric`, whole paise or grams. This is permanent (owner, 24 Oct 2026).
- An approval that does not carry the version that was reviewed. Every approval or confirmation (approve, reject, confirm, verify, finalize, reopen, withdraw, undo) must send the `version` the screen was given with the record, and the server must check it in the database before deciding (`requireReviewed()` in `server/src/review.ts`, `erp.require_reviewed()` in `db/schema/013_reviewed_version.sql`). A record changed after it was opened is refused: "This was changed after you opened it — please review again." A new kind of approval adds its kind to `erp.review_version()` and to `erp.review_guard()`, and a test that changes the record after loading it and shows the approval refused (owner, 26 Oct 2026).
- A migration that changes how existing data is read or checked (a new lookup table, a new unique rule, a new CHECK constraint, a changed column, a backfill) without an upgrade test from the previous version with realistic demo data. The test builds a database at the version before the migration (`migrate(…, { before: 'NNN' })`, or `db/tests/upgrade/NNN_before.sql`), puts in demo data the way the previous version wrote it, applies the new migrations, and shows that the old data is still found, used and imported the same way (`db/tests/upgrade/NNN_after_test.sql`, `server/test/upgrade/`). Old data the new rules would refuse must stop the migration with a plain list of every such row, changing nothing — never silently dropped, moved to another record or guessed. CI runs all upgrade tests in the step "Upgrade tests (previous version → this one)" (owner, 28 Oct 2026).
- A merged migration edited. A file in `db/schema/` that is on `main` never changes (same SHA-256): a server that applied it refuses the upgrade. The change goes in a new migration with `CREATE OR REPLACE`. CI checks this (`tools/check-merged-migrations.sh`), and upgrade tests build the previous version from `main`'s committed files (git), never from the working tree (owner, 17 Nov 2026).
- An import Check that can show a row ready which Import then refuses: every unique rule and CHECK constraint of the tables the import writes must be checked against the ERP and against earlier rows of the same file, listed in `IMPORT_UNIQUE_RULES` / `IMPORT_CHECK_RULES`, and tested.

### P2 — must be fixed, but does not block on its own

- Missing tests.
- Error messages a user would not understand.

### What the AI reviewer does and does not do

- It reviews and comments. It never pushes changes, never approves on the owner's behalf and never merges.
- The owner merges once the automatic checks are green and every review comment has been answered.
