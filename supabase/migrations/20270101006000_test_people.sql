-- Everybody with a row in people can use anvil. What a person sees is what they own, so nobody is named here except the
-- two test people, whose accounts only the checks of anvil can open. The second one is there to see nothing of the first.
insert into auth.users
  (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
   confirmation_token, recovery_token, email_change, email_change_token_new)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', test.email, '', now(),
  '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
from (values ('e2e@anvil.bixku.dev'), ('e2e-2@anvil.bixku.dev')) as test (email)
where not exists (select 1 from auth.users where lower(email) = test.email);

insert into auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at, last_sign_in_at)
select gen_random_uuid(), u.id, 'email', u.id::text, jsonb_build_object('sub', u.id, 'email', u.email, 'email_verified', true), now(), now(), now()
from auth.users u
where lower(u.email) in ('e2e@anvil.bixku.dev', 'e2e-2@anvil.bixku.dev')
  and not exists (select 1 from auth.identities where user_id = u.id);

insert into public.people (user_id, is_test)
select id, true from auth.users where lower(email) in ('e2e@anvil.bixku.dev', 'e2e-2@anvil.bixku.dev')
on conflict do nothing;

-- Null for a session of somebody without a row.
create function private.person()
returns public.people
language sql
stable
security definer
set search_path = ''
as $$
  select p from public.people p where p.user_id = auth.uid();
$$;
revoke all on function private.person() from public, anon;
grant execute on function private.person() to authenticated, service_role;

create function public.me()
returns setof public.people
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.people where user_id = auth.uid();
$$;
revoke all on function public.me() from public, anon, authenticated, service_role;
grant execute on function public.me() to authenticated;

-- The policy of projects and the checks of rows ask this name.
create or replace function private.is_e2e()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((private.person()).is_test, false);
$$;

create or replace function private.passkey_within(max_age interval)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(not (private.person()).is_test, false) and private.used_within('passkey', max_age);
$$;

-- "oauth" is a sign-in with GitHub. It opens anvil, but is no passkey for what asks for a fresh one.
create or replace function private.signed_in()
returns boolean
language sql
stable
set search_path = ''
as $$
  select case (private.person()).is_test
    when true then private.used_within('otp', interval '1 day')
    when false then private.used_within('passkey', interval '7 days') or private.used_within('oauth', interval '7 days')
    else false
  end;
$$;
