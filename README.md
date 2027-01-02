# anvil

anvil is a lightweight, MCP-first software factory. Its core is an MCP server that agents use to create tasks, review HTML implementation plans, approve them, and collect artifacts; the web UI is a thin view over the same API.

## Run

1. `npm install`
2. Copy `apps/web/.env.example` to `apps/web/.env.local` and fill it in.
3. `npm run dev`

`npm run check` runs the type check, lint and build of every part, also of `scripts/`, checks package boundaries and unused code, and prints the size of every part. Sizes are information: they never fail the check. All of it runs in Turbo, which skips what did not change. Passkeys are tied to `anvil.bixku.dev` and do not work on localhost.

Only the `Release` workflow deploys. It starts when `CI` succeeds on `main`, or by hand. See [docs/deploy.md](docs/deploy.md). The rules for changing the code are in [AGENTS.md](AGENTS.md).

## Layout

| Folder | What it is |
| --- | --- |
| `apps/web` | The website, a container on AWS |
| `apps/backend` | The two Lambdas for the MCP server, the API of machines and the GitHub proxy, and for the flows and the webhooks |
| [`apps/worker`](apps/worker/README.md) | The program that runs Claude Code on each machine |
| `apps/publisher` | The Lambda that pushes to GitHub |
| `packages/protocol` | The messages and names those parts agree on |
| `packages/server` | What the website and the backend share: threads, plans, flows, MCP tools and what asks the database, GitHub and AWS |
| `packages/recipes` | The engine that runs recipes, and the helpers their scripts import. The recipes are data in the database. See [docs/recipes.md](docs/recipes.md) |
| `packages/git` | How the worker and the publisher run Git |
| `packages/turbo-cache` | The shared cache of turbo, for the worker and CI |
| `packages/ui` | The components, on BiXKU tokens |
| `packages/config` | TypeScript and lint settings |
| [`infra`](infra/README.md) | AWS, with CDK |
| `database` | The migrations, and an empty database with all of them for checks |

## Flows

`/flows` starts, follows and answers [recipe](docs/recipes.md) runs on the screen: what needs an answer, every run with its steps, and a form for each recipe. Bots do the same over MCP.

## Mockups

`/mockups` shows what threads and bots drew for any project, with every version and the proposals for the same question side by side. They save them over MCP. See [packages/server/src/mockups](packages/server/src/mockups/README.md).

## As an app, with notifications

anvil installs as an app in Chromium, in a window of its own. [docs/omarchy-app.md](docs/omarchy-app.md) has the steps for Omarchy, with a key for Hyprland, and what to check there.

Settings turns on notifications for one browser. They are off until then. One of its open windows asks `/api/news` every 30 seconds, also in the background, and tells once when a thread or a flow finishes, fails or needs you, unless the window you are in shows it (`app/(app)/news.ts`). The service worker (`public/sw.js`) shows them and opens the thread, flow or plan. It keeps only files whose name changes with their content. Signing out clears everything that the browser kept of anvil, except the cookies with the theme and the sidebar.

## Threads in the browser

The sidebar groups threads by project. The newest ones come first, opening one does not move it, and a project shows its first 8 until you ask for the rest. Threads that wait for you are above all projects, and pinned ones come next. Under the name of a project, a line says how many threads work, how many finished or failed that you did not open yet, and when the last one did. The name of a thread is a short part of its first message (`lib/threads/title.ts`); the whole message is in the conversation. A thread you stopped says "Stopped", not "Failed". Which groups and details are open, and what you wrote and did not send, is kept in that browser only.

The list has what matters now, and nothing is ever deleted (`app/(app)/thread-list.tsx`):

