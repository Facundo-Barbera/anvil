-- An approved plan can run as a flow. Its thread then has nothing left to do, so the same decision ends it with an answer
-- that says so. Without p_hand_over the thread goes on with the work, as before.
drop function public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb);

create function public.decide_plan(
  p_owner text,
  p_client_id uuid,
  p_client_name text,
  p_thread_id text,
  p_plan_version integer,
  p_plan_sha256 text,
  p_decision text,
  p_note text,
  p_comments jsonb,
  p_hand_over text default null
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
      'comments', p_comments,
      'handed_over', case when p_hand_over is not null then true end
    ))
  );

  -- Nobody sees the thread in between, so no machine starts for it.
  if p_decision = 'approved' and p_hand_over is not null then
    perform public.transition_thread(p_thread_id => p_thread_id, p_action => 'start', p_actor_kind => 'system');
    select state, state_version into strict changed
    from public.transition_thread(
      p_thread_id => p_thread_id, p_action => 'finish', p_actor_kind => 'system',
      p_detail => pg_catalog.jsonb_build_object('response', p_hand_over)
    );
  end if;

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

revoke all on function public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb, text)
from public, anon, authenticated;
grant execute on function public.decide_plan(text, uuid, text, text, integer, text, text, text, jsonb, text)
to service_role;

-- The runs of a plan are found by the input that says which plan a flow was made from.
create index recipe_runs_of_plans on public.recipe_runs ((inputs -> 'plan' ->> 'thread_id'), created_at desc)
where inputs -> 'plan' ->> 'thread_id' is not null;
