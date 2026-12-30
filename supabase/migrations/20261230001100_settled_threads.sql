-- Where a thread belongs in the list of its owner. A person or a bot moves it, or the rules below do. Nothing is deleted.
create table public.account_settings (
  owner_id uuid primary key references auth.users (id),
  -- Null is never. An account without a row has the default, see settle_after_days.
  settle_after_days integer check (settle_after_days between 1 and 90)
);

alter table public.account_settings enable row level security;
revoke all on table public.account_settings from public, anon, authenticated, service_role;
grant select, insert, update on table public.account_settings to service_role;

alter table public.threads
  -- Made by a check of anvil in the account of a person, so it is not in that person's list. It is not is_test, which is
  -- about emails: a check of a real email needs a thread that is not a test. The e2e user's own threads are in its list.
  add column is_rehearsal boolean not null default false,
  add column settled_at timestamptz,
  add column settled_because text check (settled_because in ('owner', 'bot', 'landed', 'inactive', 'cleanup')),
  add column pinned_at timestamptz,
  add column snoozed_until timestamptz,
  -- The last state_version that the owner had on the screen.
  add column read_version integer not null default 0,
  add column read_at timestamptz,
  -- The last time somebody brought it back, unpinned it or woke it.
  add column used_at timestamptz,
  -- When its change got to the default branch, or its pull request was merged or closed.
  add column landed_at timestamptz,
  add column landing_checked_at timestamptz,
  add constraint threads_settled check (
    (settled_at is null) = (settled_because is null)
    and (settled_at is null or state in ('done', 'failed', 'canceled'))
  );

create index threads_not_settled on public.threads (owner_id) where settled_at is null;

-- PostgREST offers these two as columns of a thread. The website, the rules and Verify all ask here.
create function public.place(thread public.threads)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when thread.is_rehearsal then 'rehearsal'
    when thread.recipe_run_id is not null then 'run'
    when thread.settled_at is not null then 'settled'
    when thread.snoozed_until > pg_catalog.clock_timestamp() then 'snoozed'
    else 'current'
  end;
$$;

-- A result that the owner did not see yet. Who stopped a thread knows how it ended.
create function public.unread(thread public.threads)
returns boolean
language sql
stable
set search_path = ''
as $$
  select thread.state in ('done', 'failed')
    and thread.failure ->> 'code' is distinct from 'stopped_by_owner'
    and thread.read_version < thread.state_version;
$$;

