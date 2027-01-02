create table public.plans (
  thread_id text not null references public.threads (id),
  version integer not null check (version > 0),
  owner_id uuid not null references auth.users (id),
  spec jsonb not null check (jsonb_typeof(spec) = 'object'),
  html text not null check (octet_length(html) < 262144),
  sha256 text not null,
  summary text not null check (btrim(summary) <> ''),
  sections jsonb not null check (jsonb_typeof(sections) = 'array'),
  created_by_kind text not null check (created_by_kind in ('owner', 'bot', 'system')),
  created_by_id uuid references public.clients (id),
  created_at timestamptz not null default clock_timestamp(),
  primary key (thread_id, version),
  unique (thread_id, version, sha256),
  constraint plans_creator check ((created_by_kind = 'bot') = (created_by_id is not null)),
  constraint plans_hash check (
    sha256 = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(html, 'UTF8')), 'hex')
  )
);

alter table public.threads
  add constraint threads_latest_plan foreign key (id, latest_plan_version, latest_plan_sha256)
    references public.plans (thread_id, version, sha256),
  add constraint threads_approved_plan foreign key (id, approved_plan_version, approved_plan_sha256)
    references public.plans (thread_id, version, sha256);

alter table public.audit_log
  add constraint audit_log_plan foreign key (thread_id, plan_version, plan_sha256)
    references public.plans (thread_id, version, sha256);

alter table public.plans enable row level security;

create policy plans_owner on public.plans for select to authenticated
  using (owner_id = (select auth.uid()) and (select private.passkey_within(interval '7 days')));

revoke all on table public.plans from public, anon, authenticated, service_role;
grant select on table public.plans to authenticated, service_role;

create function public.submit_plan(
  p_thread_id text,
  p_version integer,
  p_spec jsonb,
  p_html text,
  p_sha256 text,
  p_summary text,
  p_sections jsonb,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_state_version integer default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  before public.threads;
  after public.threads;
  plan_owner uuid;
begin
  if p_actor_kind is null or p_actor_kind not in ('owner', 'bot', 'system')
    or (p_actor_kind = 'bot') <> (p_actor_id is not null) then
    raise exception 'invalid_input';
  end if;

  select * into before from public.threads where id = p_thread_id for update;
  if not found or (p_actor_kind = 'bot' and before.client_id is distinct from p_actor_id) then
    raise exception 'not_found';
  end if;

  if p_actor_kind = 'system'
    and (before.state <> 'running' or p_state_version is distinct from before.state_version) then
    raise exception 'version_conflict' using detail = before.state;
  end if;

  if before.state not in ('queued', 'running') and before.waiting_for is distinct from 'approval' then
    raise exception 'invalid_state' using detail = before.state;
  end if;

  if p_version is distinct from coalesce(before.latest_plan_version, 0) + 1 then
    raise exception 'version_conflict' using detail = before.state;
  end if;

  plan_owner := coalesce(
    (select owner_id from public.clients where id = before.client_id),
    (select owner_id from public.projects where id = before.project_id)
  );
  if plan_owner is null then
    raise exception 'invalid_input' using detail = before.state;
  end if;

  insert into public.plans
    (thread_id, version, owner_id, spec, html, sha256, summary, sections, created_by_kind, created_by_id)
  values
    (before.id, p_version, plan_owner, p_spec, p_html, p_sha256, p_summary, p_sections,
     p_actor_kind, p_actor_id);

  update public.threads set
    state = 'waiting',
    state_version = before.state_version + 1,
    waiting_for = 'approval',
    latest_plan_version = p_version,
    latest_plan_sha256 = p_sha256,
    approved_plan_version = null,
    approved_plan_sha256 = null,
    updated_at = pg_catalog.clock_timestamp()
  where id = before.id
  returning * into after;

  delete from public.thread_runs where thread_id = before.id;

  perform public.record_thread_change(
    after, 'propose', before.state, p_actor_kind, p_actor_id,
    pg_catalog.jsonb_build_object('plan_version', p_version, 'plan_sha256', p_sha256)
  );
  return after;
end;
$$;

revoke all on function public.submit_plan(text, integer, jsonb, text, text, text, jsonb, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.submit_plan(text, integer, jsonb, text, text, text, jsonb, text, uuid, integer)
  to service_role;

create or replace function public.decide_plan(
  p_owner text,
  p_client_id uuid,
  p_client_name text,
  p_thread_id text,
  p_plan_version integer,
  p_plan_sha256 text,
  p_decision text,
  p_note text,
  p_comments jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread record;
  changed record;
  used_delegation uuid;
  delegated_project text;
  is_bot boolean := p_client_id is not null;
begin
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_input';
  end if;

  select client_id, project_id into thread from public.threads where id = p_thread_id;
  if not found or (is_bot and thread.client_id is distinct from p_client_id) then
    raise exception 'not_found';
  end if;

  if is_bot then
    used_delegation := public.active_delegation(thread.project_id, p_client_id);
    if used_delegation is null then
      raise exception 'not_delegated';
    end if;
    if exists (
      select 1 from public.plans
      where thread_id = p_thread_id
        and version = p_plan_version
        and created_by_kind = 'bot'
        and created_by_id = p_client_id
    ) then
      raise exception 'own_plan';
    end if;
    select project_name into delegated_project from public.delegations where id = used_delegation;
  end if;

  select state, state_version into strict changed
  from public.transition_thread(
    p_thread_id => p_thread_id,
    p_action => case p_decision when 'approved' then 'approve' else 'request_changes' end,
    p_actor_kind => case when is_bot then 'bot' else 'owner' end,
    p_actor_id => p_client_id,
    p_detail => pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'plan_version', p_plan_version,
      'plan_sha256', p_plan_sha256,
      'delegation_id', used_delegation,
      'note', p_note,
      'comments', p_comments
    ))
  );

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, delegation_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, plan_version, plan_sha256, note)
  values
    (p_decision,
     case when is_bot then 'bot' else 'owner' end,
     coalesce(p_client_id::text, p_owner),
     case when is_bot then p_client_name else p_owner end,
     case when is_bot then p_owner end,
     used_delegation, thread.project_id, delegated_project,
     p_client_id, p_client_name, p_thread_id, thread.client_id, p_plan_version, p_plan_sha256, p_note);

  return pg_catalog.jsonb_build_object(
    'state', changed.state,
    'state_version', changed.state_version,
    'delegation_id', used_delegation
  );
end;
$$;

create or replace function public.queue_thread_webhook()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.enqueue_webhook(
    t.client_id, t.id, t.title, t.state, t.waiting_for, t.state_version,
    public.active_delegation(t.project_id, t.client_id) is not null
      and not (h.action = 'propose' and h.actor_kind = 'bot' and h.actor_id = t.client_id),
    h.actor_kind = 'bot' and h.actor_id = t.client_id
  )
  from public.threads t
  join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
  where t.id = new.thread_id and t.state_version = new.state_version;
  return null;
end;
$$;
