#!/usr/bin/env bash
# Upgrade tests: for each db/tests/upgrade/NNN_before.sql, a throwaway database gets the schema up to (not
# including) migration NNN, then that realistic demo data written the way the previous version wrote it, then
# the rest of the schema; NNN_after_test.sql checks what the upgrade made of the data. The server-side half
# (screens and imports on an upgraded database) is server/test/upgrade/. Both run with `npm run test:upgrade`.
# Needs PostgreSQL 16 client tools and a server you can create databases on. Never point this at a live database.
set -euo pipefail
cd "$(dirname "$0")/../../.."
UP="erp_upgrade_$$"
trap 'dropdb --if-exists "$UP" 2>/dev/null' EXIT
for b in db/tests/upgrade/*_before.sql; do
  [ -e "$b" ] || continue
  n="$(basename "$b" _before.sql)"
  echo "== upgrade to $n: $b"
  dropdb --if-exists "$UP" 2>/dev/null; createdb "$UP"
  for f in db/schema/*.sql; do
    if [[ "$(basename "$f")" < "$n" ]]; then psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$f" >/dev/null; fi
  done
  psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$b"
  for f in db/schema/*.sql; do
    if [[ ! "$(basename "$f")" < "$n" ]]; then psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$f" >/dev/null; fi
  done
  psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "db/tests/upgrade/${n}_after_test.sql"
done
