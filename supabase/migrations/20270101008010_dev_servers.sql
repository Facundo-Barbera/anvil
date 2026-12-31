-- The dev server of a project on Fargate, as it is now. A project belongs to one person, and has one address and one server.
create table public.dev_servers (
  project_id uuid primary key references public.projects (id),
  owner_id uuid not null references auth.users (id),
  branch text not null,
  -- Counts the starts. What an earlier one still says is not listened to.
  run integer not null default 1,
  -- building waits for the container it runs in.
  state text not null default 'starting' check (state in ('building', 'starting', 'running', 'stopped', 'failed')),
  -- Why it failed.
  log text,
  container text,
  address text,
  address_ready boolean not null default false,
  updated_at timestamptz not null default clock_timestamp()
);

-- Each start, which counts as cost of its person from the moment AWS charges for it.
create table public.dev_server_runs (
  project_id uuid not null references public.projects (id),
  run integer not null,
  owner_id uuid not null references auth.users (id),
  cpu integer not null check (cpu > 0),
  started_at timestamptz,
  ended_at timestamptz,
  primary key (project_id, run)
);

-- Each machine that made a container, as cost of the person who waited for it first.
create table public.dev_server_builds (
  container text not null,
  started_at timestamptz not null,
  owner_id uuid not null references auth.users (id),
  ended_at timestamptz not null default clock_timestamp(),
  primary key (container, started_at)
);

alter table public.dev_servers enable row level security;
alter table public.dev_server_runs enable row level security;
alter table public.dev_server_builds enable row level security;
revoke all on table public.dev_servers, public.dev_server_runs, public.dev_server_builds from public, anon, authenticated, service_role;
grant select, update (state, log, container, address, address_ready, updated_at) on table public.dev_servers to service_role;

