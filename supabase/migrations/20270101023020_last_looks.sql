-- AWS can have a machine that the database does not know: it gets its row after AWS started it, and a thread can be canceled, or the
-- backend can fail, in between. So whoever is about to start one leaves a mark first, and for 5 minutes after that mark, and
-- after the last thing that AWS had to look after, anvil still looks at what AWS really has.
alter table private.waking add column worked_at timestamptz;

create function private.mark_work()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.waking set worked_at = pg_catalog.clock_timestamp();
  return null;
end;
$$;
revoke all on function private.mark_work() from public, anon, authenticated, service_role;

-- claim_thread reserves a turn right before its machine is asked for.
create trigger mark_work after insert or update of reserved_until on public.thread_runs
for each row when (new.reserved_until is not null) execute function private.mark_work();

create or replace function private.wake_if_due()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  backend private.waking;
begin
  if private.aws_is_due() then
    update private.waking set worked_at = pg_catalog.clock_timestamp();
  end if;
  select * into backend from private.waking;
  if backend.url is not null and (backend.worked_at > pg_catalog.clock_timestamp() - interval '5 minutes' or private.work_is_due()) then
    perform net.http_post(url => backend.url, body => '{}'::jsonb, timeout_milliseconds => 10000,
      headers => pg_catalog.jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || backend.key));
  end if;
end;
$$;
