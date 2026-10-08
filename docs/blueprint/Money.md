# Blueprint — Money

Written record of the Money rules for the new SUMAN ERP, from the owner's review on the *ERP Blueprint Review* page.

**Status (49 rules):** 36 agreed · 13 updated from owner's note.

References: M receipts · U outstanding · W vendor payments · X TDS / MSME / cash · J money in Tally.


## Customer receipts

### M01 — One way to record a receipt  
Status: Agreed · Flag: problem  
**Rule:** One receipt screen. The button on the invoice opens that same screen, already filled with the customer and invoice.  
Prototype today: Two ways. The “Record Receipt” button on the invoice books the full balance with no mode or reference, skips the duplicate check, and works even on draft invoices. The proper receipt screen is in Payment Collection.  

### M02 — What a receipt needs  
Status: Updated from owner's note · Flag: problem  
**Rule:** Date, customer, amount (above zero, Indian commas read correctly), mode and bank. For a cheque, the cheque number is required. For NEFT, RTGS and UPI the UTR is optional.  
Example: Pune Precision pays ₹1,25,000 by NEFT. You enter 1,25,000, mode NEFT, bank HDFC, UTR HDFCN26278812345. Without the UTR the receipt does not save.  
Prototype today: Only customer and amount. Bank and reference number are optional, a negative amount is not stopped, and “1,00,000” typed with commas is saved as ₹1.  
Owner's earlier note: “UTR no is not compulsory, If Cheque is given cheque number is compulsory.”  
Earlier wording: ~~Date, customer, amount (above zero, Indian commas read correctly) and mode. For cheque, NEFT, RTGS and UPI, the bank and the cheque number or UTR are required.~~

### M03 — Receipt date  
Status: Agreed · Flag: decide  
**Rule:** The receipt date is the day the money reached your bank. It can be a few days back within an open month. Ageing and interest use this date.  
Example: Money arrives on Friday 10 Oct; Accounts enters it on Monday 13 Oct with date 10 Oct. The invoice counts as paid on the 10th, not the 13th.  
Prototype today: Always today’s date. The cheque or transfer date is stored but used nowhere.  

### M04 — Saving without an email  
Status: Agreed · Flag: problem  
**Rule:** Saving and sending are separate. The receipt always saves; sending the acknowledgement by email or WhatsApp is optional.  
Prototype today: A receipt is saved only through “Confirm & Send” by email, so a customer with no email address cannot have a receipt saved at all.  

### M05 — Receipt numbering  
Status: Agreed · Flag: problem  
**Rule:** One series, for example RCT/26-27/0001, restarting every 1 April. Numbers are never reused.  
Prototype today: RCT-26-0001, with “26” fixed in the program. The counter starts again every time the page is reloaded.  

### M06 — Receipts kept safely  
Status: Agreed · Flag: problem  
**Rule:** Every receipt is stored permanently in the database and appears in the customer’s ledger.  
Prototype today: Receipts are not saved in the prototype’s storage, so after a reload they come back only as rebuilt figures, without mode, reference or money on account.  

### M07 — Who records receipts  
Status: Agreed · Flag: decide  
**Rule:** Accounts records receipts; no approval is needed. A saved receipt is changed only by reversing it with a reason.  
Prototype today: Anyone. “Collected by” is free text.  

### M08 — Matching money to invoices  
Status: Updated from owner's note · Flag: problem  
**Rule:** Extra money becomes an advance and is applied automatically to the customer’s next invoice. You can pick which invoices a payment is for — for example a new invoice — leaving older ones open. If the amount exactly matches a group of open invoices, the system finds that group itself; otherwise it fills the oldest invoices first. No invoice can get more than its balance.  
Example: Receipt ₹1,00,000. Open invoices: 1241 for ₹60,000 and 1250 for ₹70,000. Suggested: ₹60,000 to 1241 and ₹40,000 to 1250, leaving ₹30,000 open on 1250.  
Prototype today: The screen suggests an exact match or oldest invoices first, and you can change it — this works. But allocating more than an invoice’s balance, or more than the money received, is not stopped.  
Owner's earlier note: “True, 1) If amount exceeds open invoices, make balance amount as advance payment and when new invoice is created it should make a receipt against it.
2) If sometimes a particular payment is made for new invoice and keeping old invoice in open invoice, we should be able to select.
3) If Receipt amount is odd number, ERP should directly calculate all the open invoice if amount is matching the total amount of that odd number if not then same rule is applied as example.”  
Earlier wording: ~~Keep the suggestion. An invoice can never be allocated more than its balance, and the total can never exceed the money received.~~

