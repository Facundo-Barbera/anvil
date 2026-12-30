-- AWS sometimes has no room for a machine. The thread then waits, and the wait is not a failed start.
alter table public.thread_runs
  add column no_room text,
  add column no_room_since timestamptz;

-- The error AWS would give for this thread, so that Verify can rehearse a full account without filling it. Only the
-- owner of the database can set it: no other role gets update on this column.
alter table public.threads add column rehearsed_aws_error text;

alter table public.machines
  add column vitals jsonb check (jsonb_typeof(vitals) = 'object'),
  add column vitals_at timestamptz,
  add column ended_because text,
  drop column free_mb,
  alter column crash_requested drop default,
  alter column crash_requested drop not null,
  alter column crash_requested type text using null,
  add constraint machines_crash_requested_check check (crash_requested in ('worker', 'machine'));

create table public.lost_machines (
  thread_id text not null references public.threads (id),
  -- The turn that was lost.
  state_version integer not null,
  machine_id text references public.machines (id),
  lost_at timestamptz not null default clock_timestamp(),
  step integer not null,
  step_kind text not null,
  vitals jsonb,
  vitals_at timestamptz,
  worker_end text check (worker_end in ('out_of_memory', 'crashed', 'killed')),
  -- False when the machine was already off before anvil touched it.
  was_on boolean not null,
  ec2_state text,
  ec2_reason text,
  host_check text,
  system_check text,
  console text,
  examined_at timestamptz,
  journal text,
  journal_ended_at timestamptz,
  primary key (thread_id, state_version)
);

create index lost_machines_machine on public.lost_machines (machine_id, lost_at desc);

alter table public.lost_machines enable row level security;
revoke all on table public.lost_machines from public, anon, authenticated, service_role;
grant select on table public.lost_machines to service_role;

