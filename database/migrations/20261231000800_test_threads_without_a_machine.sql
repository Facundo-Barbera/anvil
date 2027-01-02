-- The browser check of Verify makes threads only to see how they are stored, shown and stopped. One of the e2e user whose
-- words say so finds no room in AWS from its first moment, as Verify rehearses it, so no machine starts for it. A thread
-- of anybody else is as it was, whatever its words are.
create or replace function private.mark_test_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  by_test_bot boolean := exists (select 1 from public.clients where id = new.client_id and is_test);
  by_e2e boolean := exists (select 1 from auth.users where id = new.owner_id and lower(email) = 'e2e@anvil.bixku.dev');
begin
  new.is_rehearsal := new.is_rehearsal or by_test_bot;
  new.is_test := new.is_test or by_test_bot or by_e2e;
  if by_e2e and new.prompt ~ '^Browser check \d+ without a machine: ' then
    new.rehearsed_aws_error := 'InsufficientInstanceCapacity';
  end if;
  return new;
end;
$$;
