-- Whether the bot of a run wants to be woken when it finishes. Its webhook says it as wake, and every event is still sent.
alter table public.recipe_runs add column follow boolean not null default false;

-- What bots wait for right now.
update public.recipe_runs set follow = true
where client_id is not null and not is_test and state in ('queued', 'running', 'waiting');

drop function public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean);

create function public.start_recipe_version(
  p_client_id uuid,
  p_project_id uuid,
  p_recipe_id uuid,
  p_version integer,
  p_inputs jsonb,
  p_asked text,
  p_event jsonb default null,
  p_idempotency_key text default null,
  p_claude_account_id uuid default null,
  p_model text default null,
  p_effort text default null,
  p_fast boolean default null,
  p_follow boolean default null
)
returns public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
  person public.people;
  recipe public.recipes;
  definition json;
  test boolean;
begin
  select o.* into strict person from public.projects p join public.people o on o.user_id = p.owner_id where p.id = p_project_id;
  if exists (select 1 from public.clients where id = p_client_id and owner_id <> person.user_id) then
    raise exception 'not_found';
  end if;
  select * into recipe from public.recipes
  where id = p_recipe_id and owner_id = person.user_id and deleted_at is null and (project_id is null or project_id = p_project_id);
  select v.definition into definition from public.recipe_versions v where v.recipe_id = recipe.id and v.version = p_version;
  if definition is null then
    raise exception 'not_found';
  end if;

  test := person.is_test or exists (select 1 from public.clients where id = p_client_id and is_test);

  insert into public.recipe_runs
    (id, owner_id, client_id, is_test, project_id, recipe, recipe_id, version, inputs, asked, event, concurrency_group,
     concurrency_limit, idempotency_key, claude_account_id, model, effort, fast, follow)
  values
    (case when p_client_id is null and p_idempotency_key ~ '^run_[0-9a-f]{32}$' then p_idempotency_key
       else 'run_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') end,
     person.user_id, p_client_id, test, p_project_id, recipe.name, recipe.id, p_version, p_inputs, p_asked, p_event, definition #>> '{concurrency,group}',
     (definition #>> '{concurrency,limit}')::integer, p_idempotency_key, p_claude_account_id, p_model, p_effort, p_fast,
     -- The website that runs until this release ends does not say it. What a bot starts there is followed, as it is after.
     coalesce(p_follow, p_client_id is not null and p_event is null and not test))
  on conflict do nothing
  returning * into run;
  if found then
    return run;
  end if;

  select * into strict run from public.recipe_runs
  where owner_id = person.user_id and client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
  if (run.project_id, run.recipe, run.inputs) is distinct from (p_project_id, recipe.name, p_inputs) then
    raise exception 'idempotency_conflict';
  end if;
  return run;
end;
$$;

drop function public.relaunch_recipe_steps(text, text[]);

-- Opens a run that failed, without the records of p_steps (job/name), so the next pass starts those steps again and
-- replays the others. The threads that ended with the run, before their result was read, start again too. p_follow is
-- stored with it, before the run can end again.
create function public.relaunch_recipe_steps(p_run_id text, p_steps text[], p_follow boolean default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.recipe_runs
  set state = 'queued', state_version = state_version + 1, relaunches = relaunches + 1, failure = null, failed_step = null,
    -- Only bots relaunch, and the website that runs until this release ends does not say it.
    follow = coalesce(p_follow, not is_test), due = true, leased_until = null, updated_at = pg_catalog.clock_timestamp()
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

revoke all on function
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean, boolean),
  public.relaunch_recipe_steps(text, text[], boolean)
from public, anon, authenticated, service_role;

grant execute on function
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean, boolean),
  public.relaunch_recipe_steps(text, text[], boolean)
to service_role;
