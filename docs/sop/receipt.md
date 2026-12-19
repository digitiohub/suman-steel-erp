# Receipt

**Who:** Accounts. **When:** money comes in from a customer.

1. Open **Receipts** and press **Enter a receipt**.
2. Choose the **customer**, the **date** and type the **amount**. If the customer deducted TDS, type it too.
3. Choose the **mode**. A cheque needs its **cheque number**; a bank transfer its **UTR**.
4. For an advance against an order, choose the **order**: it stays on account and lets the order’s challan go.
5. Otherwise the receipt is applied to the invoice that matches the amount exactly, else to the oldest due first. To choose yourself, tick **I will choose the invoices myself** and type the amounts.
6. Press **Save the receipt**. It gets its number **RCT/26-27/0001**.
7. Money left over stays **on account**; press **Apply what is on account** when a new invoice is posted.
8. To take money off an invoice, press **Take back** with the reason.
9. If a cheque bounces, press **Cheque bounced** with the bank’s reason.

![A receipt applied to an invoice](img/receipt-1-view.png)

## What the colours and warnings mean

- The same UTR or cheque is never entered twice, for any customer.
- Cash of ₹2 lakh or more from one customer in a day is refused.
- A bounced cheque comes off its invoices, puts the customer on **credit hold** and alerts the Owner.
