-- The page of machines and its cost are of one person. The machines of the test person were on the page of the first
-- person, and are only on their own now. p_tests and "own" stay for the earlier web.
drop function public.machines_of_month(uuid, boolean, timestamptz, timestamptz, jsonb, jsonb);
create function public.machines_of_month(
  p_owner uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_prices jsonb,
  p_view jsonb,
  p_tests boolean default null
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
      -- Everything of a test person is a test, so there it says nothing.
      case when (t.is_test or t.is_rehearsal) and not exists (select 1 from public.people where user_id = p_owner and is_test)
        then 'checks' else 'mine' end as grp,
      case when c.id is not null then c.id::text when t.client_id is null then 'you' else 'unknown' end as asker,
      case when t.client_id is not null then coalesce(c.name, 'an unknown bot') else 'you' end as asked_by,
      (m.vitals #>> '{memory,freeMb}')::double precision as memory,
      (m.vitals #>> '{disk,freeMb}')::double precision as disk,
      (m.vitals ->> 'load')::double precision as load,
      a.id as account, a.name as account_name,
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
    cross join lateral private.claude_account_of_machine(m, t, p_owner) a
    where (m.state <> 'destroyed' or m.destroyed_at >= p_from)
      and m.created_at < p_to
      and t.owner_id = p_owner
  ), called as materialized (
    select g.*, g.plain_tokens * (p.price ->> 'input')::double precision / 1000000
      + g.cached_tokens * (p.price ->> 'cached')::double precision / 1000000
      + (g.cache_write_tokens - g.cache_write_1h_tokens) * (p.price ->> 'write5m')::double precision / 1000000
      + g.cache_write_1h_tokens * (p.price ->> 'write1h')::double precision / 1000000
      + g.output_tokens * (p.price ->> 'output')::double precision / 1000000 as usd
    from (
      select a.id as account, a.name as account_name, c.model, coalesce(c.fast, false) as fast, count(*) as calls,
        -- Nobody knows what these wrote to the cache, so it counts as if it was only read.
        count(*) filter (where c.cache_write_tokens is null) as less_exact,
        sum(c.input_tokens) as input_tokens, sum(c.cached_tokens) as cached_tokens, sum(c.output_tokens) as output_tokens,
        coalesce(sum(c.cache_write_tokens), 0) as cache_write_tokens, coalesce(sum(c.cache_write_1h_tokens), 0) as cache_write_1h_tokens,
        sum(c.input_tokens::bigint - c.cached_tokens - coalesce(c.cache_write_tokens, 0)) as plain_tokens
      from public.model_calls c
      join public.threads t on t.id = c.thread_id
      join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
      cross join lateral private.claude_account_seen_by(w.claude_account_id, p_owner) a
      where c.kind = 'call' and c.ended_at >= p_from and c.ended_at < p_to
        and t.owner_id = p_owner
      group by 1, 2, 3, 4
    ) g
    -- Null for a model whose price nobody told.
    cross join lateral (select p_prices #> array['models', g.model, case when g.fast then 'fast' else 'standard' end] as price) p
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
      and (p_view ->> 'account' = 'all' or u.account::text = p_view ->> 'account')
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
        'id', l.id, 'thread_id', l.thread_id, 'title', l.title, 'own', true, 'asked_by', l.asked_by, 'claude_account', l.account_name,
        'runs_on', l.runs_on, 'state', l.state, 'started_at', l.started_at, 'stopped_at', l.stopped_at,
        'thread_state', t.state, 'last_answer_at', m.seen_at, 'vitals', m.vitals, 'vitals_at', m.vitals_at,
        'on_hours', l.on_hours, 'disk_hours', l.disk_hours,
        'time_usd', l.time_usd, 'address_usd', l.address_usd, 'disk_usd', l.disk_usd,
        'desktop', case when (t.workflow ->> 'desktop')::boolean then pg_catalog.jsonb_build_object('open', m.desktop_open) end,
        'can_delete', l.state = 'stopped' and exists (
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
    -- What each Claude account did: the machines that used it, and exactly the calls that its token made.
    'claude', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.name)
      from (
        select coalesce(u.id, s.id) as id, coalesce(u.name, s.name) as name,
          coalesce(u.machines, 0) as machines, coalesce(u.on_hours, 0) as on_hours, coalesce(u.usd, 0) as usd,
          coalesce(s.calls, 0) as calls, coalesce(s.input_tokens, 0) as input_tokens,
          coalesce(s.cached_tokens, 0) as cached_tokens, coalesce(s.output_tokens, 0) as output_tokens,
          coalesce(s.model_usd, 0) as model_usd
        from (
          select account as id, account_name as name, count(*) as machines, sum(on_hours) as on_hours,
            sum(time_usd + address_usd + disk_usd) as usd
          from used group by 1, 2
        ) u
        full join (
          select account as id, account_name as name, sum(calls) as calls, sum(input_tokens) as input_tokens,
            sum(cached_tokens) as cached_tokens, sum(output_tokens) as output_tokens, sum(usd) as model_usd
          from called
          group by 1, 2
        ) s on s.id = u.id
      ) c
    ), '[]'),
    -- The same calls by model, with what they would cost at the API.
    'models', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) - 'plain_tokens' order by c.usd desc nulls last, c.model) from called c
    ), '[]'),
    -- Artifacts are the only files whose size the database knows.
    'files', (
      select pg_catalog.jsonb_build_object('bytes', coalesce(sum(a.size), 0), 'usd', coalesce(sum(
        a.size / 1073741824.0 * extract(epoch from span.until - greatest(a.created_at, p_from)) / 3600 / span.month_hours
      ), 0) * (p_prices ->> 'files')::double precision)
      from public.artifacts a join public.threads t on t.id = a.thread_id cross join span
      where a.created_at < span.until and t.owner_id = p_owner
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
      where t.owner_id = p_owner
    )
  )
  from span;
$$;
revoke all on function public.machines_of_month(uuid, timestamptz, timestamptz, jsonb, jsonb, boolean) from public, anon, authenticated, service_role;
grant execute on function public.machines_of_month(uuid, timestamptz, timestamptz, jsonb, jsonb, boolean) to service_role;
