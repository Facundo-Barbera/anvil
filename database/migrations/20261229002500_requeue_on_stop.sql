create or replace function public.transition_thread(
  p_thread_id text,
  p_action text,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_expected_version integer default null,
  p_detail jsonb default '{}'
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  before public.threads;
  after public.threads;
  allowed_from text[];
begin
  if p_actor_kind is null or p_actor_kind not in ('owner', 'bot', 'system')
    or (p_actor_kind = 'bot') <> (p_actor_id is not null)
    or p_detail is null or jsonb_typeof(p_detail) <> 'object' then
    raise exception 'invalid_input';
  end if;

  select * into before from public.threads where id = p_thread_id for update;
  if not found or (p_actor_kind = 'bot' and before.client_id is distinct from p_actor_id) then
    raise exception 'not_found';
  end if;

  if p_expected_version <> before.state_version then
    raise exception 'version_conflict' using detail = before.state;
  end if;

  allowed_from := case p_action
    when 'start' then array['queued']
    when 'ask' then array['running']
    when 'propose' then array['running']
    when 'finish' then array['running']
    when 'fail' then array['running']
    when 'requeue' then array['running']
    when 'reply' then array['waiting', 'done', 'failed']
    when 'approve' then array['waiting']
    when 'request_changes' then array['waiting']
    when 'cancel' then array['queued', 'running', 'waiting']
  end;
  if allowed_from is null then
    raise exception 'invalid_input' using detail = before.state;
  end if;

  if (p_action in ('start', 'ask', 'propose', 'finish', 'fail', 'requeue') and p_actor_kind <> 'system')
    or (p_action in ('reply', 'approve', 'request_changes') and p_actor_kind = 'system') then
    raise exception 'actor_not_allowed' using detail = before.state;
  end if;

  if before.state <> all (allowed_from) then
    raise exception 'invalid_state' using detail = before.state;
  end if;

  if p_action = 'reply' then
    if before.waiting_for = 'approval' then
      raise exception 'approval_pending' using detail = before.state;
    end if;
    if btrim(coalesce(p_detail ->> 'message', '')) = '' then
      raise exception 'invalid_input' using detail = before.state;
    end if;
  end if;

  if p_action in ('approve', 'request_changes') then
    if before.waiting_for <> 'approval' then
      raise exception 'invalid_state' using detail = before.state;
    end if;
    if p_actor_kind = 'bot' and p_detail ->> 'delegation_id' is null then
      raise exception 'not_delegated' using detail = before.state;
    end if;
    if p_detail ->> 'plan_version' is distinct from before.latest_plan_version::text
      or p_detail ->> 'plan_sha256' is distinct from before.latest_plan_sha256 then
      raise exception 'stale_plan' using detail = before.state;
    end if;
  end if;

  if p_action = 'propose'
    and coalesce((p_detail ->> 'plan_version')::integer, 0) <= coalesce(before.latest_plan_version, 0) then
    raise exception 'invalid_input' using detail = before.state;
  end if;

  after := before;
  after.state := case p_action
    when 'start' then 'running'
    when 'ask' then 'waiting'
    when 'propose' then 'waiting'
    when 'finish' then 'done'
    when 'fail' then 'failed'
    when 'cancel' then 'canceled'
    else 'queued'
  end;
  after.waiting_for := case p_action when 'ask' then 'reply' when 'propose' then 'approval' end;
  after.question := case when p_action = 'ask' then p_detail ->> 'question' end;
  if p_action = 'propose' then
    after.latest_plan_version := (p_detail ->> 'plan_version')::integer;
    after.latest_plan_sha256 := p_detail ->> 'plan_sha256';
  elsif p_action = 'approve' then
    after.approved_plan_version := before.latest_plan_version;
    after.approved_plan_sha256 := before.latest_plan_sha256;
  end if;
  after.response := case when p_action = 'finish' then p_detail ->> 'response' end;
  after.outputs := case when p_action = 'finish' then coalesce(p_detail -> 'outputs', '{}') else '{}' end;
  after.failure := case when p_action = 'fail' then p_detail -> 'failure' end;

  update public.threads set
    state = after.state,
    state_version = before.state_version + 1,
    waiting_for = after.waiting_for,
    question = after.question,
    latest_plan_version = after.latest_plan_version,
    latest_plan_sha256 = after.latest_plan_sha256,
    approved_plan_version = after.approved_plan_version,
    approved_plan_sha256 = after.approved_plan_sha256,
    response = after.response,
    outputs = after.outputs,
    failure = after.failure,
    updated_at = clock_timestamp()
  where id = before.id
  returning * into after;

  perform public.record_thread_change(
    after, p_action, before.state, p_actor_kind, p_actor_id, p_detail
  );
  return after;
end;
$$;

create or replace function public.take_turn(p_thread_id text, p_state_version integer)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  if exists (select 1 from public.dispatch_hold where until > pg_catalog.clock_timestamp()) then
    return;
  end if;

  select * into thread from public.threads where id = p_thread_id for update;
  if not found or thread.state <> 'queued' or thread.state_version <> p_state_version then
    return;
  end if;

  if (
    select m.state in ('stopping', 'stopped') from public.machines m
    where m.thread_id = p_thread_id
    order by m.started_at desc
    limit 1
  ) then
    return;
  end if;

  insert into public.thread_runs (thread_id, state_version, attempts, heartbeat_at)
  values (p_thread_id, p_state_version + 1, 1, pg_catalog.clock_timestamp())
  on conflict (thread_id) do update set
    state_version = excluded.state_version,
    reserved_until = null,
    retry_at = null,
    heartbeat_at = excluded.heartbeat_at;

  thread := public.transition_thread(p_thread_id, 'start', 'system');
  return next thread;
end;
$$;

create function public.record_stop(p_machine_id text, p_thread_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  select * into thread from public.threads where id = p_thread_id for update;

  perform public.record_machines(
    (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', m.id, 'thread_id', m.thread_id, 'runs_on', m.runs_on,
        'state', 'stopping', 'started_at', m.started_at
      ))
      from public.machines m
      where m.id = p_machine_id and m.state in ('starting', 'running')
    ),
    pg_catalog.clock_timestamp()
  );

  if thread.state is distinct from 'running' then
    return false;
  end if;

  perform public.transition_thread(p_thread_id, 'requeue', 'system');
  delete from public.thread_runs where thread_id = p_thread_id;
  return true;
end;
$$;

revoke all on function public.record_stop(text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_stop(text, text) to service_role;
