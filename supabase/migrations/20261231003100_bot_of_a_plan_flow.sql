-- A flow that comes from a plan belongs, for MCP and webhooks, to the bot of that plan's thread, also when the owner
-- approved it. client_id still says who started a run or a thread, and so whose write access counts and whom the screens
-- name. bot_id says which bot sees and operates it: that same bot, else the bot of the plan the flow was made from.
-- Without a foreign key, so that client:clients(name) stays the only way from here to a bot.
do $$ begin lock table public.threads, public.recipe_runs; end $$;

alter table public.recipe_runs add column bot_id uuid;
alter table public.threads add column bot_id uuid;

create function private.bot_of_run()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.bot_id := coalesce(new.client_id, (
    select client_id from public.threads where id = new.inputs -> 'plan' ->> 'thread_id' and owner_id = new.owner_id
  ));
  return new;
end;
$$;

create function private.bot_of_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.bot_id := coalesce(new.client_id, (select bot_id from public.recipe_runs where id = new.recipe_run_id));
  return new;
end;
$$;

revoke all on function private.bot_of_run(), private.bot_of_thread() from public, anon, authenticated, service_role;

create trigger bot_of_run before insert on public.recipe_runs
for each row execute function private.bot_of_run();

create trigger bot_of_thread before insert or update of client_id, recipe_run_id on public.threads
for each row execute function private.bot_of_thread();

-- What exists already follows from the same plan.
update public.recipe_runs r set bot_id = coalesce(r.client_id, (
  select t.client_id from public.threads t where t.id = r.inputs -> 'plan' ->> 'thread_id' and t.owner_id = r.owner_id
));
update public.threads t set bot_id = coalesce(t.client_id, (select r.bot_id from public.recipe_runs r where r.id = t.recipe_run_id));

create index recipe_runs_bot_created_at on public.recipe_runs (bot_id, created_at);
create index threads_bot_created_at on public.threads (bot_id, created_at);

