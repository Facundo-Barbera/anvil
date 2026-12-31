-- The list of plans: where each one stands, the run that does it, and which ones were put away.

-- A plan is put away as it was then. Whatever happens to its thread or to its flow after that brings it back, so
-- nothing has to delete a row of this table when a plan changes.
create table public.archived_plans (
  thread_id text primary key references public.threads (id),
  -- The state_version of the thread at that moment.
  state_version integer not null,
  archived_at timestamptz not null default clock_timestamp()
);

alter table public.archived_plans enable row level security;
revoke all on table public.archived_plans from public, anon, authenticated, service_role;

-- Every plan of an owner, as its latest version. The list and archive_plan both ask here, so they agree on what is finished.
-- As in the list of threads, what a check of anvil made is not here. Its page still opens from its thread.
create function private.plans_of(p_owner uuid)
returns table (
  id text, state_version integer, title text, thread_title text, summary text, project_id uuid, project text, author text, author_name text,
  version integer, state text, detail text, run_id text, run_title text, run_state text, is_step boolean,
  updated_at timestamptz, archived_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  -- Something that a check wrote straight into the table can have no title.
  select t.id, t.state_version, coalesce(p.spec ->> 'title', t.title), t.title, p.summary, t.project_id, j.name, coalesce(t.client_id::text, 'you'), c.name,
    t.latest_plan_version, s.state,
    case
      when t.waiting_for = 'reply' then 'reply'
      when s.state <> 'finished' then null
      when not f.is_approved then 'not_approved'
      -- What ended last says how the plan ended.
      when own.id is not null and (f.is_handed_over or own.updated_at > t.updated_at) then own.state
      when t.failure ->> 'code' = 'stopped_by_owner' then 'stopped'
      else t.state
    end,
    coalesce(own.id, part.id),
    case when own.id is not null then coalesce(own.asked, own.recipe) else coalesce(part.asked, part.recipe) end,
    coalesce(own.state, part.state),
    own.id is null and part.id is not null,
    greatest(t.updated_at, own.updated_at),
    case when s.state = 'finished' and a.state_version = t.state_version and a.archived_at >= coalesce(own.updated_at, a.archived_at)
      then a.archived_at end
  from public.threads t
  join public.plans p on p.thread_id = t.id and p.version = t.latest_plan_version
  left join public.projects j on j.id = t.project_id
  left join public.clients c on c.id = t.client_id
  left join public.archived_plans a on a.thread_id = t.id
  -- The newest run of the flow that was made from this plan.
  left join lateral (
    select r.id, r.asked, r.recipe, r.state, r.updated_at from public.recipe_runs r
    where r.inputs -> 'plan' ->> 'thread_id' = t.id and r.owner_id = t.owner_id
    order by r.created_at desc limit 1
  ) own on true
  -- The run that this thread is a step of.
  left join public.recipe_runs part on part.id = t.recipe_run_id
  cross join lateral (
    select t.approved_plan_version is not distinct from t.latest_plan_version as is_approved,
      exists (
        select 1 from public.thread_history h
        where h.thread_id = t.id and h.state_version = t.state_version - 2 and h.detail ? 'handed_over'
      ) as is_handed_over
  ) f
  cross join lateral (
    select case
      when not f.is_approved then case
        when t.waiting_for = 'approval' then 'waiting'
        when t.state in ('queued', 'running', 'waiting') then 'draft'
        else 'finished'
      end
      when own.state in ('queued', 'running', 'waiting') or t.state in ('running', 'waiting') then 'running'
      -- Nothing began yet: the thread is still in the queue, or the flow that takes over did not start.
      when t.state = 'queued' or f.is_handed_over and own.id is null then 'approved'
      else 'finished'
    end as state
  ) s
  where t.owner_id = p_owner and not t.is_rehearsal;
$$;

revoke all on function private.plans_of(uuid) from public, anon, authenticated, service_role;

-- One page of the list. p_view has search, project, state, author, from, to, kept, group, sort, down, page and size.
create function public.list_plans(p_owner uuid, p_view jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with every as materialized (
    select * from private.plans_of(p_owner)
  ),
  -- What matches, except for its state and whether it was put away, which say how many more there are.
  near as (
    select e.* from every e
    where (p_view ->> 'project' = 'all' or coalesce(e.project_id::text, 'none') = p_view ->> 'project')
      and (p_view ->> 'author' = 'all' or e.author = p_view ->> 'author')
      and (p_view ->> 'from' is null or e.updated_at >= (p_view ->> 'from')::timestamptz)
      and (p_view ->> 'to' is null or e.updated_at < (p_view ->> 'to')::timestamptz)
      and not exists (
        select 1 from pg_catalog.regexp_split_to_table(lower(p_view ->> 'search'), '\s+') as word
        where pg_catalog.strpos(lower(pg_catalog.concat_ws(' ', e.title, e.thread_title, e.summary, coalesce(e.project, 'no project'),
          -- A bot is found by its handle and by the name that is shown for it.
          case when e.author = 'you' then 'you' else pg_catalog.concat_ws(' ', e.author_name, pg_catalog.translate(e.author_name, '-_', '  ')) end, e.id, e.run_id, e.run_title)), word) = 0
      )
  ),
  kept as (
    select * from near
    where p_view ->> 'kept' = 'all' or (archived_at is not null) = (p_view ->> 'kept' = 'archived')
  ),
  found as (
    select k.*,
      case p_view ->> 'sort' when 'title' then lower(k.title) when 'project' then k.project
        when 'author' then lower(coalesce(k.author_name, 'you')) end as words,
      case p_view ->> 'sort' when 'version' then k.version when 'updated' then extract(epoch from k.updated_at)
        when 'state' then pg_catalog.array_position(array['waiting', 'running', 'approved', 'draft', 'finished'], k.state) end as figure
    from kept k
    where p_view ->> 'state' = 'all' or k.state = p_view ->> 'state'
  ),
  turned as (
    select least((p_view ->> 'page')::integer, greatest(0, (count(*) - 1) / (p_view ->> 'size')::integer))::integer as page from found
  ),
  listed as (
    select f.*, pg_catalog.row_number() over (
      order by
        case when (p_view ->> 'group')::boolean then f.project end,
        case when not (p_view ->> 'down')::boolean then f.words end,
        case when (p_view ->> 'down')::boolean then f.words end desc nulls last,
        case when not (p_view ->> 'down')::boolean then f.figure end,
        case when (p_view ->> 'down')::boolean then f.figure end desc nulls last,
        f.updated_at desc, f.id
    ) as place
    from found f
  )
  select pg_catalog.jsonb_build_object(
    'plans', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) - '{words,figure,place,state_version,thread_title,summary}'::text[] order by l.place), '[]')
      from listed l, turned
      where l.place > turned.page * (p_view ->> 'size')::integer and l.place <= (turned.page + 1) * (p_view ->> 'size')::integer
    ),
    'page', (select page from turned),
    'total', (select count(*) from found),
    'every', (select count(*) from every),
    'archived', (select count(*) from near where archived_at is not null and (p_view ->> 'state' = 'all' or state = p_view ->> 'state')),
    'since', (select min(updated_at) from every),
    'states', (select coalesce(pg_catalog.jsonb_object_agg(s.state, s.plans), '{}') from (select state, count(*) as plans from kept group by state) s),
    'projects', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', o.project_id, 'name', o.project, 'plans', o.plans) order by o.project), '[]')
      from (
        select e.project_id, e.project, (select count(*) from found f where f.project_id is not distinct from e.project_id) as plans
        from every e group by e.project_id, e.project
      ) o
    ),
    'authors', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', o.author, 'name', o.author_name) order by o.author <> 'you', lower(o.author_name)), '[]')
      from (select distinct author, author_name from every) o
    )
  );
$$;

-- Puts a finished plan away, or brings it back. It says how things should be, so it can arrive twice.
create function public.archive_plan(p_owner uuid, p_thread_id text, p_archived boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  plan record;
begin
  -- Nothing happens to the thread between looking at it and putting its plan away.
  perform 1 from public.threads where id = p_thread_id and owner_id = p_owner for update;
  select * into plan from private.plans_of(p_owner) where id = p_thread_id;
  if not found then
    raise exception 'not_found';
  end if;

  if not p_archived then
    delete from public.archived_plans where thread_id = p_thread_id;
  elsif plan.state <> 'finished' then
    raise exception 'invalid_state' using detail = plan.state;
  elsif plan.archived_at is null then
    insert into public.archived_plans (thread_id, state_version) values (p_thread_id, plan.state_version)
    on conflict (thread_id) do update set state_version = excluded.state_version, archived_at = excluded.archived_at;
  end if;
end;
$$;

revoke all on function public.list_plans(uuid, jsonb), public.archive_plan(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.list_plans(uuid, jsonb), public.archive_plan(uuid, text, boolean) to service_role;
