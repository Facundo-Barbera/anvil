-- A wait can now say that it is for the owner, and visual-evidence does. Its open ones were asked before that.
update public.recipe_records c
set options = c.options || '{"for": "owner"}'
from public.recipe_runs r
where r.id = c.run_id and r.recipe = 'visual-evidence' and c.kind = 'wait' and c.state = 'pending' and c.options ? 'ask';
