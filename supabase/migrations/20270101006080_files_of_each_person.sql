-- A message names its files by an id, and anvil gives a link to whatever id it finds there. So the first message with a
-- file makes it that of its person, and nobody else can name it.
create table public.uploads (
  id text primary key,
  owner_id uuid not null references auth.users (id),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.uploads enable row level security;
revoke all on table public.uploads from public, anon, authenticated, service_role;

insert into public.uploads (id, owner_id)
select distinct on (file ->> 'id') file ->> 'id', t.owner_id
from (
  select thread_id, jsonb_array_elements(detail -> 'attachments') as file, created_at
  from public.thread_history where jsonb_typeof(detail -> 'attachments') = 'array'
  union all
  select thread_id, jsonb_array_elements(attachments), created_at from public.thread_messages
) named
join public.threads t on t.id = named.thread_id
where file ->> 'id' is not null
order by file ->> 'id', named.created_at;

create function private.claim_uploads(p_thread_id text, p_files jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  person uuid := (select owner_id from public.threads where id = p_thread_id);
begin
  if pg_catalog.jsonb_typeof(p_files) is distinct from 'array' then
    return;
  end if;
  insert into public.uploads (id, owner_id)
  select distinct file ->> 'id', person from pg_catalog.jsonb_array_elements(p_files) as file where file ->> 'id' is not null
  on conflict do nothing;
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(p_files) as file join public.uploads u on u.id = file ->> 'id'
    where u.owner_id <> person
  ) then
    raise exception 'not_found';
  end if;
end;
$$;
revoke all on function private.claim_uploads(text, jsonb) from public, anon, authenticated, service_role;

create function private.claim_files_of_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.claim_uploads(new.thread_id, new.attachments);
  return null;
end;
$$;
revoke all on function private.claim_files_of_message() from public, anon, authenticated, service_role;
create trigger claim_files after insert on public.thread_messages
for each row when (new.attachments <> '[]') execute function private.claim_files_of_message();

create function private.claim_files_of_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.claim_uploads(new.thread_id, new.detail -> 'attachments');
  return null;
end;
$$;
revoke all on function private.claim_files_of_change() from public, anon, authenticated, service_role;
create trigger claim_files after insert on public.thread_history
for each row when (new.detail ? 'attachments') execute function private.claim_files_of_change();
