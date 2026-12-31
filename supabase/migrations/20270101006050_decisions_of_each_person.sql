-- Whose decision or push it is comes from the thread. p_owner stays last for the earlier web, which sends one address for
-- everybody, and it is not read.
drop function public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean);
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
  p_owner text default null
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
  person text;
  is_bot boolean := p_client_id is not null;
begin
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_input';
  end if;

  select client_id, project_id, owner_id into thread from public.threads where id = p_thread_id;
  if not found or (is_bot and thread.client_id is distinct from p_client_id) then
    raise exception 'not_found';
  end if;

  select lower(email) into strict person from auth.users where id = thread.owner_id;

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
     coalesce(p_client_id::text, person),
     case when is_bot then p_client_name else person end,
     case when is_bot then person end,
     used_delegation, thread.project_id, delegated_project,
     p_client_id, p_client_name, p_thread_id, thread.client_id, p_plan_version, p_plan_sha256, p_note);

  return pg_catalog.jsonb_build_object(
    'state', changed.state,
    'state_version', changed.state_version,
    'delegation_id', used_delegation,
    'owner', person
  );
end;
$$;
revoke all on function public.decide_plan(uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.decide_plan(uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean, text) to service_role;

drop function public.start_repository_write(text, text, text);
create function public.start_repository_write(p_thread_id text, p_branch text, p_owner text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  person text;
  used_grant uuid;
  write_id bigint;
begin
  select * into thread from public.threads where id = p_thread_id;
  if not found then
    raise exception 'not_found';
  end if;
  select lower(email) into strict person from auth.users where id = thread.owner_id;
  if thread.repository is null or thread.access <> 'write' then
    raise exception 'write_not_granted';
  end if;

  if thread.client_id is not null then
    used_grant := public.active_write_grant(thread.project_id, thread.client_id);
    if used_grant is null then
      raise exception 'write_not_granted';
    end if;
  end if;
  if exists (select 1 from public.recipe_runs where id = thread.recipe_run_id and state in ('queued', 'running', 'waiting'))
    and not public.recipe_may_write(thread.recipe_run_id) then
    raise exception 'write_not_granted';
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, repository, branch)
  select
    'write_started',
    case when thread.client_id is null then 'owner' else 'bot' end,
    coalesce(thread.client_id::text, person),
    coalesce(c.name, person),
    case when thread.client_id is not null then person end,
    used_grant, thread.project_id, p.name, thread.client_id, c.name,
    thread.id, thread.client_id, thread.repository, p_branch
  from (select 1) as one
  left join public.projects p on p.id = thread.project_id
  left join public.clients c on c.id = thread.client_id
  returning id into write_id;

  return write_id;
end;
$$;
revoke all on function public.start_repository_write(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.start_repository_write(text, text, text) to service_role;

-- These know the person by address, so they check that the project, the bot and the thread are of that person.
create or replace function public.create_delegation(
  p_owner text,
  p_project_id uuid,
  p_project_name text,
  p_client_id uuid,
  p_client_name text,
  p_expires_at timestamptz,
  p_passkey_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid;
begin
  if p_passkey_at is null
    or p_passkey_at < pg_catalog.clock_timestamp() - interval '5 minutes'
    or p_passkey_at > pg_catalog.clock_timestamp() + interval '1 minute' then
    raise exception 'passkey_not_fresh';
  end if;
  if p_expires_at <= pg_catalog.clock_timestamp() then
    raise exception 'invalid_input';
  end if;

  if not exists (
    select 1 from public.projects p join public.clients c on c.owner_id = p.owner_id
    where p.id = p_project_id and c.id = p_client_id and p.owner_id = private.person_with_email(p_owner)
  ) then
    raise exception 'not_found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(pg_catalog.jsonb_build_array('delegation', p_project_id, p_client_id)::text, 0)
  );
  if public.active_delegation(p_project_id, p_client_id) is not null then
    raise exception 'already_delegated';
  end if;

  insert into public.delegations
    (project_id, project_name, client_id, client_name, granted_by, passkey_at, expires_at)
  values
    (p_project_id, p_project_name, p_client_id, p_client_name, p_owner, p_passkey_at, p_expires_at)
  returning id into new_id;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, delegation_id, project_id, project_name, client_id, client_name)
  values
    ('delegated', 'owner', p_owner, p_owner, new_id, p_project_id, p_project_name, p_client_id, p_client_name);

  return new_id;
end;
$$;

create or replace function public.revoke_delegation(p_owner text, p_delegation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.delegations;
begin
  update public.delegations
  set revoked_at = pg_catalog.clock_timestamp()
  where id = p_delegation_id and revoked_at is null and lower(granted_by) = lower(p_owner)
  returning * into target;

  if not found then
    return false;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, delegation_id, project_id, project_name, client_id, client_name)
  values
    ('revoked', 'owner', p_owner, p_owner, target.id,
     target.project_id, target.project_name, target.client_id, target.client_name);

  return true;
end;
$$;

create or replace function public.request_machine_delete(p_owner text, p_thread_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  machine_id text;
begin
  select m.id into machine_id
  from public.machines m
  join public.threads t on t.id = m.thread_id
  where m.thread_id = p_thread_id
    and t.owner_id = private.person_with_email(p_owner)
    and m.state = 'stopped'
    and exists (
      select 1 from public.notices n
      where n.thread_id = t.id and n.state_version = t.state_version and n.kind = 'save_failed'
    )
  order by m.started_at desc
  limit 1
  for update of t;
  if not found then
    return null;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, note)
  select 'machine_delete_requested', 'owner', p_owner, p_owner, t.project_id, p.name,
    t.client_id, c.name, t.id, t.client_id, 'Machine ' || machine_id
  from public.threads t
  left join public.projects p on p.id = t.project_id
  left join public.clients c on c.id = t.client_id
  where t.id = p_thread_id;

  return machine_id;
end;
$$;
