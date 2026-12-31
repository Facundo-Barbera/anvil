-- A thread chose between two models, with the effort fixed. Now a message, a thread, a step, a flow and a project choose
-- the model, its effort and fast mode. The website puts them in order, and here is only what was chosen.
do $$ begin
  lock table public.threads, public.thread_history, public.thread_messages, public.model_calls, public.projects, public.recipe_runs;
end $$;

-- What the next turn of a thread uses. Without a model it is one from before this, which means Sonnet, and without an
-- effort it is medium. Such a thread keeps what it has, whatever the default of new ones is.
alter table public.threads
  add column effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  add column fast boolean;
-- What a message chose for itself and for what comes after it.
alter table public.thread_messages
  add column effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  add column fast boolean;
-- Without a model they choose nothing, and what comes next counts: that of the project, and then the default of anvil.
alter table public.projects
  add column model text,
  add column effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  add column fast boolean;
alter table public.recipe_runs
  add column model text,
  add column effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  add column fast boolean;
grant update (model, effort, fast) on public.projects to service_role;

-- The last message that chose a model was looked for in every turn. Now the thread knows it.
update public.threads t set model = c.model
from (
  select distinct on (thread_id) thread_id, model from (
    select thread_id, model, 1 as rank, created_at from public.thread_messages where model is not null
    union all
    select thread_id, detail ->> 'model', 2, created_at from public.thread_history where detail ->> 'model' is not null
  ) all_choices order by thread_id, rank, created_at desc
) c
where c.thread_id = t.id and t.model is distinct from c.model;

-- What goes to the cache has another price, and one hour of it another one. Null in a call from before this, whose cost
-- is therefore less exact.
alter table public.model_calls
  add column cache_write_tokens integer check (cache_write_tokens >= 0),
  add column cache_write_1h_tokens integer check (cache_write_1h_tokens >= 0),
  -- As Claude Code applied it. Null when it did not say, as for a helper of the agent.
  add column effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  add column fast boolean,
  -- Why Claude did not answer in fast mode although that was asked for.
  add column fast_refused text;

-- What each turn of a thread really used. PostgREST offers this as a column of a thread.
create function public.models_used(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(u) - 'first_at' order by u.turn, u.first_at), '[]')
  from (
    select c.state_version as turn, c.model, c.effort, coalesce(c.fast, false) as fast, c.fast_refused, a.name as account,
      count(*) as calls, min(c.ended_at) as first_at
    from public.model_calls c
    left join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
    left join public.claude_accounts a on a.id = w.claude_account_id
    where c.thread_id = thread.id and c.kind = 'call' and c.model is not null
    group by 1, 2, 3, 4, 5, 6
  ) u;
$$;

drop function public.send_message(text, text, text, uuid, text, jsonb, text);

create function public.send_message(
  p_thread_id text,
  p_message text,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_model text default null,
  p_attachments jsonb default '[]',
  p_idempotency_key text default null,
  p_effort text default null,
  p_fast boolean default null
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
  if not found or (p_actor_kind = 'bot' and thread.client_id is distinct from p_actor_id) then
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

  if thread.waiting_for = 'approval' then
    raise exception 'approval_pending' using detail = thread.state;
  elsif thread.state = 'canceled' then
    raise exception 'invalid_state' using detail = thread.state;
  end if;

  insert into public.thread_messages
    (thread_id, message, model, effort, fast, attachments, actor_kind, actor_id, idempotency_key, sent_version)
  values
    (p_thread_id, p_message, p_model, p_effort, p_fast, p_attachments, p_actor_kind, p_actor_id, p_idempotency_key, thread.state_version)
  returning * into sent;

  if p_model is not null then
    update public.threads set model = p_model, effort = p_effort, fast = p_fast where id = p_thread_id;
  end if;
  if thread.state in ('queued', 'running') then
    update public.threads set updated_at = pg_catalog.clock_timestamp() where id = p_thread_id;
  else
    perform public.continue_thread(p_thread_id);
  end if;
  return sent;
end;
$$;

drop function public.create_thread(
  text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid
);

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
  -- The last case is for the web version that runs until this release ends: it names no owner.
  new_owner uuid := coalesce(
    p_owner_id,
    (select owner_id from public.clients where id = p_client_id),
    (select owner_id from public.projects where id = p_project_id),
    (select id from auth.users
     where pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(lower(email), 'UTF8')), 'hex')
       = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd')
  );
