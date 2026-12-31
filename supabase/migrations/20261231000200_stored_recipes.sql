-- Recipes are data now. Each save is a version that never changes, with the script and the helpers of anvil that run
-- next to it, so neither an edit nor a release changes a run. Nothing here reads a script.
create table public.recipe_helpers (
  sha256 text primary key,
  source text not null
);

create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id),
  -- Null for one that every project of the owner can use. The one of a project wins over it.
  project_id uuid references public.projects (id),
  name text not null check (btrim(name) = name and name <> ''),
  latest_version integer not null,
  -- A deleted one stays for its runs. One that is saved again under its name goes on counting its versions.
  deleted_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct (owner_id, project_id, name)
);

create table public.recipe_versions (
  recipe_id uuid not null references public.recipes (id),
  version integer not null check (version > 0),
  source text not null,
  helpers_sha256 text not null references public.recipe_helpers (sha256),
  -- What the script declares: its words, inputs, steps, jobs with their needs and permissions. As json, because jsonb
  -- forgets the order of the inputs, which is the order of the form.
  definition json not null,
  -- The bot that saved it, or null when its owner did.
  client_id uuid references public.clients (id),
  created_at timestamptz not null default clock_timestamp(),
  primary key (recipe_id, version)
);

alter table public.recipes add constraint recipes_latest
  foreign key (id, latest_version) references public.recipe_versions (recipe_id, version) deferrable initially deferred;
create index recipes_project on public.recipes (project_id) where project_id is not null;

create function private.never_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% never changes', tg_table_name;
end;
$$;
create trigger recipe_versions_never_change before update or delete on public.recipe_versions
  for each row execute function private.never_changes();
create trigger recipe_helpers_never_change before update or delete on public.recipe_helpers
  for each row execute function private.never_changes();

alter table public.recipes enable row level security;
alter table public.recipe_versions enable row level security;
alter table public.recipe_helpers enable row level security;
revoke all on table public.recipes, public.recipe_versions, public.recipe_helpers from public, anon, authenticated, service_role;
grant select on table public.recipes, public.recipe_versions, public.recipe_helpers to service_role;

-- A run keeps its exact version, and what it was asked, in the words its script made of its inputs.
alter table public.recipe_runs
  add column recipe_id uuid,
  add column asked text,
  add constraint recipe_runs_version foreign key (recipe_id, version) references public.recipe_versions (recipe_id, version);

-- Makes a version. p_base_version is the one it was edited from, or null for a new recipe. The same save can arrive
-- twice and still counts once.
create function public.save_recipe(
  p_owner_id uuid, p_project_id uuid, p_name text, p_base_version integer, p_source text, p_helpers text, p_definition json,
  p_client_id uuid default null
)
returns public.recipe_versions
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipe public.recipes;
  saved public.recipe_versions;
  helpers text := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_helpers, 'UTF8')), 'hex');
begin
  if p_project_id is not null and not exists (select 1 from public.projects where id = p_project_id and owner_id = p_owner_id) then
    raise exception 'not_found';
  end if;
  insert into public.recipe_helpers (sha256, source) values (helpers, p_helpers) on conflict do nothing;

  insert into public.recipes (owner_id, project_id, name, latest_version) values (p_owner_id, p_project_id, p_name, 1)
  on conflict do nothing
  returning * into recipe;
  if found then
    -- Raising takes the new row back too.
    if p_base_version is not null then
      raise exception 'not_found';
    end if;
  else
    select * into strict recipe from public.recipes
    where owner_id = p_owner_id and project_id is not distinct from p_project_id and name = p_name
    for update;
    if recipe.deleted_at is not null and p_base_version is not null then
      raise exception 'not_found';
    end if;
    if recipe.deleted_at is null and p_base_version is distinct from recipe.latest_version then
      select * into saved from public.recipe_versions
      where recipe_id = recipe.id and version = recipe.latest_version and (p_base_version is null or version = p_base_version + 1)
        and source = p_source and client_id is not distinct from p_client_id;
      if found then
        return saved;
      end if;
      raise exception 'version_conflict' using detail = recipe.latest_version::text;
    end if;
    update public.recipes set latest_version = latest_version + 1, deleted_at = null where id = recipe.id returning * into recipe;
  end if;

  insert into public.recipe_versions (recipe_id, version, source, helpers_sha256, definition, client_id)
  values (recipe.id, recipe.latest_version, p_source, helpers, p_definition, p_client_id)
  returning * into saved;
  return saved;
end;
$$;

