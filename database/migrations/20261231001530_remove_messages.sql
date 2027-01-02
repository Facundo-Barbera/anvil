-- Whoever sent a message can take it back until the agent reads it. One that no worker got is removed here. Of one that a
-- worker has, only the worker knows whether the agent read it: it is asked, and says that it was removed or read.
do $$ begin lock table public.threads, public.thread_messages; end $$;

alter table public.thread_messages
  add column removing_at timestamptz,
  add column removed_at timestamptz,
  add constraint thread_messages_removed check (removed_at is null or (removing_at is not null and delivered_at is null));

create or replace function public.continue_thread(p_thread_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  first public.thread_messages;
  before public.threads;
  after public.threads;
begin
  select * into strict before from public.threads where id = p_thread_id for update;
  select * into first from public.thread_messages
  where thread_id = p_thread_id and delivered_at is null and removing_at is null
  order by created_at
  limit 1;
  if not found then
    return;
  end if;

  update public.threads set
    state = 'queued',
    state_version = before.state_version + 1,
    waiting_for = null,
    question = null,
    response = null,
    outputs = '{}',
    failure = null,
    updated_at = pg_catalog.clock_timestamp()
  where id = p_thread_id
  returning * into after;
  perform public.record_thread_change(after, 'reply', before.state, first.actor_kind, first.actor_id, '{}');
end;
$$;

-- A worker reports what was read before it ends a turn. So what is still being removed after that was never read.
create or replace function public.continue_after_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action in ('finish', 'propose') then
    update public.thread_messages set removed_at = pg_catalog.clock_timestamp()
    where thread_id = new.thread_id and removing_at is not null and removed_at is null and delivered_at is null;
  end if;
  if exists (
    select 1 from public.thread_messages
    where thread_id = new.thread_id and delivered_at is null and removing_at is null
      and (
        new.action in ('finish', 'propose')
        or sent_version >= new.state_version - 1
          and new.detail -> 'failure' ->> 'code' is distinct from 'stopped_by_owner'
      )
  ) then
    perform public.continue_thread(new.thread_id);
  end if;
  return null;
end;
$$;

create or replace function public.exchange_messages(p_thread_id text, p_state_version integer, p_delivered uuid[] default '{}')
returns setof public.thread_messages
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Almost every heartbeat finds nothing. A lock is a write too.
  if not exists (select 1 from public.thread_messages where thread_id = p_thread_id and delivered_at is null and removed_at is null) then
    return;
  end if;

  perform 1 from public.threads where id = p_thread_id for update;

  update public.thread_messages
  set delivered_at = pg_catalog.clock_timestamp(), delivered_version = p_state_version
  where thread_id = p_thread_id and id = any (p_delivered) and delivered_at is null and removed_at is null;

  return query
  with open as (
    select m.* from public.thread_messages m
    join public.threads t on t.id = m.thread_id
    where m.thread_id = p_thread_id and m.delivered_at is null and m.removed_at is null
      and t.state = 'running' and t.state_version = p_state_version
  ), handed as (
    update public.thread_messages m set offered_at = pg_catalog.clock_timestamp()
    from open where m.id = open.id and m.offered_at is null
  )
  select * from open order by created_at;
end;
$$;

drop function public.exchange_beat(text, integer, integer, jsonb, uuid[]);

-- p_removed are the messages that the worker took back from the agent before it read them.
create function public.exchange_beat(
  p_thread_id text, p_state_version integer, p_step integer default null, p_vitals jsonb default null, p_delivered uuid[] default null,
  p_removed uuid[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  answer jsonb;
  messages jsonb := '[]';
begin
  select pg_catalog.to_jsonb(b) into answer from public.beat_worker(p_thread_id, p_state_version, p_step, p_vitals) b;
  if pg_catalog.cardinality(p_removed) > 0 then
    perform 1 from public.threads where id = p_thread_id for update;
    update public.thread_messages set removed_at = pg_catalog.clock_timestamp()
    where thread_id = p_thread_id and id = any (p_removed) and removing_at is not null and removed_at is null and delivered_at is null;
  end if;
  if p_delivered is not null then
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) order by m.created_at), '[]') into messages
    from public.exchange_messages(p_thread_id, p_state_version, p_delivered) m;
  end if;
  return answer || pg_catalog.jsonb_build_object('messages', messages) || coalesce(
    (select pg_catalog.jsonb_build_object('state', t.state, 'state_version', t.state_version) from public.threads t where t.id = p_thread_id),
    '{}'
  );
end;
$$;

