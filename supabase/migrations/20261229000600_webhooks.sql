create table public.webhook_endpoints (
  bot_id uuid primary key,
  url text not null check (url like 'https://%'),
  routine_key_sealed text not null,
  signing_secret_sealed text not null,
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create table public.webhook_outbox (
  id text primary key default 'evt_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
  bot_id uuid not null,
  type text not null check (type in ('plan.ready', 'approval.needed', 'input.needed', 'thread.finished', 'thread.failed')),
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  thread_id text not null,
  thread_title text,
  thread_state text not null check (thread_state in ('waiting', 'done', 'failed', 'canceled')),
  waiting_for text check (waiting_for in ('approval', 'reply')),
  state_version integer not null,
  delivery text not null default 'pending' check (delivery in ('pending', 'delivered', 'undelivered')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  next_attempt_at timestamptz not null default pg_catalog.clock_timestamp(),
  last_status integer,
  last_error text,
  settled_at timestamptz,
  unique (thread_id, state_version)
);

create index webhook_outbox_due on public.webhook_outbox (next_attempt_at) where delivery = 'pending';
create index webhook_outbox_undelivered on public.webhook_outbox (occurred_at desc) where delivery = 'undelivered';

alter table public.webhook_endpoints enable row level security;
alter table public.webhook_outbox enable row level security;

revoke all on table public.webhook_endpoints, public.webhook_outbox from public, anon, authenticated;
grant select, insert, update, delete on table public.webhook_endpoints, public.webhook_outbox to service_role;

create function public.enqueue_webhook(
  owner_bot_id uuid,
  changed_thread_id text,
  title text,
  new_state text,
  new_waiting_for text,
  new_state_version integer,
  bot_may_approve boolean default false,
  canceled_by_owner_bot boolean default false
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  event_type text;
  event_id text;
begin
  event_type := case
    when new_state = 'waiting' and new_waiting_for = 'approval' and bot_may_approve then 'plan.ready'
    when new_state = 'waiting' and new_waiting_for = 'approval' then 'approval.needed'
    when new_state = 'waiting' and new_waiting_for = 'reply' then 'input.needed'
    when new_state = 'done' then 'thread.finished'
    when new_state = 'canceled' and not canceled_by_owner_bot then 'thread.finished'
    when new_state = 'failed' then 'thread.failed'
  end;

  if event_type is null
    or not exists (select 1 from public.webhook_endpoints where bot_id = owner_bot_id)
  then
    return null;
  end if;

  insert into public.webhook_outbox (bot_id, type, thread_id, thread_title, thread_state, waiting_for, state_version)
  values (
    owner_bot_id,
    event_type,
    changed_thread_id,
    title,
    new_state,
    case when new_state = 'waiting' then new_waiting_for end,
    new_state_version
  )
  on conflict (thread_id, state_version) do nothing
  returning id into event_id;

  return event_id;
end;
$$;

create function public.claim_webhooks(max_events integer)
returns table (
  id text,
  bot_id uuid,
  type text,
  occurred_at timestamptz,
  thread_id text,
  thread_title text,
  thread_state text,
  waiting_for text,
  state_version integer,
  attempt integer,
  url text,
  routine_key_sealed text,
  signing_secret_sealed text
)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  update public.webhook_outbox o
  set delivery = 'undelivered',
      last_error = case when o.attempts >= 5 then 'interrupted' else 'endpoint_removed' end,
      settled_at = pg_catalog.clock_timestamp()
  where o.delivery = 'pending'
    and o.next_attempt_at <= pg_catalog.clock_timestamp()
    and (
      o.attempts >= 5
      or not exists (select 1 from public.webhook_endpoints e where e.bot_id = o.bot_id)
    );

  return query
  with due as (
    select o.id
    from public.webhook_outbox o
    where o.delivery = 'pending'
      and o.attempts < 5
      and o.next_attempt_at <= pg_catalog.clock_timestamp()
    order by o.next_attempt_at
    limit max_events
    for update skip locked
  ),
  claimed as (
    update public.webhook_outbox o
    set attempts = o.attempts + 1,
        next_attempt_at = pg_catalog.clock_timestamp() + interval '2 minutes'
    from due
    where o.id = due.id
    returning o.*
  )
  select c.id, c.bot_id, c.type, c.occurred_at, c.thread_id, c.thread_title, c.thread_state,
    c.waiting_for, c.state_version, c.attempts, e.url, e.routine_key_sealed, e.signing_secret_sealed
  from claimed c
  join public.webhook_endpoints e on e.bot_id = c.bot_id;
end;
$$;

create function public.settle_webhook(
  event_id text,
  settled_attempt integer,
  accepted boolean,
  response_status integer,
  failure text
)
returns text
language sql
security invoker
set search_path = ''
as $$
  update public.webhook_outbox
  set delivery = case
        when accepted then 'delivered'
        when attempts >= 5 then 'undelivered'
        else 'pending'
      end,
      next_attempt_at = pg_catalog.clock_timestamp() + case attempts
        when 1 then interval '5 minutes'
        when 2 then interval '15 minutes'
        when 3 then interval '1 hour'
        else interval '6 hours'
      end,
      last_status = response_status,
      last_error = failure,
      settled_at = case when accepted or attempts >= 5 then pg_catalog.clock_timestamp() end
  where id = event_id
    and attempts = settled_attempt
    and delivery = 'pending'
  returning delivery;
$$;

revoke all on function public.enqueue_webhook(uuid, text, text, text, text, integer, boolean, boolean) from public, anon, authenticated;
revoke all on function public.claim_webhooks(integer) from public, anon, authenticated;
revoke all on function public.settle_webhook(text, integer, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.enqueue_webhook(uuid, text, text, text, text, integer, boolean, boolean) to service_role;
grant execute on function public.claim_webhooks(integer) to service_role;
grant execute on function public.settle_webhook(text, integer, boolean, integer, text) to service_role;
