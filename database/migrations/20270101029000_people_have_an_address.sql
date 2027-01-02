-- The address of a person was only in the schema of the sign-in service, which does not move to AWS. It is empty only for who
-- signed in for the first time while this was released.
alter table public.people add column email text;
update public.people p set email = lower(u.email) from auth.users u where u.id = p.user_id;
create unique index people_email on public.people (email);
grant insert (email), update (email) on table public.people to service_role;

-- The threads settled in a job of pg_cron. Now it happens when AWS asks, which is each minute too.
create or replace function public.is_anything_due()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.settle_by_rules();
  if private.aws_is_due() then
    update private.waking set worked_at = pg_catalog.clock_timestamp() where is_one;
  end if;
  return private.work_is_due()
    or exists (select 1 from private.waking where worked_at > pg_catalog.clock_timestamp() - interval '5 minutes');
end;
$$;
select cron.unschedule('anvil-settle');
