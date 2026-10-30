#!/usr/bin/env bash
# The first login to the DEMO preview: the usual `npm run setup:owner` for "DEMO Owner".
# It prints a one-time link (valid 30 minutes) on which the Owner sets his own password
# and 2-step verification. No password or 2-step secret is ever in the repository.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-env.sh"
cd "$DEMO_ROOT"

OWNER_NAME="DEMO Owner"
OWNER_EMAIL="owner@example.test"
LINK_FILE="$DEMO_STATE/owner-link.txt"

# Wait for start.sh (it may still be running when a window opens), at most OWNER_LINK_WAIT seconds.
up() { curl -fsS --max-time 5 "http://127.0.0.1:${DEMO_WEB_PORT}/health" 2>/dev/null | grep -q '"demo":true'; }
if ! up; then
  demo_say "The preview is still starting (see the progress lines of the start-up). The login link follows when it is ready…"
  waited=0
  until up || [ "$waited" -ge "${OWNER_LINK_WAIT:-300}" ]; do sleep 5; waited=$((waited + 5)); done
  up || { demo_say "The preview has not started after ${OWNER_LINK_WAIT:-300} s. Look at the start-up lines above, or see \"If it hangs\" in docs/ops/demo_preview.md."; exit 1; }
fi

ready="$(psql -d "$DEMO_DB" -tAc "SELECT count(*) FROM erp.app_user WHERE lower(email) = '$OWNER_EMAIL' AND password_hash IS NOT NULL AND totp_confirmed_at IS NOT NULL" 2>/dev/null || echo 0)"
if [ "$ready" != "0" ]; then
  demo_say "DEMO Owner is set up. Log in at $DEMO_WEB_URL with $OWNER_EMAIL, your own password and your 2-step code."
  exit 0
fi

# A link made less than 25 minutes ago for this address is shown again; otherwise a fresh one is made.
# A link for another address (the codespace was renamed, or started without its name) is never reused.
if [ -s "$LINK_FILE" ] && [ -n "$(find "$LINK_FILE" -mmin -25)" ] && grep -qF "$DEMO_WEB_URL/setup/" "$LINK_FILE"; then
  demo_say "First login — open this one-time link to set your own password and 2-step verification:"
  cat "$LINK_FILE"
  exit 0
fi
out="$(npm run --silent setup:owner -- --name "$OWNER_NAME" --email "$OWNER_EMAIL" 2>&1 | grep -v "\.env not found")" || { echo "$out"; exit 1; }
(umask 077 && printf '%s\n' "$out" > "$LINK_FILE")
demo_say "First login — open this one-time link to set your own password and 2-step verification:"
echo "$out"
