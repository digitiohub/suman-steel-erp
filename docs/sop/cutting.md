# Cutting

**Who:** Stores and the cutting operators. **When:** a confirmed order has pieces to be cut to length.

1. Open **Cutting**. **To cut** lists the confirmed order lines with a length, earliest delivery first; orders on hold are not shown.
2. Press **Plan a cut** beside a line. The pieces still to cut and the length are filled in.
3. Choose the **machine**: its blade allowance is used for the bar length needed.
4. Choose the **bar**: remnants that fit come first, then the oldest full bar. Only free bars of the ordered grade (or an approved equivalent) are offered; you may type a bar number instead — it gets the same checks.
5. Choose the **operator** and press **Plan the cut**.
6. On the cutting job press **Release** (the operator must be chosen).
7. After cutting, type the **kg of every piece** and, if something is left, its **length and kg**.
8. Press **Save the weights — stock goes down**. The bar leaves stock; each cut piece and the remnant (bar number with **-A**, **-B** …) come into stock with the bar’s heat, MTC and cost per kg.
9. The cut pieces are now offered first on the customer’s challan.
10. Plates are cut from a layout instead: see [Plate layout](nesting.md). A customer’s own steel is under [The customer’s own material](customer_material.md).

![A cut weighed: the pieces made and the remnant](img/cutting-1-job.png)

## What the colours and warnings mean

- **Planned** can be changed or cancelled; **Released** is on the shop floor; **Cut and weighed** is final.
- What is left below the shape’s minimum length is scrap, not a remnant. The **saw loss** is what the cut took.
- Changing, taking back or cancelling a **released** cut needs a reason and sends the Owner an alert.
- A piece far from its worked-out weight (more than the tolerance in Settings › Sales) sends the Owner an alert.
- A bar on QC hold — or any bar of a held heat — is never offered, and neither are its remnants.
