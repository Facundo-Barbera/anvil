-- The model a turn began with. The one of its thread changes with every message that chooses, also with one that the
-- turn never gets. The website from before this writes it too, because the trigger does.
alter table public.claude_turns add column model text;

create or replace function private.claude_turn_starts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  account uuid := (select (private.claude_account_for(t)).id from public.threads t where t.id = new.thread_id);
begin
  if account is null then
    return null;
  end if;
  insert into public.claude_turns (thread_id, state_version, claude_account_id, started_at, model)
  values (new.thread_id, new.state_version, account, new.created_at, (select t.model from public.threads t where t.id = new.thread_id));
  update public.claude_accounts set last_used_at = new.created_at where id = account;
  return null;
end;
$$;

-- For the turns that run now. After a message that chose during the turn, only an earlier message can still tell.
update public.claude_turns w set model = case
    when exists (
      select 1 from public.thread_messages m
      where m.thread_id = w.thread_id and m.model is not null and m.created_at > w.started_at
    ) then (
      select m.model from public.thread_messages m
      where m.thread_id = w.thread_id and m.model is not null and m.created_at <= w.started_at
      order by m.created_at desc limit 1
    )
    else t.model
  end
from public.threads t
where t.id = w.thread_id and t.state = 'running' and t.state_version = w.state_version;

-- For a worker with a list of models of its own. p_models has the ids of those that it may not know, by name. Says which
-- of them the running turn was asked for and never called, although it called another in its place. Null when all is well.
-- One call proves that the worker knows the model. p_ended says that no more calls follow, so then a message that the
-- agent read needs no call after it to tell.
create function public.model_not_run(p_thread_id text, p_state_version integer, p_models jsonb, p_ended boolean)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with turn as (
    select w.* from public.claude_turns w join public.threads t on t.id = w.thread_id
    where w.thread_id = p_thread_id and w.state_version = p_state_version
      and t.state = 'running' and t.state_version = p_state_version
  ), chosen as (
    select model, started_at as since, started_at as written, false as by_message from turn
    union all
    select m.model, m.delivered_at, m.created_at, true
    from public.thread_messages m join turn on turn.thread_id = m.thread_id
    where m.delivered_version = p_state_version and m.model is not null and m.created_at > turn.started_at
  ), asked as (
    select p_models ->> model as id, since, by_message, pg_catalog.lead(since) over (order by since, written) as until from chosen
  ), calls as (
    select model, ended_at from public.model_calls
    where thread_id = p_thread_id and state_version = p_state_version and kind = 'call' and model is not null
  )
  select a.id from asked a
  where a.id is not null
    and not exists (select 1 from calls c where pg_catalog.starts_with(c.model, a.id))
    and (
      exists (select 1 from calls c where c.ended_at >= a.since and (a.until is null or c.ended_at < a.until))
      or p_ended and a.by_message and a.until is distinct from a.since
    )
  order by a.since desc
  limit 1;
$$;

revoke all on function public.model_not_run(text, integer, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.model_not_run(text, integer, jsonb, boolean) to service_role;
