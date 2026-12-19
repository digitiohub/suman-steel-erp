# Open questions

Points the program was built without an answer to. Each is marked `[PENDING …]` in the code, or built in the safest way and easy to change.

## For the owner

| Ref | Question | Built so far |
|---|---|---|
| Q-4a1-1 | May the Accounts head and Purchase **read** enquiries and quotations? | No: Owners, Accounts and Sales only. |
| Q-4a2-1 | Who is a **regular customer** for the list of quiet customers? | Every active customer with any earlier enquiry or quotation, and nothing for longer than the days in Sales settings. |
| Q-4b-1 | A plant that buys against an **advance** has no credit limit. Is anything else to be checked before its order is confirmed? | No: only the advance itself holds the goods back. |
| Q-4b-2 | How long may a bar stay **kept for an order**? | Until somebody releases it; the order shows since when. |
| Q-4c-1 | A receipt larger than the invoice it is put against: may the rest stay on account? | Yes, on account; never more than its balance against one invoice. |
| CT05-machines | Which cutting machines do you have, and how wide is each blade's cut? | One bandsaw with a 3 mm cut; change it in the list of machines. |
| M10-limit | Up to what amount may a small difference be written off without you? | ₹100 (Settings › Money). |
| A05-who | Who closes a month in accounts, and who opens it again? | The Accounts head or you close it; only you open it again, with a reason. |
| TL03 | Every kind of voucher must be tried on a TEST copy of your Tally company before it goes Live. When can the copy be made? | Ready to send; it stays on TEST until you say it matched. |
| TL06-cut | Tally keeps stock by HSN in kg. Saw loss and scrap leave the bars but no bill: should a monthly stock journal go to Tally? | Not sent; purchases, sales and returns carry their kg. |
| U05-rate, U05-basis | Interest on late invoices: what rate, and worked out how? | 18% a year, simple interest for each day late (Settings › Money). |
| SK01-limit | Up to what value may Stores and Accounts correct stock without your approval? | ₹5,000 (Settings › Stock). |
| SK06-days | After how many days is a bar slow-moving? | 180 days (Settings › Stock). |
| RM05-rates | What is each kind of scrap worth per kg? | Empty until you type it in Stock control. |
| BT06 | A bar that never arrives at the branch: who decides that it is lost, and how is it written off? | It stays "On the way", marked missing, and you are told. Nobody writes it off in the ERP yet. |
| RP03-format | Does the GSTR-2B Excel file from the portal still have the columns we know? | Read by its headings; needs one try with a real file, on your own computer. |

## For the CA

**Purchase and imports**

| Ref | Question | Built so far |
|---|---|---|
| CA-1 | Imports: how are the Bill of Entry (number, date, port), customs duty and IGST on import recorded, and against which party: customs or the clearing agent? | Not built. |
| CA-2 | Which exchange rate is used for purchases in EUR or USD, and how do exchange gains and losses go to Tally? | Not built; rupees only. |
| CA-3 | Paying an overseas vendor: which bank details (SWIFT/BIC, IBAN, bank address), and is Form 15CA/15CB needed? | Not built. |
| CA-4 (G10) | Reverse charge on freight: which freight bills, and does the GST payable under reverse charge need its own Tally ledgers? | Separate ledgers. |
| CA-5 (G11) | On which charges can GST not be claimed (food, catering, others)? | A tick on each charge. |
| CA-6 (G08) | The SAC code and GST rate of each charge; eight charges have two possible codes. | Each charge waits for your confirmation before it is used on a purchase bill. |
| CA-7 (G14, X01-CA) | TDS: which sections, rates and limits apply (194C, 194Q, 194J, 194H …), do the section numbers change under the Income-tax Act 2025, and is TCS needed? | Suggested: 194Q 0.1% above ₹50 lakh a year; 194C 1% or 2% above ₹30,000 a bill or ₹1 lakh a year. A person decides at each payment. No TCS. |
| Q-2r1-RCM | Is GST under reverse charge due on purchases from unregistered suppliers? | See `docs/data-model/purchase.md`. |

**Sales and exports**

| Ref | Question | Built so far |
|---|---|---|
| CA-8 | Exports: zero-rated under LUT, or IGST paid and refunded? Where is the LUT number kept? | A quotation to an overseas customer shows no GST and says "to be confirmed by the CA". |
| CA-9 | Export invoices: rupees only, or USD/AED with an exchange rate? | Rupees only. |
| CA-10 | Overseas customer, goods delivered in India: export, bill-to/ship-to or deemed export? Which place of supply? | Not built. |
| CA-11 (CT13) | Cutting a customer's own steel: GST treatment and SAC code? And the SAC of machining and cutting charges on normal invoices? | The charge chosen in Settings, with its SAC. |
| CA-12 | Blank or reserved challan numbers are not possible in the ERP. Is that acceptable? | Numbers follow one another without gaps. |
| I15 | SEZ supplies, and supplies to merchant exporters at 0.1% GST: which documents and which words on the invoice? | Not built: such an invoice cannot be made yet. |
| U05-GST | Interest charged to a customer for late payment: is GST due on it, at which rate and SAC, and on which document? | The interest is worked out and shown; no debit note can be made yet. |
| I16-CA | Does our turnover make e-invoices compulsory? Since when? | A switch in Settings, off. |
| RM06-CA | Selling scrap: HSN code of each kind, GST, reverse charge, TCS or TDS? | No scrap is sold before its HSN is chosen; normal GST. |
| BT02-CA | Goods sent to our own branch with **another GSTIN**: how is the tax invoice numbered, valued and sent to Tally? | Refused until answered. Branches with the same GSTIN work. |

**Our own machining and grinding workshop (possible later)**

| Ref | Question | Built so far |
|---|---|---|
| CA-13 | Adding the workshop to the GST registration as an additional place of business: how, and how long does it take? | — |
| CA-14 | Goods moving between our own two premises: which document, and is an e-way bill needed above ₹1 lakh within Maharashtra? | The branch transfer challan; the e-way bill is asked for above the limit. |
| CA-15 | Udyam registration of machining; which group of the Maharashtra industrial policy Vasai falls in; must anything be registered before machines are ordered? | — |
| CA-16 | Input GST on machines and the crane; depreciation rates? | — |
| CA-17 | About 5 workers using power: Factories Act, or Shops and Establishments only? Is MPCB consent needed for grinding coolant and swarf? | — |
