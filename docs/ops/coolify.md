# Deploying on Coolify

The ERP runs as two containers behind Coolify's own proxy, with PostgreSQL as a separate Coolify database. Files: `docker-compose.coolify.yml`, `Dockerfile.api`, `Dockerfile.web`, `deploy/make-nginx-conf.mjs`. Tested 27 Nov 2026 on a fresh database: migrations apply, `/health` says `"demo":false`, screens and files are served, API calls pass through nginx, a POST from a foreign origin is refused.

## Pieces

| Piece | What it is |
|---|---|
| **web** (public, port 80) | nginx: serves the built screens and passes every API address to **api**. The list of API addresses is generated from `web/vite.config.ts` at build time, so it never drifts. |
| **api** (internal, port 3000) | Node server. On every start it runs the migrations (safe to repeat; a changed old migration is refused), then starts. |
| **PostgreSQL 16** | A Coolify database resource, never opened to the internet. |

## Settings (Coolify environment variables on the compose resource)

| Name | Value |
|---|---|
| `DATABASE_URL` | the database's **internal** URL from Coolify |
| `APP_ENCRYPTION_KEY` | 32 random bytes in base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Keep a copy in the password manager: without it nobody's 2-step secret can be read |
| `APP_URL` | the exact public address, `https://erp.your-domain` (no slash at the end). The server refuses every change that does not come from this address |
| `ERP_ENV` | `test` for the first dry run, then `live`. Both refuse to start if any DEMO row is in the database |
| `TWO_STEP_LOGIN` | `off` until the production build (client, 17 Dec 2026): password alone logs in. **Set `on` for production.** Turning it on asks everyone for a code at their next screen; people who never set up the app are asked to set it up |
| `TRUST_PROXY` | `2` (Coolify's proxy + nginx). Never more than there are: a wrong number lets a visitor fake the address that the office-only login checks |

## Known limits to close before go-live (for the reviewer)

- **The database user.** The server connects as the database owner. The restricted role `erp_app` made in migration 002 is **not usable yet**: assigning a user's roles needs `DELETE` on `user_role`, which `erp_app` lacks (found 27 Nov 2026 by running the server as a member of it). The audit log is still protected by triggers that refuse any change, but the database-level least-privilege layer of the plan needs its grants completed and tested (Phase 6a).
- **Backups and the second copy** are set up in Coolify (below) and must be restore-tested.
- **Logs:** Coolify keeps container logs for a limited time. The plan asks for 180 days: send them to a log service or archive them.
