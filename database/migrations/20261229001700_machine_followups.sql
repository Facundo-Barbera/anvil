alter table public.notices add column emailed_at timestamptz;

grant update (emailed_at) on table public.notices to service_role;

alter table public.audit_log
  drop constraint audit_log_action_check,
  drop constraint audit_log_subject,
  add constraint audit_log_action_check check (action in (
    'approved', 'changes_requested', 'delegated', 'revoked',
    'write_granted', 'write_revoked', 'write_started', 'write_published',
    'token_issued', 'token_revoked', 'machine_delete_requested'
  )),
  add constraint audit_log_subject check (
    action in ('approved', 'changes_requested')
      and thread_id is not null and plan_version is not null and plan_sha256 is not null
    or action in ('delegated', 'revoked')
      and actor_kind = 'owner' and delegation_id is not null and thread_id is null
    or action in ('write_granted', 'write_revoked')
      and actor_kind = 'owner' and write_grant_id is not null and thread_id is null
    or action in ('write_started', 'write_published')
      and thread_id is not null and repository is not null and branch is not null
    or action in ('token_issued', 'token_revoked')
      and actor_kind = 'owner' and client_id is not null and thread_id is null
    or action = 'machine_delete_requested'
      and actor_kind = 'owner' and thread_id is not null and note is not null
  );

create function public.request_machine_delete(p_owner text, p_thread_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  machine_id text;
begin
  select m.id into machine_id
  from public.machines m
  join public.threads t on t.id = m.thread_id
  where m.thread_id = p_thread_id
    and m.state = 'stopped'
    and exists (
      select 1 from public.notices n
      where n.thread_id = t.id and n.state_version = t.state_version and n.kind = 'save_failed'
    )
  order by m.started_at desc
  limit 1
  for update of t;
  if not found then
    return null;
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, note)
  select 'machine_delete_requested', 'owner', p_owner, p_owner, t.project_id, p.name,
    t.client_id, c.name, t.id, t.client_id, 'Machine ' || machine_id
  from public.threads t
  left join public.projects p on p.id = t.project_id
  left join public.clients c on c.id = t.client_id
  where t.id = p_thread_id;

  return machine_id;
end;
$$;

create function public.forget_machine(p_id text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.machines set
    state = 'destroyed',
    destroyed_at = pg_catalog.clock_timestamp(),
    observed_at = pg_catalog.clock_timestamp(),
    stopped_at = coalesce(stopped_at, pg_catalog.clock_timestamp()),
    desktop_open = false
  where id = p_id and state <> 'destroyed';
$$;

revoke all on function
  public.request_machine_delete(text, text),
  public.forget_machine(text)
from public, anon, authenticated, service_role;

grant execute on function
  public.request_machine_delete(text, text),
  public.forget_machine(text)
to service_role;
