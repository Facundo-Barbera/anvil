-- Machines that wait, open pages and the job of every minute asked the website again and again to learn that nothing had
-- happened. They now ask the database themselves, and the website only works when there is something for it to do.

-- What a machine, or the machines function, shows to ask here. Only its hash is stored. A key opens the functions below
-- and nothing else, and the one of a machine only its own thread.
create table public.direct_keys (
  key_hash bytea primary key,
  -- Null for the machines function.
  thread_id text references public.threads (id),
  expires_at timestamptz not null
);
create index direct_keys_thread on public.direct_keys (thread_id) where thread_id is not null;

alter table public.direct_keys enable row level security;
revoke all on table public.direct_keys from public, anon, authenticated, service_role;

-- The machine that starts now is the only one that works on its thread, so the key of an earlier one ends.
create function public.issue_direct_key(p_key text, p_thread_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if pg_catalog.length(p_key) < 32 then
    raise exception 'The key is too short';
  end if;
  delete from public.direct_keys where thread_id = p_thread_id or expires_at < pg_catalog.clock_timestamp();
  insert into public.direct_keys (key_hash, thread_id, expires_at)
  values (pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')), p_thread_id, pg_catalog.clock_timestamp() + interval '12 hours');
end;
$$;

-- The key as it is stored, or nothing. It lasts as long after its last use as the token of a worker, and says so once an hour.
create function private.direct_key(p_key text)
returns public.direct_keys
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_key public.direct_keys;
  moment timestamptz := pg_catalog.clock_timestamp();
begin
  select * into found_key from public.direct_keys
  where key_hash = pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')) and expires_at > moment;
  if found_key.expires_at < moment + interval '11 hours' then
    update public.direct_keys set expires_at = moment + interval '12 hours' where key_hash = found_key.key_hash;
  end if;
  return found_key;
end;
$$;

-- The heartbeat of a worker, with a step while it works and without one while it waits. Null when the key is no good.
-- "messages" are those that the agent did not read yet, by id: the website hands them over. "ready" ends the waiting.
create function public.worker_beat(p_key text, p_state_version integer, p_step integer default null, p_vitals jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine text := (private.direct_key(p_key)).thread_id;
  answer jsonb;
  thread public.threads;
begin
  if mine is null then
    return null;
  end if;
  select pg_catalog.to_jsonb(b) into answer from public.beat_worker(mine, p_state_version, p_step, p_vitals) b;
  if p_step is not null then
    return answer || pg_catalog.jsonb_build_object('messages', case when (answer ->> 'working')::boolean then
      (select coalesce(pg_catalog.jsonb_agg(m.id), '[]') from public.thread_messages m where m.thread_id = mine and m.delivered_at is null)
      else '[]' end);
  end if;
  select * into thread from public.threads where id = mine;
  return answer || pg_catalog.jsonb_build_object('ready', case thread.state
    when 'canceled' then true
    when 'running' then thread.state_version > p_state_version
    -- The same that take_turn asks before it hands over a turn.
    when 'queued' then
      not exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp())
      and coalesce((select m.state not in ('stopping', 'stopped') from public.machines m
        where m.thread_id = mine order by m.started_at desc limit 1), true)
    else false end);
end;
$$;

-- What the agent wrote since the last time. False when it is not for the last turn of the thread.
create function public.worker_progress(p_key text, p_state_version integer, p_from integer, p_parts jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine text := (private.direct_key(p_key)).thread_id;
begin
  if p_from < 0 or not exists (select 1 from public.thread_runs r where r.thread_id = mine and r.state_version = p_state_version) then
    return false;
  end if;
  insert into public.thread_parts (thread_id, state_version, seq, part)
  select mine, p_state_version, p_from + (p.place - 1)::integer, p.part
  from pg_catalog.jsonb_array_elements(p_parts) with ordinality as p (part, place)
  on conflict (thread_id, state_version, seq) do update set part = excluded.part;
  return true;
end;
$$;

-- Whether the job of every minute has anything to do that only the website can: GitHub, AWS, email and webhooks. Each
-- line asks the same as the work it stands for.
create function private.work_is_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    -- claim_thread
    (not exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp())
      and exists (
        select 1 from public.threads t
        where t.state = 'queued'
          and not exists (
            select 1 from public.thread_runs r
            where r.thread_id = t.id and r.state_version = t.state_version
              and greatest(r.reserved_until, r.retry_at) > pg_catalog.clock_timestamp())
          and not exists (
            select 1 from public.machines m
            where m.thread_id = t.id and m.state in ('starting', 'running')
              and m.seen_at > greatest(m.started_at, pg_catalog.clock_timestamp() - interval '1 minute'))))
    -- claim_webhooks
    or exists (select 1 from public.webhook_outbox o where o.delivery = 'pending' and o.next_attempt_at <= pg_catalog.clock_timestamp())
    -- take_recipe_run
    or exists (
      select 1 from public.recipe_runs r
      where r.state in ('queued', 'running', 'waiting')
        and (r.leased_until is null or r.leased_until <= pg_catalog.clock_timestamp())
        and (r.due or r.leased_until is not null or exists (
          select 1 from public.recipe_records c join public.threads t on t.id = c.thread_id
          where c.run_id = r.id and c.state = 'pending'
            and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version))
        and (r.state <> 'queued' or r.concurrency_limit is null or r.concurrency_limit > (
          select count(*) from public.recipe_runs o
          where o.project_id = r.project_id and o.concurrency_group = r.concurrency_group and o.state in ('running', 'waiting'))))
    -- lookForEvents
    or exists (
      select 1 from public.recipe_runs r join public.recipe_records c on c.run_id = r.id
      where r.state in ('queued', 'running', 'waiting') and c.kind = 'wait' and c.state = 'pending' and c.options ->> 'event' is not null)
    -- emailNotices
    or exists (
      select 1 from public.notices n
      where n.kind in ('long_task', 'save_failed') and n.emailed_at is null and n.recipient is null
        and n.created_at > pg_catalog.clock_timestamp() - interval '23 hours')
    -- lookForLandings
    or exists (
      select 1 from public.threads t
      where t.settled_at is null and t.state = 'done' and t.outputs -> 'delivery' ->> 'status' = 'published'
        and t.landed_at is null and t.pinned_at is null and t.recipe_run_id is null and t.repository is not null
        and (t.landing_checked_at is null or t.landing_checked_at < pg_catalog.clock_timestamp() - interval '5 minutes'));
$$;

-- The job of every minute, for the machines function. Null when the key is no good.
create function public.watch_machines(p_key text, p_machines jsonb, p_observed_at timestamptz, p_ended jsonb default '[]')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  known public.direct_keys := private.direct_key(p_key);
  facts jsonb;
begin
  if known.key_hash is null or known.thread_id is not null then
    return null;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m)), '[]') into facts
  from public.review_machines(p_machines, p_observed_at, p_ended) m;
  perform public.settle_by_rules();
  return pg_catalog.jsonb_build_object('machines', facts, 'due', private.work_is_due());
