create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create function private.passkey_within(max_age interval)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  with claims as (
    select nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb -> 'amr' as amr
  )
  select exists (
    select 1
    from claims,
      pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(amr) = 'array' then amr else '[]'::jsonb end
      ) as entry
    where entry ->> 'method' = 'passkey'
      and pg_catalog.to_timestamp((entry ->> 'timestamp')::double precision)
        > pg_catalog.clock_timestamp() - max_age
  );
$$;

revoke all on function private.passkey_within(interval) from public, anon;
grant execute on function private.passkey_within(interval) to authenticated, service_role;

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id),
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  repository text check (repository ~ '^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$'),
  created_at timestamptz not null default clock_timestamp(),
  unique (owner_id, name)
);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  created_at timestamptz not null default clock_timestamp(),
  unique (owner_id, name),
  unique (id, owner_id)
);

create table public.client_tokens (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null,
  owner_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (char_length(hint) = 4),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days',
  revoked_at timestamptz,
  last_used_at timestamptz,
  foreign key (client_id, owner_id) references public.clients (id, owner_id),
  check (expires_at <= created_at + interval '90 days')
);

create unique index client_tokens_one_active on public.client_tokens (client_id) where revoked_at is null;
create index client_tokens_client_created_at on public.client_tokens (client_id, created_at desc);

alter table public.projects enable row level security;
alter table public.clients enable row level security;
alter table public.client_tokens enable row level security;

create policy projects_owner on public.projects for all to authenticated
  using (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')))
  with check (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')));

create policy clients_owner on public.clients for all to authenticated
  using (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')))
  with check (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')));

create policy client_tokens_owner on public.client_tokens for select to authenticated
  using (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')));

revoke all on table public.projects, public.clients, public.client_tokens
  from public, anon, authenticated, service_role;
grant select, insert (name, repository) on public.projects to authenticated;
grant select, insert (name) on public.clients to authenticated;
grant select (id, client_id, owner_id, hint, created_at, expires_at, revoked_at, last_used_at)
  on public.client_tokens to authenticated;
grant select on public.projects, public.clients, public.client_tokens to service_role;
grant update (last_used_at) on public.client_tokens to service_role;

create function public.issue_client_token(target_client uuid, new_hash text, new_hint text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  expiry timestamptz;
begin
  if caller is null or not private.passkey_within(interval '5 minutes') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  perform 1 from public.clients where id = target_client and owner_id = caller for update;
  if not found then
    raise exception 'client_not_found' using errcode = 'P0002';
  end if;

  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where client_id = target_client and revoked_at is null;

  insert into public.client_tokens (client_id, owner_id, token_hash, hint)
  values (target_client, caller, new_hash, new_hint)
  returning expires_at into expiry;
  return expiry;
end;
$$;

create function public.revoke_client_token(target_client uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.passkey_within(interval '7 days') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  perform 1 from public.clients where id = target_client and owner_id = auth.uid() for update;
  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where client_id = target_client and owner_id = auth.uid() and revoked_at is null;
  return found;
end;
$$;

create function public.authenticate_client_token(presented_hash text)
returns table (client_id uuid, owner_id uuid)
language sql
security invoker
set search_path = ''
as $$
  update public.client_tokens as token
  set last_used_at = pg_catalog.clock_timestamp()
  where token.token_hash = presented_hash
    and token.revoked_at is null
    and token.expires_at > pg_catalog.clock_timestamp()
  returning token.client_id, token.owner_id;
$$;

revoke all on function public.issue_client_token(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.revoke_client_token(uuid) from public, anon, authenticated, service_role;
revoke all on function public.authenticate_client_token(text) from public, anon, authenticated, service_role;
grant execute on function public.issue_client_token(uuid, text, text) to authenticated;
grant execute on function public.revoke_client_token(uuid) to authenticated;
grant execute on function public.authenticate_client_token(text) to service_role;
