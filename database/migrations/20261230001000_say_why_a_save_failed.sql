-- How the last start only to save the work of this machine ended. Without an error, the work was saved.
alter table public.machines
  add column save_tried_at timestamptz,
  add column save_error text;

create function public.record_save(p_thread_id text, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.machines set save_tried_at = pg_catalog.clock_timestamp(), save_error = p_error
  where thread_id = p_thread_id and state <> 'destroyed';
  -- A later worker can save what an earlier one could not, and then the notice is no longer true.
  if p_error is null then
    delete from public.notices where thread_id = p_thread_id and kind = 'save_failed';
  end if;
end;
$$;

revoke all on function public.record_save(text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_save(text, text) to service_role;

create or replace function public.describe_machine(p_thread_id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.format('Machine %s (%s) is %s', m.id, m.runs_on, m.state)
    || coalesce(', last answered at ' || public.utc(m.seen_at), ', never answered')
    || coalesce('. Last figures, at ' || public.utc(m.vitals_at) || ': ' || public.describe_vitals(m.vitals), '')
    || case when m.save_tried_at > t.updated_at
      then coalesce('. Its work could not be saved at ' || public.utc(m.save_tried_at) || ': ' || m.save_error, '') else '' end
    || '.'
  from public.machines m
  join public.threads t on t.id = m.thread_id
  where m.thread_id = p_thread_id
  order by m.started_at desc
  limit 1;
$$;
