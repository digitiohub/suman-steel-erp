# Library updates (Dependabot)

The ERP is built on free, widely used libraries (React for the screens, Playwright for the browser
tests, and so on). Their makers fix bugs and weaknesses from time to time. Dependabot, a GitHub
robot, watches for new versions and opens a pull request to take them in. Set up in Step D1
(17 Nov 2026); the settings are in `.github/dependabot.yml`.

## What arrives, and when

| What | When | What to do |
|---|---|---|
| **Small updates** (minor and patch: bug fixes, small improvements) | One pull request a month for the libraries, one for the GitHub Actions | Ask the builder to check it. If every check is green, it can be merged. |
| **Big updates** (major version: may change how things work) | One pull request each, monthly | Do **not** merge. Ask the builder what it changes and when to do it. |
| **Security fixes** | As soon as a weakness is published | Ask the builder to look at it the same week. |

Security fixes need one switch in GitHub, which only the owner can turn on:
**Settings → Code security → Dependabot security updates → Enable** (and "Dependabot alerts"
above it). Without it, a security fix waits for the monthly pull request.

## Waiting on purpose

**TypeScript 7** (offered in pull request #4, Oct 2026). TypeScript is the tool that checks the
code for mistakes before it runs; it is not part of the running ERP. Version 7 is a rewrite that
checks the same code about ten times faster (here: about 2 seconds instead of 22). Our code already
passes its checks unchanged.

It cannot be taken yet: the linter (typescript-eslint, which checks the code style and common
mistakes) does not work with TypeScript 7. Even its newest version (8.73.0, Nov 2026) accepts
TypeScript only up to 6.0, and with 7 the installation itself stops ("Conflicting peer
dependency"). Forcing it would turn off the linter, which is one of the checks every change
must pass.

When typescript-eslint announces support for TypeScript 7, the builder makes one pull request
that moves both together, runs every check, and removes `[PENDING D1-TS7]` from this page. That is
expected to be a small change (no code changes were needed in the trial). Until then Dependabot
keeps offering the major update; it can be left open or closed. **[PENDING D1-TS7]**

## Allowed for a short time, on purpose

The check "Known weaknesses in third-party libraries" fails whenever a library we use has a
published weakness rated high or critical. Very rarely, the owner allows **one named weakness for a
fixed time**, when there is no fix yet and the running ERP is not exposed to it. The list is in
`tools/audit/auditGate.ts`, and tests cover each item (`server/test/auditGate.test.ts`).

**None today.**

**Ended: EXCEPTION D-PICOMATCH** (owner's decision of 18 Nov 2026, until 18 Dec 2026). The weakness in picomatch, a
development tool, is no longer reported, so the exception was removed on 19 Dec 2026, as agreed.

**Taken in on 19 Dec 2026**, because the check found new published weaknesses:

| Library | What it does here | Change |
|---|---|---|
| vite | Builds the screens; development only | 8.3.4 → 8.3.8 |
| cross-spawn | Starts other programs; development only | 7.0.6 → 7.1.2 |
| ws | Talks to the test browser; development only | 8.22.0 → 8.23.4 |
| unzipper | Comes with the Excel library (exceljs) on the server | 0.10.14 → 0.12.5, set in `package.json` › `overrides`, because exceljs itself has no new version. The weak part (unpacking an archive into a folder) was never used by the ERP. |

Moderate and low weaknesses are listed in the check's output but do not fail it, as before. The monthly Dependabot
pull request brings their fixes in.
