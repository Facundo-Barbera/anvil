-- What .anvil/environment.yml of each repository says now, by the hash of what its image is made from. People with the
-- same repository share it, because it only says what the default branch says.
create table public.environments (
  repository text primary key check (repository = lower(repository)),
  key text not null check (key ~ '^[0-9a-f]{64}$'),
  read_at timestamptz not null default clock_timestamp()
);

-- Each machine that built an image, which counts as cost of the person whose thread caused it.
create table public.environment_builds (
  id text primary key check (id ~ '^i-[0-9a-f]+$'),
  repository text not null,
  key text not null,
  -- Null when only the machines function told of it.
  thread_id text references public.threads (id),
  state text not null check (state in ('building', 'ready', 'failed')),
  log text,
  started_at timestamptz not null,
  ended_at timestamptz,
  check ((state = 'building') = (ended_at is null))
);
create index environment_builds_repository on public.environment_builds (repository, started_at desc);
create index environment_builds_thread on public.environment_builds (thread_id);

alter table public.environments enable row level security;
alter table public.environment_builds enable row level security;
revoke all on table public.environments, public.environment_builds from public, anon, authenticated, service_role;
grant select on table public.environments, public.environment_builds to service_role;

-- A build that ended does not begin again, whichever of the two messages comes first.
create function public.record_environment_build(p_build jsonb, p_thread_id text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.environment_builds as b (id, repository, key, thread_id, state, log, started_at, ended_at)
  select p_build ->> 'id', p_build ->> 'repository', p_build ->> 'key', p_thread_id, p_build ->> 'state', p_build ->> 'log',
    (p_build ->> 'started_at')::timestamptz, case when p_build ->> 'state' <> 'building' then pg_catalog.clock_timestamp() end
  on conflict (id) do update set
    thread_id = coalesce(b.thread_id, excluded.thread_id),
    state = case when b.ended_at is null then excluded.state else b.state end,
    log = case when b.ended_at is null then excluded.log else b.log end,
    ended_at = coalesce(b.ended_at, excluded.ended_at);
$$;

-- For the settings of a person: the environment of each of their repositories, and how its last image went.
create function public.environments_of(p_owner uuid)
returns table (repository text, read_at timestamptz, state text, log text, started_at timestamptz, ended_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select e.repository, e.read_at, b.state, b.log, b.started_at, b.ended_at
  from public.environments e
  left join lateral (
    select * from public.environment_builds built
    where built.repository = e.repository and built.key = e.key
    order by built.started_at desc limit 1
  ) b on true
  where exists (select 1 from public.projects p where p.owner_id = p_owner and lower(p.repository) = e.repository);
$$;

-- The repositories among these whose image nobody needs: their file is gone, or nobody has them as a project.
create function public.unused_environments(p_repositories text[])
returns setof text
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.environments e
  where e.repository = any (p_repositories)
    and not exists (select 1 from public.projects p where lower(p.repository) = e.repository);
  return query
    select r from pg_catalog.unnest(p_repositories) r
    where not exists (select 1 from public.environments e where e.repository = r);
end;
$$;

-- What building images took in a month. A machine whose end nobody told counts for one hour, which is more than any lives.
create function public.environment_hours(p_owner uuid, p_tests boolean, p_from timestamptz, p_to timestamptz)
returns table (builds bigint, hours double precision)
language sql
stable
security definer
set search_path = ''
as $$
  with lasted as (
    select greatest(b.started_at, p_from) as began,
      least(coalesce(b.ended_at, pg_catalog.clock_timestamp()), b.started_at + interval '1 hour', p_to) as ended
    from public.environment_builds b join public.threads t on t.id = b.thread_id
    where t.owner_id = p_owner or p_tests and t.is_test
  )
  select count(*), coalesce(sum(extract(epoch from ended - began)), 0)::double precision / 3600 from lasted where ended > began;
$$;

revoke all on function
  public.record_environment_build(jsonb, text),
  public.environments_of(uuid),
  public.unused_environments(text[]),
  public.environment_hours(uuid, boolean, timestamptz, timestamptz)
from public, anon, authenticated;
grant execute on function
  public.record_environment_build(jsonb, text),
  public.environments_of(uuid),
  public.unused_environments(text[]),
  public.environment_hours(uuid, boolean, timestamptz, timestamptz)
to service_role;
