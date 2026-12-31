-- anvil had one Claude account, whose token is the secret anvil/claude-token. Now a project, a flow or a thread can use
-- another one. Nothing changes for whoever does not choose: the first account stays the default.
do $$ begin lock table public.threads, public.thread_history, public.projects, public.recipe_runs; end $$;

-- A token is never here, only the name of the secret that has it.
create table public.claude_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  -- Null for the default account, whose secret is anvil/claude-token. The test user has it too, as an account of its own.
  secret_arn text check (secret_arn like 'arn:aws:secretsmanager:%:secret:anvil/claude-accounts/%'),
  -- When its token was stored. What a turn that began before says about the session is about the earlier token.
  token_at timestamptz not null default now(),
  state text not null default 'connected' check (state in ('connected', 'session_failed', 'out_of_limit')),
  state_at timestamptz not null default now(),
  -- When Claude takes work again from an account that is out of limit.
  held_until timestamptz,
  -- What Claude said about the last failure.
  problem text,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  unique (owner_id, id),
  check ((state = 'out_of_limit') = (held_until is not null)),
  check (secret_arn is not null or removed_at is null)
);
create unique index claude_accounts_name on public.claude_accounts (owner_id, lower(name)) where removed_at is null;
create unique index claude_accounts_default on public.claude_accounts (owner_id) where secret_arn is null;

alter table public.claude_accounts enable row level security;
revoke all on table public.claude_accounts from public, anon, authenticated, service_role;
grant select, insert (id, owner_id, name, secret_arn), update (name, token_at, state, state_at, held_until, problem, removed_at)
  on table public.claude_accounts to service_role;

