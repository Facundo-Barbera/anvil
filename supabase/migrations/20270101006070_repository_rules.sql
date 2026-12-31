-- One rule for a repository, for everybody who works on it. projects.deliver_to_default is its copy for what reads projects,
-- and until anvil knows the number of a repository it is all there is.
create table public.repository_rules (
  github_repository_id bigint primary key,
  deliver_to_default boolean not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.repository_rules enable row level security;
revoke all on table public.repository_rules from public, anon, authenticated, service_role;

create index projects_github_repository on public.projects (github_repository_id) where github_repository_id is not null;

-- The projects of people with this repository. A test person never pushes to main and has no part in the rule.
create function private.projects_under_rule(p_id bigint, p_repository text)
returns setof public.projects
language sql
stable
security definer
set search_path = ''
as $$
  select p.* from public.projects p
  where (p.github_repository_id = p_id or p.github_repository_id is null and lower(p.repository) = lower(p_repository))
    and not exists (select 1 from public.people where user_id = p.owner_id and is_test);
$$;
revoke all on function private.projects_under_rule(bigint, text) from public, anon, authenticated, service_role;

-- The first project whose number is known makes the rule out of what its projects had. A later one takes the rule.
create function private.follow_repository_rule()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.github_repository_id is null then
    return new;
  end if;
  if exists (select 1 from public.people where user_id = new.owner_id and is_test) then
    return new;
  end if;
  insert into public.repository_rules (github_repository_id, deliver_to_default)
  values (new.github_repository_id, new.deliver_to_default or exists (
    select 1 from private.projects_under_rule(new.github_repository_id, new.repository) p where p.deliver_to_default
  ))
  on conflict do nothing;
  select deliver_to_default into strict new.deliver_to_default
  from public.repository_rules where github_repository_id = new.github_repository_id;
  return new;
end;
$$;
revoke all on function private.follow_repository_rule() from public, anon, authenticated, service_role;
create trigger follow_repository_rule before insert or update of github_repository_id on public.projects
for each row execute function private.follow_repository_rule();

-- The caller has checked that this person may push to the repository on GitHub. Everybody with it finds the change in
-- their own audit log, with who made it.
create function public.change_repository_rule(p_owner uuid, p_project_id uuid, p_deliver_to_default boolean, p_passkey_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  project public.projects;
  person text;
begin
  if p_deliver_to_default is null then
    raise exception 'invalid_input';
  end if;
  if p_passkey_at is null
    or p_passkey_at < pg_catalog.clock_timestamp() - (case when p_deliver_to_default then interval '5 minutes' else interval '7 days' end)
    or p_passkey_at > pg_catalog.clock_timestamp() + interval '1 minute'
    or exists (select 1 from public.people where user_id = p_owner and is_test) then
    raise exception 'passkey_required';
  end if;
  select * into project from public.projects where id = p_project_id and owner_id = p_owner;
  if not found then
    raise exception 'not_found';
  end if;
  if project.repository is null then
    raise exception 'no_repository';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('repository_rule:' || lower(project.repository), 0));
  if project.deliver_to_default = p_deliver_to_default then
    return;
  end if;

  select coalesce(o.github_login, lower(u.email)) into strict person
  from public.people o join auth.users u on u.id = o.user_id where o.user_id = p_owner;
  insert into public.audit_log (action, actor_kind, actor_id, actor_name, owner_id, project_id, project_name, repository)
  select case when p_deliver_to_default then 'default_branch_allowed' else 'default_branch_blocked' end,
    'owner', (select lower(email) from auth.users where id = p_owner), person, p.owner_id, p.id, p.name, p.repository
  from private.projects_under_rule(project.github_repository_id, project.repository) p;

  if project.github_repository_id is not null then
    insert into public.repository_rules (github_repository_id, deliver_to_default)
    values (project.github_repository_id, p_deliver_to_default)
    on conflict (github_repository_id) do update
      set deliver_to_default = excluded.deliver_to_default, updated_at = pg_catalog.clock_timestamp();
  end if;
  update public.projects set deliver_to_default = p_deliver_to_default
  where id in (select id from private.projects_under_rule(project.github_repository_id, project.repository));
end;
$$;
revoke all on function public.change_repository_rule(uuid, uuid, boolean, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.change_repository_rule(uuid, uuid, boolean, timestamptz) to service_role;

-- A session can call this one by itself, without anvil asking GitHub. So it is only for the one person of the earlier web.
create or replace function public.set_deliver_to_default(target_project uuid, allowed boolean)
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

  select p.* into project from public.projects p join public.people o on o.user_id = p.owner_id
  where p.id = target_project and p.owner_id = caller and o.legacy_accounts <> '{}';
  if not found then
    raise exception 'not_found';
  end if;
  if project.repository is null then
    raise exception 'no_repository';
  end if;
  if project.deliver_to_default = allowed then
    return;
  end if;

  -- Turning it off takes an older passkey, and both were checked above.
  perform public.change_repository_rule(caller, target_project, allowed, pg_catalog.clock_timestamp());
end;
$$;
