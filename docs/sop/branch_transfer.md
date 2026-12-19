# Branches and branch transfers

**Who:** Sales, Purchase or Accounts sends the bars; Stores takes them in at the other branch. The **Owner** keeps the list of branches. **When:** stock moves from one of our godowns to another.

1. The Owner adds the godown once under **Branches**: its name, address and GSTIN. Then give it its racks under **Racks**.
2. Open **Branch transfers** under **Logistics** and press **Send bars to a branch**.
3. Choose the **sending branch** and the **receiving branch**, and type the vehicle and e-way bill number if you have them.
4. Tick the bars. Only free bars are offered. Press **Save the draft — the bars are kept**: nobody else can sell or cut them now.
5. Press **Send the bars**. The transfer gets its number (**BT/0001**) and the bars show as **On the way**. Print the challan for the driver with **Print (PDF)**.
6. At the other branch, Stores opens the transfer, chooses the **rack** for each bar and presses **Received** — bar by bar.
7. A bar that is not on the truck: press **It did not come** and write what is known. The bar stays on the way and the Owner is told.
8. When every bar is in, the transfer shows **Received**.

![Bars ticked for the second godown](img/branch-transfer-1-form.png)

![One bar taken in, one missing](img/branch-transfer-2-receive.png)

## What the colours and warnings mean

- **Draft** can be changed or cancelled. Once the bars have left, a transfer is never cancelled: send them back with a new transfer.
- A yellow **late**, **bar missing** or **e-way bill ends** mark needs a call to the driver.
- A bar on the way cannot be sold, cut or counted.
- Both branches must work under the **same GSTIN**. A branch with another GSTIN needs a tax invoice; the ERP refuses that transfer until your CA has said how it is billed.
- A branch with stock on its racks cannot be closed.
