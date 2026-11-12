# Stock: racks, goods receipt (GRN), stock pieces and opening stock — Phase 3b1

Migration `db/schema/020_grn_stock.sql`. Rules: `docs/blueprint/Purchase.md` N01–N11, Q01–Q06, Q11, O09, O14; Masters P01, P09, P13; RP04.

## In plain words

- **Racks (Q11).** A list kept by Stores (and Owners, Accounts head): code such as `W-A/R12/C3`, name, warehouse/area. Never deleted, only deactivated with a reason. Every piece's rack is chosen from this list; nothing is filled in by itself.
- **Locations.** Main stock, QC hold, Samples, Rejected — return to vendor. Only Main stock is ever sold.
- **GRN (N01).** One vendor, its challan number and date. Lines come from that vendor's open order lines (draft orders too). Each line has three weights (Q03): the vendor's, the calculated one (from the shape) and the actual one weighed here. The actual weight is split over the pieces by length/size, or each piece is weighed (Q04).
- **Pieces (Q01).** At posting each piece gets a permanent number: product code + running number (`P-00123/0007`) [PENDING P01: Masters P01 records a date-based format as an earlier choice]. Small sizes may be a **bundle**: one number, a count of pieces. A bar's length starts at the order's (or product's first) mill length and is **Nominal**; it is **Measured** once someone types or confirms it (Q06). Label printing comes later (Q02).
- **Posting** takes `GRN/26-27/0001` (gap-free), writes the pieces and one stock movement each, adds the received quantity to the order line and sets the order to Partially received / Received (O09). A posted GRN never changes (corrections come with 3b2).
- **Weight tolerance (Q05).** Set by the Owner in Purchase settings (2% to start). Outside it the GRN waits until a **different person** with *purchase.weight.approve* approves it, with the weighbridge photo (PDF/JPG/PNG ≤ 5 MB, type checked by content, kept in the database; every opening is logged).
- **More than ordered (O14, N05).** Up to the first limit Purchase or an Owner accepts; above it only an Owner; above the second limit nobody. Same for kg and pieces. Less than ordered: the line stays open for the balance [PENDING owner question].
- **Value (N09).** At the order's rate on its basis; a different rate needs a reason and is flagged. No accounting entry.
- **Draft orders (N04).** If every line has a rate, posting confirms the order ("Confirmed by GRN/… — name, date") with the usual checks and the O04 approval rule. Otherwise the pieces enter stock with value **Rate pending**; when Purchase enters the rates and confirms, the value fills in by itself (also after a revision while a GRN waits).
- **Without an order (N03).** Posted only after an Owner approves it in the ERP, on the version he reviewed.
- **Stock register (RP04).** Every movement is a permanent row; balances (`erp.stock_balance`) come only from the movements, and no piece goes below zero.
- **Opening stock (N11).** Entered on a screen or imported from Excel with the same checks (Check = Import; `OPENING_IMPORT_*` lists in `server/src/stock/openingImport.ts`). Rate above 0 (₹ per kg); heat number and MTC optional, listed as missing. It counts only after an Owner approves the batch he reviewed; then each row gets its piece number. The same file is not imported twice while its batch is waiting or approved.

## Tables

`rack`, `grn`, `grn_line`, `grn_piece`, `grn_document`, `opening_stock_batch`, `opening_stock_line`, `stock_piece_counter`, `stock_piece`, `stock_movement`; view `stock_balance`; `purchase_settings.weight_tolerance_pct`.

## What the database itself refuses (second line of defence)

Racks without `stock.rack.manage`; a GRN not starting as a draft; changes to a posted or cancelled GRN or its lines; posting outside the posting step; a weight approval by the maker/poster, without the permission or without the photo; an over-receipt accepted by the wrong person; approvals without the reviewed version; the same vendor + challan in one financial year; stock pieces and movements written by anything but posting or the Owner's approval; any change or deletion of a movement or piece; stock below zero; opening rows of the wrong size, rate 0 or a deactivated rack.

## Permissions (added, see role_permissions.md)

`purchase.weight.approve` (Owners, Accounts head), `stock.opening.approve` (Owners), `stock.rack.manage` (Owners, Accounts head, Stores & dispatch) — all three [PENDING owner].

## Questions for the owner

1. Less than ordered arrives: keep the balance open (as built), or allow closing the line with a reason?
2. The weighing scale: make, model, and how it connects (USB/serial/network). The actual-weight box is one shared component, ready to take its reading.
3. Piece numbers: `P-00123/0007` (your 15 Nov instruction) or the date-based format recorded in Masters P01?
4. Weight tolerance: 2% to start, measured against the vendor's weight (or the calculated weight when the challan has none) — right?
5. Who holds the three new permissions (above)?