create function private.keep_default_claude_account(p_owner uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.claude_accounts (owner_id, name) select p_owner, 'Facundo (personal)'
  where not exists (select 1 from public.claude_accounts where owner_id = p_owner and secret_arn is null)
  on conflict do nothing;
$$;
select private.keep_default_claude_account(id) from auth.users;

-- Null means the account that comes next: that of the project, and then the default one.
alter table public.projects add column claude_account_id uuid,
  add foreign key (owner_id, claude_account_id) references public.claude_accounts (owner_id, id);
alter table public.recipe_runs add column claude_account_id uuid,
  add foreign key (owner_id, claude_account_id) references public.claude_accounts (owner_id, id);
alter table public.threads add column claude_account_id uuid,
  add foreign key (owner_id, claude_account_id) references public.claude_accounts (owner_id, id);
grant update (claude_account_id) on public.projects, public.threads to service_role;

-- The account that the next turn of a thread uses. One that was removed counts as not chosen.
create function private.claude_account_for(thread public.threads)
returns public.claude_accounts
language sql
stable
security definer
set search_path = ''
as $$
  select a from public.claude_accounts a
  where a.owner_id = thread.owner_id and a.removed_at is null
    and (a.secret_arn is null or a.id = thread.claude_account_id
      or a.id = (select p.claude_account_id from public.projects p where p.id = thread.project_id))
  order by a.id is not distinct from thread.claude_account_id desc, a.secret_arn is not null desc
  limit 1;
$$;

-- Which account each turn used.
create table public.claude_turns (
  thread_id text not null references public.threads (id),
  state_version integer not null,
  claude_account_id uuid not null references public.claude_accounts (id),
  started_at timestamptz not null,
  primary key (thread_id, state_version)
);
alter table public.claude_turns enable row level security;
revoke all on table public.claude_turns from public, anon, authenticated, service_role;
grant select on table public.claude_turns to service_role;

insert into public.claude_turns (thread_id, state_version, claude_account_id, started_at)
select h.thread_id, h.state_version, a.id, h.created_at
from public.thread_history h
join public.threads t on t.id = h.thread_id
join public.claude_accounts a on a.owner_id = t.owner_id and a.secret_arn is null
where h.action = 'start' and h.detail -> 'never_ran' is null;

update public.claude_accounts a set last_used_at = u.at
from (select claude_account_id, max(started_at) as at from public.claude_turns group by 1) u
where u.claude_account_id = a.id;

create function private.claude_turn_starts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  account uuid := (select (private.claude_account_for(t)).id from public.threads t where t.id = new.thread_id);
begin
  insert into public.claude_turns (thread_id, state_version, claude_account_id, started_at)
  values (new.thread_id, new.state_version, account, new.created_at);
  update public.claude_accounts set last_used_at = new.created_at where id = account;
  return null;
end;
$$;
create trigger claude_turn_starts after insert on public.thread_history
for each row when (new.action = 'start' and new.detail -> 'never_ran' is null)
execute function private.claude_turn_starts();

-- What a turn found out about its account. The default account of two users is one account of Claude, so both learn it.
create function public.report_claude_account(
  p_thread_id text, p_state_version integer, p_state text, p_until timestamptz default null, p_problem text default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.claude_accounts a
  set state = p_state, state_at = pg_catalog.clock_timestamp(), problem = p_problem,
    held_until = case when p_state = 'out_of_limit' then greatest(a.held_until, p_until) end
  from public.claude_turns w join public.claude_accounts used on used.id = w.claude_account_id
  where w.thread_id = p_thread_id and w.state_version = p_state_version
    and a.secret_arn is not distinct from used.secret_arn
    and w.started_at > a.token_at
    and case p_state
      -- A turn that ended well says nothing about what happened to the account after it began.
      when 'connected' then a.state <> 'connected' and w.started_at > a.state_at
        and (a.held_until is null or a.held_until <= pg_catalog.clock_timestamp())
      -- Until when it is out of limit is worth more than one more failure.
      when 'session_failed' then a.held_until is null or a.held_until <= pg_catalog.clock_timestamp()
      else true
    end;
$$;

-- Why a queued thread does not start: its account is out of limit. PostgREST offers this as a column of a thread.
create function public.waits_for_claude(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('name', a.name, 'until', a.held_until)
  from (select (private.claude_account_for(thread)).*) a
  where thread.state = 'queued' and a.held_until > pg_catalog.clock_timestamp();
$$;

create function private.claude_account_facts(account public.claude_accounts)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('id', account.id, 'name', account.name, 'is_default', account.secret_arn is null,
    'state', case when account.held_until <= pg_catalog.clock_timestamp() then 'connected' else account.state end,
    'until', case when account.held_until > pg_catalog.clock_timestamp() then account.held_until end,
    'problem', case when account.held_until <= pg_catalog.clock_timestamp() then null else account.problem end,
    'last_used_at', account.last_used_at);
$$;

-- The account of a thread, whether the thread chose it, and what each account that it used did for it.
create function public.claude(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.claude_account_facts(a) || pg_catalog.jsonb_build_object(
    'chosen', a.id is not distinct from thread.claude_account_id,
    'used', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', u.id, 'name', u.name, 'turns', u.turns, 'calls', u.calls,
        'input_tokens', u.input_tokens, 'output_tokens', u.output_tokens) order by u.first_at)
      from (
        select o.id, o.name, min(w.started_at) as first_at, count(*) as turns, coalesce(sum(c.calls), 0) as calls,
          coalesce(sum(c.input_tokens), 0) as input_tokens, coalesce(sum(c.output_tokens), 0) as output_tokens
        from public.claude_turns w
        join public.claude_accounts o on o.id = w.claude_account_id
        left join lateral (
          select count(*) as calls, sum(m.input_tokens) as input_tokens, sum(m.output_tokens) as output_tokens
          from public.model_calls m
          where m.thread_id = w.thread_id and m.state_version = w.state_version and m.kind = 'call'
        ) c on true
        where w.thread_id = thread.id
        group by o.id, o.name
      ) u
    ), '[]'))
  from private.claude_account_for(thread) a;
$$;

