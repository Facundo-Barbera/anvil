-- The audit log named its person only by email. The address of a row wins over the owner of its thread, so that every
-- list has the rows it had: test threads that moved to the test person left theirs behind.
alter table public.audit_log add column owner_id uuid references auth.users (id);

create function private.person_with_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from auth.users where lower(email) = lower(p_email) and not is_sso_user limit 1;
$$;
revoke all on function private.person_with_email(text) from public, anon, authenticated, service_role;

create function private.audit_owner(entry public.audit_log)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    private.person_with_email(coalesce(entry.on_behalf_of, entry.actor_id)),
    (select owner_id from public.threads where id = entry.thread_id),
    (select owner_id from public.recipe_runs where id = entry.recipe_run_id),
    (select owner_id from public.clients where id = entry.client_id),
    (select owner_id from public.projects where id = entry.project_id)
  );
$$;
revoke all on function private.audit_owner(public.audit_log) from public, anon, authenticated, service_role;

update public.audit_log entry set owner_id = private.audit_owner(entry);

create function private.name_audit_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.owner_id := coalesce(new.owner_id, private.audit_owner(new));
  return new;
end;
$$;
revoke all on function private.name_audit_owner() from public, anon, authenticated, service_role;
create trigger name_audit_owner before insert on public.audit_log
for each row execute function private.name_audit_owner();

create index audit_log_owner on public.audit_log (owner_id, id desc);
