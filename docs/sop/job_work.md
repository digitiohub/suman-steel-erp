# Job work

**Who:** Purchase makes the job-work order and sends the pieces; Stores receives them back. **When:** a confirmed order has a line ticked for machining or grinding.

1. Open **Job work** under **Inventory**. **Jobs to order** lists the confirmed order lines ticked for machining or grinding.
2. Press **Order it** beside a line, choose the **vendor**, check the **agreed rate** and the **back by** date, and press **Make the job-work order**.
3. On the order press **Send to the vendor**: it gets its number **JWO/26-27/0001**.
4. Under **Send pieces on a job-work challan**, tick the pieces (pieces cut for that line come first), type the **vehicle** and press **Make the job-work challan**. It gets its number **JW/1** and the pieces move to **At vendor**.
5. Press **PDF** beside the challan to print it; it shows the material value.
6. When pieces come back, type the **kg back** and press **Received**: the piece returns to Main stock at that weight, and the job cost is added to its cost.
7. A piece that is not right: press **Rejected** with the reason; it stays at the vendor for rework.
8. When every piece is back, the order shows **All back**.
9. The vendor's bill: Accounts enters it in **Purchase bills** as an **expense** bill with the machining SAC, then ticks the jobs it is for under **Job work on this bill** and presses **Save the jobs ticked**. If the bill is not what the jobs come to at the agreed rate, it shows **Different** and the Owner is told when it is posted. TDS 194C is taken when the vendor is paid.

![A job-work order with its pieces sent and received](img/job-work-1.png)

## What the colours and warnings mean

- **At the vendor** lists every piece out with its days; a yellow mark at 300 days is the GST one-year rule — bring it back.
- A piece at the vendor cannot be cut, sold or sent again.
- The customer's invoice carries the machining charge of the same order line once its process has a charge in **Settings › Sales**.
