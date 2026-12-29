create table public.sign_in_attempts (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('send', 'verify')),
  created_at timestamptz not null default clock_timestamp()
);

create index sign_in_attempts_kind_created_at on public.sign_in_attempts (kind, created_at);

alter table public.sign_in_attempts enable row level security;

revoke all on table public.sign_in_attempts from public, anon, authenticated;
grant select, insert, delete on table public.sign_in_attempts to service_role;

create function public.claim_sign_in_attempt(attempt_kind text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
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

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sign_in_attempts:' || attempt_kind));

  delete from public.sign_in_attempts
  where kind = attempt_kind
    and created_at < pg_catalog.clock_timestamp() - attempt_window;

  if (select count(*) from public.sign_in_attempts where kind = attempt_kind) >= max_attempts then
    return false;
  end if;

  insert into public.sign_in_attempts (kind) values (attempt_kind);
  return true;
end;
$$;

revoke all on function public.claim_sign_in_attempt(text) from public, anon, authenticated;
grant execute on function public.claim_sign_in_attempt(text) to service_role;
