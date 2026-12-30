# Recipes

A recipe is a versioned script that runs threads, code and waits in order. anvil runs it and stores what each part returns. It never decides what a result means: everything with an opinion, such as pull requests, queues and reviews, is in the recipes and their actions, in `packages/recipes`. A single thread needs no recipe.

| Recipe | What it does |
| --- | --- |
| `one-pr` | One thread makes the change, CI checks its pull request, and a person merges it, sends it back or leaves it open |
| `blind-build` | Two threads build the same thing, one picks, two review it blind, and the result joins a queue |
| `land` | Empties that queue: merges up to `max` commits together, waits for CI and moves the target to what passed. It starts by itself after `blind-build` |
| `visual-evidence` | Photographs a web app before and after a commit, marks what differs, and opens the pull request, after your approval if you want it |
| `ten-one-two-one` | One thread for each part, all at once. One merges, two test, one integrates |
| `tidy` | Deletes branches that anvil made and nobody needs |

A project uses a recipe after `activate_recipe`, which can also store its default inputs. `start_recipe` starts a run. `status`, `reply` and `cancel` take its `recipe_run_id`.

## The three verbs

| Verb | What it does | Returns |
| --- | --- | --- |
| `thread(name, options)` | Runs an agent, or continues a thread | `response`, `outputs`, `artifacts` |
| `step(name, code)` | Runs code once. Code is a function, or commands on a machine of their own | `outputs`, `artifacts` |
| `wait(name, options)` | Sleeps until a person answers `ask`, or an `event` happens | `outputs`, `answered_by` |

- Every result is stored before the script goes on. To continue, anvil runs the script again from its first line, and each verb that already has a result returns it. So code outside a step must not read or write anything, and names must not repeat within a job.
- If the server stops in the middle of a step, the step runs again. Its code must be safe to repeat, as every GitHub change is.
- `needs` says which jobs must finish first, and hands over their `outputs`. `concurrency` is the only limit on runs, and only a recipe can declare one.
- `outputs` of a thread are what its agent passed to `set_outputs`, plus `delivery` and `artifacts` from anvil. A thread with access write pushes its commits to `anvil/<thread id>`, which is how later threads get them.
- A job gets GitHub only for the `permissions` it declares. Every change goes through the publisher, needs the same write access as a thread of that bot, and is in the audit log. The default branch changes only if the project allows it.
- An error in a job fails the run and cancels its open threads. Their commits stay on their branches.
- A run keeps the version of its recipe. If a release changes that version, the runs still open fail and say so.

`github.checks` is the only event so far. anvil looks once a minute, and the wait goes on until every check of the commit ended and at least one passed or failed. A repository without checks therefore waits until you cancel it. Reading the checks of a private repository also needs the permission Checks (read) in the GitHub App.

## Adding one

Write it in `packages/recipes/src/recipes` and list it in `src/index.ts`. Raise `version` when a change would confuse a run that already started. `Verify` runs each version of a recipe once in production, until it passes. See `scripts/verify-recipes.mjs`.
