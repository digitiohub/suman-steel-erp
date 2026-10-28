# Grades and products — design notes (step 2b2)

**Status:** Phase 2, step 2b2 · 28 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/014_products.sql`](../../db/schema/014_products.sql) (the tables themselves are in `001_masters.sql`) · tests in [`db/tests/014_products_test.sql`](../../db/tests/014_products_test.sql), `server/test/products.test.ts`, `server/test/importParity.test.ts`, `tools/e2e/products.spec.ts` · server code in `server/src/products/` and `server/src/routes/products.ts` · screens in `web/src/screens/Products.tsx` · demo data in `db/tests/fixtures/demo_products.sql`
**Rules:** P02–P14, G05 ([`Masters.md`](../blueprint/Masters.md)), CT12, RM02 ([`Operations.md`](../blueprint/Operations.md)), P05 (stored now, used when cutting in Phase 5)

## In plain words

- **Materials (P07)** give the density: tool, alloy, carbon and mild steel 7.85; stainless 7.90; aluminium 2.70; brass 8.50; copper 8.96. "Other" (Inconel, Monel, titanium …) has none: each product of it carries its own. An Owner may add a material; its density stays as it is once a grade uses it.
- **Grades (P03)** are one approved list. Only an Owner adds a grade (`grade.manage`, proposed — Q-2b2-1). A grade has a code, a material, a DIN number (1.2311), a description and a status. Its code never changes; it is deactivated with a reason, never deleted.
- **Spellings (P04).** Every way a grade is written is kept once, compared without spaces, dashes or capitals: EN-31 = EN 31 = EN31. The grade's own code is its first spelling; an Owner adds others (535A99, AISI 304 …). A spelling belongs to one grade only, so a second grade "EN-31" — or a product typed with any spelling of a grade that already has that size — is refused. Every search finds a grade by any spelling, its DIN number or its description.
- **Equivalent grades (P04, P05).** Anyone who adds products may propose two grades as equivalent — "by DIN" when both carry the same DIN number (the grade page suggests them), or as a chosen pair. An Owner approves or rejects it on the Approvals screen or the grade page, on exactly what was on screen (the reviewed version, 013); an Owner withdraws a wrong one with a reason. Only approved equivalents will be offered when cutting (`erp.grades_equivalent_to`, Phase 5).
- **Shapes (P06; owner, 25 Oct 2026).** Twelve shapes, each with its own size boxes (mm, 2 decimals) and formula. Bars and pipes are weighed per metre and bought in mill lengths; plates, blocks, rings and circles per piece.
- **Products (P02).** Grade + shape + size, with its own code (P-00001). The same product again — by any spelling of the grade, 50 or 50.00 — is refused, naming the product that exists.
- **Weight (P06–P08).** kg = volume mm³ × density g/cm³ ÷ 1,000,000, rounded to 3 decimals. Calculated only in the database, in exact decimals: π is a 36-digit numeric constant and every square is a product (`x * x`), because PostgreSQL's `pi()` and `^` work in floating point. The product form shows the weight while typing, with the working ("π/4 × 50² × 1000 × 7.85 ÷ 1,000,000 = 15.413 kg").
- **New products (P11)** need no approval; every new product puts an alert on the Owners' Alerts screen. **Every change** of a product (density, HSN, units, mill lengths, reorder level, Nesting, Tally link, deactivating) alerts the Owners too (role permissions: `product.edit`, "Owner gets alerts").
- **Inactive products (P12)** are deactivated with a reason and hidden from every picker (`/products/choices`); never deleted.
- **The Tally stock item (P14)** must carry the product's HSN and stock unit. Changing the HSN of a linked product is checked at the end of the save, so the HSN and a matching stock item can be changed together.

## The twelve shapes and the worked examples

All at 7.85 g/cm³ unless written; "1 m" = 1000 mm. Every number below is a test (`db/tests/014_products_test.sql`, and through the screen's preview in `server/test/products.test.ts`).

| Shape | Size boxes (mm) | Formula (mm³) | Worked example | kg |
|---|---|---|---|---|
| Round bar | D | π/4 × D² × L | EN31 Ø50 × 1 m: π/4 × 50² × 1000 × 7.85 ÷ 1,000,000 | **15.413** |
| Flat bar | W, T | W × T × L | P20 100 × 50 × 1 m: 100 × 50 × 1000 × 7.85 ÷ 1,000,000 | **39.250** |
| Hex bar | AF | 0.866 × AF² × L (kept exactly) | AF 20 × 1 m: 0.866 × 20² × 1000 × 7.85 ÷ 1,000,000 | **2.719** |
| Round bar, Inconel | D | π/4 × D² × L | Inconel 718 Ø40 × 1 m at 8.19: π/4 × 40² × 1000 × 8.19 ÷ 1,000,000 | **10.292** |
| Square bar | S | S² × L | 50 × 1 m: 50² × 1000 × 7.85 ÷ 1,000,000 | **19.625** |
| Plate | T (piece: W, L) | T × W × L | T 20, a piece of 1000 × 2000: 20 × 1000 × 2000 × 7.85 ÷ 1,000,000 | **314.000** |
| Block | W, T, L | W × T × L | 200 × 100 × 50: 200 × 100 × 50 × 7.85 ÷ 1,000,000 | **7.850** |
| Ring | OD, ID, H | π/4 × (OD² − ID²) × H | OD 200 × ID 100 × H 50: π/4 × (200² − 100²) × 50 × 7.85 ÷ 1,000,000 | **9.248** |
| Circle (disc) | D, T | π/4 × D² × T | Ø300 × 25: π/4 × 300² × 25 × 7.85 ÷ 1,000,000 | **13.872** |
| Round pipe | OD, t | π × (OD − t) × t × L | OD 60.3 × wall 3.91 × 1 m: π × (60.3 − 3.91) × 3.91 × 1000 × 7.85 ÷ 1,000,000 | **5.437** |
| Seamless tube | OD, t | π × (OD − t) × t × L | stainless OD 50 × wall 5 × 1 m at 7.90: π × 45 × 5 × 1000 × 7.90 ÷ 1,000,000 | **5.584** |
| Square pipe | S, t | (S² − (S − 2t)²) × L | 50 × wall 3 × 1 m: (50² − 44²) × 1000 × 7.85 ÷ 1,000,000 | **4.427** |
| Rectangle pipe | W, H, t | (W × H − (W − 2t) × (H − 2t)) × L | 80 × 40 × wall 4 × 1 m: (80 × 40 − 72 × 32) × 1000 × 7.85 ÷ 1,000,000 | **7.034** |

**Impossible sizes are refused in plain words** (one function, `erp.size_problem`, asked by the form, the import and the database): a size of 0; a box the shape does not have ("A round bar has no width W"); a ring whose ID is not smaller than its OD; a round pipe or tube whose wall is half the OD or more; a square pipe whose wall is half the side or more; a rectangle pipe whose wall is half the smaller side or more.

## What the database itself refuses

| The database refuses … | Rule |
|---|---|
| A grade added, changed or a spelling added or removed by anyone without `grade.manage` | P03 |
| A grade or alias spelled like another grade's spelling (`grade_code_uq`, `grade_alias_pkey`) | P03, P04 |
| Changing a grade's code; changing its material while products use it; removing its own code from its spellings | P03, P07 |
| A material's density changed while grades use it | P07 |
| An equivalence proposed by someone without `product.create`; decided without `grade.manage`; decided by the proposer (unless an Owner); approved, rejected or withdrawn without the reviewed version; changed after its decision; deleted | P04, 013 |
| A product added without `product.create` or changed without `product.edit`; its grade, shape or size changed | P02, P11 |
| A product of a deactivated grade; with an impossible size; with a provisional, inactive or SAC code; with Nesting on a shape that is not offered it; with a reorder level in mm on a piece shape, or in mm with decimals | P02, P06, G05, CT12, P13 |
| A product of an "Other" material without a density; a density equal to the material's (it is left empty) | P07 |
| A bar or pipe without a mill length (at the end of the save); a mill length on a plate, block, ring or circle; the same mill length twice | P09 |
| A Tally stock item with another HSN or unit, or a deactivated one; a linked product whose HSN or stock unit no longer matches its stock item | P14 |
| A product or grade deleted (except by the Owner's Undo of the import that brought it) | P12, C16 |
| Any change of a shape on screen except the minimum usable length, by `company.settings` | RM02 |

## Permissions

| Permission | Who | Used for |
|---|---|---|
| `product.view` | every role today | See materials, grades, shapes, products; the live weight (checked by the server on every read) |
| `grade.manage` — **new, proposed (Q-2b2-1)** | Owners | Add and change grades, add or remove spellings, add a material; approve, reject or withdraw equivalent grades; import grades (with `master.import`) |
| `product.create` | Owners, Accounts head, Accounts, Sales, Purchase | Add a product; propose two grades as equivalent; import products (with `master.import`) |
| `product.edit` | the same | Change a product (density, HSN, units, mill lengths, reorder level, Nesting, Tally link); deactivate or make active again |
| `company.settings` | Owners | The minimum usable length of each shape (RM02) |
| `master.import` | Owners, Accounts head | Import grades (also needs `grade.manage`) and products (also needs `product.create`) |

The server checks each one on every request; the database repeats them (`require_actor` in each guard trigger).

## A green Check never fails at Import

The two new imports use the same screen and steps as every import: read → Check (nothing saved) → Import the green rows in one transaction, only with the check token of that very file and choices; Undo by an Owner while nothing uses the records, on the version reviewed. Every unique rule, primary key a file can break, CHECK constraint and refusing trigger of the tables they write (`grade`, `grade_alias`, `product`, `product_mill_length`, `product_tally_item`) is listed in `PRODUCT_IMPORT_UNIQUE_RULES`, `PRODUCT_IMPORT_KEY_RULES`, `PRODUCT_IMPORT_CHECK_RULES` and `PRODUCT_IMPORT_TRIGGER_RULES` (`server/src/products/productImport.ts`); `importParity.test.ts` compares each list with the database and breaks each unique rule within a file and against the ERP.

- **Grades:** code, material (name or code), DIN number, other spellings ("535A99; SAE 52100"), description. A code already in the ERP is "already exists"; a code or spelling that belongs to another grade, or appears twice in the file, is a problem row naming the grade or the row.
- **Products:** grade (any spelling), shape (name or code), one column per size box (only the shape's own are filled; the template's *Shapes* sheet says which), density, HSN, units, mill lengths ("5500; 6000"), reorder level, Nesting, Tally stock item (by its Tally name). The size is checked by the database's own `erp.size_problem` for all rows in one query. A product already in the ERP (by any spelling of the grade) is "already exists"; the same product twice in the file is a problem row.
- **Undo:** an Owner undoes an import while nothing uses its records (a product on an imported grade, an equivalence, a spelling added by hand afterwards …); a product's mill lengths and Tally link go with it.

## Money and weights

Sizes, densities, reorder levels and mill lengths travel as text ("60.3", "8.19", "500.125"); a JSON number is refused. They are stored in `numeric` columns; the weight is calculated only in the database, in exact numeric arithmetic, and comes back as text ("15.413"). `exactMoney.test.ts` scans the server, screens and migrations from 014 on for `pi()` and `^` as well as the earlier floating-point patterns; `014_products_test.sql` checks the functions in the database itself.

## Questions for the owner

- **Q-2b2-1 — Who adds grades.** P03 says only the owner adds new grades, and no permission covered it. Proposed and built: a new permission `grade.manage`, ticked for the Owners only; it also covers materials, spellings and approving equivalent grades. You can tick it for the Accounts head later on *What each role may do*. Confirm?
- **Q-2b2-2 — What identifies a plate, block, ring and circle.** Proposed and built (easy to change: one row per shape in `erp.shape`):
  - **Plate = grade + thickness.** Each plate's width × length is recorded per piece when it is received (Phase 3). Example: "D2 Plate 20 thick" is one product; in stock it has plate 1 of 1250 × 2500 and plate 2 of 1000 × 2000, each with its own weight (314.000 kg for 1000 × 2000). *Alternative:* grade + thickness + width (if you buy plates in standard widths), length per piece.
  - **Block = grade + width × thickness × length.** As blueprint P10's example "P20 block 200 × 100 × 50, sold by the piece". *Alternative:* grade + width × thickness, the length per piece (if blocks are cut to length from a long block).
  - **Ring = grade + OD × ID × height**, and **circle = grade + diameter × thickness** (forged or cut to size, sold by the piece).
- **Q-2b2-3 — Nesting.** CT12 says nesting is for plates: squares, rectangles, circles and rings are *cut out of* a plate. Proposed and built: the Nesting tick is offered for **plates only** (the nest is made on the plate). *Alternative:* also offer it on circle and ring products. Which?
- **Q-2b2-4 — Reorder level.** In mm for bars and pipes (a whole number of mm); in kg for everything (3 decimals). A plate, block, ring or circle has no length to count in mm, so it has kg only. Agree?
- **Q-2b2-5 — Minimum usable length (RM02)** is stored now as one number per shape (100 mm for rounds, 150 mm for flats in the demo). RM02 says "for plates by size": for a plate, is one smallest side enough (for example 200 mm), or do you want a minimum width × length? It is used only in Phase 5 (cutting).
- **Q-2b2-6 — Equivalent grades.** Proposed and built: anyone who adds products (Sales, Purchase, Accounts …) may *propose* an equivalent; an Owner approves it. An Owner may also approve a proposal of their own. Agree?
