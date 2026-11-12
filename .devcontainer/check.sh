#!/usr/bin/env bash
# CI: after `devcontainer up`, the DEMO preview must be running on demo data, and the Owner's
# first login must work through a codespace's forwarded address. Run inside the container.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-env.sh"
cd "$DEMO_ROOT"
fail() { echo "FAILED: $*" >&2; exit 1; }
web="http://127.0.0.1:${DEMO_WEB_PORT}"

echo "== 1. As started by devcontainer up"
health="$(curl -fsS "$web/health")" || fail "the health check did not answer"
echo "health: $health"
[ "$health" = '{"status":"ok","database":"reachable","demo":true}' ] || fail "the health check is not ok on a demo server"
curl -fsS -H 'accept: text/html' "$web/" | grep -q '<div id="root">' || fail "the web app did not load"
grep -lq 'DEMO — never enter real customer, vendor or price data here' web/dist/assets/*.js || fail "the DEMO banner is not in the screens"
[ "$(psql -d "$DEMO_DB" -tAc 'SELECT current_database()')" = "suman_erp_demo" ] || fail "the database is not the _demo one"
[ "$(psql -d "$DEMO_DB" -tAc 'SELECT count(*) > 0 FROM erp.demo_rows()')" = "t" ] || fail "no demo data"
# Phase 2b2: the new screens' data reaches the server through the preview (a 401 from the server, not the app page), and the demo grades and products are there.
for p in /products /grades /shapes /materials /grade-equivalents/waiting; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H 'accept: application/json' "$web$p")" = "401" ] || fail "$p does not reach the server through the preview"
done
[ "$(psql -d "$DEMO_DB" -tAc 'SELECT count(*) >= 7 FROM erp.product')" = "t" ] || fail "no demo products"
# Phase 3a: requisitions and purchase orders reach the server through the preview, and the demo ones are there.
for p in /requisitions /purchase-orders /purchase-settings /purchase/products; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H 'accept: application/json' "$web$p")" = "401" ] || fail "$p does not reach the server through the preview"
done
[ "$(psql -d "$DEMO_DB" -tAc 'SELECT count(*) >= 5 FROM erp.purchase_order')" = "t" ] || fail "no demo purchase orders"
bash .devcontainer/owner-link.sh | grep -Eq "http://localhost:${DEMO_WEB_PORT}/setup/[A-Za-z0-9_-]+" || fail "no set-up link for DEMO Owner"

echo "== 1b. Restarted, already prepared: progress lines, no rebuild, quick"
out="$(bash .devcontainer/start.sh 2>&1)" || { echo "$out"; fail "the preview did not restart"; }
for n in 1 2 3 4 5 6; do echo "$out" | grep -q "Step $n of 6 (after [0-9]* s)" || { echo "$out"; fail "progress line $n of 6 missing"; }; done
echo "$out" | grep -q "The screens are ready." || { echo "$out"; fail "a restart rebuilt the screens"; }
restart="$(cat "$DEMO_STATE/Started-seconds")"
echo "restart took ${restart} s (limit ${DEMO_RESTART_LIMIT:-60} s)"
[ "$restart" -le "${DEMO_RESTART_LIMIT:-60}" ] || fail "a restart took ${restart} s; the limit is ${DEMO_RESTART_LIMIT:-60} s"
[ -s "$DEMO_STATE/Prepared-seconds" ] || fail "prepare.sh did not run (updateContentCommand)"
echo "ok  prepared in $(cat "$DEMO_STATE/Prepared-seconds") s; restarted in ${restart} s with every step shown"

echo "== 1c. A screens build follows the source on disk: edit a web file → start → discard the edit → restart → rebuilt"
page=web/index.html
cp "$page" "$DEMO_STATE/index.html.orig"
marker="ci-fingerprint-check-$(date +%s)"
sed -i "s|</body>|<!-- $marker --></body>|" "$page"
out="$(bash .devcontainer/start.sh 2>&1)" || { cp "$DEMO_STATE/index.html.orig" "$page"; echo "$out"; fail "the preview did not restart after an edit"; }
echo "$out" | grep -q "preparing them again" || { cp "$DEMO_STATE/index.html.orig" "$page"; echo "$out"; fail "an edited web file did not rebuild the screens"; }
grep -q "$marker" web/dist/index.html || { cp "$DEMO_STATE/index.html.orig" "$page"; fail "the rebuilt screens do not hold the edit"; }
cp "$DEMO_STATE/index.html.orig" "$page"   # the edit is discarded
out="$(bash .devcontainer/start.sh 2>&1)" || { echo "$out"; fail "the preview did not restart after the edit was discarded"; }
echo "$out" | grep -q "preparing them again" || { echo "$out"; fail "after the edit was discarded the old edited screens were kept"; }
! grep -q "$marker" web/dist/index.html || fail "the screens still show the discarded edit"
out="$(bash .devcontainer/start.sh 2>&1)" || { echo "$out"; fail "the preview did not restart"; }
echo "$out" | grep -q "The screens are ready." || { echo "$out"; fail "an unchanged restart rebuilt the screens"; }
echo "ok  edit → rebuilt with the edit; edit discarded → rebuilt without it; unchanged → not rebuilt"

echo "== 2. Restarted as a codespace (its name in the environment), the Owner's first login end to end, with the Origin rewritten as Codespaces does"
forwarded="https://ci-preview-check-${DEMO_WEB_PORT}.app.github.dev"
out="$(CODESPACE_NAME=ci-preview-check GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN=app.github.dev bash .devcontainer/start.sh 2>&1)" || { echo "$out"; fail "the preview did not restart as a codespace"; }
echo "$out" | tail -n 8
link="$(echo "$out" | grep -Eo "https://[^ ]+/setup/[A-Za-z0-9_-]+" | tail -n 1)"
[ "${link%%/setup/*}" = "$forwarded" ] || fail "the set-up link is not on the forwarded address: ${link:-none}"
# As Codespaces is reported to deliver it: Origin rewritten to https://localhost:<port>.
node .devcontainer/check-owner-setup.mjs "$link" "$DEMO_WEB_PORT" rewritten

echo "== 3. Restarted without the name in the environment: read from the codespace's settings file"
shared="$DEMO_STATE/ci-shared.env"
printf 'GITHUB_TOKEN=not-used\nCODESPACE_NAME=ci-from-file\nGITHUB_CODESPACES_PORT_FORWARDING_DOMAIN=app.github.dev\n' > "$shared"
from_file="https://ci-from-file-${DEMO_WEB_PORT}.app.github.dev"
out="$(env -u CODESPACE_NAME -u GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN CODESPACES=true CODESPACES_SHARED_ENV="$shared" bash .devcontainer/start.sh 2>&1)" || { echo "$out"; fail "the preview did not restart"; }
rm -f "$shared"
echo "$out" | grep -qF "is running at $from_file" || { echo "$out"; fail "the address was not read from the settings file"; }
echo "$out" | grep -qF "Log in at $from_file" || { echo "$out"; fail "the login address is not the forwarded one"; }
login() { curl -s -o /dev/null -w '%{http_code}' -X POST -H "host: ci-from-file-${DEMO_WEB_PORT}.app.github.dev" -H "origin: $1" -H 'content-type: application/json' -d '{"login":"owner@example.test","password":"not-the-password-1"}' "$web/auth/login"; }
[ "$(login "$from_file")" = "401" ] || fail "a login from the forwarded address was refused by the origin check"
for other in "$forwarded" "http://localhost:${DEMO_WEB_PORT}" "https://not-the-erp.example.com"; do
  [ "$(login "$other")" = "403" ] || fail "a login from $other was not refused"
done
echo "ok  only $from_file is accepted"

echo "The DEMO preview started, answered its health check, and the Owner's first login works through the codespace's forwarded address."
