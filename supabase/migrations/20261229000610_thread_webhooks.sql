alter table public.webhook_endpoints
  add foreign key (bot_id) references public.clients (id);

create function public.queue_thread_webhook()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.enqueue_webhook(
    t.client_id, t.id, t.title, t.state, t.waiting_for, t.state_version,
    false,
    h.actor_kind = 'bot' and h.actor_id = t.client_id
  )
  from public.threads t
  join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
  where t.id = new.thread_id and t.state_version = new.state_version;
  return null;
end;
$$;

revoke all on function public.queue_thread_webhook() from public, anon, authenticated;

create trigger queue_thread_webhook after insert on public.thread_events
for each row execute function public.queue_thread_webhook();