-- The accounts of a person, with the projects that use each one. The default one is there from the first look.
create function public.claude_accounts_of(p_owner uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.keep_default_claude_account(p_owner);
  return (
    select pg_catalog.jsonb_agg(private.claude_account_facts(a) || pg_catalog.jsonb_build_object('projects', coalesce((
      select pg_catalog.jsonb_agg(p.name order by p.name) from public.projects p
      left join public.claude_accounts chosen on chosen.id = p.claude_account_id and chosen.removed_at is null
      where p.owner_id = p_owner and (chosen.id = a.id or chosen.id is null and a.secret_arn is null)
    ), '[]')) order by a.secret_arn is not null, lower(a.name))
    from public.claude_accounts a where a.owner_id = p_owner and a.removed_at is null
  );
end;
$$;

-- The same account of Claude as its owner calls it, so that what the test user did with the default one is in its row.
create function private.claude_account_seen_by(p_account uuid, p_owner uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, o.name from public.claude_accounts a
  join public.claude_accounts o on o.id = a.id or a.secret_arn is null and o.secret_arn is null and o.owner_id = p_owner
  where a.id = p_account
  order by o.owner_id = p_owner desc
  limit 1;
$$;

-- A machine counts for the account that it used last. Before its first turn that is the one its thread is going to use.
create function private.claude_account_of_machine(machine public.machines, thread public.threads, p_owner uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.name from private.claude_account_seen_by(coalesce(
    (select w.claude_account_id from public.claude_turns w
      where w.thread_id = machine.thread_id and w.started_at >= machine.created_at
        and w.started_at < coalesce(machine.destroyed_at, 'infinity')
      order by w.state_version desc limit 1),
    (private.claude_account_for(thread)).id
  ), p_owner) s;
$$;

create index model_calls_ended on public.model_calls (ended_at);

-- An account that is out of limit held back every thread. Now it holds back its own.
update public.claude_accounts a set state = 'out_of_limit', held_until = h.until
from public.dispatch_hold h where a.secret_arn is null and h.until > pg_catalog.clock_timestamp();

-- For the web version that runs until this release ends. It only knows the default account.
create or replace function public.hold_dispatch(p_until timestamptz)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.claude_accounts
  set state = 'out_of_limit', state_at = pg_catalog.clock_timestamp(), held_until = greatest(held_until, p_until)
  where secret_arn is null;
$$;

create or replace function public.claim_thread(p_until timestamptz)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  run public.thread_runs;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reserve_thread', 0));

  loop
    select t.* into thread
    from public.threads t
    where t.state = 'queued'
      and public.waits_for_claude(t) is null
      and not exists (
        select 1 from public.thread_runs r
        where r.thread_id = t.id
          and r.state_version = t.state_version
          and greatest(r.reserved_until, r.retry_at) > pg_catalog.clock_timestamp()
      )
      and not exists (
        select 1 from public.machines m
        where m.thread_id = t.id
          and m.state in ('starting', 'running')
          and m.seen_at > greatest(m.started_at, pg_catalog.clock_timestamp() - interval '1 minute')
      )
    order by t.updated_at
    limit 1
    for update skip locked;
    if not found then
      return;
    end if;

    select * into run from public.thread_runs
    where thread_id = thread.id and state_version = thread.state_version;
    if run.attempts >= 3 then
      perform public.fail_start(
        thread.id, thread.state_version, coalesce(run.last_error, 'No machine reached anvil.')
      );
      continue;
    end if;

    insert into public.thread_runs (thread_id, state_version, attempts, reserved_until)
    values (thread.id, thread.state_version, 1, p_until)
    on conflict (thread_id) do update set
      state_version = excluded.state_version,
      attempts = coalesce(run.attempts, 0) + 1,
      reserved_until = excluded.reserved_until,
      retry_at = null,
      last_error = run.last_error,
      no_room = run.no_room,
      no_room_since = run.no_room_since,
      heartbeat_at = null;
    return next thread;
    return;
  end loop;
end;
$$;

create or replace function public.take_turn(p_thread_id text, p_state_version integer)
returns setof public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  select * into thread from public.threads where id = p_thread_id for update;
  if thread.state = 'running' and thread.state_version = p_state_version + 1 then
    update public.thread_runs set heartbeat_at = pg_catalog.clock_timestamp()
    where thread_id = p_thread_id and state_version = p_state_version + 1 and heard_at is null;
    if found then
      return next thread;
    end if;
    return;
  end if;
  if not found or thread.state <> 'queued' or thread.state_version <> p_state_version then
    return;
  end if;

  if public.waits_for_claude(thread) is not null then
    return;
  end if;

  if (
    select m.state in ('stopping', 'stopped') from public.machines m
    where m.thread_id = p_thread_id
    order by m.started_at desc
    limit 1
  ) then
    return;
  end if;

  insert into public.thread_runs (thread_id, state_version, attempts, heartbeat_at)
  values (p_thread_id, p_state_version + 1, 1, pg_catalog.clock_timestamp())
  on conflict (thread_id) do update set
    state_version = excluded.state_version,
    reserved_until = null,
    retry_at = null,
    heard_at = null,
    heartbeat_at = excluded.heartbeat_at;

  thread := public.transition_thread(p_thread_id, 'start', 'system');
  return next thread;
end;
$$;

create or replace function public.worker_beat(p_key text, p_state_version integer, p_step integer default null, p_vitals jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine text := (private.direct_key(p_key)).thread_id;
  answer jsonb;
  thread public.threads;
begin
  if mine is null then
    return null;
  end if;
  select pg_catalog.to_jsonb(b) into answer from public.beat_worker(mine, p_state_version, p_step, p_vitals) b;
  if p_step is not null then
    return answer || pg_catalog.jsonb_build_object('messages', case when (answer ->> 'working')::boolean then
      (select coalesce(pg_catalog.jsonb_agg(m.id), '[]') from public.thread_messages m where m.thread_id = mine and m.delivered_at is null)
      else '[]' end);
  end if;
  select * into thread from public.threads where id = mine;
  return answer || pg_catalog.jsonb_build_object('ready', case thread.state
    when 'canceled' then true
    when 'running' then thread.state_version > p_state_version
    -- The same that take_turn asks before it hands over a turn.
    when 'queued' then
      public.waits_for_claude(thread) is null
      and coalesce((select m.state not in ('stopping', 'stopped') from public.machines m
        where m.thread_id = mine order by m.started_at desc limit 1), true)
    else false end);
end;
$$;

create or replace function private.work_is_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    -- claim_thread
    exists (
      select 1 from public.threads t
      where t.state = 'queued'
        and public.waits_for_claude(t) is null
        and not exists (
          select 1 from public.thread_runs r
          where r.thread_id = t.id and r.state_version = t.state_version
            and greatest(r.reserved_until, r.retry_at) > pg_catalog.clock_timestamp())
        and not exists (
          select 1 from public.machines m
          where m.thread_id = t.id and m.state in ('starting', 'running')
            and m.seen_at > greatest(m.started_at, pg_catalog.clock_timestamp() - interval '1 minute')))
    -- claim_webhooks
    or exists (select 1 from public.webhook_outbox o where o.delivery = 'pending' and o.next_attempt_at <= pg_catalog.clock_timestamp())
    -- take_recipe_run
    or exists (
      select 1 from public.recipe_runs r
      where r.state in ('queued', 'running', 'waiting')
        and (r.leased_until is null or r.leased_until <= pg_catalog.clock_timestamp())
        and (r.due or r.leased_until is not null or exists (
          select 1 from public.recipe_records c join public.threads t on t.id = c.thread_id
          where c.run_id = r.id and c.state = 'pending'
            and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version))
        and (r.state <> 'queued' or r.concurrency_limit is null or r.concurrency_limit > (
          select count(*) from public.recipe_runs o
          where o.project_id = r.project_id and o.concurrency_group = r.concurrency_group and o.state in ('running', 'waiting'))))
    -- lookForEvents
    or exists (
      select 1 from public.recipe_runs r join public.recipe_records c on c.run_id = r.id
      where r.state in ('queued', 'running', 'waiting') and c.kind = 'wait' and c.state = 'pending' and c.options ->> 'event' is not null)
    -- emailNotices
    or exists (
      select 1 from public.notices n
      where n.kind in ('long_task', 'save_failed') and n.emailed_at is null and n.recipient is null
        and n.created_at > pg_catalog.clock_timestamp() - interval '23 hours')
    -- lookForLandings
    or exists (
      select 1 from public.threads t
      where t.settled_at is null and t.state = 'done' and t.outputs -> 'delivery' ->> 'status' = 'published'
        and t.landed_at is null and t.pinned_at is null and t.recipe_run_id is null and t.repository is not null
        and (t.landing_checked_at is null or t.landing_checked_at < pg_catalog.clock_timestamp() - interval '5 minutes'));
$$;

drop table public.dispatch_hold;

create or replace function public.work_mark(p_thread_id text)
returns text
language sql
stable
as $$
  select pg_catalog.concat_ws(' ',
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', m.id, m.state, m.started_at, m.seen_at > m.started_at,
        case when m.state in ('starting', 'running') then greatest(0, pg_catalog.floor(extract(epoch from pg_catalog.now() - m.seen_at) / 60)) end
      ), ',' order by m.id)
      from public.machines m where m.thread_id = p_thread_id),
    (select pg_catalog.max(n.id) from public.notices n where n.thread_id = p_thread_id),
    (select pg_catalog.concat_ws(' ', r.no_room, r.no_room_since) from public.thread_runs r where r.thread_id = p_thread_id),
    (select public.waits_for_claude(t) ->> 'until' from public.threads t where t.id = p_thread_id));
$$;

create or replace function public.view_mark(thread public.threads)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', thread.state_version, thread.updated_at, thread.title, thread.read_version,
    thread.settled_at, thread.pinned_at, thread.snoozed_until, thread.snoozed_until > pg_catalog.now(), thread.claude_account_id,
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', m.id, m.delivered_at), ',' order by m.created_at, m.id)
      from public.thread_messages m where m.thread_id = thread.id),
    (select pg_catalog.max(a.seq) from public.artifacts a where a.thread_id = thread.id),
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', l.lost_at, l.examined_at, l.journal_ended_at), ',' order by l.lost_at)
      from public.lost_machines l where l.thread_id = thread.id),
    case when thread.state in ('queued', 'running', 'waiting') then public.work_mark(thread.id) end)));