begin
  perform private.keep_default_claude_account(new_owner);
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

drop function public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb, text);

create function public.decide_plan(
  p_owner text,
  p_client_id uuid,
  p_client_name text,
  p_thread_id text,
  p_plan_version integer,
  p_plan_sha256 text,
  p_decision text,
  p_note text,
  p_comments jsonb,
  p_hand_over text default null,
  -- For the work, instead of the model that wrote the plan.
  p_model text default null,
  p_effort text default null,
  p_fast boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread record;
  changed record;
  used_delegation uuid;
  delegated_project text;
  is_bot boolean := p_client_id is not null;
begin
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_input';
  end if;

  select client_id, project_id into thread from public.threads where id = p_thread_id;
  if not found or (is_bot and thread.client_id is distinct from p_client_id) then
    raise exception 'not_found';
  end if;

  if is_bot then
    used_delegation := public.active_delegation(thread.project_id, p_client_id);
    if used_delegation is null then
      raise exception 'not_delegated';
    end if;
    if exists (
      select 1 from public.plans
      where thread_id = p_thread_id
        and version = p_plan_version
        and created_by_kind = 'bot'
        and created_by_id = p_client_id
    ) then
      raise exception 'own_plan';
    end if;
    select project_name into delegated_project from public.delegations where id = used_delegation;
  end if;

  select state, state_version into strict changed
  from public.transition_thread(
    p_thread_id => p_thread_id,
    p_action => case p_decision when 'approved' then 'approve' else 'request_changes' end,
    p_actor_kind => case when is_bot then 'bot' else 'owner' end,
    p_actor_id => p_client_id,
    p_detail => pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'plan_version', p_plan_version,
      'plan_sha256', p_plan_sha256,
      'delegation_id', used_delegation,
      'note', p_note,
      'comments', p_comments,
      'handed_over', case when p_hand_over is not null then true end
    ))
  );

  -- Nobody sees the thread in between, so no machine starts for it.
  if p_decision = 'approved' and p_hand_over is not null then
    perform public.transition_thread(p_thread_id => p_thread_id, p_action => 'start', p_actor_kind => 'system');
    select state, state_version into strict changed
    from public.transition_thread(
      p_thread_id => p_thread_id, p_action => 'finish', p_actor_kind => 'system',
      p_detail => pg_catalog.jsonb_build_object('response', p_hand_over)
    );
  end if;

  if p_decision = 'approved' and p_model is not null then
    update public.threads set model = p_model, effort = p_effort, fast = p_fast where id = p_thread_id;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, delegation_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, plan_version, plan_sha256, note)
  values
    (p_decision,
     case when is_bot then 'bot' else 'owner' end,
     coalesce(p_client_id::text, p_owner),
     case when is_bot then p_client_name else p_owner end,
     case when is_bot then p_owner end,
     used_delegation, thread.project_id, delegated_project,
     p_client_id, p_client_name, p_thread_id, thread.client_id, p_plan_version, p_plan_sha256, p_note);

  return pg_catalog.jsonb_build_object(
    'state', changed.state,
    'state_version', changed.state_version,
    'delegation_id', used_delegation
  );
end;
$$;

drop function public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid);

create function public.start_recipe_version(
  p_client_id uuid, p_project_id uuid, p_recipe_id uuid, p_version integer, p_inputs jsonb, p_asked text,
  p_event jsonb default null, p_idempotency_key text default null,
  p_claude_account_id uuid default null,
  p_model text default null, p_effort text default null, p_fast boolean default null
)
returns public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
  person auth.users;
  recipe public.recipes;
  definition json;
begin
  select u.* into strict person from public.projects p join auth.users u on u.id = p.owner_id where p.id = p_project_id;
  select * into recipe from public.recipes
  where id = p_recipe_id and owner_id = person.id and deleted_at is null and (project_id is null or project_id = p_project_id);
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
     person.id, p_client_id,
     lower(person.email) = 'e2e@anvil.bixku.dev' or exists (select 1 from public.clients where id = p_client_id and is_test),
     p_project_id, recipe.name, recipe.id, p_version, p_inputs, p_asked, p_event, definition #>> '{concurrency,group}',
     (definition #>> '{concurrency,limit}')::integer, p_idempotency_key, p_claude_account_id, p_model, p_effort, p_fast)
  on conflict do nothing
  returning * into run;
  if found then
    return run;
  end if;

  select * into strict run from public.recipe_runs
  where owner_id = person.id and client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
  if (run.project_id, run.recipe, run.inputs) is distinct from (p_project_id, recipe.name, p_inputs) then
    raise exception 'idempotency_conflict';
  end if;
  return run;
end;
$$;

drop function public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text);

