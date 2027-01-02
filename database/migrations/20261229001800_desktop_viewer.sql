alter table public.machines
  add column desktop_seen_at timestamptz,
  add column desktop_control_until timestamptz;

grant update (desktop_seen_at, desktop_control_until) on table public.machines to service_role;

drop function public.beat_worker(text, integer, integer);
drop function public.review_machines(jsonb, timestamptz);

create function public.beat_worker(p_thread_id text, p_state_version integer, p_step integer default null)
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

  update public.machines set seen_at = pg_catalog.clock_timestamp()
  where thread_id = p_thread_id and state in ('starting', 'running')
  returning desktop_open, desktop_open and desktop_control_until > pg_catalog.clock_timestamp()
  into is_open, is_controlled;

  return query select is_working, coalesce(is_open, false), coalesce(is_controlled, false);
end;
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
  turn_id text,
  watched boolean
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
    greatest(t.updated_at, m.desktop_seen_at),
    m.seen_at,
    (select turns.turn_id from public.thread_turns(t.id) turns order by turns.started_at desc limit 1),
    coalesce(m.desktop_open and m.desktop_seen_at > pg_catalog.clock_timestamp() - interval '90 seconds', false)
  from pg_catalog.jsonb_to_recordset(p_machines) as o (id text, thread_id text)
  join public.threads t on t.id = o.thread_id
  left join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
  left join public.machines m on m.id = o.id;
end;
$$;

revoke all on function
  public.beat_worker(text, integer, integer),
  public.review_machines(jsonb, timestamptz)
from public, anon, authenticated, service_role;

grant execute on function
  public.beat_worker(text, integer, integer),
  public.review_machines(jsonb, timestamptz)
to service_role;
