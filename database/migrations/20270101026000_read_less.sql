-- On 2027-01-01 the database stood still again. Its server has 455 MB of memory and most of the cache of Postgres is in swap, so what
-- a question reads can come from a slow disk although Postgres says that it had it. These read whole threads to look at one
-- or two columns: a function that gets a thread, and is not written into the question, gets it with its prompt and its
-- outputs unpacked. One with settings of its own is never written into the question. They name everything with its schema, so they need none.
alter function public.went_wrong(public.threads) reset all;
alter function public.hidden(public.threads) reset all;
alter function public.hidden(public.recipe_runs) reset all;
alter function public.hidden(public.recipes) reset all;

-- Only for a thread that waits is its account looked up, and then by its id.
create function public.claude_wait_of(p_thread_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object('name', a.name, 'until', a.held_until)
  from (select (private.claude_account_for(t)).* from public.threads t where t.id = p_thread_id) a
  where a.held_until > pg_catalog.clock_timestamp();
$$;
revoke all on function public.claude_wait_of(text) from public, anon, authenticated, service_role;
grant execute on function public.claude_wait_of(text) to service_role;

create or replace function public.waits_for_claude(thread public.threads)
returns jsonb
language sql
stable
return case when thread.state = 'queued' then public.claude_wait_of(thread.id) end;

drop function public.claude_wait_of(public.threads);

-- A server that somebody stopped while the database did not answer is stopped and did not fail.
create or replace function public.record_dev_servers(p_servers jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.dev_server_runs r set started_at = o.started_at, ended_at = o.stopped_at
  from pg_catalog.jsonb_to_recordset(p_servers) as o (project uuid, run integer, started_at timestamptz, stopped_at timestamptz)
  where r.project_id = o.project and r.run = o.run;

  update public.dev_servers s set
    address = coalesce(o.address, s.address),
    address_ready = coalesce(o.address_ready, s.address_ready),
    state = case when o."on" or s.state not in ('starting', 'running') then s.state
      when o.reason = 'anvil stopped it' then 'stopped' else 'failed' end,
    log = case when o."on" or s.state not in ('starting', 'running') then s.log
      when o.reason = 'anvil stopped it' then null else coalesce(o.reason, 'AWS stopped it and did not say why.') end,
    updated_at = case when o."on" or s.state not in ('starting', 'running') then s.updated_at else pg_catalog.clock_timestamp() end
  from pg_catalog.jsonb_to_recordset(p_servers)
    as o (project uuid, run integer, "on" boolean, reason text, address text, address_ready boolean)
  where s.project_id = o.project and s.run = o.run;
end;
$$;
