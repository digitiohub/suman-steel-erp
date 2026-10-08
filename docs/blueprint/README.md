# Blueprint — status by module group

The owner reviews each group line by line on the *ERP Blueprint Review* page. Each line shows what the prototype does today and what the new system will do. He marks every line Correct, Wrong, Missing something or Not sure. His corrections are written into the rule, and any line that was redesigned goes back to him once more.

| Group | File | Lines | Status (7 Oct 2026) |
|---|---|---|---|
| Masters | [Masters.md](Masters.md) | 64 | Complete: 49 agreed, 15 updated |
| Purchase | [Purchase.md](Purchase.md) | 73 | Complete: 61 agreed, 12 updated |
| Sales | [Sales.md](Sales.md) | 87 | Complete: 60 agreed, 27 updated |
| Money | [Money.md](Money.md) | 49 | Complete: 36 agreed, 13 updated |
| Operations | [Operations.md](Operations.md) | 49 | Complete: 39 agreed, 10 updated |
| Screens & buttons | [Screens.md](Screens.md) | 29 | Complete: 28 agreed, 1 updated |
| Tally & reports | [Tally_Reports.md](Tally_Reports.md) | 24 | Complete: 18 agreed, 6 updated |
| **Total** | | **375** | **Complete: 291 agreed, 84 updated from the owner's notes and re-confirmed** |

**The blueprint review closed on 7 October 2026.** “Updated” means the rule was rewritten from the owner's note and he then confirmed the new wording. Nothing is awaiting re-confirmation.

Rule references are stable and are used in code, tests and pull requests:

- **C** customers, **V** vendors, **T** transporters, **P** products, **G** tax
- **E** quotation, **S** sales order, **H** credit control, **L** delivery challan, **I** sales invoice, **K** credit notes
- **M** customer receipts, **U** outstanding, **W** vendor payments, **X** TDS / MSME / cash, **J** money in Tally
- **CT** cutting, **RM** remnants and scrap, **SK** stock control, **JW** job work, **BT** branch transfer, **MC** complaints, **SC** screens and buttons, **TL** Tally, **RP** reports, audit and backup
- **R** requisition, **O** purchase order, **N** goods receipt, **Q** bars and QC, **B** purchase bill, **F** freight, **A** approvals, **D** debit notes
