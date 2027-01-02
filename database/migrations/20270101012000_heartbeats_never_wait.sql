-- On 2027-01-01 the database stood still for minutes. Every review wrote the row of every live machine and then did the rest
-- of its work, so each heartbeat waited for the whole review. A waiting heartbeat kept the run of its turn, and with that the end
-- of the turn waited too. Now a review locks only the rows of machines that changed, and a heartbeat waits for nobody. Whoever
-- needs several rows takes them in this order: the thread, its run, its machine. Once a review has machines it skips every thread
-- that somebody else has, and comes back to it a minute later.

-- When the last review saw every machine that is not missing. It stands for the time that each review wrote into every row.
create table public.machine_review (
  is_one boolean primary key default true check (is_one),
  observed_at timestamptz not null
);
alter table public.machine_review enable row level security;
revoke all on table public.machine_review from public, anon, authenticated, service_role;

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
      where k.id = o.id and k.state = o.state and k.started_at = o.started_at and k.missing_since is null
    )
  order by o.id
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
      -- It went off and on again between two looks, so it ran until about the last time it was seen on.
      when excluded.started_at > m.started_at
        then greatest(0, extract(epoch from least(excluded.started_at, greatest(m.observed_at, coalesce(
          m.missing_since, (select r.observed_at from public.machine_review r)
        ))) - m.started_at))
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
    order by t.id
  loop
    perform public.postpone_thread(refused.id, refused.state_version,
      pg_catalog.clock_timestamp() + interval '1 minute', p_no_room => refused.no_room);
  end loop;

  -- From here on machines are locked: only those that changed, and always by id, so that two reviews do not wait in a circle.
  -- A thread is never waited for any more, because whoever has it may wait for one of these machines.
  perform public.record_machines(p_machines, p_observed_at);

  with changed as (
    select m.id, o.reason
    from public.machines m
    join pg_catalog.jsonb_to_recordset(p_machines || p_ended) as o (id text, reason text) on o.id = m.id
    where m.ended_because is distinct from o.reason
    order by m.id
    for no key update of m
  )
  update public.machines m set ended_because = changed.reason from changed where m.id = changed.id;

  with gone as (
    select m.id from public.machines m
    where m.state <> 'destroyed'
      and (
        m.missing_since < p_observed_at - interval '2 minutes'
          and m.id not in (select o.id from pg_catalog.jsonb_to_recordset(p_machines) as o (id text))
        or m.id in (select o.id from pg_catalog.jsonb_to_recordset(p_ended) as o (id text))
      )
    order by m.id
    for no key update of m
  )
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
  from gone where m.id = gone.id;

  with missing as (
    select m.id from public.machines m
    where m.state <> 'destroyed' and m.missing_since is null and m.observed_at < p_observed_at
      and m.id not in (select o.id from pg_catalog.jsonb_to_recordset(p_machines) as o (id text))
    order by m.id
    for no key update of m
  )
  update public.machines m set missing_since = p_observed_at from missing where m.id = missing.id;

  perform public.fail_lost_turns(interval '10 minutes');

  with long as (
    select t.id, t.state_version
    from public.threads t
    join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
    where t.state = 'running' and h.created_at < pg_catalog.clock_timestamp() - interval '4 hours'
      and not exists (
        select 1 from public.notices n where n.thread_id = t.id and n.state_version = t.state_version and n.kind = 'long_task'
      )
    for key share of t skip locked
  )
  insert into public.notices (thread_id, state_version, kind)
  select long.id, long.state_version, 'long_task' from long
  on conflict do nothing;

  -- Nothing is written while no machine is on, so that the disk can rest.
  insert into public.machine_review as r (observed_at)
  select p_observed_at
  where exists (
    select 1 from pg_catalog.jsonb_to_recordset(p_machines) as o (state text) where o.state in ('starting', 'running')
  )
  on conflict (is_one) do update set observed_at = excluded.observed_at where r.observed_at < excluded.observed_at;

  return query
  select o.id, t.id, t.state_version,
    t.state = 'running'
      or t.state = 'queued' and coalesce(r.reserved_until > pg_catalog.clock_timestamp(), false),
    t.state not in ('queued', 'running'),
    greatest(t.updated_at, m.desktop_seen_at),
    m.seen_at,
    -- The last of thread_turns, without reading the ones before it.
    (
      select h.state_version::text from public.thread_history h
      where h.thread_id = t.id and h.action = 'start' and not h.detail ? 'never_ran'
      order by h.state_version desc
      limit 1
    ),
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

-- A thread that somebody changes right now is not lost.
create or replace function public.fail_lost_turns(p_older_than interval)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  lost record;
  failed integer := 0;
  moment timestamptz := pg_catalog.clock_timestamp();
  steady timestamptz;
