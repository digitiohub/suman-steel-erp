# SUMAN STEELS ERP — Production Rebuild: Plan of Record

**Decided:** 29 September 2026 · **Security section added:** 30 September 2026 · **Progress updated:** 7 October 2026 · **Owner:** Naitull Shah · **Builder:** Claude

## The decision

Rebuild the SUMAN STEELS INDIA LLP ERP as a production system on a real database and server, built with Claude, using prototype **v4_460** (md5 `2617a49f88227b6ed938bf1f6977dd4d`) as the frozen blueprint.

- **No new features until the system is live.** The prototype defines the scope. Anything new goes on a list for after go-live.
- **TallyPrime remains the books of account.** The new system feeds Tally; it does not replace it.
- The Odoo and Zoho RFPs remain useful as a price benchmark and as a fallback.

## Progress

### Phase 0 — Blueprint (closing: waiting for the reviewer's sign-off)

| Item | Status, 7 Oct 2026 |
|---|---|
| GitHub repository `naitulshah/suman-erp` (private, owned by Suman Steels) | Created by the owner |
| Starter files: README, CLAUDE.md (rules for every Claude session), SECURITY.md, .gitignore | Uploaded by the owner |
| Frozen prototype v4_460 in the repository | **Verified 3 Oct 2026**: `SUMAN_STEELS_PV_v4_460.zip` in `blueprint/prototype/`; dashboard MD5 matches `2617a49f…`; all 117 files match the zip's checksum list; zip SHA-256 `885a5076…75e5` recorded |
| Blueprint review | **Complete, 7 Oct 2026.** All 375 rules in 7 groups marked and confirmed by the owner (see `docs/blueprint/README.md`) |
| Masters database design, draft 2 | Updated for 3-decimal weights (P08) and bar numbers in the owner’s format (P01); no pending marks left; 104 automatic tests pass. Challan = invoice number continuing across years (L05, I05) is built with numbering in Phase 1 |
| Build approach, tools and support | Written — `Build_Approach_and_Support.md` |
| Independent reviewer | Brief and job post ready (`Reviewer_Brief.md`); owner engaging now. Their sign-off closes Phase 0 |
| Tally connection (TL01) | **Decided 7 Oct 2026: automatic.** A small connector on the office Tally computer posts entries every few minutes; the daily file stays as a backup. Adds about 2–3 weeks to Phase 6 |

**How each review round works (agreed 4 Oct 2026):** after the owner finishes a group, Claude writes the marks and notes into the blueprint and republishes the *ERP Blueprint Review* page. At the top, the page lists what is waiting for the owner in each group. Lines Claude wants checked specially carry a red **Look into this** note: a clash with another rule, a legal point, or a risk in the owner's choice.

**How the work is done from here:**

- Code is written in Claude Code sessions connected to the GitHub repository, through the Claude GitHub App installed on that repository only.
- Every change arrives as a pull request with a plain-language summary.
- The review page and this project hold the owner's decisions.

## Why the prototype cannot simply be given a database

Measured on v4_460:

- One sales invoice costs ~3,724 bytes of browser storage; ~4.46 MB of space remained.
- At 550 invoices + 250 purchases a month the storage fills in about **1.5 months** — about **2 weeks** counting the challans, orders, GRNs and bills each one creates.
- The data arrays are referenced in **2,035 places** across 164,096 lines, through **12 separate save functions** with no shared data layer.
- The code reads data synchronously from memory. A server database is asynchronous. Converting that is a rebuild, not an attachment.
- Approval rights in the prototype are checked **in the browser**, which a user can bypass. In production every permission is enforced **on the server**.

**What carries over:** every business rule, every calculation, the screen designs and workflows, the data structures, and the test scenarios with their expected results.
**What is new:** the database, the server, user logins, security, the audit trail, backups, and the code structure.

## Volumes the system must handle

| | Per month |
|---|---|
| Sales invoices | 500–600 |
| Purchases | 200–300 |
| Users | 6–10, at the same time |

## Technology

