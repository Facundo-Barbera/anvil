alter table public.audit_log
  drop constraint audit_log_action_check,
  drop constraint audit_log_subject,
  add constraint audit_log_action_check check (action in (
    'approved', 'changes_requested', 'delegated', 'revoked',
    'write_granted', 'write_revoked', 'write_started', 'write_published',
    'token_issued', 'token_revoked'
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
  );

create or replace function public.issue_client_token(target_client uuid, new_hash text, new_hint text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  client public.clients;
  expiry timestamptz;
begin
  if caller is null or caller_email is null or not private.passkey_within(interval '5 minutes') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  select * into client from public.clients where id = target_client and owner_id = caller for update;
  if not found then
    raise exception 'client_not_found' using errcode = 'P0002';
  end if;

  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where client_id = target_client and revoked_at is null;

  insert into public.client_tokens (client_id, owner_id, token_hash, hint)
  values (target_client, caller, new_hash, new_hint)
  returning expires_at into expiry;

  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name)
  values ('token_issued', 'owner', caller_email, caller_email, client.id, client.name);

  return expiry;
end;
$$;

create or replace function public.revoke_client_token(target_client uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_email text := lower(auth.jwt() ->> 'email');
  client public.clients;
begin
  if caller is null or caller_email is null or not private.passkey_within(interval '7 days') then
    raise exception 'passkey_required' using errcode = '42501';
  end if;

  select * into client from public.clients where id = target_client and owner_id = caller for update;
  update public.client_tokens
  set revoked_at = pg_catalog.clock_timestamp()
  where client_id = target_client and owner_id = caller and revoked_at is null;
  if not found then
    return false;
  end if;

  insert into public.audit_log (action, actor_kind, actor_id, actor_name, client_id, client_name)
  values ('token_revoked', 'owner', caller_email, caller_email, client.id, client.name);

  return true;
end;
$$;
