-- A refresh token of GitHub works once, so one request at a time renews the tokens of a person.
alter table public.people add column tokens_leased_until timestamptz;

create function public.lease_tokens(p_person uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.people set tokens_leased_until = pg_catalog.clock_timestamp() + interval '1 minute'
  where user_id = p_person and coalesce(tokens_leased_until, '-infinity') < pg_catalog.clock_timestamp();
  return found;
end;
$$;

create function public.release_tokens(p_person uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.people set tokens_leased_until = null where user_id = p_person;
$$;

revoke all on function public.lease_tokens(uuid), public.release_tokens(uuid) from public, anon, authenticated;
grant execute on function public.lease_tokens(uuid), public.release_tokens(uuid) to service_role;
