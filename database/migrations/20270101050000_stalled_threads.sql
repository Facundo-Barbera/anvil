-- A thread ran for 2 hours and 41 minutes on 2027-01-01, and did nothing new in the last 101 of them. Nobody heard of it. Now whoever
-- launched a thread or a flow hears when it made no progress for 30 minutes, and once more when it moves again. Nothing is stopped.
-- The worker of a turn sees everything that its agent does, so it says so itself (worker_stall). What has no turn that
-- goes on is looked at each minute (private.mark_stalls).
lock table public.threads, public.recipe_runs, public.webhook_outbox;

-- The last progress of what stands still, until it moves again or ends.
alter table public.threads add column stalled_since timestamptz;
alter table public.recipe_runs add column stalled_since timestamptz;

alter table public.webhook_outbox
  -- What the notice says besides the thread or run, which has changed by the time it is sent.
  add column detail jsonb,
  drop constraint webhook_outbox_type_check,
  add constraint webhook_outbox_type_check check (type in (
    'plan.ready', 'approval.needed', 'input.needed', 'thread.finished', 'thread.failed', 'thread.canceled', 'thread.stalled', 'thread.recovered',
    'recipe.finished', 'recipe.failed', 'recipe.stalled', 'recipe.recovered'
  )),
  drop constraint webhook_outbox_thread_state_check,
  add constraint webhook_outbox_thread_state_check check (thread_state in ('queued', 'running', 'waiting', 'done', 'failed', 'canceled')),
  drop constraint webhook_outbox_thread,
  drop constraint webhook_outbox_recipe_run;
-- One turn can stand still more than once. Every other event comes once for each change.
create unique index webhook_outbox_thread on public.webhook_outbox (thread_id, state_version, endpoint_id)
  where type not in ('thread.stalled', 'thread.recovered');
create unique index webhook_outbox_recipe_run on public.webhook_outbox (recipe_run_id, state_version, endpoint_id)
  where type not in ('recipe.stalled', 'recipe.recovered');

-- For the bot of the thread or run, as every event. The endpoint "delta" of the admin also hears of what the admin started without a bot
-- or with another one. Takes a thread or a run, and the other one is null.
create function private.tell_stall(p_type text, p_detail jsonb, p_thread public.threads, p_run public.recipe_runs)
returns void
language sql
security definer
set search_path = ''
as $$
  with event as materialized (
    select 'evt_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') as id, pg_catalog.clock_timestamp() as at
  )
  insert into public.webhook_outbox
    (id, endpoint_id, bot_id, type, occurred_at, thread_id, recipe_run_id, thread_title, thread_state, state_version, detail)
  select event.id, e.id, e.bot_id, p_type, event.at, (p_thread).id, (p_run).id, coalesce((p_thread).title, (p_run).recipe),
    coalesce((p_thread).state, (p_run).state), coalesce((p_thread).state_version, (p_run).state_version), p_detail
  from event, public.webhook_endpoints e
  join public.clients c on c.id = e.bot_id
  join public.people o on o.user_id = c.owner_id
  where e.bot_id = coalesce((p_thread).bot_id, (p_run).bot_id)
    or e.name = 'delta' and o.is_admin and o.user_id = coalesce((p_thread).owner_id, (p_run).owner_id);
$$;

-- What the worker of a turn says: how long ago the last progress was and the last actions, or nothing once it moves again. Saying
-- the same twice does nothing, so the worker repeats it until it hears true.
create function public.worker_stall(p_key text, p_state_version integer, p_stall jsonb default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine text := (private.direct_key(p_key)).thread_id;
  thread public.threads;
  since timestamptz;
begin
  select * into thread from public.threads
  where id = mine and state = 'running' and state_version = p_state_version
  for no key update;
  if not found then
    return false;
  end if;
  if p_stall is null and thread.stalled_since is not null then
    update public.threads set stalled_since = null where id = mine;
    perform private.tell_stall('thread.recovered', pg_catalog.jsonb_build_object('since', thread.stalled_since), thread, null);
  elsif p_stall is not null and thread.stalled_since is null then
    since := pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => (p_stall ->> 'idleMs')::double precision / 1000);
    update public.threads set stalled_since = since where id = mine;
    perform private.tell_stall('thread.stalled', pg_catalog.jsonb_build_object('since', since, 'actions', p_stall -> 'actions'), thread, null);
  end if;
  return true;
end;
$$;

