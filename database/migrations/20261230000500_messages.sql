-- What people and bots write to a thread. A message stays undelivered until the worker saw it in the stored
-- conversation, so it survives a turn that ends and a machine that is lost.
create table public.thread_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id text not null references public.threads (id),
  message text not null check (btrim(message) <> ''),
  model text,
  attachments jsonb not null default '[]' check (jsonb_typeof(attachments) = 'array'),
  actor_kind text not null check (actor_kind in ('owner', 'bot')),
  actor_id uuid,
  idempotency_key text check (btrim(idempotency_key) <> ''),
  sent_version integer not null,
  offered_at timestamptz,
  delivered_at timestamptz,
  delivered_version integer,
  created_at timestamptz not null default clock_timestamp(),
  unique (thread_id, idempotency_key),
  check ((actor_kind = 'bot') = (actor_id is not null)),
  check ((delivered_at is null) = (delivered_version is null))
);

create index thread_messages_thread on public.thread_messages (thread_id, created_at);

alter table public.thread_messages enable row level security;
revoke all on table public.thread_messages from public, anon, authenticated, service_role;
grant select on table public.thread_messages to service_role;

-- Queues the next turn of a thread that has undelivered messages, in the name of whoever wrote the first one.
create function public.continue_thread(p_thread_id text)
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
  where thread_id = p_thread_id and delivered_at is null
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

-- A thread takes messages in every state but two: canceled is final, and a proposal needs a decision.
create function public.send_message(
  p_thread_id text,
  p_message text,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_model text default null,
  p_attachments jsonb default '[]',
  p_idempotency_key text default null
)
returns public.thread_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  sent public.thread_messages;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if not found or (p_actor_kind = 'bot' and thread.client_id is distinct from p_actor_id) then
    raise exception 'not_found';
  end if;

  select * into sent from public.thread_messages
  where thread_id = p_thread_id and idempotency_key = p_idempotency_key;
  if found then
    if (sent.message, sent.actor_kind, sent.actor_id) is distinct from (p_message, p_actor_kind, p_actor_id) then
      raise exception 'idempotency_conflict' using detail = thread.state;
    end if;
    return sent;
  end if;

  if thread.waiting_for = 'approval' then
    raise exception 'approval_pending' using detail = thread.state;
  elsif thread.state = 'canceled' then
    raise exception 'invalid_state' using detail = thread.state;
  end if;

  insert into public.thread_messages
    (thread_id, message, model, attachments, actor_kind, actor_id, idempotency_key, sent_version)
  values
    (p_thread_id, p_message, p_model, p_attachments, p_actor_kind, p_actor_id, p_idempotency_key, thread.state_version)
  returning * into sent;

  if thread.state in ('queued', 'running') then
    update public.threads set updated_at = pg_catalog.clock_timestamp() where id = p_thread_id;
  else
    perform public.continue_thread(p_thread_id);
  end if;
  return sent;
end;
$$;

-- What a turn left undelivered starts the next one, in the transaction that ends it. After a failure only messages
-- written during that turn do, so that a turn that always fails does not start forever, and none do after a stop.
create function public.continue_after_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.thread_messages
    where thread_id = new.thread_id and delivered_at is null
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

create trigger continue_after_turn after insert on public.thread_history
for each row when (new.action in ('finish', 'propose', 'fail'))
execute function public.continue_after_turn();

-- Records what the worker saw in the conversation, and hands it what is still undelivered. A message that was
-- already handed out may be in the conversation, so the worker looks for it there before the agent gets it again.
create function public.exchange_messages(p_thread_id text, p_state_version integer, p_delivered uuid[] default '{}')
returns setof public.thread_messages
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.threads where id = p_thread_id for update;

  update public.thread_messages
  set delivered_at = pg_catalog.clock_timestamp(), delivered_version = p_state_version
  where thread_id = p_thread_id and id = any (p_delivered) and delivered_at is null;

  return query
  with open as (
    select m.* from public.thread_messages m
    join public.threads t on t.id = m.thread_id
    where m.thread_id = p_thread_id and m.delivered_at is null
      and t.state = 'running' and t.state_version = p_state_version
  ), handed as (
    update public.thread_messages m set offered_at = pg_catalog.clock_timestamp()
    from open where m.id = open.id and m.offered_at is null
  )
  select * from open order by created_at;
end;
$$;

revoke all on function
  public.continue_thread(text),
  public.send_message(text, text, text, uuid, text, jsonb, text),
  public.continue_after_turn(),
  public.exchange_messages(text, integer, uuid[])
from public, anon, authenticated, service_role;

grant execute on function
  public.send_message(text, text, text, uuid, text, jsonb, text),
  public.exchange_messages(text, integer, uuid[])
to service_role;
