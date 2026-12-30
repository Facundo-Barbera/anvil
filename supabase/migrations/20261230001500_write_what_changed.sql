-- As the other rules of the list: only a queued thread can wait for room, and nothing is looked up for the others.
create function public.room_wait_of(p_thread_id text, p_state_version integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('reason', r.no_room, 'since', r.no_room_since)
  from public.thread_runs r
  where r.thread_id = p_thread_id
    and r.state_version = p_state_version
    and r.no_room is not null
    and not exists (
      select 1 from public.machines m where m.thread_id = p_thread_id and m.state in ('starting', 'running')
    );
$$;

create or replace function public.waits_for_room(thread public.threads)
returns jsonb
language sql
stable
return case when thread.state = 'queued' then public.room_wait_of(thread.id, thread.state_version) end;

-- Every review wrote every machine again, and with it the index on observed_at. The server fills and archives a whole
-- WAL segment for any write within 2 minutes, so the disk was never at rest. Now only what changed is written.
-- missing_since is when EC2 first left a machine out.
alter table public.machines add column missing_since timestamptz;
drop index public.machines_present;
create index machines_present on public.machines (id) where state <> 'destroyed';

create or replace function public.record_machines(p_machines jsonb, p_observed_at timestamptz)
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
    -- Here and not below, because a row in conflict is locked, and so written, even when it is not updated.
    and not exists (
      select 1 from public.machines k
      where k.id = o.id and k.state = o.state and k.started_at = o.started_at
        and k.state in ('stopping', 'stopped') and k.missing_since is null
    )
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
    observed_at = excluded.observed_at,
    missing_since = null
  where excluded.observed_at >= m.observed_at;
$$;

create or replace function public.review_machines(p_machines jsonb, p_observed_at timestamptz, p_ended jsonb default '[]')
returns table (
  id text,
  thread_id text,
  state_version integer,
  working boolean,
  may_save boolean,
  idle_since timestamptz,
  seen_at timestamptz,
  turn_id text,
  watched boolean,
  lost boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  refused record;
begin
  -- AWS can accept a machine and end it at once because the account is full. Each machine says so only once.
  for refused in
    select t.id, t.state_version, o.no_room
    from pg_catalog.jsonb_to_recordset(p_machines || p_ended) as o (id text, state text, no_room text)
    join public.machines m on m.id = o.id and m.state in ('starting', 'running', 'stopping')
    join public.threads t on t.id = m.thread_id and t.state = 'queued'
    where o.no_room is not null and o.state is distinct from 'stopping'
  loop
    perform public.postpone_thread(refused.id, refused.state_version,
      pg_catalog.clock_timestamp() + interval '1 minute', p_no_room => refused.no_room);
  end loop;

  perform public.record_machines(p_machines, p_observed_at);

  update public.machines m set ended_because = o.reason
  from pg_catalog.jsonb_to_recordset(p_machines || p_ended) as o (id text, reason text)
  where m.id = o.id and m.ended_because is distinct from o.reason;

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
    and (
      m.missing_since < p_observed_at - interval '2 minutes'
        and m.id not in (select o.id from pg_catalog.jsonb_to_recordset(p_machines) as o (id text))
      or m.id in (select o.id from pg_catalog.jsonb_to_recordset(p_ended) as o (id text))
    );

  update public.machines m set missing_since = p_observed_at
  where m.state <> 'destroyed' and m.missing_since is null and m.observed_at < p_observed_at
    and m.id not in (select o.id from pg_catalog.jsonb_to_recordset(p_machines) as o (id text));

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
    greatest(t.updated_at, m.desktop_seen_at),
    m.seen_at,
    (select turns.turn_id from public.thread_turns(t.id) turns order by turns.started_at desc limit 1),
    coalesce(m.desktop_open and m.desktop_seen_at > pg_catalog.clock_timestamp() - interval '90 seconds', false),
    exists (
      select 1 from public.lost_machines l
      where l.machine_id = o.id and l.examined_at is null and l.lost_at > m.started_at
        and l.lost_at > pg_catalog.clock_timestamp() - interval '1 hour'
    )
  from pg_catalog.jsonb_to_recordset(p_machines || p_ended) as o (id text, thread_id text)
  join public.threads t on t.id = o.thread_id
  left join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
  left join public.machines m on m.id = o.id;
end;
$$;

-- A turn starts before its worker hears of it. When that answer was lost, the worker asked again and was refused: the
-- machine went off, or waited 10 minutes for a turn that nobody worked on. Until the worker of a turn was heard, the
-- same question now gets the same turn.
alter table public.thread_runs add column heard_at timestamptz;

create or replace function public.start_turn(p_thread_id text, p_state_version integer)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if thread.state = 'running' and thread.state_version = p_state_version + 1 then
    update public.thread_runs set heartbeat_at = pg_catalog.clock_timestamp()
    where thread_id = p_thread_id and state_version = p_state_version + 1 and heard_at is null;
    if found then
      return next thread;
    end if;
    return;
  end if;
  if not found or thread.state <> 'queued' or thread.state_version <> p_state_version then
    return;
  end if;

  update public.thread_runs
  set state_version = p_state_version + 1,
      reserved_until = null,
      heard_at = null,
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

create or replace function public.take_turn(p_thread_id text, p_state_version integer)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if thread.state = 'running' and thread.state_version = p_state_version + 1 then
    update public.thread_runs set heartbeat_at = pg_catalog.clock_timestamp()
    where thread_id = p_thread_id and state_version = p_state_version + 1 and heard_at is null;
    if found then
      return next thread;
    end if;
    return;
  end if;
  if not found or thread.state <> 'queued' or thread.state_version <> p_state_version then
    return;
  end if;

  if exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp()) then
    return;
  end if;

  if (
    select m.state in ('stopping', 'stopped') from public.machines m
    where m.thread_id = p_thread_id
    order by m.started_at desc
    limit 1
  ) then
    return;
  end if;

  insert into public.thread_runs (thread_id, state_version, attempts, heartbeat_at)
  values (p_thread_id, p_state_version + 1, 1, pg_catalog.clock_timestamp())
  on conflict (thread_id) do update set
    state_version = excluded.state_version,
    reserved_until = null,
    retry_at = null,
    heard_at = null,
    heartbeat_at = excluded.heartbeat_at;

  thread := public.transition_thread(p_thread_id, 'start', 'system');
  return next thread;
end;
$$;

drop function public.beat_worker(text, integer, integer, integer, jsonb);

-- A worker asks every 3 seconds, and each question was several writes. A time that is less than 10 seconds old says the
-- same as a new one to everybody who reads it. Whatever changed is still written at once.
create function public.beat_worker(
  p_thread_id text, p_state_version integer, p_step integer default null, p_vitals jsonb default null
)
returns table (working boolean, desktop boolean, controlled boolean, crash text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  is_working boolean;
  machine public.machines;
  to_crash text;
  moment timestamptz := pg_catalog.clock_timestamp();
  old_enough timestamptz := moment - interval '10 seconds';
  by_worker boolean := p_vitals is not null and p_step is not null;
begin
  is_working := exists (
    select 1 from public.threads where id = p_thread_id and state = 'running' and state_version = p_state_version
  );

  if is_working then
    update public.thread_runs set
      heartbeat_at = moment,
      heard_at = case when by_worker then coalesce(heard_at, moment) else heard_at end
    where thread_id = p_thread_id and state_version = p_state_version
      and (heartbeat_at is null or heartbeat_at < old_enough or by_worker and heard_at is null);
    update public.threads set workflow_step = p_step
    where id = p_thread_id and state = 'running' and state_version = p_state_version and workflow_step <> p_step;
  end if;

  select * into machine from public.machines
  where thread_id = p_thread_id and state in ('starting', 'running')
  order by started_at desc limit 1;

  -- Only a heartbeat of a turn carries figures and a step, so no other caller uses up the request.
  if by_worker and machine.crash_requested is not null then
    to_crash := machine.crash_requested;
    update public.machines set crash_requested = null where id = machine.id;
  end if;

  update public.machines set
    seen_at = moment, state = 'running',
    vitals = coalesce(p_vitals, vitals),
    vitals_at = case when p_vitals is null then vitals_at else moment end
  where id = machine.id and state in ('starting', 'running')
    and (state = 'starting' or seen_at is null or seen_at < old_enough or seen_at < started_at
      or p_vitals is not null and (vitals_at is null or vitals_at < old_enough));

  return query select is_working, coalesce(machine.desktop_open, false),
    coalesce(machine.desktop_open and machine.desktop_control_until > moment, false), to_crash;
end;
$$;

create or replace function public.exchange_messages(p_thread_id text, p_state_version integer, p_delivered uuid[] default '{}')
returns setof public.thread_messages
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Almost every heartbeat finds nothing. A lock is a write too.
  if not exists (select 1 from public.thread_messages where thread_id = p_thread_id and delivered_at is null) then
    return;
  end if;

  perform 1 from public.threads where id = p_thread_id for update;

  update public.thread_messages
  set delivered_at = pg_catalog.clock_timestamp(), delivered_version = p_state_version
  where thread_id = p_thread_id and id = any (p_delivered) and delivered_at is null;

  return query
  with open as (
    select m.* from public.thread_messages m
    join public.threads t on t.id = m.thread_id
    where m.thread_id = p_thread_id and m.delivered_at is null
      and t.state = 'running' and t.state_version = p_state_version
  ), handed as (
    update public.thread_messages m set offered_at = pg_catalog.clock_timestamp()
    from open where m.id = open.id and m.offered_at is null
  )
  select * from open order by created_at;
end;
$$;

revoke all on function
  public.room_wait_of(text, integer),
  public.beat_worker(text, integer, integer, jsonb)
from public, anon, authenticated, service_role;

grant execute on function
  public.room_wait_of(text, integer),
  public.beat_worker(text, integer, integer, jsonb)
to service_role;
