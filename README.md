# SUMAN STEELS ERP

This is the production ERP for **SUMAN STEELS INDIA LLP**: purchase, stock, sales, money and operations for a tool, alloy and die steel stockist. It feeds TallyPrime.

**Status: Phase 1 (Foundation), step 1.2.** Nothing is live yet. Target go-live is about May 2027, after a parallel run.

## What is here

| Folder | Contents |
|---|---|
| `docs/plan/` | The plan of record: phases, technology, security, costs |
| `docs/blueprint/` | The agreed business rules, numbered, module by module, as reviewed by the owner |
| `docs/data-model/` | Database design notes and open questions |
| `db/schema/` | PostgreSQL schema, one file per step |
| `db/tests/` | Automatic tests, each named after the rule it proves |
| `db/src/` | The migration runner: applies `db/schema/*.sql` in order, each file once |
| `server/` | The server (Node.js, TypeScript, Fastify). Every rule and permission is enforced here or in the database |
| `web/` | The screens (React, TypeScript, Vite) |
| `blueprint/prototype/` | The frozen prototype v4_460, for reference only |
| `AGENTS.md` | What the AI reviewer checks on every pull request |

## How to run (for a developer)

You need Node.js 24 (see `.nvmrc`) and PostgreSQL 16 with a user that can create databases.

```bash
npm ci                                  # install the libraries exactly as locked
cp .env.example .env                    # then put your own local DATABASE_URL in .env

db/tests/run.sh                         # throwaway database → load db/schema → run every rule test
npm run migrate                         # apply db/schema/*.sql to the database in DATABASE_URL

npm run typecheck && npm run lint       # TypeScript and ESLint, all workspaces
npm test                                # Vitest, all workspaces (needs DATABASE_URL)

npm run dev:server                      # http://127.0.0.1:3000/health
npm run dev:web                         # the screens at http://localhost:5173, talking to the server

npm run setup:owner -- --name "Full Name" --email "owner@example.com"
                                        # the first Owner: prints a one-time link (30 minutes) on which
                                        # the Owner sets his own password and 2-step verification
npm run screenshots                     # pictures of every screen with demo users → docs/screenshots/
npm run e2e                             # browser flows on a throwaway _demo database (Playwright)
npm run e2e:record                      # the same, plus screenshots and GIFs → docs/screens/phase2a/
ERP_ENV=demo npm run demo:load          # demo data, only into a database whose name ends in _demo (docs/ops/demo_data.md)
```

All settings come from environment variables (`.env.example` lists them, with placeholders). `.env` is only a local convenience and is never committed. `APP_ENCRYPTION_KEY` protects every user's 2-step secret: on the hosting provider it lives in the secret store, never in the code. `TRUST_PROXY` must equal the number of proxies in front of the server (1 on managed hosting), so the office-only login check sees the real client address and never one a visitor typed into a header.

**Status: Phase 1 (Foundation), step 1.2.** Logins with 2-step verification, users, roles and permissions checked on the server, and the append-only security log are in; see `docs/data-model/auth.md`.

## How changes are checked

Every change comes in as a pull request. GitHub then runs the automatic checks in `.github/workflows/ci.yml` on a fresh machine: it loads the database schema and runs every rule test, checks the types, runs the linter and the unit tests, looks for known weaknesses in the third-party libraries, and scans the whole history for passwords or keys. Each check shows a green tick or a red cross at the bottom of the pull request. An AI reviewer reads the change against `docs/blueprint/` and `AGENTS.md` and leaves comments; it never changes the code itself. Once a month Dependabot opens one pull request with all the small (minor and patch) library updates, and one for the GitHub Actions; a big (major) version comes on its own; a security fix comes at once, without waiting for the month (`docs/ops/dependency_updates.md`). They go through the same checks. The owner merges only when every check is green and every review comment has been answered; the independent reviewer looks at each phase as a whole.

## Rules for everyone working here

- **No passwords, keys or real business data in this repository.** See [SECURITY.md](SECURITY.md).
- **No new features before go-live.** The blueprint is the scope.
- **Every change comes in through a pull request**, with a plain-language summary for the owner.

## Ownership

This repository, and every account the system runs on, is owned by Suman Steels India LLP. It is private.
