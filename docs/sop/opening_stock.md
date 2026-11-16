# Opening stock

**Who:** Stores counts and approves the physical stock; the Accounts head (or an Owner) enters and approves the value. **When:** once, when the ERP starts — the stock already in the godown.

## The physical part (Stores)

1. Open **Opening stock** and press **Enter opening stock** — or **Import from Excel** for many rows.
2. One row per piece: product, pieces (more than 1 is a bundle), length (and width of a plate), weight and rack.
3. Add the heat number, MTC and the **old marking** already painted on the bar, if there is one. They may be left empty.
4. With Excel: download the template, fill it, press **Check**. Every problem row says why (for example "No rack W-Q/NONE in use"). **Import** saves exactly the green rows.
5. Open the batch, check it, and press **Approve the count — put it in stock**.
6. Each row gets its bar number (261113001 …, the date it was entered). Paint the new number next to the old marking.

![Opening stock checked before import](img/opening-1-check.png)

## The value part (Accounts head or an Owner)

7. Open the batch. The **Value** card lists each item with its pieces and kilos.
8. Type the **rate per kg** of each item. A row of older stock or another make may have its **own rate** (in the Rows table); empty means the item's rate. Press **Save the rates**.
9. Press **Approve the value**. The pieces get their value and are no longer **Rate pending**.

![The Accounts head enters the rates and approves the value](img/opening-2-value.png)

## What the colours mean

- **Rate pending** — counted and in stock, value not yet approved (listed in the Rate pending report).
- **Heat number missing / MTC missing** — allowed, but listed so it can be found later.
- If someone changes the batch after you opened it, the ERP asks you to look again before approving.
