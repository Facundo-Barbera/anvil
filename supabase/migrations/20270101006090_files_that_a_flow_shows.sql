-- The script of a flow writes which files a question shows and a step made, and anvil gives links to them. They have to be
-- of threads of the same person.
create function private.keep_files_of_person()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from pg_catalog.jsonb_path_query(pg_catalog.jsonb_build_array(new.options -> 'show', new.result -> 'artifacts'), '$[*][*].thread_id') as named
    join public.threads t on t.id = named #>> '{}'
    join public.recipe_runs r on r.id = new.run_id
    where t.owner_id <> r.owner_id
  ) then
    raise exception 'not_found';
  end if;
  return new;
end;
$$;
revoke all on function private.keep_files_of_person() from public, anon, authenticated, service_role;
create trigger keep_files_of_person before insert or update of options, result on public.recipe_records
for each row execute function private.keep_files_of_person();
