-- The database called AWS with pg_net when something was due, which RDS does not have. Now AWS asks each minute, and the
-- database still decides: this does what wake_if_due did, and says it in place of calling.
create function public.is_anything_due()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.aws_is_due() then
    update private.waking set worked_at = pg_catalog.clock_timestamp() where is_one;
  end if;
  return private.work_is_due()
    or exists (select 1 from private.waking where worked_at > pg_catalog.clock_timestamp() - interval '5 minutes');
end;
$$;

-- A machine whose work could not be saved waits for the worker that a release brings.
create function public.mark_release()
returns void
language sql
security definer
set search_path = ''
as $$
  update private.waking set released_at = pg_catalog.clock_timestamp() where is_one;
$$;

revoke all on function public.is_anything_due(), public.mark_release() from public, anon, authenticated, service_role;
grant execute on function public.is_anything_due(), public.mark_release() to service_role;

select cron.unschedule('anvil-wake');
drop function private.wake_if_due();
drop function public.set_waking(text);
drop function public.is_waking_key(text);
alter table private.waking drop column url, drop column key;
