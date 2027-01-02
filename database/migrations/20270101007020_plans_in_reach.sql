-- Narrows the policy of the owner: no plan of a project whose access was lost.
create policy plans_in_reach on public.plans as restrictive for select to authenticated using (private.reaches_thread(thread_id));
