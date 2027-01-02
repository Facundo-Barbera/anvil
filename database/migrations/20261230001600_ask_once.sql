-- A heartbeat was two requests, and a worker that waits asked three times before it even began to wait. One function
-- now does all of it, and says where the thread is. The functions it uses stay as they are for the earlier website.
-- Without p_delivered the messages are left alone.
create function public.exchange_beat(
  p_thread_id text, p_state_version integer, p_step integer default null, p_vitals jsonb default null, p_delivered uuid[] default null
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

-- When the turns that run were last looked at, and since when that happened without a gap. While the database is away no
-- worker can be heard, and that silence says nothing about the workers.
create table public.turn_watch (
  is_one boolean primary key default true check (is_one),
  looked_at timestamptz not null,
  steady_since timestamptz not null
);
alter table public.turn_watch enable row level security;

create or replace function public.fail_lost_turns(p_older_than interval)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  lost record;
  failed integer := 0;
  moment timestamptz := pg_catalog.clock_timestamp();
  steady timestamptz;
begin
  -- Nothing is written while nothing runs, so that the disk can rest.
  if not exists (select 1 from public.threads where state = 'running') then
    return 0;
  end if;
  insert into public.turn_watch as w (looked_at, steady_since) values (moment, moment)
  on conflict (is_one) do update set
    looked_at = moment,
    steady_since = case when w.looked_at < moment - interval '3 minutes' then moment else w.steady_since end
  returning w.steady_since into steady;

  for lost in
    select t.id, t.state_version, t.workflow_step, coalesce(latest.is_off, false) as is_off
    from public.threads t
    join public.thread_runs r on r.thread_id = t.id and r.state_version = t.state_version
    left join lateral (
      select m.state not in ('starting', 'running') as is_off
      from public.machines m where m.thread_id = t.id order by m.started_at desc limit 1
    ) latest on true
    where t.state = 'running'
      and case when latest.is_off then r.heartbeat_at < moment - interval '1 minute'
        else greatest(r.heartbeat_at, steady) < moment - p_older_than end
  loop
    if public.fail_turn(lost.id, lost.state_version, pg_catalog.jsonb_build_object(
      'code', 'machine_lost',
      'message', pg_catalog.format(
        case when lost.is_off then 'The machine went off during step %s and sent no reason.'
          else 'The machine stopped answering during step %s and sent no reason.' end, lost.workflow_step + 1)
    )) then
      failed := failed + 1;
    end if;
  end loop;
  return failed;
end;
$$;

revoke all on table public.turn_watch from public, anon, authenticated, service_role;
revoke all on function public.exchange_beat(text, integer, integer, jsonb, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.exchange_beat(text, integer, integer, jsonb, uuid[]) to service_role;
