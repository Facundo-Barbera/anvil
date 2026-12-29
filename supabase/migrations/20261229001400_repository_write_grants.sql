create table public.repository_write_grants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id),
  project_id uuid not null references public.projects (id),
  client_id uuid not null,
  granted_by text not null,
  granted_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz check (expires_at > granted_at),
  revoked_at timestamptz,
  revoked_by text,
  foreign key (client_id, owner_id) references public.clients (id, owner_id),
  check ((revoked_at is null) = (revoked_by is null))
);

create index repository_write_grants_project_client
  on public.repository_write_grants (project_id, client_id);
create index repository_write_grants_client on public.repository_write_grants (client_id);

alter table public.repository_write_grants enable row level security;

create policy repository_write_grants_owner on public.repository_write_grants for select to authenticated
  using (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')));

revoke all on table public.repository_write_grants from public, anon, authenticated, service_role;
grant select on table public.repository_write_grants to authenticated, service_role;

do $$
declare
  replaced text[];
  old_check text;
begin
  select array_agg(conname::text) into replaced
  from pg_catalog.pg_constraint
  where conrelid = 'public.audit_log'::regclass
    and contype = 'c'
    and (
      pg_catalog.pg_get_constraintdef(oid) like '%''approved''%'
      or pg_catalog.pg_get_constraintdef(oid) like '%on_behalf_of%'
    );
  if coalesce(array_length(replaced, 1), 0) <> 3 then
    raise exception 'expected the action, actor and subject checks on audit_log, found %', replaced;
  end if;
  foreach old_check in array replaced loop
    execute pg_catalog.format('alter table public.audit_log drop constraint %I', old_check);
  end loop;
end;
$$;

alter table public.audit_log
  add column write_grant_id uuid references public.repository_write_grants (id),
  add column repository text,
  add column branch text,
  add column pull_request_url text,
  add constraint audit_log_action_check check (action in (
    'approved', 'changes_requested', 'delegated', 'revoked',
    'write_granted', 'write_revoked', 'write_started', 'write_published'
  )),
  add constraint audit_log_actor check (
    actor_kind = 'owner' and on_behalf_of is null
    or actor_kind = 'bot' and on_behalf_of is not null
      and case when action in ('write_started', 'write_published')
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
  );

create function public.active_write_grant(p_project_id uuid, p_client_id uuid)
returns uuid
language sql
volatile
security definer
set search_path = ''
as $$
  select id
  from public.repository_write_grants
  where project_id = p_project_id
    and client_id = p_client_id
    and revoked_at is null
    and (expires_at is null or expires_at > pg_catalog.clock_timestamp())
  order by granted_at
  limit 1
  for share;
$$;

create function public.grant_repository_write(
  target_project uuid, target_client uuid, new_expiry timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  project public.projects;
  client public.clients;
  new_id uuid;
begin
  if caller is null or caller_email is null or not private.passkey_within(interval '5 minutes') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;
  if new_expiry <= pg_catalog.clock_timestamp() then
    raise exception 'invalid_input';
  end if;

  select * into project from public.projects where id = target_project and owner_id = caller;
  if not found then
    raise exception 'not_found';
  end if;
  if project.repository is null then
    raise exception 'no_repository';
  end if;
  select * into client from public.clients where id = target_client and owner_id = caller for update;
  if not found then
    raise exception 'not_found';
  end if;
  if public.active_write_grant(target_project, target_client) is not null then
    raise exception 'already_granted';
  end if;

  insert into public.repository_write_grants (owner_id, project_id, client_id, granted_by, expires_at)
  values (caller, target_project, target_client, caller_email, new_expiry)
  returning id into new_id;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, write_grant_id, project_id, project_name,
     client_id, client_name, repository)
  values
    ('write_granted', 'owner', caller_email, caller_email, new_id, project.id, project.name,
     client.id, client.name, project.repository);

  return new_id;
end;
$$;

create function public.revoke_repository_write(target_grant uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  target public.repository_write_grants;
begin
  if caller is null or caller_email is null or not private.passkey_within(interval '7 days') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  update public.repository_write_grants
  set revoked_at = pg_catalog.clock_timestamp(), revoked_by = caller_email
  where id = target_grant and owner_id = caller and revoked_at is null
  returning * into target;
  if not found then
    return false;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, write_grant_id, project_id, project_name,
     client_id, client_name, repository)
  select 'write_revoked', 'owner', caller_email, caller_email, target.id, p.id, p.name, c.id, c.name, p.repository
  from public.projects p, public.clients c
  where p.id = target.project_id and c.id = target.client_id;

  return true;
end;
$$;

create function public.start_repository_write(p_owner text, p_thread_id text, p_branch text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  used_grant uuid;
  write_id bigint;
begin
  select * into thread from public.threads where id = p_thread_id;
  if not found then
    raise exception 'not_found';
  end if;
  if thread.repository is null or thread.access <> 'write' then
    raise exception 'write_not_granted';
  end if;

  if thread.client_id is not null then
    used_grant := public.active_write_grant(thread.project_id, thread.client_id);
    if used_grant is null then
      raise exception 'write_not_granted';
    end if;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, repository, branch)
  select
    'write_started',
    case when thread.client_id is null then 'owner' else 'bot' end,
    coalesce(thread.client_id::text, p_owner),
    coalesce(c.name, p_owner),
    case when thread.client_id is not null then p_owner end,
    used_grant, thread.project_id, p.name, thread.client_id, c.name,
    thread.id, thread.client_id, thread.repository, p_branch
  from (select 1) as one
  left join public.projects p on p.id = thread.project_id
  left join public.clients c on c.id = thread.client_id
  returning id into write_id;

  return write_id;
end;
$$;

create function public.finish_repository_write(p_write_id bigint, p_pull_request_url text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, repository, branch, pull_request_url)
  select
    'write_published', actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
    client_id, client_name, thread_id, thread_client_id, repository, branch, p_pull_request_url
  from public.audit_log
  where id = p_write_id and action = 'write_started';
  if not found then
    raise exception 'not_found';
  end if;
end;
$$;

revoke all on function
  public.active_write_grant(uuid, uuid),
  public.grant_repository_write(uuid, uuid, timestamptz),
  public.revoke_repository_write(uuid),
  public.start_repository_write(text, text, text),
  public.finish_repository_write(bigint, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.grant_repository_write(uuid, uuid, timestamptz),
  public.revoke_repository_write(uuid)
to authenticated;

grant execute on function
  public.active_write_grant(uuid, uuid),
  public.start_repository_write(text, text, text),
  public.finish_repository_write(bigint, text)
to service_role;
