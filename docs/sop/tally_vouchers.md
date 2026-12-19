# Tally voucher queue

**Who:** Accounts, Purchase or an Owner. **When:** after posting bills, and whenever Tally has refused something.

1. Open **Tally voucher queue** under **Finance**. Each posted purchase bill and debit note appears here by itself, in the same step as its posting.
2. A voucher starts **Waiting for the connector**. The connector on the office computer picks it up within a few minutes.
3. **With the connector** means it has been handed over and Tally has not answered yet.
4. **In Tally** (green) means Tally took it. It shows whether that was the TEST copy or the Live company, and when.
5. **Tally refused it** (yellow) shows Tally's reason in plain words, or what is still to be mapped (for example *Link the vendor to its Tally ledger*).
6. Fix the cause, then press **Send again** on that voucher.
7. A voucher **Needs a look** when it has been with the connector for over 10 minutes. Open Tally and look: press **It is in Tally** or **It is not in Tally** and say what you saw.
8. Use the filter to see only what needs you, or search by voucher number or vendor.

![The voucher queue: one in Tally, one refused with its reason](img/tally-vouchers-1-queue.png)

Posted sales invoices and credit notes, receipts, write-offs, paid vendor payments and transporter bills join the queue the same way.

Each voucher carries the customer’s or vendor’s GSTIN, the place of supply, the HSN and GST rate, the kg for Tally’s HSN stock item, and the bills it settles.

## What the colours and warnings mean

- A voucher is **never sent twice**. If a receipt or payment Tally already has is matched to other bills or moved to another customer, it goes again as a **change to the same voucher**.
- A cancelled invoice, receipt or transporter bill is **cancelled in Tally** too. A bounced cheque goes as a journal.
- **Link … to its Tally stock item**: open the product and choose the HSN stock item, then press **Send again**.
- A voucher that does not balance to the paisa is never made.
- Nothing here is deleted. A posted bill is corrected in the ERP by a debit note, and that goes to Tally as its own voucher.
- An invoice number or date corrected after posting is **not** changed in Tally by itself: correct it in Tally too.
