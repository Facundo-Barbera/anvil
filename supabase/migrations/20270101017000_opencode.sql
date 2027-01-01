-- Claude was the only agent. Now OpenCode can do the work of a thread too, chosen for a project, a flow or a thread. Whoever
-- does not choose keeps Claude, and the website and the worker from before this go on as they did.
do $$ begin
  lock table public.threads, public.thread_history, public.thread_messages, public.model_calls, public.projects, public.recipe_runs,
    public.claude_accounts;
end $$;

-- The accounts of both agents. The names of what is here still say Claude, because the website that runs until this release
-- ends uses them.
alter table public.claude_accounts
  add column agent text not null default 'claude' check (agent in ('claude', 'opencode')),
  drop constraint claude_accounts_secret_arn_check,
  add constraint claude_accounts_secret_arn_check check (case agent
    when 'claude' then secret_arn is null or secret_arn like 'arn:aws:secretsmanager:%:secret:anvil/claude-accounts/%'
    -- It has no shared one: without an account OpenCode works with its free models.
    else secret_arn is not null and secret_arn like 'arn:aws:secretsmanager:%:secret:anvil/opencode-accounts/%'
  end);
drop index public.claude_accounts_name;
create unique index claude_accounts_name on public.claude_accounts (owner_id, agent, lower(name)) where removed_at is null;
grant insert (agent) on table public.claude_accounts to service_role;

-- A thread keeps its agent, because one cannot go on with the conversation of the other. agent_model is the model of an agent
-- other than Claude, by its own id. Null is the one that the agent takes by itself.
alter table public.threads
  add column agent text not null default 'claude' check (agent in ('claude', 'opencode')),
  add column agent_model text check (agent_model ~ '^[[:graph:]]{1,120}$');
-- What a message chose for itself and for what comes after it.
alter table public.thread_messages
  add column agent_model text check (agent_model ~ '^[[:graph:]]{1,120}$');
-- What new threads get. A project keeps an account for each agent.
alter table public.projects
  add column agent text not null default 'claude' check (agent in ('claude', 'opencode')),
  add column agent_model text check (agent_model ~ '^[[:graph:]]{1,120}$'),
  add column opencode_account_id uuid,
  add foreign key (owner_id, opencode_account_id) references public.claude_accounts (owner_id, id);
-- Without an agent the flow chooses nothing, and the project counts.
alter table public.recipe_runs
  add column agent text check (agent in ('claude', 'opencode')),
  add column agent_model text check (agent_model ~ '^[[:graph:]]{1,120}$');
grant update (agent, agent_model, opencode_account_id) on public.projects to service_role;

-- What the agent said that a call cost, in USD. Null for Claude, whose calls are estimated from its prices.
alter table public.model_calls add column cost_usd double precision check (cost_usd >= 0);

-- The models that an agent offers, as it last said on that account. Without an account they are its free ones.
create table public.agent_models (
  owner_id uuid not null references auth.users (id),
  agent text not null check (agent in ('claude', 'opencode')),
  claude_account_id uuid references public.claude_accounts (id),
  models jsonb not null check (jsonb_typeof(models) = 'array'),
  seen_at timestamptz not null default now(),
  unique nulls not distinct (owner_id, agent, claude_account_id)
);
alter table public.agent_models enable row level security;
revoke all on table public.agent_models from public, anon, authenticated, service_role;
grant select on table public.agent_models to service_role;

