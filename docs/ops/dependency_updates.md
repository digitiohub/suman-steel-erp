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

**[EXCEPTION D-PICOMATCH]**. Owner decision, option 2, 18 Nov 2026.

| | |
|---|---|
| Weakness | [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf): picomatch can be made very slow by a specially written file-name pattern ("ReDoS"). Rated high. |
| Why it is allowed | No fixed picomatch exists yet (4.0.7, the newest, is affected). picomatch is used only by development tools: Vite and Vitest (building the screens and running the tests), and the linter typescript-eslint. They use it to find files on the builder's or CI's machine, with patterns we write ourselves. The running server never loads it, and it is not in the screens sent to the browser. |
| Added | 18 Nov 2026 |
| Expires | **18 Dec 2026**. From 19 Dec the check fails again, so it cannot be forgotten. |
| Conditions checked on every run | Only this one weakness, and only on picomatch. Every other high or critical weakness still fails the check. package-lock.json must mark every copy of picomatch as development-only. picomatch must be reached only through Vite, Vitest, @vitejs/plugin-react or typescript-eslint, never through a library the server or the screens run with. If any condition breaks, the check fails. |
| To be removed | When Dependabot brings a fixed picomatch to main. The check then prints a warning, "no longer reported: remove the exception". The builder then deletes it from `tools/audit/auditGate.ts`, its tests and this page. |
| If it expires first | The check turns red. The builder reports whether a fix exists, and the owner decides again: extend it for another short, dated period, or change the tool. |

Moderate and low weaknesses are listed in the check's output but do not fail it, as before. Today
there is one: [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), minimatch,
rated moderate. It affects minimatch versions 7 to 11.0.0. The copy affected here (10.2.6) belongs
to the linter, a development tool. The server's Excel library (exceljs) uses older copies
(3.1.5 and 5.1.9), which this weakness does not cover. A fixed version is already out, so the
monthly Dependabot pull request brings it in.
