# How the new ERP is built and supported

Written 5 October 2026, answering the owner’s questions at the end of the blueprint review.

## 1. New system or changes to the existing one?

**A completely new production ERP.** The current prototype (v4_460) is frozen. It stays as a reference only: it shows how the screens and workflows should feel.

The new system is built from scratch:

- a real database (PostgreSQL)
- a server
- logins and roles
- an audit trail
- backups

It follows the blueprint rules you agreed. Screens will look familiar but cleaner. The *Screens & buttons* review decides what is removed or merged.

The prototype cannot simply be repaired. It stores everything in one browser and would fill up in about six weeks of your volume. Permission checks can be bypassed, and dozens of its records are lost on reload.

## 2. Is it practical to build an ERP with Claude?

Yes, for a system of this size, on four conditions:

1. **Phases.** One module at a time, each tested by you before the next begins.
2. **Automatic tests.** Every rule has a test named after it. The Masters design already has 104 passing tests.
3. **An independent developer** checks the work at the end of each phase.
4. **A parallel run.** The new system runs alongside your current way of working for a month before you rely on it. TallyPrime stays your books of account throughout.

**What Claude does:** writes the code, the tests and the documentation. Finds and fixes bugs. Explains every step in plain language.

**What Claude cannot do:**

- Create accounts, or hold passwords and payment details. You do this.
- Watch the system around the clock. Monitoring alerts do that, and you or your staff report problems.
- Remember between sessions on its own. This is why everything is written into GitHub and this project.

## 3. Other tools and services used

| What | Why | Who sets it up | Rough cost |
|---|---|---|---|
| GitHub (private repository) | Stores the code and its full history | You — done | Free |
| Claude Code (claude.ai/code) | Where the coding happens, connected to GitHub | You — done | Your Claude plan |
| Managed hosting in India (database + server) | Runs the ERP; the provider patches servers and keeps daily backups | You create the account; Claude sets it up | about ₹3,000–7,000 / month |
| Separate locked backup copy | So a hacked account or ransomware cannot delete every copy | You (account), Claude (setup) | small; included above |
| Domain name and security certificate | Address such as erp.sumansteels.in, with https | You | about ₹1,000 / year; certificate free |
| Error and uptime monitoring | Alerts by email or phone if the ERP is down or a screen fails | Claude | free tier to start |
| Authenticator app | Two-step login for owner, accounts and approvers | Each user | free |
| Email sending service | So invoices, statements and reminders really send | You (account), Claude (setup) | small, per email |
| WhatsApp Business API (optional, later) | To send documents from the ERP by WhatsApp; until then the ERP prepares the message | You | per message |
| GST e-invoice / e-way bill connection (optional, later) | Direct link to the government portal; until then numbers are typed in (Masters G15) | You, through a GST Suvidha Provider | per document |
| TallyPrime | Stays your books; the ERP sends vouchers to it | Already in use | existing |

## 4. Odoo, Zoho or your own ERP?

| | Own ERP (built with Claude) | Odoo (through a partner) | Zoho |
|---|---|---|---|
| Fit to your business | Built exactly to the 300+ rules you reviewed: bar numbers, heats, remnants, cutting, M&G, weights | Strong general ERP; your steel-specific rules need custom development by the partner | Zoho CRM is only a CRM. Zoho Books / Inventory are not designed for bar-level steel stock |
| Ownership | You own the code and data | Licence per user; customisations owned by your contract | Subscription per user |
| Ongoing cost | Hosting plus a developer for a few hours a month | Licences plus partner support | Subscriptions |
| Risk | You depend on Claude and a reviewer, with your own testing | Partner quality varies; heavy customisation is costly to upgrade | Gaps you would work around outside the system |

**Recommendation: continue with your own ERP**, with two safeguards:

- **A decision point after Phase 2**, when your real masters are live. If quality or speed is not right, you can still switch. The blueprint is then a ready, detailed requirement document for an Odoo partner, so none of this work is wasted.
- **The Odoo and Zoho requests for proposal prepared earlier stay valid.** You can send them at any time to get real quotes as a price check.

## 5. When something goes wrong, who fixes it?

**Day to day:**

1. A user reports the problem through a “Report a problem” button in the ERP, or monitoring raises an alert.
2. You, or later your developer, open a Claude Code session with that report.
3. Claude finds the cause, writes a test that shows the bug, fixes it, and shows the test passing. It then opens a pull request with a plain-language summary.
4. For anything touching money, tax or security, the independent developer looks at the fix before it goes live.
5. It goes live; the test stays forever, so the same bug cannot quietly return.

**Claude can find most bugs itself.** It reads the code, the error logs and the tests.

**You still need a human specialist for:**

- emergencies when the server is down (with the hosting provider’s support)
- anything that needs someone to log into the hosting account
- the security test before go-live
- a second opinion on serious changes

So keep the independent developer on a small monthly arrangement after go-live: a few hours a month, plus on call for emergencies.

**Safety nets while things settle:**

- Daily backups plus a separate locked copy, with a restore drill every quarter.
- Tally stays your books.
- The parallel run catches differences before you rely on the new system.

## 6. The steps from here

| Step | What happens | Your part |
|---|---|---|
| 0 Blueprint (finishing now) | Operations, Screens & buttons and Tally reviews; the last open lines; independent reviewer engaged; sign-off | Review lines; choose the reviewer |
| 1 Foundation (3–4 weeks) | Database, logins with two-step verification, roles, audit trail, backups, numbering | Create the hosting account and domain; test logging in on two computers |
| 2 Masters (2 weeks) | Customers, vendors, products, tax, Tally links; import screens | Import your real masters yourself; check them |
| — Decision point | Continue, or switch to Odoo with the blueprint | Decide |
| 3 Purchase & stock (5–6 weeks) | Requisition to purchase bill; bars, heats, weights | Test with real-looking cases |
| 4 Sales & money (5–6 weeks) | Quotation to invoice; receipts, payments | Follow one order from quotation to payment |
| 5 Operations (3–4 weeks) | Cutting, remnants, job work, branch transfer | Test a cut and a job-work round trip |
| 6 Tally & reports (3 weeks) | Tally export proven on a copy of your Tally company | Check one month of vouchers |
| 6a Security test (1–2 weeks) | Independent penetration test; fixes | Engage the tester |
| 7 Parallel run (4–8 weeks) | Both systems side by side; daily comparison | Daily checks with Accounts |

Realistic go-live: about May 2027. Expect 3–5 hours a week of your time.