-- Its runs and versions stay. A project forgets that it was on, unless the name still means another recipe there.
create function public.delete_recipe(p_recipe_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipe public.recipes;
begin
  update public.recipes set deleted_at = pg_catalog.clock_timestamp()
  where id = p_recipe_id and deleted_at is null
  returning * into recipe;
  if not found then
    raise exception 'not_found';
  end if;
  delete from public.recipe_activations a
  using public.projects p
  where p.id = a.project_id and p.owner_id = recipe.owner_id and a.recipe = recipe.name
    and not exists (
      select 1 from public.recipes o
      where o.owner_id = recipe.owner_id and o.name = a.recipe and o.deleted_at is null
        and (o.project_id is null or o.project_id = a.project_id)
    );
end;
$$;

create function public.start_recipe_version(
  p_client_id uuid, p_project_id uuid, p_recipe_id uuid, p_version integer, p_inputs jsonb, p_asked text,
  p_event jsonb default null, p_idempotency_key text default null
)
returns public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
  person auth.users;
  recipe public.recipes;
  definition json;
begin
  select u.* into strict person from public.projects p join auth.users u on u.id = p.owner_id where p.id = p_project_id;
  select * into recipe from public.recipes
  where id = p_recipe_id and owner_id = person.id and deleted_at is null and (project_id is null or project_id = p_project_id);
  select v.definition into definition from public.recipe_versions v where v.recipe_id = recipe.id and v.version = p_version;
  if definition is null then
    raise exception 'not_found';
  end if;

  insert into public.recipe_runs
    (id, owner_id, client_id, is_test, project_id, recipe, recipe_id, version, inputs, asked, event, concurrency_group,
     concurrency_limit, idempotency_key)
  values
    (case when p_client_id is null and p_idempotency_key ~ '^run_[0-9a-f]{32}$' then p_idempotency_key
       else 'run_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') end,
     person.id, p_client_id,
     lower(person.email) = 'e2e@anvil.bixku.dev' or exists (select 1 from public.clients where id = p_client_id and is_test),
     p_project_id, recipe.name, recipe.id, p_version, p_inputs, p_asked, p_event, definition #>> '{concurrency,group}',
     (definition #>> '{concurrency,limit}')::integer, p_idempotency_key)
  on conflict do nothing
  returning * into run;
  if found then
    return run;
  end if;

  select * into strict run from public.recipe_runs
  where owner_id = person.id and client_id is not distinct from p_client_id and idempotency_key = p_idempotency_key;
  if (run.project_id, run.recipe, run.inputs) is distinct from (p_project_id, recipe.name, p_inputs) then
    raise exception 'idempotency_conflict';
  end if;
  return run;
end;
$$;

-- The recipes that start by themselves after this run: those that say so, where they are on.
create function public.following_recipes(p_run_id text)
returns table (recipe_id uuid, version integer, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.latest_version, r.name
  from public.recipe_runs run
  join public.recipe_activations a on a.project_id = run.project_id
  join public.recipes r on r.owner_id = run.owner_id and r.name = a.recipe and r.deleted_at is null
    and (r.project_id = run.project_id or r.project_id is null and not exists (
      select 1 from public.recipes o
      where o.owner_id = r.owner_id and o.project_id = run.project_id and o.name = r.name and o.deleted_at is null
    ))
  join public.recipe_versions v on v.recipe_id = r.id and v.version = r.latest_version
  where run.id = p_run_id and v.definition #>> '{on,recipe}' = run.recipe;
$$;

-- A run writes only if whoever started it may write to the project, and also the bot that saved its version. Otherwise a
-- bot without write access could change a recipe and wait for someone who has it. A person needs nothing.
create function public.recipe_may_write(p_run_id text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select (r.client_id is null or public.active_write_grant(r.project_id, r.client_id) is not null)
    and (v.client_id is null or public.active_write_grant(r.project_id, v.client_id) is not null)
  from public.recipe_runs r
  left join public.recipe_versions v on v.recipe_id = r.recipe_id and v.version = r.version
  where r.id = p_run_id;
$$;

-- As before, but a thread that writes needs the right of the run, also when it is continued, and only a thread of the
-- same project can be continued.
create or replace function public.start_recipe_thread(
  p_run_id text, p_job text, p_name text, p_kind text, p_prompt text,
  p_title text default null, p_access text default 'none', p_model text default null,
  p_delivery jsonb default null, p_workflow jsonb default null, p_continue text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
  thread public.threads;
begin
  if exists (select 1 from public.recipe_records where run_id = run.id and job = p_job and name = p_name) then
    return;
  end if;
  if (p_access = 'write' or exists (select 1 from public.threads where id = p_continue and access = 'write'))
    and not public.recipe_may_write(run.id) then
    raise exception 'write_not_granted';
  end if;

  if p_continue is not null then
    if not exists (
      select 1 from public.threads where id = p_continue and owner_id = run.owner_id and project_id = run.project_id
    ) or exists (
      select 1 from public.threads t join public.recipe_runs o on o.id = t.recipe_run_id
      where t.id = p_continue and o.id <> run.id and o.state in ('queued', 'running', 'waiting')
    ) then
      raise exception 'invalid_state';
    end if;
    thread := public.transition_thread(
      p_continue, 'reply', case when run.client_id is null then 'owner' else 'bot' end, run.client_id,
      p_detail => pg_catalog.jsonb_build_object('message', p_prompt)
    );
  else
    thread := public.create_thread(
      p_prompt => p_prompt, p_profile => 'code', p_client_id => run.client_id, p_project_id => run.project_id,
      p_title => p_title, p_access => p_access, p_model => p_model, p_delivery => p_delivery,
      p_repository => (select repository from public.projects where id = run.project_id),
      p_owner_id => run.owner_id
    );
  end if;

  update public.threads set recipe_run_id = run.id, workflow = coalesce(p_workflow, workflow) where id = thread.id;
  insert into public.recipe_records (run_id, job, name, kind, thread_id, thread_version)
  values (run.id, p_job, p_name, p_kind, thread.id, thread.state_version);
end;
$$;

create or replace function public.record_recipe_write(p_run_id text, p_change text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs := public.open_recipe_run(p_run_id);
begin
  if not public.recipe_may_write(run.id) then
    raise exception 'write_not_granted';
  end if;
  perform private.audit_recipe(run, 'recipe_write', run.client_id, p_change, public.active_write_grant(run.project_id, run.client_id));
end;
$$;

-- As before, and a thread of a run that goes on also needs what the run needs when it pushes.
create or replace function public.start_repository_write(p_owner text, p_thread_id text, p_branch text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  thread public.threads;
  used_grant uuid;
  write_id bigint;
begin
  select * into thread from public.threads where id = p_thread_id;
  if not found then
    raise exception 'not_found';
  end if;
  if thread.repository is null or thread.access <> 'write' then
    raise exception 'write_not_granted';
  end if;

  if thread.client_id is not null then
    used_grant := public.active_write_grant(thread.project_id, thread.client_id);
    if used_grant is null then
      raise exception 'write_not_granted';
    end if;
  end if;
  if exists (select 1 from public.recipe_runs where id = thread.recipe_run_id and state in ('queued', 'running', 'waiting'))
    and not public.recipe_may_write(thread.recipe_run_id) then
    raise exception 'write_not_granted';
  end if;

  insert into public.audit_log
    (action, actor_kind, actor_id, actor_name, on_behalf_of, write_grant_id, project_id, project_name,
     client_id, client_name, thread_id, thread_client_id, repository, branch)
  select
    'write_started',
    case when thread.client_id is null then 'owner' else 'bot' end,
    coalesce(thread.client_id::text, p_owner),
    coalesce(c.name, p_owner),
    case when thread.client_id is not null then p_owner end,
    used_grant, thread.project_id, p.name, thread.client_id, c.name,
    thread.id, thread.client_id, thread.repository, p_branch
  from (select 1) as one
  left join public.projects p on p.id = thread.project_id
  left join public.clients c on c.id = thread.client_id
  returning id into write_id;

  return write_id;
end;
$$;

-- The six recipes that were code, as each person gets them, once. From here on they are like any other: nothing brings
-- back one that is edited or deleted.
create table private.first_recipes (name text primary key, source text not null, definition json not null);
create table private.first_helpers (source text not null);
insert into private.first_helpers (source) values ($helpers$const send = globalThis.send;
delete globalThis.send;
const tell = (message) => send(JSON.stringify(message));
// A script runs again from its first line each time something it waited for is there, and has to do the same again.
function refuse(what) {
    throw new Error(`${what} would say something else each time anvil runs this script again. Use the now and random that a step gets, and return what you need: step("name", async ({ now, random }) => ({ outputs: { at: now } }))`);
}
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
    apply: () => refuse("Date()"),
    construct: (target, given) => (given.length ? Reflect.construct(target, given) : refuse("new Date()")),
    get: (target, key) => (key === "now" ? () => refuse("Date.now()") : Reflect.get(target, key)),
});
RealDate.prototype.constructor = globalThis.Date;
Math.random = () => refuse("Math.random()");
// What a script threw. An error of the language says where it was, and one that somebody wrote says enough.
function describe(error) {
    if (!(error instanceof Error))
        return String(error);
    const line = /recipe\.js:(\d+)/.exec(error.stack ?? "")?.[1];
    return error.name === "Error" ? error.message : `${error.name}: ${error.message}${line ? ` (line ${line} of the script)` : ""}`;
}
const blank = (value) => value === undefined || value === null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
function wrongWith(field, value) {
    const fits = (text) => {
        if (typeof text !== "string" || !text.trim())
            return "must be text";
        if (!("pattern" in field) || !field.pattern || new RegExp(field.pattern).test(text))
            return null;
        return field.pattern_error ?? `must match ${field.pattern}`;
    };
    switch (field.type) {
        case "text":
            return fits(value);
        case "list": {
            if (!Array.isArray(value))
                return "must be a list of texts";
            const at = value.findIndex((item) => fits(item));
            return at < 0 ? null : `number ${at + 1} of the list: ${fits(value[at])}`;
        }
        case "choice":
            return typeof value === "string" && Object.hasOwn(field.options, value) ? null : `must be one of: ${Object.keys(field.options).join(", ")}`;
        case "number":
            if (typeof value !== "number" || !Number.isFinite(value))
                return "must be a number";
            if (field.min !== undefined && value < field.min)
                return `must be at least ${field.min}`;
            return field.max !== undefined && value > field.max ? `must be at most ${field.max}` : null;
        case "switch":
            return typeof value === "boolean" ? null : "must be true or false";
        case "json":
            return null;
    }
}
const trimmed = (value) => (typeof value === "string" ? value.trim() : value);
function readInputs(fields, given) {
    const problems = [];
    const inputs = {};
    for (const name of Object.keys(given)) {
        if (!Object.hasOwn(fields, name))
            problems.push({ input: name, message: `there is no such input. The inputs are: ${Object.keys(fields).join(", ") || "none"}` });
    }
    for (const [name, field] of Object.entries(fields)) {
        const value = blank(given[name]) ? field.default : given[name];
        if (value === undefined) {
            if (!field.optional)
                problems.push({ input: name, message: "is missing" });
            continue;
        }
        const wrong = wrongWith(field, value);
        if (wrong)
            problems.push({ input: name, message: wrong });
        else
            inputs[name] = field.type === "list" ? value.map(trimmed) : field.type === "text" ? trimmed(value) : value;
    }
    return { inputs, problems };
}
function describeRecipe(recipe) {
    const definition = JSON.parse(JSON.stringify(recipe, (_key, value) => (typeof value === "function" ? "function" : value instanceof RegExp ? value.source : value)) ?? "null");
    const problems = [];
    // The form of the rest is checked outside, which also says what is wrong with an input that is no input at all.
    for (const [input, field] of Object.entries(definition?.inputs ?? {})) {
        if (typeof field !== "object" || field === null)
            continue;
        try {
            if ("pattern" in field && field.pattern)
                new RegExp(field.pattern);
            const wrong = field.default === undefined || blank(field.default) ? null : wrongWith(field, field.default);
            if (wrong)
                problems.push({ input, message: `its default ${wrong}` });
        }
        catch (error) {
            problems.push({ input, message: describe(error) });
        }
    }
    return { definition, problems };
}
function askedOf(recipe, inputs) {
    if (recipe.asked)
        return String(recipe.asked(inputs));
    return String(Object.values(inputs).find((value) => typeof value === "string") ?? recipe.title);
}
const open = new Map();
let last = 0;
const ask = (message) => new Promise((resolve, reject) => {
    open.set((last += 1), { resolve, reject });
    tell({ id: last, ...message });
});
globalThis.receive = (replies) => {
    for (const { id, value, error } of JSON.parse(replies)) {
        const waiting = open.get(id);
        open.delete(id);
        if (error === undefined)
            waiting?.resolve(value);
        else
            waiting?.reject(new Error(error));
    }
};
async function runJobs(recipe, input, event) {
    const failedAt = new Map();
    // The last result each job got. What the script does with a result can fail too.
    const reached = new Map();
    const failsAt = (error, id) => {
        if (id && !failedAt.has(error))
            failedAt.set(error, id);
        return error;
    };
    function verbsOf(job) {
        const verb = async (kind, name, rest) => {
            const id = `${job}/${name}`;
            const result = await ask({ kind, job, name: String(name), ...rest }).catch((error) => {
                throw failsAt(error, id);
            });
            reached.set(job, id);
            return result;
        };
        return {
            thread: (name, options) => verb("thread", name, { options }),
            wait: (name, options) => verb("wait", name, { options }),
            async step(name, code) {
                if (typeof code !== "function")
                    return verb("machine", name, { options: code });
                const id = `${job}/${name}`;
                const at = { job, name };
                const { result, now, random } = (await verb("step", name, {}));
                if (result)
                    return result;
                const github = {
                    read: (argument) => ask({ kind: "github", ...at, method: "read", argument }),
                    defaultBranch: () => ask({ kind: "github", ...at, method: "defaultBranch" }),
                    change: (argument) => ask({ kind: "github", ...at, method: "change", argument }),
                };
                try {
                    const made = await code({ github, now, random });
                    if (typeof made?.outputs !== "object")
                        throw new Error(`The step ${id} has to return { outputs: { ... } }`);
                    return await verb("save", name, { outputs: made.outputs });
                }
                catch (error) {
                    throw failsAt(error, id);
                }
            },
        };
    }
    const running = new Map();
    function outputsOf(name) {
        const known = running.get(name);
        if (known)
            return known;
        const job = recipe.jobs[name];
        const started = (async () => {
            const needs = Object.fromEntries(await Promise.all((job.needs ?? []).map(async (need) => [need, await outputsOf(need)])));
            try {
                const made = await job.run({ input, event, needs, ...verbsOf(name) });
                if (typeof made?.outputs !== "object")
                    throw new Error(`The job ${name} has to return { outputs: { ... } }`);
                return made.outputs;
            }
            catch (error) {
                throw failsAt(error, reached.get(name));
            }
        })();
        running.set(name, started);
        return started;
    }
    try {
        const outputs = Object.fromEntries(await Promise.all(Object.keys(recipe.jobs).map(async (name) => [name, await outputsOf(name)])));
        tell({ kind: "end", outputs, failure: null, step: null });
    }
    catch (error) {
        tell({ kind: "end", outputs: null, failure: describe(error), step: failedAt.get(error) ?? null });
    }
}
export const engine = {
    open(recipe, order) {
        const what = JSON.parse(order);
        if (what.do === "describe")
            return tell(describeRecipe(recipe));
        if (what.do === "run")
            return void runJobs(recipe, what.input, what.event);
        const { inputs, problems } = readInputs(recipe.inputs ?? {}, what.inputs);
        tell({ inputs, problems, asked: problems.length ? "" : askedOf(recipe, inputs) });
    },
};
const short = (commit) => commit.slice(0, 12);
// What a thread pushed: its branch and its commit. It is an error when the thread pushed nothing.
export function pushed({ thread_id, outputs }) {
    const delivery = (outputs.delivery ?? {});
    if (delivery.status === "published" && delivery.branch && delivery.commit)
        return { branch: delivery.branch, commit: delivery.commit };
    throw new Error(`Thread ${thread_id} pushed nothing: ${delivery.message ?? "it made no commit"}`);
}
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// Text as base64, to hand a file to a command of a machine whatever is in it.
export function base64(text) {
    // One character for each byte of it.
    const bytes = unescape(encodeURIComponent(text));
    let encoded = "";
    for (let at = 0; at < bytes.length; at += 3) {
        const three = (bytes.charCodeAt(at) << 16) | ((bytes.charCodeAt(at + 1) || 0) << 8) | (bytes.charCodeAt(at + 2) || 0);
        encoded += ALPHABET[three >> 18] + ALPHABET[(three >> 12) & 63] + ALPHABET[(three >> 6) & 63] + ALPHABET[three & 63];
    }
    const missing = (3 - (bytes.length % 3)) % 3;
    return encoded.slice(0, encoded.length - missing) + "=".repeat(missing);
}
const headOf = async (github, branch) => (await github.read(`git/ref/heads/${branch}`)).object.sha;
export async function openPr({ step }, { branch, base, title, body }) {
    return step("open-pr", async ({ github }) => {
        const target = base ?? (await github.defaultBranch());
        const { pullRequestUrl } = await github.change({ kind: "open-pull-request", branch, base: target, title, body });
        return { outputs: { url: pullRequestUrl, number: Number(pullRequestUrl?.split("/").at(-1)), branch, base: target } };
    });
}
export async function mergePr({ step }, { pr, commit }) {
    return step("merge-pr", async ({ github }) => {
        const { number, branch } = pr.outputs;
        const merged = await github.change({ kind: "merge-pull-request", number, commit });
        if (merged.refused)
            throw new Error(`GitHub did not merge the pull request: ${merged.refused}`);
        await github.change({ kind: "delete-branch", branch });
        return { outputs: { ...pr.outputs, merged: true, commit: merged.commit } };
    });
}
export async function pushMain({ step }, { commit }) {
    return step("push-main", async ({ github }) => {
        const branch = await github.defaultBranch();
        const { refused } = await github.change({ kind: "forward-branch", branch, commit });
        if (refused)
            throw new Error(`${branch} did not take the commit: ${refused}`);
        return { outputs: { branch, commit } };
    });
}
// CI of most projects runs on pull requests, so what has to be checked gets one of its own. Deleting the branch closes it.
async function stageCommit(github, { commit, base }) {
    const branch = `anvil-staging/${short(commit)}`;
    await github.change({ kind: "create-branch", branch, commit });
    const { pullRequestUrl } = await github.change({
        kind: "open-pull-request",
        branch,
        base,
        title: `Check ${short(commit)} before it goes to ${base}`,
        body: "anvil opened this only to run CI, and closes it by itself.",
    });
    return { branch, url: pullRequestUrl };
}
export async function checkCommit({ step, wait }, { commit, base }) {
    const { outputs: staged } = await step("stage-commit", async ({ github }) => ({
        outputs: { commit, ...(await stageCommit(github, { commit, base: base ?? (await github.defaultBranch()) })) },
    }));
    const ci = await wait("ci", { event: "github.checks", match: { sha: commit } });
    await discard({ step }, { name: "unstage-commit", branches: [String(staged.branch)] });
    if (ci.outputs.conclusion !== "success")
        throw new Error(`CI did not pass for ${commit}:\n${ci.outputs.summary}`);
}
// Deletes branches that only carried work from one step to the next. Their pull requests close with them.
export async function discard({ step }, { name = "discard", branches }) {
    return step(name, async ({ github }) => {
        for (const branch of branches)
            await github.change({ kind: "delete-branch", branch });
        return { outputs: { deleted: branches } };
    });
}
// The queue is a list of branches in the repository, one for each commit, in the order they arrived.
const queueOf = (target) => `anvil-queue/${target}/`;
async function queued(github, target) {
    const refs = (await github.read(`git/matching-refs/heads/${queueOf(target)}`));
    return refs
        .map((entry) => ({ branch: entry.ref.replace("refs/heads/", ""), commit: entry.object.sha }))
        .filter(({ branch }) => !branch.slice(queueOf(target).length).includes("/"))
        .sort((a, b) => a.branch.localeCompare(b.branch));
}
export async function enqueue({ step }, { commit, target }) {
    return step("enqueue", async ({ github, now }) => {
        const base = target ?? (await github.defaultBranch());
        const known = (await queued(github, base)).find((entry) => entry.commit === commit);
        const branch = known?.branch ?? `${queueOf(base)}${now}-${short(commit)}`;
        if (!known)
            await github.change({ kind: "create-branch", branch, commit });
        return { outputs: { target: base, branch, commit } };
    });
}
async function stageGroup(github, given, size) {
    const target = given ?? (await github.defaultBranch());
    const nothing = { target, commit: null, staging: null, group: [], rejected: [] };
    const entries = (await queued(github, target)).slice(0, size);
    const [first] = entries;
    if (!first)
        return nothing;
    const head = await headOf(github, target);
    const work = `anvil-work/${short(head)}-${short(first.commit)}`;
    await github.change({ kind: "delete-branch", branch: work });
    await github.change({ kind: "create-branch", branch: work, commit: head });
    const group = [];
    const rejected = [];
    let commit = head;
    for (const next of entries) {
        const merged = await github.change({ kind: "merge-into-branch", branch: work, commit: next.commit });
        if (merged.commit === commit) {
            rejected.push({ ...next, reason: "The target already has it" });
            await github.change({ kind: "delete-branch", branch: next.branch });
        }
        else if (merged.commit) {
            group.push(next);
            commit = merged.commit;
        }
        else if (group.length) {
            // It conflicts with the group and not with the target, so it gets its own turn after this one.
            break;
        }
        else {
            rejected.push({ ...next, reason: merged.refused ?? "It could not be merged" });
            await github.change({ kind: "delete-branch", branch: next.branch });
        }
    }
    const staging = group.length ? await stageCommit(github, { commit, base: target }) : null;
    await github.change({ kind: "delete-branch", branch: work });
    return { target, commit: staging && commit, staging, group, rejected };
}
// Merges up to max commits together, checks them once, and moves the target to exactly what was checked.
export async function mergeQueue({ step, wait }, { target, max }) {
    const landed = [];
    const rejected = [];
    let size = max;
    for (let round = 1;; round++) {
        const staged = (await step(`stage-${round}`, async ({ github }) => ({ outputs: await stageGroup(github, target, size) }))).outputs;
        rejected.push(...staged.rejected);
        const { commit, staging, group } = staged;
        if (!commit || !staging) {
            if (staged.rejected.length)
                continue;
            return { outputs: { target: staged.target, rounds: round - 1, landed, rejected } };
        }
        const ci = await wait(`ci-${round}`, { event: "github.checks", match: { sha: commit } });
        const passed = ci.outputs.conclusion === "success";
        const reject = !passed && group.length === 1;
        const settled = await step(`settle-${round}`, async ({ github }) => {
            const moved = passed ? (await github.change({ kind: "forward-branch", branch: staged.target, commit })).refused : null;
            if (reject || (passed && !moved)) {
                for (const { branch } of group)
                    await github.change({ kind: "delete-branch", branch });
            }
            await github.change({ kind: "delete-branch", branch: staging.branch });
            return { outputs: { result: moved ? "moved" : passed ? "landed" : reject ? "rejected" : "split", commit } };
        });
        if (settled.outputs.result === "landed")
            landed.push(...group);
        if (reject)
            rejected.push(...group.map((item) => ({ ...item, reason: `CI failed: ${ci.outputs.summary}` })));
        size = settled.outputs.result === "split" ? Math.ceil(group.length / 2) : max;
    }
}
$helpers$);
insert into private.first_recipes (name, source, definition) values
('one-pr', $recipe$import { mergePr, openPr, pushed } from "anvil";

export default {
  title: "One pull request",
  description: "One thread makes the change, GitHub checks its pull request, and whoever started it merges it, sends it back or leaves it open.",
  asked: ({ request }) => request,
  inputs: {
    request: { type: "text", title: "What should change?", description: "What to change", long: true },
    title: { type: "text", title: "Title of the pull request", optional: true },
    base: {
      type: "text",
      title: "Branch it goes to",
      description: "Branch the pull request goes to: the default branch if not given",
      example: "The default branch",
      optional: true,
    },
    model: {
      type: "choice",
      title: "Model",
      options: { sonnet: "Sonnet, for simple work", opus: "Opus, for complex work" },
      default: "sonnet",
    },
    rounds: { type: "number", title: "How often it can go back", description: "Times CI or the reviewer can send it back", min: 1, default: 3 },
  },
  steps: [
    { names: { "change/implement": "Make the change" } },
    { names: { "change/open-pr": "Open the pull request" } },
    { names: { "change/fix": "Work on what came back" }, sometimes: true },
    { names: { "change/ci": "Checks on GitHub" } },
    { names: { "change/review": "Review" } },
    { names: { "change/merge-pr": "Merge it" } },
  ],
  jobs: {
    change: {
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, thread, step, wait }) {
        let work = await thread("implement", { access: "write", model: input.model, prompt: input.request });
        const pr = await openPr({ step }, {
          branch: pushed(work).branch,
          base: input.base,
          title: input.title ?? input.request.split("\n")[0].slice(0, 72),
          body: input.request,
        });
        for (let round = 1; round <= input.rounds; round++) {
          const { commit } = pushed(work);
          const ci = await wait(`ci-${round}`, { event: "github.checks", match: { sha: commit } });
          let notes = `CI failed on ${commit}. Find out why and fix it.\n${ci.outputs.summary}`;
          if (ci.outputs.conclusion === "success") {
            const { outputs: review } = await wait(`review-${round}`, {
              ask: `Merge ${pr.outputs.url} at ${commit}?`,
              choices: ["merge", "change", "leave open"],
              note_for: ["change"],
            });
            if (review.choice === "leave open") return pr;
            if (review.choice === "merge") return mergePr({ step }, { pr, commit });
            notes = String(review.note);
          }
          work = await thread(`fix-${round}`, { continue: work.thread_id, prompt: notes });
          pushed(work);
        }
        return pr;
      },
    },
  },
};
$recipe$, $recipe${"title":"One pull request","description":"One thread makes the change, GitHub checks its pull request, and whoever started it merges it, sends it back or leaves it open.","asked":"function","inputs":{"request":{"type":"text","title":"What should change?","description":"What to change","long":true},"title":{"type":"text","title":"Title of the pull request","optional":true},"base":{"type":"text","title":"Branch it goes to","description":"Branch the pull request goes to: the default branch if not given","example":"The default branch","optional":true},"model":{"type":"choice","title":"Model","options":{"sonnet":"Sonnet, for simple work","opus":"Opus, for complex work"},"default":"sonnet"},"rounds":{"type":"number","title":"How often it can go back","description":"Times CI or the reviewer can send it back","min":1,"default":3}},"steps":[{"names":{"change/implement":"Make the change"}},{"names":{"change/open-pr":"Open the pull request"}},{"names":{"change/fix":"Work on what came back"},"sometimes":true},{"names":{"change/ci":"Checks on GitHub"}},{"names":{"change/review":"Review"}},{"names":{"change/merge-pr":"Merge it"}}],"jobs":{"change":{"permissions":{"github":["contents:write","pull_requests:write"]},"run":"function"}}}$recipe$),
('blind-build', $recipe$import { discard, enqueue, pushed } from "anvil";

const FOCUS = {
  correctness: "correctness: does it do everything the specification asks, and does it work",
  security: "security: does it expose secrets, trust input it should not, or weaken a check",
};

export default {
  title: "Two builds, one pick",
  description: "Two threads build the same thing without seeing each other, one picks, two review it blind, and the result joins the queue of commits to land.",
  asked: ({ spec }) => spec,
  inputs: {
    spec: { type: "text", title: "What should be built?", description: "What to build", long: true },
    target: {
      type: "text",
      title: "Branch it goes to",
      description: "Branch the queue goes to: the default branch if not given",
      example: "The default branch",
      optional: true,
    },
    model: {
      type: "choice",
      title: "Model",
      options: { sonnet: "Sonnet, for simple work", opus: "Opus, for complex work" },
      default: "sonnet",
    },
  },
  steps: [
    { names: { "build/build-a": "First build", "build/build-b": "Second build" } },
    { names: { "build/pick": "Pick the better one" } },
    { names: { "review/review-correctness": "Review: does it work", "review/review-security": "Review: is it safe" } },
    { names: { "queue/enqueue": "Join the queue" } },
    { names: { "queue/discard": "Delete the work branches" } },
  ],
  jobs: {
    build: {
      async run({ input, thread }) {
        const built = await Promise.all(
          ["a", "b"].map((id) => thread(`build-${id}`, { access: "write", model: input.model, prompt: input.spec }).then(pushed)),
        );
        const commits = built.map(({ commit }) => commit);
        const pick = await thread("pick", {
          access: "read",
          model: input.model,
          prompt: `Two people built the same specification. Compare both commits with the point where they left the default branch, and pick the better one. Change nothing.

Commits, both already in this clone:
${commits.map((commit) => `- ${commit}`).join("\n")}

Specification:
${input.spec}

Call set_outputs with "commit", the full id of the one you pick. Then say why in a few sentences.`,
        });
        const { commit } = pick.outputs;
        if (!commits.includes(commit)) throw new Error(`The pick is not one of the candidates: ${commit}`);
        return { outputs: { commit, candidates: commits, branches: built.map(({ branch }) => branch) } };
      },
    },
    review: {
      needs: ["build"],
      async run({ input, needs, thread }) {
        const reviews = await Promise.all(
          Object.entries(FOCUS).map(async ([focus, question]) => {
            const { outputs, thread_id, response } = await thread(`review-${focus}`, {
              access: "read",
              model: input.model,
              prompt: `Review commit ${needs.build.commit}, which is already in this clone, against the point where it left the default branch. You do not know who wrote it. Look only at ${question}. Change nothing.

Specification:
${input.spec}

Call set_outputs with "verdict", "pass" or "fail". Fail it only for a real defect, not for taste. Then give your reasons.`,
            });
            return { focus, verdict: outputs.verdict, thread_id, response };
          }),
        );
        const refused = reviews.filter(({ verdict }) => verdict !== "pass");
        if (refused.length) {
          throw new Error(refused.map(({ focus, thread_id, response }) => `The ${focus} review (${thread_id}) did not pass it: ${response}`).join("\n"));
        }
        return { outputs: { reviews: reviews.map(({ focus, verdict, thread_id }) => ({ focus, verdict, thread_id })) } };
      },
    },
    queue: {
      needs: ["build", "review"],
      permissions: { github: ["contents:write"] },
      async run({ input, needs, step }) {
        const queued = await enqueue({ step }, { commit: needs.build.commit, target: input.target });
        await discard({ step }, { branches: needs.build.branches });
        return queued;
      },
    },
  },
};
$recipe$, $recipe${"title":"Two builds, one pick","description":"Two threads build the same thing without seeing each other, one picks, two review it blind, and the result joins the queue of commits to land.","asked":"function","inputs":{"spec":{"type":"text","title":"What should be built?","description":"What to build","long":true},"target":{"type":"text","title":"Branch it goes to","description":"Branch the queue goes to: the default branch if not given","example":"The default branch","optional":true},"model":{"type":"choice","title":"Model","options":{"sonnet":"Sonnet, for simple work","opus":"Opus, for complex work"},"default":"sonnet"}},"steps":[{"names":{"build/build-a":"First build","build/build-b":"Second build"}},{"names":{"build/pick":"Pick the better one"}},{"names":{"review/review-correctness":"Review: does it work","review/review-security":"Review: is it safe"}},{"names":{"queue/enqueue":"Join the queue"}},{"names":{"queue/discard":"Delete the work branches"}}],"jobs":{"build":{"run":"function"},"review":{"needs":["build"],"run":"function"},"queue":{"needs":["build","review"],"permissions":{"github":["contents:write"]},"run":"function"}}}$recipe$),
('land', $recipe$import { mergeQueue } from "anvil";

export default {
  title: "Land the queue",
  description: "Merges the commits that two builds left in the queue, checks them together and moves the target branch to what passed, by itself after each of those builds.",
  asked: ({ target }) => `Land what waits for ${target ?? "the default branch"}`,
  inputs: {
    target: {
      type: "text",
      title: "Branch it goes to",
      description: "Branch the queue goes to: the default branch if not given",
      example: "The default branch",
      optional: true,
    },
    max: { type: "number", title: "Commits checked together", description: "Commits checked together", min: 1, default: 3 },
  },
  steps: [
    { names: { "land/stage": "Merge what waits in the queue" } },
    { names: { "land/ci": "Checks on GitHub" } },
    { names: { "land/settle": "Move the branch to what passed" } },
  ],
  on: { recipe: "blind-build", state: "done" },
  concurrency: { group: "land", limit: 1 },
  jobs: {
    land: {
      permissions: { github: ["contents:write", "pull_requests:write"] },
      run: ({ input, event, step, wait }) => mergeQueue({ step, wait }, { target: event?.outputs.queue?.target ?? input.target, max: input.max }),
    },
  },
};
$recipe$, $recipe${"title":"Land the queue","description":"Merges the commits that two builds left in the queue, checks them together and moves the target branch to what passed, by itself after each of those builds.","asked":"function","inputs":{"target":{"type":"text","title":"Branch it goes to","description":"Branch the queue goes to: the default branch if not given","example":"The default branch","optional":true},"max":{"type":"number","title":"Commits checked together","description":"Commits checked together","min":1,"default":3}},"steps":[{"names":{"land/stage":"Merge what waits in the queue"}},{"names":{"land/ci":"Checks on GitHub"}},{"names":{"land/settle":"Move the branch to what passed"}}],"on":{"recipe":"blind-build","state":"done"},"concurrency":{"group":"land","limit":1},"jobs":{"land":{"permissions":{"github":["contents:write","pull_requests:write"]},"run":"function"}}}$recipe$),
('visual-evidence', $recipe$import { base64, openPr, pushed } from "anvil";

const PLAYWRIGHT = "1.66.1";
const FOLDER = "visual-evidence";
const TOOLS = ".anvil-capture";

// Runs inside the container, with Playwright next to it. It gets a clone and a folder for the pictures.
const CAPTURE_SCRIPT = String.raw`
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const [repository, folder] = process.argv.slice(2);
const { before, after, routes, setup, start, url, sizes, highlights } = JSON.parse(readFileSync("options.json", "utf8"));
const START_LIMIT = 5 * 60_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const answers = () => fetch(url, { redirect: "manual" }).then(() => true, () => false);
const slug = (route) => route.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "home";

async function photograph(browser, label, commit) {
  const checkout = "/tmp/" + label;
  mkdirSync(checkout, { recursive: true });
  execFileSync("bash", ["-c", 'set -o pipefail; git -C "$1" archive "$2" | tar -x -C "$3"', "-", repository, commit, checkout]);
  console.log("Preparing " + label + " " + commit);
  execFileSync("bash", ["-c", setup], { cwd: checkout, stdio: ["ignore", "ignore", "inherit"] });

  if (await answers()) throw new Error(url + " already answers before the app started");
  const app = spawn("bash", ["-c", start], { cwd: checkout, detached: true, stdio: ["ignore", "ignore", "inherit"] });
  let ended = null;
  const over = new Promise((resolve) => app.once("exit", (code) => resolve((ended = code ?? "a signal"))));
  try {
    for (const from = Date.now(); !(await answers()); await pause(1000)) {
      if (ended !== null) throw new Error("The app of " + label + " ended with " + ended);
      if (Date.now() - from > START_LIMIT) throw new Error("The app of " + label + " did not answer at " + url);
    }
    const shots = {};
    for (const route of routes) {
      for (const { name, width, height } of sizes) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", colorScheme: "light", timezoneId: "UTC", locale: "en-US" });
        const page = await context.newPage();
        await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
        const response = await page.goto(new URL(route, url).href, { waitUntil: "load", timeout: 180_000 });
        await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
        await page.addStyleTag({ content: "nextjs-portal{display:none!important}*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" });
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const found = !response || response.status() < 400;
        shots[slug(route) + "-" + name] = {
          route, width, height,
          picture: found ? (await page.screenshot({ fullPage: true })).toString("base64") : null,
          status: response?.status() ?? null,
        };
        await context.close();
      }
    }
    return shots;
  } finally {
    try {
      process.kill(-app.pid, "SIGKILL");
    } catch {}
    await over;
    for (let look = 0; look < 30 && (await answers()); look++) await pause(500);
  }
}

// Draws BEFORE above AFTER in one picture, with a numbered dashed border around each area that differs.
async function draw({ before, after, title, highlights }) {
  const CELL = 8;
  const load = async (data) => {
    if (!data) return null;
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    return image;
  };
  const [old, now] = [await load(before.picture), await load(after.picture)];
  const width = Math.max(old?.width ?? 0, now?.width ?? 0, 360);
  const height = Math.max(old?.height ?? 0, now?.height ?? 0);
  const pixels = (image) => {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (image) context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  };

  const boxes = [];
  let changed = 0;
  if (old && now) {
    const [a, b] = [pixels(old), pixels(now)];
    const [columns, rows] = [Math.ceil(width / CELL), Math.ceil(height / CELL)];
    const marked = new Uint8Array(columns * rows);
    for (let i = 0; i < a.length; i += 4) {
      const distance = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]);
      if (distance <= 24) continue;
      changed += 1;
      const pixel = i / 4;
      marked[Math.floor(Math.floor(pixel / width) / CELL) * columns + Math.floor((pixel % width) / CELL)] = 1;
    }
    const REACH = 3;
    for (let first = 0; first < marked.length; first++) {
      if (marked[first] !== 1) continue;
      const box = { left: columns, top: rows, right: 0, bottom: 0 };
      const open = [first];
      marked[first] = 2;
      while (open.length) {
        const cell = open.pop();
        const [x, y] = [cell % columns, Math.floor(cell / columns)];
        Object.assign(box, { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x), bottom: Math.max(box.bottom, y) });
        for (let v = Math.max(0, y - REACH); v <= Math.min(rows - 1, y + REACH); v++) {
          for (let u = Math.max(0, x - REACH); u <= Math.min(columns - 1, x + REACH); u++) {
            const near = v * columns + u;
            if (marked[near] === 1) {
              marked[near] = 2;
              open.push(near);
            }
          }
        }
      }
      boxes.push({ x: box.left * CELL, y: box.top * CELL, width: (box.right - box.left + 1) * CELL, height: (box.bottom - box.top + 1) * CELL });
    }
  }

  const [MARGIN, HEADER] = [24, 56];
  const heights = [old?.height ?? 120, now?.height ?? 120];
  const canvas = document.createElement("canvas");
  canvas.width = width + MARGIN * 2;
  canvas.height = heights[0] + heights[1] + HEADER * 2 + MARGIN * 2;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  let top = 0;
  for (const [label, image, shot, space] of [["BEFORE", old, before, heights[0]], ["AFTER", now, after, heights[1]]]) {
    context.fillStyle = "#111111";
    context.font = "bold 16px sans-serif";
    context.fillText(label, MARGIN, top + 24);
    context.font = "13px sans-serif";
    context.fillText(title, MARGIN, top + 44);
    top += HEADER;
    if (image) context.drawImage(image, MARGIN, top);
    else context.fillText("This page did not exist: it answered " + shot.status, MARGIN, top + 40);
    context.strokeStyle = "#767676";
    context.setLineDash([]);
    context.lineWidth = 1;
    context.strokeRect(MARGIN - 0.5, top - 0.5, (image?.width ?? width) + 1, space + 1);
    if (highlights) {
      boxes.forEach((box, index) => {
        if (!image || box.y >= image.height) return;
        const [x, y] = [MARGIN + box.x - 3, top + box.y - 3];
        for (const [color, line] of [["#ffffff", 5], ["#b00020", 2]]) {
          context.strokeStyle = color;
          context.lineWidth = line;
          context.setLineDash(color === "#ffffff" ? [] : [7, 4]);
          context.strokeRect(x, y, box.width + 6, Math.min(box.height, image.height - box.y) + 6);
        }
        const text = String(index + 1);
        context.font = "bold 13px sans-serif";
        const wide = context.measureText(text).width + 10;
        const beside = Math.min(x + box.width + 6, canvas.width - wide);
        context.fillStyle = "#b00020";
        context.fillRect(beside, y, wide, 18);
        context.fillStyle = "#ffffff";
        context.fillText(text, beside + 5, y + 13);
      });
    }
    top += space + MARGIN;
  }
  return { picture: canvas.toDataURL("image/png").split(",")[1], areas: boxes.length, changed };
}

const browser = await chromium.launch();
const shots = { before: await photograph(browser, "before", before), after: await photograph(browser, "after", after) };
const page = await browser.newPage();
const summary = [];
for (const name of Object.keys(shots.after)) {
  const [old, now] = [shots.before[name], shots.after[name]];
  const { picture, areas, changed } = await page.evaluate(draw, {
    before: old, after: now, highlights, title: now.route + ", " + now.width + " x " + now.height,
  });
  for (const [label, data] of [["before", old.picture], ["after", now.picture], ["compared", picture]]) {
    if (data) writeFileSync(folder + "/" + name + "-" + label + ".png", Buffer.from(data, "base64"));
  }
  summary.push({ name, route: now.route, width: now.width, height: now.height, areas, changed_pixels: changed, new_page: !old.picture });
}
await browser.close();
writeFileSync(folder + "/summary.json", JSON.stringify({ before, after, pictures: summary }, null, 2) + "\n");

const text = (value) => String(value).replace(/[&<>"]/g, (sign) => "&#" + sign.charCodeAt(0) + ";");
writeFileSync(folder + "/index.html", "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Before and after</title>"
  + "<style>body{font:16px/1.5 sans-serif;margin:2rem auto;max-width:96rem;padding:0 1rem}img{max-width:100%;border:1px solid #767676}</style><h1>Before and after</h1><p>" + text(before) + " and " + text(after) + "</p>"
  + summary.map(({ name, route, width, height, areas, new_page: added }) => "<h2>" + text(route) + ", " + width + " x " + height + "</h2><p>"
    + (added ? "This page is new." : areas ? areas + " areas differ." : "Nothing differs.") + "</p><img alt='" + text(route) + " before and after' src='data:image/png;base64,"
    + readFileSync(folder + "/" + name + "-compared.png").toString("base64") + "'>").join("") + "</html>");
console.log(JSON.stringify(summary));
`;

// The browser comes from an image, so the machine only needs Docker.
const captureOn = (options) => ({
  runsOn: "ec2-large",
  setup: ["docker"],
  artifacts: [`${FOLDER}/`],
  commands: [
    `for commit in ${options.before} ${options.after}; do git cat-file -e "$commit^{commit}" 2> /dev/null || git fetch --quiet origin "$commit" || exit 1; done`,
    `mkdir -p ${FOLDER} ${TOOLS} && echo ${base64(CAPTURE_SCRIPT)} | base64 -d > ${TOOLS}/capture.mjs && echo ${base64(JSON.stringify(options))} | base64 -d > ${TOOLS}/options.json`,
    `docker run --rm --init --shm-size=1g -v "$PWD:/repository" -e CI=1 mcr.microsoft.com/playwright:v${PLAYWRIGHT}-noble bash -c 'set -e; git config --global --add safe.directory "*"; mkdir /capture; cd /capture; cp /repository/${TOOLS}/* .; npm init -y > /dev/null; npm install --no-audit --no-fund playwright@${PLAYWRIGHT} > /dev/null; node capture.mjs /repository /repository/${FOLDER}'`,
  ],
});

const COMMIT = "^[0-9a-f]{40}$";

export default {
  title: "Before and after pictures",
  description: "Photographs the routes of a web app before and after a commit, marks what differs, and opens the pull request with the pictures, after your approval if you want it.",
  asked: ({ title, routes }) => `${title}\nPictures of ${routes.join(", ")}`,
  inputs: {
    branch: { type: "text", title: "Branch with the change", description: "Pushed branch with the front-end change", from: "branch" },
    commit: {
      type: "text",
      title: "Commit to show",
      description: "Commit to show, at the head of that branch",
      from: "commit",
      pattern: COMMIT,
      pattern_error: "must be the full id of a commit",
    },
    before: {
      type: "text",
      title: "Commit to compare with",
      description: "Commit to compare with: where the branch left its base if not given",
      example: "Where the branch began",
      pattern: COMMIT,
      pattern_error: "must be the full id of a commit",
      optional: true,
    },
    thread_id: {
      type: "text",
      title: "Thread that made the change",
      description: "Thread that made the change. It gets the note if you ask for a change",
      from: "thread",
      optional: true,
    },
    title: { type: "text", title: "Title of the pull request", from: "title" },
    base: {
      type: "text",
      title: "Branch it goes to",
      description: "Branch the pull request goes to: the default branch if not given",
      example: "The default branch",
      optional: true,
    },
    routes: {
      type: "list",
      title: "Page to photograph",
      description: "Paths of the app, such as /sign-in",
      example: "/sign-in",
      pattern: "^/",
      pattern_error: "a page starts with /",
    },
    setup: { type: "text", title: "Command that prepares the app", description: "Command that prepares a checkout", default: "npm ci" },
    start: {
      type: "text",
      title: "Command that starts the app",
      description: "Command that starts the app and keeps running",
      default: "npm run dev",
    },
    url: {
      type: "text",
      title: "Address of the app on its machine",
      pattern: "^https?://.",
      pattern_error: "must be an address",
      default: "http://localhost:3000",
    },
    sizes: {
      type: "json",
      description: "Sizes of the pictures, as [{ name, width, height }]. A name has only a-z, 0-9 and -",
      default: [
        { name: "mobile", width: 390, height: 844 },
        { name: "desktop", width: 1440, height: 900 },
      ],
    },
    highlights: { type: "switch", title: "Mark what differs", description: "Mark what differs", default: true },
    approval: { type: "switch", title: "Ask me before the pull request", description: "Wait for the owner before the pull request. No bot can answer it", default: true },
  },
  steps: [
    { names: { "evidence/base": "Find what to compare with" } },
    { names: { "evidence/fix": "Work on what came back" }, sometimes: true },
    { names: { "evidence/capture": "Take the pictures" } },
    { names: { "evidence/review": "Your answer" } },
    { names: { "evidence/open-pr": "Open the pull request" } },
  ],
  concurrency: { group: "visual-evidence", limit: 1 },
  jobs: {
    evidence: {
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, thread, step, wait }) {
        const sizes = Array.isArray(input.sizes) ? input.sizes : [];
        if (!sizes.length || sizes.some(({ name, width, height }) => !/^[a-z0-9-]+$/.test(name) || !(width > 0) || !(height > 0))) {
          throw new Error("sizes must be a list of { name, width, height }");
        }
        const { outputs: base } = await step("base", async ({ github }) => {
          if (input.before) return { outputs: { commit: input.before } };
          const against = input.base ?? (await github.defaultBranch());
          const compared = await github.read(`compare/${encodeURIComponent(against)}...${input.commit}`);
          return { outputs: { commit: compared.merge_base_commit.sha } };
        });
        let after = input.commit;
        for (let round = 1; ; round++) {
          const { routes, setup, start, url, highlights } = input;
          const options = { before: base.commit, after, routes, setup, start, url, sizes, highlights };
          const evidence = await step(`capture-${round}`, captureOn(options));
          if (input.approval) {
            const { outputs: review } = await wait(`review-${round}`, {
              ask: `Open the pull request for ${after}?`,
              for: "owner",
              choices: input.thread_id ? ["open", "change", "stop"] : ["open", "stop"],
              note_for: input.thread_id ? ["change"] : [],
              show: evidence.artifacts,
            });
            if (review.choice === "stop") return { outputs: { opened: false, evidence: evidence.thread_id } };
            if (review.choice === "change") {
              after = pushed(await thread(`fix-${round}`, { continue: input.thread_id, prompt: String(review.note) })).commit;
              continue;
            }
          }
          const pictures = evidence.artifacts.map(({ name, sha256 }) => `- ${name}, sha256 ${sha256}`).join("\n");
          const pr = await openPr({ step }, {
            branch: input.branch,
            base: input.base,
            title: input.title,
            body: `Pictures of ${after} next to ${base.commit}: https://anvil.bixku.dev/threads/${evidence.thread_id} (sign in to see them)\n\n${pictures}`,
          });
          return { outputs: { ...pr.outputs, opened: true, commit: after, evidence: evidence.thread_id } };
        }
      },
    },
  },
};
$recipe$, $recipe${"title":"Before and after pictures","description":"Photographs the routes of a web app before and after a commit, marks what differs, and opens the pull request with the pictures, after your approval if you want it.","asked":"function","inputs":{"branch":{"type":"text","title":"Branch with the change","description":"Pushed branch with the front-end change","from":"branch"},"commit":{"type":"text","title":"Commit to show","description":"Commit to show, at the head of that branch","from":"commit","pattern":"^[0-9a-f]{40}$","pattern_error":"must be the full id of a commit"},"before":{"type":"text","title":"Commit to compare with","description":"Commit to compare with: where the branch left its base if not given","example":"Where the branch began","optional":true,"pattern":"^[0-9a-f]{40}$","pattern_error":"must be the full id of a commit"},"thread_id":{"type":"text","title":"Thread that made the change","description":"Thread that made the change. It gets the note if you ask for a change","from":"thread","optional":true},"title":{"type":"text","title":"Title of the pull request","from":"title"},"base":{"type":"text","title":"Branch it goes to","description":"Branch the pull request goes to: the default branch if not given","example":"The default branch","optional":true},"routes":{"type":"list","title":"Page to photograph","description":"Paths of the app, such as /sign-in","example":"/sign-in","pattern":"^/","pattern_error":"a page starts with /"},"setup":{"type":"text","title":"Command that prepares the app","description":"Command that prepares a checkout","default":"npm ci"},"start":{"type":"text","title":"Command that starts the app","description":"Command that starts the app and keeps running","default":"npm run dev"},"url":{"type":"text","title":"Address of the app on its machine","pattern":"^https?://.","pattern_error":"must be an address","default":"http://localhost:3000"},"sizes":{"type":"json","description":"Sizes of the pictures, as [{ name, width, height }]. A name has only a-z, 0-9 and -","default":[{"name":"mobile","width":390,"height":844},{"name":"desktop","width":1440,"height":900}]},"highlights":{"type":"switch","title":"Mark what differs","description":"Mark what differs","default":true},"approval":{"type":"switch","title":"Ask me before the pull request","description":"Wait for the owner before the pull request. No bot can answer it","default":true}},"steps":[{"names":{"evidence/base":"Find what to compare with"}},{"names":{"evidence/fix":"Work on what came back"},"sometimes":true},{"names":{"evidence/capture":"Take the pictures"}},{"names":{"evidence/review":"Your answer"}},{"names":{"evidence/open-pr":"Open the pull request"}}],"concurrency":{"group":"visual-evidence","limit":1},"jobs":{"evidence":{"permissions":{"github":["contents:write","pull_requests:write"]},"run":"function"}}}$recipe$),
('ten-one-two-one', $recipe$import { checkCommit, discard, openPr, pushed, pushMain } from "anvil";

export default {
  title: "Many parts at once",
  description: "One thread makes each part, all at once, one merges them, two test the result on machines of their own, and one integrates it.",
  asked: ({ parts }) => parts.map((part, index) => `${index + 1}. ${part}`).join("\n"),
  inputs: {
    parts: { type: "list", title: "Part", description: "One prompt for each part, as many as needed", long: true },
    test: {
      type: "text",
      title: "How should it be tested?",
      description: "What the two test threads do",
      long: true,
      default: "Run the checks of the project.",
    },
    deliver: { type: "choice", title: "Where it goes", options: { pr: "A pull request", main: "Straight to the default branch" }, default: "pr" },
    title: { type: "text", title: "Title of the pull request", default: "Merge the parts of one piece of work" },
    base: {
      type: "text",
      title: "Branch it goes to",
      description: "Branch the pull request goes to: the default branch if not given",
      example: "The default branch",
      optional: true,
    },
    model: {
      type: "choice",
      title: "Model",
      options: { sonnet: "Sonnet, for simple work", opus: "Opus, for complex work" },
      default: "sonnet",
    },
  },
  steps: [
    { names: { "work/work": "Part" } },
    { names: { "merge/merge": "Merge the parts" } },
    { names: { "test/test-a": "Test on one machine", "test/test-b": "Test on another machine" } },
    { names: { "integrate/integrate": "Fix what the tests found" } },
    { names: { "integrate/stage-commit": "Send it to the checks" } },
    { names: { "integrate/ci": "Checks on GitHub" } },
    { names: { "integrate/unstage-commit": "Clean up the checks" } },
    { names: { "integrate/open-pr": "Open the pull request", "integrate/push-main": "Push to the default branch" }, sometimes: true },
    { names: { "integrate/discard": "Delete the work branches" } },
  ],
  jobs: {
    work: {
      async run({ input, thread }) {
        const done = await Promise.all(
          input.parts.map((prompt, index) => thread(`work-${index + 1}`, { access: "write", model: input.model, prompt }).then(pushed)),
        );
        return { outputs: { commits: done.map(({ commit }) => commit), branches: done.map(({ branch }) => branch) } };
      },
    },
    merge: {
      needs: ["work"],
      async run({ input, needs, thread }) {
        const merged = await thread("merge", {
          access: "write",
          model: input.model,
          prompt: `Merge these commits, which are already in this clone, into your current branch, one after the other. Keep what each one does and resolve the conflicts. Add nothing else, and commit the result.\n${needs.work.commits.map((commit) => `- ${commit}`).join("\n")}`,
        });
        const { branch, commit } = pushed(merged);
        return { outputs: { branch, commit } };
      },
    },
    test: {
      needs: ["merge"],
      async run({ input, needs, thread }) {
        const tests = await Promise.all(
          ["a", "b"].map((machine) =>
            thread(`test-${machine}`, {
              access: "read",
              model: input.model,
              prompt: `Check out commit ${needs.merge.commit}, which is already in this clone, and test it on this machine. ${input.test} Change nothing in the repository.\n\nCall set_outputs with "verdict", "pass" or "fail". Then list what you ran and what it answered.`,
            }),
          ),
        );
        const failed = tests.filter(({ outputs }) => outputs.verdict !== "pass");
        if (failed.length) {
          throw new Error(failed.map(({ thread_id, response }) => `The test in ${thread_id} did not pass: ${response}`).join("\n"));
        }
        return { outputs: { notes: tests.map(({ response }) => response ?? "") } };
      },
    },
    integrate: {
      needs: ["work", "merge", "test"],
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, needs, thread, step, wait }) {
        const final = await thread("integrate", {
          access: "write",
          model: input.model,
          prompt: `Run "git reset --hard ${needs.merge.commit}", a commit that is already in this clone. Read what the testers wrote, fix only what they found, and commit it. If there is nothing to fix, leave the commit as it is.\n\n${needs.test.notes.join("\n\n---\n\n")}`,
        });
        const { branch, commit } = pushed(final);
        await checkCommit({ step, wait }, { commit, base: input.base });
        const delivered =
          input.deliver === "main"
            ? await pushMain({ step }, { commit })
            : await openPr({ step }, {
                branch,
                base: input.base,
                title: input.title,
                body: input.parts.map((part) => `- ${part.split("\n")[0]}`).join("\n"),
              });
        const carried = [...needs.work.branches, needs.merge.branch];
        await discard({ step }, { branches: input.deliver === "main" ? [...carried, branch] : carried });
        return { outputs: { ...delivered.outputs, commit } };
      },
    },
  },
};
$recipe$, $recipe${"title":"Many parts at once","description":"One thread makes each part, all at once, one merges them, two test the result on machines of their own, and one integrates it.","asked":"function","inputs":{"parts":{"type":"list","title":"Part","description":"One prompt for each part, as many as needed","long":true},"test":{"type":"text","title":"How should it be tested?","description":"What the two test threads do","long":true,"default":"Run the checks of the project."},"deliver":{"type":"choice","title":"Where it goes","options":{"pr":"A pull request","main":"Straight to the default branch"},"default":"pr"},"title":{"type":"text","title":"Title of the pull request","default":"Merge the parts of one piece of work"},"base":{"type":"text","title":"Branch it goes to","description":"Branch the pull request goes to: the default branch if not given","example":"The default branch","optional":true},"model":{"type":"choice","title":"Model","options":{"sonnet":"Sonnet, for simple work","opus":"Opus, for complex work"},"default":"sonnet"}},"steps":[{"names":{"work/work":"Part"}},{"names":{"merge/merge":"Merge the parts"}},{"names":{"test/test-a":"Test on one machine","test/test-b":"Test on another machine"}},{"names":{"integrate/integrate":"Fix what the tests found"}},{"names":{"integrate/stage-commit":"Send it to the checks"}},{"names":{"integrate/ci":"Checks on GitHub"}},{"names":{"integrate/unstage-commit":"Clean up the checks"}},{"names":{"integrate/open-pr":"Open the pull request","integrate/push-main":"Push to the default branch"},"sometimes":true},{"names":{"integrate/discard":"Delete the work branches"}}],"jobs":{"work":{"run":"function"},"merge":{"needs":["work"],"run":"function"},"test":{"needs":["merge"],"run":"function"},"integrate":{"needs":["work","merge","test"],"permissions":{"github":["contents:write","pull_requests:write"]},"run":"function"}}}$recipe$),
('tidy', $recipe$import { discard } from "anvil";

export default {
  title: "Delete old branches",
  description: "Deletes branches that anvil made and nobody needs any more, which also closes their pull requests.",
  asked: ({ branches }) => `Delete ${branches.join(", ")}`,
  inputs: {
    branches: {
      type: "list",
      title: "Branch to delete",
      description: "Only branches under anvil/ or anvil-*/",
      example: "anvil/thr_...",
      pattern: "^anvil(-[a-z]+)?/.",
      pattern_error: "only branches under anvil/ or anvil-*/",
    },
  },
  steps: [{ names: { "tidy/discard": "Delete the branches" } }],
  jobs: {
    tidy: {
      permissions: { github: ["contents:write"] },
      run: ({ input, step }) => discard({ step }, { branches: input.branches }),
    },
  },
};
$recipe$, $recipe${"title":"Delete old branches","description":"Deletes branches that anvil made and nobody needs any more, which also closes their pull requests.","asked":"function","inputs":{"branches":{"type":"list","title":"Branch to delete","description":"Only branches under anvil/ or anvil-*/","example":"anvil/thr_...","pattern":"^anvil(-[a-z]+)?/.","pattern_error":"only branches under anvil/ or anvil-*/"}},"steps":[{"names":{"tidy/discard":"Delete the branches"}}],"jobs":{"tidy":{"permissions":{"github":["contents:write"]},"run":"function"}}}$recipe$);

