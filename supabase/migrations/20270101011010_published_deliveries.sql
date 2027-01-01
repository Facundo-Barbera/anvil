-- What became of the commits that a turn delivered. The worker reports a turn again until anvil could store its end, and
-- by then the default branch can have moved past these commits, so the push is not repeated.
create table public.published_deliveries (
  thread_id text not null references public.threads (id),
  state_version integer not null,
  commit text not null,
  published jsonb not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (thread_id, state_version, commit)
);

alter table public.published_deliveries enable row level security;
revoke all on table public.published_deliveries from public, anon, authenticated, service_role;
grant select, insert on table public.published_deliveries to service_role;
