-- How long the last new machines took, from the message to the start of the work.
create function public.new_machine_seconds()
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
    order by m.created_at desc
    limit 3
  ) recent;
$$;

revoke all on function public.new_machine_seconds() from public, anon, authenticated, service_role;
grant execute on function public.new_machine_seconds() to service_role;
