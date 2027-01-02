-- Only the first person and the first test person share the token of anvil/claude-token. Everybody else starts without an
-- account and adds their own.
insert into public.claude_accounts (owner_id, name)
select p.user_id, 'Facundo (personal)'
from public.people p join auth.users u on u.id = p.user_id
where (p.legacy_accounts <> '{}' or lower(u.email) = 'e2e@anvil.bixku.dev')
  and not exists (select 1 from public.claude_accounts where owner_id = p.user_id and secret_arn is null)
on conflict do nothing;

-- What work uses when nobody chose: the shared one for who has it, and otherwise the first that the person added.
create function private.default_claude_account(p_owner uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.claude_accounts
  where owner_id = p_owner and removed_at is null
  order by secret_arn is not null, created_at, id
  limit 1;
$$;
revoke all on function private.default_claude_account(uuid) from public, anon, authenticated, service_role;

-- Null for a person without any account.
create or replace function private.claude_account_for(thread public.threads)
returns public.claude_accounts
language sql
stable
security definer
set search_path = ''
as $$
  select a from public.claude_accounts a
  where a.owner_id = thread.owner_id and a.removed_at is null
    and a.id in (thread.claude_account_id, private.default_claude_account(thread.owner_id),
      (select p.claude_account_id from public.projects p where p.id = thread.project_id))
  order by a.id is not distinct from thread.claude_account_id desc, a.id = private.default_claude_account(thread.owner_id)
  limit 1;
$$;

create or replace function private.claude_account_facts(account public.claude_accounts)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('id', account.id,
    'name', account.name, 'is_default', account.id is not distinct from private.default_claude_account(account.owner_id),
    -- The shared token belongs to nobody in particular.
    'is_shared', account.secret_arn is null,
    'state', case when account.held_until <= pg_catalog.clock_timestamp() then 'connected' else account.state end,
    'until', case when account.held_until > pg_catalog.clock_timestamp() then account.held_until end,
    'problem', case when account.held_until <= pg_catalog.clock_timestamp() then null else account.problem end,
    'last_used_at', account.last_used_at,
    -- Only a call that got fast mode or was refused for want of credits says anything. A new token starts over. The
    -- shared one is one account of Claude, so the two who have it both know it.
    'no_usage_credits', coalesce((
      select m.fast is not true
      from public.model_calls m
      join public.claude_turns w on w.thread_id = m.thread_id and w.state_version = m.state_version
      join public.claude_accounts used on used.id = w.claude_account_id
      where (m.fast or m.fast_refused in ('extra_usage_disabled', 'free'))
        and used.secret_arn is not distinct from account.secret_arn
        and w.started_at > account.token_at
      order by m.ended_at desc
      limit 1
    ), false));
$$;

create or replace function public.claude(thread public.threads)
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
  from private.claude_account_for(thread) a
  where a.id is not null;
$$;

create or replace function public.claude_accounts_of(p_owner uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(private.claude_account_facts(a) || pg_catalog.jsonb_build_object('projects', coalesce((
    select pg_catalog.jsonb_agg(p.name order by p.name) from public.projects p
    left join public.claude_accounts chosen on chosen.id = p.claude_account_id and chosen.removed_at is null
    where p.owner_id = p_owner and a.id = coalesce(chosen.id, private.default_claude_account(p_owner))
  ), '[]')) order by a.secret_arn is not null, lower(a.name)), '[]')
  from public.claude_accounts a where a.owner_id = p_owner and a.removed_at is null;
$$;

-- A turn that fails for want of an account used none.
create or replace function private.claude_turn_starts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  account uuid := (select (private.claude_account_for(t)).id from public.threads t where t.id = new.thread_id);
begin
  if account is null then
    return null;
  end if;
  insert into public.claude_turns (thread_id, state_version, claude_account_id, started_at)
  values (new.thread_id, new.state_version, account, new.created_at);
  update public.claude_accounts set last_used_at = new.created_at where id = account;
  return null;
end;
$$;

-- True when it ended the turn. No machine starts for work that cannot call Claude.
create function private.fails_without_claude(thread public.threads)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (private.claude_account_for(thread)).id is not null then
    return false;
  end if;
  return public.fail_turn(thread.id, thread.state_version, pg_catalog.jsonb_build_object(
    'code', 'no_claude_account',
    'message', 'Add a Claude account in Settings, and then send a message to continue this thread.'
  ));
end;
$$;
revoke all on function private.fails_without_claude(public.threads) from public, anon, authenticated, service_role;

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

    if private.fails_without_claude(thread) then
      continue;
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

  if public.waits_for_claude(thread) is not null or private.fails_without_claude(thread) then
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
