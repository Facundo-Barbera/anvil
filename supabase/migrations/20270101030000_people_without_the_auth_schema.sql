-- The functions of the database take whose data they are about, and read the address of a person from people. The server says who
-- it is, after it checked the session. What asked the schema auth goes in a later migration, when nothing calls it any more.

create or replace function private.person_with_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select user_id from public.people where email = lower(p_email);
$$;

create function private.email_of(p_person uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select email from public.people where user_id = p_person;
$$;
revoke all on function private.email_of(uuid) from public, anon, authenticated;

-- Whether a passkey was used that recently. A test person has none.
create function private.is_fresh(p_passkey_at timestamptz, p_within interval)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(p_passkey_at > pg_catalog.clock_timestamp() - p_within and p_passkey_at < pg_catalog.clock_timestamp() + interval '1 minute', false);
$$;
revoke all on function private.is_fresh(timestamptz, interval) from public, anon, authenticated;

create or replace function public.test_person(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select user_id from public.people where is_test and email = lower(p_email);
$$;

-- The same functions, with the address from people.
do $$
declare
  changed record;
  written text;
begin
  for changed in
    select p.oid, p.proname from pg_catalog.pg_proc p
    where p.oid in (
      'public.change_repository_rule(uuid, uuid, boolean, timestamptz)'::regprocedure,
      'public.claim_sign_in_attempt(text, text)'::regprocedure,
      'public.decide_plan(uuid, text, text, integer, text, text, text, jsonb, text, text, text, boolean, text, boolean)'::regprocedure,
      'public.issue_bot_token(uuid, text, text, uuid[], boolean, text, text)'::regprocedure,
      'public.revoke_bot_token(uuid, text, text)'::regprocedure,
      'public.start_repository_write(text, text, text)'::regprocedure,
      'private.audit_recipe(public.recipe_runs, text, uuid, text, uuid)'::regprocedure
    )
  loop
    written := pg_catalog.pg_get_functiondef(changed.oid);
    written := pg_catalog.replace(written, 'select coalesce(o.github_login, lower(u.email)) into strict person
  from public.people o join auth.users u on u.id = o.user_id where', 'select coalesce(o.github_login, o.email) into strict person
  from public.people o where');
    written := pg_catalog.replace(written, '(select lower(email) from auth.users where id = p_owner)', 'private.email_of(p_owner)');
    written := pg_catalog.replace(written, 'from public.people p join auth.users u on u.id = p.user_id
    where lower(u.email) = lower(p_email)', 'from public.people p
    where p.email = lower(p_email)');
    written := pg_catalog.replace(written, 'select lower(email) into strict person from auth.users where id =', 'select email into strict person from public.people where user_id =');
    written := pg_catalog.replace(written, 'join auth.users u on u.id = p_run.owner_id', 'join public.people u on u.user_id = p_run.owner_id');
    written := pg_catalog.replace(written, 'lower(u.email)', 'u.email');
    if written ~ 'auth\.' then
      raise exception '% still asks the schema auth', changed.proname;
    end if;
    execute written;
  end loop;
end;
$$;

create function public.issue_client_token(p_owner uuid, p_client uuid, p_hash text, p_hint text, p_passkey_at timestamptz)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  person text := private.email_of(p_owner);
  client public.clients;
  expiry timestamptz;
begin
  if person is null or not private.is_fresh(p_passkey_at, interval '5 minutes') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;
  select * into client from public.clients where id = p_client and owner_id = p_owner for update;
  if not found then
    raise exception 'client_not_found' using errcode = 'P0002';
  end if;

  update public.client_tokens set revoked_at = pg_catalog.clock_timestamp()
  where client_id = p_client and name is null and revoked_at is null;
  insert into public.client_tokens (client_id, owner_id, token_hash, hint) values (p_client, p_owner, p_hash, p_hint)
  returning expires_at into expiry;
  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name)
  values ('token_issued', 'owner', person, person, client.id, client.name);
  return expiry;
end;
$$;

create function public.revoke_client_token(p_owner uuid, p_client uuid, p_passkey_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  person text := private.email_of(p_owner);
  client public.clients;
begin
  if person is null or not private.is_fresh(p_passkey_at, interval '7 days') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;
  select * into client from public.clients where id = p_client and owner_id = p_owner for update;
  update public.client_tokens set revoked_at = pg_catalog.clock_timestamp()
  where client_id = p_client and owner_id = p_owner and name is null and revoked_at is null;
  if not found then
    return false;
  end if;
  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name)
  values ('token_revoked', 'owner', person, person, client.id, client.name);
  return true;
end;
$$;

create function public.revoke_named_token(p_owner uuid, p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  person text := private.email_of(p_owner);
  target public.client_tokens;
begin
  update public.client_tokens set revoked_at = pg_catalog.clock_timestamp()
  where id = p_token and owner_id = p_owner and name is not null and revoked_at is null
  returning * into target;
  if not found then
    return false;
  end if;
  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name, note)
  select 'token_revoked', 'owner', person, person, c.id, c.name, private.token_note(target.name, target.project_ids)
  from public.clients c where c.id = target.client_id;
  return true;
end;
$$;

create function public.grant_repository_write(p_owner uuid, p_project uuid, p_client uuid, p_expires_at timestamptz, p_passkey_at timestamptz)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  person text := private.email_of(p_owner);
  project public.projects;
  client public.clients;
  new_id uuid;
begin
  if person is null or not private.is_fresh(p_passkey_at, interval '5 minutes') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;
  if p_expires_at <= pg_catalog.clock_timestamp() then
    raise exception 'invalid_input';
  end if;
  select * into project from public.projects where id = p_project and owner_id = p_owner;
  if not found then
    raise exception 'not_found';
  end if;
  if project.repository is null then
    raise exception 'no_repository';
  end if;
  select * into client from public.clients where id = p_client and owner_id = p_owner for update;
  if not found then
    raise exception 'not_found';
  end if;
  if public.active_write_grant(p_project, p_client) is not null then
    raise exception 'already_granted';
  end if;

  insert into public.repository_write_grants (owner_id, project_id, client_id, granted_by, expires_at)
  values (p_owner, p_project, p_client, person, p_expires_at)
  returning id into new_id;
  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, write_grant_id, project_id, project_name, client_id, client_name, repository)
  values ('write_granted', 'owner', person, person, new_id, project.id, project.name, client.id, client.name, project.repository);
  return new_id;
end;
$$;

create function public.revoke_repository_write(p_owner uuid, p_grant uuid, p_passkey_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  person text := private.email_of(p_owner);
  target public.repository_write_grants;
begin
  if person is null or not private.is_fresh(p_passkey_at, interval '7 days') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;
  update public.repository_write_grants set revoked_at = pg_catalog.clock_timestamp(), revoked_by = person
  where id = p_grant and owner_id = p_owner and revoked_at is null
  returning * into target;
  if not found then
    return false;
  end if;
  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, write_grant_id, project_id, project_name, client_id, client_name, repository)
  select 'write_revoked', 'owner', person, person, target.id, p.id, p.name, c.id, c.name, p.repository
  from public.projects p, public.clients c where p.id = target.project_id and c.id = target.client_id;
  return true;
end;
$$;

revoke all on function public.issue_client_token(uuid, uuid, text, text, timestamptz), public.revoke_client_token(uuid, uuid, timestamptz),
  public.revoke_named_token(uuid, uuid), public.grant_repository_write(uuid, uuid, uuid, timestamptz, timestamptz),
  public.revoke_repository_write(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.issue_client_token(uuid, uuid, text, text, timestamptz), public.revoke_client_token(uuid, uuid, timestamptz),
  public.revoke_named_token(uuid, uuid), public.grant_repository_write(uuid, uuid, uuid, timestamptz, timestamptz),
  public.revoke_repository_write(uuid, uuid, timestamptz) to service_role;

-- What happened since a moment to the threads and flows of a person, for who is not looking.
create function public.news_of(p_owner uuid, p_tests boolean, p_after timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  since timestamptz := coalesce(p_after, pg_catalog.now()) - interval '1 minute';
  -- As long as the list of threads waits before it says that a machine is silent.
  silent interval := interval '2 minutes';
begin
  return pg_catalog.jsonb_build_object('at', pg_catalog.now(), 'news', (
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n) - 'moment' order by n.moment), '[]')
    from (
      -- A thread of a flow only speaks for itself when its plan waits. The flow tells the rest.
      select pg_catalog.concat_ws(' ', t.id, t.state_version) as key, t.id as thread, t.recipe_run_id as run, t.title,
        case when t.state = 'waiting' then 'plan' when public.went_wrong(t) then 'failed' else 'finished' end as kind,
        h.created_at as moment
      from public.threads t join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
      where t.owner_id = p_owner and t.updated_at > since and h.created_at > since
        and (public.place(t) = 'current' and public.unread(t)
          -- Whoever writes a version of a plan by hand knows that it waits.
          or public.place(t) in ('current', 'run', 'plan') and t.state = 'waiting' and h.actor_kind <> 'owner')
        -- A plan that its owner just gave to a flow. The flow has the news from then on.
        and not exists (select 1 from public.thread_history a
          where a.thread_id = t.id and a.state_version = t.state_version - 2 and a.detail ? 'handed_over')
      union all
      select pg_catalog.concat_ws(' ', t.id, t.state_version, 'silent'), t.id, null, t.title, 'silent', m.seen_at + silent
      from public.threads t
      cross join lateral (select pg_catalog.max(seen_at) as seen_at from public.machines where thread_id = t.id) m
      where t.owner_id = p_owner and t.state = 'running' and public.place(t) = 'current'
        and m.seen_at + silent > since and m.seen_at + silent <= pg_catalog.now()
      union all
      select pg_catalog.concat_ws(' ', r.id, r.state_version), null, r.id, coalesce(r.asked, r.recipe),
        case r.state when 'failed' then 'failed' else 'finished' end, r.updated_at
      from public.recipe_runs r
      where r.owner_id = p_owner and r.is_test = p_tests and r.state in ('done', 'failed') and r.updated_at > since
      union all
      -- Who started a flow answers what it asks, unless it asks its owner.
      select pg_catalog.concat_ws(' ', r.id, c.job, c.name), null, r.id, coalesce(r.asked, r.recipe), 'question', c.created_at
      from public.recipe_runs r join public.recipe_records c on c.run_id = r.id
      where r.owner_id = p_owner and r.is_test = p_tests and r.state in ('queued', 'running', 'waiting')
        and c.kind = 'wait' and c.state = 'pending' and c.options ? 'ask' and c.created_at > since
        and (c.options ->> 'for' = 'owner' or r.client_id is null)
    ) n));
end;
$$;
revoke all on function public.news_of(uuid, boolean, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.news_of(uuid, boolean, timestamptz) to service_role;
