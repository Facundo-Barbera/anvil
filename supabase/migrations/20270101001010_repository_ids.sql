-- The number of the repository on GitHub, because its name can move to somebody else. Null until anvil has looked it up.
alter table public.projects add column github_repository_id bigint;
grant insert (github_repository_id), update (github_repository_id) on public.projects to service_role;
