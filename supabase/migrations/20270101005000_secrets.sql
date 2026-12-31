-- The secrets that commands of a person's threads get as environment variables. The values are in Parameter Store of AWS,
-- never here.
create table public.secrets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id),
  -- Null for all projects of the person. One of a project wins over it.
  project_id uuid references public.projects (id),
  name text not null check (name ~ '^[A-Za-z_][A-Za-z0-9_]*$' and char_length(name) <= 100),
  -- Its value is part of normal text, so anvil cannot hide it.
  too_short boolean not null,
  created_at timestamptz not null default now(),
  -- When its value was stored.
  updated_at timestamptz not null default now(),
  unique nulls not distinct (owner_id, project_id, name)
);

alter table public.secrets enable row level security;
revoke all on table public.secrets from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.secrets to service_role;

-- The names that the workflow file of a project asks for in its latest thread, and nobody stored.
create function public.missing_secrets(p_owner uuid)
returns table (project_id uuid, project text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, asked.name
  from public.projects p
  cross join lateral (
    select t.workflow from public.threads t
    where t.project_id = p.id and t.workflow is not null
    order by t.created_at desc
    limit 1
  ) latest
  cross join lateral pg_catalog.jsonb_array_elements_text(
    case when pg_catalog.jsonb_typeof(latest.workflow -> 'secrets') = 'array' then latest.workflow -> 'secrets' else '[]' end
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
