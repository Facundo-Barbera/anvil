-- The checks of anvil left their test data in the account of its owner. It moves to the e2e user, and is not deleted,
-- because many tables point at threads and runs. The bot release-check stays with the owner, with its tokens and write
-- grants: moving it would put a token the owner issued into the account of the e2e user.
do $$
declare
  person constant uuid := '3fa095dc-6079-493c-b416-9c915d38681a';
  e2e constant uuid := '21b44460-7a0c-4687-94f2-4cc79fd348f5';
  bots uuid[];
  thread_ids text[];
  run_ids text[];
  recipe_ids uuid[];
  -- From a project of the owner to the one of the e2e user with the same repository.
  moved_projects jsonb;
  plan_count bigint;
  kept_before bigint[];
  kept_after bigint[];
begin
  -- A database without these two has nothing to move.
  if (select count(*) from auth.users where id in (person, e2e)) <> 2 then
    return;
  end if;

  select coalesce(array_agg(id), '{}') into bots
  from public.clients where owner_id = person and name = 'release-check';

  select coalesce(array_agg(id), '{}') into thread_ids
  from public.threads
  where owner_id = person and (is_test or is_rehearsal or coalesce(client_id = any(bots), false));

  select coalesce(array_agg(id), '{}') into run_ids
  from public.recipe_runs
  where owner_id = person and (is_test or coalesce(client_id = any(bots), false));

  -- Only those where the bot saved every version.
  select coalesce(array_agg(r.id), '{}') into recipe_ids
  from public.recipes r
  where r.owner_id = person and r.name ~ '^anvil check [0-9]+$'
    and not exists (
      select 1 from public.recipe_versions v
      where v.recipe_id = r.id and not coalesce(v.client_id = any(bots), false)
    );

  select count(*) into plan_count
  from public.plans where owner_id = person and thread_id = any(thread_ids);

  select coalesce(jsonb_object_agg(theirs.id, mine.id), '{}') into moved_projects
  from public.projects theirs
  cross join lateral (
    select p.id from public.projects p
    where p.owner_id = e2e and lower(p.repository) = lower(theirs.repository)
    order by p.created_at
    limit 1
  ) mine
  where theirs.owner_id = person;

  kept_before := array[
    (select count(*) from public.threads where owner_id = person and id <> all(thread_ids)),
    (select count(*) from public.plans where owner_id = person and thread_id <> all(thread_ids)),
    (select count(*) from public.recipe_runs where owner_id = person and id <> all(run_ids)),
    (select count(*) from public.recipes where owner_id = person and id <> all(recipe_ids))
  ];

  raise notice 'To move: % threads, % plans, % recipe runs, % recipes',
    cardinality(thread_ids), plan_count, cardinality(run_ids), cardinality(recipe_ids);
  raise notice 'To keep: % threads, % plans, % recipe runs, % recipes',
    kept_before[1], kept_before[2], kept_before[3], kept_before[4];

  -- A Claude account belongs to one person, so a moved row cannot keep one of the owner's.
  -- Verify expects the mark of a test on every thread of the e2e user without the address of a rehearsal, and the
  -- earliest rehearsals of the composer have neither.
  update public.threads set
    owner_id = e2e,
    is_test = is_test or rehearsed_recipient is null,
    project_id = coalesce((moved_projects ->> project_id::text)::uuid, project_id),
    claude_account_id = null
  where id = any(thread_ids);

  update public.plans set owner_id = e2e where owner_id = person and thread_id = any(thread_ids);

  update public.recipe_runs set
    owner_id = e2e,
    project_id = coalesce((moved_projects ->> project_id::text)::uuid, project_id),
    claude_account_id = null
  where id = any(run_ids);

  update public.recipes set
    owner_id = e2e,
    project_id = coalesce((moved_projects ->> project_id::text)::uuid, project_id)
  where id = any(recipe_ids);

  kept_after := array[
    (select count(*) from public.threads where owner_id = person),
    (select count(*) from public.plans where owner_id = person),
    (select count(*) from public.recipe_runs where owner_id = person),
    (select count(*) from public.recipes where owner_id = person)
  ];

  raise notice 'Moved, now of the e2e user: % threads, % plans, % recipe runs, % recipes',
    (select count(*) from public.threads where owner_id = e2e and id = any(thread_ids)),
    (select count(*) from public.plans where owner_id = e2e and thread_id = any(thread_ids)),
    (select count(*) from public.recipe_runs where owner_id = e2e and id = any(run_ids)),
    (select count(*) from public.recipes where owner_id = e2e and id = any(recipe_ids));
  raise notice 'Left with the owner: % threads, % plans, % recipe runs, % recipes',
    kept_after[1], kept_after[2], kept_after[3], kept_after[4];
end;
$$;
