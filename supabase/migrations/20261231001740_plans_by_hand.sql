-- A plan can be written by hand, by its owner or by a bot, without a thread that writes it first. It still has a thread,
-- because that is where its versions, its decisions and later its work are. That thread waits from its first moment, so
-- no machine starts for it. While it was only that, it shows as a plan and not as a thread.
do $$ begin lock table public.threads; end $$;

-- Without a default, because place reads the row of a thread and Postgres then refuses one. Null is no.
alter table public.threads add column only_plan boolean;

create or replace function public.place(thread public.threads)
returns text
language sql
stable
return case
  when thread.is_rehearsal then 'rehearsal'
  when thread.recipe_run_id is not null then 'run'
  -- Work that is about to start, or that could not start, is a matter of the thread.
  when thread.only_plan and thread.state in ('waiting', 'done', 'canceled') then 'plan'
  when thread.settled_at is not null then 'settled'
  when thread.snoozed_until > pg_catalog.statement_timestamp() then 'snoozed'
  else 'current'
end;

create or replace function private.place_follows_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.state in ('queued', 'running', 'waiting') then
    new.settled_at := null;
    new.settled_because := null;
    new.landed_at := null;
    new.landing_checked_at := null;
  end if;
  if new.state = 'waiting' or public.went_wrong(new) then
    new.snoozed_until := null;
  end if;
  -- A flow that takes over an approved plan ends the thread without a turn, and such a turn has no row here.
  if new.only_plan and new.state = 'running' and exists (select 1 from public.thread_runs where thread_id = new.id) then
    new.only_plan := false;
  end if;
  return new;
end;
$$;

-- Besides the thread itself, the owner can write the next version of any of their plans, and so can their bots. What a
-- token reaches is checked before this. A version for a thread that works stops that work, and one for a thread that is
-- over opens it again: in both cases the new version waits for a decision, as every version does.
create or replace function public.submit_plan(
  p_thread_id text,
  p_version integer,
  p_spec jsonb,
  p_html text,
  p_sha256 text,
  p_summary text,
  p_sections jsonb,
  p_actor_kind text,
  p_actor_id uuid default null,
  p_state_version integer default null
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  before public.threads;
  after public.threads;
begin
  if p_actor_kind is null or p_actor_kind not in ('owner', 'bot', 'system')
    or (p_actor_kind = 'bot') <> (p_actor_id is not null) then
    raise exception 'invalid_input';
  end if;

  select * into before from public.threads where id = p_thread_id for update;
  if not found or (p_actor_kind = 'bot' and not exists (
    select 1 from public.clients where id = p_actor_id and owner_id = before.owner_id
  )) then
    raise exception 'not_found';
  end if;

  if p_actor_kind = 'system'
    and (before.state <> 'running' or p_state_version is distinct from before.state_version) then
    raise exception 'version_conflict' using detail = before.state;
  end if;

  -- An open run already used what its thread answered, and nobody would hear of another answer.
  if before.state in ('done', 'failed', 'canceled') and exists (
    select 1 from public.recipe_runs where id = before.recipe_run_id and state in ('queued', 'running', 'waiting')
  ) then
    raise exception 'owned_by_recipe' using detail = before.state;
  end if;

  if p_version is distinct from coalesce(before.latest_plan_version, 0) + 1 then
    raise exception 'version_conflict' using detail = before.state;
  end if;

  insert into public.plans
    (thread_id, version, owner_id, spec, html, sha256, summary, sections, created_by_kind, created_by_id)
  values
    (before.id, p_version, before.owner_id, p_spec, p_html, p_sha256, p_summary, p_sections,
     p_actor_kind, p_actor_id);

  update public.threads set
    state = 'waiting',
    state_version = before.state_version + 1,
    waiting_for = 'approval',
    question = null,
    title = case when before.only_plan then p_spec ->> 'title' else before.title end,
    -- Work that began or ended starts again from its first step once this version is approved.
    workflow_step = case when p_actor_kind = 'system' or before.state = 'waiting' then before.workflow_step else 0 end,
    response = null,
    outputs = '{}',
    failure = null,
    latest_plan_version = p_version,
    latest_plan_sha256 = p_sha256,
    approved_plan_version = null,
    approved_plan_sha256 = null,
    updated_at = pg_catalog.clock_timestamp()
  where id = before.id
  returning * into after;

  delete from public.thread_runs where thread_id = before.id;

  perform public.record_thread_change(
    after, 'propose', before.state, p_actor_kind, p_actor_id,
    pg_catalog.jsonb_build_object('plan_version', p_version, 'plan_sha256', p_sha256)
  );
  return after;
end;
$$;

-- The thread of a new plan and its first version, at once. The version has the name of its thread in it, so whoever
-- calls this chooses the name. The same key makes the same plan once.
create function public.create_plan(
  p_thread_id text,
  p_owner_id uuid,
  p_client_id uuid,
  p_project_id uuid,
  p_repository text,
  p_access text,
  p_delivery jsonb,
  p_prompt text,
  p_idempotency_key text,
  p_spec jsonb,
  p_html text,
  p_sha256 text,
  p_summary text,
  p_sections jsonb,
  p_model text,
  p_effort text,
  p_fast boolean
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  kind text := case when p_client_id is null then 'owner' else 'bot' end;
begin
  perform private.keep_default_claude_account(p_owner_id);
  insert into public.threads
    (id, owner_id, client_id, project_id, title, prompt, profile, repository, access, delivery, idempotency_key,
     model, effort, fast, only_plan)
  values
    (p_thread_id, p_owner_id, p_client_id, p_project_id, p_spec ->> 'title', p_prompt, 'code', p_repository, p_access,
     p_delivery, p_idempotency_key, p_model, p_effort, p_fast, true)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
    if created.owner_id <> p_owner_id or created.project_id is distinct from p_project_id
      or (select spec - 'identity' from public.plans where thread_id = created.id and version = 1)
        is distinct from p_spec - 'identity' then
      raise exception 'idempotency_conflict' using detail = created.state;
    end if;
    return created;
  end if;

  perform public.record_thread_change(created, 'create', null, kind, p_client_id, '{}');
  return public.submit_plan(
    created.id, 1, p_spec, p_html, p_sha256, p_summary, p_sections, kind, p_client_id
  );
end;
$$;

revoke all on function public.create_plan(
  text, uuid, uuid, uuid, text, text, jsonb, text, text, jsonb, text, text, text, jsonb, text, text, boolean
) from public, anon, authenticated;
grant execute on function public.create_plan(
  text, uuid, uuid, uuid, text, text, jsonb, text, text, jsonb, text, text, text, jsonb, text, text, boolean
) to service_role;

create or replace function public.news_as_me(p_after timestamptz default null)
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
          -- Whoever writes a version of a plan by hand knows that it waits.
          or public.place(t) in ('current', 'run', 'plan') and t.state = 'waiting' and h.actor_kind <> 'owner')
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
