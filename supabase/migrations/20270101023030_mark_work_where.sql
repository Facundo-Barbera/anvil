-- Supabase refuses an update without a where to whoever comes through the API, also inside a trigger. So since the mark of work
-- exists, claim_thread failed each time and no queued thread got a machine.
create or replace function private.mark_work()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.waking set worked_at = pg_catalog.clock_timestamp() where is_one;
  return null;
end;
$$;
