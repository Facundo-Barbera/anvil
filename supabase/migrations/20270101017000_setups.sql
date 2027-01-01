-- What happens between a queued turn and the first answer of its agent, or between the start of a dev server and its first page,
-- step by step. Each part that does something says so itself: the website, the boot script and the worker.
--
-- None of this reads a row for update or writes to threads, thread_runs or machines, so a report never waits for a heartbeat or a
-- review, and never holds one back. That is also why nothing here refers to those tables: checking a reference locks a row.
create table public.setups (
  id bigint generated always as identity primary key,
  -- A thread and the version it was queued with, or a project and the run of its dev server.
  thread_id text,
  project_id uuid,
  version integer not null,
  attempt integer not null default 1,
  -- ec2-small, ec2-large or fargate. Null until the workflow of the thread was read.
  machine text,
  -- A machine that was off and starts again from its disk.
  again boolean not null default false,
  key_hash bytea not null unique,
  -- How long the steps usually take in which there is no machine yet that could say anything: milliseconds by step.
  expected jsonb not null default '{}',
  began_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  check ((thread_id is null) <> (project_id is null))
);
create unique index setups_thread on public.setups (thread_id, version, attempt) where thread_id is not null;
create unique index setups_project on public.setups (project_id, version) where project_id is not null;

create table public.setup_steps (
  setup_id bigint not null references public.setups (id) on delete cascade,
  step text not null check (step ~ '^[a-z]{1,20}$'),
  state text not null check (state in ('running', 'done', 'skipped', 'failed')),
  began_at timestamptz not null,
  ended_at timestamptz,
  -- Why it failed or was not needed, or what there is to know about it.
  note text check (length(note) <= 500),
  primary key (setup_id, step),
  check ((state = 'running') = (ended_at is null))
);

alter table public.setups enable row level security;
alter table public.setup_steps enable row level security;
revoke all on table public.setups, public.setup_steps from public, anon, authenticated, service_role;

-- The steps in which there is no machine yet that could say anything. Most starts of a dev server skip its container, so the last
-- ones that did a step are found by the step and not among the last starts.
create index setup_steps_usual on public.setup_steps (step, setup_id)
  where state = 'done' and step in ('request', 'start', 'container', 'provision');

-- The median of the last times that each step was done in a start of the same kind. A step without any is missing.
create function private.usual_setup(p_machine text, p_again boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_object_agg(usual.step, usual.ms), '{}')
  from (
    select early.step, pg_catalog.round(1000 * percentile_cont(0.5) within group (order by extract(epoch from recent.took)))::bigint as ms
    from pg_catalog.unnest(array['request', 'start', 'container', 'provision']) as early (step)
    cross join lateral (
      select s.ended_at - s.began_at as took
      from public.setup_steps s
      join public.setups r on r.id = s.setup_id
      where s.step = early.step and s.state = 'done' and s.step in ('request', 'start', 'container', 'provision')
        and r.again = p_again and (r.machine = p_machine or p_machine is null and r.machine <> 'fargate')
      order by s.setup_id desc limit 50
    ) recent
    group by early.step
  ) usual;
$$;

-- The key reports about this start and opens nothing else. A dev server that waited for its container goes on with the start it
-- has, with another key.
create function public.begin_setup(p_key text, p_version integer, p_thread_id text default null, p_project_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  hash bytea := pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8'));
  try integer := 1;
  kind text := 'fargate';
  from_disk boolean := false;
  started bigint;
begin
  if pg_catalog.length(p_key) < 32 then
    raise exception 'The key is too short';
  end if;
  if p_thread_id is null then
    update public.setups set key_hash = hash where project_id = p_project_id and version = p_version;
    if found then
      return;
    end if;
  else
    select t.workflow ->> 'runsOn' into kind from public.threads t where t.id = p_thread_id;
    select coalesce(max(r.attempts), 1) into try from public.thread_runs r where r.thread_id = p_thread_id and r.state_version = p_version;
    from_disk := exists (select 1 from public.machines m where m.thread_id = p_thread_id and m.state <> 'destroyed');
    -- AWS had no room or the machine was still going off, which does not count as an attempt.
    delete from public.setups where thread_id = p_thread_id and version = p_version and attempt = try;
  end if;
  insert into public.setups (thread_id, project_id, version, attempt, machine, again, key_hash, expected)
  values (p_thread_id, p_project_id, p_version, try, kind, from_disk, hash, private.usual_setup(kind, from_disk))
  returning id into started;
  insert into public.setup_steps (setup_id, step, state, began_at) values (started, 'request', 'running', pg_catalog.clock_timestamp());
end;
$$;

-- What one part of a start knows about its steps, all of them each time, so that a lost message does no harm. "began" and "ended"
-- are how many milliseconds ago that was, because the clocks differ. A step that ended stays as it is.
create function public.report_setup(p_key text, p_steps jsonb, p_over boolean default false, p_machine text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine public.setups;
  moment timestamptz := pg_catalog.clock_timestamp();
begin
  select * into mine from public.setups
  where key_hash = pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')) and began_at > moment - interval '12 hours';
  if not found then
    return false;
  end if;

  insert into public.setup_steps as s (setup_id, step, state, began_at, ended_at, note)
  select mine.id, r.step, r.state,
    greatest(mine.began_at, moment - pg_catalog.make_interval(secs => r.began / 1000)),
    case when r.state <> 'running' then greatest(mine.began_at, moment - pg_catalog.make_interval(secs => coalesce(r.ended, 0) / 1000)) end,
    pg_catalog.left(r.note, 500)
  from pg_catalog.jsonb_to_recordset(p_steps) as r (step text, state text, began double precision, ended double precision, note text)
  where not exists (
    select 1 from public.setup_steps k
    where k.setup_id = mine.id and k.step = r.step
      and (k.state <> 'running' or r.state = 'running' and k.note is not distinct from coalesce(pg_catalog.left(r.note, 500), k.note))
  )
  order by r.step
  on conflict (setup_id, step) do update set
    state = excluded.state,
    -- greatest() leaves out what is null, and a step that is still running has no end.
    ended_at = case when excluded.ended_at is not null then greatest(s.began_at, excluded.ended_at) end,
    note = coalesce(excluded.note, s.note)
  where s.state = 'running';

  if p_machine is not null and mine.machine is distinct from p_machine then
    update public.setups set machine = p_machine, expected = private.usual_setup(p_machine, again) where id = mine.id;
  end if;
  if p_over and mine.ended_at is null then
    update public.setups set ended_at = moment where id = mine.id and ended_at is null;
  end if;
  return true;
end;
$$;

create function private.setup_shown(setup public.setups)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'version', setup.version, 'attempt', setup.attempt, 'machine', setup.machine, 'again', setup.again, 'expected', setup.expected,
    'beganAt', setup.began_at, 'endedAt', setup.ended_at,
    'steps', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'step', s.step, 'state', s.state, 'beganAt', s.began_at, 'endedAt', s.ended_at, 'note', s.note
      ) order by s.began_at, s.step), '[]')
      from public.setup_steps s where s.setup_id = setup.id
    ));
