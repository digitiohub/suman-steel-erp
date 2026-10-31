#!/usr/bin/env bash
# Starts the DEMO preview: PostgreSQL inside the codespace, the _demo database with its
# migrations and demo data, the server and the screens. Then prints the Owner's set-up link.
# The libraries and the screens are prepared beforehand by prepare.sh (when the codespace is made,
# or in a prebuild); this script only redoes that if the code changed since or it is missing.
# Every step prints a progress line with its time, and has a time limit: nothing waits forever.
# Safe to run again: it skips what is already done.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-env.sh"
cd "$DEMO_ROOT"
demo_steps 6

demo_step "Starting PostgreSQL inside the codespace…"
if ! pg_isready -q; then demo_run 60 "starting PostgreSQL" sudo pg_ctlcluster 16 main start; fi
for _ in $(seq 1 30); do pg_isready -q && break; sleep 1; done
pg_isready -q || { demo_say "FAILED: PostgreSQL did not start within 30 s. Send this screen to the developer."; exit 1; }
# A database user with this codespace's own name, reached only through the local socket.
if [ "$(sudo runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = '$(id -un)'")" != "1" ]; then
  sudo runuser -u postgres -- createuser --superuser "$(id -un)"
fi
if [ "$(psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DEMO_DB'")" != "1" ]; then
  createdb "$DEMO_DB"
fi

demo_step "Checking the libraries…"
if [ ! -x node_modules/.bin/vite ] || [ ! -x node_modules/.bin/tsx ]; then
  demo_say "The libraries are missing (the preparation did not finish): installing them now, this takes a few minutes…"
  demo_run 600 "installing the libraries" npm ci --no-audit --no-fund --loglevel=error
fi

demo_step "Bringing the database up to date…"
demo_run 180 "bringing the database up to date" npm run --silent migrate
if [ "$(psql -d "$DEMO_DB" -tAc 'SELECT count(*) FROM erp.demo_rows()')" = "0" ]; then
  demo_say "Loading the DEMO data…"
  demo_run 180 "loading the DEMO data" npm run --silent demo:load
fi

demo_step "Checking the screens…"
if demo_needs_build; then
  demo_say "The screens' code changed since they were prepared: preparing them again (about a minute)…"
  source_fp="$(demo_web_fingerprint)"
  demo_run 300 "preparing the screens" npm run --silent build --workspace web
  demo_mark_built "$source_fp"
else
  demo_say "The screens are ready."
fi

demo_step "Starting the server and the screens…"
pkill -f "vite preview" 2>/dev/null || true
pkill -f "server/src/index.ts|tsx src/index.ts" 2>/dev/null || true
# Both run detached, with all their input and output on the log files, so nothing keeps this
# script's own output open after it ends.
(exec setsid nohup npm run dev:server) >"$DEMO_STATE/server.log" 2>&1 </dev/null &
(cd web && exec setsid nohup ../node_modules/.bin/vite preview --host 0.0.0.0 --port "$DEMO_WEB_PORT" --strictPort) >"$DEMO_STATE/web.log" 2>&1 </dev/null &

demo_step "Waiting for the ERP to answer (at most 3 minutes)…"
for _ in $(seq 1 90); do
  if curl -fsS --max-time 5 "http://127.0.0.1:${DEMO_WEB_PORT}/health" 2>/dev/null | grep -q '"demo":true'; then
    demo_done "Started"
    demo_say "The DEMO preview is running at $DEMO_WEB_URL"
    accepts="$(curl -fsS --max-time 10 -X POST -H 'content-type: application/json' -H "origin: http://127.0.0.1:${DEMO_WEB_PORT}" -d '{}' "http://127.0.0.1:${DEMO_WEB_PORT}/demo/diagnostics" | node -e 'let t="";process.stdin.on("data",(c)=>(t+=c)).on("end",()=>console.log(JSON.parse(t).allowed.join(", ")))' || echo '?')"
    demo_say "It accepts saves from: $accepts. If a save is ever refused, open $DEMO_WEB_URL/demo/diagnostics and send a screenshot."
    OWNER_LINK_WAIT=0 bash "$DEMO_ROOT/.devcontainer/owner-link.sh"
    exit 0
  fi
  sleep 2
done
demo_say "FAILED: the ERP did not answer within 3 minutes. The last lines of the logs (send this screen to the developer):"
tail -n 20 "$DEMO_STATE/server.log" "$DEMO_STATE/web.log" || true
exit 1
