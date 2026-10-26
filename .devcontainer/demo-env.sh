# Settings of the DEMO preview, read by start.sh, owner-link.sh and check.sh.
# Nothing secret is in the repository: the encryption key for 2-step secrets is made
# inside each codespace, the first time it starts, and stays there.

DEMO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEMO_STATE="$DEMO_ROOT/.devcontainer/.local"   # ignored by git
mkdir -p "$DEMO_STATE"
chmod 700 "$DEMO_STATE"

# A demo server, on a database whose name ends in _demo: the two locks of `npm run demo:load`.
export ERP_ENV=demo
export DEMO_DB=suman_erp_demo
# PostgreSQL runs inside the codespace and is reached through its local socket only: no password.
export PGHOST=/var/run/postgresql
export DATABASE_URL="postgresql://$(id -un)@/${DEMO_DB}?host=/var/run/postgresql"

export HOST=127.0.0.1 PORT=3000 TRUST_PROXY=0
export ERP_API_URL="http://127.0.0.1:3000"
export DEMO_WEB_PORT=5173 ERP_WEB_PORT=5173

# The codespace's name and forwarding domain. Codespaces normally puts them in the environment;
# when a start-up command runs without them, they are read from the codespace's own settings file
# (only these two lines; nothing else from that file is used).
CODESPACES_SHARED_ENV="${CODESPACES_SHARED_ENV:-/workspaces/.codespaces/shared/.env}"
if [ -z "${CODESPACE_NAME:-}" ] && [ -r "$CODESPACES_SHARED_ENV" ]; then
  CODESPACE_NAME="$(sed -n 's/^CODESPACE_NAME=//p' "$CODESPACES_SHARED_ENV" | tail -n 1 | tr -d '\r"')"
  GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-$(sed -n 's/^GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN=//p' "$CODESPACES_SHARED_ENV" | tail -n 1 | tr -d '\r"')}"
fi

# The web app's address. In a codespace it is the codespace's forwarded address: the server
# works it out from the same two values (server/src/config.ts, codespaceWebOrigin), allows only
# that origin, and puts it in the set-up link. Elsewhere (CI, a computer) it is localhost.
if [ -n "${CODESPACE_NAME:-}" ]; then
  export CODESPACE_NAME
  export GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  DEMO_WEB_URL="https://${CODESPACE_NAME,,}-${DEMO_WEB_PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN,,}"
  export ERP_WEB_ALLOWED_HOSTS=".${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN,,}"
  unset APP_URL APP_ORIGINS
else
  if [ "${CODESPACES:-}" = "true" ]; then
    demo_warn="This looks like a codespace, but its name was not found: the ERP will only accept http://localhost:${DEMO_WEB_PORT}."
  fi
  DEMO_WEB_URL="http://localhost:${DEMO_WEB_PORT}"
  export APP_URL="$DEMO_WEB_URL"
fi
export DEMO_WEB_URL

if [ ! -s "$DEMO_STATE/encryption-key" ]; then
  (umask 077 && node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" > "$DEMO_STATE/encryption-key")
fi
APP_ENCRYPTION_KEY="$(cat "$DEMO_STATE/encryption-key")"
export APP_ENCRYPTION_KEY

demo_say() { printf '\n\033[1;38;5;202m[DEMO preview]\033[0m %s\n' "$*"; }
if [ -n "${demo_warn:-}" ]; then demo_say "WARNING: $demo_warn"; fi
