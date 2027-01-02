-- Threads belong to a person, so that the e2e user and the owner never see each other's.
alter table public.threads add column owner_id uuid references auth.users (id);

update public.threads t set owner_id = coalesce(
  (select owner_id from public.clients where id = t.client_id),
  (select owner_id from public.projects where id = t.project_id),
  (select id from auth.users where encode(sha256(convert_to(lower(email), 'UTF8')), 'hex')
    = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd')
);

alter table public.threads alter column owner_id set not null;
create index threads_owner_updated_at on public.threads (owner_id, updated_at desc);

drop function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb);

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
  p_owner_id uuid default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  new_title text := coalesce(p_title, left(split_part(btrim(p_prompt, E' \t\r\n'), E'\n', 1), 80));
  -- The last case is for the web version that runs until this release ends: it names no owner.
  new_owner uuid := coalesce(
    p_owner_id,
    (select owner_id from public.clients where id = p_client_id),
    (select owner_id from public.projects where id = p_project_id),
    (select id from auth.users
     where pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(lower(email), 'UTF8')), 'hex')
       = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd')
  );
begin
  insert into public.threads
    (owner_id, client_id, project_id, title, prompt, profile, access, ask_first, model, idempotency_key,
     repository, delivery)
  values
    (new_owner, p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
     p_idempotency_key, p_repository, p_delivery)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;

    if (created.owner_id, created.project_id, created.title, created.prompt, created.profile,
        created.access, created.ask_first, created.model, created.repository, created.delivery)
      is distinct from
       (new_owner, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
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

revoke all on function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid)
  to service_role;

create function private.is_e2e()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(lower(auth.jwt() ->> 'email') = 'e2e@anvil.bixku.dev', false);
$$;

create function private.used_within(used_method text, max_age interval)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end
    ) as entry
    where entry ->> 'method' = used_method
      and pg_catalog.to_timestamp((entry ->> 'timestamp')::double precision)
        > pg_catalog.clock_timestamp() - max_age
  );
$$;

-- A passkey or a bot token would outlive the e2e token, so the e2e user can use neither.
create or replace function private.passkey_within(max_age interval)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select not private.is_e2e() and private.used_within('passkey', max_age);
$$;

create function private.signed_in()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.passkey_within(interval '7 days')
    or (private.is_e2e() and private.used_within('otp', interval '1 day'));
$$;

revoke all on function private.is_e2e(), private.used_within(text, interval), private.signed_in() from public, anon;
grant execute on function private.is_e2e(), private.used_within(text, interval), private.signed_in()
  to authenticated, service_role;

alter policy projects_owner on public.projects
  using (owner_id = (select auth.uid()) and (select private.signed_in()))
  with check (
    owner_id = (select auth.uid()) and (select private.signed_in())
    and (repository = 'Facundo-Barbera/anvil' or not (select private.is_e2e()))
  );
alter policy clients_owner on public.clients
  using (owner_id = (select auth.uid()) and (select private.signed_in()))
  with check (owner_id = (select auth.uid()) and (select private.signed_in()));
alter policy client_tokens_owner on public.client_tokens
  using (owner_id = (select auth.uid()) and (select private.signed_in()));
alter policy plans_owner on public.plans
  using (owner_id = (select auth.uid()) and (select private.signed_in()));
alter policy repository_write_grants_owner on public.repository_write_grants
  using (owner_id = (select auth.uid()) and (select private.signed_in()));
