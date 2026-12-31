-- What a window of anvil shows as a notification: a thread or a flow that ended, failed or needs its owner. An open page
-- asks it now and then with the session of the person, also while nobody looks at it.

-- Each line has a key, so that who asks tells it once. It goes back a minute further than asked, because a change can
-- be stored a moment after a later one. Without p_after it only says where to begin.
create function public.news_as_me(p_after timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  since timestamptz := coalesce(p_after, pg_catalog.now()) - interval '1 minute';
  -- As long as the list of threads waits before it says that a machine is silent.
  silent interval := interval '2 minutes';
begin
  if not private.signed_in() then
    raise insufficient_privilege using message = 'Sign in again';
  end if;
  return pg_catalog.jsonb_build_object('at', pg_catalog.now(), 'news', (
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n) - 'moment' order by n.moment), '[]')
    from (
      -- A thread of a flow only speaks for itself when its plan waits. The flow tells the rest.
      select pg_catalog.concat_ws(' ', t.id, t.state_version) as key, t.id as thread, t.recipe_run_id as run, t.title,
        case when t.state = 'waiting' then 'plan' when public.went_wrong(t) then 'failed' else 'finished' end as kind,
        h.created_at as moment
      from public.threads t join public.thread_history h on h.thread_id = t.id and h.state_version = t.state_version
      where t.owner_id = me and t.updated_at > since and h.created_at > since
        and (public.place(t) = 'current' and public.unread(t)
          or public.place(t) in ('current', 'run') and t.state = 'waiting')
        -- A plan that its owner just gave to a flow. The flow has the news from then on.
        and not exists (select 1 from public.thread_history a
          where a.thread_id = t.id and a.state_version = t.state_version - 2 and a.detail ? 'handed_over')
      union all
      select pg_catalog.concat_ws(' ', t.id, t.state_version, 'silent'), t.id, null, t.title, 'silent', m.seen_at + silent
      from public.threads t
      cross join lateral (select pg_catalog.max(seen_at) as seen_at from public.machines where thread_id = t.id) m
      where t.owner_id = me and t.state = 'running' and public.place(t) = 'current'
        and m.seen_at + silent > since and m.seen_at + silent <= pg_catalog.now()
      union all
      select pg_catalog.concat_ws(' ', r.id, r.state_version), null, r.id, coalesce(r.asked, r.recipe),
        case r.state when 'failed' then 'failed' else 'finished' end, r.updated_at
      from public.recipe_runs r
      where r.owner_id = me and r.is_test = private.is_e2e() and r.state in ('done', 'failed') and r.updated_at > since
      union all
      -- Who started a flow answers what it asks, unless it asks its owner.
      select pg_catalog.concat_ws(' ', r.id, c.job, c.name), null, r.id, coalesce(r.asked, r.recipe), 'question', c.created_at
      from public.recipe_runs r join public.recipe_records c on c.run_id = r.id
      where r.owner_id = me and r.is_test = private.is_e2e() and r.state in ('queued', 'running', 'waiting')
        and c.kind = 'wait' and c.state = 'pending' and c.options ? 'ask' and c.created_at > since
        and (c.options ->> 'for' = 'owner' or r.client_id is null)
    ) n));
end;
$$;

revoke all on function public.news_as_me(timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.news_as_me(timestamptz) to authenticated;
