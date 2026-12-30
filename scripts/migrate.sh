#!/bin/bash
# Applies the new migrations while anvil goes on working. A migration that has to wait for a table holds others back,
# and can wait for a call that waits for it. So it gives up after half a second, before Postgres looks for a deadlock,
# and everything it did is undone. Then it is tried again, until it finds a quiet moment.
set -euo pipefail
url=$1

# In the files, because the pooler may not pass on the settings of a connection. Only this checkout is changed.
sed -i "1i set lock_timeout = '500ms';" supabase/migrations/*.sql

deadline=$((SECONDS + 600))
log=$(mktemp)
until supabase db push --db-url "$url" --yes 2>&1 | tee "$log"; do
  # Anything else is a mistake in a migration, and trying again does not help.
  grep -qE 'SQLSTATE (55P03|40P01)' "$log" || exit 1
  ((SECONDS < deadline)) || { echo "::error::The database was never free for this migration"; exit 1; }
  echo "The database was busy. Nothing of this migration was applied, and it is tried again."
  sleep "$((RANDOM % 3 + 1))"
done
