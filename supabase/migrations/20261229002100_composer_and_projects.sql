grant insert (owner_id, name, repository) on public.projects to service_role;

insert into public.projects (owner_id, name, repository)
select id, 'anvil', 'Facundo-Barbera/anvil'
from auth.users
where encode(sha256(convert_to(lower(email), 'UTF8')), 'hex')
  = 'cf7b3ebfb3cce83c9efb5d69892aa3b1e97895a52ed7e3e052536969c14e58dd'
on conflict (owner_id, name) do nothing;

create table public.thread_parts (
  thread_id text not null references public.threads (id),
  state_version integer not null,
  seq integer not null,
  part jsonb not null check (jsonb_typeof(part) = 'object'),
  primary key (thread_id, state_version, seq)
);

alter table public.thread_parts enable row level security;
revoke all on table public.thread_parts from public, anon, authenticated, service_role;
grant select, insert, update on table public.thread_parts to service_role;

drop function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb);

create function public.create_thread(
  p_prompt text,
  p_profile text,
  p_client_id uuid default null,
  p_project_id uuid default null,
  p_title text default null,
  p_access text default 'none',
  p_ask_first boolean default false,
  p_model text default null,
  p_idempotency_key text default null,
  p_repository text default null,
  p_delivery jsonb default null,
  p_attachments jsonb default '[]'
)
returns public.threads
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.threads;
  new_title text := coalesce(p_title, left(split_part(btrim(p_prompt, E' \t\r\n'), E'\n', 1), 80));
begin
  insert into public.threads
    (client_id, project_id, title, prompt, profile, access, ask_first, model, idempotency_key,
     repository, delivery)
  values
    (p_client_id, p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model, p_idempotency_key,
     p_repository, p_delivery)
  on conflict (client_id, idempotency_key) where idempotency_key is not null do nothing
  returning * into created;

  if not found then
    select * into strict created from public.threads
    where client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;

    if (created.project_id, created.title, created.prompt, created.profile,
        created.access, created.ask_first, created.model, created.repository, created.delivery)
      is distinct from
       (p_project_id, new_title, p_prompt, p_profile, p_access, p_ask_first, p_model,
        p_repository, p_delivery) then
      raise exception 'idempotency_conflict' using detail = created.state;
    end if;
    return created;
  end if;

  perform public.record_thread_change(
    created, 'create', null,
    case when p_client_id is null then 'owner' else 'bot' end, p_client_id,
    pg_catalog.jsonb_build_object('attachments', p_attachments)
  );
  return created;
end;
$$;

revoke all on function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_thread(text, text, uuid, uuid, text, text, boolean, text, text, text, jsonb, jsonb)
  to service_role;
