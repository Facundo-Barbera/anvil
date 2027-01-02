-- A bot can issue tokens for other bots over MCP. Those have a name and reach only some projects. The token of a bot
-- that the owner issues has neither, reaches every project, and there is still one of it for each bot.
do $$ begin lock table public.client_tokens, public.audit_log; end $$;

alter table public.client_tokens
  add column name text check (name = btrim(name) and char_length(name) between 1 and 60),
  -- Null reaches every project.
  add column project_ids uuid[] check (cardinality(project_ids) > 0),
  add constraint client_tokens_named_have_projects check ((name is null) = (project_ids is null));

drop index public.client_tokens_one_active;
create unique index client_tokens_one_active on public.client_tokens (client_id, name) nulls not distinct
  where revoked_at is null;

grant select (name, project_ids) on public.client_tokens to authenticated;

alter table public.audit_log
  drop constraint audit_log_actor,
  drop constraint audit_log_subject,
  add constraint audit_log_actor check (
    actor_kind = 'owner' and on_behalf_of is null
    or actor_kind = 'bot' and on_behalf_of is not null
      and case
        when action in ('write_granted', 'write_started', 'write_published', 'recipe_write') then write_grant_id is not null
        when action in ('recipe_answered', 'token_issued', 'token_revoked') then true
        else delegation_id is not null
      end
  ),
  add constraint audit_log_subject check (
    action in ('approved', 'changes_requested')
      and thread_id is not null and plan_version is not null and plan_sha256 is not null
    or action in ('delegated', 'revoked')
      and actor_kind = 'owner' and delegation_id is not null and thread_id is null
    or action = 'write_granted'
      and write_grant_id is not null and thread_id is null
    or action = 'write_revoked'
      and actor_kind = 'owner' and write_grant_id is not null and thread_id is null
    or action in ('write_started', 'write_published')
      and thread_id is not null and repository is not null and branch is not null
    or action in ('token_issued', 'token_revoked')
      and client_id is not null and thread_id is null
    or action = 'machine_delete_requested'
      and actor_kind = 'owner' and thread_id is not null and note is not null
    or action in ('default_branch_allowed', 'default_branch_blocked')
      and actor_kind = 'owner' and project_id is not null and repository is not null and thread_id is null
    or action = 'recipe_write'
      and recipe_run_id is not null and repository is not null and note is not null
    or action = 'recipe_answered'
      and recipe_run_id is not null and note is not null
  );

-- The one token without a name is replaced or revoked here, and those that bots issued stay.
create or replace function public.issue_client_token(target_client uuid, new_hash text, new_hint text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  client public.clients;
  expiry timestamptz;
begin
  if caller is null or caller_email is null or not private.passkey_within(interval '5 minutes') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  select * into client from public.clients where id = target_client and owner_id = caller for update;
  if not found then
    raise exception 'client_not_found' using errcode = 'P0002';
  end if;

  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where client_id = target_client and name is null and revoked_at is null;

  insert into public.client_tokens (client_id, owner_id, token_hash, hint)
  values (target_client, caller, new_hash, new_hint)
  returning expires_at into expiry;

  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name)
  values ('token_issued', 'owner', caller_email, caller_email, client.id, client.name);

  return expiry;
end;
$$;

create or replace function public.revoke_client_token(target_client uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  client public.clients;
begin
  if caller is null or caller_email is null or not private.passkey_within(interval '7 days') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  select * into client from public.clients where id = target_client and owner_id = caller for update;
  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where client_id = target_client and owner_id = caller and name is null and revoked_at is null;
  if not found then
    return false;
  end if;

  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name)
  values ('token_revoked', 'owner', caller_email, caller_email, client.id, client.name);

  return true;
end;
$$;

-- The version that runs until the website is deployed reads the first two columns, which stay as they were.
drop function public.authenticate_client_token(text);
create function public.authenticate_client_token(presented_hash text)
returns table (client_id uuid, owner_id uuid, token_id uuid, project_ids uuid[])
language sql
security invoker
set search_path = ''
as $$
  update public.client_tokens as token
  set last_used_at = pg_catalog.clock_timestamp()
  where token.token_hash = presented_hash
    and token.revoked_at is null
    and token.expires_at > pg_catalog.clock_timestamp()
  returning token.client_id, token.owner_id, token.id, token.project_ids;
$$;

-- The projects that whoever has this token administers: those where the owner turned on write access for its bot, and
-- that the token reaches.
create function public.administered_projects(p_token_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(distinct g.project_id), '{}')
  from public.client_tokens t
  join public.repository_write_grants g on g.client_id = t.client_id
  where t.id = p_token_id
    and t.revoked_at is null
    and t.expires_at > pg_catalog.clock_timestamp()
    and g.revoked_at is null
    and (g.expires_at is null or g.expires_at > pg_catalog.clock_timestamp())
    and (t.project_ids is null or g.project_id = any(t.project_ids));
$$;

-- What the audit log says about a token with a name.
create function private.token_note(p_name text, p_project_ids uuid[])
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.format('Token "%s" for %s', p_name, pg_catalog.string_agg(name, ', ' order by name))
  from public.projects where id = any(p_project_ids);
