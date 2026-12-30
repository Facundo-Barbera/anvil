-- A person can start a recipe run too. Every run belongs to a person, like every thread, and client_id says which bot
-- started it: null means the person did.
alter table public.recipe_runs
  add column owner_id uuid references auth.users (id),
  add column is_test boolean not null default false,
  -- The step a run failed at, as job/name. Null for runs that failed before this, and when it was none of them.
  add column failed_step text,
  alter column client_id drop not null,
  drop constraint recipe_runs_client_id_idempotency_key_key;

update public.recipe_runs r set
  owner_id = p.owner_id,
  is_test = coalesce((select c.is_test from public.clients c where c.id = r.client_id), false)
from public.projects p
where p.id = r.project_id;

alter table public.recipe_runs alter column owner_id set not null;
create unique index recipe_runs_idempotency on public.recipe_runs (owner_id, client_id, idempotency_key) nulls not distinct
  where idempotency_key is not null;
create index recipe_runs_owner on public.recipe_runs (owner_id, created_at desc);

-- A wait now names the choices that need a note. The open ones were asked before that.
update public.recipe_records
set options = options || '{"note_for": ["change"]}'
where kind = 'wait' and state = 'pending' and options -> 'choices' ? 'change';

-- The browser names a run it starts, as it does with threads. The key of a bot never becomes a name.
create or replace function public.start_recipe_run(
  p_client_id uuid, p_project_id uuid, p_recipe text, p_version integer, p_inputs jsonb,
  p_event jsonb default null, p_concurrency_group text default null, p_concurrency_limit integer default null,
  p_idempotency_key text default null
)
returns public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
  person auth.users;
begin
  select u.* into strict person from public.projects p join auth.users u on u.id = p.owner_id where p.id = p_project_id;

  insert into public.recipe_runs
    (id, owner_id, client_id, is_test, project_id, recipe, version, inputs, event, concurrency_group, concurrency_limit,
     idempotency_key)
  values
    (case when p_client_id is null and p_idempotency_key ~ '^run_[0-9a-f]{32}$' then p_idempotency_key
       else 'run_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') end,
     person.id, p_client_id,
     lower(person.email) = 'e2e@anvil.bixku.dev' or exists (select 1 from public.clients where id = p_client_id and is_test),
     p_project_id, p_recipe, p_version, p_inputs, p_event, p_concurrency_group, p_concurrency_limit, p_idempotency_key)
  on conflict do nothing
  returning * into run;
  if found then
    return run;
  end if;

  select * into strict run from public.recipe_runs
  where owner_id = person.id and client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
  if (run.project_id, run.recipe, run.inputs) is distinct from (p_project_id, p_recipe, p_inputs) then
    raise exception 'idempotency_conflict';
  end if;
  return run;
end;
$$;