### M09 — Part payments and money on account  
Status: Agreed · Flag: keep  
**Rule:** Keep, and add an “undo allocation” button that needs a reason.  
Prototype today: A part payment leaves the invoice open. Extra money stays “on account” until you apply it to an invoice. Taking money back off an invoice can only be done by a programmer.  

### M10 — Advance before an invoice  
Status: Agreed · Flag: problem  
**Rule:** An advance can be recorded against the customer or a sales order. It is applied to invoices later, and it releases the challan for advance orders (Sales S09).  
Example: New customer pays ₹2,00,000 advance against order SO/26-27/0150. Cutting goes ahead; the challan is allowed; the invoice of ₹2,36,000 later shows ₹2,00,000 already received and ₹36,000 due.  
Prototype today: An advance cannot be recorded for a customer who has no outstanding invoice.  

### M11 — TDS deducted by the customer  
Status: Agreed · Flag: problem  
**Rule:** The receipt screen has “TDS deducted”, with amount and section. The invoice is settled by money + TDS. The TDS stays on a list until it shows in your Form 26AS or the certificate arrives.  
Example: Invoice ₹1,18,000. A large customer deducts TDS under 194Q at 0.1% on ₹1,00,000 = ₹100 and pays ₹1,17,900. You enter ₹1,17,900 received + ₹100 TDS; the invoice is fully settled; ₹100 waits on the TDS list until it appears in 26AS.  
Prototype today: There is no box for it on the screen; it can only be entered by a programmer, with no limit.  

### M12 — Small differences and discounts  
Status: Updated from owner's note · Flag: decide  
**Rule:** Small differences, cash discounts and similar adjustments are made with a journal entry with a reason, which goes to Tally. Up to an amount you set, Accounts can do it; above it, the Owner approves.  
Example: Invoice ₹50,000; customer pays ₹49,960. The ₹40 is written off as “bank charges”, and the invoice closes.  
Prototype today: Round-off up to ₹10 can be entered only by a programmer. No cash discount or write-off.  
Owner's earlier note: “Cash paid or discount received can be adjusted with a journal entry.
So that can be linked to tally. ”  
Earlier wording: ~~A small shortfall up to an amount you set (say ₹100) can be written off by Accounts with a reason. Above that, the Owner approves. A cash discount is given as a credit note.~~

### M13 — Credit notes in the customer balance  
Status: Agreed · Flag: problem  
**Rule:** Posted credit notes reduce the linked invoice. Anything beyond the invoice becomes customer credit on account.  
Prototype today: A credit note reduces an invoice only if it is linked to one. An unlinked note never reduces what the customer owes, and a note larger than the invoice simply disappears.  

### M14 — Post-dated cheques  
Status: Agreed · Flag: decide  
**Rule:** A register of post-dated cheques: number, bank, date and amount. On the cheque date you get a reminder to deposit it. Deposited → cleared → becomes a receipt.  
Example: Pune Precision hands over 3 cheques dated 15 Oct, 15 Nov and 15 Dec. All three are entered once. On 15 Oct the first shows as “deposit today”.  
Prototype today: No register of post-dated cheques.  

### M15 — Cheque bounce  
Status: Updated from owner's note · Flag: decide  
**Rule:** The receipt is reversed with a reason, and both the receipt and its reversal stay on record so the bank reconciliation matches. Invoices go back to unpaid. The customer goes on credit hold and gets a “cheque bounced” remark on their record. Bank charges: a debit note is optional; an alert to the customer can be sent with the approval of the Owner or Accounts Head.  
Example: Cheque 004512 for ₹80,000 bounces. The receipt is reversed (“funds insufficient”), invoice 1241 shows ₹80,000 due again, a debit note for ₹500 bank charges is raised, and the customer goes on hold.  
Prototype today: The receipt is reversed with a reason and kept — this works. But the invoices reopen as “approved” whatever their status was, there are no bounce charges, and no hold.  
Owner's earlier note: “Debit note for ₹500 bank charges is raised - it should not be compulsory, But you can send an alert to customer with owners or accounts head approval.
customer goes on hold and gets negative remark, so later we can get to know.
receipt is reversed but both entry should be maintained for bank reconciliation.”  
Earlier wording: ~~Keep the reversal. Invoices go back to unpaid with their status unchanged. Bounce charges go on a debit note. A bounced cheque puts the customer on credit hold until the Owner releases it — your choice.~~

