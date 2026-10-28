#!/usr/bin/env bash
# Loads the schema into a fresh throwaway database and runs the tests.
# Then, for each db/tests/upgrade/NNN_before.sql, proves the upgrade path: a second throwaway database
# gets the schema up to (not including) migration NNN, the "before" data, then the rest of the schema,
# and NNN_after_test.sql checks what the upgrade made of that data.
# Needs PostgreSQL 16 client tools and a server you can create databases on
# (PGHOST / PGPORT / PGUSER as usual). Never point this at a live database.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB="erp_test_$$"
UP="erp_upgrade_$$"
createdb "$DB"
trap 'dropdb --if-exists "$DB"; dropdb --if-exists "$UP"' EXIT
for f in db/schema/*.sql; do
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f "$f"
done
for t in db/tests/*_test.sql; do
  echo "== $t"
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f "$t"
done
for b in db/tests/upgrade/*_before.sql; do
  [ -e "$b" ] || continue
  n="$(basename "$b" _before.sql)"
  echo "== upgrade to $n: $b"
  dropdb --if-exists "$UP"; createdb "$UP"
  for f in db/schema/*.sql; do
    [[ "$(basename "$f")" < "$n" ]] && psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$f"
  done
  psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$b"
  for f in db/schema/*.sql; do
    [[ "$(basename "$f")" < "$n" ]] || psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "$f"
  done
  psql -X -q -v ON_ERROR_STOP=1 -d "$UP" -f "db/tests/upgrade/${n}_after_test.sql"
done
