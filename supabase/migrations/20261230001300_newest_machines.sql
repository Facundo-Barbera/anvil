-- new_machine_seconds looks at the last 3 machines, and every page asks it several times. Without this it read all the
-- machines there ever were, with the history of their threads, and got slower with each new one.
create index machines_newest on public.machines (created_at desc);