create function public.record_agent_models(p_thread_id text, p_state_version integer, p_models jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.agent_models (owner_id, agent, claude_account_id, models)
  select t.owner_id, t.agent, w.claude_account_id, p_models
  from public.threads t
  left join public.claude_turns w on w.thread_id = t.id and w.state_version = p_state_version
  where t.id = p_thread_id
  on conflict (owner_id, agent, claude_account_id) do update set models = excluded.models, seen_at = pg_catalog.clock_timestamp();
$$;

-- The account that comes next is always one of the agent of the thread.

create function private.default_claude_account(p_owner uuid, p_agent text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.claude_accounts
  where owner_id = p_owner and agent = p_agent and removed_at is null
  order by secret_arn is not null, created_at, id
  limit 1;
$$;

create or replace function private.claude_account_for(thread public.threads)
returns public.claude_accounts
language sql
stable
security definer
set search_path = ''
as $$
  select a from public.claude_accounts a
  where a.owner_id = thread.owner_id and a.agent = thread.agent and a.removed_at is null
    and a.id in (thread.claude_account_id, private.default_claude_account(thread.owner_id, thread.agent),
      (select case thread.agent when 'claude' then p.claude_account_id else p.opencode_account_id end from public.projects p where p.id = thread.project_id))
  order by a.id is not distinct from thread.claude_account_id desc, a.id = private.default_claude_account(thread.owner_id, thread.agent)
  limit 1;
$$;

create or replace function private.claude_account_facts(account public.claude_accounts)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('id', account.id,
    'agent', account.agent, 'name', account.name, 'is_default', account.id is not distinct from private.default_claude_account(account.owner_id, account.agent),
    -- The shared token belongs to nobody in particular.
    'is_shared', account.secret_arn is null,
    'state', case when account.held_until <= pg_catalog.clock_timestamp() then 'connected' else account.state end,
    'until', case when account.held_until > pg_catalog.clock_timestamp() then account.held_until end,
    'problem', case when account.held_until <= pg_catalog.clock_timestamp() then null else account.problem end,
    'last_used_at', account.last_used_at,
    -- Only a call that got fast mode or was refused for want of credits says anything. A new token starts over. The
    -- shared one is one account of Claude, so the two who have it both know it.
    'no_usage_credits', coalesce((
      select m.fast is not true
      from public.model_calls m
      join public.claude_turns w on w.thread_id = m.thread_id and w.state_version = m.state_version
      join public.claude_accounts used on used.id = w.claude_account_id
      where (m.fast or m.fast_refused in ('extra_usage_disabled', 'free'))
        and used.secret_arn is not distinct from account.secret_arn
        and w.started_at > account.token_at
      order by m.ended_at desc
      limit 1
    ), false));
$$;

drop function public.claude_accounts_of(uuid);

create function public.claude_accounts_of(p_owner uuid, p_agent text default 'claude')
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(private.claude_account_facts(a) || pg_catalog.jsonb_build_object('projects', coalesce((
    select pg_catalog.jsonb_agg(p.name order by p.name) from public.projects p
    left join public.claude_accounts chosen on chosen.id = case p_agent when 'claude' then p.claude_account_id else p.opencode_account_id end and chosen.removed_at is null
    where p.owner_id = p_owner and a.id = coalesce(chosen.id, private.default_claude_account(p_owner, p_agent))
  ), '[]')) order by a.secret_arn is not null, lower(a.name)), '[]')
  from public.claude_accounts a where a.owner_id = p_owner and a.agent = p_agent and a.removed_at is null;
$$;

drop function private.default_claude_account(uuid);

create or replace function private.fails_without_claude(thread public.threads)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- OpenCode has free models for who has no account.
  if thread.agent <> 'claude' or (private.claude_account_for(thread)).id is not null then
    return false;
  end if;
  return public.fail_turn(thread.id, thread.state_version, pg_catalog.jsonb_build_object(
    'code', 'no_claude_account',
    'message', 'Add a Claude account in Settings, and then send a message to continue this thread.'
  ));
end;
$$;

drop function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean);

create function public.create_thread(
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
  p_fast boolean default null,
  p_agent text default null,
  p_agent_model text default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  of_project public.projects;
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
  select * into of_project from public.projects where id = p_project_id;
  insert into public.threads
    (owner_id, client_id, project_id, title, prompt, profile, access, ask_first, model, idempotency_key,
     repository, delivery, claude_account_id, effort, fast, agent, agent_model)
  values
    (new_owner, p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
     p_idempotency_key, p_repository, p_delivery, p_claude_account_id, p_effort, p_fast, coalesce(p_agent, of_project.agent, 'claude'),
     -- The model of the project is one of its agent.
     coalesce(p_agent_model, case when coalesce(p_agent, of_project.agent) = of_project.agent then of_project.agent_model end))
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
  of_project public.projects;
  kind text := case when p_client_id is null then 'owner' else 'bot' end;
begin
  if exists (select 1 from public.clients where id = p_client_id and owner_id <> p_owner_id)
    or exists (select 1 from public.projects where id = p_project_id and owner_id <> p_owner_id) then
    raise exception 'not_found';
  end if;
  select * into of_project from public.projects where id = p_project_id;
  insert into public.threads
    (id, owner_id, client_id, project_id, title, prompt, profile, repository, access, delivery, idempotency_key,
     model, effort, fast, only_plan, agent, agent_model)
  values
    (p_thread_id, p_owner_id, p_client_id, p_project_id, p_spec ->> 'title', p_prompt, 'code', p_repository, p_access,
     p_delivery, p_idempotency_key, p_model, p_effort, p_fast, true,
     coalesce(of_project.agent, 'claude'), of_project.agent_model)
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

drop function public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean);

