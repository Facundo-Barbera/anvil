-- The same three rules as before. With a search_path of their own, or a clock that moves within a query, Postgres had to
-- call them for each thread, and handed over the whole thread with its prompt and its answer. Written like this it looks
-- inside them, and reads only the columns they name. The names in them are fixed when they are made.
create or replace function public.place(thread public.threads)
returns text
language sql
stable
return case
  when thread.is_rehearsal then 'rehearsal'
  when thread.recipe_run_id is not null then 'run'
  when thread.settled_at is not null then 'settled'
  when thread.snoozed_until > pg_catalog.statement_timestamp() then 'snoozed'
  else 'current'
end;

create or replace function public.unread(thread public.threads)
returns boolean
language sql
stable
return thread.state in ('done', 'failed')
  and thread.failure ->> 'code' is distinct from 'stopped_by_owner'
  and thread.read_version < thread.state_version;

create or replace function public.went_wrong(thread public.threads)
returns boolean
language sql
stable
return thread.state = 'failed' or coalesce(thread.outputs #>> '{delivery,status}' = 'failed', false);