create function public.start_recipe_thread(
  p_run_id text, p_job text, p_name text, p_kind text, p_prompt text,
  p_title text default null, p_access text default 'none', p_model text default null,
  p_delivery jsonb default null, p_workflow jsonb default null, p_continue text default null,
  p_effort text default null, p_fast boolean default null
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
      p_owner_id => run.owner_id
    );
  end if;

  update public.threads set recipe_run_id = run.id, workflow = coalesce(p_workflow, workflow),
    claude_account_id = coalesce(run.claude_account_id, claude_account_id),
    -- A step that continues a thread can go on with another model.
    model = coalesce(p_model, model),
    effort = case when p_model is null then effort else p_effort end,
    fast = case when p_model is null then fast else p_fast end
  where id = thread.id;
  insert into public.recipe_records (run_id, job, name, kind, thread_id, thread_version)
  values (run.id, p_job, p_name, p_kind, thread.id, thread.state_version);
end;
$$;

create or replace function public.machines_of_month(
  p_owner uuid, p_tests boolean, p_from timestamptz, p_to timestamptz, p_prices jsonb, p_view jsonb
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
      t.owner_id = p_owner as own,
      case when t.owner_id <> p_owner then 'e2e' when p_tests and (t.is_test or t.is_rehearsal) then 'checks' else 'mine' end as grp,
      case when c.id is not null then c.id::text when t.owner_id <> p_owner then 'e2e' when t.client_id is null then 'you' else 'unknown' end as asker,
      case when t.client_id is not null then coalesce(c.name, 'an unknown bot') when t.owner_id <> p_owner then 'the test account' else 'you' end as asked_by,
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
    cross join lateral private.claude_account_of_machine(m, t, p_owner) a
    where (m.state <> 'destroyed' or m.destroyed_at >= p_from)
      and m.created_at < p_to
      and (t.owner_id = p_owner or p_tests and t.is_test)
  ), called as materialized (
    select g.*, g.plain_tokens * (p.price ->> 'input')::double precision / 1000000
      + g.cached_tokens * (p.price ->> 'cached')::double precision / 1000000
      + (g.cache_write_tokens - g.cache_write_1h_tokens) * (p.price ->> 'write5m')::double precision / 1000000
      + g.cache_write_1h_tokens * (p.price ->> 'write1h')::double precision / 1000000
      + g.output_tokens * (p.price ->> 'output')::double precision / 1000000 as usd
    from (
      select a.id as account, a.name as account_name, c.model, coalesce(c.fast, false) as fast, count(*) as calls,
        -- Nobody knows what these wrote to the cache, so it counts as if it was only read.
        count(*) filter (where c.cache_write_tokens is null) as less_exact,
        sum(c.input_tokens) as input_tokens, sum(c.cached_tokens) as cached_tokens, sum(c.output_tokens) as output_tokens,
        coalesce(sum(c.cache_write_tokens), 0) as cache_write_tokens, coalesce(sum(c.cache_write_1h_tokens), 0) as cache_write_1h_tokens,
        sum(c.input_tokens::bigint - c.cached_tokens - coalesce(c.cache_write_tokens, 0)) as plain_tokens
      from public.model_calls c
      join public.threads t on t.id = c.thread_id
      join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
      cross join lateral private.claude_account_seen_by(w.claude_account_id, p_owner) a
      where c.kind = 'call' and c.ended_at >= p_from and c.ended_at < p_to
        and (t.owner_id = p_owner or p_tests and t.is_test)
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
        'id', l.id, 'thread_id', l.thread_id, 'title', l.title, 'own', l.own, 'asked_by', l.asked_by, 'claude_account', l.account_name,
        'runs_on', l.runs_on, 'state', l.state, 'started_at', l.started_at, 'stopped_at', l.stopped_at,
        'thread_state', t.state, 'last_answer_at', m.seen_at, 'vitals', m.vitals, 'vitals_at', m.vitals_at,
        'on_hours', l.on_hours, 'disk_hours', l.disk_hours,
        'time_usd', l.time_usd, 'address_usd', l.address_usd, 'disk_usd', l.disk_usd,
        'desktop', case when (t.workflow ->> 'desktop')::boolean then pg_catalog.jsonb_build_object('open', m.desktop_open) end,
        'can_delete', l.own and l.state = 'stopped' and exists (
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
          from used group by 1, 2
        ) u
        full join (
          select account as id, account_name as name, sum(calls) as calls, sum(input_tokens) as input_tokens,
            sum(cached_tokens) as cached_tokens, sum(output_tokens) as output_tokens, sum(usd) as model_usd
          from called
          group by 1, 2
        ) s on s.id = u.id
      ) c
    ), '[]'),
    -- The same calls by model, with what they would cost at the API.
    'models', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) - 'plain_tokens' order by c.usd desc nulls last, c.model) from called c
    ), '[]'),
    -- Artifacts are the only files whose size the database knows.
    'files', (
      select pg_catalog.jsonb_build_object('bytes', coalesce(sum(a.size), 0), 'usd', coalesce(sum(
        a.size / 1073741824.0 * extract(epoch from span.until - greatest(a.created_at, p_from)) / 3600 / span.month_hours
      ), 0) * (p_prices ->> 'files')::double precision)
      from public.artifacts a join public.threads t on t.id = a.thread_id cross join span
      where a.created_at < span.until and (t.owner_id = p_owner or p_tests and t.is_test)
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
      where t.owner_id = p_owner or p_tests and t.is_test
    )
  )
  from span;