-- "removing" are those of the messages that somebody wants back.
create or replace function public.worker_beat(p_key text, p_state_version integer, p_step integer default null, p_vitals jsonb default null)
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
    if not (answer ->> 'working')::boolean then
      return answer || '{"messages": [], "removing": []}';
    end if;
    return answer || (
      select pg_catalog.jsonb_build_object(
        'messages', coalesce(pg_catalog.jsonb_agg(m.id), '[]'),
        'removing', coalesce(pg_catalog.jsonb_agg(m.id) filter (where m.removing_at is not null), '[]')
      )
      from public.thread_messages m where m.thread_id = mine and m.delivered_at is null and m.removed_at is null
    );
  end if;
  select * into thread from public.threads where id = mine;
  return answer || pg_catalog.jsonb_build_object('ready', case thread.state
    when 'canceled' then true
    when 'running' then thread.state_version > p_state_version
    -- The same that take_turn asks before it hands over a turn.
    when 'queued' then
      public.waits_for_claude(thread) is null
      and coalesce((select m.state not in ('stopping', 'stopped') from public.machines m
        where m.thread_id = mine order by m.started_at desc limit 1), true)
    else false end);
end;
$$;

create or replace function public.view_mark(thread public.threads)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', thread.state_version, thread.updated_at, thread.title, thread.read_version,
    thread.settled_at, thread.pinned_at, thread.snoozed_until, thread.snoozed_until > pg_catalog.now(), thread.claude_account_id,
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', m.id, m.delivered_at, m.removing_at, m.removed_at), ',' order by m.created_at, m.id)
      from public.thread_messages m where m.thread_id = thread.id),
    (select pg_catalog.max(a.seq) from public.artifacts a where a.thread_id = thread.id),
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', l.lost_at, l.examined_at, l.journal_ended_at), ',' order by l.lost_at)
      from public.lost_machines l where l.thread_id = thread.id),
    case when thread.state in ('queued', 'running', 'waiting') then public.work_mark(thread.id) end)));
end;
$$;

-- Answers "removed", "read", or "removing" while only the worker can tell. A turn that did not begin and has nothing left
-- to read does not begin: the thread is again what it was before the message.
create function public.remove_message(p_thread_id text, p_message_id uuid, p_owner_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  message public.thread_messages;
  latest public.thread_history;
  earlier public.thread_history;
begin
  select * into thread from public.threads where id = p_thread_id and owner_id = p_owner_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  select * into message from public.thread_messages where id = p_message_id and thread_id = p_thread_id;
  if not found then
    raise exception 'not_found' using detail = thread.state;
  elsif message.removed_at is not null then
    return 'removed';
  elsif message.delivered_at is not null then
    return 'read';
  elsif thread.state = 'canceled' then
    raise exception 'invalid_state' using detail = thread.state;
  end if;

  update public.thread_messages set
    removing_at = coalesce(removing_at, pg_catalog.clock_timestamp()),
    removed_at = case when offered_at is null then pg_catalog.clock_timestamp() end
  where id = p_message_id
  returning * into message;
  update public.threads set updated_at = pg_catalog.clock_timestamp() where id = p_thread_id;

  if thread.state = 'queued' and not exists (
    select 1 from public.thread_messages where thread_id = p_thread_id and delivered_at is null and removing_at is null
  ) then
    select * into latest from public.thread_history where thread_id = p_thread_id and state_version = thread.state_version;
    select * into earlier from public.thread_history where thread_id = p_thread_id and state_version = thread.state_version - 1;
    -- A turn that also has something else to do begins as before.
    if latest.action = 'reply' and latest.detail = '{}' and (
      earlier.to_state = 'done' and earlier.detail ? 'response'
      or earlier.to_state = 'failed' and earlier.detail ? 'failure'
      or earlier.to_state = 'waiting' and earlier.detail ? 'plan_version'
    ) then
      update public.threads set
        state = earlier.to_state,
        state_version = thread.state_version + 1,
        waiting_for = case when earlier.to_state = 'waiting' then 'approval' end,
        response = case when earlier.to_state = 'done' then earlier.detail ->> 'response' end,
        outputs = case when earlier.to_state = 'done' then coalesce(earlier.detail -> 'outputs', '{}') else '{}' end,
        failure = case when earlier.to_state = 'failed' then earlier.detail -> 'failure' end,
        updated_at = pg_catalog.clock_timestamp()
      where id = p_thread_id
      returning * into thread;
      delete from public.thread_runs where thread_id = p_thread_id;
      -- With what it says again, so that the same can be done after another message.
      perform public.record_thread_change(thread, 'withdraw', 'queued', 'owner', null, earlier.detail);
    end if;
  end if;
  return case when message.removed_at is null then 'removing' else 'removed' end;
end;
$$;

revoke all on function
  public.exchange_beat(text, integer, integer, jsonb, uuid[], uuid[]),
  public.remove_message(text, uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.exchange_beat(text, integer, integer, jsonb, uuid[], uuid[]),
  public.remove_message(text, uuid, uuid)
to service_role;
