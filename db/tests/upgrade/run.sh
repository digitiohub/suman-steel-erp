#!/usr/bin/env bash
# Upgrade tests: for each db/tests/upgrade/NNN_before.sql, a throwaway database gets the schema up to (not
# including) migration NNN, then that realistic demo data written the way the previous version wrote it, then
# the rest of the schema; NNN_after_test.sql checks what the upgrade made of the data. The server-side half
# (screens and imports on an upgraded database) is server/test/upgrade/. Both run with `npm run test:upgrade`.
# Needs PostgreSQL 16 client tools and a server you can create databases on. Never point this at a live database.
set -euo pipefail
cd "$(dirname "$0")/../../.."
UP="erp_upgrade_$$"
REF="${ERP_PREVIOUS_REF:-origin/main}"
git rev-parse --verify --quiet "$REF^{commit}" >/dev/null || { echo "The previous version ($REF) is not in this checkout. Run: git fetch origin main" >&2; exit 1; }
tools/check-merged-migrations.sh "$REF"
trap 'dropdb --if-exists "$UP" 2>/dev/null' EXIT
for b in db/tests/upgrade/*_before.sql; do
  [ -e "$b" ] || continue
  n="$(basename "$b" _before.sql)"
  echo "== upgrade to $n: $b"
  dropdb --if-exists "$UP" 2>/dev/null; createdb "$UP"
  # The previous version: main's committed migration files (git), never the working tree (Codex P1, 17 Nov 2026).
  for f in $(git ls-tree --name-only "$REF" -- db/schema/ | grep '\.sql$' | sort); do
    if [[ "$(basename "$f")" < "$n" ]]; then git show "$REF:$f" | psql -X -q -v ON_ERROR_STOP=1 -d "$UP" >/dev/null; fi
  done
  # A branch with several new migrations: the ones before NNN that main does not have yet are part of the version
  # before NNN too (main's merged files above are still taken from git, never from the working tree).
  for f in db/schema/*.sql; do
    if [[ "$(basename "$f")" < "$n" ]] && ! git cat-file -e "$REF:$f" 2>/dev/null; then psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$f" >/dev/null; fi
  done
  psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$b"
  for f in db/schema/*.sql; do
    if [[ ! "$(basename "$f")" < "$n" ]]; then psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$f" >/dev/null; fi
  done
  psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "db/tests/upgrade/${n}_after_test.sql"
done
