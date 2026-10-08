# Independent technical reviewer — brief and job post

## Why

Claude writes the code for the new SUMAN ERP. The owner is not technical, so an independent developer checks the work at the end of each phase. This is like an outside auditor checking the books.

## Job post (ready to use)

> **Part-time code and security reviewer for a custom ERP (PostgreSQL · Node.js/TypeScript · React)**
>
> Suman Steels India LLP, a tool and alloy steel stockist in Mumbai, is building its own ERP. The code is written with an AI coding assistant, in a private GitHub repository, from a detailed written specification (375 business rules, all confirmed by the owner).
>
> We need an experienced developer to review the work at the end of each phase: about 3–5 hours per phase, 8 phases over roughly 7 months. After go-live, we need a few hours a month, plus emergency support.
>
> You will review:
> - database design and migrations (PostgreSQL)
> - server code and access control: every permission enforced on the server
> - security (login, two-step verification, secrets handling, OWASP top 10)
> - backups and restore
> - automated tests
> - each phase’s plain-language summary to the owner
>
> You give a short written report: OK to proceed, or the list of issues to fix.
>
> Must have: 5+ years with PostgreSQL and Node.js/TypeScript in production; experience with business or accounting software; clear written English or Hindi. Nice to have: GST/e-invoice, TallyPrime integration, AWS/Azure/DigitalOcean.
>
> Please send: two examples of systems you have reviewed or built, your hourly rate, and your availability.

## Where to look

- Freelance sites such as Upwork or Toptal (filter for India).
- LinkedIn, searching “PostgreSQL Node.js freelance Mumbai”.
- Referrals from your CA, your Tally partner, or other business owners who have had custom software built.

## Interview questions

1. How would you check that a user without permission cannot approve a payment, even by calling the server directly?
2. What would you look for in a database design to make sure two people saving at the same time cannot overwrite each other?
3. How do you verify that a backup can really be restored?
4. Have you reviewed code you did not write? What did you find?
5. What would make you say “do not go live”?

## First assignment (Phase 0 sign-off, about 3–4 hours)

Read and comment on:

1. `docs/plan/Production_Rebuild_Plan.md` — phases, technology, security.
2. `docs/blueprint/` — the rules, skimmed for anything technically risky.
3. `docs/data-model/masters.md` and `db/schema/001_masters.sql` — the first database design. Run `db/tests/run.sh` (104 tests).
4. `CLAUDE.md` and `SECURITY.md`.

Deliverable: one page — agree, or concerns to resolve before Phase 1.

## Budget

About ₹1,700–4,400 an hour for mid-level freelance rates (from the plan), and about 30–40 hours over the whole project. Agree a fixed fee per phase if possible.

## Access

- Give read access to the GitHub repository only: Settings → Collaborators → add their GitHub name, role “Read”.
- Remove it when the work ends.
- Never share your own passwords.