### M16 — Same cheque or UTR twice  
Status: Agreed · Flag: problem  
**Rule:** The same cheque number or UTR is refused even if it is entered under a different customer.  
Example: Accounts enters cheque 004512 from Pune Precision on Monday. On Tuesday someone enters cheque 004512 again, this time under Demo Dies by mistake. Today the prototype accepts it, so the same money counts twice. In the new system it is refused: “cheque 004512 is already recorded for Pune Precision on 6 Oct”.  
Prototype today: The same reference is refused only for the same customer; under another customer it passes. The invoice-screen button skips the check.  
Owner's earlier note: “Explain with example”  
Earlier wording: ~~The same cheque number or UTR is refused across all customers.~~

### M17 — Receipt under the wrong customer  
Status: Agreed · Flag: problem  
**Rule:** A “move to correct customer” step: the receipt keeps one number, the reason is recorded, and both customers’ ledgers show the move.  
Example: ₹1,00,000 from Pune Precision is entered under Pune Tools by mistake. Today you can only reverse it, and then the money is not recorded anywhere until someone re-enters it. In the new system Accounts clicks “move to correct customer”, picks Pune Precision and types “wrong party selected”. The receipt RCT/0456 now sits with Pune Precision, and Pune Tools’ ledger shows the entry and its removal.  
Prototype today: Reversing removes it, but nothing moves the money to the right customer.  
Owner's earlier note: “Explain with example”  
Earlier wording: ~~A “move to correct customer” step keeps one record with the reason, and both customers’ ledgers show what happened.~~


## Outstanding and reminders

### U01 — What a customer owes  
Status: Agreed · Flag: problem  
**Rule:** One formula everywhere: posted invoices − posted credit notes − receipts − TDS. Drafts never count.  
Example: A draft invoice of ₹50,000 does not appear in the customer’s outstanding, ageing, reminders or credit check until it is posted.  
Prototype today: Draft invoices count as outstanding. At least three different formulas are used on different screens.  

### U02 — Due dates and ageing — what it is for  
Status: Agreed · Flag: keep  
**Rule:** Ageing is a report for viewing: it shows how long each invoice has been overdue, in columns (not due, 1–30, 31–60, 61–90, 91–120, 121–180, over 180 days). The Accounts team can change these columns in settings. The full debtors list can be printed or exported as PDF or Excel.  
Example: Pune Precision owes ₹3,00,000: ₹1,00,000 not yet due, ₹1,50,000 overdue 20 days (1–30 column) and ₹50,000 overdue 75 days (61–90 column). One glance shows which money is getting old.  
Prototype today: Due dates are frozen when the invoice is issued, and ageing counts from the due date in buckets: not due, 1–30, 31–60, 61–90, 91–120, 121–180, over 180 days. Changing the settings needs a programmer.  
Owner's earlier note: “Accounts team can change the settings for better making understanding.
Kindly explain.
This is for viewing ??
All complete debtors list can also be printed or exported in excel, pdf or any other formats.”  
Earlier wording: ~~Keep. The Owner can change the buckets on a settings screen.~~

### U03 — Grace days  
Status: Agreed · Flag: problem  
**Rule:** One grace setting per customer, with a default for everyone.  
Prototype today: Grace days are set in three different places that do not agree.  

### U04 — Customer statement  
Status: Updated from owner's note · Flag: problem  
**Rule:** A full ledger for any period: invoices, receipts, credit notes and TDS with a running balance. Sent as PDF by default, or Excel, by email or WhatsApp.  
Prototype today: Shows open invoices and money on account. The “full ledger” option still lists only invoices — no receipts — and ignores the date range.  
Owner's earlier note: “pdf or excel as an option but pdf as default.”  
Earlier wording: ~~A full ledger for any period: invoices, receipts, credit notes and TDS with a running balance. Sent as a PDF by email or WhatsApp.~~