-- Begins a start and gives its number. Two at the same time cannot both begin.
create function public.begin_dev_server(p_owner uuid, p_project uuid, p_branch text, p_cpu integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  started integer;
begin
  -- Whoever turns it off waits for this, and then stops this one too.
  perform 1 from public.dev_server_switch where is_on for share;
  if not found then
    raise exception 'dev_servers_off';
  end if;
  insert into public.dev_servers as s (project_id, owner_id, branch)
  select id, owner_id, p_branch from public.projects where id = p_project and owner_id = p_owner and repository is not null
  on conflict (project_id) do update set
    branch = excluded.branch, run = s.run + 1, state = 'starting', log = null, updated_at = pg_catalog.clock_timestamp()
  where s.state in ('stopped', 'failed')
  returning run into started;
  if started is null then
    raise exception 'dev_server_not_startable';
  end if;
  -- One whose end nobody told ended before this one.
  update public.dev_server_runs set ended_at = pg_catalog.clock_timestamp()
  where project_id = p_project and started_at is not null and ended_at is null;
  insert into public.dev_server_runs (project_id, run, owner_id, cpu) values (p_project, started, p_owner, p_cpu);
  return started;
end;
$$;

-- What AWS shows of them. One that went off without a word failed.
create function public.record_dev_servers(p_servers jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.dev_server_runs r set started_at = o.started_at, ended_at = o.stopped_at
  from pg_catalog.jsonb_to_recordset(p_servers) as o (project uuid, run integer, started_at timestamptz, stopped_at timestamptz)
  where r.project_id = o.project and r.run = o.run;

  update public.dev_servers s set
    address = coalesce(o.address, s.address),
    address_ready = coalesce(o.address_ready, s.address_ready),
    state = case when o."on" or s.state not in ('starting', 'running') then s.state else 'failed' end,
    log = case when o."on" or s.state not in ('starting', 'running') then s.log else coalesce(o.reason, 'AWS stopped it and did not say why.') end,
    updated_at = case when o."on" or s.state not in ('starting', 'running') then s.updated_at else pg_catalog.clock_timestamp() end
  from pg_catalog.jsonb_to_recordset(p_servers)
    as o (project uuid, run integer, "on" boolean, reason text, address text, address_ready boolean)
  where s.project_id = o.project and s.run = o.run;
end;
$$;

-- A container is ready or could not be made. Gives the servers that waited for it and can start now.
create function public.record_dev_container(p_built jsonb)
returns table (project_id uuid, run integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.dev_server_builds (container, started_at, owner_id)
  select s.container, (p_built ->> 'started_at')::timestamptz, s.owner_id
  from public.dev_servers s where s.container = p_built ->> 'container'
  order by s.updated_at limit 1
  on conflict do nothing;

  if (p_built ->> 'ok')::boolean then
    return query
      select s.project_id, s.run from public.dev_servers s where s.container = p_built ->> 'container' and s.state = 'building';
  else
    update public.dev_servers s set state = 'failed', log = p_built ->> 'log', updated_at = pg_catalog.clock_timestamp()
    where s.container = p_built ->> 'container' and s.state = 'building';
  end if;
end;
$$;

-- The containers among these that nobody needs: Fargate is off, or no server used them for a week.
create function public.unused_dev_containers(p_containers text[])
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select c from pg_catalog.unnest(p_containers) c
  where not exists (select 1 from public.dev_server_switch where is_on)
    or not exists (
      select 1 from public.dev_servers s
      where s.container = c
        and (s.state in ('building', 'starting', 'running') or s.updated_at > pg_catalog.clock_timestamp() - interval '7 days')
    );
$$;

-- For the settings of a person: the projects whose file asked for Fargate in their latest thread, and what has a server.
create function public.dev_servers_of(p_owner uuid)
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
    where t.project_id = p.id and t.environment is not null
    order by t.created_at desc limit 1
  ) latest on true
  where p.owner_id = p_owner and p.repository is not null and (latest.place = 'fargate' or s.project_id is not null)
  order by p.name;
$$;

-- What dev servers and the making of their containers took in a month.
create function public.dev_server_hours(p_owner uuid, p_tests boolean, p_from timestamptz, p_to timestamptz)
returns table (starts bigint, hours double precision, cpu_hours double precision, builds bigint, build_hours double precision)
language sql
stable
security definer
set search_path = ''
as $$
  with payers as (
    select p_owner as id
    union
    select user_id from public.people where p_tests and is_test
  ), ran as (
    select r.cpu, extract(epoch from least(coalesce(r.ended_at, pg_catalog.clock_timestamp()), p_to) - greatest(r.started_at, p_from)) / 3600 as hours
    from public.dev_server_runs r join payers on payers.id = r.owner_id
    where r.started_at < p_to and coalesce(r.ended_at, pg_catalog.clock_timestamp()) > p_from
  ), built as (
    select extract(epoch from least(b.ended_at, p_to) - greatest(b.started_at, p_from)) / 3600 as hours
    from public.dev_server_builds b join payers on payers.id = b.owner_id
    where b.started_at < p_to and b.ended_at > p_from
  )
  select (select count(*) from ran), (select coalesce(sum(hours), 0) from ran)::double precision,
    (select coalesce(sum(hours * cpu), 0) from ran)::double precision,
    (select count(*) from built), (select coalesce(sum(hours), 0) from built)::double precision;
$$;

revoke all on function
  public.begin_dev_server(uuid, uuid, text, integer),
  public.record_dev_servers(jsonb),
  public.record_dev_container(jsonb),
  public.unused_dev_containers(text[]),
  public.dev_servers_of(uuid),
  public.dev_server_hours(uuid, boolean, timestamptz, timestamptz)
from public, anon, authenticated;
grant execute on function
  public.begin_dev_server(uuid, uuid, text, integer),
  public.record_dev_servers(jsonb),
  public.record_dev_container(jsonb),
  public.unused_dev_containers(text[]),
  public.dev_servers_of(uuid),
  public.dev_server_hours(uuid, boolean, timestamptz, timestamptz)
to service_role;
