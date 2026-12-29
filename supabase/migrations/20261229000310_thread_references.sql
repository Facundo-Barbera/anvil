alter table public.threads
  add foreign key (client_id) references public.clients (id),
  add foreign key (project_id) references public.projects (id);

create index threads_project on public.threads (project_id);
