alter table public.projects add column deliver_to_default boolean not null default false;

alter table public.audit_log
  drop constraint audit_log_action_check,
  drop constraint audit_log_subject,
  add constraint audit_log_action_check check (action in (
    'approved', 'changes_requested', 'delegated', 'revoked',
    'write_granted', 'write_revoked', 'write_started', 'write_published',
    'token_issued', 'token_revoked', 'machine_delete_requested',
    'default_branch_allowed', 'default_branch_blocked'
  )),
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
  );

create function public.set_deliver_to_default(target_project uuid, allowed boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  project public.projects;
begin
  if caller is null or caller_email is null or allowed is null
    or not private.passkey_within(case when allowed then interval '5 minutes' else interval '7 days' end) then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  select * into project from public.projects where id = target_project and owner_id = caller for update;
  if not found then
    raise exception 'not_found';
  end if;
  if project.repository is null then
    raise exception 'no_repository';
  end if;
  if project.deliver_to_default = allowed then
    return;
  end if;

  update public.projects set deliver_to_default = allowed where id = project.id;

  insert into public.audit_log (action, actor_kind, actor_id, actor_name, project_id, project_name, repository)
  values
    (case when allowed then 'default_branch_allowed' else 'default_branch_blocked' end,
     'owner', caller_email, caller_email, project.id, project.name, project.repository);
end;
$$;

revoke all on function public.set_deliver_to_default(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_deliver_to_default(uuid, boolean) to authenticated;

-- A push to the default branch can end on another branch, so the end of a write names the real one.
drop function public.finish_repository_write(bigint, text);

create function public.finish_repository_write(
  p_write_id bigint, p_pull_request_url text default null, p_branch text default null
)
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
    client_id, client_name, thread_id, thread_client_id, repository, coalesce(p_branch, branch), p_pull_request_url
  from public.audit_log
  where id = p_write_id and action = 'write_started';
  if not found then
    raise exception 'not_found';
  end if;
end;
$$;

revoke all on function public.finish_repository_write(bigint, text, text) from public, anon, authenticated, service_role;
grant execute on function public.finish_repository_write(bigint, text, text) to service_role;

with allowed as (
  update public.projects p set deliver_to_default = true
  from auth.users u
  where u.id = p.owner_id
    and p.repository = 'Facundo-Barbera/anvil'
    and encode(sha256(convert_to(lower(u.email), 'UTF8')), 'hex')
      = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd'
  returning p.id, p.name, p.repository, lower(u.email) as email
)
insert into public.audit_log (action, actor_kind, actor_id, actor_name, project_id, project_name, repository, note)
select 'default_branch_allowed', 'owner', email, email, id, name, repository, 'Set by a migration, as the owner asked'
from allowed;
