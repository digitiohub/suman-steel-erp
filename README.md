# SUMAN STEELS ERP

This is the production ERP for **SUMAN STEELS INDIA LLP**: purchase, stock, sales, money and operations for a tool, alloy and die steel stockist. It feeds TallyPrime.

**Status: Phase 0 (Blueprint).** Nothing is live yet. Target go-live is about May 2027, after a parallel run.

## What is here

| Folder | Contents |
|---|---|
| `docs/plan/` | The plan of record: phases, technology, security, costs |
| `docs/blueprint/` | The agreed business rules, numbered, module by module, as reviewed by the owner |
| `docs/data-model/` | Database design notes and open questions |
| `db/schema/` | PostgreSQL schema, one file per step |
| `db/tests/` | Automatic tests, each named after the rule it proves |
| `blueprint/prototype/` | The frozen prototype v4_460, for reference only |

## Rules for everyone working here

- **No passwords, keys or real business data in this repository.** See [SECURITY.md](SECURITY.md).
- **No new features before go-live.** The blueprint is the scope.
- **Every change comes in through a pull request**, with a plain-language summary for the owner.

## Ownership

This repository, and every account the system runs on, is owned by Suman Steels India LLP. It is private.
