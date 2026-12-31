-- Who uses anvil, next to their row in auth.users. Everybody except these first two gets a row at their first sign-in.
create table public.people (
  user_id uuid primary key references auth.users (id),
  -- The account on GitHub. Its number stays when the login changes hands.
  github_id bigint unique,
  github_login text,
  notice_email text,
  -- Only decides who sees the switch of Fargate.
  is_admin boolean not null default false,
  is_test boolean not null default false,
  -- GitHub accounts this person may use until the first sign-in with GitHub.
  legacy_accounts text[] not null default '{}',
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

alter table public.people enable row level security;
revoke all on table public.people from public, anon, authenticated, service_role;
-- Only a migration makes an admin or a test user.
grant select,
  insert (user_id, github_id, github_login, notice_email),
  update (github_id, github_login, notice_email, legacy_accounts, updated_at)
  on table public.people to service_role;

insert into public.people (user_id, github_id, github_login, notice_email, is_admin, legacy_accounts)
select id, 51800760, 'Facundo-Barbera', lower(email), true, array['Facundo-Barbera', 'focaltec', 'NuSkills-Inc', 'ozom-ai']
from auth.users
where encode(sha256(convert_to(lower(email), 'UTF8')), 'hex')
  = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd';

insert into public.people (user_id, is_test)
select id, true from auth.users where lower(email) = 'e2e@anvil.bixku.dev';
