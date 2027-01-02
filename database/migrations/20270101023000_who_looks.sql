-- When each person last had a page of anvil open and in sight. GitHub is asked about what only they see while they look, and not
-- while nobody does.
alter table public.people add column looked_at timestamptz;

create function private.looks(p_person uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.people where user_id = p_person and looked_at > pg_catalog.clock_timestamp() - interval '2 minutes');
$$;
revoke all on function private.looks(uuid) from public, anon, authenticated, service_role;

create or replace function public.look_as_me(
  p_marks boolean default false, p_rehearsals boolean default false, p_thread_id text default null, p_turn integer default null,
  p_from integer default 0, p_seen text default null, p_run_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.signed_in() then
    raise insufficient_privilege using message = 'Sign in again';
  end if;
  update public.people set looked_at = pg_catalog.clock_timestamp()
  where user_id = (select auth.uid()) and (looked_at is null or looked_at < pg_catalog.clock_timestamp() - interval '1 minute');
  return public.look((select auth.uid()), p_marks, private.is_e2e(), p_rehearsals, p_thread_id, p_turn, p_from, p_seen, p_run_id);
end;
$$;
