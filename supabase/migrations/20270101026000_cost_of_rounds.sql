-- What the model cost was only known for a month. Now each round of a flow says it too, and the month splits tests from real work.

-- What calls of one model would cost at the API. Null for a model whose price nobody told.
create function private.model_usd(
  p_models jsonb, p_model text, p_fast boolean, p_input numeric, p_cached numeric, p_write numeric, p_write_1h numeric, p_output numeric
)
returns double precision
language sql
immutable
set search_path = ''
as $$
  select ((p_input - p_cached - p_write) * (price ->> 'input')::numeric
    + p_cached * (price ->> 'cached')::numeric
    + (p_write - p_write_1h) * (price ->> 'write5m')::numeric
    + p_write_1h * (price ->> 'write1h')::numeric
    + p_output * (price ->> 'output')::numeric)::double precision / 1000000
  from (select p_models #> array[p_model, case when p_fast then 'fast' else 'standard' end] as price) p;
$$;
revoke all on function private.model_usd(jsonb, text, boolean, numeric, numeric, numeric, numeric, numeric) from public;

create or replace function public.machines_of_month(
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
    select g.*, private.model_usd(p_prices -> 'models', g.model, g.fast, g.input_tokens, g.cached_tokens, g.cache_write_tokens,
      g.cache_write_1h_tokens, g.output_tokens) as usd
    from (
      select case when (t.is_test or t.is_rehearsal) and not exists (select 1 from public.people where user_id = p_owner and is_test)
          then 'checks' else 'mine' end as grp,
        a.id as account, a.name as account_name, c.model, coalesce(c.fast, false) as fast, count(*) as calls,
        -- Nobody knows what these wrote to the cache, so it counts as if it was only read.
        count(*) filter (where c.cache_write_tokens is null) as less_exact,
        sum(c.input_tokens) as input_tokens, sum(c.cached_tokens) as cached_tokens, sum(c.output_tokens) as output_tokens,
        coalesce(sum(c.cache_write_tokens), 0) as cache_write_tokens, coalesce(sum(c.cache_write_1h_tokens), 0) as cache_write_1h_tokens
      from public.model_calls c
      join public.threads t on t.id = c.thread_id
      join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
      cross join lateral private.claude_account_seen_by(w.claude_account_id, p_owner) a
      where c.kind = 'call' and c.ended_at >= p_from and c.ended_at < p_to
        and t.owner_id = p_owner
      group by 1, 2, 3, 4, 5
    ) g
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
    -- The same calls by model, those of tests apart, with what they would cost at the API.
    'models', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.grp desc, c.usd desc nulls last, c.model) from called c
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

create index recipe_records_thread on public.recipe_records (thread_id, thread_version) where thread_id is not null;

-- What each record of a run used. A thread that goes on in later rounds has a record for each: its calls belong to the
-- last record that asked it something before them, and its machines are cut at the moment of the next record. The database
-- does not keep when a machine was off in between, so the hours of such a thread are exact in all and less so by round.
-- What a person asks a thread later counts with its last record. The record is null for what ran before a step was started
-- again, because that deleted its records.
create function public.run_costs(p_run_id text, p_models jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with asked as (
    -- Another run can have gone on with the same thread, before or after.
    select r.run_id, r.job || '/' || r.name as record, r.thread_id, r.thread_version as version, r.created_at as began_at,
      pg_catalog.lead(r.thread_version) over next as next_version, pg_catalog.lead(r.created_at) over next as next_at
    from public.recipe_records r
    where r.thread_id in (select thread_id from public.recipe_records where run_id = p_run_id)
      or r.thread_id in (select id from public.threads where recipe_run_id = p_run_id)
    window next as (partition by r.thread_id order by r.thread_version)
  ), span as materialized (
    select record, thread_id, version, next_version, began_at, next_at from asked where run_id = p_run_id
    union all
    select null, t.id, 0, min(a.version), t.created_at, min(a.began_at)
    from public.threads t
    join public.recipe_runs run on run.id = t.recipe_run_id and t.created_at >= run.created_at
    left join asked a on a.thread_id = t.id
    where run.id = p_run_id
    group by t.id
  ), called as (
    select g.*, private.model_usd(p_models, g.model, g.fast, g.input_tokens, g.cached_tokens, g.cache_write_tokens,
      g.cache_write_1h_tokens, g.output_tokens) as usd
    from (
      select s.record, c.model, coalesce(c.fast, false) as fast, count(*) as calls,
        count(*) filter (where c.cache_write_tokens is null) as old,
        sum(c.input_tokens) as input_tokens, sum(c.cached_tokens) as cached_tokens, sum(c.output_tokens) as output_tokens,
        coalesce(sum(c.cache_write_tokens), 0) as cache_write_tokens, coalesce(sum(c.cache_write_1h_tokens), 0) as cache_write_1h_tokens
      from span s
      join public.model_calls c on c.thread_id = s.thread_id and c.state_version >= s.version
        and (s.next_version is null or c.state_version < s.next_version)
      where c.kind = 'call'
      group by 1, 2, 3
    ) g
  ), modeled as (
    select record, sum(calls) as calls, sum(case when usd is null then calls else old end) as less_exact,
      sum(input_tokens) as input_tokens, sum(cached_tokens) as cached_tokens, sum(cache_write_tokens) as cache_write_tokens,
      sum(output_tokens) as output_tokens, coalesce(sum(usd), 0) as model_usd
    from called group by 1
  ), ran as (
    select s.record, pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'runs_on', m.runs_on, 'hourly_usd', m.hourly_usd, 'hours', pg_catalog.jsonb_build_object('on', h.on_hours, 'disk', h.disk_hours)
    )) as machines
    from span s
    join public.machines m on m.thread_id = s.thread_id
    cross join lateral public.machine_hours(m, s.began_at, coalesce(s.next_at, pg_catalog.clock_timestamp())) h
    where h.on_hours > 0 or h.disk_hours > 0
    group by 1
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'record', k.record,
    'calls', coalesce(c.calls, 0), 'less_exact', coalesce(c.less_exact, 0),
    'input_tokens', coalesce(c.input_tokens, 0), 'cached_tokens', coalesce(c.cached_tokens, 0),
    'cache_write_tokens', coalesce(c.cache_write_tokens, 0), 'output_tokens', coalesce(c.output_tokens, 0),
    'model_usd', coalesce(c.model_usd, 0), 'machines', coalesce(r.machines, '[]')
  )), '[]')
  from (select record from modeled union select record from ran) k
  left join modeled c on c.record is not distinct from k.record
  left join ran r on r.record is not distinct from k.record;
$$;
revoke all on function public.run_costs(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.run_costs(text, jsonb) to service_role;