-- Commits that could not be pushed are a failure too, although the turn ended well.
create function public.went_wrong(thread public.threads)
returns boolean
language sql
stable
set search_path = ''
as $$
  select thread.state = 'failed' or coalesce(thread.outputs #>> '{delivery,status}' = 'failed', false);
$$;

create function public.settle_after_days(p_owner_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select case when exists (select 1 from public.account_settings where owner_id = p_owner_id)
    then (select settle_after_days from public.account_settings where owner_id = p_owner_id)
    else 2 end;
$$;

-- p_place has what changes: settled, pinned, snoozed_until or read. It says how things should be, so it can arrive twice.
create function public.place_thread(p_thread_id text, p_place jsonb, p_because text default 'owner')
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  moment timestamptz := pg_catalog.clock_timestamp();
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  if (p_place ->> 'settled')::boolean and thread.settled_at is null then
    if thread.state not in ('done', 'failed', 'canceled') then
      raise exception 'invalid_state' using detail = thread.state;
    end if;
    thread.settled_at := moment;
    thread.settled_because := p_because;
    thread.pinned_at := null;
    thread.snoozed_until := null;
  end if;

  -- Whoever brings a thread back, pins it or puts it off wants it in the list, whatever happened to its change.
  if thread.settled_at is not null
    and (not (p_place ->> 'settled')::boolean or (p_place ->> 'pinned')::boolean or p_place ->> 'snoozed_until' is not null) then
    thread.settled_at := null;
    thread.settled_because := null;
    thread.used_at := moment;
    if thread.landed_at is not null then
      thread.landed_at := null;
      thread.landing_checked_at := 'infinity';
    end if;
  end if;

  if (p_place ->> 'pinned')::boolean then
    thread.pinned_at := coalesce(thread.pinned_at, moment);
  elsif not (p_place ->> 'pinned')::boolean and thread.pinned_at is not null then
    thread.pinned_at := null;
    thread.used_at := moment;
  end if;

  if p_place ? 'snoozed_until' then
    if p_place ->> 'snoozed_until' is null and thread.snoozed_until > moment then
      thread.used_at := moment;
    end if;
    thread.snoozed_until := (p_place ->> 'snoozed_until')::timestamptz;
  end if;

  if (p_place ->> 'read')::integer > thread.read_version then
    thread.read_version := least((p_place ->> 'read')::integer, thread.state_version);
    thread.read_at := moment;
  end if;

  update public.threads set
    settled_at = thread.settled_at, settled_because = thread.settled_because, pinned_at = thread.pinned_at,
    snoozed_until = thread.snoozed_until, used_at = thread.used_at, read_version = thread.read_version,
    read_at = thread.read_at, landed_at = thread.landed_at, landing_checked_at = thread.landing_checked_at
  where id = thread.id
  returning * into thread;
  return thread;
end;
$$;

-- A thread that works or waits is never settled, and a snoozed one comes back when it needs its owner. Every change of
-- state goes through here, whoever makes it, so a new message brings a settled thread back.
create function private.place_follows_state()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.state in ('queued', 'running', 'waiting') then
    new.settled_at := null;
    new.settled_because := null;
    new.landed_at := null;
    new.landing_checked_at := null;
  end if;
  if new.state = 'waiting' or public.went_wrong(new) then
    new.snoozed_until := null;
  end if;
  return new;
end;
$$;

create trigger place_follows_state before update of state on public.threads
for each row when (new.state is distinct from old.state)
execute function private.place_follows_state();

create function private.message_wakes_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.threads set snoozed_until = null where id = new.thread_id and snoozed_until is not null;
  return null;
end;
$$;

create trigger message_wakes_thread after insert on public.thread_messages
for each row execute function private.message_wakes_thread();

-- What GitHub said about the change of a turn. Without a time, it did not land yet.
create function public.record_landing(p_thread_id text, p_state_version integer, p_landed_at timestamptz default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.threads set landed_at = p_landed_at, landing_checked_at = pg_catalog.clock_timestamp()
  where id = p_thread_id and state_version = p_state_version and landed_at is null
    and landing_checked_at is distinct from 'infinity';
$$;

-- Runs every minute. A change that was in the default branch when its turn ended waits until its result was read, and
-- one that landed later does not: somebody took care of it.
create function public.settle_by_rules()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  moment timestamptz := pg_catalog.clock_timestamp();
  settled integer;
begin
  update public.threads t set
    settled_at = moment,
    settled_because = case when t.landed_at > t.updated_at or t.landed_at is not null and not public.unread(t)
      then 'landed' else 'inactive' end
  where t.settled_at is null
    and t.state in ('done', 'failed', 'canceled')
    and t.recipe_run_id is null
    and t.pinned_at is null
    and (t.snoozed_until is null or t.snoozed_until <= moment)
    and not (public.went_wrong(t) and public.unread(t))
    and (
      t.landed_at > t.updated_at
      or t.landed_at is not null and not public.unread(t)
      or greatest(t.updated_at, t.used_at, t.read_at, t.snoozed_until)
        < moment - pg_catalog.make_interval(days => public.settle_after_days(t.owner_id))
    );
  get diagnostics settled = row_count;
  return settled;
end;
$$;

create or replace function private.mark_test_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  by_test_bot boolean := exists (select 1 from public.clients where id = new.client_id and is_test);
begin
  new.is_rehearsal := new.is_rehearsal or by_test_bot;
  new.is_test := new.is_test or by_test_bot
    or exists (select 1 from auth.users where id = new.owner_id and lower(email) = 'e2e@anvil.bixku.dev');
  return new;
end;
$$;

revoke all on function
  public.place(public.threads),
  public.unread(public.threads),
  public.went_wrong(public.threads),
  public.settle_after_days(uuid),
  public.place_thread(text, jsonb, text),
  public.record_landing(text, integer, timestamptz),
  public.settle_by_rules(),
  private.place_follows_state(),
  private.message_wakes_thread()
from public, anon, authenticated, service_role;

grant execute on function
  public.place(public.threads),
  public.unread(public.threads),
  public.settle_after_days(uuid),
  public.place_thread(text, jsonb, text),
  public.record_landing(text, integer, timestamptz),
  public.settle_by_rules()
to service_role;

-- What was there before. Verify made its composer threads straight in the database, in the name of the owner. The later
-- ones have the address of a rehearsal. The earlier ones are what it asked for, word for word, while its bot had a
-- token, and without the key that the website always sends.
update public.threads t set is_rehearsal = true
where exists (select 1 from public.clients c where c.id = t.client_id and c.is_test)
  or t.rehearsed_recipient is not null
  or t.client_id is null and t.idempotency_key is null
    and t.prompt = 'List the top-level folders of this repository. Change nothing.'
    and exists (
      select 1 from public.client_tokens k join public.clients c on c.id = k.client_id
      where c.is_test and c.owner_id = t.owner_id
        and t.created_at between k.created_at and coalesce(k.revoked_at, k.expires_at)
    );

-- What ended is settled, but for what went wrong, because anvil did not know until now what its owner has seen, and for
-- results so new that nobody had the time to read them.
update public.threads t set settled_at = pg_catalog.clock_timestamp(), settled_because = 'cleanup'
where t.state in ('done', 'failed', 'canceled')
  and t.recipe_run_id is null
  and not (public.went_wrong(t) and public.unread(t))
  and t.updated_at < pg_catalog.clock_timestamp() - interval '2 hours';

-- Only counts, because the log of a release is public.
do $$
declare
  counted record;
begin
  for counted in
    select case when lower(u.email) = 'e2e@anvil.bixku.dev' then 'the e2e user' else 'the owner' end as account,
      count(*) as before,
      count(*) filter (where t.project_id is null) as before_loose,
      count(*) filter (where public.place(t) = 'current') as after,
      count(*) filter (where public.place(t) = 'current' and t.project_id is null) as after_loose,
      count(*) filter (where public.place(t) = 'settled') as settled,
      count(*) filter (where public.place(t) = 'rehearsal') as rehearsals,
      count(*) filter (where public.place(t) = 'run') as runs
    from public.threads t join auth.users u on u.id = t.owner_id
    group by 1
  loop
    raise notice 'List of %: % threads before (% without a project), % after (% without a project). % settled, % rehearsals, % of recipe runs',
      counted.account, counted.before, counted.before_loose, counted.after, counted.after_loose, counted.settled,
      counted.rehearsals, counted.runs;
  end loop;
end;
$$;
