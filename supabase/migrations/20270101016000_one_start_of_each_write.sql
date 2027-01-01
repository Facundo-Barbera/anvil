-- A delivery is tried again until it is out, and every try said again that the write started. Now the same commit in the
-- same turn, to the same branch and with the same grant, is one write. Earlier rows stay as they are.
alter table public.audit_log
  add column thread_version integer,
  add column commit text;

create unique index audit_log_write_started on public.audit_log (thread_id, thread_version, commit, branch, write_grant_id)
  nulls not distinct
  where action = 'write_started' and commit is not null;

-- As before, and a write that already started gives its row again. What a thread may do is still checked every time. The
-- website before this names no commit, and then every call is a write. No website names p_owner any more.
drop function public.start_repository_write(text, text, text);
create function public.start_repository_write(p_thread_id text, p_branch text, p_commit text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  person text;
  used_grant uuid;
  write_id bigint;
begin
  select * into thread from public.threads where id = p_thread_id;
  if not found then
    raise exception 'not_found';
  end if;
  select lower(email) into strict person from auth.users where id = thread.owner_id;
  if thread.repository is null or thread.access <> 'write' then
    raise exception 'write_not_granted';
  end if;

  if thread.client_id is not null then
    used_grant := public.active_write_grant(thread.project_id, thread.client_id);
    if used_grant is null then
      raise exception 'write_not_granted';
    end if;
  end if;
  if exists (select 1 from public.recipe_runs where id = thread.recipe_run_id and state in ('queued', 'running', 'waiting'))
    and not public.recipe_may_write(thread.recipe_run_id) then
    raise exception 'write_not_granted';
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, repository, branch, thread_version, commit)
  select
    'write_started',
    case when thread.client_id is null then 'owner' else 'bot' end,
    coalesce(thread.client_id::text, person),
    coalesce(c.name, person),
    case when thread.client_id is not null then person end,
    used_grant, thread.project_id, p.name, thread.client_id, c.name,
    thread.id, thread.client_id, thread.repository, p_branch, thread.state_version, p_commit
  from (select 1) as one
  left join public.projects p on p.id = thread.project_id
  left join public.clients c on c.id = thread.client_id
  on conflict (thread_id, thread_version, commit, branch, write_grant_id) where action = 'write_started' and commit is not null
    do nothing
  returning id into write_id;

  if write_id is null then
    select id into strict write_id from public.audit_log
    where action = 'write_started' and thread_id = thread.id and thread_version = thread.state_version
      and commit = p_commit and branch = p_branch and write_grant_id is not distinct from used_grant;
  end if;

  return write_id;
end;
$$;
revoke all on function public.start_repository_write(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.start_repository_write(text, text, text) to service_role;
