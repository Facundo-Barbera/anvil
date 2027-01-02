-- Threads made by tests say so, and their notices are never emailed. The mark follows who made the thread, never its
-- words: a bot that only the owner of the database can mark, or the e2e user. No other role gets insert or update on
-- these columns.
alter table public.clients add column is_test boolean not null default false;
alter table public.threads
  add column is_test boolean not null default false,
  -- Where the notices of this thread go instead of to the owner, so that Verify can rehearse a real email. Resend
  -- accepts what is sent to this address and delivers it to nobody.
  add column rehearsed_recipient text check (rehearsed_recipient = 'delivered@resend.dev');

-- Whom the notice was for. Null until it was handled.
alter table public.notices add column recipient text check (recipient in ('owner', 'nobody'));
grant update (recipient) on table public.notices to service_role;

create function private.mark_test_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.is_test := new.is_test
    or exists (select 1 from public.clients where id = new.client_id and is_test)
    or exists (select 1 from auth.users where id = new.owner_id and lower(email) = 'e2e@anvil.bixku.dev');
  return new;
end;
$$;

revoke all on function private.mark_test_thread() from public, anon, authenticated, service_role;

create trigger mark_test_thread before insert on public.threads
for each row execute function private.mark_test_thread();

-- The bot of Verify, and what it and the e2e user made before this. Their pending notices are not emailed either.
update public.clients set is_test = true where name = 'release-check';
update public.threads t set is_test = true
where exists (select 1 from public.clients c where c.id = t.client_id and c.is_test)
  or exists (select 1 from auth.users u where u.id = t.owner_id and lower(u.email) = 'e2e@anvil.bixku.dev');