-- A turn that begins or ends is progress, and nobody else says so.
create function private.stall_ends()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.stalled_since := null;
  perform private.tell_stall('thread.recovered', pg_catalog.jsonb_build_object('since', old.stalled_since), new, null);
  return new;
end;
$$;
create trigger stall_ends before update of state on public.threads
for each row when (old.stalled_since is not null and new.state_version <> old.state_version)
execute function private.stall_ends();

-- Since when nothing of a run went on. Null if it ended, asks something or has a thread that did not end, which speaks for itself.
create function private.still_since(p_run public.recipe_runs)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_run.state in ('queued', 'running', 'waiting')
      and not coalesce(pg_catalog.bool_or(c.state = 'pending' and (c.options ? 'ask' or t.state in ('queued', 'running', 'waiting'))), false)
    then greatest(p_run.created_at, pg_catalog.max(c.created_at), pg_catalog.max(c.settled_at), pg_catalog.max(t.updated_at),
      -- A try that failed changes the run too, and is no progress.
      case when p_run.advance_error is null then p_run.updated_at end) end
  from public.recipe_records c left join public.threads t on t.id = c.thread_id
  where c.run_id = p_run.id;
$$;

-- As long as the worker waits. See apps/worker/src/stall.ts.
create function private.mark_stalls()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  limit_at timestamptz := pg_catalog.clock_timestamp() - interval '30 minutes';
  thread public.threads;
  run public.recipe_runs;
  since timestamptz;
begin
  for thread in
    select * from public.threads where state = 'queued' and stalled_since is null and updated_at < limit_at
    for no key update skip locked
  loop
    update public.threads set stalled_since = thread.updated_at where id = thread.id;
    perform private.tell_stall('thread.stalled', pg_catalog.jsonb_build_object('since', thread.updated_at), thread, null);
  end loop;
  for run in
    select * from public.recipe_runs where state in ('queued', 'running', 'waiting') or stalled_since is not null
    for no key update skip locked
  loop
    since := private.still_since(run);
    if run.stalled_since is null and since < limit_at then
      update public.recipe_runs set stalled_since = since where id = run.id;
      perform private.tell_stall('recipe.stalled', pg_catalog.jsonb_build_object('since', since), null, run);
    elsif run.stalled_since is not null and (since is null or since > run.stalled_since) then
      update public.recipe_runs set stalled_since = null where id = run.id;
      perform private.tell_stall('recipe.recovered', pg_catalog.jsonb_build_object('since', run.stalled_since), null, run);
    end if;
  end loop;
end;
$$;

create or replace function public.is_anything_due()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.settle_by_rules();
  perform private.mark_stalls();
  if private.aws_is_due() then
    update private.waking set worked_at = pg_catalog.clock_timestamp() where is_one;
  end if;
  return private.work_is_due()
    or exists (select 1 from private.waking where worked_at > pg_catalog.clock_timestamp() - interval '5 minutes');
end;
$$;

-- An open page sees it.
create or replace function public.work_mark(p_thread_id text)
returns text
language sql
stable
as $$
  select pg_catalog.concat_ws(' ',
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', m.id, m.state, m.started_at, m.seen_at > m.started_at,
        case when m.state in ('starting', 'running') then greatest(0, pg_catalog.floor(extract(epoch from pg_catalog.now() - m.seen_at) / 60)) end
      ), ',' order by m.id)
      from public.machines m where m.thread_id = p_thread_id),
    (select pg_catalog.max(n.id) from public.notices n where n.thread_id = p_thread_id),
    (select pg_catalog.concat_ws(' ', r.no_room, r.no_room_since) from public.thread_runs r where r.thread_id = p_thread_id),
    (select pg_catalog.concat_ws(' ', public.waits_for_claude(t) ->> 'until', t.stalled_since) from public.threads t where t.id = p_thread_id));
$$;

create or replace function public.run_mark(run public.recipe_runs)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', run.state, run.state_version, run.updated_at, run.stalled_since,
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', r.job, r.name, r.state, r.stuck, t.state, t.waiting_for, t.state_version, t.stalled_since), ',' order by r.job, r.name)
      from public.recipe_records r left join public.threads t on t.id = r.thread_id where r.run_id = run.id))));
end;
$$;

revoke all on function
  private.tell_stall(text, jsonb, public.threads, public.recipe_runs),
  private.stall_ends(),
  private.still_since(public.recipe_runs),
  private.mark_stalls(),
  public.worker_stall(text, integer, jsonb)
from public;
