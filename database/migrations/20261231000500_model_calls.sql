-- Nothing recorded how long the model took and how much it read and wrote, so nobody could tell a slow model from a slow
-- network. The worker now tells every call of a turn, with numbers only and nothing that was said.
create table public.model_calls (
  thread_id text not null references public.threads (id),
  state_version integer not null,
  seq integer not null,
  -- A retry is a try that the API refused or never answered. A compaction made the conversation shorter.
  kind text not null check (kind in ('call', 'compaction', 'retry')),
  model text,
  -- Everything the model read, and the part of it that came from the cache.
  input_tokens integer not null check (input_tokens >= 0),
  cached_tokens integer not null check (cached_tokens >= 0),
  -- Everything it wrote, and the part of it that was thinking.
  output_tokens integer not null check (output_tokens >= 0),
  thinking_tokens integer not null check (thinking_tokens >= 0),
  -- Until the answer began, and until it ended.
  wait_ms integer not null check (wait_ms >= 0),
  total_ms integer not null check (total_ms >= 0),
  ended_at timestamptz not null,
  primary key (thread_id, state_version, seq)
);

alter table public.model_calls enable row level security;
revoke all on table public.model_calls from public, anon, authenticated, service_role;
grant select, insert, update on table public.model_calls to service_role;

-- What the page of a thread says about them. Null when the thread has none.
create function public.thread_pace(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when pg_catalog.count(*) > 0 then pg_catalog.jsonb_build_object(
    'calls', pg_catalog.count(*) filter (where c.kind = 'call'),
    'total_ms', coalesce(pg_catalog.sum(c.total_ms) filter (where c.kind = 'call'), 0),
    'wait_ms', coalesce(pg_catalog.sum(c.wait_ms) filter (where c.kind = 'call'), 0),
    'median_ms', pg_catalog.round(pg_catalog.percentile_cont(0.5) within group (order by c.total_ms) filter (where c.kind = 'call')),
    'p90_ms', pg_catalog.round(pg_catalog.percentile_cont(0.9) within group (order by c.total_ms) filter (where c.kind = 'call')),
    'input_tokens', coalesce(pg_catalog.sum(c.input_tokens) filter (where c.kind = 'call'), 0),
    'cached_tokens', coalesce(pg_catalog.sum(c.cached_tokens) filter (where c.kind = 'call'), 0),
    'output_tokens', coalesce(pg_catalog.sum(c.output_tokens) filter (where c.kind = 'call'), 0),
    'thinking_tokens', coalesce(pg_catalog.sum(c.thinking_tokens) filter (where c.kind = 'call'), 0),
    'context_tokens', coalesce(pg_catalog.max(c.input_tokens) filter (where c.kind = 'call'), 0),
    'compactions', pg_catalog.count(*) filter (where c.kind = 'compaction'),
    'retries', pg_catalog.count(*) filter (where c.kind = 'retry')
  ) end
  from public.model_calls c where c.thread_id = thread.id;
$$;

revoke all on function public.thread_pace(public.threads) from public, anon, authenticated, service_role;
grant execute on function public.thread_pace(public.threads) to service_role;
