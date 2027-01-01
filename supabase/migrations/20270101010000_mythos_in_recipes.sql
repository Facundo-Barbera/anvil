-- The input of the flows of anvil that names a model lists what it accepts, so Mythos has to be in it. A version never
-- changes, so each gets a new one, by whoever saved the last.
create temporary table changed_recipes on commit drop as
select r.id, v.version + 1 as version, v.helpers_sha256, v.client_id,
  pg_catalog.replace(v.source, w.source_before, w.source_after) as source,
  pg_catalog.replace(v.definition::text, w.definition_before, w.definition_after)::json as definition
from public.recipes r
join public.recipe_versions v on v.recipe_id = r.id and v.version = r.latest_version
cross join (values (
$text$    model: {
      type: "choice",
      description: "The model of every thread. Without it, the one the run was started with. Fable only when the owner asked for it",
      options: { sonnet: "Sonnet, for simple tasks", opus: "Opus, for most work", fable: "Fable, only when the owner asked for it" },
      optional: true,
    },$text$,
$text$    model: {
      type: "choice",
      description: "The model of every thread. Without it, the one the run was started with. Fable and Mythos only when the owner asked for it",
      options: { sonnet: "Sonnet, for simple tasks", opus: "Opus, for most work", fable: "Fable, only when the owner asked for it", mythos: "Mythos, only when the owner asked for it" },
      optional: true,
    },$text$,
$text$"model":{"type":"choice","description":"The model of every thread. Without it, the one the run was started with. Fable only when the owner asked for it","optional":true,"options":{"sonnet":"Sonnet, for simple tasks","opus":"Opus, for most work","fable":"Fable, only when the owner asked for it"}}$text$,
$text$"model":{"type":"choice","description":"The model of every thread. Without it, the one the run was started with. Fable and Mythos only when the owner asked for it","optional":true,"options":{"sonnet":"Sonnet, for simple tasks","opus":"Opus, for most work","fable":"Fable, only when the owner asked for it","mythos":"Mythos, only when the owner asked for it"}}$text$
)) w (source_before, source_after, definition_before, definition_after)
where r.deleted_at is null and pg_catalog.strpos(v.source, w.source_before) > 0
  and pg_catalog.strpos(v.definition::text, w.definition_before) > 0;

insert into public.recipe_versions (recipe_id, version, source, helpers_sha256, definition, client_id)
select id, version, source, helpers_sha256, definition, client_id from changed_recipes;
update public.recipes r set latest_version = c.version from changed_recipes c where c.id = r.id;
