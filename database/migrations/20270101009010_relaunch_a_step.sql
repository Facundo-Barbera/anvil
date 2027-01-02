-- How often a step of a run that failed was started again.
alter table public.recipe_runs add column relaunches integer not null default 0;

-- Opens a run that failed, without the records of p_steps (job/name), so the next pass starts those steps again and
-- replays the others. The threads that ended with the run, before their result was read, start again too.
create function public.relaunch_recipe_steps(p_run_id text, p_steps text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.recipe_runs
  set state = 'queued', state_version = state_version + 1, relaunches = relaunches + 1, failure = null, failed_step = null,
    due = true, leased_until = null, updated_at = pg_catalog.clock_timestamp()
  where id = p_run_id and state = 'failed';
  if not found then
    raise exception 'invalid_state';
  end if;

  delete from public.recipe_records c
  where c.run_id = p_run_id and (
    c.job || '/' || c.name = any (p_steps)
    or c.state = 'pending' and exists (select 1 from public.threads t where t.id = c.thread_id and t.state in ('failed', 'canceled'))
  );
end;
$$;

revoke all on function public.relaunch_recipe_steps(text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.relaunch_recipe_steps(text, text[]) to service_role;
