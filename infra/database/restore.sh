#!/bin/bash
# Makes the database DATABASE on RDS from a copy that scripts/copy-database.sh stored, and says whether it is the same. It runs
# in the task of infra/constructs/data.ts, because nothing else reaches RDS. FROM is the folder of the copy. Nothing here asks
# Supabase, so it can run again as often as it has to.
set -euo pipefail
export PGSSLMODE=require PGOPTIONS='-c client_min_messages=warning'
cd "$(mktemp -d)"
aws s3 cp --only-show-errors --recursive "$FROM" .
run() { PGDATABASE="${IN:-$DATABASE}" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
from=$SECONDS
took() { echo "$1: $((SECONDS - from)) s"; from=$SECONDS; }

# What anvil works with is never replaced. A rehearsal is.
if [ "$(IN=postgres run -v name="$DATABASE" <<< "select count(*) from pg_database where datname = :'name'")" = 1 ]; then
  [ "$DATABASE" = rehearsal ] || { echo "The database $DATABASE exists, so nothing was done"; exit 1; }
  IN=postgres run -c 'drop database rehearsal with (force)'
fi
IN=postgres run -v name="$DATABASE" <<< 'create database :"name"'
run -c 'create extension pg_stat_statements'

# Who may see what is decided in code now, so the rules for the roles of Supabase stay behind. People are in public.people,
# and no longer in a schema of the sign-in service.
pg_restore --list database.dump | grep -vE ' (POLICY|ROW SECURITY) | FK CONSTRAINT public people people_user_id_fkey ' > objects.txt
part() {
  pg_restore --section="$1" --no-owner --no-privileges --use-list=objects.txt --file=- database.dump |
    sed -E -e 's/^CREATE SCHEMA /CREATE SCHEMA IF NOT EXISTS /' -e 's/ DEFAULT auth\.uid\(\)//' -e 's/REFERENCES auth\.users\(id\)/REFERENCES public.people(user_id)/' > "$1.sql"
}
part pre-data
part post-data
run --single-transaction -f pre-data.sql > /dev/null
took "Tables and functions"
pg_restore --section=data --jobs=2 --no-owner --dbname="$DATABASE" database.dump
took "Rows"
run --single-transaction -f post-data.sql > /dev/null
took "Indexes, keys and triggers"
run -c 'vacuum analyze'
# Who anvil signs in as, with a token of AWS and no password. It reads and changes rows, and owns nothing. What later
# migrations make is open to it too.
run <<'SQL'
select 'create role anvil_app login' where not exists (select 1 from pg_roles where rolname = 'anvil_app') \gexec
grant rds_iam to anvil_app;
grant usage on schema public, private to anvil_app;
grant select, insert, update, delete on all tables in schema public to anvil_app;
grant usage, select on all sequences in schema public to anvil_app;
grant execute on all functions in schema public, private to anvil_app;
alter default privileges in schema public grant select, insert, update, delete on tables to anvil_app;
alter default privileges in schema public grant usage, select on sequences to anvil_app;
alter default privileges in schema public grant execute on functions to anvil_app;
alter default privileges in schema private grant execute on functions to anvil_app;
SQL
took "Statistics and rights"

run > after.txt <<'SQL'
select format('select %L || count(*) from %I.%I;', n.nspname || '.' || c.relname || ' ', n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and n.nspname in ('public', 'private', 'supabase_migrations') order by n.nspname collate "C", c.relname collate "C" \gexec
SQL
# Every row as the copy has it, with the name of its table, in an order that both have.
rows() { awk '/^COPY / { table = $2; next } /^\\\.$/ { table = ""; next } table { print table "\t" $0 }' | LC_ALL=C sort | sha256sum | cut -d ' ' -f 1; }
copied="$(pg_restore --section=data --no-owner --file=- database.dump | rows)"
restored="$(PGDATABASE="$DATABASE" pg_dump --data-only --schema=public --schema=private --schema=supabase_migrations | rows)"
took "Comparison"

paste -d ' ' counts.txt <(cut -d ' ' -f 2 after.txt) | awk '{ print $0, ($2 == $3 ? "same" : "DIFFERENT"); a += $2; b += $3 } END { print NR " tables, " a " rows before, " b " after" }'
echo "Content: copy ${copied:0:16}, RDS ${restored:0:16}"
echo "Functions that still name the schema auth: $(run -c "select count(*) || coalesce(' (' || string_agg(n.nspname || '.' || p.proname, ', ' order by 1) || ')', '') from (select * from pg_proc where prosrc ~ '\mauth\.') p join pg_namespace n on n.oid = p.pronamespace" 2> /dev/null || run -c "select count(*) from pg_proc where prosrc ~ '\mauth\.'")"
echo "Size: $(run -c "select pg_size_pretty(pg_database_size(current_database()))")"
if diff -q counts.txt after.txt > /dev/null && [ "$copied" = "$restored" ]; then echo "THE SAME"; else echo "NOT THE SAME"; exit 1; fi
