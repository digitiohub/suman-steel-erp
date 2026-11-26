# ERP against Tally

**Who:** Accounts or an Owner. **When:** at month end, or whenever a figure looks wrong.

1. Open **ERP against Tally** under **Finance**.
2. Each vendor linked to a Tally ledger is a row: what the **ERP says** you owe, what **Tally says**, and the **difference**.
3. **Matches** (green) means both agree to the paisa.
4. **Differs** (yellow) means they do not. Open the voucher queue for that vendor's bills and check each was sent and taken.
5. **Not received** means the connector has not yet sent that ledger's balance from Tally.
6. The connector refreshes Tally's balances every few minutes; the *as of* time shows how fresh each figure is.
7. Once the figures agree, nothing needs doing. The ERP never changes Tally's balances, and Tally never changes the ERP's.

![ERP against Tally: one vendor matches, one differs](img/tally-reconciliation-1-check.png)

## What the colours and warnings mean

- Until vendor **payments** are entered in the ERP (a later step), a bill you have paid in Tally shows as a difference. That is expected.
- The two sides are only **compared**, never merged: this page changes nothing.
