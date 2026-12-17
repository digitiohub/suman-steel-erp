# Logins, 2-step verification, users and roles — design notes

**Status:** Phase 1, step 1.2 · 12 October 2026 · written by Claude, to be checked by the independent reviewer
**Files:** [`db/schema/002_auth.sql`](../../db/schema/002_auth.sql) · tests in [`db/tests/002_auth_test.sql`](../../db/tests/002_auth_test.sql) and `server/test/*.test.ts` · server code in `server/src/auth/`
**Owner's decisions applied (11 Oct 2026):** passwords of at least 8 characters because 2-step verification is compulsory for everyone; idle logout after 60 minutes; office-only login for staff.

---

## In plain words

Every person has one login: their email or a simple user name (letters, digits and dots, such as `ravi` or `cutting1`; email is optional for everyone except the Owner) and a password only they know, plus a 6-digit code from an authenticator app on their phone at every login. Nobody, not even the developer, can read a password: only a scrambled form (argon2id) is stored. The phone's secret is stored encrypted with a key that lives on the server, outside the code.

The Owner creates users on the *Users & roles* screen. Each new user gets a one-time link, valid 48 hours, on which they choose their own password and set up their phone. The very first Owner is created the same way from the command line (`npm run setup:owner`). Users are never deleted; they are disabled with a reason, which logs them out everywhere at once.

What a person may do comes from their roles (Owner, Accounts head, Accounts, Sales, Purchase, Stores & dispatch, Cutting operator, View only). The server checks this on every request; hiding a button is never the protection. There is no role switch (blueprint SC05).

While *office-only login* is on, staff can use the system only from the office's internet addresses. Owners may log in from anywhere, and the Owner can allow a named person to do so for a reason and until a date.

## Tables

| What | Table | Notes |
|---|---|---|
| Users | `app_user` (extended) | email, password hash, encrypted 2-step secret, lockout, disabled reason, "may log in from anywhere" exception |
| Roles and what they may do | `role`, `permission`, `role_permission`, `user_role` | permission keys such as `customer.create`; the Owner role holds all |
| Logged-in sessions | `user_session` | only the SHA-256 of the cookie value; idle and absolute limits applied by the server |
| One-time set-up links | `setup_link` | hashed token; Owner link 30 minutes, user link 48 hours; used once |
| Recovery codes | `recovery_code` | ten per set-up, hashed, each used once |
| Used 2-step windows | `totp_used` | the same code cannot be entered twice |
| Settings | `app_setting` | `office_login`, `session_idle_minutes` (60), `session_absolute_hours` (12) |
| Security log | `security_log` | append-only: who, when, address, device, event |

## Two lines of defence

1. **The server checks first** (`server/src/auth/guard.ts`): every route declares the permission it needs and a test fails if one does not; a request without the permission is refused; the office-only rule runs on every request; sessions time out; five wrong attempts lock the account for 15 minutes and alert the Owner; login and 2-step endpoints are rate-limited per address; state-changing requests must carry the ERP's own Origin.
2. **The database checks again** (`002_auth.sql`):

| The database itself refuses… | Test |
|---|---|
| Deleting a user | Users — a user is never deleted |
| Disabling a user without a reason | Users — disabling a user needs a reason |
| Disabling the last active Owner, or taking the Owner role from them | Users — the last active Owner cannot be disabled / cannot lose the Owner role |
| Changing or deleting a security-log record (trigger), and the application role has no such privilege | Security log — UPDATE / DELETE / TRUNCATE is refused; the application role has no UPDATE/DELETE privilege |
| Switching office-only login on with an empty list, or emptying the list while it is on | Office-only login — cannot be switched on with an empty list / the list cannot be emptied while it is on |
| A "may log in from anywhere" exception without a reason | Office-only login — an exception needs a reason |
| Recording the same 2-step window twice | 2-step — the same time window cannot be recorded twice |

The application should connect to PostgreSQL as a login role that is a member of `erp_app` (created by `002_auth.sql`). That role can add to the security log but can never change it.

## Settings the server reads from the environment

| Variable | Meaning |
|---|---|
| `APP_ENCRYPTION_KEY` | 32 random bytes, base64; encrypts each person's 2-step secret. Kept in the host's secret store, never in the code. Losing it means every user must set up 2-step verification again. |
| `APP_URL` / `APP_ORIGINS` | The web app's address, used in set-up links and as the only origin allowed to make changes |
| `TWO_STEP_LOGIN` | `on` (default) or `off`. Off: password alone logs in. See the section below. |
| `TRUST_PROXY` | How many proxies sit in front of the server (0 locally, 1 on managed hosting), so the real client address is read from the provider's `X-Forwarded-For` header for the office-only check and never from a header a visitor could forge |