begin
  -- Nothing is written while nothing runs, so that the disk can rest.
  if not exists (select 1 from public.threads where state = 'running') then
    return 0;
  end if;
  insert into public.turn_watch as w (looked_at, steady_since) values (moment, moment)
  on conflict (is_one) do update set
    looked_at = moment,
    steady_since = case when w.looked_at < moment - interval '3 minutes' then moment else w.steady_since end
  returning w.steady_since into steady;

  for lost in
    select t.id, t.state_version, t.workflow_step, coalesce(latest.is_off, false) as is_off
    from public.threads t
    join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
    left join lateral (
      select m.state not in ('starting', 'running') as is_off
      from public.machines m where m.thread_id = t.id order by m.started_at desc limit 1
    ) latest on true
    where t.state = 'running'
      and case when latest.is_off then r.heartbeat_at < moment - interval '1 minute'
        else greatest(r.heartbeat_at, steady) < moment - p_older_than end
    for update of t skip locked
  loop
    if public.fail_turn(lost.id, lost.state_version, pg_catalog.jsonb_build_object(
      'code', 'machine_lost',
      'message', pg_catalog.format(
        case when lost.is_off then 'The machine went off during step %s and sent no reason.'
          else 'The machine stopped answering during step %s and sent no reason.' end, lost.workflow_step + 1)
    )) then
      failed := failed + 1;
    end if;
  end loop;
  return failed;
end;
$$;

create or replace function public.settle_by_rules()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  moment timestamptz := pg_catalog.clock_timestamp();
  settled integer;
begin
  with due as (
    select t.id, case when t.landed_at > t.updated_at or t.landed_at is not null and not public.unread(t)
      then 'landed' else 'inactive' end as because
    from public.threads t
    where t.settled_at is null
      and t.state in ('done', 'failed', 'canceled')
      and t.recipe_run_id is null
      and t.pinned_at is null
      and (t.snoozed_until is null or t.snoozed_until <= moment)
      and not (public.went_wrong(t) and public.unread(t))
      and (
        t.landed_at > t.updated_at
        or t.landed_at is not null and not public.unread(t)
        or greatest(t.updated_at, t.used_at, t.read_at, t.snoozed_until)
          < moment - pg_catalog.make_interval(days => public.settle_after_days(t.owner_id))
      )
    for no key update skip locked
  )
  update public.threads t set settled_at = moment, settled_because = due.because from due where t.id = due.id;
  get diagnostics settled = row_count;
  return settled;
end;
$$;

