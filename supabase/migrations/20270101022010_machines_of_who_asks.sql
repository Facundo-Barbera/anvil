-- The open page of the machines asked the website every 15 seconds. It now asks here, with the session of its person.
create function public.machines_as_me(p_from timestamptz, p_to timestamptz, p_prices jsonb, p_view jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
begin
  if not private.signed_in() then
    raise insufficient_privilege using message = 'Sign in again';
  end if;
  return public.machines_of_month(me, p_from, p_to, p_prices, p_view) || pg_catalog.jsonb_build_object(
    'environments', (select pg_catalog.to_jsonb(e) from public.environment_hours(me, p_from, p_to) e),
    'servers', (select pg_catalog.to_jsonb(s) from public.dev_server_hours(me, p_from, p_to) s));
end;
$$;
revoke all on function public.machines_as_me(timestamptz, timestamptz, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.machines_as_me(timestamptz, timestamptz, jsonb, jsonb) to authenticated;
