#!/usr/bin/env bash
# A merged migration is never edited (CLAUDE.md, AGENTS.md; Codex P1, 17 Nov 2026). Every db/schema/*.sql file that is on
# main must be byte for byte the same on this branch (same SHA-256), and must still exist: a server that applied it
# refuses a changed file, so a change belongs in a new migration (CREATE OR REPLACE …). Usage: tools/check-merged-migrations.sh [ref]
set -euo pipefail
cd "$(dirname "$0")/.."
REF="${1:-${ERP_PREVIOUS_REF:-origin/main}}"
git rev-parse --verify --quiet "$REF^{commit}" >/dev/null || { echo "The merged version ($REF) is not in this checkout. Run: git fetch origin main" >&2; exit 1; }
bad=0
for f in $(git ls-tree --name-only "$REF" -- db/schema/ | grep '\.sql$'); do
  if [ ! -f "$f" ]; then echo "Merged migration removed: $f"; bad=1; continue; fi
  merged="$(git show "$REF:$f" | sha256sum | cut -d' ' -f1)"
  now="$(sha256sum "$f" | cut -d' ' -f1)"
  if [ "$merged" != "$now" ]; then echo "Merged migration changed: $f (on $REF ${merged:0:12}…, here ${now:0:12}…). Put the change in a new migration."; bad=1; fi
done
[ "$bad" = 0 ] && echo "Merged migrations unchanged ($REF)."
exit "$bad"