end;
$$;

drop function public.create_thread(
  text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid
);

create function public.create_thread(
  p_prompt text,
  p_profile text,
  p_client_id uuid default null,
  p_project_id uuid default null,
  p_title text default null,
  p_access text default 'none',
  p_ask_first boolean default false,
  p_model text default null,
  p_idempotency_key text default null,
  p_repository text default null,
  p_delivery jsonb default null,
  p_attachments jsonb default '[]',
  p_owner_id uuid default null,
  p_claude_account_id uuid default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  new_title text := coalesce(p_title, left(split_part(btrim(p_prompt, E' \t\r\n'), E'\n', 1), 80));
  -- The last case is for the web version that runs until this release ends: it names no owner.
  new_owner uuid := coalesce(
    p_owner_id,
    (select owner_id from public.clients where id = p_client_id),
    (select owner_id from public.projects where id = p_project_id),
    (select id from auth.users
     where pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(lower(email), 'UTF8')), 'hex')
       = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd')
  );
begin
  perform private.keep_default_claude_account(new_owner);
  insert into public.threads
    (owner_id, client_id, project_id, title, prompt, profile, access, ask_first, model, idempotency_key,
     repository, delivery, claude_account_id)
  values
    (new_owner, p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
     p_idempotency_key, p_repository, p_delivery, p_claude_account_id)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;

    if (created.owner_id, created.project_id, created.title, created.prompt, created.profile,
        created.access, created.ask_first, created.model, created.repository, created.delivery)
      is distinct from
       (new_owner, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
        p_repository, p_delivery) then
      raise exception 'idempotency_conflict' using detail = created.state;
    end if;
    return created;
  end if;

  perform public.record_thread_change(
    created, 'create', null,
    case when p_client_id is null then 'owner' else 'bot' end, p_client_id,
    pg_catalog.jsonb_build_object('attachments', p_attachments)
  );
  return created;
