# Recipes

A recipe is a script that runs threads, code and waits in order. It is data, not code of anvil: it is stored in the database with its versions, and a person or a bot creates, edits, runs and deletes it without a release. anvil runs it and stores what each part returns. It never decides what a result means: everything with an opinion, such as pull requests, queues and reviews, is in the recipes and the helpers they import. The one exception is `passed` of a job that declares itself a [review gate](#review-gates). A single thread needs no recipe.

Five recipes were code until they were stored. A migration put them there once, as general ones. They are like any other now, so what they do is whatever their last version says, and no release brings one back:

| Recipe | What it does |
| --- | --- |
| `one-pr` | One thread makes the change, CI checks its pull request, and whoever started it merges it, sends it back or leaves it open |
| `blind-build` | Two threads build the same thing, one picks, two review it blind, and the result joins a queue |
| `land` | Empties that queue: merges up to `max` commits together, waits for CI and moves the target to what passed. It starts by itself after `blind-build` |
| `visual-evidence` | Photographs a web app before and after a commit, marks what differs, and opens the pull request, after your approval if you want it |
| `tidy` | Deletes branches that anvil made and nobody needs |

## Flows

On screen a recipe is called a flow, so nobody confuses it with a GitHub workflow. In MCP, code and docs it stays recipe. `/flows` has three parts, and `/flows/<run id>` shows one run:

- **Needs you**: the open waits that are for the person, with what is needed to decide each one, and a button for each choice. Those are the waits for the owner and the ones of runs that the person started. The number in the sidebar counts the same. It is the same answer as `reply`, and the audit log says who gave it.
- **Runs**: the runs of the person and of all their bots. The page of a run draws its steps from left to right on a canvas to move and zoom, which opens showing all of it, with slimmer nodes if needed, or the step it is at when not all of it can be read at once, and choosing one opens its details. A step that needs somebody opens them by itself. Inside a job, each group of `steps` comes after the group before it. The first group of a job comes after the last one of each job in its `needs`. The graph shows the run as it happened: each round of a loop has steps of its own after the round before it, such as “CI · round 2”, with their own state, time, cost and summary, and no line goes back. A check that could not verify something runs again alone. What is still to come is known from `steps` and follows at the end, faint and with “Not started”, in the round it is going to be. Before anything ran, a step in a loop says “Can repeat”. Rounds that go on in the same thread each have the model calls that they made, and the time of its machine is cut where the next round starts. `graphOf` in `packages/server/src/recipes/steps.ts` makes the nodes and lines, without the lines that others already say, and `packages/ui/src/graph-layout.ts` places them: a column for each depth, and no crossings where the graph can be drawn without them. A run that asks its bot something says so, such as "Waiting for Vulcano", and its page has the question. The person can answer it there too. **Code** shows the script of the exact version it runs.
- **Start**: starts any recipe the project can use, with a form made from its `inputs`. Only one that starts by itself after another is turned on here. Each one says its latest version. **Script** shows that version, to edit, save as a new version or delete. It also lists every earlier version with who saved it and when, to read it or to edit from it, which saves a new version too, and **New flow** makes one. What is typed stays in the browser with the version it was made from. If somebody saved another one meanwhile, nothing is saved, the text stays, and the newer version shows below it.

A run belongs to a person (`recipe_runs.owner_id`), like every thread. `client_id` says which bot started it, and null means the person did. The browser names the runs it starts, so a run shows before anvil stored it and a start that arrives twice counts once. A run that a person started writes with the rights of that person, as a thread from the composer does. Runs of checks have `is_test`: they send no email, and only the user of the checks has them in the list.

## Who hears the end of a run

`recipe_runs.follow` says whether the bot of a run wants to be woken when it finishes. It is stored with the run, before it can start, and `status` shows it. Every event is sent in any case: `follow` only decides `wake` in the webhook of `recipe.finished`. `input.needed` and `recipe.failed` always have `wake` true.

| Who starts the run | `follow` |
| --- | --- |
| A bot, with `start_recipe` or `approve` with `as_flow` | true, unless it sends `follow` false |
| A person, when the flow is of a plan that a bot launched or wrote | true, so that bot hears about it |
| A person, any other flow | false |
| A recipe with `starts_after` | false |
| A step with `anvil/mcp` | That of the run of the step, unless its `arguments` have `follow` |

- `relaunch_step` sets it again, true unless it sends false, in the same change that opens the run. In a step with `anvil/mcp` it is also that of the run of the step.
- A start that is repeated with the same `idempotency_key` returns the first run with the value it has.
- The checks in `scripts` send false.

## Flows of plans

An approved plan can run as a flow, whoever wrote it, from its page in Plans or with the decision itself, by its owner or by the bot that launched its thread or made it with `create_plan` (`approve` with `as_flow`). A run that the bot starts belongs to it, so it writes only with the write access of that bot, and it asks that bot. When the owner approves, the run is the owner's, with their rights, and over MCP and webhooks it also belongs to the bot of the plan's thread (`bot_id`): it sees the run and its step threads, hears how each one ends, replies to them and answers the waits for a bot. The thread of the plan is then done, because the flow does the work.

- `packages/server/src/plans/flow.ts` writes the script of a recipe from the plan: a job for each step, those that put the work together, review, check and land it, and one that checks the result. It is the one way to build several parts at once. It is stored in the project of the plan as `plan-<title>`. From there on it is a recipe like every other one, to read, edit and start again. The engine knows nothing about plans.
- What each step waits for is its `after`. A plan without it uses the arrows of its dependency graph, if every step is one of its parts, and otherwise the steps go one after the other (`streams.ts`). Steps that do not wait for each other run at the same time. A step at the end that changes nothing is part of the last check, which also gets the sections of `details` that name that step or no step.
- Each step gets its part of the plan, the sections of `details` that name it or no step, the note of the approval, and the `AGENTS.md` or `CLAUDE.md` of the repository. Steps run on the model chosen for the work with the approval, else on the one that wrote the plan, and on Sonnet if they are `simple` or change nothing. The last check runs on Sonnet.
- The input `models` of the recipe has the model, effort and fast mode of each step that has a thread, as `job/name`. The script gives them to its threads. "Approve, run as a flow" first shows the flow, from the same `prepareFlow` that stores and starts it (`run.ts`): its graph, the model of each step, and the name and version of the recipe. A model that is changed there is written into the `models` of the version that is stored.
- **Before the steps:** the job `ready` tries on Sonnet what the review and the last check will need: session, test data, access and commands. It makes what is missing if it can, and what it found goes to both checks. If all is there, the steps start without asking anybody. Otherwise the wait `missing-<n>` names what each check lacks, before any step works, and asks whoever started the run: `try-again`, `start-anyway` (the checks are told what is missing) or `abort`. What a step of the plan itself makes does not count as missing.
- **Together:** `integrate` merges the commits on top of the newest default branch, on a branch `anvil-work/<commit>-parts` that all rounds share. Code does it. Only commits that conflict get a thread, which puts them on top of the rest.
- **Before it lands:** one thread reviews all of it, and the checks run at the same time. They are the commands that [check a moved branch](#when-the-branch-moved), on a machine without an agent, or CI for a pull request. A project that names no such commands only has the review here.
- **Landing:** it is pushed to the default branch if the project allows it, and then CI and the release are waited for. [CI](#ci) is the run for exactly the commit that landed, and if its path filters skip that commit, a release that only starts after CI is not waited for. A workflow that follows the release, such as `Images` here, is waited for next to it, and only if the work changed a file with the name of the workflow in its path, such as `infra/stacks/images.ts`. For another reason to wait, edit that in the recipe. Otherwise a pull request is opened, and another round adds to the same one. If the branch moved meanwhile, the landing [brings both together](#when-the-branch-moved), without another round.
- **What comes back:** the review, the checks, CI and the last check are gates that go back to the job `parts`. It gives each finding to the thread that made that step, and those threads fix theirs at the same time, on top of everything that is together. The owner is the step that the finding names in `part`, else the one that changed the file it is about, else the last one. A thread can decline a finding with a reason, which the reviewer reads.
- **Another round:** the reviewer and the last check go on in their own threads, and look only at what is open and what changed.
- The threads that check answer with the same outputs:

| Output | What it is |
| --- | --- |
| `verdict` | `pass`, `defect` or `could_not_verify` |
| `findings` | Each with `id`, `part` (the number of the step), `blocks` and `evidence`. Only one whose `blocks` names a check of the plan by the number of its step, such as `check 2`, or is `regression`, `lost data` or `security` sends the work back. One with `false` stays as `later` in the outputs of the job. One that gives no such reason sends nothing back either: the check is asked again |
| `missing` | What could not be checked, and what is missing for it |

- `could_not_verify` sends nothing back, and [the engine checks it again](#what-a-check-could-not-verify). Whoever answers `send-back` can name the step in the note, such as "step 2", and it goes to that one.
- The work branches are deleted once the last check passed, because a round can need them until then.
- Only a step with `owner_decides` asks the owner something.
- The input `plan` of the recipe has the thread and version of the plan, and is how its page finds the runs. A recipe that was already made from that version is started as it is, so an edit stays. A newer version of the plan is a newer version of the recipe.

### What a thread of anvil reads

Every thread of anvil with write access, such as the last check of a flow made from a plan and the job `ready` that tries before the work what it needs, can read anvil over MCP without a passkey or a bot token. The ticket in `ANVIL_TEST_SESSION`, which also opens its [test sessions](e2e.md#in-a-thread-of-anvil), is its bearer at `/api/mcp`. anvil tells the agent how (`READS_ANVIL` in `packages/server/src/recipes/session.ts`).

- It reads as the owner of the thread: the test account for a thread of its own, otherwise the person whose work it is. Only the project of the thread, and the recipes for every project.
- To read as the test account whoever owns the thread, use [`ANVIL_TEST_BOT_TOKEN`](e2e.md#in-a-thread-of-anvil) instead.
- It has `list_recipes`, `status` and `flow_history`, and no tool that writes. Only this ticket has `flow_history` there, and no bot: a thread also has a tool with the same name on its machine.
- `flow_history` says what a run and each of its rounds cost, and the page of a run shows the same. `public.run_costs` adds it up from `model_calls` and `machines`, by record of the run. The hours of a thread that goes on in several rounds are exact in all and less so by round, because the database does not keep when its machine was off in between.
- It works while the turn of the thread runs, and at most 3 hours. No token is stored, so there is none to revoke. The worker hides it like a secret.

```bash
printf 'header = "Authorization: Bearer %s"\n' "$ANVIL_TEST_SESSION" | curl --config - -sS https://anvil.bixku.dev/api/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"flow_history","arguments":{}}}'
```

## Stored recipes

| Table | What it keeps |
| --- | --- |
| `recipes` | A name, its owner, and its project, or null for a general one that every project can use. The one of a project wins over a general one with the same name |
| `recipe_versions` | One row for each save: the source, what it declares, the helpers it runs with, and who saved it (`client_id`, null for the owner). A trigger refuses any change |
| `recipe_helpers` | The text of `helpers.ts` as it was, by its hash |

- `save_recipe` takes the version it started from, and refuses with `version_conflict` if there is a newer one. A deleted recipe that is saved again goes on counting its versions.
- `recipe_runs.recipe_id` and `version` are the exact version of a run. It runs that source with those helpers to the end, so neither an edit, a delete nor a release changes a run that is open, or how an old one looks. `asked` is stored when it starts.
- What stays in anvil is what the verbs do: starting threads and machines, changing GitHub, calling tools, and looking for events.
- `recipe_activations` keeps the default inputs of a project, and turns on the recipes that start after another one (`on`). Nothing else needs it.
- A run writes only if whoever started it may write to the project, and the bot that saved its version may too (`recipe_may_write`). What a person starts or saves needs nothing.

Over MCP: `list_recipes`, `get_recipe`, `save_recipe`, `delete_recipe`, `start_recipe` and `activate_recipe`. The description of `save_recipe` is what a bot needs to write one, and `skill/SKILL.md` has more. `status`, `reply`, `cancel` and [`relaunch_step`](#relaunching-a-step) take the `recipe_run_id` of a run.

For the screens, `apps/web/lib/recipes/view.ts` has `startOptions` (what each project can use, with its form), `getRecipe` (one, with its versions and source), `saveForPerson`, `deleteForPerson` and `recipeOfRun` (the source and the shape of the version of a run). They answer at `/api/recipes/start`, `/api/recipes/stored`, `/api/recipes/stored/<id>?version=` and `/api/recipes/<run id>/source`.

## Where a script runs

Bots write the scripts, so a script never reaches the keys of the server. Each pass runs in QuickJS compiled to WebAssembly, in the backend on AWS, and in the website when somebody saves a recipe there: another JavaScript engine, without process, modules, network, files, environment or timers. `packages/recipes/src/sandbox.ts` opens it.

- Only text crosses: the verbs and the GitHub functions as JSON. `shape.ts` checks all of it on this side, and the permissions of the job are the ones the stored version declares.
- Each pass has an engine of its own that is never used again. So a promise that never ends, or a script that breaks its engine, goes with it.
- A pass that computes for 3 seconds is stopped and the run fails saying that its script does not stop. What it waits for does not count. QuickJS cannot stop what it does natively, so the clock is the `timeout` of `node:vm` around the WebAssembly. No code of a script ever runs in `node:vm`.
- An engine has 128 MB, and one message at most 4 MB of text. Both only protect the server.
- The current time and random numbers are refused, because the script runs again from its first line. A step gets `now` and `random`, and what it returns is stored.
- The two packages of QuickJS are in `serverExternalPackages`, so that the build copies the `.wasm` file along.

## The three verbs

| Verb | What it does | Returns |
| --- | --- | --- |
| `thread(name, options)` | Runs an agent, or continues a thread | `response`, `outputs`, `artifacts` |
| `step(name, code)` | Runs code once. Code is a function, or commands on a machine of their own | `outputs`, `artifacts` |
| `wait(name, options)` | Sleeps until someone answers `ask`, or an `event` happens | `outputs`, `answered_by` |

- `thread` takes `agent` ("claude" or "opencode"), `model` (for Claude "opus", "sonnet", "fable" or "mythos"), `effort` ("low" to "max") and `fast`, only for fable and mythos. A model of OpenCode has the name that OpenCode gives it, such as "opencode/big-pickle", and no effort or fast mode. What a step names wins. The rest comes from the choice the run was started with, else from the project, else Opus in medium. A thread that goes on with `continue` keeps its own.
- Every result is stored before the script goes on. To continue, anvil runs the script again from its first line, and each verb that already has a result returns it. So code outside a step must not read or write anything, and names must not repeat within a job.
- Whoever started the run answers its `ask`: the bot, or the person if a person did. With `for: "owner"` it is for the owner, and `reply` refuses the answer of a bot with `owner_decides`. Use it only for a decision that is the owner's by design. `waits` in `status` and in the webhook have `for`, "owner" or "bot".
- If a run cannot go on for a reason that is not the recipe's, such as a database that does not answer, it does not fail. `advance.ts` gives its lease back, asking again every 2 seconds while the database does not answer, and the next tick, call of a machine or webhook tries again. This is also so inside a step: its code only sees what GitHub or anvil refused. An error of a database or a connection, an outage of GitHub (5xx) and its limits (429, or 403 with a rate limit) are no answer, so the step runs again. They have the code `unavailable` where they come from, and `packages/server/src/passing.ts` knows them. `recipe_runs.advance_error` and `advance_failed_at` keep why and when, the page of the run shows it, and the next pass that ends clears it. If already the question for the next run gets no answer (`take_recipe_run`), no run was taken, so none has an error to show: it stays due and the next tick takes it. If the server stops before it gave the lease back, the run is taken again when its lease of 5 minutes ends.
- If the server stops in the middle of a step, the step runs again. Its code must be safe to repeat, as every GitHub change is.
- `needs` says which jobs must finish first, and hands over their `outputs`. `concurrency` is the only limit on runs, and only a recipe can declare one.
- `outputs` of a thread are what its agent passed to `set_outputs`, plus `delivery` and `artifacts` from anvil. A thread with access write pushes its commits to `anvil/<thread id>`, which is how later threads get them.
- A job gets GitHub only for the `permissions` it declares. Every change goes through the publisher, needs the same write access as a thread of that bot, and is in the audit log. The default branch changes only if the project allows it.
- A thread with access write that had nothing to add has no commit. If it continued a thread, or the jobs in `needs` have exactly one commit, that work is still what it is about: `delivery` then has it with `status` "unchanged", and `pushed` gives it. Without such work, `pushed` fails.
- An error in a job fails the run and cancels its open threads. Their commits stay on their branches.
- A run that has nothing left to wait for and does not end fails, and says so.

## Relaunching a step

`relaunch_step` takes the `recipe_run_id` of a run that failed, and optionally `step` as `job/name` and [`follow`](#who-hears-the-end-of-a-run). Without it, it is the step where the run failed (`failed_step`). The same run goes on and can end `done`. A bot can do it for every run that it sees in `status`.

- anvil deletes the record of that step and of what came after it: in its job, in the jobs that need that one, and in later rounds of a loop. The script then replays, so the steps before it and next to it keep their results, and the step starts again. Its old thread stays as it was, outside of the records.
- The threads that were canceled because the run failed start again too.
- A step that passed but made its job fail later gives the same result in every replay. Name that step if the cause is there and not at `failed_step`.
- A canceled thread cannot be continued. If a later round of a loop continued one, relaunch the step that started it.
- The run keeps its version, so the step runs the code of that version. The one exception is `verify/verify` of a flow made from a plan: if its prompt does not say how to read GitHub with gh, `advance.ts` puts that part of new plans (`READS_GITHUB` in `flow.ts`) before it.
- `recipe_runs.relaunches` counts them. This is in `packages/server/src/recipes/relaunch.ts` and the database function `relaunch_recipe_steps`.

## Events

| Event | `match` | When it has happened |
| --- | --- | --- |
| `github.checks` | `sha` or `branch`, `workflow`, and `pull` and `known` | The run of [CI](#ci) for that commit ended, or GitHub shows that it never gets one. The run of a newer commit never counts. `workflow` is the name or the file of another workflow than the one that the project names. With only `sha`, it is about the default branch as soon as that has the commit. With `pull`, the number of a pull request at `sha`, it is about what GitHub requires to merge it instead: it happens once GitHub no longer holds that one back, or every check there is ended and one failed, which can also be a status of the commit. With `known: "true"` too, once GitHub knows that it is at `sha` |
| `github.workflow_run` | `workflow` (its name or file), and `sha` or `branch` | The newest run of that workflow ended. One that was skipped says nothing. If `sha` got none of its own, the run of a newer commit of the default branch (or of `branch`) that contains it counts, as for a commit that landed in a merge. With `contained: "true"` that commit can be on any branch, a newer run that passed wins over one that failed, and a run that [left the work to a newer commit](#a-release-that-deployed-nothing) does not count. A run for a pull request never counts for the default branch: not for another commit, not with `branch`, and not once that branch has the commit. It only counts for a wait with just `sha`, while the commit has not landed |
| `github.deployment` | `sha` or `environment` | The newest deployment of each environment ended |

- With `branch` and no `sha` it is about the newest commit of the branch when anvil looks.
- A commit that lands as it is keeps the runs and checks of its pull request. So anvil asks GitHub at every look if the default branch has the commit of a wait with only `sha`, and then waits for what runs there. A wait in the job that landed it, or in one that needs that job, also gets the branch in its `match`, which covers the other branches too.
- Each one returns `passed`, `conclusion`, `summary`, `feedback`, `findings`, `checks` and `commit`. If something failed, `feedback` has for each check its address, the steps that failed, what it reported, its annotations, and the end of the log of the step that failed. `findings` has the same as a list, for a review gate. Each failed one in `checks` also has its own `feedback` and `findings`, to leave some out.
- A wait that cannot end as GitHub is now shows as **Stuck** on its step, with why: a commit, branch or workflow that does not exist, a workflow that is turned off or that nothing starts for this commit, a commit whose message has `[skip ci]` or another of the [words that GitHub skips](https://docs.github.com/actions/managing-workflow-runs/skipping-workflow-runs), or a release that was skipped because CI failed. No time limit decides this. Every look reads it again, and the wait still ends by itself when what it is about comes. Where GitHub does not show enough to be sure, such as another app that can still report a check, or an environment that does not exist yet and that its first deployment makes, it stays Waiting for GitHub. The code is in `packages/recipes/src/actions.ts`.
- `github.checks` and `github.workflow_run` also return `run`: its `id`, `url`, `created_at`, `started_at` and `ended_at`, or null if there was none.
- <a id="a-release-that-deployed-nothing"></a>A release that starts after CI can pass and deploy nothing, because `main` moved and the release of the newer commit does the work. So `anvil/wait-release` and `anvil/deploy` only take one that skipped a job if there was nothing to do: CI of its own commit had passed before it started, and nothing was pushed while it ran. This is `leftToNewer` in `packages/recipes/src/actions.ts`.
- Wait for CI before you wait for the release, because a release does not start when CI failed.
- A release that a workflow starts belongs to the newest commit of the default branch at that moment, whichever commit made it start. This is how GitHub names it.
- The GitHub App needs Checks (read) and Actions (read). To see in a private repository that a required status of a commit failed, `github.checks` with `pull` also needs Commit statuses (read), which anvil does not ask for: there it waits until GitHub no longer holds the pull request back. `github.deployment` in a private repository also needs Deployments (read), which anvil does not ask for: there, wait for the workflow that deploys.

### CI

CI is one workflow of GitHub Actions: the one named `CI`, or the one that `ci` in [.anvil/workflow.yml](workflow.md) names on the default branch. `github.checks` and `anvil/wait-ci` read its run for exactly the commit they are about. Checks of other workflows and of other apps do not count, nor do runs that somebody or a clock started.

| `conclusion` | `passed` | When |
| --- | --- | --- |
| `success`, `failure` | `true`, `false` | The run ended |
| `skipped` | `true` | The path filters of the workflow leave out everything that the push or the pull request changes, or the run skipped all its jobs. The flow of a plan then does not wait for a release that only starts after CI |
| `none` | `false` | No run will ever come: the workflow does not exist or is turned off, the message of the commit has `[skip ci]`, or nothing starts it for a commit that landed, such as one that came in a push with newer commits |
| `cancelled` | `false` | The run was canceled |

- `none` and `cancelled` say nothing about the work. So `anvil/wait-ci`, `checkCommit`, `mergeQueue` and the flow of a plan fail the run with why, also with `on_fail`. To go on after a canceled run, run it again on GitHub, and then [relaunch](#relaunching-a-step) the step of the wait by its name, such as `ci/ci`, or `ci/checks` in the flow of a plan.
- No time limit decides this. anvil reads the file of the workflow at the commit, the pushes of the branch and what the push changed. While GitHub does not show enough, the wait goes on. A commit that did not land and that nothing starts CI for shows as Stuck, because a pull request can still start it.
- The code is `whyNoCi` in `packages/recipes/src/actions.ts`.

anvil looks when GitHub says that something happened, once more at the next minute, also after the wait started, and otherwise every 10 minutes. Where GitHub says nothing it looks once a minute: a wait for `github.checks` or `github.workflow_run` needs a Workflow run of the last day, and `github.deployment` a Deployment status (`github_webhooks` and `private.event_waits` in the database). A wait with `pull` is looked at every minute in any case, because a review has no webhook here. To have anvil told, add a webhook to the repository or to the GitHub App:

1. The address is `https://anvil.bixku.dev/api/webhooks/github`, and the content type is `application/json`.
2. The events are Check suites, Check runs, Workflow runs, Deployment statuses and Pushes.
3. The secret is also `GITHUB_WEBHOOK_SECRET` in [the settings](deploy.md#the-settings). Without that variable, or without a valid `X-Hub-Signature-256`, anvil answers 401, and flows go on only at the next tick.

A webhook only wakes the flows that wait for that repository. What happened is always read from GitHub, so a false one changes nothing. The code is in `apps/backend/src/github-webhook.ts` and `packages/recipes/src/events.ts`.

## Writing one

Start from the example in the description of `save_recipe`, or from a stored one with `get_recipe`. These parts are what a person reads in Flows:

| Part | What it says |
| --- | --- |
| `title`, `description` | Its name, and one sentence about what it does |
| `asked` | What a run was asked, made from its inputs. Its first line names the run |
| `steps` | The steps in order with their labels, as `job/name` without the number of a round. Names in one entry run at the same time. `sometimes` marks steps that a run may not need. A job with `uses` or commands has one step, which is shown whatever its name is |
| `title` of an input | Its label in the form. An input without a title is not in the form and keeps its default |
| `for` of a wait | "owner" if only the owner may answer. Without it, whoever started the run does |
| `note_for` of a wait | The choices that need a note |

The helpers that a script imports from "anvil" are in `packages/recipes/src/helpers.ts`. A change there is for the versions saved after it.

### Jobs without an agent

A job can say what it does instead of doing it in code, as in GitHub Actions. No model runs in it:

```js
jobs: {
  build: {
    permissions: { github: ["pull_requests:write"] },
    async run({ thread, step, input, feedback }) {
      const work = await thread("build", { access: "write", prompt: feedback ?? input.task });
      await openPr({ step }, { branch: pushed(work).branch, title: "Build it", body: input.task });
      return work;
    },
  },
  test: { needs: ["build"], run: ["git checkout ${{ needs.build.commit }}", "npm ci && npm test"], on_fail: { goto: "build" } },
  ci: { needs: ["test"], uses: "anvil/wait-ci", on_fail: { goto: "build" } },
  land: { needs: ["ci"], uses: "anvil/land", permissions: { github: ["contents:write"] } },
  main: { needs: ["land"], uses: "anvil/wait-ci" },
  release: { needs: ["main"], uses: "anvil/wait-release" },
}
```

| `uses` | `with` | What it does | Its step |
| --- | --- | --- | --- |
| `anvil/command` | `run`, `runsOn`, `setup`, `artifacts` | Runs commands on a machine of their own, which has the repository at its default branch | `run` |
| `anvil/wait-ci` | `sha`, `workflow`, `branch` | Waits for [CI](#ci) of that commit | `ci` |
| `anvil/wait-release` | `sha`, `workflow` ("Release") | Waits for that workflow, also in a newer commit that contains this one | `release` |
| `anvil/land` | `commit`, `branch` | Moves the branch to the commit. [If the branch moved](#when-the-branch-moved), it brings both together and checks that first | `land` |
| `anvil/merge` | `commit`, `branch` | The same, always with a merge commit | `merge` |
| `anvil/deploy` | `workflow` or `environment`, `sha` | Waits for a workflow that deploys, or for `github.deployment` | `deploy` |
| `anvil/wait-event` | `event`, `match` | Waits for any [event](#events) | `event` |
| `anvil/mcp` | `tool`, `arguments` | Calls a tool of the MCP server of anvil, and its answer is the outputs | `mcp` |

- `run` as a command or a list of them is short for `anvil/command`, with `runsOn` ("ec2-small"), `setup` and `artifacts` next to it. Each command is a shell of its own in the same folder.
- `with` has values, or is a function of what the job gets that returns them. A text in `with` or in the commands can name a value: `${{ needs.build.commit }}`, `${{ input.branch }}`, `${{ feedback }}`. `commit` and `branch` of a thread are found in its `delivery`. Write these texts in quotes, because in backticks JavaScript reads `${` itself. A value in a command is put in as it is, as on GitHub, so do not put a text there that somebody else wrote.
- Without `sha` or `commit`, it is the commit of the jobs in `needs`, if they have exactly one. These jobs pass it on in their outputs, and `land` and `merge` give the one that landed. The branch is the default one.
- If a command, a check or a landing does not pass and the job has `on_fail`, it returns `passed: false` with why in `feedback`, and the work goes back, as in any [review gate](#review-gates). Without `on_fail` the run fails with the same text, so nothing after it lands work that did not pass. Any of these jobs can also be the one in `goto`.
- CI has to run for the commit. Most projects run it for pull requests, so open one before `anvil/wait-ci`, or use `checkCommit`. The pull request that `checkCommit` or `mergeQueue` opens from `anvil-staging/` is temporary: the publisher closes it and deletes its branch once CI ended, and also if the run fails or is canceled.
- `anvil/mcp` works as the bot that started the run, or as the one that saved the recipe if a person started it, and only in the project of the run. If another bot saved the recipe, a tool that changes something needs the write access of both. Tools whose answer or arguments are secrets are refused, because a run stores them. A tool that takes `idempotency_key` gets one from anvil.
- `kind` of a job is "agent" or "automation". anvil finds out by itself: a job is of an agent if its code starts a thread.

### Permissions

A recipe that is saved without a permission it needs is refused, with the name of the job and what it lacks. anvil reads the code of each job for it, with the functions of the script that it names and the helpers it imports:

| Permission | What needs it |
| --- | --- |
| `contents:write` | `anvil/land`, `anvil/merge`, `pushMain`, `discard`, `enqueue`, `checkCommit`, `mergeQueue`, `mergePr`, and the changes `create-branch`, `merge-into-branch`, `forward-branch`, `delete-branch` and `merge-pull-request` |
| `pull_requests:write` | `openPr`, `mergePr`, `checkCommit`, `mergeQueue`, and the changes `open-pull-request`, `close-pull-request` and `merge-pull-request` |

A change whose kind the script puts together while it runs is only checked when it happens. This is in `packages/recipes/src/script.ts` and `recipe.ts`.

### Review gates

A job that reviews, tests or verifies can send the work back to the job that made it:

```js
jobs: {
  build: {
    run: async ({ thread, input, feedback, escalate }) =>
      thread("build", { access: "write", prompt: feedback ?? input.task, ...(escalate ? { effort: "max" } : {}) }),
  },
  review: {
    needs: ["build"],
    on_fail: { goto: "build", on_stall: "escalate" },
    run: async ({ thread, input, needs }) => thread("review", { access: "read", prompt: `Review ${needs.build.delivery.commit} against these criteria: ${input.criteria.join("; ")}. Set the outputs passed, feedback and findings.` }),
  },
  land: { needs: ["review"], run: ... },
}
```

- The gate is closed while the job returns `passed: false`, or a [`verdict`](#what-a-check-could-not-verify) that is not "pass", in its `outputs`, with `feedback`, and `findings` and `summary` if it has them. Anything else opens it. What `needs` the gate starts only then.
- `goto` names a job that comes before the gate through `needs`. That job runs again, then every job between it and the gate, then the gate. There is no limit on rounds. A job outside the loop always gets the outputs of the last round, also from a job in the middle of it.
- Each job gets `round` (from 1), `feedback`, `findings`, `history` (what the gates said in each earlier round), `missing` and `prepared` ([see below](#what-a-check-could-not-verify)), `previousThreadId` (its own last thread) and `escalate`. In a later round, `thread` in the job of `goto` continues its thread of the same name, or else its last one, unless it gets `continue`.
- From round 2 on, the names of threads, steps and waits get the number of the round, such as `build-2`.
- Loops that share a job go round together. A round ends when all of its jobs did, and the job they go back to gets what every closed gate said.
- Each gate stores a step per round, `_gate` and then `_gate-<round>`, with `_loop` in its outputs: `round`, `goto`, `verdict`, `passed`, `feedback`, `summary`, `findings`, `missing`, `stalled` and `escalated`.

A round stalls when it finds the same as any earlier round of that gate. Upper case, order, punctuation, commits and line numbers do not count, and `feedback` is compared only without `findings`. The first time, the next round gets `escalate: true`. If the same comes again, or right away with `on_stall: "ask"`, the wait `stall-round-<round>` asks whoever started the run, or the owner with `for: "owner"` in `on_fail`:

| Choice | What it does |
| --- | --- |
| `retry-with-guidance` | Another round, with the note added to `feedback` |
| `accept-anyway` | Opens the gate. Its outputs still say `passed: false` |
| `abort` | Fails the run |

#### A review with fixed criteria

What a review asks for is fixed before the work starts, so a later round cannot bring new demands. The bot that starts the run writes it in the input `criteria`, a list of texts. In a flow made from a plan it is the `check` of each step. The stored recipe `minimal-flow` does all of this: build, review, land, CI and release, and a check in production only of what the review could not see. Start from it with `get_recipe`.

Each review also answers a base list: what was asked works, whatever can fail says why, canceling and trying again leave everything right, what is shown is true, all screens agree, what was created and is not needed is cleaned up, and the rules of `AGENTS.md` are kept.

| Part | Rule |
| --- | --- |
| Build | Gets the same criteria as the review. Commits on top of what it delivered, and never rebases, amends or squashes it. Can decline a finding with a reason |
| Round 1 | Answers every criterion and lists everything it finds, all together. One that was left out is asked for again |
| Round 2 on | The same thread, with `continue: previousThreadId`. Looks only at what is open and what changed, and gives all answers again |
| `answer` | `pass`, `defect` or `could_not_verify`, for each criterion and for the whole review |
| A finding | `id`, `criterion`, `part`, `blocks` and `evidence` |
| `blocks` | True for a criterion that fails, a regression, lost data and security, also if they are found late. The rest stays in the outputs as `for_later` and sends nothing back |
| No finding | That the default branch moved, because [the landing brings both together](#when-the-branch-moved), and what only production can show, which is `could_not_verify` and is checked after the release |

The job works out `passed` from the answers, so a thread cannot close the gate with an opinion. It also gives `feedback` in words, because that is what the build and the page of the run show.

#### What a check could not verify

A check answers with one of three values in `verdict`. Threads of a job with `on_fail` are told so, and `passed: false` alone counts as a defect:

| `verdict` | What happens |
| --- | --- |
| `pass` | The gate opens |
| `defect` | The work goes back to `goto` |
| `could_not_verify`, with `missing` | The work stays. Only this job runs again, and what comes after it |

```js
verify: {
  needs: ["release"],
  on_fail: { goto: "build" },
  prepare: async ({ step, missing }) => step("warm", { runsOn: "ec2-small", commands: ["curl -fsS --retry 5 -o /dev/null https://anvil.bixku.dev/sign-in"] }),
  run: ({ thread }) => thread("verify", { prompt: "..." }),
},
```

- `prepare` runs before each round of the check. It is a function of what `run` gets, with `thread`, `step` and `wait`, or commands for a machine, in the step `prepare`. Its `outputs` are `prepared`, and `missing` is what the last round could not check. If it fails, the check does not start and the answer is `could_not_verify`.
- In the repository of anvil, the threads and the machines of every job have [signed-in sessions](e2e.md#in-a-thread-of-anvil) of its test people by themselves, in a run with write access. `session: "test"` in a job is still accepted, for the recipes that have it, and changes nothing.
- The next round goes on in the same thread, which checks only what was left open. If work changed in between, all of it is checked again.
- It repeats by itself the first time, and then as long as less is missing than in the round before. Otherwise the wait `missing-round-<round>` asks whoever started the run, or the owner with `for: "owner"` in `on_fail`: `check-again`, `send-back` with a note if it is a defect after all, `accept-anyway` or `abort`.
- If one thread of the job found a defect, the work goes back, whatever another could not check. A round that could not check never counts as stalled.
- The last check of a flow made from a plan is such a gate too, like its review, and both go back to [`parts`](#flows-of-plans).

Versions that were saved before this have older helpers, so save them again to get it.

### When the branch moved

The default branch can move between the approval of a commit and its landing. The step that lands then brings both together by itself and checks the result before it gets there, without a new approval and with the permissions the landing already needs:

1. The publisher merges the commit with the newest head on a branch of its own, `anvil-land/<head>-<commit>`. The default branch does not change yet.
2. A machine checks the result, without an agent: it installs the dependencies and runs those of the scripts `check`, `typecheck`, `lint` and `build` that the `package.json` at the root has.
3. The branch moves to exactly the commit that passed. GitHub only does this while nobody moved the branch again. If somebody did, it starts again from 1.

A thread with access write goes on with a conflict and with a result that does not pass. It merges the commit on its own branch, keeps what both sides meant, runs the checks and commits, and its commit starts again from 1. If a check fails for another reason, such as one that also fails on the default branch alone, it commits nothing and the run fails with what it says. A project without any of those scripts has no checks that run without an agent, so there a thread also does a merge without a conflict, and the branch moves to its commit if it did not move meanwhile.

What lands can already be on the branch: it is the same commit, the branch contains it, or somebody else landed it meanwhile. That is a landing too, and gives the commit that the branch has now.

The outputs of `pushMain` name the commit that landed. A stored version with older helpers lands the same way, but still names the commit it was given, which the branch contains. Every step that moves the default branch with `forward-branch`, `merge-into-branch` or `merge-pull-request`, whatever its name, keeps both and the branch (`landed`), as does one that lands on another branch with `push-main`, `anvil/land` or `anvil/merge`, and a wait for an event in the same job, or in one that needs it, that names either commit is stored with the one that landed and its branch.

There is no limit on rounds. Each has its number in the records of the run, next to the step that lands:

| Record | What it is |
| --- | --- |
| `<step>-combine-<round>` | The merge, or that it conflicts |
| `<step>-recheck-<round>` | The machine that checks it |
| `<step>-mergeable-<round>` | The wait until GitHub knows whether a pull request can be merged |
| `<step>-noticed-<round>` | The wait until GitHub knows what was put on the branch of a pull request |
| `<step>-required-<round>` | The wait for the checks that GitHub requires of a pull request |
| `<step>-resolve-<round>` | The thread |

No server waits for them: the run goes on when the machine, the thread or the checks end, as with any other step. `relaunch_step` starts the landing again without these records. The branches are deleted when it landed. If it did not, those with the work of a thread stay.

This is in `packages/recipes/src/land.ts`. The server runs it for what a step does, whatever its name is and whatever helpers its version was saved with, so it also works for stored versions and for a step that a bot wrote itself:

- every `forward-branch`, as in `pushMain`, `anvil/land`, `mergeQueue` and the flows of plans
- every `merge-pull-request`, as in `mergePr`. GitHub merges the pull request itself, right after anvil saw that its base is still where it was checked. If a thread had to solve it, the branch of the pull request is forwarded to the commit that was checked, and GitHub merges it there, so this also works where the base only takes pull requests. The same happens without a thread if the base requires branches to be up to date: GitHub then refuses the original commit because the base moved, so the merge that passed the checks is put on the branch of the pull request. A base without that rule gets the original commit. If GitHub requires checks of what was put there first, the run waits for them, also for those that start later, and a thread fixes what fails. A pull request that also needs a review keeps waiting until it has both. If GitHub refuses it only for something else, such as a missing review, the run fails and says so. `anvil-land/<commit>-pull` keeps what was put there, so a relaunch goes on from it without another thread. Only if anvil cannot write the branch, such as one in a fork, the base is forwarded to the commit itself, which closes the pull request as merged
- `merge-into-branch` in `anvil/merge`, and in any step if it is for the default branch

So `refused` no longer says that the branch moved or that it conflicts there, and a landing that GitHub refuses for another reason still fails the run.

`Verify` runs each version of the recipes it knows once in production, until it passes, once over MCP and, for some of them, once on the screen. See `scripts/verify-recipes.mjs` and `scripts/browse-flows.mjs`.
