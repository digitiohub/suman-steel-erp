# Masters — database design, draft 2

**Status:** Draft for review · 3 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/001_masters.sql`](../../db/schema/001_masters.sql) · tests in [`db/tests/001_masters_test.sql`](../../db/tests/001_masters_test.sql)
**Rules it implements:** [`docs/blueprint/Masters.md`](../blueprint/Masters.md)

Nothing here is live yet. The design has been loaded into a test copy of PostgreSQL 16, and 104 automatic tests have passed. Each test is named after the rule it proves, for example "C06 — Same plant name again is refused".

---

## In plain words

The database keeps eight kinds of master record:

| What | Table(s) | Rules |
|---|---|---|
| Our company and its GSTIN | `company` | G01 |
| Customers, each with one or more **plants** | `customer`, `customer_site` | C01–C17 |
| Vendors: suppliers, job-work vendors, **transporters**, brokers | `vendor`, `vendor_bank_account` | V01–V12, T01–T04 |
| Addresses and contact people (for a plant or a vendor) | `address`, `contact` | C04, C12, C13 |
| Freight rate contracts | `freight_contract` | T05, T06 |
| Materials, grades, aliases, equivalents, shapes | `material`, `grade`, `grade_alias`, `grade_equivalent`, `shape` | P03–P07 — screens and import built in step 2b2: [`products.md`](products.md) |
| Products (grade + shape + size) and their mill lengths | `product`, `product_mill_length` | P01, P02, P06–P13 — twelve shapes since step 2b2: [`products.md`](products.md) |
| HSN/SAC codes, dated GST rates, charges, Tally ledgers and stock items | `hsn_code`, `hsn_rate`, `charge`, `tally_ledger`, `tally_stock_item`, `tax_ledger_map`, `customer_ledger`, `vendor_ledger`, `product_tally_item` | G04–G14, C14, P14 — screens and import built in step 2b1: [`tax_tally.md`](tax_tally.md) |

There are also two tables shared by all modules. `change_request` holds changes that need a second person's approval, such as credit terms (C11) or reactivating a customer (C07). `owner_alert` holds alerts to the Owner, such as a new product being created (P11).

## Two lines of defence

1. **The server checks first** and shows a clear message: "this GSTIN already belongs to Demo Dies Pvt Ltd". Anything that depends on *who* is logged in lives here, for example "only the Owner can set No limit" or "only the Owner adds grades".
2. **The database checks again.** If the server ever has a bug, or someone tries to bypass it, the database itself refuses bad data:

| The database itself refuses… | Rule |
|---|---|
| Changing a customer, vendor or product code, or reusing one | C01, V01, T02, P01 |
| Deleting a customer, plant, vendor, product, grade, HSN code, charge or contract | C15 |
| A GSTIN with a wrong check digit, or a state or PAN that disagrees with it | C05, V03 |
| A registered party without a GSTIN, or an "unregistered" one with a GSTIN | C04, V03 |
| A customer without a plant and a billing address | C04 |
| A second customer with the same GSTIN; a second plant with the same name | C06 |
| A vendor with the same GSTIN as another vendor (same PAN in another state is allowed and linked) | V04 |
| Advance customers with credit days; credit customers without credit days | C10 |
| "No limit" without the Owner's approval recorded, or with a limit as well | C09 |
| Blocking or deactivating without a reason; a hold without a reason | C07, C08, V09 |
| A bank account approved by the person who entered it | V08 |
| A credit-terms change approved by the person who asked for it | C11 |
| Overlapping GST rate periods for one HSN code | G04 |
| Overlapping freight contracts on the same route; editing a finalized contract | T06 |
| A freight contract with a vendor who is not a transporter | T05 |
| A duplicate product (same grade + shape + size, including "EN-31" = "EN31") | P02, P03 |
| A product made of an "other" material without its density | P07 |
| Linking a product to a Tally stock item with a different HSN or unit | P14 |
| Changing a charge after the CA has confirmed it | G08 |

## Calculations kept in one place

| Calculation | Function | Checked by tests |
|---|---|---|
| Weight = cross-section × length × density, rounded to 3 decimals | `calc_weight_kg(product, length_mm, pieces)` | EN31 Ø50 × 1 m = 15.413 kg; P20 100×50 × 1 m = 39.250 kg; hex A/F 20 × 1 m = 2.719 kg; Inconel Ø40 at 8.19 = 10.292 kg |
| Density: the product's own, else the material's default | `product_density(product)` | as above |
| GST rate on a date, only from a verified code (otherwise "unresolved") | `gst_rate_on(hsn, date)` | 18% on 3 Oct 2026; provisional code → no rate |
| Round-off to the nearest rupee, 50 paise and above up | `round_off(amount)` | ₹100.49 → −0.49; ₹100.50 → +0.50 |
| GSTIN check digit | `gstin_is_valid(gstin)` | our own GSTIN passes; one changed character fails |

## Design choices to confirm

Each choice below has a recommendation. The owner decides the business questions; the reviewer checks the technical ones.

**Q1 — One set of masters for all companies.** Since v4_459, every purchase order belongs to a company. This design keeps **one** customer, vendor and product list shared by all companies, and gives each company its own Tally ledgers and stock items. *Owner, 3 Oct 2026: "Mostly 1 company."* **Decided:** build for one company now (Suman Steels India LLP). The company table stays, so a second company can be added later without redesign, at no extra cost today.

**Q2 — Transporters are vendors.** A transporter is a vendor with the "transporter" role, because transporter bills become payables in Vendor Payments (T04). There is still one transporter list on screen (T01). *Reviewer: agree?*

**Q3 — Same PAN for vendors in two states.** Rule V04 refuses the same PAN twice. That means a mill with GSTINs in Maharashtra and Gujarat cannot be entered twice, although customers can (C06). *Owner, 3 Oct 2026: chose A.* **Decided:** the same GSTIN is refused; the same PAN with a different GSTIN is allowed and linked, like customers. An unregistered vendor's PAN stays unique.

**Q4 — Credit terms belong to the plant.** Because C06 gives each plant its own credit limit, credit days and limit sit on the plant. A customer with one plant is unaffected. *Follows C06 (confirmed).*

**Q2, update 25 Oct 2026:** vendor types are now an editable list; "transporter" is the list's Transporter type (`system_key`), see [`parties.md`](parties.md).

**Q5 — Stock unit for Tally.** P14 says the Tally stock item's unit must match "the product's unit". A product has a buying unit and a selling unit (P10), which can differ. So a third field, **stock unit**, holds the unit Tally uses (usually kg), and the check uses that. *Reviewer: agree?*

## Rules that were awaiting re-confirmation (all now confirmed)

All nine (C06, C07, T04, P01, P07, P09, P10, G11, V11) were re-confirmed by 6 Oct 2026, and the `[PENDING …]` marks are removed from the SQL. Later decisions applied: weights to 3 decimals (P08); bar numbers in the owner’s own format, 61005001 and remnant 61005001-A, built with stock in Phase 3 (P01).

## Left for later phases, on purpose

- **Phase 1:** logins, two-step verification and roles (`app_user` is only a placeholder); the tamper-proof audit trail; financial years and document numbering; sending the Owner's alerts by WhatsApp or email; encryption and backups.
- ~~**Phase 2:** the import screen (C16, V12) uses these same checks.~~ **Done in step 2a** with the customer, vendor and transporter screens: see [`parties.md`](parties.md). The owner runs the import of real data.
- **Phase 3:** bar numbers (P-00123/0007), heats, remnants. Bar numbers follow the owner’s format (P01).

## How to run the tests

The database needs PostgreSQL 16. Run:

```bash
db/tests/run.sh
```

The script creates a throwaway database, loads every file in `db/schema/`, runs every `*_test.sql`, prints PASS or FAIL per rule, and deletes the database. It uses invented demo data only. Never point it at a live database.
