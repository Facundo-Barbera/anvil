-- A plan belongs to whoever its thread belongs to. A thread that a person starts without a project has no other owner.
create or replace function public.submit_plan(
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

  insert into public.plans
    (thread_id, version, owner_id, spec, html, sha256, summary, sections, created_by_kind, created_by_id)
  values
    (before.id, p_version, before.owner_id, p_spec, p_html, p_sha256, p_summary, p_sections,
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