### U05 — Interest on late payment  
Status: Updated from owner's note · Flag: decide  
**Rule:** Keep interest claims, which you approve, waive or settle. The working — invoice, due date, payment date, days late, rate — is sent to the customer with the period dates. If the customer agrees, an interest debit note is raised.  
Prototype today: Exists: 18% a year by default, per invoice, with claims you approve, waive or settle. It counts to the day the receipt was typed in, and collected interest is not tied to any receipt.  
Owner's earlier note: “Claims we approve, waive or settle.
But working we need to send to customer with the period dates.
If customer get agrees the we will make debit note of interest.”  
Earlier wording: ~~Your choice whether to keep interest claims. If kept: counted to the bank date, and collected interest comes in as a receipt against an interest debit note.~~

### U06 — Payment reminders  
Status: Agreed · Flag: problem  
**Rule:** One schedule — for example 3 days before due, on the due date, 7 days overdue, 30 days overdue (final). Final notices keep the approval. The old template is removed.  
Prototype today: Sending is honest (WhatsApp is “prepared”, email “sent” only when really sent), and final notices need Owner or Accounts Head approval. But two reminder schedules disagree, and an old template sends a “Final notice” with no approval.  

### U07 — Promise to pay  
Status: Agreed · Flag: problem  
**Rule:** A receipt closes the promise automatically. Missed promises appear on the follow-up list.  
Prototype today: Promises are noted and shown as missed, but a receipt never closes the promise.  

### U08 — Credit hold from collections  
Status: Agreed · Flag: problem  
**Rule:** There is only one credit hold (Masters C08). Accounts can see and set it from the collections screen too. A payment does not lift the hold by itself; the Owner lifts it with a reason.  
Example: Demo Dies is on hold for overdue payments. They pay ₹2,00,000 today. The hold stays until you decide; you see “Demo Dies paid ₹2,00,000 — release hold?” and click Release with “paid in full”. Today the prototype has a second hold in collections that anyone can lift in one click, and it stops nothing.  
Prototype today: Collections has its own hold, released in one click, which stops nothing. It is not linked to the customer master hold.  
Owner's earlier note: “Explain with example”  
Earlier wording: ~~One hold (Masters C08), shown and set from the collections screen too. Receipts do not release it automatically; the Owner releases it with a reason.~~


## Vendor payments

### W01 — Recording a payment  
Status: Updated from owner's note · Flag: problem  
**Rule:** Date, vendor, amount, mode and your bank account. For NEFT/RTGS the vendor’s bank details must be in the vendor master (approved, V08); small vendors can be paid by cheque. The UTR or cheque number is entered once the payment is made. Every payment is stored permanently.  
Prototype today: Only vendor and amount are required; UTR is optional; the date is always today; the bank list is fixed in the program. Payments are not saved, so they are lost on reload.  
Owner's earlier note: “Bank details are required for making NEFT/RTGS in vendor masters or if small vendor cheque is issued.”  
Earlier wording: ~~Date, vendor, amount, mode and your bank account (from your Tally bank ledgers). The UTR or cheque number is required once the payment is made. Every payment is stored permanently.~~

### W02 — Payment numbering  
Status: Agreed · Flag: problem  
**Rule:** One series, for example VP/26-27/0001, restarting every 1 April.  
Prototype today: VP-26-0001, with “26” fixed in the program, restarting on every reload.  

### W03 — Approval limits  
Status: Updated from owner's note · Flag: decide  
**Rule:** Today only the Owner approves payments. Approval limits exist in settings (Owner only) for later, when you want Accounts to approve smaller payments.  
Example: A ₹45,000 payment to Demo Roadways: Accounts Head approves. A ₹6,50,000 payment to Demo Mills: the Owner approves.  
Prototype today: Accounts Head alone up to ₹1,00,000; Owner above that; both above ₹5,00,000. These are suggested figures nobody confirmed, changeable only by a programmer.  
Owner's earlier note: “Limits you set in settings (Owner only)
Payment is done from owners only but for future its good.”  
Earlier wording: ~~Limits you set in settings (Owner only). Suggested: Accounts Head up to ₹1 lakh, Owner above. Write your figures in the note.~~

### W04 — Maker and checker  
Status: Agreed · Flag: problem  
**Rule:** The person who enters a payment cannot approve it.  
Prototype today: Approvals are recorded by role, not by person, so one person can enter a payment and approve it.  

