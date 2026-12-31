-- The names that .anvil/environment.yml of a project asks for, as its latest thread that read the file saw them, and
-- nobody stored. A thread without a repository or without access did not read it.
create or replace function public.missing_secrets(p_owner uuid)
returns table (project_id uuid, project text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, asked.name
  from public.projects p
  cross join lateral (
    select t.environment from public.threads t
    where t.project_id = p.id and t.environment is not null and t.repository is not null and t.access <> 'none'
    order by t.created_at desc
    limit 1
  ) latest
  cross join lateral pg_catalog.jsonb_array_elements_text(
    case when pg_catalog.jsonb_typeof(latest.environment -> 'secrets') = 'array' then latest.environment -> 'secrets' else '[]' end
  ) as asked (name)
  where p.owner_id = p_owner
    and not exists (
      select 1 from public.secrets s
      where s.owner_id = p_owner and s.name = asked.name and (s.project_id is null or s.project_id = p.id)
    )
  order by p.name, asked.name;
$$;
revoke all on function public.missing_secrets(uuid) from public, anon, authenticated;
grant execute on function public.missing_secrets(uuid) to service_role;
