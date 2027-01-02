-- Why the last try to go on with a run did not end, and when. Null once the run went on.
alter table public.recipe_runs
  add column advance_error text,
  add column advance_failed_at timestamptz;

-- Only the website before the stored recipes asked for it, and p_first was there for it.
drop function public.claim_recipe_run(timestamptz);
drop function public.take_recipe_run(timestamptz, boolean);

-- As before, and p_except leaves out the runs that the same caller just could not go on with. A lease that ran out was
-- held by a try that never ended, which nothing else can say.
create function public.take_recipe_run(p_until timestamptz, p_except text[] default '{}')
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
      and r.id <> all (p_except)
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
    and r.id <> all (p_except)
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
    advance_error = case when r.leased_until is null then r.advance_error else 'the last try stopped before it ended' end,
    advance_failed_at = case when r.leased_until is null then r.advance_failed_at else r.leased_until end,
    leased_until = p_until,
    state_version = r.state_version + case when r.state = 'queued' then 1 else 0 end,
    state = case when r.state = 'queued' then 'running' else r.state end,
    updated_at = pg_catalog.clock_timestamp()
  where r.id = run.id
  returning * into run;
  return next run;
end;
$$;

-- Gives back a run whose try failed for a reason that is not the recipe's, so that whoever asks next goes on with it.
-- Only while the lease is still the one of that try.
create function public.release_recipe_run(p_run_id text, p_until timestamptz, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.recipe_runs set
    due = true,
    leased_until = null,
    advance_error = p_error,
    advance_failed_at = pg_catalog.clock_timestamp(),
    updated_at = pg_catalog.clock_timestamp()
  where id = p_run_id and leased_until = p_until and state in ('queued', 'running', 'waiting');
$$;

-- As before, and the run went on.
create or replace function public.save_recipe_run(
  p_run_id text, p_state text, p_outputs jsonb default '{}', p_failure text default null, p_failed_step text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
begin
  update public.recipe_runs r set
    state = p_state,
    state_version = r.state_version + case when r.state = p_state then 0 else 1 end,
    outputs = p_outputs,
    failure = p_failure,
    failed_step = p_failed_step,
    leased_until = null,
    advance_error = null,
    advance_failed_at = null,
    updated_at = pg_catalog.clock_timestamp()
  where r.id = p_run_id and r.state in ('queued', 'running', 'waiting')
  returning * into run;
  if not found then
    return false;
  end if;

  if run.state = 'failed' then
    perform public.cancel_recipe_threads(run.id, 'The recipe run failed');
  end if;
  if run.state in ('done', 'failed') then
    perform public.queue_recipe_webhook(run, case run.state when 'done' then 'recipe.finished' else 'recipe.failed' end);
  end if;
  return true;
end;
$$;

revoke all on function
  public.take_recipe_run(timestamptz, text[]),
  public.release_recipe_run(text, timestamptz, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.take_recipe_run(timestamptz, text[]),
  public.release_recipe_run(text, timestamptz, text)
to service_role;
