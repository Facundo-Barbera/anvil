-- Why a wait for GitHub cannot end as GitHub is now, in words. Null while it can.
alter table public.recipe_records add column stuck text;

create function public.mark_recipe_wait(p_run_id text, p_job text, p_name text, p_stuck text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.recipe_records set stuck = p_stuck
  where run_id = p_run_id and job = p_job and name = p_name and kind = 'wait' and state = 'pending';
end;
$$;
revoke all on function public.mark_recipe_wait(text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.mark_recipe_wait(text, text, text, text) to service_role;

-- An open page sees that a wait got stuck, or is not any more.
create or replace function public.run_mark(run public.recipe_runs)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', run.state, run.state_version, run.updated_at,
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', r.job, r.name, r.state, r.stuck, t.state, t.waiting_for, t.state_version), ',' order by r.job, r.name)
      from public.recipe_records r left join public.threads t on t.id = r.thread_id where r.run_id = run.id))));
end;
$$;