-- As before, and the threads of a run that a person started are theirs.
create or replace function public.start_recipe_thread(
  p_run_id text, p_job text, p_name text, p_kind text, p_prompt text,
  p_title text default null, p_access text default 'none', p_model text default null,
  p_delivery jsonb default null, p_workflow jsonb default null, p_continue text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
  thread public.threads;
begin
  if exists (select 1 from public.recipe_records where run_id = run.id and job = p_job and name = p_name) then
    return;
  end if;

  if p_continue is not null then
    if not exists (select 1 from public.threads where id = p_continue and owner_id = run.owner_id) or exists (
      select 1 from public.threads t join public.recipe_runs o on o.id = t.recipe_run_id
      where t.id = p_continue
        and (t.project_id is distinct from run.project_id
          or o.id <> run.id and o.state in ('queued', 'running', 'waiting'))
    ) then
      raise exception 'invalid_state';
    end if;
    thread := public.transition_thread(
      p_continue, 'reply', case when run.client_id is null then 'owner' else 'bot' end, run.client_id,
      p_detail => pg_catalog.jsonb_build_object('message', p_prompt)
    );
  else
    thread := public.create_thread(
      p_prompt => p_prompt, p_profile => 'code', p_client_id => run.client_id, p_project_id => run.project_id,
      p_title => p_title, p_access => p_access, p_model => p_model, p_delivery => p_delivery,
      p_repository => (select repository from public.projects where id = run.project_id),
      p_owner_id => run.owner_id
    );
  end if;

  update public.threads set recipe_run_id = run.id, workflow = coalesce(p_workflow, workflow) where id = thread.id;
  insert into public.recipe_records (run_id, job, name, kind, thread_id, thread_version)
  values (run.id, p_job, p_name, p_kind, thread.id, thread.state_version);
end;
$$;

drop function public.save_recipe_run(text, text, jsonb, text);

-- Ends one pass over a run. It returns false if the run was canceled meanwhile.
create function public.save_recipe_run(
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

-- What a person starts can write to the repository, as their threads can, so it needs no grant. The audit log says who
-- answered what a run asked.
alter table public.audit_log
  drop constraint audit_log_action_check,
  drop constraint audit_log_actor,
  drop constraint audit_log_subject,
  add constraint audit_log_action_check check (action in (
    'approved', 'changes_requested', 'delegated', 'revoked',
    'write_granted', 'write_revoked', 'write_started', 'write_published',
    'token_issued', 'token_revoked', 'machine_delete_requested',
    'default_branch_allowed', 'default_branch_blocked', 'recipe_write', 'recipe_answered'
  )),
  add constraint audit_log_actor check (
    actor_kind = 'owner' and on_behalf_of is null
    or actor_kind = 'bot' and on_behalf_of is not null
      and case
        when action in ('write_started', 'write_published', 'recipe_write') then write_grant_id is not null
        when action = 'recipe_answered' then true
        else delegation_id is not null
      end
  ),
  add constraint audit_log_subject check (
    action in ('approved', 'changes_requested')
      and thread_id is not null and plan_version is not null and plan_sha256 is not null
    or action in ('delegated', 'revoked')
      and actor_kind = 'owner' and delegation_id is not null and thread_id is null
    or action in ('write_granted', 'write_revoked')
      and actor_kind = 'owner' and write_grant_id is not null and thread_id is null
    or action in ('write_started', 'write_published')
      and thread_id is not null and repository is not null and branch is not null
    or action in ('token_issued', 'token_revoked')
      and actor_kind = 'owner' and client_id is not null and thread_id is null
    or action = 'machine_delete_requested'
      and actor_kind = 'owner' and thread_id is not null and note is not null
    or action in ('default_branch_allowed', 'default_branch_blocked')
      and actor_kind = 'owner' and project_id is not null and repository is not null and thread_id is null
    or action = 'recipe_write'
      and recipe_run_id is not null and repository is not null and note is not null
    or action = 'recipe_answered'
      and recipe_run_id is not null and note is not null
  );

-- p_client_id is the bot that did it, and null when the person of the run did.
create function private.audit_recipe(
  p_run public.recipe_runs, p_action text, p_client_id uuid, p_note text, p_grant uuid default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, recipe_run_id, repository, note)
  select p_action, case when c.id is null then 'owner' else 'bot' end,
    coalesce(c.id::text, lower(u.email)), coalesce(c.name, lower(u.email)), case when c.id is not null then lower(u.email) end,
    p_grant, p.id, p.name, c.id, c.name, p_run.id, p.repository, p_note
  from public.projects p
  join auth.users u on u.id = p_run.owner_id
  left join public.clients c on c.id = p_client_id
  where p.id = p_run.project_id;
$$;

create or replace function public.record_recipe_write(p_run_id text, p_change text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
  used_grant uuid := public.active_write_grant(run.project_id, run.client_id);
begin
  if run.client_id is not null and used_grant is null then
    raise exception 'write_not_granted';
  end if;
  perform private.audit_recipe(run, 'recipe_write', run.client_id, p_change, used_grant);
end;
$$;

-- The answer of a person or of a bot to a wait. The same answer of the same one can arrive twice and still counts once.
-- It returns false when the wait already has another answer.
create function public.answer_recipe_wait(
  p_run_id text, p_job text, p_name text, p_result jsonb, p_client_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
begin
  select * into run from public.recipe_runs where id = p_run_id for update;
  if exists (
    select 1 from public.recipe_records
    where run_id = p_run_id and job = p_job and name = p_name and kind = 'wait' and state = 'done' and result = p_result
  ) then
    return true;
  end if;
  if not public.settle_recipe_wait(p_run_id, p_job, p_name, p_result) then
    return false;
  end if;
  perform private.audit_recipe(
    run, 'recipe_answered', p_client_id,
    pg_catalog.concat_ws(E'\n', p_job || '/' || p_name || ': ' || (p_result -> 'outputs' ->> 'choice'), p_result -> 'outputs' ->> 'note')
  );
  return true;
end;
$$;

revoke all on function
  private.audit_recipe(public.recipe_runs, text, uuid, text, uuid),
  public.save_recipe_run(text, text, jsonb, text, text),
  public.answer_recipe_wait(text, text, text, jsonb, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.save_recipe_run(text, text, jsonb, text, text),
  public.answer_recipe_wait(text, text, text, jsonb, uuid)
to service_role;
