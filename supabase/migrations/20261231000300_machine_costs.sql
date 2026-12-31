-- The page of the machines adds a month up here, with the machines that are gone, and gets one page of them. Before,
-- the website read every machine of the month, and PostgREST gives 1000 rows at most. The prices come from the website,
-- which has them from packages/protocol.

-- The hours that a machine was on and that its disk existed, between two moments. The database keeps the time of the
-- earlier runs as one sum, and here it follows the creation at once. So no hour is counted in two months.
create function public.machine_hours(machine public.machines, p_from timestamptz, p_to timestamptz)
returns table (on_hours double precision, disk_hours double precision)
language sql
stable
set search_path = ''
as $$
  with run as (
    select machine.state in ('starting', 'running') as is_on,
      greatest(0, extract(epoch from machine.stopped_at - machine.started_at)) as lasted
  ), split as (
    select case when is_on then p_to else machine.started_at + least(lasted, machine.ran_seconds) * interval '1 second' end as ended,
      case when is_on then machine.ran_seconds else greatest(0, machine.ran_seconds - lasted) end as earlier
    from run
  )
  select (
      greatest(0, extract(epoch from least(ended, p_to) - greatest(machine.started_at, p_from)))
      + greatest(0, extract(epoch from
          least(machine.created_at + earlier * interval '1 second', p_to) - greatest(machine.created_at, p_from)))
    )::double precision / 3600,
    greatest(0, extract(epoch from least(machine.destroyed_at, p_to) - greatest(machine.created_at, p_from)))::double precision / 3600
  from split;
$$;

-- PostgREST offers this as the column hours of a machine: all of its life until now.
create function public.hours(machine public.machines)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('on', h.on_hours, 'disk', h.disk_hours)
  from public.machine_hours(machine, machine.created_at, pg_catalog.clock_timestamp()) h;
$$;

create index machines_destroyed on public.machines (destroyed_at) where state = 'destroyed';

-- What AWS says that a month cost, read once a day by the machines function. A read that failed only leaves its error.
create table public.aws_bills (
  month date primary key,
  read_at timestamptz,
  -- Each has a list of {service, usage_type, usd, quantity}: the whole account, and what has the tag of anvil.
  account jsonb not null default '[]' check (jsonb_typeof(account) = 'array'),
  anvil jsonb not null default '[]' check (jsonb_typeof(anvil) = 'array'),
  error text
);
alter table public.aws_bills enable row level security;
revoke all on table public.aws_bills from public, anon, authenticated, service_role;
grant select, insert, update on table public.aws_bills to service_role;

