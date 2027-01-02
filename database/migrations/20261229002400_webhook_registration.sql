alter table public.webhook_endpoints alter column routine_key_sealed drop not null;

alter table public.webhook_outbox
  drop constraint webhook_outbox_type_check,
  add constraint webhook_outbox_type_check check (type in (
    'plan.ready', 'approval.needed', 'input.needed', 'thread.finished', 'thread.failed', 'thread.canceled'
  ));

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
  event_id text;
begin
  event_type := case
    when new_state = 'waiting' and new_waiting_for = 'approval' and bot_may_approve then 'plan.ready'
    when new_state = 'waiting' and new_waiting_for = 'approval' then 'approval.needed'
    when new_state = 'waiting' and new_waiting_for = 'reply' then 'input.needed'
    when new_state = 'done' then 'thread.finished'
    when new_state = 'canceled' and not canceled_by_owner_bot then 'thread.canceled'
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
