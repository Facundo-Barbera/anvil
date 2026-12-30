-- A recipe is a versioned script. These tables keep what its three verbs returned, exactly as returned, so that a
-- restart replays the script without doing anything twice. Nothing here reads a result.
create table public.recipe_activations (
  project_id uuid not null references public.projects (id),
  recipe text not null,
  inputs jsonb not null default '{}' check (jsonb_typeof(inputs) = 'object'),
  activated_at timestamptz not null default clock_timestamp(),
  primary key (project_id, recipe)
);

create table public.recipe_runs (
  id text primary key default 'run_' || replace(gen_random_uuid()::text, '-', ''),
  client_id uuid not null references public.clients (id),
  project_id uuid not null references public.projects (id),
  recipe text not null,
  version integer not null,
  inputs jsonb not null check (jsonb_typeof(inputs) = 'object'),
  event jsonb,
  concurrency_group text,
  concurrency_limit integer check (concurrency_limit > 0),
  idempotency_key text check (btrim(idempotency_key) <> ''),
  state text not null default 'queued'
    check (state in ('queued', 'running', 'waiting', 'done', 'failed', 'canceled')),
  state_version integer not null default 1,
  outputs jsonb not null default '{}' check (jsonb_typeof(outputs) = 'object'),
  failure text,
  due boolean not null default true,
  leased_until timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (client_id, idempotency_key),
  check ((state = 'failed') = (failure is not null)),
  check ((concurrency_group is null) = (concurrency_limit is null))
);

create index recipe_runs_open on public.recipe_runs (created_at) where state in ('queued', 'running', 'waiting');

create table public.recipe_records (
  run_id text not null references public.recipe_runs (id),
  job text not null,
  name text not null,
  kind text not null check (kind in ('thread', 'step', 'wait')),
  state text not null default 'pending' check (state in ('pending', 'done', 'failed')),
  thread_id text references public.threads (id),
  thread_version integer,
  options jsonb not null default '{}' check (jsonb_typeof(options) = 'object'),
  result jsonb,
  error text,
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  primary key (run_id, job, name),
  check ((state = 'done') = (result is not null)),
  check ((state = 'failed') = (error is not null)),
  check ((thread_id is null) = (thread_version is null))
);

alter table public.threads add column recipe_run_id text references public.recipe_runs (id);
create index threads_recipe_run on public.threads (recipe_run_id) where recipe_run_id is not null;

alter table public.recipe_activations enable row level security;
alter table public.recipe_runs enable row level security;
alter table public.recipe_records enable row level security;
revoke all on table public.recipe_activations, public.recipe_runs, public.recipe_records
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.recipe_activations to service_role;
grant select on table public.recipe_runs, public.recipe_records to service_role;

-- Webhooks can now be about a run instead of a thread.
alter table public.webhook_outbox
  alter column thread_id drop not null,
  add column recipe_run_id text references public.recipe_runs (id),
  add constraint webhook_outbox_subject check (num_nonnulls(thread_id, recipe_run_id) = 1),
  add constraint webhook_outbox_recipe_run unique (recipe_run_id, state_version),
  drop constraint webhook_outbox_type_check,
  add constraint webhook_outbox_type_check check (type in (
    'plan.ready', 'approval.needed', 'input.needed', 'thread.finished', 'thread.failed', 'thread.canceled',
    'recipe.finished', 'recipe.failed'
  ));