-- One page of the machines of a month and what the month cost. p_view has by, states, search, sort, down, page and size.
-- With p_tests it also has the machines of the test account, which has threads of its own. They are never mixed with
-- the real use: mine is what the person and their bots did, checks is what the test bots did in the same account, and
-- e2e is the test account.
create function public.machines_of_month(
  p_owner uuid, p_tests boolean, p_from timestamptz, p_to timestamptz, p_prices jsonb, p_view jsonb
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with span as (
    select least(p_to, pg_catalog.clock_timestamp()) as until,
      extract(epoch from p_to - p_from)::double precision / 3600 as month_hours
  ), used as materialized (
    select m.id, m.thread_id, m.runs_on, m.state, m.started_at, m.stopped_at, t.title,
      t.owner_id = p_owner as own,
      case when t.owner_id <> p_owner then 'e2e' when p_tests and (t.is_test or t.is_rehearsal) then 'checks' else 'mine' end as grp,
      case when c.id is not null then c.id::text when t.owner_id <> p_owner then 'e2e' when t.client_id is null then 'you' else 'unknown' end as asker,
      case when t.client_id is not null then coalesce(c.name, 'an unknown bot') when t.owner_id <> p_owner then 'the test account' else 'you' end as asked_by,
      (m.vitals #>> '{memory,freeMb}')::double precision as memory,
      (m.vitals #>> '{disk,freeMb}')::double precision as disk,
      (m.vitals ->> 'load')::double precision as load,
      h.on_hours, h.disk_hours,
      h.on_hours * coalesce(m.hourly_usd::double precision - (p_prices ->> 'address')::double precision,
        (p_prices #>> array['types', m.runs_on, 'hour'])::double precision, 0) as time_usd,
      h.on_hours * (p_prices ->> 'address')::double precision as address_usd,
      h.disk_hours / span.month_hours * coalesce((p_prices #>> array['types', m.runs_on, 'disk'])::double precision, 0)
        * (p_prices ->> 'disk')::double precision as disk_usd
    from public.machines m
    join public.threads t on t.id = m.thread_id
    left join public.clients c on c.id = t.client_id
    cross join span
    cross join lateral public.machine_hours(m, p_from, span.until) h
    where (m.state <> 'destroyed' or m.destroyed_at >= p_from)
      and m.created_at < p_to
      and (t.owner_id = p_owner or p_tests and t.is_test)
  ), shown as (
    select u.*, u.time_usd + u.address_usd + u.disk_usd as usd,
      case p_view ->> 'sort'
        when 'name' then lower(u.title) when 'by' then lower(u.asked_by) when 'type' then u.runs_on
      end as words,
      case p_view ->> 'sort'
        when 'state' then pg_catalog.array_position(array['running', 'starting', 'stopping', 'stopped', 'destroyed'], u.state)
        when 'memory' then u.memory
        when 'disk' then u.disk
        when 'load' then u.load
        when 'stopped' then extract(epoch from case when u.state not in ('starting', 'running') then u.stopped_at end)
        when 'hours' then u.on_hours
        when 'cost' then u.time_usd + u.address_usd + u.disk_usd
        when 'started' then extract(epoch from u.started_at)
      end as figure
    from used u
    where (p_view ->> 'by' = 'all' or u.grp = p_view ->> 'by' or u.grp = 'mine' and u.asker = p_view ->> 'by')
      and (p_view -> 'states') ? u.state
      and pg_catalog.strpos(lower(pg_catalog.concat_ws(' ', u.title, u.id, u.thread_id, u.asked_by, u.runs_on)), lower(p_view ->> 'search')) > 0
  ), total as (
    select count(*) as machines, coalesce(sum(on_hours), 0) as on_hours, coalesce(sum(time_usd), 0) as time_usd,
      coalesce(sum(address_usd), 0) as address_usd, coalesce(sum(disk_usd), 0) as disk_usd
    from shown
  ), turned as (
    -- The last page that there is, when fewer are left than the one that was asked for.
    select least((p_view ->> 'page')::integer, greatest(0, (machines - 1) / (p_view ->> 'size')::integer))::integer as page from total
  ), listed as (
    select s.*, row_number() over () as place from (
      select * from shown
      order by
        case when not (p_view ->> 'down')::boolean then words end,
        case when (p_view ->> 'down')::boolean then words end desc nulls last,
        case when not (p_view ->> 'down')::boolean then figure end,
        case when (p_view ->> 'down')::boolean then figure end desc nulls last,
        started_at desc, id
      limit (p_view ->> 'size')::integer
      offset (select page from turned) * (p_view ->> 'size')::integer
    ) s
  )
  select pg_catalog.jsonb_build_object(
    'machines', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', l.id, 'thread_id', l.thread_id, 'title', l.title, 'own', l.own, 'asked_by', l.asked_by,
        'runs_on', l.runs_on, 'state', l.state, 'started_at', l.started_at, 'stopped_at', l.stopped_at,
        'thread_state', t.state, 'last_answer_at', m.seen_at, 'vitals', m.vitals, 'vitals_at', m.vitals_at,
        'on_hours', l.on_hours, 'disk_hours', l.disk_hours,
        'time_usd', l.time_usd, 'address_usd', l.address_usd, 'disk_usd', l.disk_usd,
        'desktop', case when (t.workflow ->> 'desktop')::boolean then pg_catalog.jsonb_build_object('open', m.desktop_open) end,
        'can_delete', l.own and l.state = 'stopped' and exists (
          select 1 from public.notices n
          where n.thread_id = l.thread_id and n.state_version = t.state_version and n.kind = 'save_failed'
        ),
        'last_loss', (
          select pg_catalog.to_jsonb(lost) || pg_catalog.jsonb_build_object('cause', public.loss_cause(lost))
          from public.lost_machines lost where lost.machine_id = l.id order by lost.lost_at desc limit 1
        )
      ) order by l.place)
      from listed l
      join public.machines m on m.id = l.id
      join public.threads t on t.id = l.thread_id
    ), '[]'),
    'page', (select page from turned),
    'total', (select pg_catalog.to_jsonb(total) from total),
    'askers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('value', a.asker, 'name', a.asked_by) order by a.asker <> 'you', a.asked_by)
      from (select distinct asker, asked_by from used where grp = 'mine') a
    ), '[]'),
    'uses', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(g))
      from (
        select grp, state = 'destroyed' as removed, count(*) as machines, sum(on_hours) as on_hours, sum(disk_hours) as disk_hours,
          sum(time_usd) as time_usd, sum(address_usd) as address_usd, sum(disk_usd) as disk_usd
        from used group by 1, 2
      ) g
    ), '[]'),
    -- Artifacts are the only files whose size the database knows.
    'files', (
      select pg_catalog.jsonb_build_object('bytes', coalesce(sum(a.size), 0), 'usd', coalesce(sum(
        a.size / 1073741824.0 * extract(epoch from span.until - greatest(a.created_at, p_from)) / 3600 / span.month_hours
      ), 0) * (p_prices ->> 'files')::double precision)
      from public.artifacts a join public.threads t on t.id = a.thread_id cross join span
      where a.created_at < span.until and (t.owner_id = p_owner or p_tests and t.is_test)
    ),
    'notices', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'created_at', n.created_at, 'thread_id', t.id, 'title', t.title
      ) order by m.started_at desc)
      from public.machines m
      join public.threads t on t.id = m.thread_id and t.owner_id = p_owner
      join public.notices n on n.thread_id = t.id and n.state_version = t.state_version
      where m.state <> 'destroyed'
    ), '[]'),
    'since', (
      select min(m.created_at) from public.machines m join public.threads t on t.id = m.thread_id
      where t.owner_id = p_owner or p_tests and t.is_test
    ),
    -- The bill is of the owner of the account, not of the test account.
    'bill', case when p_tests then (
      select pg_catalog.to_jsonb(b) from public.aws_bills b where b.month = (p_from at time zone 'UTC')::date
    ) end
  )
  from span;
$$;

revoke all on function
  public.machine_hours(public.machines, timestamptz, timestamptz),
  public.hours(public.machines),
  public.machines_of_month(uuid, boolean, timestamptz, timestamptz, jsonb, jsonb)
from public, anon, authenticated;
grant execute on function
  public.machine_hours(public.machines, timestamptz, timestamptz),
  public.hours(public.machines),
  public.machines_of_month(uuid, boolean, timestamptz, timestamptz, jsonb, jsonb)
to service_role;