- **Settled** is folded at the end. You settle a thread that ended from its page or its "..." menu, and bots do it with `settle`. A job of the database settles the others every minute (`settle_by_rules`), also with the website closed: when the change of a thread is in the default branch or its pull request was merged or closed, or after 2 days without activity. Settings changes the days, or turns that off. A change that was in the default branch when its turn ended waits until you read the result. A thread that works, waits, is pinned, or failed without you seeing it stays.
- A message brings a settled thread back, and so does "Bring back". Search finds every thread.
- **Pinned** threads stay on top. A **snoozed** thread goes on working and comes back at its time, or earlier when it needs an answer, fails or gets a message.
- Threads that the checks of anvil make in your account (`threads.is_rehearsal`) are only in the filter "Tests", and Plans leaves out what they planned. Threads of a recipe run belong to that run, and only search shows them.

Every one of these shows at once and has an Undo for 10 seconds. `public.place` in the database says where a thread belongs, and the website, the job and `Verify` all ask it.

Ctrl+K, or Cmd+K on a Mac, opens a list that jumps to any thread, project or page. `N` begins a thread, `/` goes to the composer and `?` shows every shortcut, which that list has too, for phones. Single letters do nothing while you write (`app/(app)/shortcuts.tsx`).

Around the composer:

- **Put away.** Ctrl+S puts the text away and empties the composer. In an empty one it brings the text back. Each thread has its own, and several wait in a pile.
- **Sent before.** Up in an empty composer brings back what you sent in that thread, and Down goes forward again. This and what you put away stay in that browser (`app/(app)/drafts.ts`).
- **Not read yet.** Messages that the agent did not read are above the composer, with Edit and Remove. The agent can read one while you press, and only its worker knows, so anvil says "Removing" until it is sure, and then that it is gone or that Claude had already read it. If nothing else was asked, the turn does not begin and the thread is again what it was. There is no "Send now": the agent gets every message at its next step.
- **Quote.** Select text of an answer or a plan and press Quote. It goes to the composer as a quotation, or into the comment of the review while a plan waits for approval, because its thread takes messages only from its bot then.

Changing screens does not wait for the server. The browser keeps the list of threads and the threads it opened, and loads another one as soon as the pointer or the focus reaches its link (`app/(app)/thread-store.tsx`). A click draws the thread from there at once and the address follows; a thread it does not have yet shows its title until it arrives. Links to other pages are prefetched whole at the same moment and kept for 5 minutes. What is shown is brought up to date in the background: a page that somebody looks at asks `/api/look` every 5 seconds, and every second while an agent writes, which is one small question to the database (`lib/look.ts`) and renews the session when it is due. The answer has a mark for each thing on the page, and only what has another mark is loaded again. A hidden page asks nothing of this, and catches up when it is looked at (`app/(app)/look.ts`). Sending, stopping and canceling show their result at once, and go back with an error if anvil refuses.

The browser names a new thread, so its address and its composer are there from the moment it is sent. What is written or stopped before anvil has the thread waits in the browser and follows in order. It stays there until anvil confirms it, also when the page closes, and nothing that is sent twice happens twice (`app/(app)/ask.ts`). Files are the exception: they are safe once they are uploaded.

