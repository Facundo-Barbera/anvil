# Recipes

A recipe is a versioned script that runs threads, code and waits in order. anvil runs it and stores what each part returns. It never decides what a result means: everything with an opinion, such as pull requests, queues and reviews, is in the recipes and their actions, in `packages/recipes`. A single thread needs no recipe.

| Recipe | What it does |
| --- | --- |
| `one-pr` | One thread makes the change, CI checks its pull request, and whoever started it merges it, sends it back or leaves it open |
| `blind-build` | Two threads build the same thing, one picks, two review it blind, and the result joins a queue |
| `land` | Empties that queue: merges up to `max` commits together, waits for CI and moves the target to what passed. It starts by itself after `blind-build` |
| `visual-evidence` | Photographs a web app before and after a commit, marks what differs, and opens the pull request, after your approval if you want it |
| `ten-one-two-one` | One thread for each part, all at once. One merges, two test, one integrates |
| `tidy` | Deletes branches that anvil made and nobody needs |

## Flows

On screen a recipe is called a flow, so nobody confuses it with a GitHub workflow. In MCP, code and docs it stays recipe. `/flows` has three parts, and `/flows/<run id>` shows one run:

- **Needs you**: the open waits that are for the person, with what is needed to decide each one, and a button for each choice. Those are the waits for the owner and the ones of runs that the person started. The number in the sidebar counts the same. It is the same answer as `reply`, and the audit log says who gave it.
- **Runs**: the runs of the person and of all their bots. An open one shows its steps in order, and those that ran at the same time together. Which steps are still to come is only known from `steps` of the recipe. A run that asks its bot something says so, such as "Waiting for Vulcano", and its page has the question. The person can answer it there too.
- **Start**: turns a recipe on for a project and starts it, with a form made from its `input`.

A run belongs to a person (`recipe_runs.owner_id`), like every thread. `client_id` says which bot started it, and null means the person did. The browser names the runs it starts, so a run shows before anvil stored it and a start that arrives twice counts once. A run that a person started writes with the rights of that person, as a thread from the composer does. Runs of checks have `is_test`: they send no email, and only the user of the checks has them in the list.

## Over MCP

A project uses a recipe after `activate_recipe`, which can also store its default inputs. `start_recipe` starts a run. `status`, `reply` and `cancel` take its `recipe_run_id`.

## The three verbs

| Verb | What it does | Returns |
| --- | --- | --- |
| `thread(name, options)` | Runs an agent, or continues a thread | `response`, `outputs`, `artifacts` |
| `step(name, code)` | Runs code once. Code is a function, or commands on a machine of their own | `outputs`, `artifacts` |
| `wait(name, options)` | Sleeps until someone answers `ask`, or an `event` happens | `outputs`, `answered_by` |

- Every result is stored before the script goes on. To continue, anvil runs the script again from its first line, and each verb that already has a result returns it. So code outside a step must not read or write anything, and names must not repeat within a job.
- Whoever started the run answers its `ask`: the bot, or the person if a person did. With `for: "owner"` it is for the owner, and `reply` refuses the answer of a bot with `owner_decides`. Use it only for a decision that is the owner's by design. `waits` in `status` and in the webhook have `for`, "owner" or "bot".
- If the server stops in the middle of a step, the step runs again. Its code must be safe to repeat, as every GitHub change is.
- `needs` says which jobs must finish first, and hands over their `outputs`. `concurrency` is the only limit on runs, and only a recipe can declare one.
- `outputs` of a thread are what its agent passed to `set_outputs`, plus `delivery` and `artifacts` from anvil. A thread with access write pushes its commits to `anvil/<thread id>`, which is how later threads get them.
- A job gets GitHub only for the `permissions` it declares. Every change goes through the publisher, needs the same write access as a thread of that bot, and is in the audit log. The default branch changes only if the project allows it.
- An error in a job fails the run and cancels its open threads. Their commits stay on their branches.
- A run keeps the version of its recipe. If a release changes that version, the runs still open fail and say so.

`github.checks` is the only event so far. anvil looks once a minute, and the wait goes on until every check of the commit ended and at least one passed or failed. A repository without checks therefore waits until you cancel it. Reading the checks of a private repository also needs the permission Checks (read) in the GitHub App.

## Adding one

Write it in `packages/recipes/src/recipes` and list it in `src/index.ts`. These parts are what a person reads in Flows:

| Part | What it says |
| --- | --- |
| `title`, `description` | Its name, and one sentence about what it does |
| `asked` | What a run was asked, made from its inputs. Its first line names the run |
| `steps` | The steps in order with their labels, as `job/name` without the number of a round. Names in one entry run at the same time. `sometimes` marks steps that a run may not need |
| `.meta({ title })` of an input | Its label in the form. An input without a title is not in the form and keeps its default |
| `for` of a wait | "owner" if only the owner may answer. Without it, whoever started the run does |
| `note_for` of a wait | The choices that need a note |

Raise `version` when a change would confuse a run that already started. `Verify` runs each version of a recipe once in production, until it passes, once over MCP and, for some of them, once on the screen. See `scripts/verify-recipes.mjs` and `scripts/browse-flows.mjs`.
