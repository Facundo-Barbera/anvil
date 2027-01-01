-- AWS ran the job of every minute also when there was nothing to do, day and night. Now the database, which has every piece of
-- work as a row, looks by itself and calls AWS only when something is due. Nothing is turned on or off, so nothing can stay
-- asleep: a row that makes work is seen at the next minute, and a call that got lost is made again a minute later.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

-- Where the backend is, and the key with which the database calls it. Every release stores the address.
create table private.waking (
  is_one boolean primary key default true check (is_one),
  url text,
  key text not null default gen_random_uuid()::text || gen_random_uuid()::text,
  released_at timestamptz
);
insert into private.waking default values;
alter table private.waking enable row level security;
revoke all on table private.waking from public, anon, authenticated, service_role;

create function public.set_waking(p_url text)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.waking set url = p_url, released_at = pg_catalog.clock_timestamp() where is_one;
$$;

create function public.is_waking_key(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.waking where key = p_key);
$$;

-- The changes that may have landed: once when a thread ended, then when GitHub says that somebody pushed, and every 5 minutes
-- while their person looks.
create function private.landings_due()
returns setof public.threads
language sql
stable
security definer
set search_path = ''
as $$
  select t.* from public.threads t
  where t.settled_at is null and t.state = 'done' and t.outputs -> 'delivery' ->> 'status' = 'published'
    and t.landed_at is null and t.pinned_at is null and t.recipe_run_id is null and t.repository is not null
    and (t.landing_checked_at is null
      or t.landing_checked_at < pg_catalog.clock_timestamp() - interval '5 minutes' and private.looks(t.owner_id)
      or exists (select 1 from public.github_webhooks h
        where h.repository = pg_catalog.lower(t.repository) and h.event = 'push' and h.heard_at > t.landing_checked_at));
$$;

create function public.landings_due()
returns setof public.threads
language sql
stable
security definer
set search_path = ''
as $$
  select * from private.landings_due();
$$;

-- The projects to ask GitHub about: every 15 minutes, of who has a token of their own or is a test, while they look or
-- something of the project works.
create or replace function private.access_due()
returns setof public.projects
language sql
stable
security definer
set search_path = ''
as $$
  select j.* from public.projects j join public.people w on w.user_id = j.owner_id
  where j.repository is not null and w.legacy_accounts = '{}' and (w.is_test or w.github_id is not null)
    and coalesce(j.access_checked_at, '-infinity') < pg_catalog.clock_timestamp() - interval '15 minutes'
    and (private.looks(j.owner_id)
      or exists (select 1 from public.threads t where t.project_id = j.id and t.state in ('queued', 'running'))
      or exists (select 1 from public.recipe_runs r where r.project_id = j.id and r.state in ('queued', 'running')));
$$;

-- The same as before, but for lookForLandings.
create or replace function private.other_work_is_due()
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
    or exists (select 1 from private.event_waits())
    -- emailNotices
    or exists (
      select 1 from public.notices n
      where n.kind in ('long_task', 'save_failed') and n.emailed_at is null and n.recipient is null
        and n.created_at > pg_catalog.clock_timestamp() - interval '23 hours')
    -- lookForLandings
    or exists (select 1 from private.landings_due());
$$;

-- What only AWS can look after. A machine that is off is looked at when its work may still have to be saved, which is at once
-- and 10 and 20 minutes later, and when its disk has to go, see decide in infra/machines/policy.ts. One that could not be
-- saved waits for a new worker, which a release brings.
create function private.aws_is_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.threads where state = 'running')
    or exists (
      select 1 from public.machines m
      join public.threads t on t.id = m.thread_id
      cross join lateral (select pg_catalog.clock_timestamp() - coalesce(m.stopped_at, '-infinity') as off) o
      where m.state in ('starting', 'running', 'stopping')
        or m.state = 'stopped' and (m.missing_since is not null or case
          when exists (select 1 from public.notices n where n.thread_id = t.id and n.state_version = t.state_version and n.kind = 'save_failed')
            then exists (select 1 from private.waking w where w.released_at > pg_catalog.clock_timestamp() - interval '11 minutes')
          else t.settled_at is not null or t.state = 'canceled' or (t.is_test or t.is_rehearsal) and t.keeps_machine is not true
            or o.off < interval '3 minutes'
            or o.off between interval '10 minutes' and interval '13 minutes'
            or o.off between interval '20 minutes' and interval '23 minutes'
            or o.off > interval '4 hours'
        end))
    or exists (select 1 from public.environment_builds where state = 'building')
    -- The disk of a dev server becomes a snapshot within minutes, and that goes after 4 hours.
    or exists (
      select 1 from public.dev_servers s
      where s.state in ('building', 'starting', 'running')
        or s.updated_at > pg_catalog.clock_timestamp() - interval '10 minutes'
        or s.updated_at between pg_catalog.clock_timestamp() - interval '4 hours 10 minutes' and pg_catalog.clock_timestamp() - interval '4 hours')
    or exists (select 1 from public.dev_server_switch where not is_on and changed_at > pg_catalog.clock_timestamp() - interval '65 minutes');
$$;

-- Nobody waits for the answer. If it does not arrive, the next minute calls again.
create function private.wake_if_due()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  backend private.waking;
begin
  select * into backend from private.waking;
  if backend.url is not null and (private.aws_is_due() or private.work_is_due()) then
    perform net.http_post(url => backend.url, body => '{}'::jsonb, timeout_milliseconds => 10000,
      headers => pg_catalog.jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || backend.key));
  end if;
end;
$$;

-- The threads settle here now, which needs nothing of AWS.
create or replace function public.watch_machines(p_key text, p_machines jsonb, p_observed_at timestamptz, p_ended jsonb default '[]')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  known public.direct_keys := private.direct_key(p_key);
  facts jsonb;
begin
  if known.key_hash is null or known.thread_id is not null then
    return null;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m)), '[]') into facts
  from public.review_machines(p_machines, p_observed_at, p_ended) m;
  return pg_catalog.jsonb_build_object('machines', facts, 'due', private.work_is_due());
end;
$$;

revoke all on function
  public.set_waking(text),
  public.is_waking_key(text),
  private.landings_due(),
  public.landings_due(),
  private.aws_is_due(),
  private.wake_if_due()
from public, anon, authenticated, service_role;
grant execute on function public.set_waking(text), public.is_waking_key(text), public.landings_due() to service_role;

select cron.schedule('anvil-wake', '* * * * *', 'select private.wake_if_due()');
-- pg_cron never forgets a run by itself.
select cron.schedule('anvil-settle', '* * * * *', $$select public.settle_by_rules(); delete from cron.job_run_details where end_time < now() - interval '1 day'$$);