### W05 — Payment steps  
Status: Agreed · Flag: problem  
**Rule:** Three steps: Draft → Approved → Paid (with UTR or cheque number and date). The bill is paid when the payment is marked Paid.  
Example: Accounts enters ₹2,00,000 to Demo Mills (Draft). You approve it (Approved). Accounts pays from the bank and enters UTR 26278899 (Paid). Only now does the bill show as paid.  
Prototype today: Approval → Initiated → Bank submitted → Cleared, but there are no buttons after “Approved”. Tally and the payment advice need steps the screen cannot reach.  

### W06 — Part payments  
Status: Agreed · Flag: problem  
**Rule:** Several part payments on a bill are allowed. Only the same UTR or cheque number is blocked; the same bill + same amount + same day gives a warning.  
Example: Bill ₹3,00,000 to Demo Mills, paid ₹1,00,000 on 5 Oct and ₹2,00,000 on 20 Oct. Both save.  
Prototype today: The first part payment works; a second one on the same bill is blocked as a “possible duplicate”, with no way past it on screen.  

### W07 — Matching payments to bills  
Status: Agreed · Flag: keep  
**Rule:** Keep, and the suggestion skips bills on hold.  
Prototype today: Suggests oldest-due bills first, editable; paying more than a bill’s balance is refused. The suggestion ignores bills on hold.  

### W08 — Advances to vendors  
Status: Agreed · Flag: problem  
**Rule:** An advance shows in the vendor’s balance and is applied to their next bills with a click.  
Example: ₹1,00,000 advance to Demo Mills on 1 Oct. Their bill of ₹1,50,000 on 10 Oct shows ₹1,00,000 already paid and ₹50,000 to pay.  
Prototype today: An advance must be ticked as advance — good — but it does not show in the vendor’s balance and cannot be applied to a bill later.  

### W09 — Debit notes against payables  
Status: Agreed · Flag: problem  
**Rule:** Posted debit notes reduce what you owe and are matched to the bill (Purchase D04).  
Example: Bill ₹2,00,000; debit note ₹12,000 for a rejected bar. Payables show ₹1,88,000 to pay.  
Prototype today: Debit notes from Material Complaint are dropped from the payables list, so the vendor’s balance ignores them.  

### W10 — Paying only to an approved bank account  
Status: Updated from owner's note · Flag: problem  
**Rule:** Payment only to an approved bank account, whatever the amount. A changed account must be approved by the Accounts Head or the Owner before any payment.  
Prototype today: No approved account at all blocks payment. A recently changed account blocks only above ₹1,00,000; below that it only warns.  
Owner's earlier note: “A changed account is approved by a Accounts head or owner”  
Earlier wording: ~~As Masters V08: payment only to an approved account, whatever the amount. A changed account is approved by a second person before any payment.~~

### W11 — Payment hold  
Status: Agreed · Flag: keep  
**Rule:** Keep.  
Prototype today: A vendor’s payment hold stops payments. Anyone can hold a single bill; only the Owner or Accounts Head can release it.  

### W12 — When a bill counts as paid  
Status: Updated from owner's note · Flag: problem  
**Rule:** A bill counts as paid only when the payment is marked Paid. Payments waiting for approval are listed together, and you can tick several and approve them in one go.  
Prototype today: A bill drops out of payables the moment a payment is merely created, even before approval.  
Owner's earlier note: “Payments waiting for approval - We can select all the invoices at once and can approve it.”  
Earlier wording: ~~A bill counts as paid only when the payment is marked Paid. Payments waiting for approval are shown separately.~~

### W13 — Due list  
Status: Updated from owner's note · Flag: keep  
**Rule:** Keep the due list. MSME bills are highlighted, not forced to the top, and in March you get an alert listing MSME bills still unpaid.  
Prototype today: A due list ranks bills high / medium / low by how overdue, how big and how important the vendor is. Held bills are left out. MSME is not considered.  
Owner's earlier note: “Dont make MSME rule compulsory , just a normal highlight to check  and in march make a alert for it ”  
Earlier wording: ~~Keep, and MSME bills near their limit always come first.~~

### W14 — Paying transporters  
Status: Agreed · Flag: problem  
**Rule:** Transporter bills (Masters T04) are payables in Vendor Payments and are paid like any vendor.  
Prototype today: Transporter bills never become payables and cannot be paid in the ERP. Late freight only changes the landed cost.  