create function public.send_message(
  p_thread_id text,
  p_message text,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_model text default null,
  p_attachments jsonb default '[]',
  p_idempotency_key text default null,
  p_effort text default null,
  p_fast boolean default null,
  p_agent_model text default null
)
returns public.thread_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  sent public.thread_messages;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if not found or (p_actor_kind = 'bot' and thread.bot_id is distinct from p_actor_id) then
    raise exception 'not_found';
  end if;

  select * into sent from public.thread_messages
  where thread_id = p_thread_id and idempotency_key = p_idempotency_key;
  if found then
    if (sent.message, sent.actor_kind, sent.actor_id) is distinct from (p_message, p_actor_kind, p_actor_id) then
      raise exception 'idempotency_conflict' using detail = thread.state;
    end if;
    return sent;
  end if;

  if thread.waiting_for = 'approval' and p_actor_kind <> 'bot' then
    raise exception 'approval_pending' using detail = thread.state;
  elsif thread.state = 'canceled' then
    raise exception 'invalid_state' using detail = thread.state;
  end if;

  insert into public.thread_messages
    (thread_id, message, model, effort, fast, attachments, actor_kind, actor_id, idempotency_key, sent_version, agent_model)
  values
    (p_thread_id, p_message, p_model, p_effort, p_fast, p_attachments, p_actor_kind, p_actor_id, p_idempotency_key, thread.state_version,
     p_agent_model)
  returning * into sent;

  if p_model is not null then
    update public.threads set model = p_model, effort = p_effort, fast = p_fast where id = p_thread_id;
  end if;
  if p_agent_model is not null then
    update public.threads set agent_model = p_agent_model where id = p_thread_id;
  end if;
  if thread.state in ('queued', 'running') then
    update public.threads set updated_at = pg_catalog.clock_timestamp() where id = p_thread_id;
  else
    perform public.continue_thread(p_thread_id);
  end if;
  return sent;
end;
$$;

drop function public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean, boolean);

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
  p_follow boolean default null,
  p_agent text default null,
  p_agent_model text default null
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
     concurrency_limit, idempotency_key, claude_account_id, model, effort, fast, follow, agent, agent_model)
  values
    (case when p_client_id is null and p_idempotency_key ~ '^run_[0-9a-f]{32}$' then p_idempotency_key
       else 'run_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') end,
     person.user_id, p_client_id, test, p_project_id, recipe.name, recipe.id, p_version, p_inputs, p_asked, p_event, definition #>> '{concurrency,group}',
     (definition #>> '{concurrency,limit}')::integer, p_idempotency_key, p_claude_account_id, p_model, p_effort, p_fast,
     -- The website that runs until this release ends does not say it. What a bot starts there is followed, as it is after.
     coalesce(p_follow, p_client_id is not null and p_event is null and not test), p_agent, p_agent_model)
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

drop function public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, boolean);