do $$
declare
  person record;
  first record;
begin
  for person in select id from auth.users loop
    for first in select f.*, h.source as helpers from private.first_recipes f, private.first_helpers h order by f.name loop
      perform public.save_recipe(person.id, null, first.name, null, first.source, first.helpers, first.definition);
    end loop;
  end loop;
end;
$$;

-- What the first version of each one said it was asked.
create function private.asked_of_first(p_recipe text, p_inputs jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_recipe
    when 'one-pr' then p_inputs ->> 'request'
    when 'blind-build' then p_inputs ->> 'spec'
    when 'land' then 'Land what waits for ' || coalesce(p_inputs ->> 'target', 'the default branch')
    when 'visual-evidence' then (p_inputs ->> 'title') || E'\nPictures of '
      || (select pg_catalog.string_agg(route, ', ' order by at) from pg_catalog.jsonb_array_elements_text(p_inputs -> 'routes') with ordinality r (route, at))
    when 'ten-one-two-one' then
      (select pg_catalog.string_agg(at || '. ' || part, E'\n' order by at) from pg_catalog.jsonb_array_elements_text(p_inputs -> 'parts') with ordinality p (part, at))
    when 'tidy' then 'Delete '
      || (select pg_catalog.string_agg(branch, ', ' order by at) from pg_catalog.jsonb_array_elements_text(p_inputs -> 'branches') with ordinality b (branch, at))
  end;
$$;

-- Every run until now used version 1 of one of the six, because there was never another. So the open ones go on where
-- they are, with the same script, and the old ones look as they did.
update public.recipe_runs run set recipe_id = r.id, asked = private.asked_of_first(run.recipe, run.inputs)
from public.recipes r
where r.owner_id = run.owner_id and r.project_id is null and r.name = run.recipe and run.version = 1;

do $$
declare
  counted record;
begin
  select count(*) as total, count(*) filter (where state in ('queued', 'running', 'waiting')) as open,
    count(*) filter (where recipe_id is null) as without into counted
  from public.recipe_runs;
  raise notice 'Recipe runs: %, of which % are open and go on with their stored version. % have no stored version.', counted.total, counted.open, counted.without;
end;
$$;

-- As before, and p_first leaves out what the website before this one cannot run.
create function public.take_recipe_run(p_until timestamptz, p_first boolean default false)
returns setof public.recipe_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  run public.recipe_runs;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('claim_recipe_run', 0));

  select r.* into run
  from public.recipe_runs r
  where r.state in ('queued', 'running', 'waiting')
    and (not p_first or r.version = 1 and r.recipe in ('one-pr', 'blind-build', 'land', 'visual-evidence', 'ten-one-two-one', 'tidy')
      and exists (select 1 from public.recipes k where k.id = r.recipe_id and k.project_id is null))
    and (r.leased_until is null or r.leased_until <= pg_catalog.clock_timestamp())
    and (
      r.due
      or r.leased_until is not null
      or exists (
        select 1 from public.recipe_records c join public.threads t on t.id = c.thread_id
        where c.run_id = r.id and c.state = 'pending'
          and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version
      )
    )
    and (
      r.state <> 'queued'
      or r.concurrency_limit is null
      or r.concurrency_limit > (
        select count(*) from public.recipe_runs o
        where o.project_id = r.project_id and o.concurrency_group = r.concurrency_group
          and o.state in ('running', 'waiting')
      )
    )
  order by r.updated_at
  limit 1
  for update skip locked;
  if not found then
    return;
  end if;

  update public.recipe_records c set
    state = case t.state when 'done' then 'done' else 'failed' end,
    settled_at = pg_catalog.clock_timestamp(),
    result = case when t.state = 'done' then pg_catalog.jsonb_build_object(
      'thread_id', t.id,
      'response', t.response,
      'outputs', t.outputs,
      'artifacts', (
        select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', a.id, 'thread_id', a.thread_id, 'name', a.name, 'type', a.type, 'size', a.size, 'sha256', a.sha256
        ) order by a.seq), '[]')
        from public.artifacts a where a.thread_id = t.id
      )
    ) end,
    error = case t.state
      when 'failed' then pg_catalog.format('Thread %s failed: %s', t.id, t.failure ->> 'message')
      when 'canceled' then pg_catalog.format('Thread %s was canceled', t.id)
    end
  from public.threads t
  where c.run_id = run.id and c.state = 'pending' and t.id = c.thread_id
    and t.state in ('done', 'failed', 'canceled') and t.state_version > c.thread_version;

  update public.recipe_runs r set
    due = false,
    leased_until = p_until,
    state_version = r.state_version + case when r.state = 'queued' then 1 else 0 end,
    state = case when r.state = 'queued' then 'running' else r.state end,
    updated_at = pg_catalog.clock_timestamp()
  where r.id = run.id
  returning * into run;
  return next run;
