#!/usr/bin/env bash
# Loads the schema into a fresh throwaway database and runs the tests.
# Needs PostgreSQL 16 client tools and a server you can create databases on
# (PGHOST / PGPORT / PGUSER as usual). Never point this at a live database.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB="erp_test_$$"
createdb "$DB"
trap 'dropdb --if-exists "$DB"' EXIT
for f in db/schema/*.sql; do
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f "$f"
done
for t in db/tests/*_test.sql; do
  echo "== $t"
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f "$t"
done