create function public.start_recipe_thread(
  p_run_id text, p_job text, p_name text, p_kind text, p_prompt text,
  p_title text default null, p_access text default 'none', p_model text default null,
  p_delivery jsonb default null, p_workflow jsonb default null, p_continue text default null,
  p_effort text default null, p_fast boolean default null,
  p_agent text default null, p_agent_model text default null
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
  if (p_access = 'write' or exists (select 1 from public.threads where id = p_continue and access = 'write'))
    and not public.recipe_may_write(run.id) then
    raise exception 'write_not_granted';
  end if;

  if p_continue is not null then
    if not exists (
      select 1 from public.threads where id = p_continue and owner_id = run.owner_id and project_id = run.project_id
    ) or exists (
      select 1 from public.threads t join public.recipe_runs o on o.id = t.recipe_run_id
      where t.id = p_continue and o.id <> run.id and o.state in ('queued', 'running', 'waiting')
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
      p_owner_id => run.owner_id, p_agent => coalesce(p_agent, run.agent),
      -- The model of the flow is one of its agent.
      p_agent_model => coalesce(p_agent_model, case when coalesce(p_agent, run.agent) = run.agent then run.agent_model end)
    );
  end if;

  update public.threads set recipe_run_id = run.id, workflow = coalesce(p_workflow, workflow),
    claude_account_id = coalesce(run.claude_account_id, claude_account_id),
    -- A step that continues a thread can go on with another model.
    model = coalesce(p_model, model),
    effort = case when p_model is null then effort else p_effort end,
    fast = case when p_model is null then fast else p_fast end,
    agent_model = coalesce(p_agent_model, agent_model)
  where id = thread.id;
  insert into public.recipe_records (run_id, job, name, kind, thread_id, thread_version)
  values (run.id, p_job, p_name, p_kind, thread.id, thread.state_version);
end;
$$;

-- With what they cost, when the agent said it.

create or replace function public.models_used(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(u) - 'first_at' order by u.turn, u.first_at), '[]')
  from (
    select c.state_version as turn, c.model, c.effort, coalesce(c.fast, false) as fast, c.fast_refused, a.name as account,
      count(*) as calls, min(c.ended_at) as first_at, sum(c.cost_usd) as cost_usd
    from public.model_calls c
    left join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
    left join public.claude_accounts a on a.id = w.claude_account_id
    where c.thread_id = thread.id and c.kind = 'call' and c.model is not null
    group by 1, 2, 3, 4, 5, 6
  ) u;
$$;

-- The machines and the calls of who works without an account count too.

