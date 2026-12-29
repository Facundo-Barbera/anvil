alter table public.threads
  add column workflow jsonb check (jsonb_typeof(workflow) = 'object'),
  add column workflow_step integer not null default 0 check (workflow_step >= 0);

alter table public.thread_runs
  add column retry_at timestamptz,
  add column last_error text;

create table public.machines (
  id text primary key check (id ~ '^i-[0-9a-f]+$'),
  thread_id text not null references public.threads (id),
  runs_on text not null,
  state text not null check (state in ('starting', 'running', 'stopping', 'stopped', 'destroyed')),
  created_at timestamptz not null,
  started_at timestamptz not null,
  stopped_at timestamptz,
  destroyed_at timestamptz,
  ran_seconds bigint not null default 0 check (ran_seconds >= 0),
  seen_at timestamptz,
  desktop_open boolean not null default false,
  observed_at timestamptz not null,
  check ((state = 'destroyed') = (destroyed_at is not null)),
  check (not desktop_open or state in ('starting', 'running'))
);

create index machines_thread on public.machines (thread_id, created_at desc);
create index machines_present on public.machines (observed_at) where state <> 'destroyed';

create table public.notices (
  id bigint generated always as identity primary key,
  thread_id text not null references public.threads (id),
  state_version integer not null,
  kind text not null check (kind in ('long_task', 'start_failed', 'save_failed')),
  created_at timestamptz not null default clock_timestamp(),
  dismissed_at timestamptz,
  unique (thread_id, state_version, kind)
);

