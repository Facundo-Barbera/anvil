-- The stored flows of plans looked at a newer commit when CI of theirs was canceled, and anvil/wait-ci with a workflow did
-- too in the helpers that older recipes keep. From here on both wait for the run of exactly their commit, as what is
-- saved today does. A version never changes, so each recipe gets a new one, by whoever saved the last, and its runs keep
-- theirs. What was changed has nothing of the old text left, so a second time finds nothing.

-- Nobody saves a version between reading the last one and writing the next. Reading and starting a recipe go on.
lock table public.recipes in share row exclusive mode;

create function pg_temp.with_exact_ci(source text)
returns text
language plpgsql
as $migration$
declare
  old_ci text := substring(source from '        const \{ branch \} = needs\.land;\n        let \{ commit \} = needs\.land;\n.*?return \{ outputs: \{ passed: false, commit, checks, .*?\} \};\n');
  -- The first flows read the release from the checks of the commit, and followed it from one commit to the next.
  old_release text := substring(source from '      async run\(\{ needs, step, wait \}\) \{\n        const \{ branch \} = needs\.land;\n        let \{ commit \} = needs\.ci;\n.*?commit = open\?\.commit \?\? head;\n        \}\n      \},\n');
  starting text;
begin
  if old_ci is null or strpos(old_ci, 'step(`newer-${turn}`') = 0 then
    return source;
  end if;

  source := replace(source, old_ci, $new$        const { branch, commit } = needs.land;
        if (!commit) return { outputs: { commit } };
        const { outputs: ci } = await wait("checks", { event: "github.checks", match: { sha: commit } });
        // Nobody can fix CI that was canceled or never ran.
        if (ci.conclusion === "cancelled" || ci.conclusion === "none") throw new Error(ci.summary);
        const { passed, checks, findings, run } = ci;
        const skipped = ci.conclusion === "skipped";
        now.landed = skipped ? ci.summary : "Its CI passed.";
        if (passed) return { outputs: { passed, skipped, commit, checks, run } };
        const feedback = `CI did not pass for ${commit}, which is on ${branch}:\n${ci.feedback}`;
        return { outputs: { passed, commit, checks, run, findings, feedback, summary: `CI did not pass: ${ci.summary}` } };
$new$);
  source := replace(source, $old$    { names: {"ci/newer":"Look for a newer commit"}, sometimes: true },
    { names: {"ci/checks-newer":"Wait for CI of a newer commit"}, sometimes: true },
$old$, '');

  if source ~ '\nconst now = \{' then
    source := regexp_replace(source, '(\nconst now = \{[^\n]*) \};\n', '\1, landed: "" };' || chr(10));
  else
    source := replace(source, chr(10) || 'const headOf = ', $new$
// What CI and the release said, for the last check.
const now = { landed: "" };
const headOf = $new$);
  end if;

  -- These knew the jobs of the release and not its workflow. Plan and Deploy are the ones of Release.
  if old_release is not null and strpos(source, 'const RELEASE = ["Plan","Deploy"];') > 0 then
    source := replace(source, 'const RELEASE = ["Plan","Deploy"];', 'const RELEASE = [];' || chr(10) || 'const RELEASES = ["Release"];');
    source := replace(source, old_release, $new$      async run({ needs, wait }) {
        const { commit } = needs.ci;
        if (!commit) return { outputs: { commit } };
        // The release of a newer commit counts too, and one that left the work to a newer one does not.
        const ended = await Promise.all(RELEASES.map((workflow, index) => wait(`wait-${index + 1}`, { event: "github.workflow_run", match: { workflow, sha: commit, contained: "true" } })));
        const failed = ended.filter(({ outputs }) => !outputs.passed);
        if (failed.length) throw new Error(`The release did not pass for ${commit}:\n${failed.map(({ outputs }) => outputs.feedback ?? outputs.summary).join("\n\n")}`);
        return { outputs: { commit } };
      },
$new$);
    source := replace(source, '    { names: {"release/look":"Read how the release ended"} },' || chr(10), '');
    old_release := null;
  end if;

  -- One of another project keeps its own way to follow the release, and what that needs.
  if old_release is not null then
    return source;
  end if;
  source := replace(source, $old$const PASSED = ["success", "neutral", "skipped"];
// The jobs of the release. One of a matrix has its values after its name.
$old$, '');
  source := regexp_replace(source, '\nconst RELEASE = [^\n]*\n', chr(10));
  source := replace(source, $old$const isJob = (job, name) => `${name} `.startsWith(`${job} `);
const isRelease = (name) => RELEASE.some((job) => isJob(job, name));
$old$, '');
  source := replace(source, '// The workflows that only start once CI ended, so the wait for CI leaves them out.', '// The workflows that only start once CI ended.');
  source := replace(source, '// Those of them that follow the release. The flow', '// What follows the release. The flow');

  starting := substring(source from 'const ended = await Promise\.all\(([^\n]*?)\.map\(\(workflow, index\) => wait\(`wait-');
  if starting is not null then
    source := replace(source, $old$        // The release of a newer commit counts too, and one that left the work to a newer one does not.
        const ended = await Promise.all($old$ || starting || '.map(',
      case when strpos(source, chr(10) || 'const AFTER_CI = ') > 0 then '        // Nothing that follows CI starts for a commit that CI skipped.' || chr(10) else '' end
      || '        const starting = ' || starting
      || case when strpos(source, chr(10) || 'const AFTER_CI = ') > 0 then '.filter((workflow) => !needs.ci.skipped || !AFTER_CI.includes(workflow))' else '' end
      || $new$;
        if (starting.length) now.landed += " Its release ended.";
        else now.landed += " It starts no release, so what runs in production stays as it is.";
        // The release of a newer commit counts too, and one that left the work to a newer one does not.
        const ended = await Promise.all(starting.map($new$);
  end if;
  source := replace(source, 'is on the default branch. Its CI passed and its release ended.`', 'is on the default branch. ${now.landed}`');
  return replace(source, 'is on the default branch, and its CI passed. If the project', 'is on the default branch. ${now.landed} If the project');
end;
$migration$;

-- The helpers as they were saved, with only their waits for CI as they are today.
create function pg_temp.with_exact_ci_helpers(source text)
returns text
language plpgsql
as $migration$
declare
  old_wait text := $old$return waited("ci", workflow ? "github.workflow_run" : "github.checks", { workflow, sha, branch: sha ? undefined : branch }, `CI of ${sha ?? branch}`);$old$;
begin
  if strpos(source, old_wait) = 0 then
    return source;
  end if;
  source := replace(source, old_wait, $new$const { outputs } = await wait("ci", { event: "github.checks", match: { ...(workflow && { workflow }), ...(sha ? { sha } : { branch: branch }) } });
            return ended(aboutWork(outputs), `CI of ${sha ?? branch}`);$new$);
  source := replace(source, $old$    const { conclusion, feedback, summary, findings } = ci.outputs;$old$, $new$    const { passed, feedback, summary, findings } = aboutWork(ci.outputs);$new$);
  source := replace(source, $old$    if (conclusion !== "success")
$old$, $new$    if (!passed)
$new$);
  -- The first ones, which did not read the findings yet.
  source := replace(source, $old$    if (ci.outputs.conclusion !== "success")
$old$, $new$    if (!aboutWork(ci.outputs).passed)
$new$);
  source := replace(source, $old$const passed = ci.outputs.conclusion === "success";$old$, $new$const passed = aboutWork(ci.outputs).passed === true;$new$);
  return source || $new$// CI that was canceled or never ran says nothing about the work, so there is nothing to send back and the run fails with why.
function aboutWork(outputs) {
    if (["cancelled", "none"].includes(String(outputs.conclusion)))
        throw new Error(String(outputs.summary));
    return outputs;
}
$new$;
end;
$migration$;

-- What the script no longer does is gone from the steps it declares too. As text, because jsonb forgets the order.
create function pg_temp.with_steps_of(definition json, source text)
returns json
language plpgsql
as $migration$
declare
  kept text := definition::text;
  gone text;
begin
  for gone in
    select s.value::text from json_array_elements(definition -> 'steps') s, json_object_keys(s.value -> 'names') as name
    where name in ('ci/newer', 'ci/checks-newer', 'release/look') and strpos(source, '"' || name || '"') = 0
  loop
    kept := left(kept, strpos(kept, gone) - 1) || regexp_replace(substr(kept, strpos(kept, gone) + length(gone)), '^\s*,\s*', '');
  end loop;
  return kept::json;
end;
$migration$;

create temporary table changed_recipes on commit drop as
select r.id, v.version + 1 as version, n.source, n.helpers, v.client_id,
  pg_temp.with_steps_of(v.definition, n.source) as definition
from public.recipes r
join public.recipe_versions v on v.recipe_id = r.id and v.version = r.latest_version
join public.recipe_helpers h on h.sha256 = v.helpers_sha256
cross join lateral (select pg_temp.with_exact_ci(v.source) as source, pg_temp.with_exact_ci_helpers(h.source) as helpers) n
where r.deleted_at is null
  and (n.source <> v.source or (strpos(v.source, 'anvil/wait-ci') > 0 and n.helpers <> h.source));

insert into public.recipe_helpers (sha256, source)
select distinct pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(helpers, 'UTF8')), 'hex'), helpers from changed_recipes
on conflict do nothing;
insert into public.recipe_versions (recipe_id, version, source, helpers_sha256, definition, client_id)
select id, version, source, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(helpers, 'UTF8')), 'hex'), definition, client_id from changed_recipes;
update public.recipes r set latest_version = c.version from changed_recipes c where c.id = r.id;

drop function pg_temp.with_exact_ci(text);
drop function pg_temp.with_exact_ci_helpers(text);
drop function pg_temp.with_steps_of(json, text);