create function public.queue_recipe_webhook(p_run public.recipe_runs, p_type text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.webhook_outbox (bot_id, type, recipe_run_id, thread_title, thread_state, state_version)
  select p_run.client_id, p_type, p_run.id, p_run.recipe, p_run.state, p_run.state_version
  where exists (select 1 from public.webhook_endpoints where bot_id = p_run.client_id)
  on conflict do nothing;
$$;

-- The threads of a run stay quiet unless they need someone. The run reports its own end.
create or replace function public.queue_thread_webhook()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.enqueue_webhook(
    t.client_id, t.id, t.title, t.state, t.waiting_for, t.state_version,
    false,
    h.actor_kind = 'bot' and h.actor_id = t.client_id
  )
  from public.threads t
  join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
  left join public.recipe_runs r on r.id = t.recipe_run_id and r.state in ('queued', 'running', 'waiting')
  where t.id = new.thread_id and t.state_version = new.state_version
    and (t.recipe_run_id is null or t.state = 'waiting' or r.id is null and t.state <> 'canceled');
  return null;
end;
$$;

drop function public.claim_webhooks(integer);

create function public.claim_webhooks(max_events integer)
returns table (
  id text,
  bot_id uuid,
  type text,
  occurred_at timestamptz,
  thread_id text,
  recipe_run_id text,
  thread_title text,
  thread_state text,
  waiting_for text,
  state_version integer,
  attempt integer,
  url text,
  routine_key_sealed text,
  signing_secret_sealed text
)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  update public.webhook_outbox o
  set delivery = 'undelivered',
      last_error = case when o.attempts >= 5 then 'interrupted' else 'endpoint_removed' end,
      settled_at = pg_catalog.clock_timestamp()
  where o.delivery = 'pending'
    and o.next_attempt_at <= pg_catalog.clock_timestamp()
    and (
      o.attempts >= 5
      or not exists (select 1 from public.webhook_endpoints e where e.bot_id = o.bot_id)
    );

  return query
  with due as (
    select o.id
    from public.webhook_outbox o
    where o.delivery = 'pending'
      and o.attempts < 5
      and o.next_attempt_at <= pg_catalog.clock_timestamp()
    order by o.next_attempt_at
    limit max_events
    for update skip locked
  ),
  claimed as (
    update public.webhook_outbox o
    set attempts = o.attempts + 1,
        next_attempt_at = pg_catalog.clock_timestamp() + interval '2 minutes'
    from due
    where o.id = due.id
    returning o.*
  )
  select c.id, c.bot_id, c.type, c.occurred_at, c.thread_id, c.recipe_run_id, c.thread_title, c.thread_state,
    c.waiting_for, c.state_version, c.attempts, e.url, e.routine_key_sealed, e.signing_secret_sealed
  from claimed c
  join public.webhook_endpoints e on e.bot_id = c.bot_id;
end;
$$;

-- Takes one run that has something to do. A lease that ran out means the server stopped halfway: the run is taken
-- again and replayed. The declared limit of a recipe only holds back runs that have not started.
create function public.claim_recipe_run(p_until timestamptz)
returns setof public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('claim_recipe_run', 0));

  select r.* into run
  from public.recipe_runs r
  where r.state in ('queued', 'running', 'waiting')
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
    leased_until = p_until,
    state_version = r.state_version + case when r.state = 'queued' then 1 else 0 end,
    state = case when r.state = 'queued' then 'running' else r.state end,
    updated_at = pg_catalog.clock_timestamp()
  where r.id = run.id
  returning * into run;
  return next run;
end;
$$;

-- Locks a run that is still open, so that nothing is added to one that ended.
create function public.open_recipe_run(p_run_id text)
returns public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
begin
  select * into run from public.recipe_runs
  where id = p_run_id and state in ('queued', 'running', 'waiting')
  for update;
  if not found then
    raise exception 'invalid_state';
  end if;
  return run;
end;
$$;