| Part | Choice | Why |
|---|---|---|
| Database | PostgreSQL | Industry standard; many users at once without overwriting each other; easy to hire for |
| Server | Node.js + TypeScript | Same language as the prototype, so the business rules port most directly |
| Screens | React + TypeScript | Most widely known in India; rebuilt from the prototype screens |
| Hosting | Managed cloud, India region | The provider keeps the server running, patched and backed up |
| Code | GitHub repository owned by Suman Steels | Full history; any developer can take it over |

## Phases

| # | Phase | Contents | Checkpoint the owner tests | Est. |
|---|---|---|---|---|
| 0 | Blueprint | Freeze v4_460; data model; rule and test catalogue; security design; GitHub repository | Owner reads summary; reviewer signs off | 1–2 wks |
| 1 | Foundation | Database, logins with two-step verification, server-side roles, tamper-proof audit trail, encryption, backups with a separate copy, log retention, alerts, company/FY/numbering | Two people logged in at once on two computers; a blocked user cannot get in; one backup restored | 3–4 wks |
| 2 | Masters | Customers, vendors, products, HSN/tax, ledgers, transporters. Claude builds the import screen; **the owner runs the import of real data** | Real masters present and searchable | 2 wks |
| 3 | Purchase & stock | PR → PO → GRN → PV; bar-level stock with heats; weight rule; rate bases; partial receipt; freight and landed cost | RFP worked examples **B12** and **B17** pass | 5–6 wks |
| 4 | Sales & money | Quotation → SO → DC → invoice; receipts; vendor payments; outstanding | One job followed from quotation to payment | 5–6 wks |
| 5 | Operations | Cutting and remnants; job work; branch transfer; complaints and returns | RFP worked example **B7** passes | 3–4 wks |
| 6 | Tally & reports | Automatic Tally connector on the office Tally computer (TL01), with the daily file as backup; proven against a **TEST copy of the real Tally company** (TL03); GST and register reports | One month of vouchers posts cleanly into the TEST company and matches the real books | 5–6 wks |
| 6a | Security test | Independent penetration test (VAPT); fix findings; full restore drill | Test report with all serious findings closed | 1–2 wks |
| 7 | Parallel run | New system alongside the current process; daily comparison | A full month where the numbers match | 4–8 wks |

**Estimated total:** about 6½–7½ months to build and test (including the automatic Tally connector), plus 1–2 months running side by side. Realistic go-live: **May 2027** — which coincides with full DPDP enforcement, so the system goes live already compliant.

## Security

No system can be made unhackable. The aim is three things: make it hard to get in, limit the damage if someone does, and be able to recover everything.

### The real threats, most likely first

1. Stolen, weak or shared passwords — phishing emails, fake invoices, sticky notes, one login shared by several staff
2. A former employee who still has access
3. Data lost with no working backup — ransomware on an office PC, accidental deletion, a provider failure
4. Someone inside altering records — an invoice changed, stock written off, a rate edited after approval
5. A server set up carelessly — for example the database left reachable from the internet
6. A weakness in the code itself

### Controls

**Getting in**
- One login per person; no shared accounts. The prototype's demo role switch does not exist in production.
- Passwords stored scrambled (hashed) — nobody, including the developer, can read them.
- Two-step verification (authenticator app) — compulsory for the owner, accounts, and anyone who can approve or post.
- Account locks after repeated wrong passwords; automatic logout when idle.
- A leaver is disabled with one click, the same day.
- Option: logins allowed only from the office internet connection and named phones.

**Limiting what each person can do**
- Roles enforced **on the server**, not by hiding buttons on screen.
- Maker–checker on purchase bills (RFP B34–B35); nobody approves their own work.
- Posted documents locked; changes only through an amendment with a reason and a second approver (RFP B36–B37).
- **Tamper-proof audit trail** — who did what, when, from which device, with old and new values. It cannot be edited or deleted, including by the owner.
- Alerts to the owner for sensitive actions: stock written off, a rate changed after the PO, an invoice cancelled, bulk export or deletion.

**The server and database**
- The database is never reachable directly from the internet; only the application can reach it.
- Encrypted in transit (HTTPS) and at rest.
- Hosted in India with a managed provider who applies security patches.
- Passwords and keys held in the host's secret store — never in the code or on GitHub.
- System clocks synchronised to Indian time servers; logs retained 180 days.