### W15 — One payable figure  
Status: Agreed · Flag: problem  
**Rule:** One payable figure everywhere: posted bills − posted debit notes − payments marked Paid − advances applied.  
Prototype today: Four screens show four different “amount payable” figures.  

### W16 — Weekly payment plan  
Status: Agreed · Flag: decide  
**Rule:** A weekly plan (for example every Saturday): Accounts lists the bills to pay, you approve the plan in one go, and it becomes the week’s payments.  
Prototype today: Payment plans can be made and submitted but never approved, so they go nowhere.  

### W17 — Payment advice to the vendor  
Status: Agreed · Flag: problem  
**Rule:** Once a payment is Paid, an advice — bills paid, TDS deducted, debit notes adjusted — is sent to the vendor by email or WhatsApp.  
Prototype today: Possible only at a step the screen cannot reach.  


## TDS, MSME and cash rules

### X01 — TDS on vendor bills  
Status: Agreed · Flag: problem  
**Rule:** TDS is worked out per bill by section — 194Q for goods, 194C for job work and transport, 194J, 194H — with running yearly totals for the thresholds. A monthly TDS-payable list is produced. Your CA confirms the sections.  
Example: You buy from Demo Mills: purchases this year cross ₹50 lakh in November. From the bill that crosses it, TDS 194Q at 0.1% is deducted on the amount above ₹50 lakh. A ₹10,00,000 bill (before GST) then has ₹1,000 TDS.  
Prototype today: Never deducted. TDS types per vendor exist only as suggestions.  

### X02 — TDS on transporters  
Status: Agreed · Flag: problem  
**Rule:** Transporters fall under 194C. A transporter who gives a declaration of owning 10 trucks or fewer, with PAN, has no TDS. Your CA confirms.  
Prototype today: Transport has no TDS type at all.  

### X03 — MSME payment alert  
Status: Updated from owner's note · Flag: problem  
**Rule:** No compulsory MSME rule. MSME bills are highlighted when they pass 15 days (or the agreed days), and in March you get an alert listing them for the year-end.  
Example: Demo Machining Works (Micro, Manufacturing) delivers on 1 Oct, no written agreement → pay by 16 Oct. You get an alert on 12 Oct.  
Prototype today: Vendor MSME details exist, but the alert never fires; it would count from the bill date; there is no year-end report, and no 15-day rule.  
Owner's earlier note: “Dont make MSME Rule compulsory”  
Earlier wording: ~~As Masters V11: counted from the day you accept the goods — 15 days, or up to 45 with a written agreement. Alert a few days before; year-end list for your CA.~~

### X04 — Cash payment limit  
Status: Updated from owner's note · Flag: decide  
**Rule:** A cash payment above ₹10,000 to one person in a day (₹35,000 for transporters) shows a warning; it is not blocked.  
Example: A tempo driver asks ₹12,000 cash. Blocked (or warned): pay by UPI or bank instead.  
Prototype today: No check.  
Owner's earlier note: “Warn”  
Earlier wording: ~~Income-tax rule: a cash payment above ₹10,000 to one person in a day is not allowed as an expense (₹35,000 for transporters). The system blocks it — or only warns, your choice.~~

### X05 — Cash receipt limit  
Status: Agreed · Flag: problem  
**Rule:** Income-tax rule: receiving ₹2 lakh or more in cash from one person in a day is not allowed. The system refuses such a cash receipt. Your CA confirms.  
Prototype today: No check.  


## Money in Tally

### J01 — Receipts in Tally  
Status: Agreed · Flag: problem  
**Rule:** Each receipt is sent once, matched invoice-wise, with the bank and TDS ledgers. A reversal sends a reversing entry. (How it reaches Tally is settled in the Tally group.)  
Prototype today: Sending is simulated, with no bank ledger, no invoice-wise matching and no TDS. A second path can send the same receipt twice, and a reversal sends only a note.  

### J02 — Payments in Tally  
Status: Agreed · Flag: problem  
**Rule:** Each payment is sent once, bill-wise, after it is marked Paid.  
Prototype today: The bill-wise design is good, but it works only after “Cleared”, which the screen cannot reach, and a second path can send the same payment twice.  
