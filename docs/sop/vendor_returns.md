# Return challan to the vendor

**Who:** Stores, with Purchase (anyone who records GRNs). **When:** rejected bars are loaded back for the vendor.

1. Mark the faulty bars **Rejected** first, bar by bar, on the [Quality check](quality_check.md) page.
2. Open **Return challans** and press **New return challan**.
3. Choose the **vendor**: only that vendor's rejected bars are listed, with the reason each was rejected.
4. Tick the bars that are loaded.
5. Type the **vehicle number**, and the **LR number** and **e-way bill number** (12 digits) when there are any.
6. Choose **what the vendor does**: **Replaces the bars** (they come on a fresh GRN against the same order) or **Debit note** (raised with the purchase bill).
7. Press **Make the return challan**. It gets its own number, **RC/26-27/0001**, and the bars leave stock.
8. Press **Print** for the driver's copy. The challan has the vendor, the vehicle and the bars — no customer details.

![A return challan: the vendor, the vehicle and the rejected bar](img/returns-1-challan.png)

## What the list shows

- **Replaces** (blue) — the vendor sends new bars; receive them on a fresh GRN against the same order.
- **Debit note** (yellow) — the bars are listed under **Debit note pending**, below the challans, until the purchase bill step raises the debit note.
- A challan is never changed or deleted. A bar goes back only once.