create table public.artifacts (
  seq bigint generated always as identity primary key,
  id uuid not null unique,
  thread_id text not null references public.threads (id),
  name text not null check (char_length(name) between 1 and 255),
  type text not null,
  size bigint not null check (size >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp()
);

create index artifacts_thread on public.artifacts (thread_id, seq);

alter table public.machines enable row level security;
alter table public.notices enable row level security;
alter table public.artifacts enable row level security;

revoke all on table public.machines, public.notices, public.artifacts
  from public, anon, authenticated, service_role;
revoke all on sequence public.notices_id_seq, public.artifacts_seq_seq
  from public, anon, authenticated, service_role;
grant select on table public.machines, public.notices, public.artifacts to service_role;
grant update (desktop_open) on table public.machines to service_role;
grant update (dismissed_at) on table public.notices to service_role;
grant insert (id, thread_id, name, type, size, sha256) on table public.artifacts to service_role;

create function public.add_notice(p_thread_id text, p_kind text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notices (thread_id, state_version, kind)
  select id, state_version, p_kind from public.threads where id = p_thread_id
  on conflict do nothing;
$$;

create function public.set_workflow(p_thread_id text, p_workflow jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.threads set workflow = p_workflow where id = p_thread_id and workflow is null;
$$;

create function public.fail_start(p_thread_id text, p_state_version integer, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.fail_turn(p_thread_id, p_state_version, pg_catalog.jsonb_build_object(
    'code', 'boot_failed',
    'message', 'The machine could not start in 3 attempts. ' || p_message
  )) then
    perform public.add_notice(p_thread_id, 'start_failed');
  end if;
end;
$$;

create function public.claim_thread(p_until timestamptz)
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

create function public.postpone_thread(
  p_thread_id text, p_state_version integer, p_retry_at timestamptz, p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.thread_runs;
begin
  perform 1 from public.threads
  where id = p_thread_id and state = 'queued' and state_version = p_state_version
  for update;
  if not found then
    return false;
  end if;

  update public.thread_runs set
    reserved_until = null,
    retry_at = p_retry_at,
    attempts = case when p_error is null then greatest(attempts - 1, 0) else attempts end,
    last_error = coalesce(p_error, last_error)
  where thread_id = p_thread_id
    and state_version = p_state_version
    and reserved_until is not null
  returning * into run;
  if not found or p_error is null or run.attempts < 3 then
    return false;
  end if;

  perform public.fail_start(p_thread_id, p_state_version, p_error);
  return true;
end;
$$;

create function public.beat_worker(p_thread_id text, p_state_version integer, p_step integer default null)
returns table (working boolean, desktop boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  is_working boolean;
  is_open boolean;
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

  update public.machines set seen_at = pg_catalog.clock_timestamp()
  where thread_id = p_thread_id and state in ('starting', 'running')
  returning desktop_open into is_open;

  return query select is_working, coalesce(is_open, false);
end;
$$;

create function public.record_machines(p_machines jsonb, p_observed_at timestamptz)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.machines as m
    (id, thread_id, runs_on, state, created_at, started_at, stopped_at, observed_at)
  select o.id, o.thread_id, o.runs_on, o.state, o.started_at, o.started_at,
    case when o.state in ('stopping', 'stopped') then p_observed_at end, p_observed_at
  from pg_catalog.jsonb_to_recordset(p_machines)
    as o (id text, thread_id text, runs_on text, state text, started_at timestamptz)
  join public.threads t on t.id = o.thread_id
  where o.runs_on is not null
  on conflict (id) do update set
    state = excluded.state,
    started_at = excluded.started_at,
    stopped_at = case
      when excluded.state in ('starting', 'running') then null
      else coalesce(m.stopped_at, excluded.observed_at)
    end,
    destroyed_at = null,
    ran_seconds = m.ran_seconds + case
      when m.state not in ('starting', 'running') then 0
      when excluded.started_at > m.started_at
        then greatest(0, extract(epoch from m.observed_at - m.started_at))
      when excluded.state in ('stopping', 'stopped')
        then greatest(0, extract(epoch from excluded.observed_at - m.started_at))
      else 0
    end,
    desktop_open = m.desktop_open and excluded.state in ('starting', 'running')
      and excluded.started_at < m.started_at + interval '1 minute',
    observed_at = excluded.observed_at
  where excluded.observed_at >= m.observed_at;
$$;

create function public.review_machines(p_machines jsonb, p_observed_at timestamptz)
returns table (
  id text,
  thread_id text,
  state_version integer,
  working boolean,
  may_save boolean,
  idle_since timestamptz,
  seen_at timestamptz,
  turn_id text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.record_machines(p_machines, p_observed_at);

  update public.machines m set
    state = 'destroyed',
    destroyed_at = p_observed_at,
    stopped_at = coalesce(m.stopped_at, p_observed_at),
    desktop_open = false,
    ran_seconds = m.ran_seconds + case
      when m.state in ('starting', 'running')
        then greatest(0, extract(epoch from p_observed_at - m.started_at))
      else 0
    end
  where m.state <> 'destroyed'
    and m.observed_at < p_observed_at - interval '2 minutes';

  perform public.fail_lost_turns(interval '10 minutes');

  insert into public.notices (thread_id, state_version, kind)
  select t.id, t.state_version, 'long_task'
  from public.threads t
  join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
  where t.state = 'running' and h.created_at < pg_catalog.clock_timestamp() - interval '4 hours'
  on conflict do nothing;

  return query
  select o.id, t.id, t.state_version,
    t.state = 'running'
      or t.state = 'queued' and coalesce(r.reserved_until > pg_catalog.clock_timestamp(), false),
    t.state not in ('queued', 'running'),
    t.updated_at,
    m.seen_at,
    (select turns.turn_id from public.thread_turns(t.id) turns order by turns.started_at desc limit 1)
  from pg_catalog.jsonb_to_recordset(p_machines) as o (id text, thread_id text)
  join public.threads t on t.id = o.thread_id
  left join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
  left join public.machines m on m.id = o.id;
end;
$$;

revoke all on function
  public.add_notice(text, text),
  public.set_workflow(text, jsonb),
  public.fail_start(text, integer, text),
  public.claim_thread(timestamptz),
  public.postpone_thread(text, integer, timestamptz, text),
  public.beat_worker(text, integer, integer),
  public.record_machines(jsonb, timestamptz),
  public.review_machines(jsonb, timestamptz)
from public, anon, authenticated, service_role;

grant execute on function
  public.add_notice(text, text),
  public.set_workflow(text, jsonb),
  public.claim_thread(timestamptz),
  public.postpone_thread(text, integer, timestamptz, text),
  public.beat_worker(text, integer, integer),
  public.record_machines(jsonb, timestamptz),
  public.review_machines(jsonb, timestamptz)
to service_role;
