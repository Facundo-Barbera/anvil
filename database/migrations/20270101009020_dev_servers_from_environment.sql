-- For the settings of a person: the projects whose file asked for Fargate in the latest thread that read it, and what has
-- a server. A thread without a repository or without access did not read it, and stored an empty environment.
create or replace function public.dev_servers_of(p_owner uuid)
returns table (
  project_id uuid, project text, repository text, wanted boolean, branch text, state text, log text, address text, address_ready boolean,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.repository, coalesce(latest.place = 'fargate', false), s.branch, s.state, s.log, s.address,
    coalesce(s.address_ready, false), s.updated_at
  from public.projects p
  left join public.dev_servers s on s.project_id = p.id
  left join lateral (
    select t.environment #>> '{dev,on}' as place from public.threads t
    where t.project_id = p.id and t.environment is not null and t.repository is not null and t.access <> 'none'
    order by t.created_at desc limit 1
  ) latest on true
  where p.owner_id = p_owner and p.repository is not null and (latest.place = 'fargate' or s.project_id is not null)
  order by p.name;
$$;
revoke all on function public.dev_servers_of(uuid) from public, anon, authenticated;
grant execute on function public.dev_servers_of(uuid) to service_role;
