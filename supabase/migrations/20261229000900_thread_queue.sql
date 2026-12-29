create table public.thread_runs (
  thread_id text primary key references public.threads (id),
  state_version integer not null,
  attempts integer not null default 0,
  reserved_until timestamptz,
  heartbeat_at timestamptz
);

create table public.dispatch_hold (
  id boolean primary key default true check (id),
  until timestamptz not null
);

create table public.used_save_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  thread_id text not null references public.threads (id),
  used_at timestamptz not null default clock_timestamp()
);

alter table public.thread_runs enable row level security;
alter table public.dispatch_hold enable row level security;
alter table public.used_save_codes enable row level security;

revoke all on table public.thread_runs, public.dispatch_hold, public.used_save_codes
  from public, anon, authenticated, service_role;

create function public.thread_turns(p_thread_id text)
returns table (turn_id text, started_at timestamptz, ended_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select started.state_version::text, started.created_at, ended.created_at
  from public.thread_history started
  left join public.thread_history ended
    on ended.thread_id = started.thread_id and ended.state_version = started.state_version + 1
  where started.thread_id = p_thread_id
    and started.action = 'start'
    and not started.detail ? 'never_ran'
  order by started.state_version;
$$;

create function public.fail_turn(p_thread_id text, p_state_version integer, p_failure jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if not found or thread.state_version <> p_state_version or thread.state not in ('queued', 'running') then
    return false;
  end if;

  if thread.state = 'queued' then
    thread := public.transition_thread(
      p_thread_id, 'start', 'system', p_detail => '{"never_ran": true}'
    );
  end if;
  perform public.transition_thread(
    p_thread_id, 'fail', 'system', p_detail => pg_catalog.jsonb_build_object('failure', p_failure)
  );
  delete from public.thread_runs where thread_id = p_thread_id;
  return true;
end;
$$;

create function public.reserve_thread(p_limit integer, p_until timestamptz)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  run public.thread_runs;
  busy integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reserve_thread', 0));

  if exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp()) then
    return;
  end if;

  loop
    select count(*) into busy
    from public.threads t
    left join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
    where t.state = 'running'
      or (t.state = 'queued' and r.reserved_until > pg_catalog.clock_timestamp());
    if busy >= p_limit then
      return;
    end if;

    select t.* into thread
    from public.threads t
    where t.state = 'queued'
      and not exists (
        select 1 from public.thread_runs r
        where r.thread_id = t.id
          and r.state_version = t.state_version
          and r.reserved_until > pg_catalog.clock_timestamp()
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
      perform public.fail_turn(thread.id, thread.state_version, pg_catalog.jsonb_build_object(
        'code', 'boot_failed',
        'message', 'No machine reached anvil in 3 attempts'
      ));
      continue;
    end if;

    insert into public.thread_runs (thread_id, state_version, attempts, reserved_until)
    values (thread.id, thread.state_version, 1, p_until)
    on conflict (thread_id) do update set
      state_version = excluded.state_version,
      attempts = coalesce(run.attempts, 0) + 1,
      reserved_until = excluded.reserved_until,
      heartbeat_at = null;
    return next thread;
    return;
  end loop;
end;
$$;

create function public.release_thread(p_thread_id text, p_state_version integer)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.thread_runs
  set reserved_until = null, attempts = greatest(attempts - 1, 0)
  where thread_id = p_thread_id
    and state_version = p_state_version
    and reserved_until is not null;
$$;

create function public.hold_dispatch(p_until timestamptz)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.dispatch_hold as current (until) values (p_until)
  on conflict (id) do update set until = greatest(current.until, excluded.until);
$$;

create function public.start_turn(p_thread_id text, p_state_version integer)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if not found or thread.state <> 'queued' or thread.state_version <> p_state_version then
    return;
  end if;

  update public.thread_runs
  set state_version = p_state_version + 1,
      reserved_until = null,
      heartbeat_at = pg_catalog.clock_timestamp()
  where thread_id = p_thread_id
    and state_version = p_state_version
    and reserved_until > pg_catalog.clock_timestamp();
  if not found then
    return;
  end if;

  thread := public.transition_thread(p_thread_id, 'start', 'system');
  return next thread;
end;
$$;

create function public.finish_turn(
  p_thread_id text, p_state_version integer, p_response text, p_outputs jsonb default '{}'
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.threads
  where id = p_thread_id and state = 'running' and state_version = p_state_version
  for update;
  if not found then
    return false;
  end if;

  perform public.transition_thread(
    p_thread_id, 'finish', 'system',
    p_detail => pg_catalog.jsonb_build_object('response', p_response, 'outputs', p_outputs)
  );
  delete from public.thread_runs where thread_id = p_thread_id;
  return true;
end;
$$;

create function public.beat_turn(p_thread_id text, p_state_version integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.thread_runs r
  set heartbeat_at = pg_catalog.clock_timestamp()
  from public.threads t
  where r.thread_id = p_thread_id
    and r.state_version = p_state_version
    and t.id = r.thread_id
    and t.state = 'running'
    and t.state_version = p_state_version;
  return found;
end;
$$;

create function public.start_save(p_thread_id text, p_state_version integer, p_code_hash text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  latest text;
begin
  perform 1 from public.threads
  where id = p_thread_id and state_version = p_state_version and state not in ('queued', 'running')
  for update;
  if not found then
    return null;
  end if;

  select turn_id into latest from public.thread_turns(p_thread_id) order by started_at desc limit 1;
  if latest is null then
    return null;
  end if;

  insert into public.used_save_codes (code_hash, thread_id) values (p_code_hash, p_thread_id)
  on conflict (code_hash) do nothing;
  return case when found then latest end;
end;
$$;

create function public.fail_lost_turns(p_older_than interval)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  lost record;
  failed integer := 0;
begin
  for lost in
    select t.id, t.state_version
    from public.threads t
    join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
    where t.state = 'running'
      and r.heartbeat_at < pg_catalog.clock_timestamp() - p_older_than
  loop
    if public.fail_turn(lost.id, lost.state_version, pg_catalog.jsonb_build_object(
      'code', 'agent_error',
      'message', 'The machine stopped answering'
    )) then
      failed := failed + 1;
    end if;
  end loop;
  return failed;
end;
$$;

revoke all on function
  public.thread_turns(text),
  public.fail_turn(text, integer, jsonb),
  public.reserve_thread(integer, timestamptz),
  public.release_thread(text, integer),
  public.hold_dispatch(timestamptz),
  public.start_turn(text, integer),
  public.finish_turn(text, integer, text, jsonb),
  public.beat_turn(text, integer),
  public.start_save(text, integer, text),
  public.fail_lost_turns(interval)
from public, anon, authenticated;

grant execute on function
  public.thread_turns(text),
  public.fail_turn(text, integer, jsonb),
  public.reserve_thread(integer, timestamptz),
  public.release_thread(text, integer),
  public.hold_dispatch(timestamptz),
  public.start_turn(text, integer),
  public.finish_turn(text, integer, text, jsonb),
  public.beat_turn(text, integer),
  public.start_save(text, integer, text),
  public.fail_lost_turns(interval)
to service_role;