$$;

-- The last start of the machine of a thread, also long after it.
create function public.thread_setup(thread public.threads)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.setup_shown(s) from public.setups s
  where s.thread_id = thread.id order by s.version desc, s.attempt desc limit 1;
$$;

-- And of each dev server of a person.
create function public.server_setups(p_owner uuid)
returns table (project_id uuid, setup jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select d.project_id, private.setup_shown(s) from public.dev_servers d
  join public.setups s on s.project_id = d.project_id and s.version = d.run
  where d.owner_id = p_owner;
$$;

-- As before, and another one when a start begins or is over. What happens in between comes with the look itself.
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
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', m.id, m.delivered_at, m.removing_at, m.removed_at), ',' order by m.created_at, m.id)
      from public.thread_messages m where m.thread_id = thread.id),
    (select pg_catalog.max(a.seq) from public.artifacts a where a.thread_id = thread.id),
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', l.lost_at, l.examined_at, l.journal_ended_at), ',' order by l.lost_at)
      from public.lost_machines l where l.thread_id = thread.id),
    (select pg_catalog.concat_ws(' ', s.version, s.attempt, s.ended_at)
      from public.setups s where s.thread_id = thread.id order by s.version desc, s.attempt desc limit 1),
    case when thread.state in ('queued', 'running', 'waiting') then public.work_mark(thread.id) end)));
end;
$$;

-- As before, and while the machine of this turn starts also how far it is. Only look asks it, which leaves out a thread whose
-- repository its person does not reach any more.
create or replace function public.look_at_all(
  p_owner_id uuid, p_marks boolean, p_tests boolean, p_rehearsals boolean, p_thread_id text default null, p_turn integer default null,
  p_from integer default 0, p_seen text default null, p_run_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_version integer;
  written text;
  starting jsonb;
  answer jsonb := '{}';
begin
  if p_marks then
    answer := pg_catalog.jsonb_build_object(
      'threads', public.threads_mark(p_owner_id, p_rehearsals), 'runs', public.runs_mark(p_owner_id, p_tests),
      'view', (select public.view_mark(t) from public.threads t where t.id = p_thread_id and t.owner_id = p_owner_id),
      'run', (select public.run_mark(r) from public.recipe_runs r where r.id = p_run_id and r.owner_id = p_owner_id));
  end if;
  select t.state_version into current_version from public.threads t where t.id = p_thread_id and t.owner_id = p_owner_id;
  if not found then
    return answer;
  end if;
  answer := answer || pg_catalog.jsonb_build_object('version', current_version);
  if p_turn is distinct from current_version then
    return answer;
  end if;
  select private.setup_shown(s) into starting from public.setups s
  where s.thread_id = p_thread_id and s.version in (p_turn, p_turn - 1)
    and (s.ended_at is null or s.ended_at > pg_catalog.now() - interval '15 seconds')
  order by s.version desc, s.attempt desc limit 1;
  if starting is not null then
    answer := answer || pg_catalog.jsonb_build_object('setup', starting);
  end if;
  select pg_catalog.concat_ws('.', p.seq, p.xmin) into written from public.thread_parts p
  where p.thread_id = p_thread_id and p.state_version = p_turn order by p.seq desc limit 1;
  if written is distinct from p_seen then
    answer := answer || pg_catalog.jsonb_build_object('seen', written, 'parts',
      (select pg_catalog.jsonb_agg(p.part order by p.seq) from public.thread_parts p
        where p.thread_id = p_thread_id and p.state_version = p_turn and p.seq >= p_from));
  end if;
  return answer;
end;
$$;

revoke all on function
  private.usual_setup(text, boolean),
  private.setup_shown(public.setups),
  public.begin_setup(text, integer, text, uuid),
  public.report_setup(text, jsonb, boolean, text),
  public.thread_setup(public.threads),
  public.server_setups(uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.begin_setup(text, integer, text, uuid),
  public.thread_setup(public.threads),
  public.server_setups(uuid)
to service_role;
-- Whoever calls it without a key learns nothing.
grant execute on function public.report_setup(text, jsonb, boolean, text) to anon;
