-- The flow that anvil makes from a plan does what "Many parts at once" did, so nobody starts that one any more. Its
-- versions stay for the runs that it had, and for whoever wants to save it again.
select public.delete_recipe(id) from public.recipes where name = 'ten-one-two-one' and deleted_at is null;