-- A worker asks every 2 or 3 seconds. A row that somebody else has locked is left alone: the next question, seconds later, writes
-- the same, and whoever reads these times allows for a minute or more. A crash that was asked for stays until it was handed over.
create or replace function public.beat_worker(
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
  known_step integer;
  machine record;
  to_crash text;
  moment timestamptz := pg_catalog.clock_timestamp();
  by_worker boolean := p_vitals is not null and p_step is not null;
  -- A machine that only waits says less.
  old_enough timestamptz := moment - case when p_step is null then interval '20 seconds' else interval '10 seconds' end;
begin
  select t.workflow_step into known_step from public.threads t
  where t.id = p_thread_id and t.state = 'running' and t.state_version = p_state_version;
  is_working := found;

  if is_working then
    if known_step <> p_step then
      update public.threads set workflow_step = p_step
      where id = (
        select t.id from public.threads t
        where t.id = p_thread_id and t.state = 'running' and t.state_version = p_state_version
        for no key update skip locked
      );
    end if;
    update public.thread_runs set
      heartbeat_at = moment,
      heard_at = case when by_worker then coalesce(heard_at, moment) else heard_at end
    where thread_id = (
      select r.thread_id from public.thread_runs r
      where r.thread_id = p_thread_id and r.state_version = p_state_version
        and (r.heartbeat_at is null or r.heartbeat_at < old_enough or by_worker and r.heard_at is null)
      for no key update skip locked
    );
  end if;

  select m.id, m.state, m.started_at, m.seen_at, m.vitals_at, m.desktop_open, m.desktop_control_until, m.crash_requested into machine
  from public.machines m
  where m.thread_id = p_thread_id and m.state in ('starting', 'running')
  order by m.started_at desc limit 1;

  -- Only a heartbeat of a turn carries figures and a step, so no other caller uses up the request.
  if by_worker and machine.crash_requested is not null then
    select m.crash_requested into to_crash from public.machines m where m.id = machine.id for no key update skip locked;
    if to_crash is not null then
      update public.machines set crash_requested = null where id = machine.id;
    end if;
  end if;

  if machine.state = 'starting' or machine.seen_at is null or machine.seen_at < old_enough or machine.seen_at < machine.started_at
    or p_vitals is not null and (machine.vitals_at is null or machine.vitals_at < old_enough) then
    update public.machines set
      seen_at = moment, state = 'running',
      vitals = coalesce(p_vitals, vitals),
      vitals_at = case when p_vitals is null then vitals_at else moment end
    where id = (
      select m.id from public.machines m
      where m.id = machine.id and m.state in ('starting', 'running')
      for no key update skip locked
    );
  end if;

  return query select is_working, coalesce(machine.desktop_open, false),
    coalesce(machine.desktop_open and machine.desktop_control_until > moment, false), to_crash;
end;
$$;

-- Everybody who wanted a thread waited for one lock, from when threads were counted. The row of the thread is enough: whoever gets
-- it looks again, because the one before may have just reserved it.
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
  loop
    select t.* into thread
    from public.threads t
    where t.state = 'queued'
      and public.waits_for_claude(t) is null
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
    if greatest(run.reserved_until, run.retry_at) > pg_catalog.clock_timestamp() then
      continue;
    end if;

    if private.fails_without_claude(thread) then
      continue;
    end if;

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
      no_room = run.no_room,
      no_room_since = run.no_room_since,
      heartbeat_at = null;
    return next thread;
    return;
  end loop;
end;
$$;

-- The runs of a group are counted, so here one still goes after the other, but nobody waits to hear that there is nothing to do.
create or replace function public.take_recipe_run(p_until timestamptz, p_first boolean default false)
returns setof public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
begin
  if not exists (
    select 1 from public.recipe_runs r
    where r.state in ('queued', 'running', 'waiting')
      and (r.leased_until is null or r.leased_until <= pg_catalog.clock_timestamp())
      and (
        r.due
        or r.leased_until is not null
        or exists (
          select 1 from public.recipe_records c join public.threads t on t.id = c.thread_id
          where c.run_id = r.id and c.state = 'pending'
            and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version
        )
      )
  ) then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('claim_recipe_run', 0));

  select r.* into run
  from public.recipe_runs r
  where r.state in ('queued', 'running', 'waiting')
    and (not p_first or r.version = 1 and r.recipe in ('one-pr', 'blind-build', 'land', 'visual-evidence', 'ten-one-two-one', 'tidy')
      and exists (select 1 from public.recipes k where k.id = r.recipe_id and k.project_id is null))
    and (r.leased_until is null or r.leased_until <= pg_catalog.clock_timestamp())
    and (
      r.due
      or r.leased_until is not null
      or exists (
        select 1 from public.recipe_records c join public.threads t on t.id = c.thread_id
        where c.run_id = r.id and c.state = 'pending'
          and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version
      )
    )
    and (
      r.state <> 'queued'
      or r.concurrency_limit is null
      or r.concurrency_limit > (
        select count(*) from public.recipe_runs o
        where o.project_id = r.project_id and o.concurrency_group = r.concurrency_group
          and o.state in ('running', 'waiting')
      )
    )
  order by r.updated_at
  limit 1
  for update skip locked;
  if not found then
    return;
  end if;

  update public.recipe_records c set
    state = case t.state when 'done' then 'done' else 'failed' end,
    settled_at = pg_catalog.clock_timestamp(),
    result = case when t.state = 'done' then pg_catalog.jsonb_build_object(
      'thread_id', t.id,
      'response', t.response,
      'outputs', t.outputs,
      'artifacts', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', a.id, 'thread_id', a.thread_id, 'name', a.name, 'type', a.type, 'size', a.size, 'sha256', a.sha256
        ) order by a.seq), '[]')
        from public.artifacts a where a.thread_id = t.id
      )
    ) end,
    error = case t.state
      when 'failed' then pg_catalog.format('Thread %s failed: %s', t.id, t.failure ->> 'message')
      when 'canceled' then pg_catalog.format('Thread %s was canceled', t.id)
    end
  from public.threads t
  where c.run_id = run.id and c.state = 'pending' and t.id = c.thread_id
    and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version;

  update public.recipe_runs r set
    due = false,
    leased_until = p_until,
    state_version = r.state_version + case when r.state = 'queued' then 1 else 0 end,
    state = case when r.state = 'queued' then 'running' else r.state end,
    updated_at = pg_catalog.clock_timestamp()
  where r.id = run.id
  returning * into run;
  return next run;
end;
$$;

-- The lists ask this of every thread, and only a queued one can wait. Now nothing is looked up for the others, as with
-- waits_for_room.
create function public.claude_wait_of(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('name', a.name, 'until', a.held_until)
  from (select (private.claude_account_for(thread)).*) a
  where a.held_until > pg_catalog.clock_timestamp();
$$;

create or replace function public.waits_for_claude(thread public.threads)
returns jsonb
language sql
stable
return case when thread.state = 'queued' then public.claude_wait_of(thread) end;

-- The account of the next turn as a list shows it. What each turn used and what fast mode costs take a look at every call to
-- Claude, and only the page of a thread shows them.
create function public.next_claude(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('name', a.name,
    'state', case when a.held_until <= pg_catalog.clock_timestamp() then 'connected' else a.state end,
    'until', case when a.held_until > pg_catalog.clock_timestamp() then a.held_until end)
  from private.claude_account_for(thread) a
  where a.id is not null;
$$;

revoke all on function public.claude_wait_of(public.threads), public.next_claude(public.threads)
from public, anon, authenticated, service_role;
grant execute on function public.claude_wait_of(public.threads), public.next_claude(public.threads) to service_role;
