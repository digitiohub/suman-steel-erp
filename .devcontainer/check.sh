#!/usr/bin/env bash
# CI: after `devcontainer up`, the DEMO preview must be running on demo data and ready for
# the Owner's first login. Run inside the container.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-env.sh"
cd "$DEMO_ROOT"
fail() { echo "FAILED: $*" >&2; exit 1; }

health="$(curl -fsS "http://127.0.0.1:${DEMO_WEB_PORT}/health")" || fail "the health check did not answer"
echo "health: $health"
[ "$health" = '{"status":"ok","database":"reachable","demo":true}' ] || fail "the health check is not ok on a demo server"

curl -fsS -H 'accept: text/html' "http://127.0.0.1:${DEMO_WEB_PORT}/" | grep -q '<div id="root">' || fail "the web app did not load"
grep -lq 'DEMO — never enter real customer, vendor or price data here' web/dist/assets/*.js || fail "the DEMO banner is not in the screens"

[ "$(psql -d "$DEMO_DB" -tAc 'SELECT current_database()')" = "suman_erp_demo" ] || fail "the database is not the _demo one"
[ "$(psql -d "$DEMO_DB" -tAc 'SELECT count(*) > 0 FROM erp.demo_rows()')" = "t" ] || fail "no demo data"

link="$(bash .devcontainer/owner-link.sh)"
echo "$link" | grep -Eq "${APP_URL}/setup/[A-Za-z0-9_-]+" || fail "no set-up link for DEMO Owner"
echo "The DEMO preview started, answered its health check and printed the Owner's set-up link."