-- As before, for the bot of a thread.
create or replace function public.transition_thread(
  p_thread_id text,
  p_action text,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_expected_version integer default null,
  p_detail jsonb default '{}'
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  before public.threads;
  after public.threads;
  allowed_from text[];
begin
  if p_actor_kind is null or p_actor_kind not in ('owner', 'bot', 'system')
    or (p_actor_kind = 'bot') <> (p_actor_id is not null)
    or p_detail is null or jsonb_typeof(p_detail) <> 'object' then
    raise exception 'invalid_input';
  end if;

  select * into before from public.threads where id = p_thread_id for update;
  if not found or (p_actor_kind = 'bot' and before.bot_id is distinct from p_actor_id) then
    raise exception 'not_found';
  end if;

  if p_expected_version <> before.state_version then
    raise exception 'version_conflict' using detail = before.state;
  end if;

  allowed_from := case p_action
    when 'start' then array['queued']
    when 'ask' then array['running']
    when 'propose' then array['running']
    when 'finish' then array['running']
    when 'fail' then array['running']
    when 'requeue' then array['running']
    when 'reply' then array['waiting', 'done', 'failed']
    when 'approve' then array['waiting']
    when 'request_changes' then array['waiting']
    when 'cancel' then array['queued', 'running', 'waiting']
  end;
  if allowed_from is null then
    raise exception 'invalid_input' using detail = before.state;
  end if;

  if (p_action in ('start', 'ask', 'propose', 'finish', 'fail', 'requeue') and p_actor_kind <> 'system')
    or (p_action in ('reply', 'approve', 'request_changes') and p_actor_kind = 'system') then
    raise exception 'actor_not_allowed' using detail = before.state;
  end if;

  if before.state <> all (allowed_from) then
    raise exception 'invalid_state' using detail = before.state;
  end if;

  if p_action = 'reply' then
    if before.waiting_for = 'approval' then
      raise exception 'approval_pending' using detail = before.state;
    end if;
    if btrim(coalesce(p_detail ->> 'message', '')) = '' then
      raise exception 'invalid_input' using detail = before.state;
    end if;
  end if;

  if p_action in ('approve', 'request_changes') then
    if before.waiting_for <> 'approval' then
      raise exception 'invalid_state' using detail = before.state;
    end if;
    if p_detail ->> 'plan_version' is distinct from before.latest_plan_version::text
      or p_detail ->> 'plan_sha256' is distinct from before.latest_plan_sha256 then
      raise exception 'stale_plan' using detail = before.state;
    end if;
  end if;

  if p_action = 'propose'
    and coalesce((p_detail ->> 'plan_version')::integer, 0) <= coalesce(before.latest_plan_version, 0) then
    raise exception 'invalid_input' using detail = before.state;
  end if;

  after := before;
  after.state := case p_action
    when 'start' then 'running'
    when 'ask' then 'waiting'
    when 'propose' then 'waiting'
    when 'finish' then 'done'
    when 'fail' then 'failed'
    when 'cancel' then 'canceled'
    else 'queued'
  end;
  after.waiting_for := case p_action when 'ask' then 'reply' when 'propose' then 'approval' end;
  after.question := case when p_action = 'ask' then p_detail ->> 'question' end;
  if p_action = 'propose' then
    after.latest_plan_version := (p_detail ->> 'plan_version')::integer;
    after.latest_plan_sha256 := p_detail ->> 'plan_sha256';
  elsif p_action = 'approve' then
    after.approved_plan_version := before.latest_plan_version;
    after.approved_plan_sha256 := before.latest_plan_sha256;
  end if;
  after.response := case when p_action = 'finish' then p_detail ->> 'response' end;
  after.outputs := case when p_action = 'finish' then coalesce(p_detail -> 'outputs', '{}') else '{}' end;
  after.failure := case when p_action = 'fail' then p_detail -> 'failure' end;

  update public.threads set
    state = after.state,
    state_version = before.state_version + 1,
    waiting_for = after.waiting_for,
    question = after.question,
    latest_plan_version = after.latest_plan_version,
    latest_plan_sha256 = after.latest_plan_sha256,
    approved_plan_version = after.approved_plan_version,
    approved_plan_sha256 = after.approved_plan_sha256,
    response = after.response,
    outputs = after.outputs,
    failure = after.failure,
    updated_at = clock_timestamp()
  where id = before.id
  returning * into after;

  perform public.record_thread_change(
    after, p_action, before.state, p_actor_kind, p_actor_id, p_detail
  );
  return after;
end;
$$;

create or replace function public.decide_plan(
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
  is_bot boolean := p_client_id is not null;
begin
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_input';
  end if;

  select client_id, bot_id, project_id, owner_id into thread from public.threads where id = p_thread_id;
  if not found or (is_bot and thread.bot_id is distinct from p_client_id) then
    raise exception 'not_found';
  end if;

  if is_bot then
    -- A bot decides for whoever the thread belongs to.
    p_owner := coalesce(p_owner, (select pg_catalog.lower(email) from auth.users where id = thread.owner_id));
    -- Not needed any more, but one that covers the decision is still recorded with it.
    used_delegation := public.active_delegation(thread.project_id, p_client_id);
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
     used_delegation, thread.project_id, (select name from public.projects where id = thread.project_id),
     p_client_id, p_client_name, p_thread_id, thread.client_id, p_plan_version, p_plan_sha256, p_note);

  return pg_catalog.jsonb_build_object(
    'state', changed.state,
    'state_version', changed.state_version,
    'delegation_id', used_delegation,
    'on_behalf_of', case when is_bot then p_owner end
  );
end;
$$;

create or replace function public.send_message(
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

-- The threads of a run stay quiet unless they need someone, except those of a flow made from a plan: its bot also hears
-- how each one ended. The run reports its own end.
create or replace function public.queue_thread_webhook()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.enqueue_webhook(
    t.bot_id, t.id, t.title, t.state, t.waiting_for, t.state_version,
    true,
    h.actor_kind = 'bot' and h.actor_id = t.bot_id
  )
  from public.threads t
  join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
  left join public.recipe_runs r on r.id = t.recipe_run_id and r.state in ('queued', 'running', 'waiting')
  left join public.recipe_runs p on p.id = t.recipe_run_id and p.inputs -> 'plan' ->> 'thread_id' is not null
  where t.id = new.thread_id and t.state_version = new.state_version
    and (t.recipe_run_id is null or p.id is not null or t.state = 'waiting' or r.id is null and t.state <> 'canceled');
  return null;
end;
$$;

create or replace function public.queue_recipe_webhook(p_run public.recipe_runs, p_type text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.webhook_outbox (bot_id, type, recipe_run_id, thread_title, thread_state, state_version)
  select p_run.bot_id, p_type, p_run.id, p_run.recipe, p_run.state, p_run.state_version
  where exists (select 1 from public.webhook_endpoints where bot_id = p_run.bot_id)
  on conflict do nothing;
$$;
