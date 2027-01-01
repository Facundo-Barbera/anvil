#!/bin/bash
# "close": what connects to Supabase as anvil did can only read from now on, and nobody has a connection from before. "open"
# undoes it, which is the way back. Its sign-in service goes on, because it has a role of its own.
set -euo pipefail
case "$1" in
  close) setting="set default_transaction_read_only = on" ;;
  open) setting="reset default_transaction_read_only" ;;
  *) exit 2 ;;
esac
# The setting is turned off for this connection, which could have it already.
psql -X -q -v ON_ERROR_STOP=1 <<SQL
set default_transaction_read_only = off;
alter role authenticator $setting;
alter role postgres $setting;
select count(pg_terminate_backend(pid)) as "connections ended" from pg_stat_activity where usename in ('postgres', 'authenticator') and pid <> pg_backend_pid();
SQL
psql -X -q -At -c "select 'A new connection can ' || case current_setting('transaction_read_only') when 'on' then 'only read' else 'read and write' end"