In a conversation, tool calls in a row are one line that opens, and each one reads as text: the command and its output, the lines of an edit, the file that was read. "Details" is closed until you open it, and stays the way you left it. Settings, at `/settings`, has the account, the theme, Claude accounts, OpenCode accounts, [secrets](docs/deploy.md#secrets), bots, write access, approvals and the audit log. The old `/bots` links redirect there.

## Machines

Threads stay queued until every variable below is set. In production the stack and the `Release` workflow set them, together with `ANVIL_AWS_GITHUB_ACTION_NAME`. Put `ANVIL_WORKER_TICKET_KEY`, a random key of at least 32 bytes, in [the settings](docs/deploy.md#the-settings) yourself.

| Variable | Stack output or source |
| --- | --- |
| `ANVIL_AWS_BACKEND_URL` | `BackendUrl` |
| `ANVIL_AWS_CLAUDE_TOKEN_ROLE_ARN` | `ClaudeTokenRoleArn` |
| `ANVIL_AWS_CLAUDE_TOKEN_SECRET_ARN` | `ClaudeTokenSecret` |
| `ANVIL_AWS_SECRETS_ROLE_ARN` | `SecretsRoleArn` |
| `ANVIL_AWS_THREAD_STORAGE_ROLE_ARN` | `ThreadStorageRoleArn` |
| `ANVIL_AWS_FILES_BUCKET` | `FilesBucket` |
| `ANVIL_AWS_MACHINES_NAME` | `MachinesName` |
| `ANVIL_WORKER_RELEASE_URL`, `ANVIL_WORKER_RELEASE_SHA256` | The `worker.tgz` of the GitHub Release, and the hash in its `.sha256` file |

Only the `machines` Lambda starts, stops and destroys machines; web and the worker ask it. There is no maximum of machines, no budget block and no time limit; the only ceiling is the EC2 vCPU quota of the AWS account. A start that fails is tried 3 times and never holds back other threads. A thread that works for 4 hours leaves one notice, and so does a machine whose work could not be saved.

Notices only inform. They disappear by themselves when the thread moves on or its machine is gone, and go once by email, through Resend, to the address that the owner of the thread wrote in Settings, or to nobody without one. Set `RESEND_API_KEY` and `ANVIL_EMAIL_FROM`, a sender on a domain verified in Resend, such as `anvil <anvil@example.com>`. Without them the notices only show in anvil. Threads made by tests are marked with `threads.is_test` and are never emailed. The mark comes from who made the thread, the bot of Verify or a [test person](docs/e2e.md), and never from its title. `notices.recipient` says whom each notice was for.

`/machines` asks `/api/machines/report` every 15 seconds for the machines with their time on, estimated cost and current step, the notices, and the estimated cost of the machines created this month. `POST /api/machines` takes `stop`, `delete`, `desktop` and `watch`. Both show and change only the machines of whoever is signed in.

`delete` destroys a machine and its disk, only when it is stopped and its saves failed 3 times (`can_delete`). The request is written to the audit log first.

`/machines/<id>/desktop` shows the screen of a machine whose project declares `desktop: true`. Opening it turns the screen on, and it stays on until the owner closes it. The browser connects through AWS Session Manager with a token that `machines` creates for that one connection, so no port is open. AWS decides how long the token lives; `machines` ends its session if nobody is using it 60 seconds after it was created.

While the page is connected it sends `watch` every 20 seconds, and the machine does not count as idle. Taking control stores a 90-second lease that the same signal renews. The worker interrupts the agent while the lease lasts, and resumes the same session when control is given back, the page closes or the lease runs out. Commands of the workflow keep running.

## What runs on a machine

Every machine has the worker, Git, Node.js and Claude. A project can declare what a thread runs in `.anvil/workflow.yml`, see [docs/workflow.md](docs/workflow.md), and what its machine has installed in `.anvil/environment.yml`, see [docs/environment.md](docs/environment.md).

## Plans and approval

Threads start and finish on their own. A thread waits for a decision only if it was created with `plan_first`, or at an `approval` step that its project declares in `.anvil/workflow.yml`. There the agent cannot use the editing tools and hands in a proposal. The thread then waits, and its machine is saved and stopped like after any other turn. Once the proposal is approved, the next turn gets the exact version that was approved. If changes are requested, the next turn is another planning turn.

- A bot can only see and act on the threads it created, and read and edit every plan of the projects it reaches, whoever wrote it. The token that the owner issues for it reaches every project.
- A plan belongs to the owner of its thread.
- Everybody in the table `people` can sign in, and sees only what they own: threads, projects, bots, plans, mockups, flows, Claude accounts, costs and the audit log. Names are unique for each person, not in anvil. A person without a Claude account cannot run a thread of Claude until they add one. OpenCode has free models that need no account.
- Only the rule about pushing straight to the main branch is shared. It belongs to the repository (`repository_rules`), so a change applies to everybody who works on it, and is in the audit log of each of them.
- An approved plan can also run as a flow, with a thread for each step. See [docs/recipes.md](docs/recipes.md#flows-of-plans).
- The bot that launched a thread decides its plan as the owner does in Plans, without a delegation: `request_changes`, `approve`, `approve` with `as_flow`, and `reply` while the plan waits, which sends the thread back to planning. The owner can do all of it too, and the first decision counts. A flow it starts is a run of that bot, so its write access to the project counts.
- The page of a plan and the MCP tool `plan` say who wrote and who decided each version, a bot or the owner, and the audit log keeps it. A delegation, under "Approving for you" in Settings, is not needed for this. If there is one, it is recorded with the decision.
- A plan can also be written by hand, without a thread that writes it: in Plans, or by a bot with `create_plan`, which then decides it like the plan of a thread it launched. Every edit, in Plans or with `update_plan`, is a new version that waits for a decision, also when the work already began. Editing a plan does not let a bot decide it.

## Bot tokens

The owner issues the token of a bot in Settings, "Bots and tokens". It reaches every project, and each bot has one. A bot is stored with a handle, such as `release-check`: lower case, with hyphens for spaces. The screens show a name made from it, such as "Release check".

A bot can also issue tokens, with the MCP tools `issue_bot_token`, `list_bot_tokens` and `revoke_bot_token`. Such a token has a name and a list of projects, and lasts 90 days too. A bot can have several.

- There are two ways to issue one, and any other call gets `not_project_admin`:
  - The caller administers every project of the token: the owner turned on its write access there.
  - The caller administers the project of anvil itself, `Facundo-Barbera/anvil`. It can then issue a token for any bot that exists, in projects where the write access of that bot is already on, or that one of its working tokens already reaches. This never turns on write access: `write_access` true is refused unless the bot already has it in every project.
- A caller whose own token has a list of projects administers only those, and issues tokens only for those.
- `list_bot_tokens` and `revoke_bot_token` cover the tokens whose projects the caller all administers and, for who administers anvil, those issued the second way. The list says who issued each one, as Settings does.
- The answer of `issue_bot_token` is the only place that ever has the token. The database keeps its SHA-256 and its last 4 characters, and the audit log says who issued it, for which bot and projects.
- The token sees only the threads, runs and recipes of its projects. It cannot do what reaches further, such as registering projects or changing Claude accounts: that is `out_of_scope`. It decides the plans of the threads that its bot launched there.
- Every webhook endpoint of a bot gets all its events. So a token with a list of projects uses the webhook tools only while its bot has no other active token that reaches further, such as the one the owner issued in Settings, which `list_bot_tokens` does not show. Otherwise it is `out_of_scope`, and the message names that token.
- The first way, `write_access` also turns on the write access of the bot in those projects, until that of the caller ends. It belongs to the bot, so revoking the token does not turn it off. A bot with write access administers the project, so it can issue tokens too.
- Turning off the write access of a bot does not revoke the tokens it issued. Settings lists them under "Tokens issued by bots", where the owner can revoke each one.

## Webhooks and the skill

anvil tells a bot about its own threads with a webhook, such as a Grok Bot routine. `ANVIL_WEBHOOK_HOSTS` is a comma-separated list of allowed hosts, or `*` for any public https host; when it is empty, nothing is sent and no endpoint can be registered. Its value in production is `WEBHOOK_HOSTS` in `.github/workflows/release.yml`, and each release writes it to [the settings](docs/deploy.md#the-settings). Hosts with an internal address are always refused, when registering and when sending, and redirects are not followed. A bot registers its own endpoints, as many as it wants, with the MCP tools `register_webhook`, `rotate_webhook_secret`, `list_webhooks` and `remove_webhook`, and the owner sees and removes each one under "Webhooks" in Settings, "Bots and tokens". Each event has one row in `webhook_outbox` for every endpoint of its bot, with the same id and body, so each endpoint has its own tries and failures. The Authorization header and the signing secret of each endpoint are stored encrypted. `ANVIL_WEBHOOK_SEALING_KEY` is 32 random bytes in base64 (`openssl rand -base64 32`).

Every body has a top-level `wake`. It is true for `input.needed`, `plan.ready`, `recipe.failed` and `thread.failed`, and for `recipe.finished` and `thread.finished` when the run or thread has `follow` true, which the bodies show as `recipe_run.follow` and `thread.follow`. It is also true for `thread.finished` with `thread.result` "not_achieved", unless the thread is a step of a run. It is also true for `thread.stalled`, `thread.recovered`, `recipe.stalled` and `recipe.recovered`. It is false for everything else. It only says whether the bot has to wake up: every event is sent either way. See [docs/recipes.md](docs/recipes.md#who-hears-the-end-of-a-run).

When the database of anvil fails or is slow, the endpoint with the name `delta` of the admin also gets `anvil.unwell`, and `anvil.recovered` when it is over, with `incident` in place of `thread`. See [infra](infra/README.md#when-the-database-does-not-answer).

A thread or flow that makes no progress for 30 minutes sends `thread.stalled` or `recipe.stalled`, and one `thread.recovered` or `recipe.recovered` when it moves again or ends. They go to every endpoint of its bot, and to the endpoint `delta` of the admin for everything that the admin started. `stall` has `last_progress_at`, `minutes`, the `last_actions` of a turn, and the `flow` and step of a thread that has them. The website shows "No progress" on it in the meantime. It is a notice: nothing is stopped, paused or limited. Who notices it:

- A turn that runs: its [worker](apps/worker/README.md#threads-that-stand-still), which sees what the agent does.
- A queued thread, and a flow that asks nothing and has no thread that goes on: the database, in the call of each minute (`private.mark_stalls`). A thread or flow that waits for an answer does not stand still.

`threads.follow` is true for what a bot starts or writes as a plan, unless it sends `follow` false in `create_thread`, `approve` or `reply`. It is false for the steps of a run and for a plan that was handed to a flow, whose run reports the end. A thread that ends without doing what it was asked says so with the output `not_achieved`, and `result` in `status` and in the webhook is then "not_achieved", as it is when its commits could not be pushed.

`skill/README.md` explains how to install the skill in a bot.

## Repository access

A GitHub App gives threads access to chosen repositories. "Add project" in the composer lists what both the person and the App reach and registers one; the MCP tools `list_available_repos` and `register_project` do the same, and `list_projects` lists the projects. Threads the owner starts on a project can write: their commits go to the branch `anvil/<thread id>`. The machine never gets a token of GitHub: its git and gh read the one repository of the thread through [a proxy](apps/worker/README.md#git-and-gh). When a thread has write access, a trusted Lambda (`apps/publisher`) pushes the commits the machine saved, and opens a pull request only if whoever requested the thread asked for one. It pushes to the default branch only in projects where the owner allows it under "Projects and write access" in Settings, on top of its latest commit; if that conflicts, the commits go to `anvil/<thread id>` instead. It never overwrites history.

Write access is off by default and belongs to one bot on one project. The owner turns it on and off under "Projects and write access" in Settings, with a fresh passkey check to turn it on. anvil checks it when a thread is created and again right before each push, and records every grant, revoke and push in the audit log, along with every token issued or revoked.

1. Create a GitHub App with repository permissions Contents (read and write), Pull requests (read and write), Workflows (read and write), Actions (read) and Checks (read), and no webhook. With Workflows, delivered commits can change `.github/workflows`; every installation has to accept it, or GitHub refuses the token `apps/publisher` asks for and nothing is delivered.
2. Install it on the chosen repositories only. It can be public: each person reaches only the repositories that [GitHub gives them](docs/deploy.md#access-to-a-repository).
3. After the infrastructure is deployed, store `{"appId": "...", "privateKey": "..."}` in the secret named by the `GitHubAppSecret` output, as [docs/deploy.md](docs/deploy.md) shows. Until then, threads that ask for repository access fail. Afterwards it works without another release.

## Credits

The sidebar, the settings, the conversation view, Flows, and the shortcuts, put away texts, queued messages and quotes of the composer are inspired by [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc., published under the [MIT License](https://github.com/pingdotgg/t3code/blob/main/LICENSE). anvil reimplements the experience in its own design and includes no code or brand assets from T3 Code. anvil is not affiliated with or endorsed by T3 Tools Inc.
