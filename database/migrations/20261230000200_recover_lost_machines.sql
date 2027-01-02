alter table public.machines add column free_mb integer check (free_mb >= 0);

drop function public.beat_worker(text, integer, integer);

create function public.beat_worker(
  p_thread_id text, p_state_version integer, p_step integer default null, p_free_mb integer default null
)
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

  update public.machines set
    seen_at = pg_catalog.clock_timestamp(), state = 'running', free_mb = coalesce(p_free_mb, free_mb)
  where thread_id = p_thread_id and state in ('starting', 'running')
  returning desktop_open, desktop_open and desktop_control_until > pg_catalog.clock_timestamp()
  into is_open, is_controlled;

  return query select is_working, coalesce(is_open, false), coalesce(is_controlled, false);
end;
$$;

create function public.describe_machine(p_thread_id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.format('Machine %s (%s) is %s', m.id, m.runs_on, m.state)
    || coalesce(', last answered at '
      || pg_catalog.to_char(m.seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ', never answered')
    || coalesce(' with ' || m.free_mb || ' MB of memory free', '') || '.'
  from public.machines m
  where m.thread_id = p_thread_id
  order by m.started_at desc
  limit 1;
$$;

-- The times a machine was lost since somebody last asked the thread for something.
create function public.machine_losses(p_thread_id text)
returns setof public.thread_history
language sql
stable
security definer
set search_path = ''
as $$
  select h.*
  from public.thread_history h
  where h.thread_id = p_thread_id
    and h.detail -> 'failure' ->> 'code' = 'machine_lost'
    and h.state_version > (
      select max(asked.state_version) from public.thread_history asked
      where asked.thread_id = p_thread_id and asked.actor_kind <> 'system'
    )
  order by h.state_version;
$$;

-- PostgREST offers this as the column machine_report of a thread.
create function public.machine_report(thread public.threads)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(pg_catalog.concat_ws(' ',
    public.describe_machine(thread.id),
    (
      select pg_catalog.string_agg(pg_catalog.format('Lost at %s: %s',
        pg_catalog.to_char(lost.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        lost.detail -> 'failure' ->> 'message'), ' ' order by lost.state_version)
      from public.machine_losses(thread.id) lost
    )
  ), '');
$$;

-- A turn whose machine was lost runs again from the same disk and conversation, twice at most.
create or replace function public.fail_turn(p_thread_id text, p_state_version integer, p_failure jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  detail jsonb := pg_catalog.jsonb_build_object('failure', p_failure);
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
    p_thread_id,
    case
      when p_failure ->> 'code' = 'machine_lost'
        and (select count(*) from public.machine_losses(p_thread_id)) < 2 then 'requeue'
      else 'fail'
    end,
    'system', p_detail => detail
  );
  delete from public.thread_runs where thread_id = p_thread_id;
  return true;
end;
$$;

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
    select t.id, t.state_version, t.workflow_step
    from public.threads t
    join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
    where t.state = 'running'
      and r.heartbeat_at < pg_catalog.clock_timestamp() - p_older_than
  loop
    if public.fail_turn(lost.id, lost.state_version, pg_catalog.jsonb_build_object(
      'code', 'machine_lost',
      'message', pg_catalog.concat_ws(' ',
        pg_catalog.format('The machine stopped answering during step %s and sent no reason.', lost.workflow_step + 1),
        public.describe_machine(lost.id))
    )) then
      failed := failed + 1;
    end if;
  end loop;
  return failed;
end;
$$;

revoke all on function
  public.beat_worker(text, integer, integer, integer),
  public.describe_machine(text),
  public.machine_losses(text),
  public.machine_report(public.threads)
from public, anon, authenticated, service_role;

grant execute on function
  public.beat_worker(text, integer, integer, integer),
  public.machine_report(public.threads)
to service_role;