$$;

-- p_token_id is the token that asks.
create function public.issue_bot_token(
  p_token_id uuid, p_bot text, p_name text, p_project_ids uuid[], p_write boolean, p_hash text, p_hint text
)
returns table (bot_id uuid, expiry timestamptz, replaced boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  administered uuid[] := public.administered_projects(p_token_id);
  caller public.clients;
  bot public.clients;
  person text;
  project public.projects;
  own_grant public.repository_write_grants;
  new_grant uuid;
begin
  if not p_project_ids <@ administered then
    raise exception 'not_project_admin';
  end if;
  select c.* into strict caller
  from public.client_tokens t join public.clients c on c.id = t.client_id where t.id = p_token_id;
  select lower(email) into strict person from auth.users where id = caller.owner_id;

  insert into public.clients (owner_id, name, is_test) values (caller.owner_id, p_bot, caller.is_test)
  on conflict (owner_id, name) do nothing;
  select * into strict bot from public.clients where owner_id = caller.owner_id and name = p_bot for update;

  if exists (
    select 1 from public.client_tokens t
    where t.client_id = bot.id and t.name = p_name and t.revoked_at is null and not t.project_ids <@ administered
  ) then
    raise exception 'not_project_admin';
  end if;
  update public.client_tokens t
  set revoked_at = pg_catalog.clock_timestamp()
  where t.client_id = bot.id and t.name = p_name and t.revoked_at is null;
  replaced := found;

  insert into public.client_tokens (client_id, owner_id, token_hash, hint, name, project_ids)
  values (bot.id, caller.owner_id, p_hash, p_hint, p_name, p_project_ids)
  returning expires_at into expiry;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, client_id, client_name, note)
  values
    ('token_issued', 'bot', caller.id::text, caller.name, person, bot.id, bot.name,
     private.token_note(p_name, p_project_ids));

  if p_write then
    for project in select * from public.projects where id = any(p_project_ids) order by id loop
      continue when public.active_write_grant(project.id, bot.id) is not null;
      -- What a bot passes on ends when its own ends.
      select * into strict own_grant from public.repository_write_grants
      where id = public.active_write_grant(project.id, caller.id);
      insert into public.repository_write_grants (owner_id, project_id, client_id, granted_by, expires_at)
      values (caller.owner_id, project.id, bot.id, caller.name, own_grant.expires_at)
      returning id into new_grant;
      insert into public.audit_log
        (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
         client_id, client_name, repository)
      values
        ('write_granted', 'bot', caller.id::text, caller.name, person, new_grant, project.id, project.name,
         bot.id, bot.name, project.repository);
    end loop;
  end if;

  bot_id := bot.id;
  return next;
end;
$$;

-- Says whether it was still there to revoke.
create function public.revoke_bot_token(p_token_id uuid, p_bot text, p_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  administered uuid[] := public.administered_projects(p_token_id);
  caller public.clients;
  target public.client_tokens;
  person text;
begin
  if administered = '{}' then
    raise exception 'not_project_admin';
  end if;
  select c.* into strict caller
  from public.client_tokens t join public.clients c on c.id = t.client_id where t.id = p_token_id;

  select t.* into target
  from public.client_tokens t join public.clients c on c.id = t.client_id
  where c.owner_id = caller.owner_id and c.name = p_bot and t.name = p_name
  order by t.revoked_at is not null, t.created_at desc
  limit 1
  for update of t;
  if not found then
    raise exception 'not_found';
  end if;
  if not target.project_ids <@ administered then
    raise exception 'not_project_admin';
  end if;
  if target.revoked_at is not null then
    return false;
  end if;

  update public.client_tokens set revoked_at = pg_catalog.clock_timestamp() where id = target.id;
  select lower(email) into strict person from auth.users where id = caller.owner_id;
  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, client_id, client_name, note)
  values
    ('token_revoked', 'bot', caller.id::text, caller.name, person, target.client_id, p_bot,
     private.token_note(target.name, target.project_ids));
  return true;
end;
$$;

-- The same for the owner, in Settings.
create function public.revoke_named_token(target_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  target public.client_tokens;
begin
  if caller is null or caller_email is null or not private.signed_in() then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where id = target_token and owner_id = caller and name is not null and revoked_at is null
  returning * into target;
  if not found then
    return false;
  end if;

  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name, note)
  select 'token_revoked', 'owner', caller_email, caller_email, c.id, c.name,
    private.token_note(target.name, target.project_ids)
  from public.clients c where c.id = target.client_id;
  return true;
end;
$$;

revoke all on function
  public.authenticate_client_token(text),
  public.administered_projects(uuid),
  private.token_note(text, uuid[]),
  public.issue_bot_token(uuid, text, text, uuid[], boolean, text, text),
  public.revoke_bot_token(uuid, text, text),
  public.revoke_named_token(uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.authenticate_client_token(text),
  public.administered_projects(uuid),
  public.issue_bot_token(uuid, text, text, uuid[], boolean, text, text),
  public.revoke_bot_token(uuid, text, text)
to service_role;
grant execute on function public.revoke_named_token(uuid) to authenticated;
