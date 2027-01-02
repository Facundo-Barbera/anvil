-- The code by email is for everybody in people, and nobody uses up the attempts of another person.
alter table public.sign_in_attempts add column person_id uuid references public.people (user_id) on delete cascade;

drop function public.claim_sign_in_attempt(text);
-- False for an address that nobody has here, and the caller answers the same to it. The earlier web sends no address: it
-- compared it by itself with the only one there was.
create function public.claim_sign_in_attempt(attempt_kind text, p_email text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  person uuid;
  max_attempts integer;
  attempt_window interval;
begin
  case attempt_kind
    when 'send' then
      max_attempts := 3;
      attempt_window := interval '1 hour';
    when 'verify' then
      max_attempts := 5;
      attempt_window := interval '15 minutes';
    else
      raise exception 'unknown attempt kind';
  end case;

  if p_email is not null then
    select p.user_id into person
    from public.people p join auth.users u on u.id = p.user_id
    where lower(u.email) = lower(p_email) and not p.is_test;
    if not found then
      return false;
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sign_in_attempts:' || attempt_kind));

  delete from public.sign_in_attempts
  where kind = attempt_kind
    and created_at < pg_catalog.clock_timestamp() - attempt_window;

  if (select count(*) from public.sign_in_attempts where kind = attempt_kind and person_id is not distinct from person) >= max_attempts then
    return false;
  end if;

  insert into public.sign_in_attempts (kind, person_id) values (attempt_kind, person);
  return true;
end;
$$;
revoke all on function public.claim_sign_in_attempt(text, text) from public, anon, authenticated, service_role;
grant execute on function public.claim_sign_in_attempt(text, text) to service_role;