-- Starts or continues a thread and records it in one transaction, so a replay never starts it twice.
create function public.start_recipe_thread(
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
    if exists (
      select 1 from public.threads t join public.recipe_runs o on o.id = t.recipe_run_id
      where t.id = p_continue
        and (t.project_id is distinct from run.project_id
          or o.id <> run.id and o.state in ('queued', 'running', 'waiting'))
    ) then
      raise exception 'invalid_state';
    end if;
    thread := public.transition_thread(
      p_continue, 'reply', 'bot', run.client_id,
      p_detail => pg_catalog.jsonb_build_object('message', p_prompt)
    );
  else
    thread := public.create_thread(
      p_prompt => p_prompt, p_profile => 'code', p_client_id => run.client_id, p_project_id => run.project_id,
      p_title => p_title, p_access => p_access, p_model => p_model, p_delivery => p_delivery,
      p_repository => (select repository from public.projects where id = run.project_id)
    );
  end if;

  update public.threads set recipe_run_id = run.id, workflow = coalesce(p_workflow, workflow) where id = thread.id;
  insert into public.recipe_records (run_id, job, name, kind, thread_id, thread_version)
  values (run.id, p_job, p_name, p_kind, thread.id, thread.state_version);
end;
$$;

create function public.save_recipe_step(p_run_id text, p_job text, p_name text, p_result jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
begin
  insert into public.recipe_records (run_id, job, name, kind, state, result, settled_at)
  values (run.id, p_job, p_name, 'step', 'done', p_result, pg_catalog.clock_timestamp());
end;
$$;

-- p_asks is true when a person has to answer, which also tells the bot of the run.
create function public.add_recipe_wait(p_run_id text, p_job text, p_name text, p_options jsonb, p_asks boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
begin
  insert into public.recipe_records (run_id, job, name, kind, options)
  values (run.id, p_job, p_name, 'wait', p_options);
  if p_asks then
    update public.recipe_runs
    set state = 'waiting', state_version = state_version + 1, updated_at = pg_catalog.clock_timestamp()
    where id = run.id
    returning * into run;
    perform public.queue_recipe_webhook(run, 'input.needed');
  end if;
end;
$$;

create function public.settle_recipe_wait(p_run_id text, p_job text, p_name text, p_result jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
begin
  update public.recipe_records
  set state = 'done', result = p_result, settled_at = pg_catalog.clock_timestamp()
  where run_id = run.id and job = p_job and name = p_name and kind = 'wait' and state = 'pending';
  if not found then
    return false;
  end if;
  update public.recipe_runs set due = true where id = run.id;
  return true;
end;
$$;

create function public.cancel_recipe_threads(p_run_id text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  open_thread text;
begin
  for open_thread in
    select id from public.threads where recipe_run_id = p_run_id and state in ('queued', 'running', 'waiting') for update
  loop
    perform public.transition_thread(
      open_thread, 'cancel', 'system', p_detail => pg_catalog.jsonb_build_object('reason', p_reason)
    );
  end loop;
end;
$$;

-- Ends one pass over a run. It returns false if the run was canceled meanwhile.
create function public.save_recipe_run(
  p_run_id text, p_state text, p_outputs jsonb default '{}', p_failure text default null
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

create function public.cancel_recipe_run(p_run_id text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
begin
  update public.recipe_runs
  set state = 'canceled', state_version = state_version + 1, leased_until = null, updated_at = pg_catalog.clock_timestamp()
  where id = run.id;
  perform public.cancel_recipe_threads(run.id, coalesce(p_reason, 'The recipe run was canceled'));
end;
$$;

create function public.start_recipe_run(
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
begin
  insert into public.recipe_runs
    (client_id, project_id, recipe, version, inputs, event, concurrency_group, concurrency_limit, idempotency_key)
  values
    (p_client_id, p_project_id, p_recipe, p_version, p_inputs, p_event, p_concurrency_group, p_concurrency_limit,
     p_idempotency_key)
  on conflict (client_id, idempotency_key) do nothing
  returning * into run;
  if found then
    return run;
  end if;

  select * into strict run from public.recipe_runs
  where client_id = p_client_id and idempotency_key = p_idempotency_key;
  if (run.project_id, run.recipe, run.inputs) is distinct from (p_project_id, p_recipe, p_inputs) then
    raise exception 'idempotency_conflict';
  end if;
  return run;
end;
$$;

-- What a recipe changes on GitHub needs the same write access as the threads of its bot, and is audited like them.
alter table public.audit_log
  add column recipe_run_id text references public.recipe_runs (id),
  drop constraint audit_log_action_check,
  drop constraint audit_log_actor,
  drop constraint audit_log_subject,
  add constraint audit_log_action_check check (action in (
    'approved', 'changes_requested', 'delegated', 'revoked',
    'write_granted', 'write_revoked', 'write_started', 'write_published',
    'token_issued', 'token_revoked', 'machine_delete_requested',
    'default_branch_allowed', 'default_branch_blocked', 'recipe_write'
  )),
  add constraint audit_log_actor check (
    actor_kind = 'owner' and on_behalf_of is null
    or actor_kind = 'bot' and on_behalf_of is not null
      and case when action in ('write_started', 'write_published', 'recipe_write')
        then write_grant_id is not null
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
      and actor_kind = 'bot' and recipe_run_id is not null and repository is not null and note is not null
  );

create function public.record_recipe_write(p_run_id text, p_change text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
  used_grant uuid := public.active_write_grant(run.project_id, run.client_id);
begin
  if used_grant is null then
    raise exception 'write_not_granted';
  end if;
  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, recipe_run_id, repository, note)
  select 'recipe_write', 'bot', c.id::text, c.name, lower(u.email), used_grant, p.id, p.name,
    c.id, c.name, run.id, p.repository, p_change
  from public.projects p
  join auth.users u on u.id = p.owner_id
  join public.clients c on c.id = run.client_id
  where p.id = run.project_id;
end;
$$;

revoke all on function
  public.queue_recipe_webhook(public.recipe_runs, text),
  public.claim_webhooks(integer),
  public.claim_recipe_run(timestamptz),
  public.open_recipe_run(text),
  public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text),
  public.save_recipe_step(text, text, text, jsonb),
  public.add_recipe_wait(text, text, text, jsonb, boolean),
  public.settle_recipe_wait(text, text, text, jsonb),
  public.cancel_recipe_threads(text, text),
  public.save_recipe_run(text, text, jsonb, text),
  public.cancel_recipe_run(text, text),
  public.start_recipe_run(uuid, uuid, text, integer, jsonb, jsonb, text, integer, text),
  public.record_recipe_write(text, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.claim_webhooks(integer),
  public.claim_recipe_run(timestamptz),
  public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text),
  public.save_recipe_step(text, text, text, jsonb),
  public.add_recipe_wait(text, text, text, jsonb, boolean),
  public.settle_recipe_wait(text, text, text, jsonb),
  public.save_recipe_run(text, text, jsonb, text),
  public.cancel_recipe_run(text, text),
  public.start_recipe_run(uuid, uuid, text, integer, jsonb, jsonb, text, integer, text),
  public.record_recipe_write(text, text)
to service_role;
