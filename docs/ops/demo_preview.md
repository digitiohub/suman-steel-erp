# The DEMO preview — try the ERP in your browser

You can open the ERP in your own browser with one click, without installing anything. It runs on GitHub's computers (GitHub Codespaces) and holds **DEMO data only**: invented customers and vendors whose names start with "DEMO".

> **The rule: DEMO data only.** Never type a real customer, vendor, bank account, price or rate into the preview. An orange banner on every screen reminds you: *"DEMO — never enter real customer, vendor or price data here"*. It cannot be turned off on the preview, and it never appears on the test or live server.

The picture strip [`demo_preview/opening-the-preview.png`](demo_preview/opening-the-preview.png) shows every step below, one screenshot per step.

## Open it

1. On GitHub, open the repository **naitulshah/suman-erp**.
2. Click the green **Code** button → the **Codespaces** tab → **Create codespace on main**.
   (To try a change that is not merged yet, first choose its branch at the top left, then create the codespace.)
3. Wait. The first time takes a few minutes: GitHub prepares the machine, then the preview starts the database, loads the DEMO data, and starts the ERP. A code editor opens in your browser; leave it open.
4. A second browser tab opens on the ERP's login page, with the orange DEMO banner. (If your browser blocked the new tab: in the editor, click **Ports** at the bottom, then the globe icon next to "SUMAN ERP (DEMO)".)

## Log in the first time

1. Go back to the editor tab. The terminal at the bottom ends with:
   *"First login — open this one-time link to set your own password and 2-step verification"*, then a link.
2. Hold **Ctrl** (on a Mac **Cmd**) and click the link. It starts with `https://` and ends in `.app.github.dev/setup/…`, the same address as the ERP tab. It works once, within 30 minutes.
3. Choose your own password and type it twice. It must not contain your name or "suman".
4. Scan the QR code with the authenticator app on your phone (Google Authenticator or Microsoft Authenticator), type the 6-digit code, and keep the recovery codes.
5. You are in as **DEMO Owner**. Next time, log in with **owner@example.test**, your password and the code from your app.

If the link has expired, close the editor tab and open the codespace again (step "Open it again" below): a fresh link is printed.

### If a save is refused

If a page says *"This request did not come from the ERP itself and was refused."*:

1. In the same browser tab, change the end of the address to `/demo/diagnostics` (for example `https://<your codespace>-5173.app.github.dev/demo/diagnostics`) and press Enter. No login is needed.
2. The page says whether saving from this address is accepted, and shows what the ERP received. Take a screenshot and send it to the developer. It shows no password, code or key.
3. On the DEMO preview the refusal message itself also says which address the request claimed to come from, and which address the preview accepts.

![The connection check page](demo_preview/diagnostics-page.png)

This page exists only on the DEMO preview; the test and live servers do not have it.

No password or 2-step secret is ever stored in the repository. Each codespace makes its own secret key the first time it starts, and keeps it only inside that codespace.

## Add demo users for the other roles

To see what Sales, the Accounts head or Stores see:

1. Menu **Users & roles** → *Add a user*. Type an invented name starting with "DEMO" (e.g. "DEMO Sales Two") and a user name (e.g. `demo.sales2`), tick the role, and click **Add user and make a set-up link**.
2. Open that link in a **private (incognito) window**, so you stay logged in as the Owner in your normal window. Set a password and 2-step verification for that demo user, on your phone, the same way.
3. Log in as that user in the private window, and compare.

## Stop it

The preview stops by itself after 30 minutes without use. To stop it at once: on GitHub, click your picture (top right) → **Your codespaces** → the **…** next to the codespace → **Stop codespace**.

## Open it again

**Your codespaces** → click the codespace's name. Your DEMO data, users and passwords are still there. The terminal shows the login address again.

## Delete it

**Your codespaces** → **…** → **Delete**. Everything in it is gone: the DEMO data, the demo users, their passwords. Delete it when you have finished trying; you can always create a new one.

## Free hours

A personal GitHub account includes a free monthly allowance: 120 core-hours, which is **60 hours** of this preview (it uses the smallest, 2-core machine), and 15 GB of storage. A stopped codespace uses no hours but still uses storage; a deleted one uses neither. GitHub shows what you have used under **Settings → Billing and plans**. If the free hours run out, codespaces stop until the next month unless a spending limit has been set; it is 0 unless you change it, so you are never charged by surprise.

## What it is, technically (for the reviewer)

- `.devcontainer/` — Ubuntu 24.04 with PostgreSQL 16 (from Ubuntu's archive) and Node.js 24 (nodejs.org, checksum checked); smallest machine (`hostRequirements.cpus: 2`).
- `start.sh` runs at every start: starts PostgreSQL inside the codespace (local socket only, no password), creates `suman_erp_demo`, runs the migrations, runs `npm run demo:load` once (with `ERP_ENV=demo`, so both locks of the demo loader hold), builds the screens, starts the server and the web app on port 5173, waits for `/health`, then runs `owner-link.sh`.
- The web address: in a codespace the server works it out itself from `CODESPACE_NAME` and `GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN` (`codespaceWebOrigin` in `server/src/config.ts`): `https://<codespace>-5173.app.github.dev`. That one address is used both for the set-up link and as the only origin allowed for every state-changing request (login, set-up link, password, 2-step, and every other POST, PUT and DELETE). If a start-up command runs without those two variables, `demo-env.sh` reads just those two lines from the codespace's own `/workspaces/.codespaces/shared/.env`. Only a demo server does this; dev, test and live accept only their configured `APP_URL`/`APP_ORIGINS`.
- The Codespaces port forwarding is reported to rewrite the browser's `Origin` header to `https://localhost:<port>`. That is why, on a demo server only, the origin check (`server/src/originCheck.ts`) also accepts a request the browser itself marks `Sec-Fetch-Site: same-origin`, or whose `Referer` is the allowed address. It always refuses `Sec-Fetch-Site: cross-site` or `same-site`. On a demo server every state-changing request is logged as "DEMO origin check" in `.devcontainer/.local/server.log`, with the route pattern (never the address itself), Origin, Referer origin, Sec-Fetch-Site, Host, X-Forwarded-Host, X-Forwarded-Proto, the allowed list and the verdict. `/demo/diagnostics` shows the same for a request from the page (POST, exempt from the check, 404 on any other server).
- `owner-link.sh` runs the existing `npm run setup:owner` for "DEMO Owner" and prints the one-time link; when a window is opened on the codespace it shows the link again, or a fresh one if it has expired, or says the Owner is already set up.
- The encryption key for 2-step secrets, the logs and the last link live in `.devcontainer/.local/`, which git ignores.
- The banner comes from the server: `/health` answers `"demo": true` only when `ERP_ENV=demo`.
- CI job **DEMO preview starts (devcontainer)** builds the container with the Dev Containers command line, lets `start.sh` run, then `check.sh` checks the health check, the DEMO banner, the `_demo` database and its demo data, and the Owner's set-up link. It then restarts the preview as a codespace (name in the environment) and, with `check-owner-setup.mjs`, completes the Owner's whole first login through the forwarded address, with `Origin` rewritten to `https://localhost:5173` as Codespaces is reported to do, after checking through `/demo/diagnostics` that the web app's proxy delivers Host, Origin, Referer and Sec-Fetch-Site unchanged: set-up link, own password, 2-step enrolment with the secret the ERP generates for that run, log out, log in. Each step is also sent from another origin and must be refused. Last, it restarts with the name only in a settings file and checks that just that address is accepted.
