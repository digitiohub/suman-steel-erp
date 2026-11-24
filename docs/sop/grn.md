# Goods receipt (GRN)

**Who:** Stores (Purchase may also record one). **When:** a vendor's lorry is unloaded. The routine at the unloading bay is in [Stores: receiving at the unloading bay](stores_receiving.md).

## Open the GRN

1. Open **Goods receipts** and press **Receive goods**.
2. Choose the vendor, then type the challan number and date from the vendor's challan.
3. Press **Receive this** on each order line that arrived. Draft orders are listed too.
4. For each line type the vendor's weight from the challan and the weight weighed here (or choose "weighed piece by piece").
5. Press **Open the GRN — then add the bars**. The GRN is open (a draft); nothing is in stock yet.

## Add the bars, one by one

6. On each line, type the **measured length** (and width for a plate), choose the **rack** and press **Add bar**.
7. The bar's number appears large, for example **261113001**. Write it on the bar end with the paint marker.
8. If the bar is not the ordered size (Ø51 instead of Ø50), tick "The actual size differs" and type the actual size. The product stays the ordered one.
9. A wrong bar is removed with **Remove** and a reason. Its number stays on record as void and is never given again.

![Adding a bar: its number is shown large](img/grn-1-add-bar.png)

## Check the weights and post

10. The **Weight check** shows three weights side by side — vendor, calculated from the bars, weighed here — and two differences: check A (against the vendor) and check B (against the calculated weight).
11. Press **Post**. The bars go into stock and the order shows what is received.

![The weight check: three weights and two differences](img/grn-2-weight-check.png)

## What the colours mean

- **Green — Within tolerance:** it posts normally.
- **Yellow — Above the tolerance:** Stores, an Owner or the Accounts head posts it with a **reason** and the **weighbridge photo**. The stock can be used at once. The Owner gets an alert and later marks the line **Accepted** or **Claim from vendor** (claims are listed for the purchase bill).
- **Red — Above the upper limit:** posting sends it to an Owner. It is not in stock until the Owner approves it with the photo.
- **More than ordered:** Purchase or an Owner accepts small extras; above the first limit only an Owner.
- **Rate pending:** received against a draft order without a rate; the value fills in when Purchase confirms the order.

![Posted with a difference: the Owner decides Accepted or Claim from vendor](img/grn-3-claim.png)

An approval counts only for what was approved: if another receipt makes the extra larger, the GRN waits again for the right person.

## A wrong GRN (reversal)

A posted GRN never changes. If it is wrong (wrong vendor, wrong order, entered twice):

1. Stores, Purchase or the Accounts head opens the GRN and presses **Ask to reverse**, with what is wrong. The Owners are told.
2. An Owner opens it: the yellow panel says whether anything stops it — a bar already sent back, sold or cut, or an order line whose balance was closed.
3. The Owner presses **Reverse the GRN** (or **Refuse the reversal**, with a reason). The reversal gets its own number, **GRR/26-27/0001**; the bars leave stock and the order shows the quantities as before.
4. The GRN stays on record as **Reversed**. Enter the goods again on a new GRN — the same challan number is allowed again.

After posting, each bar is checked on the [Quality check](quality_check.md) page; the **Now** column of the bars shows where each one is.
