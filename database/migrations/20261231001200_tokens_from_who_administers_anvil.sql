-- Whoever administers the project of anvil itself can issue a token for any bot, in projects that this bot can already
-- use. It gives no access that the owner did not: it creates no bot and turns on no write access.
alter table public.client_tokens
  -- The name of the bot that issued it. A second key to clients would make "the bot of a token" ambiguous for the API.
  add column issued_by text,
  -- Issued this way, and not by a bot that administers every project of the token.
  add column through_anvil boolean not null default false;

grant select (issued_by) on public.client_tokens to authenticated;

create function private.administers_anvil(p_token_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.projects
    where id = any(public.administered_projects(p_token_id)) and lower(repository) = 'facundo-barbera/anvil'
  );
$$;

-- The tokens with a name that whoever has this token can list, replace and revoke.
create function public.manageable_tokens(p_token_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  administered uuid[] := public.administered_projects(p_token_id);
  of_anvil boolean := private.administers_anvil(p_token_id);
  own public.client_tokens;
begin
  if administered = '{}' then
    raise exception 'not_project_admin';
  end if;
  select * into strict own from public.client_tokens where id = p_token_id;
  return (
    select coalesce(pg_catalog.array_agg(t.id), '{}')
    from public.client_tokens t
    where t.owner_id = own.owner_id
      and t.name is not null
      and (
        t.project_ids <@ administered
        or of_anvil and t.through_anvil and (own.project_ids is null or t.project_ids <@ own.project_ids)
      )
  );
end;
$$;

-- p_token_id is the token that asks.
create or replace function public.issue_bot_token(
  p_token_id uuid, p_bot text, p_name text, p_project_ids uuid[], p_write boolean, p_hash text, p_hint text
)
returns table (bot_id uuid, expiry timestamptz, replaced boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  through boolean := not p_project_ids <@ public.administered_projects(p_token_id);
  own public.client_tokens;
  caller public.clients;
  bot public.clients;
  person text;
  project public.projects;
  own_grant public.repository_write_grants;
  new_grant uuid;
begin
  if through and not private.administers_anvil(p_token_id) then
    raise exception 'not_project_admin';
  end if;
  select * into strict own from public.client_tokens where id = p_token_id;
  select * into strict caller from public.clients where id = own.client_id;
  select lower(email) into strict person from auth.users where id = caller.owner_id;

  if not through then
    insert into public.clients (owner_id, name, is_test) values (caller.owner_id, p_bot, caller.is_test)
    on conflict (owner_id, name) do nothing;
  end if;
  select * into bot from public.clients where owner_id = caller.owner_id and name = p_bot for update;
  if not found then
    raise exception 'not_project_admin';
  end if;

  -- Every project has to be one that the bot can write to, or at least read if no write access is asked for.
  if through and exists (
    select 1 from pg_catalog.unnest(p_project_ids) as wanted (id)
    where not exists (select 1 from public.projects p where p.id = wanted.id and p.owner_id = caller.owner_id)
      or own.project_ids is not null and not wanted.id = any(own.project_ids)
      or public.active_write_grant(wanted.id, bot.id) is null
        and (p_write or not exists (
          select 1 from public.client_tokens t
          where t.client_id = bot.id
            and t.revoked_at is null
            and t.expires_at > pg_catalog.clock_timestamp()
            and (t.project_ids is null or wanted.id = any(t.project_ids))
        ))
  ) then
    raise exception 'not_project_admin';
  end if;

  if exists (
    select 1 from public.client_tokens t
    where t.client_id = bot.id and t.name = p_name and t.revoked_at is null
      and not t.id = any(public.manageable_tokens(p_token_id))
  ) then
    raise exception 'not_project_admin';
  end if;
  update public.client_tokens t
  set revoked_at = pg_catalog.clock_timestamp()
  where t.client_id = bot.id and t.name = p_name and t.revoked_at is null;
  replaced := found;

  insert into public.client_tokens (client_id, owner_id, token_hash, hint, name, project_ids, issued_by, through_anvil)
  values (bot.id, caller.owner_id, p_hash, p_hint, p_name, p_project_ids, caller.name, through)
  returning expires_at into expiry;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, client_id, client_name, note)
  values
    ('token_issued', 'bot', caller.id::text, caller.name, person, bot.id, bot.name,
     private.token_note(p_name, p_project_ids));

  if p_write and not through then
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
create or replace function public.revoke_bot_token(p_token_id uuid, p_bot text, p_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  manageable uuid[] := public.manageable_tokens(p_token_id);
  caller public.clients;
  target public.client_tokens;
  person text;
begin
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
  if not target.id = any(manageable) then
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

revoke all on function private.administers_anvil(uuid), public.manageable_tokens(uuid)
from public, anon, authenticated, service_role;
grant execute on function public.manageable_tokens(uuid) to service_role;