$$;

-- The flows of anvil chose Sonnet when nobody chose. Now their threads use the model that the run was started with, and
-- the input stays for the bots that give it. A version never changes, so each gets a new one, by whoever saved the last.
create temporary table changed_recipes on commit drop as
select r.id, v.version + 1 as version, v.helpers_sha256, v.client_id,
  pg_catalog.replace(v.source, w.source_before, w.source_after) as source,
  pg_catalog.replace(v.definition::text, w.definition_before, w.definition_after)::json as definition
from public.recipes r
join public.recipe_versions v on v.recipe_id = r.id and v.version = r.latest_version
cross join (values (
$text$    model: {
      type: "choice",
      title: "Model",
      options: { sonnet: "Sonnet, for simple work", opus: "Opus, for complex work" },
      default: "sonnet",
    },$text$,
$text$    model: {
      type: "choice",
      description: "The model of every thread. Without it, the one the run was started with. Fable only when the owner asked for it",
      options: { sonnet: "Sonnet, for simple tasks", opus: "Opus, for most work", fable: "Fable, only when the owner asked for it" },
      optional: true,
    },$text$,
$text$"model":{"type":"choice","title":"Model","options":{"sonnet":"Sonnet, for simple work","opus":"Opus, for complex work"},"default":"sonnet"}$text$,
$text$"model":{"type":"choice","description":"The model of every thread. Without it, the one the run was started with. Fable only when the owner asked for it","optional":true,"options":{"sonnet":"Sonnet, for simple tasks","opus":"Opus, for most work","fable":"Fable, only when the owner asked for it"}}$text$
)) w (source_before, source_after, definition_before, definition_after)
where r.deleted_at is null and pg_catalog.strpos(v.source, w.source_before) > 0
  and pg_catalog.strpos(v.definition::text, w.definition_before) > 0;

insert into public.recipe_versions (recipe_id, version, source, helpers_sha256, definition, client_id)
select id, version, source, helpers_sha256, definition, client_id from changed_recipes;
update public.recipes r set latest_version = c.version from changed_recipes c where c.id = r.id;

revoke all on function
  public.models_used(public.threads),
  public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean),
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean),
  public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean),
  public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, boolean)
from public, anon, authenticated, service_role;

grant execute on function
  public.models_used(public.threads),
  public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean),
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean),
  public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid, text, text, boolean),
  public.start_recipe_thread(text, text, text, text, text, text, text, text, jsonb, jsonb, text, text, boolean)
to service_role;
