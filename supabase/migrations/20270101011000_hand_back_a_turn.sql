-- A worker that cannot run the model of a turn gives it back, and the machine starts again with the current worker. Only
-- while nobody began with the turn: a heartbeat with figures and a step says that somebody did.
create function public.hand_back_turn(p_thread_id text, p_state_version integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.threads
  where id = p_thread_id and state = 'running' and state_version = p_state_version
  for update;
  if not found then
    return false;
  end if;

  delete from public.thread_runs
  where thread_id = p_thread_id and state_version = p_state_version and heard_at is null;
  if not found then
    return false;
  end if;
  perform public.transition_thread(p_thread_id, 'requeue', 'system');
  return true;
end;
$$;

revoke all on function public.hand_back_turn(text, integer) from public, anon, authenticated;
grant execute on function public.hand_back_turn(text, integer) to service_role;
