-- Fast mode is paid with usage credits. An account says whether its latest conclusive answer was that it has none, so that
-- nobody is offered it in vain.

create index model_calls_fast_mode on public.model_calls (ended_at)
where fast or fast_refused in ('extra_usage_disabled', 'free');

create or replace function private.claude_account_facts(account public.claude_accounts)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('id', account.id, 'name', account.name, 'is_default', account.secret_arn is null,
    'state', case when account.held_until <= pg_catalog.clock_timestamp() then 'connected' else account.state end,
    'until', case when account.held_until > pg_catalog.clock_timestamp() then account.held_until end,
    'problem', case when account.held_until <= pg_catalog.clock_timestamp() then null else account.problem end,
    'last_used_at', account.last_used_at,
    -- Only a call that got fast mode or was refused for want of credits says anything. A new token starts over. The
    -- default account of two users is one account of Claude, so both know it.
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
