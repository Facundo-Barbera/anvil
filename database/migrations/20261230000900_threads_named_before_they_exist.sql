-- The browser names a thread it starts, so that the thread has its address before anvil answers. The name is also the
-- idempotency key, so asking twice for the same thread makes one. The key of a bot never becomes a name.
create function private.name_new_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.client_id is null and new.idempotency_key ~ '^thr_[0-9a-f]{32}$' then
    new.id := new.idempotency_key;
  end if;
  return new;
end;
$$;

revoke all on function private.name_new_thread() from public, anon, authenticated, service_role;

create trigger name_new_thread before insert on public.threads
for each row execute function private.name_new_thread();