create or replace function public.machines_of_month(
  p_owner uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_prices jsonb,
  p_view jsonb,
  p_tests boolean default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with span as (
    select least(p_to, pg_catalog.clock_timestamp()) as until,
      extract(epoch from p_to - p_from)::double precision / 3600 as month_hours
  ), used as materialized (
    select m.id, m.thread_id, m.runs_on, m.state, m.started_at, m.stopped_at, t.title,
      -- Everything of a test person is a test, so there it says nothing.
      case when (t.is_test or t.is_rehearsal) and not exists (select 1 from public.people where user_id = p_owner and is_test)
        then 'checks' else 'mine' end as grp,
      case when c.id is not null then c.id::text when t.client_id is null then 'you' else 'unknown' end as asker,
      case when t.client_id is not null then coalesce(c.name, 'an unknown bot') else 'you' end as asked_by,
      (m.vitals #>> '{memory,freeMb}')::double precision as memory,
      (m.vitals #>> '{disk,freeMb}')::double precision as disk,
      (m.vitals ->> 'load')::double precision as load,
      a.id as account, a.name as account_name,
      h.on_hours, h.disk_hours,
      h.on_hours * coalesce(m.hourly_usd::double precision - (p_prices ->> 'address')::double precision,
        (p_prices #>> array['types', m.runs_on, 'hour'])::double precision, 0) as time_usd,
      h.on_hours * (p_prices ->> 'address')::double precision as address_usd,
      h.disk_hours / span.month_hours * coalesce((p_prices #>> array['types', m.runs_on, 'disk'])::double precision, 0)
        * (p_prices ->> 'disk')::double precision as disk_usd
    from public.machines m
    join public.threads t on t.id = m.thread_id
    left join public.clients c on c.id = t.client_id
    cross join span
    cross join lateral public.machine_hours(m, p_from, span.until) h
    left join lateral private.claude_account_of_machine(m, t, p_owner) a on true
    where (m.state <> 'destroyed' or m.destroyed_at >= p_from)
      and m.created_at < p_to
      and t.owner_id = p_owner
  ), called as materialized (
    -- OpenCode says what its calls cost, and those of Claude are estimated.
    select g.*, coalesce(g.cost_usd, g.plain_tokens * (p.price ->> 'input')::double precision / 1000000
      + g.cached_tokens * (p.price ->> 'cached')::double precision / 1000000
      + (g.cache_write_tokens - g.cache_write_1h_tokens) * (p.price ->> 'write5m')::double precision / 1000000
      + g.cache_write_1h_tokens * (p.price ->> 'write1h')::double precision / 1000000
      + g.output_tokens * (p.price ->> 'output')::double precision / 1000000) as usd
    from (
      select a.id as account, coalesce(a.name, 'no account') as account_name, c.model, coalesce(c.fast, false) as fast, count(*) as calls,
        -- Nobody knows what these wrote to the cache, so it counts as if it was only read.
        count(*) filter (where c.cache_write_tokens is null) as less_exact,
        sum(c.input_tokens) as input_tokens, sum(c.cached_tokens) as cached_tokens, sum(c.output_tokens) as output_tokens, sum(c.cost_usd) as cost_usd,
        coalesce(sum(c.cache_write_tokens), 0) as cache_write_tokens, coalesce(sum(c.cache_write_1h_tokens), 0) as cache_write_1h_tokens,
        sum(c.input_tokens::bigint - c.cached_tokens - coalesce(c.cache_write_tokens, 0)) as plain_tokens
      from public.model_calls c
      join public.threads t on t.id = c.thread_id
      left join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
      left join lateral private.claude_account_seen_by(w.claude_account_id, p_owner) a on true
      where c.kind = 'call' and c.ended_at >= p_from and c.ended_at < p_to
        and t.owner_id = p_owner
      group by 1, 2, 3, 4
    ) g
    -- Null for a model whose price nobody told.
    cross join lateral (select p_prices #> array['models', g.model, case when g.fast then 'fast' else 'standard' end] as price) p
  ), shown as (
    select u.*, u.time_usd + u.address_usd + u.disk_usd as usd,
      case p_view ->> 'sort'
        when 'name' then lower(u.title) when 'by' then lower(u.asked_by) when 'type' then u.runs_on
      end as words,
      case p_view ->> 'sort'
        when 'state' then pg_catalog.array_position(array['running', 'starting', 'stopping', 'stopped', 'destroyed'], u.state)
        when 'memory' then u.memory
        when 'disk' then u.disk
        when 'load' then u.load
        when 'stopped' then extract(epoch from case when u.state not in ('starting', 'running') then u.stopped_at end)
        when 'hours' then u.on_hours
        when 'cost' then u.time_usd + u.address_usd + u.disk_usd
        when 'started' then extract(epoch from u.started_at)
      end as figure
    from used u
    where (p_view ->> 'by' = 'all' or u.grp = p_view ->> 'by' or u.grp = 'mine' and u.asker = p_view ->> 'by')
      and (p_view -> 'states') ? u.state
      and (p_view ->> 'account' = 'all' or u.account::text = p_view ->> 'account')
      and pg_catalog.strpos(lower(pg_catalog.concat_ws(' ', u.title, u.id, u.thread_id, u.asked_by, u.runs_on)), lower(p_view ->> 'search')) > 0
  ), total as (
    select count(*) as machines, coalesce(sum(on_hours), 0) as on_hours, coalesce(sum(time_usd), 0) as time_usd,
      coalesce(sum(address_usd), 0) as address_usd, coalesce(sum(disk_usd), 0) as disk_usd
    from shown
  ), turned as (
    -- The last page that there is, when fewer are left than the one that was asked for.
    select least((p_view ->> 'page')::integer, greatest(0, (machines - 1) / (p_view ->> 'size')::integer))::integer as page from total
  ), listed as (
    select s.*, row_number() over () as place from (
      select * from shown
      order by
        case when not (p_view ->> 'down')::boolean then words end,
        case when (p_view ->> 'down')::boolean then words end desc nulls last,
        case when not (p_view ->> 'down')::boolean then figure end,
        case when (p_view ->> 'down')::boolean then figure end desc nulls last,
        started_at desc, id
      limit (p_view ->> 'size')::integer
      offset (select page from turned) * (p_view ->> 'size')::integer
    ) s
  )
  select pg_catalog.jsonb_build_object(
    'machines', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', l.id, 'thread_id', l.thread_id, 'title', l.title, 'own', true, 'asked_by', l.asked_by, 'claude_account', l.account_name,
        'runs_on', l.runs_on, 'state', l.state, 'started_at', l.started_at, 'stopped_at', l.stopped_at,
        'thread_state', t.state, 'last_answer_at', m.seen_at, 'vitals', m.vitals, 'vitals_at', m.vitals_at,
        'on_hours', l.on_hours, 'disk_hours', l.disk_hours,
        'time_usd', l.time_usd, 'address_usd', l.address_usd, 'disk_usd', l.disk_usd,
        'desktop', case when (t.workflow ->> 'desktop')::boolean then pg_catalog.jsonb_build_object('open', m.desktop_open) end,
        'can_delete', l.state = 'stopped' and exists (
          select 1 from public.notices n
          where n.thread_id = l.thread_id and n.state_version = t.state_version and n.kind = 'save_failed'
        ),
        'last_loss', (
          select pg_catalog.to_jsonb(lost) || pg_catalog.jsonb_build_object('cause', public.loss_cause(lost))
          from public.lost_machines lost where lost.machine_id = l.id order by lost.lost_at desc limit 1
        )
      ) order by l.place)
      from listed l
      join public.machines m on m.id = l.id
      join public.threads t on t.id = l.thread_id
    ), '[]'),
    'page', (select page from turned),
    'total', (select pg_catalog.to_jsonb(total) from total),
    'askers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('value', a.asker, 'name', a.asked_by) order by a.asker <> 'you', a.asked_by)
      from (select distinct asker, asked_by from used where grp = 'mine') a
    ), '[]'),
    'uses', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(g))
      from (
        select grp, state = 'destroyed' as removed, count(*) as machines, sum(on_hours) as on_hours, sum(disk_hours) as disk_hours,
          sum(time_usd) as time_usd, sum(address_usd) as address_usd, sum(disk_usd) as disk_usd
        from used group by 1, 2
      ) g
    ), '[]'),
    -- What each Claude account did: the machines that used it, and exactly the calls that its token made.
    'claude', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.name)
      from (
        select coalesce(u.id, s.id) as id, coalesce(u.name, s.name) as name,
          coalesce(u.machines, 0) as machines, coalesce(u.on_hours, 0) as on_hours, coalesce(u.usd, 0) as usd,
          coalesce(s.calls, 0) as calls, coalesce(s.input_tokens, 0) as input_tokens,
          coalesce(s.cached_tokens, 0) as cached_tokens, coalesce(s.output_tokens, 0) as output_tokens,
          coalesce(s.model_usd, 0) as model_usd
        from (
          select account as id, account_name as name, count(*) as machines, sum(on_hours) as on_hours,
            sum(time_usd + address_usd + disk_usd) as usd
          from used where account is not null group by 1, 2
        ) u
        full join (
          select account as id, account_name as name, sum(calls) as calls, sum(input_tokens) as input_tokens,
            sum(cached_tokens) as cached_tokens, sum(output_tokens) as output_tokens, sum(usd) as model_usd
          from called where account is not null
          group by 1, 2
        ) s on s.id = u.id
      ) c
    ), '[]'),
    -- The same calls by model, with what they would cost at the API.
    'models', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) - 'plain_tokens' - 'cost_usd' order by c.usd desc nulls last, c.model) from called c
    ), '[]'),
    -- Artifacts are the only files whose size the database knows.
    'files', (
      select pg_catalog.jsonb_build_object('bytes', coalesce(sum(a.size), 0), 'usd', coalesce(sum(
        a.size / 1073741824.0 * extract(epoch from span.until - greatest(a.created_at, p_from)) / 3600 / span.month_hours
      ), 0) * (p_prices ->> 'files')::double precision)
      from public.artifacts a join public.threads t on t.id = a.thread_id cross join span
      where a.created_at < span.until and t.owner_id = p_owner
    ),
    'notices', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'created_at', n.created_at, 'thread_id', t.id, 'title', t.title
      ) order by m.started_at desc)
      from public.machines m
      join public.threads t on t.id = m.thread_id and t.owner_id = p_owner
      join public.notices n on n.thread_id = t.id and n.state_version = t.state_version
      where m.state <> 'destroyed'
    ), '[]'),
    'since', (
      select min(m.created_at) from public.machines m join public.threads t on t.id = m.thread_id
      where t.owner_id = p_owner
    )
  )
  from span;
$$;

revoke all on function
  private.default_claude_account(uuid, text),
  public.record_agent_models(text, integer, jsonb),
  public.claude_accounts_of(uuid, text),
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean, text, text),
  public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean, text),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean, boolean, text, text),
  public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, boolean, text, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.record_agent_models(text, integer, jsonb),
  public.claude_accounts_of(uuid, text),
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean, text, text),
  public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean, text),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean, boolean, text, text),
  public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, boolean, text, text)
to service_role;