end;
$$;

-- What an open page asks, with the session of the person who looks at it.
create function public.look_as_me(
  p_marks boolean default false, p_rehearsals boolean default false, p_thread_id text default null, p_turn integer default null,
  p_from integer default 0, p_seen text default null, p_run_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.signed_in() then
    raise insufficient_privilege using message = 'Sign in again';
  end if;
  return public.look((select auth.uid()), p_marks, private.is_e2e(), p_rehearsals, p_thread_id, p_turn, p_from, p_seen, p_run_id);
end;
$$;

revoke all on function
  private.direct_key(text),
  public.issue_direct_key(text, text),
  public.worker_beat(text, integer, integer, jsonb),
  public.worker_progress(text, integer, integer, jsonb),
  private.work_is_due(),
  public.watch_machines(text, jsonb, timestamptz, jsonb),
  public.look_as_me(boolean, boolean, text, integer, integer, text, text)
from public, anon, authenticated, service_role;

grant execute on function public.issue_direct_key(text, text) to service_role;
-- Whoever calls these without a key learns nothing.
grant execute on function
  public.worker_beat(text, integer, integer, jsonb),
  public.worker_progress(text, integer, integer, jsonb),
  public.watch_machines(text, jsonb, timestamptz, jsonb)
to anon;
grant execute on function public.look_as_me(boolean, boolean, text, integer, integer, text, text) to authenticated;