end;
$$;

drop function public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text);

create function public.start_recipe_version(
  p_client_id uuid, p_project_id uuid, p_recipe_id uuid, p_version integer, p_inputs jsonb, p_asked text,
  p_event jsonb default null, p_idempotency_key text default null,
  p_claude_account_id uuid default null
)
returns public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
  person auth.users;
  recipe public.recipes;
  definition json;
begin
  select u.* into strict person from public.projects p join auth.users u on u.id = p.owner_id where p.id = p_project_id;
  select * into recipe from public.recipes
  where id = p_recipe_id and owner_id = person.id and deleted_at is null and (project_id is null or project_id = p_project_id);
  select v.definition into definition from public.recipe_versions v where v.recipe_id = recipe.id and v.version = p_version;
  if definition is null then
    raise exception 'not_found';
  end if;

  insert into public.recipe_runs
    (id, owner_id, client_id, is_test, project_id, recipe, recipe_id, version, inputs, asked, event, concurrency_group,
     concurrency_limit, idempotency_key, claude_account_id)
  values
    (case when p_client_id is null and p_idempotency_key ~ '^run_[0-9a-f]{32}$' then p_idempotency_key
       else 'run_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') end,
     person.id, p_client_id,
     lower(person.email) = 'e2e@anvil.bixku.dev' or exists (select 1 from public.clients where id = p_client_id and is_test),
     p_project_id, recipe.name, recipe.id, p_version, p_inputs, p_asked, p_event, definition #>> '{concurrency,group}',
     (definition #>> '{concurrency,limit}')::integer, p_idempotency_key, p_claude_account_id)
  on conflict do nothing
  returning * into run;
  if found then
    return run;
  end if;

  select * into strict run from public.recipe_runs
  where owner_id = person.id and client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
  if (run.project_id, run.recipe, run.inputs) is distinct from (p_project_id, recipe.name, p_inputs) then
    raise exception 'idempotency_conflict';
  end if;
  return run;
end;
$$;

create or replace function public.start_recipe_thread(
  p_run_id text, p_job text, p_name text, p_kind text, p_prompt text,
  p_title text default null, p_access text default 'none', p_model text default null,
  p_delivery jsonb default null, p_workflow jsonb default null, p_continue text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
  thread public.threads;
begin
  if exists (select 1 from public.recipe_records where run_id = run.id and job = p_job and name = p_name) then
    return;
  end if;
  if (p_access = 'write' or exists (select 1 from public.threads where id = p_continue and access = 'write'))
    and not public.recipe_may_write(run.id) then
    raise exception 'write_not_granted';
  end if;

  if p_continue is not null then
    if not exists (
      select 1 from public.threads where id = p_continue and owner_id = run.owner_id and project_id = run.project_id
    ) or exists (
      select 1 from public.threads t join public.recipe_runs o on o.id = t.recipe_run_id
      where t.id = p_continue and o.id <> run.id and o.state in ('queued', 'running', 'waiting')
    ) then
      raise exception 'invalid_state';
    end if;
    thread := public.transition_thread(
      p_continue, 'reply', case when run.client_id is null then 'owner' else 'bot' end, run.client_id,
      p_detail => pg_catalog.jsonb_build_object('message', p_prompt)
    );
  else
    thread := public.create_thread(
      p_prompt => p_prompt, p_profile => 'code', p_client_id => run.client_id, p_project_id => run.project_id,
      p_title => p_title, p_access => p_access, p_model => p_model, p_delivery => p_delivery,
      p_repository => (select repository from public.projects where id = run.project_id),
      p_owner_id => run.owner_id
    );
  end if;

  update public.threads set recipe_run_id = run.id, workflow = coalesce(p_workflow, workflow),
    claude_account_id = coalesce(run.claude_account_id, claude_account_id)
  where id = thread.id;
  insert into public.recipe_records (run_id, job, name, kind, thread_id, thread_version)
  values (run.id, p_job, p_name, p_kind, thread.id, thread.state_version);
end;
$$;

create or replace function public.machines_of_month(
  p_owner uuid, p_tests boolean, p_from timestamptz, p_to timestamptz, p_prices jsonb, p_view jsonb
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with span as (
    select least(p_to, pg_catalog.clock_timestamp()) as until,
      extract(epoch from p_to - p_from)::double precision / 3600 as month_hours
  ), used as materialized (
    select m.id, m.thread_id, m.runs_on, m.state, m.started_at, m.stopped_at, t.title,
      t.owner_id = p_owner as own,
      case when t.owner_id <> p_owner then 'e2e' when p_tests and (t.is_test or t.is_rehearsal) then 'checks' else 'mine' end as grp,
      case when c.id is not null then c.id::text when t.owner_id <> p_owner then 'e2e' when t.client_id is null then 'you' else 'unknown' end as asker,
      case when t.client_id is not null then coalesce(c.name, 'an unknown bot') when t.owner_id <> p_owner then 'the test account' else 'you' end as asked_by,
      (m.vitals #>> '{memory,freeMb}')::double precision as memory,
      (m.vitals #>> '{disk,freeMb}')::double precision as disk,
      (m.vitals ->> 'load')::double precision as load,
      a.id as account, a.name as account_name,
      h.on_hours, h.disk_hours,
      h.on_hours * coalesce(m.hourly_usd::double precision - (p_prices ->> 'address')::double precision,
        (p_prices #>> array['types', m.runs_on, 'hour'])::double precision, 0) as time_usd,
      h.on_hours * (p_prices ->> 'address')::double precision as address_usd,
      h.disk_hours / span.month_hours * coalesce((p_prices #>> array['types', m.runs_on, 'disk'])::double precision, 0)
        * (p_prices ->> 'disk')::double precision as disk_usd
    from public.machines m
    join public.threads t on t.id = m.thread_id
    left join public.clients c on c.id = t.client_id
    cross join span
    cross join lateral public.machine_hours(m, p_from, span.until) h
    cross join lateral private.claude_account_of_machine(m, t, p_owner) a
    where (m.state <> 'destroyed' or m.destroyed_at >= p_from)
      and m.created_at < p_to
      and (t.owner_id = p_owner or p_tests and t.is_test)
  ), shown as (
    select u.*, u.time_usd + u.address_usd + u.disk_usd as usd,
      case p_view ->> 'sort'
        when 'name' then lower(u.title) when 'by' then lower(u.asked_by) when 'type' then u.runs_on
      end as words,
      case p_view ->> 'sort'
        when 'state' then pg_catalog.array_position(array['running', 'starting', 'stopping', 'stopped', 'destroyed'], u.state)
        when 'memory' then u.memory
        when 'disk' then u.disk
        when 'load' then u.load
        when 'stopped' then extract(epoch from case when u.state not in ('starting', 'running') then u.stopped_at end)
        when 'hours' then u.on_hours
        when 'cost' then u.time_usd + u.address_usd + u.disk_usd
        when 'started' then extract(epoch from u.started_at)
      end as figure
    from used u
    where (p_view ->> 'by' = 'all' or u.grp = p_view ->> 'by' or u.grp = 'mine' and u.asker = p_view ->> 'by')
      and (p_view -> 'states') ? u.state
      and (p_view ->> 'account' = 'all' or u.account::text = p_view ->> 'account')
      and pg_catalog.strpos(lower(pg_catalog.concat_ws(' ', u.title, u.id, u.thread_id, u.asked_by, u.runs_on)), lower(p_view ->> 'search')) > 0
  ), total as (
    select count(*) as machines, coalesce(sum(on_hours), 0) as on_hours, coalesce(sum(time_usd), 0) as time_usd,
      coalesce(sum(address_usd), 0) as address_usd, coalesce(sum(disk_usd), 0) as disk_usd
    from shown
  ), turned as (
    -- The last page that there is, when fewer are left than the one that was asked for.
    select least((p_view ->> 'page')::integer, greatest(0, (machines - 1) / (p_view ->> 'size')::integer))::integer as page from total
  ), listed as (
    select s.*, row_number() over () as place from (
      select * from shown
      order by
        case when not (p_view ->> 'down')::boolean then words end,
        case when (p_view ->> 'down')::boolean then words end desc nulls last,
        case when not (p_view ->> 'down')::boolean then figure end,
        case when (p_view ->> 'down')::boolean then figure end desc nulls last,
        started_at desc, id
      limit (p_view ->> 'size')::integer
      offset (select page from turned) * (p_view ->> 'size')::integer
    ) s
  )
  select pg_catalog.jsonb_build_object(
    'machines', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', l.id, 'thread_id', l.thread_id, 'title', l.title, 'own', l.own, 'asked_by', l.asked_by, 'claude_account', l.account_name,
        'runs_on', l.runs_on, 'state', l.state, 'started_at', l.started_at, 'stopped_at', l.stopped_at,
        'thread_state', t.state, 'last_answer_at', m.seen_at, 'vitals', m.vitals, 'vitals_at', m.vitals_at,
        'on_hours', l.on_hours, 'disk_hours', l.disk_hours,
        'time_usd', l.time_usd, 'address_usd', l.address_usd, 'disk_usd', l.disk_usd,
        'desktop', case when (t.workflow ->> 'desktop')::boolean then pg_catalog.jsonb_build_object('open', m.desktop_open) end,
        'can_delete', l.own and l.state = 'stopped' and exists (
          select 1 from public.notices n
          where n.thread_id = l.thread_id and n.state_version = t.state_version and n.kind = 'save_failed'
        ),
        'last_loss', (
          select pg_catalog.to_jsonb(lost) || pg_catalog.jsonb_build_object('cause', public.loss_cause(lost))
          from public.lost_machines lost where lost.machine_id = l.id order by lost.lost_at desc limit 1
        )
      ) order by l.place)
      from listed l
      join public.machines m on m.id = l.id
      join public.threads t on t.id = l.thread_id
    ), '[]'),
    'page', (select page from turned),
    'total', (select pg_catalog.to_jsonb(total) from total),
    'askers', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('value', a.asker, 'name', a.asked_by) order by a.asker <> 'you', a.asked_by)
      from (select distinct asker, asked_by from used where grp = 'mine') a
    ), '[]'),
    'uses', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(g))
      from (
        select grp, state = 'destroyed' as removed, count(*) as machines, sum(on_hours) as on_hours, sum(disk_hours) as disk_hours,
          sum(time_usd) as time_usd, sum(address_usd) as address_usd, sum(disk_usd) as disk_usd
        from used group by 1, 2
      ) g
    ), '[]'),
    -- What each Claude account did: the machines that used it, and exactly the calls that its token made.
    'claude', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.name)
      from (
        select coalesce(u.id, s.id) as id, coalesce(u.name, s.name) as name,
          coalesce(u.machines, 0) as machines, coalesce(u.on_hours, 0) as on_hours, coalesce(u.usd, 0) as usd,
          coalesce(s.calls, 0) as calls, coalesce(s.input_tokens, 0) as input_tokens,
          coalesce(s.cached_tokens, 0) as cached_tokens, coalesce(s.output_tokens, 0) as output_tokens
        from (
          select account as id, account_name as name, count(*) as machines, sum(on_hours) as on_hours,
            sum(time_usd + address_usd + disk_usd) as usd
          from used group by 1, 2
        ) u
        full join (
          select a.id, a.name, count(*) as calls, sum(c.input_tokens) as input_tokens, sum(c.cached_tokens) as cached_tokens,
            sum(c.output_tokens) as output_tokens
          from public.model_calls c
          join public.threads t on t.id = c.thread_id
          join public.claude_turns w on w.thread_id = c.thread_id and w.state_version = c.state_version
          cross join lateral private.claude_account_seen_by(w.claude_account_id, p_owner) a
          where c.kind = 'call' and c.ended_at >= p_from and c.ended_at < p_to
            and (t.owner_id = p_owner or p_tests and t.is_test)
          group by 1, 2
        ) s on s.id = u.id
      ) c
    ), '[]'),
    -- Artifacts are the only files whose size the database knows.
    'files', (
      select pg_catalog.jsonb_build_object('bytes', coalesce(sum(a.size), 0), 'usd', coalesce(sum(
        a.size / 1073741824.0 * extract(epoch from span.until - greatest(a.created_at, p_from)) / 3600 / span.month_hours
      ), 0) * (p_prices ->> 'files')::double precision)
      from public.artifacts a join public.threads t on t.id = a.thread_id cross join span
      where a.created_at < span.until and (t.owner_id = p_owner or p_tests and t.is_test)
    ),
    'notices', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'created_at', n.created_at, 'thread_id', t.id, 'title', t.title
      ) order by m.started_at desc)
      from public.machines m
      join public.threads t on t.id = m.thread_id and t.owner_id = p_owner
      join public.notices n on n.thread_id = t.id and n.state_version = t.state_version
      where m.state <> 'destroyed'
    ), '[]'),
    'since', (
      select min(m.created_at) from public.machines m join public.threads t on t.id = m.thread_id
      where t.owner_id = p_owner or p_tests and t.is_test
    )
  )
  from span;
$$;

revoke all on function
  private.keep_default_claude_account(uuid),
  private.claude_account_for(public.threads),
  private.claude_turn_starts(),
  private.claude_account_facts(public.claude_accounts),
  private.claude_account_seen_by(uuid, uuid),
  private.claude_account_of_machine(public.machines, public.threads, uuid),
  public.report_claude_account(text, integer, text, timestamptz, text),
  public.waits_for_claude(public.threads),
  public.claude(public.threads),
  public.claude_accounts_of(uuid),
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.report_claude_account(text, integer, text, timestamptz, text),
  public.waits_for_claude(public.threads),
  public.claude(public.threads),
  public.claude_accounts_of(uuid),
  public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb, uuid, uuid),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text, uuid)
to service_role;
