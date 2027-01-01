#!/bin/bash
# Stores a copy of the database of Supabase, with the number of rows of each table at that moment. It reads each table once
# and changes nothing. Its log is public, so it prints only names, numbers and times.
set -euo pipefail
umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
folder="s3://anvil-backups-800407728644/database/$(date -u +%Y%m%dT%H%M%SZ)"

# One transaction sees one moment, and the copy is of that moment too.
docker pull --quiet postgres:17 > /dev/null
started=$SECONDS
docker run --rm -i --network host --user "$(id -u):$(id -g)" -v "$work:/work" -w /work -e PGHOST -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE postgres:17 \
  psql -X -q -At -v ON_ERROR_STOP=1 <<'SQL'
set idle_in_transaction_session_timeout = 0;
set statement_timeout = 0;
begin isolation level repeatable read read only;
select pg_export_snapshot() as snapshot \gset
\setenv SNAPSHOT :snapshot
\! pg_dump --format=custom --snapshot="$SNAPSHOT" --schema=public --schema=private --schema=supabase_migrations --file=database.dump && touch dumped
\o counts.txt
select format('select %L || count(*) from %I.%I;', n.nspname || '.' || c.relname || ' ', n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and n.nspname in ('public', 'private', 'supabase_migrations') order by n.nspname collate "C", c.relname collate "C" \gexec
\o
commit;
SQL
rm "$work/dumped"
echo "Copied and counted in $((SECONDS - started)) s: $(stat -c %s "$work/database.dump") bytes, $(wc -l < "$work/counts.txt") tables"
aws s3 cp --only-show-errors --recursive "$work" "$folder"
echo "Stored in $folder"
