alter table public.plans drop constraint plans_html_check;

alter table public.artifacts
  drop constraint artifacts_name_check,
  add constraint artifacts_name_check check (name <> '');

drop function public.reserve_thread(integer, timestamptz);
drop function public.release_thread(text, integer);
drop function public.beat_turn(text, integer);
