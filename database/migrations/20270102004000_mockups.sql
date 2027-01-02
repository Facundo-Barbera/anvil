-- Mockups of any project: what a bot or a thread drew to look at, each as versions that never change. What a version shows are
-- files in S3 under mockups/<id of the version>/, and `files` says which.
create table public.mockups (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.people (user_id),
  project_id uuid not null references public.projects (id),
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  title text not null check (btrim(title) <> ''),
  description text not null default '',
  -- Mockups of a project with the same one are proposals for the same thing, and are compared with each other.
  proposal_group text check (btrim(proposal_group) <> ''),
  -- The plan that it belongs to, which is a thread.
  plan_id text references public.threads (id),
  latest_version integer not null check (latest_version > 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (project_id, slug)
);
create index mockups_owner on public.mockups (owner_id, updated_at desc);
create index mockups_plan on public.mockups (plan_id) where plan_id is not null;

create table public.mockup_versions (
  id uuid primary key,
  mockup_id uuid not null references public.mockups (id) on delete cascade,
  version integer not null check (version > 0),
  -- The path and the size of each file. index.html is the one that opens.
  files jsonb not null check (jsonb_typeof(files) = 'array' and jsonb_array_length(files) > 0),
  note text check (btrim(note) <> ''),
  -- The bot that saved it, or null when a thread did it by itself.
  client_id uuid references public.clients (id),
  thread_id text references public.threads (id),
  recipe_run_id text references public.recipe_runs (id),
  created_at timestamptz not null default clock_timestamp(),
  unique (mockup_id, version),
  check (client_id is not null or thread_id is not null)
);
