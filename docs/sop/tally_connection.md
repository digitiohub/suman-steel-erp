# Tally connection

**Who:** an **Owner** sets it up; Accounts and Purchase can look. **When:** once at the start, and again if the Tally computer or the Tally company changes.

1. Open **Tally connection** under **Finance**.
2. Type the **exact name of the Tally company** as it shows in Tally's *Select Company* list. For the first month use a **TEST copy** of your company, never the real one.
3. Choose the **Purchase ledger** and the **Purchase return ledger** from the list of Tally ledgers. The GST, freight and round-off ledgers are set on the *GST ledgers* page and in *Company settings*; the vendor's own ledger on its Vendor page.
4. Tick **Switch the link on** and press **Save the settings**.
5. Under **Connector keys** type a name such as *Office PC* and press **Issue a key**. **Copy the key at once**: it is shown only this one time.
6. On the office computer that has Tally, give the connector that key (see `tools/tally-connector/README.md`). Within a minute the page shows **Online**, Tally's version and the company the connector is on.
7. Watch the **Voucher queue**. When a month of bills and balances matches the TEST copy, press **Record that the TEST copy matched** and say what you compared.
8. Only then press **Switch to Live**, after pointing the connector at the real company.

![The Tally connection: connector online, settings and keys](img/tally-connection-1-settings.png)

Since the sales and money modules: also choose the **Sales**, **Sales return**, **Bank**, **Cash** and **TDS receivable** ledgers, so that invoices, credit notes, receipts and payments reach Tally too.

## What the colours and warnings mean

- **Online** (green): the connector spoke in the last 3 minutes. **Not heard from lately** (yellow): check that the office computer and Tally are on.
- **TEST** (blue) sends to a copy; **Live** (green) sends to the real books. Live is refused until an Owner has recorded the proof.
- Changing the Tally company name sends the link back to **TEST**, switches it off and clears the proof: another company is another set of books.
- The connector is refused if it is on a company other than the one named here. Nothing is handed over.
- A **revoked** key stops working at once. Revoke a key the moment a computer is lost or replaced.
