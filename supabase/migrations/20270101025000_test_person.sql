-- Who a test address belongs to, and null for the address of anybody else. The ticket with which the threads of anvil read
-- its MCP as the test person asks it.
create function public.test_person(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.user_id from public.people p join auth.users u on u.id = p.user_id where p.is_test and lower(u.email) = lower(p_email);
$$;
revoke all on function public.test_person(text) from public, anon, authenticated, service_role;
grant execute on function public.test_person(text) to service_role;
