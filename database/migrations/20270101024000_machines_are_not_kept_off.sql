-- A machine that was idle for 10 minutes went off and kept its disk for 4 hours. Now it is deleted, because its work is in S3 and a
-- later message starts another one from there. One goes off only while its work still has to be saved, or to start again after
-- it was lost. So the review also says whether the last save without a turn failed.
drop function public.review_machines(jsonb, timestamptz, jsonb);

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
  lost boolean,
  finished boolean,
  save_failed boolean,
  is_check boolean,
  vitals jsonb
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
    ),
    t.state not in ('queued', 'running')
      and (t.settled_at is not null or t.state = 'canceled' or (t.is_test or t.is_rehearsal) and t.keeps_machine is not true)
      and not coalesce(m.desktop_open and m.desktop_seen_at > pg_catalog.clock_timestamp() - interval '90 seconds', false),
    coalesce(m.save_error is not null and m.save_tried_at > t.updated_at, false),
    t.is_test or t.is_rehearsal,
    case when m.state = 'running' and m.vitals_at > pg_catalog.clock_timestamp() - interval '1 minute' then m.vitals end
  from pg_catalog.jsonb_to_recordset(p_machines || p_ended) as o (id text, thread_id text)
  join public.threads t on t.id = o.thread_id
  left join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
  left join public.machines m on m.id = o.id;
end;
$$;

revoke all on function public.review_machines(jsonb, timestamptz, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.review_machines(jsonb, timestamptz, jsonb) to service_role;

-- A machine that is off is looked at each minute until its work was saved and it is gone. One that could not be saved waits for a new
-- worker, which a release brings, and one whose thread is queued waits for its turn.
create or replace function private.aws_is_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.threads where state = 'running')
    or exists (
      select 1 from public.machines m
      join public.threads t on t.id = m.thread_id
      where m.state in ('starting', 'running', 'stopping')
        or m.state = 'stopped' and (m.missing_since is not null or case
          when exists (select 1 from public.notices n where n.thread_id = t.id and n.state_version = t.state_version and n.kind = 'save_failed')
            then exists (select 1 from private.waking w where w.released_at > pg_catalog.clock_timestamp() - interval '11 minutes')
          else t.state <> 'queued'
        end))
    or exists (select 1 from public.environment_builds where state = 'building')
    -- The disk of a dev server becomes a snapshot within minutes, and that goes after 4 hours.
    or exists (
      select 1 from public.dev_servers s
      where s.state in ('building', 'starting', 'running')
        or s.updated_at > pg_catalog.clock_timestamp() - interval '10 minutes'
        or s.updated_at between pg_catalog.clock_timestamp() - interval '4 hours 10 minutes' and pg_catalog.clock_timestamp() - interval '4 hours')
    or exists (select 1 from public.dev_server_switch where not is_on and changed_at > pg_catalog.clock_timestamp() - interval '65 minutes');
$$;
