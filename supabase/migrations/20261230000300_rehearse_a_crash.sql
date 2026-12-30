-- Asks the worker of one machine to kill itself, so that Verify can rehearse a lost worker. Only the owner of the
-- database can set it: no other role gets update on this column.
alter table public.machines add column crash_requested boolean not null default false;

drop function public.beat_worker(text, integer, integer, integer);

create function public.beat_worker(
  p_thread_id text, p_state_version integer, p_step integer default null, p_free_mb integer default null
)
returns table (working boolean, desktop boolean, controlled boolean, crash boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  is_working boolean;
  is_open boolean;
  is_controlled boolean;
  must_crash boolean := false;
begin
  perform 1 from public.threads
  where id = p_thread_id and state = 'running' and state_version = p_state_version
  for update;
  is_working := found;

  if is_working then
    update public.thread_runs set heartbeat_at = pg_catalog.clock_timestamp()
    where thread_id = p_thread_id and state_version = p_state_version;
    update public.threads set workflow_step = p_step
    where id = p_thread_id and workflow_step <> p_step;
  end if;

  -- Only a heartbeat of the worker carries its free memory, so no other caller uses up the request.
  if p_free_mb is not null then
    update public.machines set crash_requested = false
    where thread_id = p_thread_id and state in ('starting', 'running') and crash_requested;
    must_crash := found;
  end if;

  update public.machines set
    seen_at = pg_catalog.clock_timestamp(), state = 'running', free_mb = coalesce(p_free_mb, free_mb)
  where thread_id = p_thread_id and state in ('starting', 'running')
  returning desktop_open, desktop_open and desktop_control_until > pg_catalog.clock_timestamp()
  into is_open, is_controlled;

  return query select is_working, coalesce(is_open, false), coalesce(is_controlled, false), must_crash;
end;
$$;

revoke all on function public.beat_worker(text, integer, integer, integer)
from public, anon, authenticated, service_role;
grant execute on function public.beat_worker(text, integer, integer, integer) to service_role;