**The code**
- Standard protection against form-field attacks (SQL injection, cross-site scripting) built in from the first line.
- Every request re-checks the user's permission on the server.
- Automatic scanning of third-party libraries for known weaknesses.
- Security review by the independent reviewer at every phase.
- Professional penetration test (VAPT) before the parallel run.

**Backups and recovery**
- Automatic daily backups plus point-in-time recovery.
- A second, locked copy held separately, so a compromised account or ransomware cannot delete both.
- Posted financial records are never permanently deleted within the GST retention period.
- A restore test every quarter, not just once.
- A written one-page incident plan: who to call, how to lock everyone out, how to restore.

### Claude and the business's data

- Claude builds and tests using demo data only. Live customer, vendor and financial data never needs to pass through Claude — the owner loads it through the import screen straight into Suman Steels' own database.
- Claude never holds passwords or keys. The code in GitHub contains no secrets.

### What the owner must do

- Turn on two-step verification on the Gmail, GitHub, hosting and domain accounts. These are the keys to everything — password resets go to that Gmail.
- Never share logins; never send passwords by WhatsApp or email.
- Disable leavers the same day.
- Keep office computers updated with antivirus; treat unexpected invoices, payment-change requests and attachments with suspicion.
- Keep the quarterly restore test in the calendar.

### Legal position in India (to be confirmed with the CA or an advocate)

- **DPDP Act 2023 and Rules** (notified 14 November 2025): the ERP holds personal data — contact persons' names, phone numbers and emails, and staff logins. Full enforcement from **May 2027**. Obligations include reasonable security safeguards, breach notification, and not keeping personal data longer than needed. Maximum penalty ₹250 crore for the most serious failures.
- **CERT-In directions (April 2022):** cyber incidents reported within **6 hours**; system logs kept **180 days**; clocks synchronised to NIC/NPL time servers. Applicability to a firm of this size to be confirmed; built to regardless, at no extra cost.
- **GST, CGST Act s.36:** accounts and records retained **72 months** from the due date of the annual return — roughly seven to eight years of data from the transaction date.

## Safeguards — non-negotiable

1. **An independent technical reviewer** — a freelance developer for a few hours at the end of each phase, reviewing code, security and backups. The owner is not technical and should not have to take Claude's word for quality.
2. **Managed hosting with automatic daily backups and a separate locked copy**, with restores actually tested.
3. **An independent penetration test** before the parallel run.
4. **Parallel run before switch-over.** The current process is not retired until a full month reconciles.

## Division of work

**Claude:** designs the data model and security controls, writes the code, writes and runs the automated tests, explains each checkpoint in plain language, and flags slippage early.

**Owner:** creates and owns every account (GitHub, hosting, domain) and enters all passwords and payment details personally; turns on two-step verification everywhere; runs the import of real data; tests each checkpoint; makes business decisions; engages the reviewer and the penetration tester. Roughly 3–5 hours a week.

**Important:** Claude works in a temporary cloud workspace that is cleared when idle. From Phase 0 onwards all code lives in the GitHub repository, never only in that workspace. Keep `SUMAN_STEELS_PV_v4_460.zip` safe — it holds the complete prototype, layers and tests.

## Indicative costs

| Item | Estimate |
|---|---|
| Managed PostgreSQL | from ~$15/month (~₹1,300), single node; ~$60/month (~₹5,100) with a standby copy |
| Complete hosting incl. separate backup copy | roughly ₹3,000–7,000/month — confirmed in Phase 1 |
| Domain | ~₹1,000/year |
| Technical reviewer | ~$20–52/hour mid-level (~₹1,700–4,400); ~30–40 hours across the project |
| Penetration test (VAPT) | ~₹40,000–1,50,000, once before go-live; a ₹10–15k quote is usually only an automated scan |
| Claude | existing subscription |

Sources: DigitalOcean managed PostgreSQL pricing documentation; SecondTalent India freelance rate survey 2026; India Briefing DPDP timeline; Treelife on CERT-In directions; CGST Act s.36 (knowyourgst.com); Tranquility Cybersecurity VAPT cost guide 2026.
