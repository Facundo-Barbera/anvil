-- anvil asked GitHub every minute about every flow that waits for it, also where the webhook of GitHub says when something
-- happened. There it now asks when the webhook comes, once more at the next minute in case GitHub was not ready, and
-- otherwise every 10 minutes. Where no webhook comes it still asks every minute.

-- When GitHub last sent each event of each repository.
create table public.github_webhooks (
  repository text not null check (repository = pg_catalog.lower(repository)),
  event text not null,
  heard_at timestamptz not null,
  primary key (repository, event)
);
alter table public.github_webhooks enable row level security;
revoke all on table public.github_webhooks from public, anon, authenticated, service_role;

-- When GitHub last answered about a wait.
alter table public.recipe_records add column looked_at timestamptz;

-- The waits for GitHub to look at now. A wait with pull also ends by what has no webhook here, such as a review.
create function private.event_waits()
returns setof public.recipe_records
language sql
stable
security definer
set search_path = ''
as $$
  select c.* from public.recipe_runs r
  join public.recipe_records c on c.run_id = r.id
  join public.projects j on j.id = r.project_id
  left join public.github_webhooks h on h.repository = pg_catalog.lower(j.repository)
    and h.event = case c.options ->> 'event'
      when 'github.checks' then 'check_suite' when 'github.workflow_run' then 'workflow_run' when 'github.deployment' then 'deployment_status' end
    and h.heard_at > pg_catalog.clock_timestamp() - interval '1 day'
  where r.state in ('queued', 'running', 'waiting') and c.kind = 'wait' and c.state = 'pending' and c.options ->> 'event' is not null
    and (c.looked_at is null or h.repository is null or c.options -> 'match' ? 'pull'
      or c.looked_at < h.heard_at + interval '30 seconds'
      or c.looked_at < pg_catalog.clock_timestamp() - interval '10 minutes');
$$;

-- With a repository, GitHub just said that something happened there, and all that is waited for in it counts.
create function public.take_event_waits(p_repository text default null, p_event text default null)
returns setof public.recipe_records
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_repository is null then
    return query select * from private.event_waits();
    return;
  end if;
  if p_event is not null then
    insert into public.github_webhooks as h (repository, event, heard_at)
    values (pg_catalog.lower(p_repository), p_event, pg_catalog.clock_timestamp())
    on conflict (repository, event) do update set heard_at = excluded.heard_at;
  end if;
  return query select c.* from public.recipe_runs r
    join public.recipe_records c on c.run_id = r.id
    join public.projects j on j.id = r.project_id
    where r.state in ('queued', 'running', 'waiting') and c.kind = 'wait' and c.state = 'pending' and c.options ->> 'event' is not null
      and pg_catalog.lower(j.repository) = pg_catalog.lower(p_repository);
end;
$$;

-- A backend from before this does not say when it looked, and then the wait stays due.
drop function public.mark_recipe_wait(text, text, text, text);
create function public.mark_recipe_wait(p_run_id text, p_job text, p_name text, p_stuck text, p_looked_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.recipe_records set stuck = p_stuck, looked_at = coalesce(p_looked_at, looked_at)
  where run_id = p_run_id and job = p_job and name = p_name and kind = 'wait' and state = 'pending';
end;
$$;

-- The same as before, but for lookForEvents.
create or replace function private.other_work_is_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    -- claim_thread
    exists (
      select 1 from public.threads t
      where t.state = 'queued'
        and public.waits_for_claude(t) is null
        and not exists (
          select 1 from public.thread_runs r
          where r.thread_id = t.id and r.state_version = t.state_version
            and greatest(r.reserved_until, r.retry_at) > pg_catalog.clock_timestamp())
        and not exists (
          select 1 from public.machines m
          where m.thread_id = t.id and m.state in ('starting', 'running')
            and m.seen_at > greatest(m.started_at, pg_catalog.clock_timestamp() - interval '1 minute')))
    -- claim_webhooks
    or exists (select 1 from public.webhook_outbox o where o.delivery = 'pending' and o.next_attempt_at <= pg_catalog.clock_timestamp())
    -- take_recipe_run
    or exists (
      select 1 from public.recipe_runs r
      where r.state in ('queued', 'running', 'waiting')
        and (r.leased_until is null or r.leased_until <= pg_catalog.clock_timestamp())
        and (r.due or r.leased_until is not null or exists (
          select 1 from public.recipe_records c join public.threads t on t.id = c.thread_id
          where c.run_id = r.id and c.state = 'pending'
            and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version))
        and (r.state <> 'queued' or r.concurrency_limit is null or r.concurrency_limit > (
          select count(*) from public.recipe_runs o
          where o.project_id = r.project_id and o.concurrency_group = r.concurrency_group and o.state in ('running', 'waiting'))))
    -- lookForEvents
    or exists (select 1 from private.event_waits())
    -- emailNotices
    or exists (
      select 1 from public.notices n
      where n.kind in ('long_task', 'save_failed') and n.emailed_at is null and n.recipient is null
        and n.created_at > pg_catalog.clock_timestamp() - interval '23 hours')
    -- lookForLandings
    or exists (
      select 1 from public.threads t
      where t.settled_at is null and t.state = 'done' and t.outputs -> 'delivery' ->> 'status' = 'published'
        and t.landed_at is null and t.pinned_at is null and t.recipe_run_id is null and t.repository is not null
        and (t.landing_checked_at is null or t.landing_checked_at < pg_catalog.clock_timestamp() - interval '5 minutes'));
$$;

revoke all on function
  private.event_waits(),
  public.take_event_waits(text, text),
  public.mark_recipe_wait(text, text, text, text, timestamptz)
from public, anon, authenticated, service_role;
grant execute on function
  public.take_event_waits(text, text),
  public.mark_recipe_wait(text, text, text, text, timestamptz)
to service_role;
