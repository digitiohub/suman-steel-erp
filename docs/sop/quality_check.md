# Quality check

**Who:** Stores, or an Owner. **When:** after a GRN is posted, before the bars are sold or cut — and whenever a bar is found faulty later.

Every bar is checked by **its own number**, the number painted on its end — never by its place in a list, so the result is always on the right bar.

1. Open **Quality check**. The list shows the bars waiting for QC (filter **QC: QC waiting**).
2. Type the number painted on the bar end, for example **261117004**, in **Bar number** and press **Open the bar**. The bar's own page opens. (Its old marking works too.)
3. Look at the bar, then press one button:
   - **Accepted** — the bar is fine and stays in Main stock.
   - **QC hold** — something to check (a crack, a size). Type the reason. The bar moves to **QC hold**.
   - **Rejected** — the bar goes back to the vendor. Type what is wrong. The bar moves to **Rejected — return to vendor**.
   - **Sample** — kept as a sample (a customer trial, a test piece). Type what it is for. The bar moves to **Samples**.
4. The page shows the result at once, and the **QC record** keeps who decided what, when and why.
5. A bar on hold that turns out fine: open it and press **Release to Main stock**, with the reason. A sample that goes back to stock, or a bar rejected by mistake, is released the same way.
6. When Stores releases a bar, the Owners get an alert with the bar number, product, reason and who released it.
7. Rejected bars go back to the vendor on a return challan: see [Return challan to the vendor](vendor_returns.md).

![Stores opens a bar by the number painted on its end](img/qc-1-find-bar.png)

![On QC hold: the bar cannot be sold, cut, transferred or put on a challan](img/qc-2-on-hold.png)

## What the colours and words mean

- **QC waiting** / **QC not done yet** (yellow) — received on a GRN, not checked yet. It is in Main stock and can be used, but every screen that shows or picks it (stock, MTC, Quality check) carries the warning **QC not done yet** until it is marked.
- **Accepted** (green) — checked and fine, or released with a reason.
- **On QC hold** (red) and **Sample** (blue) — not sellable: they cannot be sold, cut, transferred or put on a challan until released.
- **Rejected — to return** (grey) — not sellable; it waits for the return challan.
- **The order counts arrived − rejected.** Four bars arrive and one is rejected: the order shows 3 received, so the vendor's replacement can come on a fresh GRN. A bar on hold still counts as received.
- **"This was changed after you opened it"** — someone marked the bar meanwhile. Press **Show the latest** and decide again.

![The Owner's alert when Stores releases a bar](img/qc-3-owner-alert.png)
