-- What a person reaches on GitHub decides what they see here. The publisher asks GitHub, and this keeps its last clear
-- answer for each project. A loss hides and stops. It deletes nothing, so an access that returns brings everything back.

alter table public.projects
  add column access_checked_at timestamptz,
  add column access_lost_at timestamptz,
  -- Only the owner of the database can set it. The publisher then answers as if GitHub had refused the person.
  add column rehearses_access_loss boolean not null default false;

-- What the publisher has to know about who asks. Null for somebody who is not in anvil.
create function public.standing_of(p_person uuid, p_repository text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'legacyAccounts', pg_catalog.to_jsonb(w.legacy_accounts),
    'isTest', w.is_test,
    'repositoryId', j.github_repository_id,
    'rehearsesLoss', coalesce(j.rehearses_access_loss, false),
    'isLost', j.access_lost_at is not null)
  from public.people w
  left join lateral (
    select * from public.projects p
    where p.owner_id = w.user_id and lower(p.repository) = lower(p_repository)
    order by p.created_at limit 1
  ) j on true
  where w.user_id = p_person;
$$;

-- The last clear answer of GitHub about a repository of a person: its number and its name of today, or a loss.
create function public.record_access(
  p_person uuid, p_repository text, p_lost boolean, p_repository_id bigint default null, p_name text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine uuid[];
  working record;
begin
  with changed as (
    update public.projects set
      access_checked_at = pg_catalog.clock_timestamp(),
      access_lost_at = case when p_lost then coalesce(access_lost_at, pg_catalog.clock_timestamp()) end,
      github_repository_id = coalesce(p_repository_id, github_repository_id),
      repository = coalesce(p_name, repository)
    where owner_id = p_person and lower(repository) = lower(p_repository)
    returning id
  )
  select pg_catalog.array_agg(id) into mine from changed;

  -- A repository that moved. Its threads go on under the new name.
  if p_name is not null and lower(p_name) <> lower(p_repository) then
    update public.threads set repository = p_name where project_id = any(mine) and lower(repository) = lower(p_repository);
  end if;

  if p_lost then
    for working in
      select id, state_version from public.threads where project_id = any(mine) and state in ('queued', 'running')
    loop
      perform public.fail_turn(working.id, working.state_version, pg_catalog.jsonb_build_object(
        'code', 'access_unavailable',
        'message', pg_catalog.format('Stopped: GitHub no longer gives you access to %s. Everything is kept, and shows again when the access returns.', p_repository)));
    end loop;
  end if;
end;
$$;

-- The projects to ask GitHub about: every 15 minutes, of who has a token of their own or is a test. Who still works with
-- the accounts from before the sign-in with GitHub is not asked about.
create function private.access_due()
returns setof public.projects
language sql
stable
security definer
set search_path = ''
as $$
  select j.* from public.projects j join public.people w on w.user_id = j.owner_id
  where j.repository is not null and w.legacy_accounts = '{}' and (w.is_test or w.github_id is not null)
    and coalesce(j.access_checked_at, '-infinity') < pg_catalog.clock_timestamp() - interval '15 minutes';
$$;

-- They count as asked from here on, so an outage waits for the next time.
create function public.take_access_checks()
returns table (person uuid, repository text)
language sql
security definer
set search_path = ''
as $$
  update public.projects j set access_checked_at = pg_catalog.clock_timestamp()
  from private.access_due() d where j.id = d.id
  returning j.owner_id, j.repository;
$$;

-- Whether a thread, a run or a recipe belongs to a project that its person lost. A query filters by it like by a column.
create function public.hidden(thread public.threads)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.projects j where j.id = thread.project_id and j.access_lost_at is not null);
$$;

create function public.hidden(run public.recipe_runs)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.projects j where j.id = run.project_id and j.access_lost_at is not null);
$$;

-- The recipe of a plan has the whole plan in it.
create function public.hidden(recipe public.recipes)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.projects j where j.id = recipe.project_id and j.access_lost_at is not null);
$$;

-- What a page reads with the session of the person. This only narrows the policy of the owner.
create policy projects_in_reach on public.projects as restrictive for select to authenticated using (access_lost_at is null);

create function private.reaches_thread(p_thread_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select not public.hidden(t) from public.threads t where t.id = p_thread_id), false);
$$;

-- The functions below keep what they do. Each gets a new one before it, under its name, that leaves out what is hidden.
create function private.lost_projects(p_owner uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.string_agg(id::text, ',' order by id) from public.projects where owner_id = p_owner and access_lost_at is not null;
$$;

alter function public.threads_mark(uuid, boolean) rename to threads_mark_of_all;
create function public.threads_mark(p_owner_id uuid, p_rehearsals boolean)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.concat_ws(' ', public.threads_mark_of_all(p_owner_id, p_rehearsals), private.lost_projects(p_owner_id));
$$;

alter function public.runs_mark(uuid, boolean) rename to runs_mark_of_all;
create function public.runs_mark(p_owner_id uuid, p_tests boolean)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.concat_ws(' ', public.runs_mark_of_all(p_owner_id, p_tests), private.lost_projects(p_owner_id));
$$;

alter function public.look(uuid, boolean, boolean, boolean, text, integer, integer, text, text) rename to look_at_all;
create function public.look(
  p_owner_id uuid, p_marks boolean, p_tests boolean, p_rehearsals boolean, p_thread_id text default null, p_turn integer default null,
  p_from integer default 0, p_seen text default null, p_run_id text default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.look_at_all(p_owner_id, p_marks, p_tests, p_rehearsals,
    case when private.reaches_thread(p_thread_id) then p_thread_id end, p_turn, p_from, p_seen, p_run_id);
$$;

alter function private.plans_of(uuid) rename to all_plans_of;
create function private.plans_of(p_owner uuid)
returns table (
  id text, state_version integer, title text, thread_title text, summary text, project_id uuid, project text, author text, author_name text,
  version integer, state text, detail text, run_id text, run_title text, run_state text, is_step boolean,
  updated_at timestamptz, archived_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select p.* from private.all_plans_of(p_owner) p
  where not exists (select 1 from public.projects j where j.id = p.project_id and j.access_lost_at is not null);
$$;

alter function private.work_is_due() rename to other_work_is_due;
create function private.work_is_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- checkAccess
  select private.other_work_is_due() or exists (select 1 from private.access_due());
$$;

revoke all on function
  public.standing_of(uuid, text),
  public.record_access(uuid, text, boolean, bigint, text),
  private.access_due(),
  public.take_access_checks(),
  public.hidden(public.threads),
  public.hidden(public.recipe_runs),
  public.hidden(public.recipes),
  private.reaches_thread(text),
  private.lost_projects(uuid),
  public.threads_mark_of_all(uuid, boolean),
  public.threads_mark(uuid, boolean),
  public.runs_mark_of_all(uuid, boolean),
  public.runs_mark(uuid, boolean),
  public.look_at_all(uuid, boolean, boolean, boolean, text, integer, integer, text, text),
  public.look(uuid, boolean, boolean, boolean, text, integer, integer, text, text),
  private.plans_of(uuid),
  private.work_is_due()
from public, anon, authenticated, service_role;

grant execute on function
  public.standing_of(uuid, text),
  public.record_access(uuid, text, boolean, bigint, text),
  public.take_access_checks(),
  public.hidden(public.threads),
  public.hidden(public.recipe_runs),
  public.hidden(public.recipes),
  public.threads_mark(uuid, boolean),
  public.runs_mark(uuid, boolean),
  public.look(uuid, boolean, boolean, boolean, text, integer, integer, text, text)
to service_role;
grant execute on function private.reaches_thread(text) to authenticated;
