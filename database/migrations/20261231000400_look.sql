-- An open page asked for whole lists again and again to learn that nothing had changed. Each thing it shows now has a
-- mark, which is another one as soon as that thing would look different, and one question answers all the marks of a page.
-- Nothing is written for it.

-- What only a thread that is not over says about itself: its machine, its notices, and what it waits for. It is part of the
-- questions that use it, and the others keep their plans: making those plans again cost more than the answers.
create function public.work_mark(p_thread_id text)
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
    (select pg_catalog.concat_ws(' ', r.no_room, r.no_room_since) from public.thread_runs r where r.thread_id = p_thread_id));
$$;

-- What the page of a thread shows. While its machine is silent it is another one every minute, because the page says for
-- how long.
create function public.view_mark(thread public.threads)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', thread.state_version, thread.updated_at, thread.title, thread.read_version,
    thread.settled_at, thread.pinned_at, thread.snoozed_until, thread.snoozed_until > pg_catalog.now(),
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', m.id, m.delivered_at), ',' order by m.created_at, m.id)
      from public.thread_messages m where m.thread_id = thread.id),
    (select pg_catalog.max(a.seq) from public.artifacts a where a.thread_id = thread.id),
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', l.lost_at, l.examined_at, l.journal_ended_at), ',' order by l.lost_at)
      from public.lost_machines l where l.thread_id = thread.id),
    case when thread.state in ('queued', 'running', 'waiting') then public.work_mark(thread.id) end)));
end;
$$;

create function public.threads_mark(p_owner_id uuid, p_rehearsals boolean)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ',
    (select pg_catalog.concat_ws(' ', pg_catalog.count(*), pg_catalog.sum(pg_catalog.hash_record_extended(row(
          t.id, t.state_version, t.updated_at, t.title, t.read_version, t.settled_at, t.pinned_at, t.snoozed_until,
          t.snoozed_until > pg_catalog.now(), t.used_at,
          case when t.state in ('queued', 'running', 'waiting') then public.work_mark(t.id) end), 0)))
      from public.threads t where t.owner_id = p_owner_id and (p_rehearsals or not t.is_rehearsal)),
    (select pg_catalog.string_agg(p.name, ',' order by p.id) from public.projects p where p.owner_id = p_owner_id),
    (select pg_catalog.string_agg(c.name, ',' order by c.id) from public.clients c where c.owner_id = p_owner_id))));
end;
$$;

create function public.run_mark(run public.recipe_runs)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', run.state, run.state_version, run.updated_at,
    (select pg_catalog.string_agg(pg_catalog.concat_ws(' ', r.job, r.name, r.state, t.state, t.waiting_for, t.state_version), ',' order by r.job, r.name)
      from public.recipe_records r left join public.threads t on t.id = r.thread_id where r.run_id = run.id))));
end;
$$;

create function public.runs_mark(p_owner_id uuid, p_tests boolean)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select pg_catalog.md5(pg_catalog.concat_ws(' ', pg_catalog.count(*), pg_catalog.sum(pg_catalog.hashtextextended(
    case when r.state in ('queued', 'running', 'waiting') then public.run_mark(r)
      else pg_catalog.concat_ws(' ', r.id, r.state, r.state_version, r.updated_at) end, 0))))
  from public.recipe_runs r where r.owner_id = p_owner_id and r.is_test = p_tests);
end;
$$;

-- Everything an open page asks while somebody looks at it. Between two questions about its marks, a page that shows a turn
-- at work asks only for what is new there, which is one look at an index. With p_turn also what that turn wrote since p_from, unless
-- p_seen says that the page has it already: a worker always sends its parts up to the last one, so the last one tells.
create function public.look(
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
  public.view_mark(public.threads),
  public.work_mark(text),
  public.threads_mark(uuid, boolean),
  public.run_mark(public.recipe_runs),
  public.runs_mark(uuid, boolean),
  public.look(uuid, boolean, boolean, boolean, text, integer, integer, text, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.view_mark(public.threads),
  public.threads_mark(uuid, boolean),
  public.run_mark(public.recipe_runs),
  public.runs_mark(uuid, boolean),
  public.look(uuid, boolean, boolean, boolean, text, integer, integer, text, text)
to service_role;
