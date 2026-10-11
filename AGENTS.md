# AGENTS.md — for AI agents working in this repository

`CLAUDE.md` holds the ground rules for anyone building here: read it first. This file adds what the AI reviewer must check on every pull request.

## Review guidelines

**The specification is `docs/blueprint/`.** Rule references in code, tests and pull requests (C06, L05, P08, RP04 …) must match it: the same reference, the same meaning. A reference that points at the wrong rule, or a rule that is implemented differently from the blueprint, is a finding.

### P1 — serious: the pull request must not be merged until fixed

- A permission check done only in the screens (`web/`) and not on the server (`server/`).
- SQL built by joining strings. Every value goes in as a parameter.
- Any secret, password, key, token or real customer, vendor or financial data in the code, tests, configuration or history.
- A master record or a posted document that can be deleted. They are deactivated or reversed, with a reason.
- A rule changed without a test named after the rule (for example `C06 — Same plant name again is refused`).
- Weights not kept to 3 decimals (P08).
- Stock that can go below zero (RP04).

### P2 — must be fixed, but does not block on its own

- Missing tests.
- Error messages a user would not understand.

### What the AI reviewer does and does not do

- It reviews and comments. It never pushes changes, never approves on the owner's behalf and never merges.
- The owner merges once the automatic checks are green and every review comment has been answered.
