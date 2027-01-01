-- A bot can have several endpoints. Each event has one row per endpoint, with the same id, and each row has its own tries.
do $$ begin lock table public.webhook_endpoints, public.webhook_outbox; end $$;

alter table public.webhook_endpoints
  add column id uuid not null default pg_catalog.gen_random_uuid(),
  add column name text check (name <> '' and name not like 'https://%');

-- The endpoint that a bot already has takes the id of the bot, so every event so far is already of its endpoint.
update public.webhook_endpoints set id = bot_id;

alter table public.webhook_endpoints
  drop constraint webhook_endpoints_pkey,
  add primary key (id),
  add constraint webhook_endpoints_url unique (bot_id, url),
  add constraint webhook_endpoints_name unique (bot_id, name);

-- Without a reference, because the events of an endpoint that was removed stay.
alter table public.webhook_outbox add column endpoint_id uuid;
update public.webhook_outbox set endpoint_id = bot_id;

alter table public.webhook_outbox
  alter column endpoint_id set not null,
  alter column id drop default,
  drop constraint webhook_outbox_pkey,
  add primary key (id, endpoint_id),
  drop constraint webhook_outbox_thread_id_state_version_key,
  add constraint webhook_outbox_thread unique (thread_id, state_version, endpoint_id),
  drop constraint webhook_outbox_recipe_run,
  add constraint webhook_outbox_recipe_run unique (recipe_run_id, state_version, endpoint_id);

create or replace function public.enqueue_webhook(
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
  event_id text := 'evt_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
  event_at timestamptz := pg_catalog.clock_timestamp();
begin
  event_type := case
    when new_state = 'waiting' and new_waiting_for = 'approval' and bot_may_approve then 'plan.ready'
    when new_state = 'waiting' and new_waiting_for = 'approval' then 'approval.needed'
    when new_state = 'waiting' and new_waiting_for = 'reply' then 'input.needed'
    when new_state = 'done' then 'thread.finished'
    when new_state = 'canceled' and not canceled_by_owner_bot then 'thread.canceled'
    when new_state = 'failed' then 'thread.failed'
  end;

  if event_type is null then
    return null;
  end if;

  insert into public.webhook_outbox
    (id, endpoint_id, bot_id, type, occurred_at, thread_id, thread_title, thread_state, waiting_for, state_version)
  select event_id, e.id, e.bot_id, event_type, event_at, changed_thread_id, title, new_state,
    case when new_state = 'waiting' then new_waiting_for end, new_state_version
  from public.webhook_endpoints e
  where e.bot_id = owner_bot_id
  on conflict do nothing;

  return case when found then event_id end;
end;
$$;

create or replace function public.queue_recipe_webhook(p_run public.recipe_runs, p_type text)
returns void
language sql
security definer
set search_path = ''
as $$
  with event as materialized (
    select 'evt_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') as id, pg_catalog.clock_timestamp() as at
  )
  insert into public.webhook_outbox
    (id, endpoint_id, bot_id, type, occurred_at, recipe_run_id, thread_title, thread_state, state_version)
  select event.id, e.id, e.bot_id, p_type, event.at, p_run.id, p_run.recipe, p_run.state, p_run.state_version
  from event, public.webhook_endpoints e
  where e.bot_id = p_run.bot_id
  on conflict do nothing;
$$;

drop function public.claim_webhooks(integer);

create function public.claim_webhooks(max_events integer)
returns table (
  id text,
  endpoint_id uuid,
  bot_id uuid,
  type text,
  occurred_at timestamptz,
  thread_id text,
  recipe_run_id text,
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
      or not exists (select 1 from public.webhook_endpoints e where e.id = o.endpoint_id)
    );

  return query
  with due as (
    select o.id, o.endpoint_id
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
    where o.id = due.id and o.endpoint_id = due.endpoint_id
    returning o.*
  )
  select c.id, c.endpoint_id, c.bot_id, c.type, c.occurred_at, c.thread_id, c.recipe_run_id, c.thread_title, c.thread_state,
    c.waiting_for, c.state_version, c.attempts, e.url, e.routine_key_sealed, e.signing_secret_sealed
  from claimed c
  join public.webhook_endpoints e on e.id = c.endpoint_id;
end;
$$;

drop function public.settle_webhook(text, integer, boolean, integer, text);

create function public.settle_webhook(
  event_id text,
  settled_attempt integer,
  accepted boolean,
  response_status integer,
  failure text,
  -- The website that runs until this release ends does not say it.
  settled_endpoint uuid default null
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
    and endpoint_id = coalesce(settled_endpoint, endpoint_id)
    and attempts = settled_attempt
    and delivery = 'pending'
  returning delivery;
$$;

revoke all on function
  public.claim_webhooks(integer),
  public.settle_webhook(text, integer, boolean, integer, text, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.claim_webhooks(integer),
  public.settle_webhook(text, integer, boolean, integer, text, uuid)
to service_role;
