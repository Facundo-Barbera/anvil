create table public.threads (
  id text primary key default 'thr_' || replace(gen_random_uuid()::text, '-', ''),
  client_id uuid,
  project_id uuid,
  title text not null check (btrim(title) <> ''),
  prompt text not null check (btrim(prompt) <> ''),
  profile text not null check (profile in ('code', 'devserver')),
  repository text check (repository ~ '^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$'),
  access text not null default 'none' check (access in ('none', 'read', 'write')),
  ask_first boolean not null default false,
  delivery jsonb check (jsonb_typeof(delivery) = 'object'),
  model text,
  idempotency_key text check (btrim(idempotency_key) <> ''),
  state text not null default 'queued'
    check (state in ('queued', 'running', 'waiting', 'done', 'failed', 'canceled')),
  state_version integer not null default 1 check (state_version > 0),
  waiting_for text check (waiting_for in ('approval', 'reply')),
  question text check (btrim(question) <> ''),
  latest_plan_version integer check (latest_plan_version > 0),
  latest_plan_sha256 text check (latest_plan_sha256 ~ '^[0-9a-f]{64}$'),
  approved_plan_version integer,
  approved_plan_sha256 text,
  response text check (btrim(response) <> ''),
  outputs jsonb not null default '{}' check (jsonb_typeof(outputs) = 'object'),
  failure jsonb,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint threads_waiting check ((state = 'waiting') = (waiting_for is not null)),
  constraint threads_question check ((waiting_for is not distinct from 'reply') = (question is not null)),
  constraint threads_plan check (
    (waiting_for is distinct from 'approval' or latest_plan_version is not null)
    and (latest_plan_version is null) = (latest_plan_sha256 is null)
    and (approved_plan_version is null) = (approved_plan_sha256 is null)
    and (approved_plan_version is null or approved_plan_version <= latest_plan_version)
  ),
  constraint threads_response check ((state = 'done') = (response is not null)),
  constraint threads_outputs check (state = 'done' or outputs = '{}'),
  constraint threads_failure check (
    (state = 'failed') = (failure is not null)
    and (failure is null or (
      jsonb_typeof(failure -> 'code') is not distinct from 'string'
      and jsonb_typeof(failure -> 'message') is not distinct from 'string'
    ))
  )
);

create unique index threads_idempotency on public.threads (client_id, idempotency_key)
  nulls not distinct where idempotency_key is not null;
create index threads_state_created_at on public.threads (state, created_at);
create index threads_client_created_at on public.threads (client_id, created_at);

create table public.thread_history (
  thread_id text not null references public.threads (id),
  state_version integer not null,
  action text not null,
  from_state text,
  to_state text not null,
  actor_kind text not null check (actor_kind in ('owner', 'bot', 'system')),
  actor_id uuid,
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key (thread_id, state_version),
  check ((actor_kind = 'bot') = (actor_id is not null))
);

create table public.thread_events (
  seq bigint generated always as identity primary key,
  id text not null unique default 'evt_' || replace(gen_random_uuid()::text, '-', ''),
  thread_id text not null,
  state_version integer not null,
  type text not null,
  thread jsonb not null,
  occurred_at timestamptz not null default clock_timestamp(),
  unique (thread_id, state_version),
  foreign key (thread_id, state_version) references public.thread_history (thread_id, state_version)
);

alter table public.threads enable row level security;
alter table public.thread_history enable row level security;
alter table public.thread_events enable row level security;

revoke all on table public.threads, public.thread_history, public.thread_events
  from public, anon, authenticated, service_role;
revoke all on sequence public.thread_events_seq_seq
  from public, anon, authenticated, service_role;
grant select on table public.threads, public.thread_history, public.thread_events to service_role;

create function public.record_thread_change(
  changed public.threads, action text, from_state text, actor_kind text, actor_id uuid, detail jsonb
)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.thread_history
    (thread_id, state_version, action, from_state, to_state, actor_kind, actor_id, detail)
  values
    (changed.id, changed.state_version, action, from_state, changed.state, actor_kind, actor_id, detail);

  insert into public.thread_events (thread_id, state_version, type, thread)
  values (changed.id, changed.state_version, 'thread.' || changed.state, jsonb_build_object(
    'id', changed.id,
    'title', changed.title,
    'state', changed.state,
    'waiting_for', changed.waiting_for,
    'state_version', changed.state_version
  ));
$$;

create function public.create_thread(
  p_prompt text,
  p_profile text,
  p_client_id uuid default null,
  p_project_id uuid default null,
  p_title text default null,
  p_access text default 'none',
  p_ask_first boolean default false,
  p_model text default null,
  p_idempotency_key text default null,
  p_repository text default null,
  p_delivery jsonb default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  new_title text := coalesce(p_title, left(split_part(btrim(p_prompt, E' \t\r\n'), E'\n', 1), 80));
begin
  insert into public.threads
    (client_id, project_id, title, prompt, profile, access, ask_first, model, idempotency_key,
     repository, delivery)
  values
    (p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model, p_idempotency_key,
     p_repository, p_delivery)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;

    if (created.project_id, created.title, created.prompt, created.profile,
        created.access, created.ask_first, created.model, created.repository, created.delivery)
      is distinct from
       (p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
        p_repository, p_delivery) then
      raise exception 'idempotency_conflict' using detail = created.state;
    end if;
    return created;
  end if;

  perform public.record_thread_change(
    created, 'create', null,
    case when p_client_id is null then 'owner' else 'bot' end, p_client_id, '{}'
  );
  return created;
end;
$$;

create function public.transition_thread(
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
    when 'reply' then array['waiting', 'done', 'failed']
    when 'approve' then array['waiting']
    when 'request_changes' then array['waiting']
    when 'cancel' then array['queued', 'running', 'waiting']
  end;
  if allowed_from is null then
    raise exception 'invalid_input' using detail = before.state;
  end if;

  if (p_action in ('start', 'ask', 'propose', 'finish', 'fail') and p_actor_kind <> 'system')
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

revoke all on function public.record_thread_change(public.threads, text, text, text, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.transition_thread(text, text, text, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb)
  to service_role;
grant execute on function public.transition_thread(text, text, text, uuid, integer, jsonb)
  to service_role;
