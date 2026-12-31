-- Nothing starts with a project or a bot of somebody else, and the mark of a test is that of the person and not an address.
create or replace function private.mark_test_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  by_test_bot boolean := exists (select 1 from public.clients where id = new.client_id and is_test);
  by_e2e boolean := exists (select 1 from public.people where user_id = new.owner_id and is_test);
begin
  new.is_rehearsal := new.is_rehearsal or by_test_bot;
  new.is_test := new.is_test or by_test_bot or by_e2e;
  if by_e2e and new.prompt ~ '^Browser check \d+ without a machine: ' then
    new.rehearsed_aws_error := 'InsufficientInstanceCapacity';
  end if;
  return new;
end;
$$;

create or replace function public.create_thread(
  p_prompt text,
  p_profile text,
  p_client_id uuid default null,
  p_project_id uuid default null,
  p_title text default null,
  p_access text default 'none',
  p_ask_first boolean default false,
  p_model text default null,
  p_idempotency_key text default null,
  p_repository text default null,
  p_delivery jsonb default null,
  p_attachments jsonb default '[]',
  p_owner_id uuid default null,
  p_claude_account_id uuid default null,
  p_effort text default null,
  p_fast boolean default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  new_title text := coalesce(p_title, left(split_part(btrim(p_prompt, E' \t\r\n'), E'\n', 1), 80));
  new_owner uuid := coalesce(
    p_owner_id,
    (select owner_id from public.clients where id = p_client_id),
    (select owner_id from public.projects where id = p_project_id)
  );
begin
  if new_owner is null
    or exists (select 1 from public.clients where id = p_client_id and owner_id <> new_owner)
    or exists (select 1 from public.projects where id = p_project_id and owner_id <> new_owner) then
    raise exception 'not_found';
  end if;
  insert into public.threads
    (owner_id, client_id, project_id, title, prompt, profile, access, ask_first, model, idempotency_key,
     repository, delivery, claude_account_id, effort, fast)
  values
    (new_owner, p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
     p_idempotency_key, p_repository, p_delivery, p_claude_account_id, p_effort, p_fast)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;

    -- Not the model: it can come from the project, whose choice may have changed between the two calls.
    if (created.owner_id, created.project_id, created.title, created.prompt, created.profile,
        created.access, created.ask_first, created.repository, created.delivery)
      is distinct from
       (new_owner, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first,
        p_repository, p_delivery) then
      raise exception 'idempotency_conflict' using detail = created.state;
    end if;
    return created;
  end if;

  perform public.record_thread_change(
    created, 'create', null,
    case when p_client_id is null then 'owner' else 'bot' end, p_client_id,
    pg_catalog.jsonb_build_object('attachments', p_attachments)
  );
  return created;
end;
$$;

create or replace function public.create_plan(
  p_thread_id text,
  p_owner_id uuid,
  p_client_id uuid,
  p_project_id uuid,
  p_repository text,
  p_access text,
  p_delivery jsonb,
  p_prompt text,
  p_idempotency_key text,
  p_spec jsonb,
  p_html text,
  p_sha256 text,
  p_summary text,
  p_sections jsonb,
  p_model text,
  p_effort text,
  p_fast boolean
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  kind text := case when p_client_id is null then 'owner' else 'bot' end;
begin
  if exists (select 1 from public.clients where id = p_client_id and owner_id <> p_owner_id)
    or exists (select 1 from public.projects where id = p_project_id and owner_id <> p_owner_id) then
    raise exception 'not_found';
  end if;
  insert into public.threads
    (id, owner_id, client_id, project_id, title, prompt, profile, repository, access, delivery, idempotency_key,
     model, effort, fast, only_plan)
  values
    (p_thread_id, p_owner_id, p_client_id, p_project_id, p_spec ->> 'title', p_prompt, 'code', p_repository, p_access,
     p_delivery, p_idempotency_key, p_model, p_effort, p_fast, true)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
    if created.owner_id <> p_owner_id or created.project_id is distinct from p_project_id
      or (select spec - 'identity' from public.plans where thread_id = created.id and version = 1)
        is distinct from p_spec - 'identity' then
      raise exception 'idempotency_conflict' using detail = created.state;
    end if;
    return created;
  end if;

  perform public.record_thread_change(created, 'create', null, kind, p_client_id, '{}');
  return public.submit_plan(
    created.id, 1, p_spec, p_html, p_sha256, p_summary, p_sections, kind, p_client_id
  );
end;
$$;

drop function private.keep_default_claude_account(uuid);

create or replace function public.start_recipe_version(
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
  p_fast boolean default null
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

  insert into public.recipe_runs
    (id, owner_id, client_id, is_test, project_id, recipe, recipe_id, version, inputs, asked, event, concurrency_group,
     concurrency_limit, idempotency_key, claude_account_id, model, effort, fast)
  values
    (case when p_client_id is null and p_idempotency_key ~ '^run_[0-9a-f]{32}$' then p_idempotency_key
       else 'run_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') end,
     person.user_id, p_client_id,
     person.is_test or exists (select 1 from public.clients where id = p_client_id and is_test),
     p_project_id, recipe.name, recipe.id, p_version, p_inputs, p_asked, p_event, definition #>> '{concurrency,group}',
     (definition #>> '{concurrency,limit}')::integer, p_idempotency_key, p_claude_account_id, p_model, p_effort, p_fast)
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
