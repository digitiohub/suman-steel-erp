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
export DEMO_WEB_PORT=5173

# The web app's address: the codespace's own forwarded address, or localhost elsewhere (CI).
if [ -n "${CODESPACE_NAME:-}" ]; then
  DEMO_DOMAIN="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  export APP_URL="https://${CODESPACE_NAME}-${DEMO_WEB_PORT}.${DEMO_DOMAIN}"
  export ERP_WEB_ALLOWED_HOSTS=".${DEMO_DOMAIN}"
else
  export APP_URL="http://localhost:${DEMO_WEB_PORT}"
fi

if [ ! -s "$DEMO_STATE/encryption-key" ]; then
  (umask 077 && node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" > "$DEMO_STATE/encryption-key")
fi
APP_ENCRYPTION_KEY="$(cat "$DEMO_STATE/encryption-key")"
export APP_ENCRYPTION_KEY

demo_say() { printf '\n\033[1;38;5;202m[DEMO preview]\033[0m %s\n' "$*"; }
