-- A wait for github.checks is about the run of CI, so the end of a workflow run is what wakes it, and no longer the one of a
-- check suite. A commit that gets no run has no webhook of its own, and GitHub can take a moment to show its push. So a
-- wait that just started is also looked at once more at the next minute.
create or replace function private.event_waits()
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
      when 'github.checks' then 'workflow_run' when 'github.workflow_run' then 'workflow_run' when 'github.deployment' then 'deployment_status' end
    and h.heard_at > pg_catalog.clock_timestamp() - interval '1 day'
  where r.state in ('queued', 'running', 'waiting') and c.kind = 'wait' and c.state = 'pending' and c.options ->> 'event' is not null
    and (c.looked_at is null or h.repository is null or c.options -> 'match' ? 'pull'
      or c.looked_at < greatest(h.heard_at, c.created_at) + interval '30 seconds'
      or c.looked_at < pg_catalog.clock_timestamp() - interval '10 minutes');
$$;
