create table public.delegations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  project_name text not null,
  client_id uuid not null,
  client_name text not null,
  granted_by text not null,
  passkey_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz check (expires_at > created_at),
  revoked_at timestamptz
);

create index delegations_project_client on public.delegations (project_id, client_id);

create table public.audit_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default clock_timestamp(),
  action text not null check (action in ('approved', 'changes_requested', 'delegated', 'revoked')),
  actor_kind text not null check (actor_kind in ('owner', 'bot')),
  actor_id text not null,
  actor_name text not null,
  on_behalf_of text,
  delegation_id uuid references public.delegations (id),
  project_id uuid,
  project_name text,
  client_id uuid,
  client_name text,
  thread_id text,
  thread_client_id uuid,
  plan_version integer,
  plan_sha256 text check (plan_sha256 ~ '^[0-9a-f]{64}$'),
  note text,
  check (
    actor_kind = 'owner' and on_behalf_of is null
    or actor_kind = 'bot' and on_behalf_of is not null and delegation_id is not null
  ),
  check (
    action in ('approved', 'changes_requested')
      and thread_id is not null and plan_version is not null and plan_sha256 is not null
    or action in ('delegated', 'revoked')
      and actor_kind = 'owner' and delegation_id is not null and thread_id is null
  )
);

create index audit_log_thread on public.audit_log (thread_id, id desc);

alter table public.delegations enable row level security;
alter table public.audit_log enable row level security;

revoke all on table public.delegations, public.audit_log from public, anon, authenticated, service_role;
grant select on table public.delegations, public.audit_log to service_role;

create function public.active_delegation(p_project_id uuid, p_client_id uuid)
returns uuid
language sql
volatile
security definer
set search_path = ''
as $$
  select id
  from public.delegations
  where project_id = p_project_id
    and client_id = p_client_id
    and revoked_at is null
    and (expires_at is null or expires_at > pg_catalog.clock_timestamp())
  order by created_at
  limit 1
  for share;
$$;

create function public.create_delegation(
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

create function public.revoke_delegation(p_owner text, p_delegation_id uuid)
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
  where id = p_delegation_id and revoked_at is null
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

create function public.decide_plan(
  p_owner text,
  p_client_id uuid,
  p_client_name text,
  p_thread_id text,
  p_plan_version integer,
  p_plan_sha256 text,
  p_decision text,
  p_note text,
  p_comments jsonb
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
      'comments', p_comments
    ))
  );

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

revoke all on function
  public.active_delegation(uuid, uuid),
  public.create_delegation(text, uuid, text, uuid, text, timestamptz, timestamptz),
  public.revoke_delegation(text, uuid),
  public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb)
from public, anon, authenticated;

grant execute on function
  public.active_delegation(uuid, uuid),
  public.create_delegation(text, uuid, text, uuid, text, timestamptz, timestamptz),
  public.revoke_delegation(text, uuid),
  public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb)
to service_role;
