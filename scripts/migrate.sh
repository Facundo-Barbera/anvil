#!/bin/bash
# Applies the new migrations while anvil goes on working, to the database of the PG* variables. Each one is a transaction
# together with its line in the list of what was applied. One that has to wait for a table holds others back, and can wait for
# a call that waits for it. So it gives up after half a second, before Postgres looks for a deadlock, and everything it did is
# undone. Then it is tried again, until it finds a quiet moment.
set -euo pipefail
cd "$(dirname "$0")/../supabase/migrations"
run() { psql -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=verbose "$@"; }

applied="$(run -c 'select version from supabase_migrations.schema_migrations')"
deadline=$((SECONDS + 600))
log=$(mktemp)
count=0
for file in *.sql; do
  version="${file%%_*}"
  ! grep -qx "$version" <<< "$applied" || continue
  name="${file#*_}"
  echo "Applies $file"
  until run --single-transaction -c "set local lock_timeout = '500ms'" -f "$file" \
    -c "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '${name%.sql}')" > /dev/null 2> "$log"; do
    cat "$log" >&2
    # Anything else is a mistake in a migration, and trying again does not help.
    grep -qE 'ERROR:  (55P03|40P01):' "$log" || exit 1
    ((SECONDS < deadline)) || { echo "::error::The database was never free for this migration"; exit 1; }
    echo "The database was busy. Nothing of this migration was applied, and it is tried again."
    sleep "$((RANDOM % 3 + 1))"
  done
  count=$((count + 1))
done
echo "$count new migrations, $(wc -w <<< "$applied" | tr -d ' ') from before"