## Left for later

- ~~Phase 1, step 1.3 — the "What each role may do" screen~~ **Done in step 1.3.** `003_role_permissions.sql` holds the owner-approved table of 12 Oct 2026 ([`docs/security/role_permissions.md`](../security/role_permissions.md)); a test compares the database with that file on every run, so they cannot drift apart. The screen (Owner only, `role.manage`) shows the 45 permissions grouped as in the table; the Owner column is fixed; every change is written to the security log with before and after and applies on the next request. Owners (three) see the alerts (`alerts.view`); any Owner may approve, including their own action — the maker–checker helper exempts Owners.
- ~~A screen to change the idle and absolute session limits~~ **Done in step 1.3b** (*Session limits*, Owner only, 15–240 minutes / 4–24 hours).
- Showing the Owner's alerts by WhatsApp or email (the *Alerts* screen is done in step 1.3).
- ~~The tamper-proof audit trail for business documents, financial years and document numbering~~ **Done in step 1.3b**: see [`audit_numbering.md`](audit_numbering.md).

## Reset login and enable again — team request, 30 Nov 2026 [PENDING users-30nov]

**Awaiting the Owner's confirmation.** Asked for by the team after the first Coolify deployment. Not in the blueprint; built so that it can be changed or switched off in one place (`server/src/routes/users.ts`, `web/src/screens/UsersRoles.tsx`).

- **Reset login** (*Users & roles* → Manage). For someone who already has a password and has forgotten it. The Owner enters his own current 2-step code; at once the person's password, 2-step and recovery codes stop working and they are logged out everywhere; the Owner gets a new one-time set-up link (48 hours) on which the person chooses a new password and sets up their phone again. Nobody can reset their own login. Security log: `login_reset`, then `setup_link_issued`.
- **Enable user** (*Users & roles* → Manage, on a disabled user). The Owner gives a reason; the person logs in again with their own password and 2-step and the same roles as before. Security log: `user_enabled` with the reason (the earlier `user_disabled` entry stays). Users are still never deleted.
- Tests: `server/test/users.test.ts` ("Users — a disabled user can be enabled again …", "Users — resetting a login needs the Owner's own code …") and `tools/e2e/users.spec.ts`.

## Edit a user's details — team request, 4 Dec 2026 [PENDING users-4dec]

**Awaiting the Owner's confirmation.** Asked for by the team on the live system. Not in the blueprint; built in one place (`PUT /users/:id/details` in `server/src/routes/users.ts`, the *Details* section of *Users & roles* → Manage).

- The Owner (`user.manage`) corrects a user's **full name, email and user name**. Same checks as adding a user: at least one of email or user name; user name 2–40 letters, digits or dots; an Owner keeps an email; an email or user name already used by someone else is refused.
- The person logs in with the new email or user name at once; their password, 2-step and sessions are unchanged.
- Security log: `user_details_changed` with the values before and after. Saving the same values again logs nothing.
- Tests: `server/test/users.test.ts` ("Users — the Owner can correct a user's name, email and user name …", "Users — editing details is refused …").

## Set-up links last 48 hours — team request, 8 Dec 2026 [PENDING users-8dec]

**Awaiting the Owner's confirmation.** The team found new users' links stopping too soon. A user's set-up link (new user, new link, reset login) now works for **48 hours** instead of 24 (`USER_SETUP_LINK_HOURS` in `server/src/auth/flows.ts`); the first Owner's command-line link stays 30 minutes. The screen shows the exact time a link stops working. A link that no longer works now says why: **replaced by a newer link** (only the latest works), **already used** (the password is set: log in), or **expired**. Still one use, still one live link per person, and the Owner never sees or sets anyone's password.

## 2-step login switched off until production — client request, 17 Dec 2026 [PENDING twostep-17dec]

**Goes against the plan of record** (`Production_Rebuild_Plan.md`: 2-step is compulsory for the owner, accounts and approvers) **until the production build.** The client asked for 2-step login to be off for every account now and on again for production. One setting does it: `TWO_STEP_LOGIN=off` (the Coolify deploy file defaults to `off`; the code and `.env.example` default to `on`). While off, the server accepts a password-only session on every screen (`server/src/auth/guard.ts`), the screens skip the 2-step set-up and code pages, and changing your own password needs no code. Nothing is deleted: secrets, recovery codes and the 2-step routes stay. Sessions made while it is off are still marked "no code entered", so **setting `TWO_STEP_LOGIN=on` asks everyone for a code at their next screen**, and anyone who never set up the app is taken to the set-up page. Tests: `server/test/twoStepOff.test.ts`.
