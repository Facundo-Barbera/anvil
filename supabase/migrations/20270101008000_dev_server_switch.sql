-- Whether dev servers can run on Fargate, for everybody. Off, nothing for it is started in AWS.
create table public.dev_server_switch (
  only_row boolean primary key default true check (only_row),
  is_on boolean not null default false,
  changed_by uuid references auth.users (id),
  changed_at timestamptz
);
insert into public.dev_server_switch default values;

alter table public.dev_server_switch enable row level security;
revoke all on table public.dev_server_switch from public, anon, authenticated, service_role;
grant select on table public.dev_server_switch to service_role;

-- Says whether this person may do it, which only an admin can.
create function public.switch_dev_servers(p_person uuid, p_on boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.dev_server_switch set is_on = p_on, changed_by = p_person, changed_at = pg_catalog.clock_timestamp()
  where exists (select 1 from public.people where user_id = p_person and is_admin);
  return found;
end;
$$;

revoke all on function public.switch_dev_servers(uuid, boolean) from public, anon, authenticated;
grant execute on function public.switch_dev_servers(uuid, boolean) to service_role;
