alter table public.thread_parts add column created_at timestamptz not null default clock_timestamp();

-- A worker that is waiting for its next turn takes a follow-up by itself, so nobody has to start its machine.
create or replace function public.claim_thread(p_until timestamptz)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  run public.thread_runs;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reserve_thread', 0));

  if exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp()) then
    return;
  end if;

  loop
    select t.* into thread
    from public.threads t
    where t.state = 'queued'
      and not exists (
        select 1 from public.thread_runs r
        where r.thread_id = t.id
          and r.state_version = t.state_version
          and greatest(r.reserved_until, r.retry_at) > pg_catalog.clock_timestamp()
      )
      and not exists (
        select 1 from public.machines m
        where m.thread_id = t.id
          and m.state in ('starting', 'running')
          and m.seen_at > greatest(m.started_at, pg_catalog.clock_timestamp() - interval '1 minute')
      )
    order by t.updated_at
    limit 1
    for update skip locked;
    if not found then
      return;
    end if;

    select * into run from public.thread_runs
    where thread_id = thread.id and state_version = thread.state_version;
    if run.attempts >= 3 then
      perform public.fail_start(
        thread.id, thread.state_version, coalesce(run.last_error, 'No machine reached anvil.')
      );
      continue;
    end if;

    insert into public.thread_runs (thread_id, state_version, attempts, reserved_until)
    values (thread.id, thread.state_version, 1, p_until)
    on conflict (thread_id) do update set
      state_version = excluded.state_version,
      attempts = coalesce(run.attempts, 0) + 1,
      reserved_until = excluded.reserved_until,
      retry_at = null,
      last_error = run.last_error,
      heartbeat_at = null;
    return next thread;
    return;
  end loop;
end;
$$;

create function public.take_turn(p_thread_id text, p_state_version integer)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  if exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp()) then
    return;
  end if;

  select * into thread from public.threads where id = p_thread_id for update;
  if not found or thread.state <> 'queued' or thread.state_version <> p_state_version then
    return;
  end if;

  insert into public.thread_runs (thread_id, state_version, attempts, heartbeat_at)
  values (p_thread_id, p_state_version + 1, 1, pg_catalog.clock_timestamp())
  on conflict (thread_id) do update set
    state_version = excluded.state_version,
    reserved_until = null,
    retry_at = null,
    heartbeat_at = excluded.heartbeat_at;

  thread := public.transition_thread(p_thread_id, 'start', 'system');
  return next thread;
end;
$$;

-- A machine whose worker answers is running, even if the cleanup has not looked at it yet.
create or replace function public.beat_worker(p_thread_id text, p_state_version integer, p_step integer default null)
returns table (working boolean, desktop boolean, controlled boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  is_working boolean;
  is_open boolean;
  is_controlled boolean;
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

  update public.machines set seen_at = pg_catalog.clock_timestamp(), state = 'running'
  where thread_id = p_thread_id and state in ('starting', 'running')
  returning desktop_open, desktop_open and desktop_control_until > pg_catalog.clock_timestamp()
  into is_open, is_controlled;

  return query select is_working, coalesce(is_open, false), coalesce(is_controlled, false);
end;
$$;

revoke all on function public.take_turn(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_turn(text, integer) to service_role;