end;
$$;

-- The next two are for the website that runs until this release ends. It names a recipe and version 1, and knows only
-- the six. They can go in a later migration.
create or replace function public.claim_recipe_run(p_until timestamptz)
returns setof public.recipe_runs
language sql
security definer
set search_path = ''
as $$
  select * from public.take_recipe_run(p_until, true);
$$;

create or replace function public.start_recipe_run(
  p_client_id uuid, p_project_id uuid, p_recipe text, p_version integer, p_inputs jsonb,
  p_event jsonb default null, p_concurrency_group text default null, p_concurrency_limit integer default null,
  p_idempotency_key text default null
)
returns public.recipe_runs
language sql
security definer
set search_path = ''
as $$
  select public.start_recipe_version(
    p_client_id, p_project_id, r.id, p_version, p_inputs, private.asked_of_first(p_recipe, p_inputs), p_event, p_idempotency_key
  )
  from public.projects p join public.recipes r on r.owner_id = p.owner_id and r.project_id is null and r.name = p_recipe
  where p.id = p_project_id;
$$;

drop table private.first_recipes, private.first_helpers;

revoke all on function
  private.never_changes(),
  private.asked_of_first(text, jsonb),
  public.save_recipe(uuid, uuid, text, integer, text, text, json, uuid),
  public.delete_recipe(uuid),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text),
  public.following_recipes(text),
  public.recipe_may_write(text),
  public.take_recipe_run(timestamptz, boolean)
from public, anon, authenticated, service_role;

grant execute on function
  public.save_recipe(uuid, uuid, text, integer, text, text, json, uuid),
  public.delete_recipe(uuid),
  public.start_recipe_version(uuid, uuid, uuid, integer, jsonb, text, jsonb, text),
  public.following_recipes(text),
  public.recipe_may_write(text),
  public.take_recipe_run(timestamptz, boolean)
to service_role;