create function public.utc(moment timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select pg_catalog.to_char(moment at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
$$;

create function public.describe_vitals(p_vitals jsonb)
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(pg_catalog.concat_ws(', ',
    (p_vitals #>> '{memory,freeMb}') || coalesce(' of ' || (p_vitals #>> '{memory,totalMb}'), '') || ' MB of memory free',
    (p_vitals #>> '{disk,freeMb}') || ' of ' || (p_vitals #>> '{disk,totalMb}') || ' MB of disk free',
    'load ' || (p_vitals ->> 'load') || ' on ' || (p_vitals ->> 'cpus') || ' CPUs',
    'biggest processes ' || (
      select pg_catalog.string_agg(pg_catalog.format('%s %s MB', item ->> 'name', item ->> 'memoryMb'), ' + ' order by place)
      from pg_catalog.jsonb_array_elements(p_vitals -> 'processes') with ordinality as listed (item, place)
    ),
    'killed for lack of memory since it started: ' || (p_vitals ->> 'oomKills')
      || coalesce(', the last one ' || (p_vitals ->> 'lastOomKill'), '')
  ), '');
$$;

create or replace function public.describe_machine(p_thread_id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.format('Machine %s (%s) is %s', m.id, m.runs_on, m.state)
    || coalesce(', last answered at ' || public.utc(m.seen_at), ', never answered')
    || coalesce('. Last figures, at ' || public.utc(m.vitals_at) || ': ' || public.describe_vitals(m.vitals), '')
    || '.'
  from public.machines m
  where m.thread_id = p_thread_id
  order by m.started_at desc
  limit 1;
$$;

-- Only what the data proves. Little memory or an earlier kill for lack of memory proves nothing about the machine.
-- PostgREST offers this as a column of a lost machine.
create function public.loss_cause(lost public.lost_machines)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when lost.worker_end = 'out_of_memory' then 'Memory ran out, and the kernel killed the worker'
    when pg_catalog.concat_ws(' ', lost.console, lost.journal) ~* 'kernel panic' then 'The kernel of the machine panicked'
    when lost.ec2_reason like 'Server.%' then 'AWS ended the machine'
    when lost.ec2_reason like 'Client.InstanceInitiatedShutdown%' then 'The machine was turned off from inside'
    when lost.ec2_reason like 'Client.UserInitiatedShutdown%' and not lost.was_on
      then 'The machine was stopped or deleted through AWS, and not by anvil'
    when lost.host_check = 'impaired' then 'AWS reported a problem with the hardware of the machine'
    when lost.worker_end = 'crashed' then 'The worker ended by itself with an error'
    else 'Unknown'
  end;
$$;

create function public.describe_loss(lost public.lost_machines)
returns text
language sql
stable
set search_path = ''
as $$
  select pg_catalog.concat_ws(' ',
    'Cause: ' || public.loss_cause(lost) || '.',
    'EC2 state: ' || lost.ec2_state || coalesce(', ' || lost.ec2_reason, '')
      || coalesce(', hardware check ' || lost.host_check, '') || coalesce(', system check ' || lost.system_check, '') || '.',
    'Its log ended at ' || public.utc(lost.journal_ended_at) || '.',
    'Last kernel lines of its log: ' || nullif(pg_catalog.replace(lost.journal, E'\n', ' | '), ''),
    'Last kernel lines of its console: ' || nullif(pg_catalog.replace(lost.console, E'\n', ' | '), '')
  );
$$;

-- PostgREST offers this as a column of a thread. A machine that is on means that AWS had room.
create function public.waits_for_room(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('reason', r.no_room, 'since', r.no_room_since)
  from public.thread_runs r
  where thread.state = 'queued'
    and r.thread_id = thread.id
    and r.state_version = thread.state_version
    and r.no_room is not null
    and not exists (
      select 1 from public.machines m where m.thread_id = thread.id and m.state in ('starting', 'running')
    );
$$;

create or replace function public.machine_report(thread public.threads)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(pg_catalog.concat_ws(' ',
    (
      select pg_catalog.format('Waiting for room in AWS since %s: %s. It is tried every minute, starts by itself when there is room, and does not count as a failed start.',
        public.utc((wait ->> 'since')::timestamptz), wait ->> 'reason')
      from public.waits_for_room(thread) as wait
      where wait is not null
    ),
    public.describe_machine(thread.id),
    (
      select pg_catalog.string_agg(pg_catalog.concat_ws(' ',
        pg_catalog.format('Lost at %s: %s', public.utc(entry.created_at), entry.detail -> 'failure' ->> 'message'),
        (
          select public.describe_loss(lost) from public.lost_machines lost
          where lost.thread_id = entry.thread_id and lost.state_version = entry.state_version - 1
        )), ' ' order by entry.state_version)
      from public.machine_losses(thread.id) entry
    )
  ), '');
$$;

create or replace function public.fail_turn(p_thread_id text, p_state_version integer, p_failure jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  failure jsonb := p_failure;
  is_lost boolean := p_failure ->> 'code' = 'machine_lost';
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if not found or thread.state_version <> p_state_version or thread.state not in ('queued', 'running') then
    return false;
  end if;

  if is_lost then
    failure := pg_catalog.jsonb_set(failure, '{message}', pg_catalog.to_jsonb(
      pg_catalog.concat_ws(' ', failure ->> 'message', public.describe_machine(p_thread_id))
    ));
    insert into public.lost_machines
      (thread_id, state_version, machine_id, step, step_kind, vitals, vitals_at, worker_end, was_on, ec2_state, ec2_reason)
    select p_thread_id, p_state_version, m.id, thread.workflow_step,
      coalesce((
        select kind from pg_catalog.jsonb_object_keys(thread.workflow -> 'steps' -> thread.workflow_step) as kind
        where kind in ('run', 'agent', 'approval')
      ), 'agent'),
      m.vitals, m.vitals_at, p_failure ->> 'workerEnd',
      coalesce(m.state in ('starting', 'running'), false), m.state, m.ended_because
    from (select 1) as one
    left join lateral (
      select * from public.machines where thread_id = p_thread_id order by started_at desc limit 1
    ) m on true;
  end if;

  if thread.state = 'queued' then
    thread := public.transition_thread(
      p_thread_id, 'start', 'system', p_detail => '{"never_ran": true}'
    );
  end if;
  perform public.transition_thread(
    p_thread_id,
    case
      when is_lost and (select count(*) from public.machine_losses(p_thread_id)) < 2 then 'requeue'
      else 'fail'
    end,
    'system', p_detail => pg_catalog.jsonb_build_object('failure', failure)
  );
  delete from public.thread_runs where thread_id = p_thread_id;
  return true;
end;
$$;

-- A machine that EC2 shows as off while its thread works was not stopped by anvil, which queues the thread again.
create or replace function public.fail_lost_turns(p_older_than interval)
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
    select t.id, t.state_version, t.workflow_step, coalesce(latest.is_off, false) as is_off
    from public.threads t
    join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
    left join lateral (
      select m.state not in ('starting', 'running') as is_off
      from public.machines m where m.thread_id = t.id order by m.started_at desc limit 1
    ) latest on true
    where t.state = 'running'
      and r.heartbeat_at < pg_catalog.clock_timestamp()
        - case when latest.is_off then interval '1 minute' else p_older_than end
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

create function public.record_loss_evidence(p_machine_id text, p_evidence jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.lost_machines set
    ec2_state = coalesce(p_evidence ->> 'state', ec2_state),
    ec2_reason = coalesce(p_evidence ->> 'reason', ec2_reason),
    host_check = p_evidence ->> 'host_check',
    system_check = p_evidence ->> 'system_check',
    console = p_evidence ->> 'console',
    examined_at = pg_catalog.clock_timestamp()
  where (thread_id, state_version) = (
    select l.thread_id, l.state_version from public.lost_machines l
    where l.machine_id = p_machine_id order by l.lost_at desc limit 1
  ) and examined_at is null;
$$;

create function public.record_lost_journal(
  p_thread_id text, p_state_version integer, p_journal text, p_ended_at timestamptz default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.lost_machines set journal = p_journal, journal_ended_at = p_ended_at
  where thread_id = p_thread_id and state_version = p_state_version and journal is null;
$$;

drop function public.beat_worker(text, integer, integer, integer);

-- p_free_mb is only for the web version that runs until this release ends.
create function public.beat_worker(
  p_thread_id text, p_state_version integer, p_step integer default null, p_free_mb integer default null,
  p_vitals jsonb default null
)
returns table (working boolean, desktop boolean, controlled boolean, crash text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  is_working boolean;
  is_open boolean;
  is_controlled boolean;
  to_crash text;
  figures jsonb := coalesce(p_vitals, case when p_free_mb is not null
    then pg_catalog.jsonb_build_object('memory', pg_catalog.jsonb_build_object('freeMb', p_free_mb)) end);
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

  -- Only a heartbeat of a turn carries figures and a step, so no other caller uses up the request.
  if p_vitals is not null and p_step is not null then
    select crash_requested into to_crash from public.machines
    where thread_id = p_thread_id and state in ('starting', 'running') and crash_requested is not null;
    update public.machines set crash_requested = null
    where thread_id = p_thread_id and crash_requested is not null;
  end if;

  update public.machines set
    seen_at = pg_catalog.clock_timestamp(), state = 'running',
    vitals = coalesce(figures, vitals),
    vitals_at = case when figures is null then vitals_at else pg_catalog.clock_timestamp() end
  where thread_id = p_thread_id and state in ('starting', 'running')
  returning desktop_open, desktop_open and desktop_control_until > pg_catalog.clock_timestamp()
  into is_open, is_controlled;

  return query select is_working, coalesce(is_open, false), coalesce(is_controlled, false), to_crash;
end;
$$;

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
      no_room = run.no_room,
      no_room_since = run.no_room_since,
      heartbeat_at = null;
    return next thread;
    return;
  end loop;
end;
$$;

drop function public.postpone_thread(text, integer, timestamptz, text);

-- Without an error, the attempt does not count. p_no_room is what AWS said when it had no room.
create function public.postpone_thread(
  p_thread_id text, p_state_version integer, p_retry_at timestamptz, p_error text default null, p_no_room text default null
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
    last_error = coalesce(p_error, last_error),
    no_room = p_no_room,
    no_room_since = case when p_no_room is not null then coalesce(no_room_since, pg_catalog.clock_timestamp()) end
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

drop function public.review_machines(jsonb, timestamptz);

-- p_ended are the machines that EC2 still shows after their end, with its reason.
create function public.review_machines(p_machines jsonb, p_observed_at timestamptz, p_ended jsonb default '[]')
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
      m.observed_at < p_observed_at - interval '2 minutes'
      or m.id in (select o.id from pg_catalog.jsonb_to_recordset(p_ended) as o (id text))
    );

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

-- A machine that started long after it was asked for had to wait for AWS or was tried again, so it says nothing
-- about how long a start takes.
create or replace function public.new_machine_seconds()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.round(
    percentile_cont(0.5) within group (order by extract(epoch from recent.started_at - recent.asked_at))
  )::integer
  from (
    select started.created_at as started_at, asked.created_at as asked_at
    from public.machines m
    cross join lateral (
      select h.state_version, h.created_at
      from public.thread_history h
      where h.thread_id = m.thread_id
        and h.action = 'start'
        and not h.detail ? 'never_ran'
        and h.created_at > m.created_at
      order by h.state_version
      limit 1
    ) started
    join public.thread_history asked
      on asked.thread_id = m.thread_id and asked.state_version = started.state_version - 1
    where m.created_at < asked.created_at + interval '2 minutes'
    order by m.created_at desc
    limit 3
  ) recent;
$$;

revoke all on function
  public.utc(timestamptz),
  public.describe_vitals(jsonb),
  public.loss_cause(public.lost_machines),
  public.describe_loss(public.lost_machines),
  public.waits_for_room(public.threads),
  public.record_loss_evidence(text, jsonb),
  public.record_lost_journal(text, integer, text, timestamptz),
  public.beat_worker(text, integer, integer, integer, jsonb),
  public.postpone_thread(text, integer, timestamptz, text, text),
  public.review_machines(jsonb, timestamptz, jsonb)
from public, anon, authenticated, service_role;

grant execute on function
  public.loss_cause(public.lost_machines),
  public.waits_for_room(public.threads),
  public.record_loss_evidence(text, jsonb),
  public.record_lost_journal(text, integer, text, timestamptz),
  public.beat_worker(text, integer, integer, integer, jsonb),
  public.postpone_thread(text, integer, timestamptz, text, text),
  public.review_machines(jsonb, timestamptz, jsonb)
to service_role;
