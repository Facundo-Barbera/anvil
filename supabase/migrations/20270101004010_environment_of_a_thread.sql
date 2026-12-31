-- What the thread read from .anvil/environment.yml when its first machine started. Null until then.
alter table public.threads add column environment jsonb check (jsonb_typeof(environment) = 'object');

-- The first answer stays. It is also what the repository says now, so later threads and the settings see it.
create function public.set_environment(p_thread_id text, p_environment jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
begin
  update public.threads set environment = p_environment
  where id = p_thread_id and environment is null
  returning * into thread;
  -- A thread without access did not read the file.
  if not found or thread.repository is null or thread.access = 'none' then
    return;
  end if;
  if p_environment #>> '{template,key}' is null then
    delete from public.environments where repository = lower(thread.repository);
  else
    insert into public.environments as e (repository, key) values (lower(thread.repository), p_environment #>> '{template,key}')
    on conflict (repository) do update set key = excluded.key, read_at = pg_catalog.clock_timestamp();
  end if;
end;
$$;

revoke all on function public.set_environment(text, jsonb) from public, anon, authenticated;
grant execute on function public.set_environment(text, jsonb) to service_role;
