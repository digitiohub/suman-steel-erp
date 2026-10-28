#!/usr/bin/env bash
# Starts the DEMO preview: PostgreSQL inside the codespace, the _demo database with its
# migrations and demo data, the server and the screens. Then prints the Owner's set-up link.
# Safe to run again: it skips what is already done.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-env.sh"
cd "$DEMO_ROOT"

demo_say "Starting PostgreSQL inside the codespace…"
if ! pg_isready -q; then sudo pg_ctlcluster 16 main start; fi
for _ in $(seq 1 30); do pg_isready -q && break; sleep 1; done
pg_isready -q || { demo_say "PostgreSQL did not start."; exit 1; }
# A database user with this codespace's own name, reached only through the local socket.
if [ "$(sudo runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = '$(id -un)'")" != "1" ]; then
  sudo runuser -u postgres -- createuser --superuser "$(id -un)"
fi
if [ "$(psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DEMO_DB'")" != "1" ]; then
  createdb "$DEMO_DB"
fi

demo_say "Bringing the database up to date…"
npm run --silent migrate
if [ "$(psql -d "$DEMO_DB" -tAc 'SELECT count(*) FROM erp.demo_rows()')" = "0" ]; then
  demo_say "Loading the DEMO data…"
  npm run --silent demo:load
fi

demo_say "Preparing the screens…"
npm run --silent build --workspace web >/dev/null

demo_say "Starting the server and the screens…"
pkill -f "vite preview" 2>/dev/null || true
pkill -f "server/src/index.ts|tsx src/index.ts" 2>/dev/null || true
# Both run detached, with all their input and output on the log files, so nothing keeps this
# script's own output open after it ends.
(exec setsid nohup npm run dev:server) >"$DEMO_STATE/server.log" 2>&1 </dev/null &
(cd web && exec setsid nohup ../node_modules/.bin/vite preview --host 0.0.0.0 --port "$DEMO_WEB_PORT" --strictPort) >"$DEMO_STATE/web.log" 2>&1 </dev/null &

for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:${DEMO_WEB_PORT}/health" 2>/dev/null | grep -q '"demo":true'; then
    demo_say "The DEMO preview is running at $DEMO_WEB_URL"
    accepts="$(curl -fsS -X POST -H 'content-type: application/json' -H "origin: http://127.0.0.1:${DEMO_WEB_PORT}" -d '{}' "http://127.0.0.1:${DEMO_WEB_PORT}/demo/diagnostics" | node -e 'let t="";process.stdin.on("data",(c)=>(t+=c)).on("end",()=>console.log(JSON.parse(t).allowed.join(", ")))' || echo '?')"
    demo_say "It accepts saves from: $accepts. If a save is ever refused, open $DEMO_WEB_URL/demo/diagnostics and send a screenshot."
    bash "$DEMO_ROOT/.devcontainer/owner-link.sh"
    exit 0
  fi
  sleep 2
done
demo_say "The preview did not answer. The last lines of the logs:"
tail -n 20 "$DEMO_STATE/server.log" "$DEMO_STATE/web.log" || true
exit 1
