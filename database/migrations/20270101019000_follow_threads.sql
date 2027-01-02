-- Whether the bot of a thread wants to be woken when it finishes, as recipe_runs.follow says it of a run.
do $$ begin lock table public.threads; end $$;

-- Null on those from before. The table is used as a type, so a column with a default cannot be added to it.
alter table public.threads add column follow boolean;

-- What bots wait for right now.
update public.threads set follow = true
where client_id is not null and recipe_run_id is null and not is_test and state in ('queued', 'running', 'waiting');

-- A thread that a bot starts, or a plan that it writes, is followed unless it says otherwise. The end of a step is for its run.
create or replace function private.bot_of_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.bot_id := coalesce(new.client_id, (select bot_id from public.recipe_runs where id = new.recipe_run_id));
  new.follow := new.recipe_run_id is null and coalesce(new.follow, new.client_id is not null);
  return new;
end;
$$;

-- A thread says in its outputs that it ended without doing what it was asked. To its owner that is not a good end.
create or replace function public.went_wrong(thread public.threads)
returns boolean
language sql
stable
set search_path = ''
return thread.state = 'failed'
  or coalesce(thread.outputs #>> '{delivery,status}' = 'failed', false)
  or coalesce(thread.outputs -> 'not_achieved' not in ('null', 'false', '""'), false);

-- The website that runs until this release ends does not say p_follow, and what it leaves out stays as it is.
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
  p_follow boolean default null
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
     repository, delivery, claude_account_id, effort, fast, follow)
  values
    (new_owner, p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
     p_idempotency_key, p_repository, p_delivery, p_claude_account_id, p_effort, p_fast, p_follow)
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
  p_follow boolean default null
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
  if p_follow is not null then
    update public.threads set follow = p_follow where id = p_thread_id;
  end if;
  if thread.state in ('queued', 'running') then
    update public.threads set updated_at = pg_catalog.clock_timestamp() where id = p_thread_id;
  else
    perform public.continue_thread(p_thread_id);
  end if;
  return sent;
end;
$$;

drop function public.decide_plan(uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean, text);
create function public.decide_plan(
  p_client_id uuid,
  p_client_name text,
  p_thread_id text,
  p_plan_version integer,
  p_plan_sha256 text,
  p_decision text,
  p_note text,
  p_comments jsonb,
  p_hand_over text default null,
  p_model text default null,
  p_effort text default null,
  p_fast boolean default null,
  p_owner text default null,
  p_follow boolean default null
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
  person text;
  is_bot boolean := p_client_id is not null;
begin
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_input';
  end if;

  select client_id, bot_id, project_id, owner_id into thread from public.threads where id = p_thread_id;
  if not found or (is_bot and thread.bot_id is distinct from p_client_id) then
    raise exception 'not_found';
  end if;

  select lower(email) into strict person from auth.users where id = thread.owner_id;

  if is_bot then
    -- Not needed, but one that covers the decision is still recorded with it.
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

  -- A flow that does the work reports its own end, so the thread that only handed it over wakes nobody.
  if p_decision = 'approved' and (p_hand_over is not null or p_follow is not null) then
    update public.threads set follow = p_hand_over is null and p_follow where id = p_thread_id;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, delegation_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, plan_version, plan_sha256, note)
  values
    (p_decision,
     case when is_bot then 'bot' else 'owner' end,
     coalesce(p_client_id::text, person),
     case when is_bot then p_client_name else person end,
     case when is_bot then person end,
     used_delegation, thread.project_id, (select name from public.projects where id = thread.project_id),
     p_client_id, p_client_name, p_thread_id, thread.client_id, p_plan_version, p_plan_sha256, p_note);

  return pg_catalog.jsonb_build_object(
    'state', changed.state,
    'state_version', changed.state_version,
    'delegation_id', used_delegation,
    'on_behalf_of', case when is_bot then person end
  );
end;
$$;

revoke all on function
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean, boolean),
  public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean, boolean),
  public.decide_plan(uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean, text, boolean)
from public, anon, authenticated, service_role;

grant execute on function
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid, text, boolean, boolean),
  public.send_message(text, text, text, uuid, text, jsonb, text, text, boolean, boolean),
  public.decide_plan(uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean, text, boolean)
to service_role;
