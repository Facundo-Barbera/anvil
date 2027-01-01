# Deploy

Every deploy goes through the `Release` workflow (`.github/workflows/release.yml`). Nobody deploys from a personal machine. The workflow runs only on `main`, and starts in two ways:

- By itself, when `CI` succeeds for a push to `main`. It releases only the head of `main`: if a newer commit is already there, it deploys nothing and that commit gets its own release after its `CI`. **Every push to `main` that passes `CI` therefore reaches production.**
- By hand, with "Run workflow". `force_all` and going back work only this way.

It has two jobs. `Plan` has no secrets: it compares `main` with the last release and lists what will run. It also waits for `CI` on that commit and stops if it did not pass. `Deploy` starts right after it, **without asking for approval**, and runs only the steps in that list, in this order:

| Step | Runs when this changed | What it does |
| --- | --- | --- |
| 1. Migrations | `supabase/migrations` | `scripts/migrate.sh`, each one in a transaction of its own |
| 2. Infra | `infra`, `apps/backend`, `apps/publisher`, or a package they use | Shows the diff, deploys `Anvil` |
| 3. Worker | `apps/worker`, or a package it uses | Publishes `worker.tgz` for ARM and its SHA-256 as `worker-v<date>-<n>` |
| 4. Web | `apps/web`, any package it uses, `release.yml`, or after 2 or 3 | Sets the variables that come from AWS and the worker and `ANVIL_WEBHOOK_HOSTS`, builds, deploys |
| 5. Settings | After 4 | The backend gets the new worker, and [its settings](#the-settings-of-the-backend) if they changed |

anvil works on the same tables while 1 runs. A migration that does not get a table within half a second gives up, everything it did is undone, and it is tried again for up to 10 minutes. This keeps it out of a deadlock with a call that waits for it. Change one table per migration where you can, so that it never holds one table while it waits for another. When it needs several, take them all at the top, in the order that anvil uses (`threads`, `thread_runs`, `thread_messages`, `machines`). Otherwise it may never find a quiet moment:

```sql
lock table public.thread_runs, public.machines;
```

After a `Release` succeeds, the `Images` workflow (`.github/workflows/images.yml`) deploys `AnvilImages`, the [image](../infra/README.md#images) that new machines start from, with the image definition of the latest release and the worker that web asks for. When the worker, its package list or the image definition changed, it builds them and waits, which takes about 12 minutes; otherwise nothing changes. The release does not wait for it: until the images are ready, new machines start from the earlier ones and replace the worker, or install everything themselves. If it fails, run `Images` by hand with "Run workflow"; the next successful release also tries again.

Every part uses `packages/config`, so a change there runs 2, 3 and 4. `supabase/templates` is not deployed: copy it to the email templates of the Supabase project by hand.

Everything runs on the first release and with `force_all`. At the end, the release gets the tag `release-<date>-<n>`, which the next one compares with. A failed release gets no tag. The publisher creates this tag and the one of the worker, called with the role `Anvil-github-release` (`infra/constructs/access.ts`), which can only call it, read the outputs of the stack, and read what the notice below shows. The token of the workflow cannot: if `main` gets other workflow files while a release runs, GitHub refuses that token a tag on the released commit. That is why 3 comes after 2, which deploys the publisher.

The last step prints the notice "AWS quotas" (`scripts/quotas.sh`): the applied quota of On-Demand Standard vCPUs, the vCPUs in use, and the quota of gp3 storage. It is only information. It never stops a release, and anvil limits nothing because of it.

A failure stops the rest, and nothing is rolled back: a migration stays applied if a later step fails, so migrations must also work with the version that is still running. Fix the cause and run `Release` again. Finished steps change nothing the second time. Only one release runs at a time and only one waits: a newer one replaces the waiting one, even if that was started by hand.

## Verify

`Verify` (`.github/workflows/verify.yml`) uses anvil in production, with real threads. It starts **once a day, at 09:00 UTC, and by hand** with "Run workflow", and never after a `Release`: start it by hand after a change that needs it. It runs the scripts at the head of `main`, once production has that commit: the job `release` (`scripts/wait-release.sh`) waits for the release that deployed it, and fails if CI or that release did not pass. It blocks nothing, and only one runs at a time.

By hand it takes the names of the checks to run, separated by spaces, and starts only their machines. Without names it runs all, as the daily run does, and a name that no check has fails at once. A job that fails says at its end, and in the summary, the command for each check that failed:

```
gh workflow run verify.yml -f checks="late-message"
```

| Job | Names (`scripts/checks.mjs`) |
| --- | --- |
| `measure` | `measure` |
| `setup` | `setup` |
| `browser` | `conversation` (the thread with the machine, places and the phones), `pages` (without a machine), `access`, `flows` |
| `verify`, thread of the bot | `hot-follow-up`, `kept-file`, `full-check`, `settling` |
| `verify`, without an agent | `no-room`, `killed-worker`, `full-memory`, `machine-off` |
| `verify`, with an agent | `plan-first`, `sonnet`, `dev-server`, `messages`, `refused-account`, `late-message`, `kept-conversation` |
| `verify`, the rest | `composer`, `models`, `recipes`, `earlier-saves`, `marks` |

Checks of one thread share its machine, and each works without the others. The list of the owner is compared in every run of `verify`.

It costs machines and computing time of the website, so what can share a thread does, and so a machine: a machine costs its hours on. The machine of a test goes as soon as its turn ends and its work is saved, unless the check keeps it to write again (`KEEP_MACHINE` in `scripts/production.mjs`). A thread that is only read is made in the database, already ended. One that is only stored, shown and stopped is told that AWS has no room, so no machine starts for it. While it waits it asks the database and not the website, and then reads what it waited for the way a bot does.

### Timings and locks

`scripts/measure.mjs` runs beside the other jobs, because their machines send the heartbeats that it watches. It signs in as the [e2e user](e2e.md) with the token from AWS. Its tables are in the summary of the run and in the artifact `measure-evidence`, without ids or titles of threads.

- **Timings:** ten calls each of `/threads`, `/api/threads` and the MCP tool `status`, spread over 5 minutes, with p50, max and HTTP status. A call only counts if its answer is one for the e2e user: the threads in it are of that user in the database, and the token of the bot was used. It also shows what the same address says without a session.
- **MCP:** a session cannot call it, so the job makes a bot `measure-…` of the e2e user whose token lasts an hour, and deletes both at the end. The bot of a job that was killed is deleted by the next one.
- **Locks:** during those 5 minutes it looks 3 or 4 times a second at who waits for a lock of whom, and compares `pg_stat_statements` and `pg_stat_database` before and after. It changes no lock and no statistics.

It fails if it cannot sign in, if a call was not answered as the e2e user, if the window had no heartbeat or no review of the machines (alone, as `measure`, it starts no machine, so without a heartbeat within 2 minutes it only warns that it did not look at the locks), if a heartbeat waited for a review, if there was a deadlock, or if a heartbeat or review ran for so long that `statement_timeout` may have canceled it. The summary then starts with what is missing.

### The setup of machines

The job `setup` runs `scripts/browse-setup.mjs` as the e2e user. It starts three threads with Sonnet, one after the other, and looks at the page of each from the first second: the second one has the first as its history, and the third is canceled as soon as its machine starts, which is a failure that touches nobody else. Then it starts the dev server of the project on Fargate, if the admin has that switched on.

- **What it compares:** the steps on the page, those in `setup_steps`, and those in the MCP tool `status`, which it asks as the bot `setup-check`. That bot starts the threads, because `status` shows a bot only its own, and its token lasts for that run only. At the end of a start they have to be the same, also after a reload.
- **What it needs to see:** steps that change while the page is open, a median that says it is an estimate, and for the canceled thread the step that failed and why.
- **What it keeps:** the artifact `setup-evidence` has each change with its time in `setup.json`, and pictures at 1440 and 393 in light and dark, at the first estimate, while the machine works and at the end. The pictures show threads of the e2e user.

What it could not look at, such as Fargate while its switch is off, is a warning and not a pass. It cancels and settles its threads and stops their machines and the dev server, also after a failure.

### Real threads

All jobs act as the [e2e user](e2e.md), so no thread, plan, recipe run or recipe of a check is in the account of the owner. The job `verify` (`scripts/verify.mjs`) uses the bot `release-check` of that user, whose token lasts for that run only. It starts 8 machines, keeps each while its checks run, and then lets it go. Fable adds one when it runs, and so does each thread of a recipe with a new version.

What does not test a model names Sonnet, also in the browser checks and in the recipes that `verify` starts. Only the thread for which nobody chose a model, one step of the flow in Models and the work of the plan that is approved use Opus. To give a check its old model back, name it in the call that starts its thread.

Checks that need no machine of their own share a thread and take turns. One that fails does not keep the next ones from running, unless the thread never comes to an end: then it is canceled, and the rest fails at once. What can be seen without an agent runs as commands, with the steps of a workflow that the check writes in the database, and a file that the thread keeps says what they printed.

| Thread | What it checks |
| --- | --- |
| Of the bot | How long a new machine took, a hot follow-up, 8 GB of memory, `/tmp` on the disk, a report kept as an artifact, the full check, the end of an idle machine, a follow-up that gets the saved work on another one, settle and unsettle, the end of the machine of a settled thread, and a follow-up after that. The full check is `npm run check` in the background without the turbo cache. It fails if the check does not pass, or if the agent waits with `sleep`, meets `EBUSY` or installs dependencies again. Its summary has the pace of the turn |
| Like the composer | The live conversation, and that a "work not saved" notice selects the owner. It is the one thread of the e2e user without the mark of a test, which the check takes off. Only its address is replaced, with `threads.rehearsed_recipient`, by one of Resend that reaches nobody |
| Without an agent | In this order: **no room**, where `threads.rehearsed_aws_error` makes `machines` fail with that error of AWS, and the thread waits through four tries, says why, and starts by itself. **Killed worker**, with `machines.crash_requested = 'worker'`: the thread says why and recovers the same disk. **Full memory**: the kernel kills a command, and the worker goes on with the next step and the next turn. **Machine turned off**, with `'machine'`: its status has the last figures, the state and reason in EC2, and the log of the earlier start. Then it is deleted without starting again, which shows that its work was saved, and its notice is emailed to nobody |
| With an agent | In this order: **plan first**, created with `plan_first`, which hands in a plan with a Mermaid diagram and changes nothing. It is approved in the name of the e2e user, with Opus in low for the work, which is another model than it planned with, and then does it without asking again. **Sonnet**, which the thread asked for. **Dev server**, opened in Chromium in a later command and still there in a follow-up. The screenshot is in the artifact `recipe-evidence`. **Messages**, one while the thread is queued because its idle machine was deleted and one while it runs, both done in that same turn. Meanwhile it cannot be settled. **The dev server again**, on another machine, because it ended with the idle one. **Refused account**: a Claude account with a made-up token, which the thread names, and then it goes on with the default one. **Late message**: the turn ends before it is read, and it starts the next one. **Conversation**: the agent goes on after a command that ran out of memory, and after a killed worker it still knows what was said and does not get a message again that it had read |
| Models | `scripts/verify-models.mjs`: a thread for which nobody chose, whose next message asks for more effort, a short one with Fable, which runs again only when `models.ts`, the worker or its SDK changed since it passed, and a flow where one step names its model and the other takes that of the run. The model and effort of every call are read from `model_calls`. Fast mode on Opus is refused. Mythos is not tried, because it needs a verified account. Fast mode on Fable is not tried, because it is paid with usage credits |

Only the owner of the database can set those three columns. The account is never really filled. Machines of earlier runs whose work could not be saved must first be saved by the current worker, by themselves, and then get one more turn that has to save too.

It also counts the list of the owner before and after the run, without titles, and fails if the run changed it or made a thread, plan, recipe run or recipe in any account but that of the e2e user; checks that every thread and run of a check has the mark of a test, but the one like the composer, and no other does; and saves a [recipe](recipes.md), starts it, and edits and deletes it while it runs. Each version of the recipes it knows runs until it passes once, on a scratch branch that it deletes, with write access that it writes in the database and ends with the run. The recipes are those of the e2e user.

Meanwhile the bot has two webhook endpoints, both at `/api/github/ready` of anvil, which answers any `POST` with 200. So `WEBHOOK_HOSTS` of `release.yml` must have `anvil.bixku.dev` or be `*`; otherwise the check fails and says so. The first one alone gets the events of one run, and then every event has to reach both, with the same id. The summary lists the events with the answer of each endpoint, and the last event of each endpoint that is older than this, such as that of the owner's bot. Both endpoints are removed at the end, also after a failure.

The pictures of `visual-evidence` are in the artifact `recipe-evidence`.

### The website in a browser

The job `browser` signs in as the [e2e user](e2e.md) with `scripts/browse.mjs`. It starts 3 machines: one for a thread that takes every message of the check at every size, one for a thread that says what it can reach, and one for a flow that is canceled.

- That thread writes a long answer, takes a follow-up, a message while it works and a stop. The check fails if something covers the conversation, if "Latest message" is on text, if a message does not show at once, if a stopped thread says Failed, or if the sidebar does not say Done with the thread.
- Four sign-ins at once all have to work.
- It measures the time from a click to the content: from the sidebar to a thread, between threads, and from a thread to settings.
- It creates ten threads at the size of a phone, one after the other on one page, and measures from Send until the composer takes text, until the thread has its address and until anvil stored it. It also holds the answer to a new thread back for 5 seconds, writes and stops meanwhile, once with the page loaded again, and both have to reach the thread. These start no machine: the database knows them by the words "without a machine" (`private.mark_test_thread`), only for the e2e user.
- It uses anvil like a person with a phone, with touch, at 393x852, 375x667, 412x915 and 852x393: the menu and Back, a copy of the long answer, the details, writing with the height that a keyboard leaves, sending and stopping in the thread that has the machine, and every section of Settings. It fails if a control is smaller than 44 px, a field has text under 16 px, a word of a table is split, a column is too narrow to read, a state takes the room of a title in the menu or shares its shape with another, or something wide does not say in words that there is more.
- `scripts/browse-places.mjs` settles, undoes, searches, brings back with a message, pins, snoozes and opens the filter "Tests" at 1440x900 and 393x852, with the answer of anvil held back to see that nothing waits for it. It moves the clocks of its threads 3 days back and waits for the real job: what is old and what belongs to a merged or closed pull request has to settle, and what works, waits, failed unseen, is pinned, snoozed or fresh has to stay. It uses the menus with the accessibility tree of Chromium on, and fails if the console has a warning.
- With `scripts/browse-files.mjs` it also stores two pictures, a log and a PDF the way the composer does, in a thread made in the database, opens them in the viewer at both sizes, and fails if one opens a tab or if anvil is asked for a file. Those pictures are `viewer-*`.
- `scripts/browse-flows.mjs` uses [Flows](recipes.md#flows): it turns a recipe off and on, starts runs on the screen, follows them on a page that is never loaded again, answers them, cancels one, and reads the audit log. `one-pr` runs at 1440x900 and is sent back once before it is merged, `visual-evidence` runs at 393x852, a plan with two steps at the same time is approved as a flow, has to be reviewed before its pull request and has to link to its run, and one more `one-pr` is made to fail. They work on a scratch branch, and a version that passed is not run again. The screen is looked at every time, with the runs of earlier checks and with two answered questions shown as if they were open. What is sent there is held back. It then deletes the branches it made with `tidy`, which closes their pull requests.

`scripts/browse-tokens.mjs` issues a token over MCP with a bot that administers the project, uses it, looks at it in Settings, revokes it over MCP and sees that it stops working. It does the same with a second one that is revoked in Settings. As the administrator of anvil, it also issues one for a project it does not administer: refused until the other bot has write access there.

`scripts/browse-access.mjs` stores a made-up secret for each of the two test people in Settings, and one thread of the first runs commands whose output is read from the database:

- **The git and gh proxy:** it clones, fetches, lists a run, reads its log and reads the pull requests. Closing one, a push (`--dry-run`, which asks GitHub the same first question and can leave nothing behind) and another private repository are refused, and no GitHub token is in its variables or in a file it can read.
- **The environment:** it has the tools of `.anvil/environment.yml`, and they were installed before its machine was made, so it started from the stored image. If there is no image yet, the check waits for the one that this thread causes and starts a second thread from it.
- **Secrets:** a command has the right value, and printing it plain, in base64 and as in a URL shows `[redacted]`.
- **Two people:** neither sees the secret of the other in Settings, the thread does not have the one of `e2e-2`, and `e2e-2` cannot open the thread. `e2e-2` has no Claude account and so no machine: the output says that its commands were not checked.

It deletes both secrets also when it fails, and first those of a check that was stopped before it could.

`scripts/browse-models.mjs` chooses the model of a project in Settings, and sends a thread from the composer without choosing one: it has to take that of its project. It starts no machine.

`scripts/browse-composer.mjs` uses every shortcut, puts a text away and brings it back after the page loads again, quotes an answer and a plan, and takes messages back before and after the agent read them. That last part uses the thread that has the machine, and everything else is made in the database. Its pictures are `13-*`.

Each size goes through its steps once. Every picture is taken light and dark on that same page, because the colors change nothing that is measured. This is Chromium that behaves like a phone, not Safari, and it has no real keyboard.

The tables are in the summary of the run, and a click that took over a second says which request it waited for. The artifact `browser-evidence` has every timing and picture: the main screens at 1440x900, 1024x640 and 390x844, the phones as `phone-*`, places as `places-*` and Flows as `flows-*`. It stops the machines of its threads even when a check fails. Playwright is installed on the runner and is not a dependency of anvil.

The first release that keeps threads in the browser also measures the website it replaces, right before "4. Web", into the artifact `browser-before`. That step turns itself off after that release and never stops one.

The jobs `browser` and `measure` read the e2e token with the role `Anvil-github-e2e` (`infra/constructs/access.ts`), which can read that secret and nothing else. Every job also connects to the database, with the same secret as `Release`. The role trusts the same jobs as the deploy role: those of `main` in the environment `production`. **Whoever can run a workflow on `main` can therefore sign in as the e2e user.**

## Load

`scripts/load.mjs` uses anvil with as much at once as on its worst minute of 2027-01-01. It **never runs against production**, and refuses to: on that day it took the database down twice for everybody.

### When the database does not answer

Its server is the smallest of Supabase: 455 MB of memory, and a disk that does 250 operations per second for long. Most of the cache of Postgres is in swap, so Postgres counts a read as a hit although it came from that disk. Look there and not at locks first: `https://<project>.supabase.co/customer/v1/privileged/metrics`, with the user `service_role` and the secret key, has `node_disk_*`, `node_vmstat_pswpin` and `node_pressure_*`. They change once a minute. What brings it down is the number of processes of Postgres at the same moment (`pg_stat_database_num_backends`): with 15 or fewer it answers, and each time it had 18 or more it stood still, whatever the number of questions. So each process of the website has two connections (`packages/server/src/database/connection.ts`) and each of the backend one, and the rest wait for their turn.

A bot hears of it without anybody asking. See [infra](../infra/README.md#when-the-database-does-not-answer).

## Bot tokens

A bot that administers a project can issue a token for it over MCP, with `issue_bot_token`, and needs neither this workflow nor AWS. One that administers anvil itself can also do it for a bot that already has access to the project. See the [README](../README.md#bot-tokens). The workflow is for the token that reaches every project, or when no bot can issue one yet.

`Issue bot token` (`.github/workflows/issue-bot-token.yml`) issues a token without the Settings page or a passkey. It takes the bot's name, a secret id under `anvil/bots/` and, optionally, a repository the bot may write to. It creates the bot if needed, revokes its earlier token of this kind, not those that bots issued, and stores the new one, valid for 90 days, only in that AWS secret. **Whoever can run a workflow on `main` can therefore get a token that acts as the owner.**

## Going back

| Part | How |
| --- | --- |
| Web | In Vercel, promote the previous deployment. It keeps the values it was built with. |
| The backend | It is part of AWS. |
| Worker | Run `Release` with `worker_version`, such as `worker-v20261229-1`. |
| AWS | Run `Release` with `infra_from`, such as `release-20261229-1`. |
| Database | Write a new migration. |

With `worker_version` or `infra_from`, web is built again from the last release, not from `main`, and nothing else is deployed. They cannot be combined with `force_all`. That part stays on the earlier version until it changes again or a release uses `force_all`. Releases start by themselves, so also revert the cause on `main`, or the next change to that part deploys it again.

`CI` checks pushes to `main` and pull requests. It has no secrets and no environment.

It uses the [shared turbo cache](../infra/README.md#turbo-cache) with a role that can do nothing else: `Anvil-github-ci` for `main`, which writes, and `Anvil-github-pull-request` for pull requests of this repository, which only reads. A pull request of a fork gets neither. If signing in fails, the check runs without the cache and warns. `Release` does not use the cache: what reaches production is always built from its source.

## GitHub settings

The repository has to stay public, because machines download `worker.tgz` without signing in. Workflow logs, summaries and releases are public too. They show the AWS account id, ARNs and resource ids, but no secret values.

In Settings, Environments, create `production`:

- No required reviewers. Whoever can push to `main` or run the workflow on it can release.
- Turn off "Allow administrators to bypass configured protection rules".
- Deployment branches and tags: "Selected branches and tags", with only the branch `main`.

Add these to the environment, not to the repository:

| Secret | Source |
| --- | --- |
| `SUPABASE_DB_PASSWORD` | Supabase project, Database settings. It can only be reset, not read. |
| `VERCEL_TOKEN` | vercel.com/account/tokens, limited to the team `bixku-projects`, with an expiry date |

| Variable | Value |
| --- | --- |
| `SUPABASE_PROJECT_REF` | Supabase project, General settings: the project ID |
| `SUPABASE_POOLER_HOST` | Supabase project, Connect, Session pooler: the host. GitHub cannot reach the direct address, which is IPv6 only |
| `AWS_DEPLOY_ROLE_ARN` | Output of [infra/bootstrap](../infra/bootstrap/README.md) |
| `VERCEL_ORG_ID` | Vercel team `bixku-projects`, Settings: the Team ID |
| `VERCEL_PROJECT_ID` | Vercel project `anvil`, Settings: the Project ID |
| `vercelTeam` | `bixku-projects` |
| `vercelProject` | `anvil` |
| `alertEmail` | Address for the budget alert. AWS sends it without a confirmation |

GitHub shows variable names in capitals. Variables are visible in the logs. To keep the address for the budget alert out of them, store `alertEmail` as a secret with the same name instead.

In Settings, Actions, General, require approval for workflows from all outside contributors, and require actions to be pinned to a full-length commit SHA. In Settings, Rules, protect `main`: whoever can change it can change what a release does.

Keep the automatic deploy of Supabase's GitHub integration off, so that migrations run only from a release. `apps/web/vercel.json` does the same for Vercel.

## First release

1. Follow [infra/bootstrap](../infra/bootstrap/README.md) in CloudShell.
2. Set up the GitHub environment as above.
3. In Vercel, set the production variables that the release does not set:
   - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Do not mark these two as Sensitive: the build needs them, and `vercel pull` cannot read sensitive values.
   - `SUPABASE_SECRET_KEY`, `ANVIL_SWEEPER_TOKEN`, `ANVIL_WORKER_TICKET_KEY`, `RESEND_API_KEY` and `ANVIL_EMAIL_FROM` for the notices by email, and `ANVIL_WEBHOOK_SEALING_KEY` if webhooks are used. See the [README](../README.md).
4. In Vercel, set the Root Directory to `apps/web`.
5. In Actions, Release, choose "Run workflow" on `main`.
6. The release creates the stack and then **waits up to 30 minutes** for the AWS secrets that are missing. Store them as shown below and it goes on by itself. If the time runs out, store them and run `Release` again.

The Claude token and the sweeper token are required. The sweeper token does not depend on the stack, so it can be stored before the first release. The GitHub App key is optional: without it threads that ask for repository access fail, and once it is stored they work without another release.

Step 4 writes the stack outputs, the worker address and its hash to the Vercel project through the Vercel API. None of them are secret. They must not already exist in Vercel as Sensitive variables; if they do, delete them once. It also writes `ANVIL_WEBHOOK_HOSTS` from `WEBHOOK_HOSTS` of the workflow, which can be Sensitive already and then stays so.

## AWS secrets

Only the owner stores these, in CloudShell. Each command asks for the value without showing it, so it stays out of the command history.

The Claude token of the default account, from `claude setup-token`. The first release needs it here; later it can also be replaced in Settings, Claude accounts:

```sh
read -rsp 'Claude token: ' VALUE; echo
printf %s "$VALUE" | aws secretsmanager put-secret-value --region us-east-1 \
  --secret-id anvil/claude-token --secret-string file:///dev/stdin
unset VALUE
```

The sweeper token, at least 32 characters, with which the backend asks the website for its settings. It must equal `ANVIL_SWEEPER_TOKEN` in Vercel:

```sh
read -rsp 'Sweeper token: ' VALUE; echo
printf %s "$VALUE" | aws ssm put-parameter --region us-east-1 \
  --name /anvil/sweeper-token --type SecureString --overwrite --value file:///dev/stdin
unset VALUE
```

The GitHub App. Paste the whole private key, press Enter, then Ctrl-D:

```sh
SECRET="$(aws cloudformation describe-stacks --region us-east-1 --stack-name Anvil \
  --query "Stacks[0].Outputs[?OutputKey=='GitHubAppSecret'].OutputValue" --output text)"
read -rp 'App ID: ' APP_ID
echo 'Private key:'; stty -echo
jq -Rs --arg appId "$APP_ID" '{appId: $appId, privateKey: .}' | aws secretsmanager put-secret-value \
  --region us-east-1 --secret-id "$SECRET" --secret-string file:///dev/stdin
stty echo
```

## The settings of the backend

The backend needs some variables that the owner keeps in Vercel, and most are Sensitive there, so only the website can read them. When one changed since the last release, or the release sets other webhook hosts, and whenever it finds none, the backend asks `/api/internal/settings`. A release without a change asks nothing of the website, because Vercel counts the computing time. The website then stores those in `SHARED` (`packages/server/src/settings.ts`) as the SecureString `/anvil/backend-settings`, which costs nothing. The backend reads it at most once a minute. **After a change of a variable in Vercel, run `Release` with `force_all`.** What comes from the stack is in the environment of the function.

## Claude accounts

Each person has their own Claude accounts, and starts without one. Only the first person and the [test person](e2e.md) share an account, which is their default and whose token is `anvil/claude-token`. Everybody adds the others in Settings, without a release:

1. On a computer with Claude Code, run `claude setup-token` and sign in with the account to add. If the browser opens with another account, open the link in a private window.
2. In anvil: Settings, Claude accounts, Add account. Give it a name and paste the token, which starts with `sk-ant-oat`. It lasts one year.
3. In the same section, under Projects, choose the account of each project. A thread or a flow can use another one: on the screen, or with `claude_account` over MCP.

The account of a thread is its own, else that of its project, else the default. It is looked up at the start of each turn, and the thread keeps which one each turn used.

Each added token is a secret of its own, `anvil/claude-accounts/<id>`, that the website creates, replaces and deletes but cannot read. The database has only the name of the secret. For each turn the website gives the machine credentials for 15 minutes that read the secret of that account and no other. Only the owner replaces the token of the default account. A bot can add accounts, but nothing gives a token back.

A usage limit makes only the threads of that account wait, until the time that Claude gave. A token that Claude refuses fails the thread with the name of the account: store a new one with New token, then reply to the thread. Removing an account deletes its secret, and its projects and threads go on with the default.

## Secrets

Settings, Secrets has what commands of a person's threads get as environment variables, for every project or for one. One of a project wins over one with the same name for every project. A project belongs to one person, so two people have their own secrets for the same repository.

- **Where they are:** Parameter Store of AWS, as SecureString, at `/anvil/people/<person>/env/<name>` and `/anvil/people/<person>/projects/<project>/env/<name>`. A value has at most 8 KB, and AWS charges for one over 4 KB. `secrets` in the database has names and dates, never a value.
- **Who reads them:** the website stores and deletes them, and cannot read them. For each turn it gives the machine credentials for 15 minutes of the role in `SecretsRoleArn`, with a policy that names only the paths of that person and project. A change counts from the next turn.
- **Names:** letters, digits and `_`. Refused are `PATH`, `HOME`, `BASH_ENV` and `LD_*`, which would break the machine, and the names that Bash cannot set (`UID`, `EUID`, `PPID`, `BASHOPTS`, `SHELLOPTS`).
- **What is missing:** the page also lists the names in `secrets` of `.anvil/environment.yml`, as the latest thread of a project that read it saw them, and that nobody stored. Bots see all of these names with `list_secrets`, and can neither send nor get a value.

anvil hides the values in what it shows and keeps, and does not deliver a commit that has one: see [the worker](../apps/worker/README.md#secrets). A value under 6 characters is not hidden, and the page says so. The agent can read every secret of its thread and could send it somewhere. If that may have happened, replace it where it came from and in Settings.

## Models

`packages/protocol/src/models.ts` lists the models a person or a bot can choose, with their ids and API prices. The names `opus`, `sonnet`, `fable` and `mythos` stay when a version changes, because recipes and bots use them. Mythos is the same model as Fable, for the Claude accounts that Anthropic verified. Everybody can choose it, and Anthropic decides whether the account gets an answer.

The choice is the one of the message or thread, else of the step of a flow, else of the flow, else of the project (Settings, Claude accounts), else Opus in medium. `threads` has what the next turn uses, and `model_calls` what each call really used. The costs by model on the page Machines are estimates at API prices.

Fast mode is paid with usage credits. When the latest call of an account that asked for it was refused for want of them, the model picker shows fast mode as off and disabled for that account. After turning usage credits on in claude.ai, store a token again with New token: that starts over. A call that gets fast mode clears it too. Claude Code gives no free answer that is sure enough: without one from Anthropic it assumes that fast mode is on.

## Moving the sign-in to Cognito

Supabase signs people in until the variable `NEXT_PUBLIC_COGNITO_POOL` exists in the GitHub environment `production`. It is the only switch, and the website is built with it. It changes together with the database: while `people` still points to the users of Supabase, somebody new from GitHub cannot be stored.

1. No page may ask Supabase from the browser any more, because a session of Cognito means nothing there. `grep -rn rest/v1 apps/web/app` finds nothing then.
2. Run the workflow [Sign-in](e2e.md#the-sign-in-itself), which has to pass for the commit that will be released.
3. After the last copy of the database, `bash scripts/with-database.sh anvil node scripts/import-people.mjs` makes a user for everybody in `people` who has none yet, with the same id. It sends no email and can run again.
4. Set the variable to the output `SignInPool` of the stack, and run Release with `force_all`.

Every session ends then. Passkeys cannot be taken along, because Cognito accepts none that it did not make, so each person signs in once with a code by email or with GitHub and creates a passkey. The old one stays in their password manager until they delete it. Tokens of bots and of machines do not change.

To go back, remove the variable and run Release with `force_all`. Supabase still has its sessions and passkeys.

## Sign-in with GitHub

Anybody can sign in with their own GitHub account, without an invitation, and sees only what is theirs. It is off, and the page of sign-in has no button for it, until the GitHub App has a client secret in AWS:

1. In the settings of the App, set the callback URL `https://anvil.bixku.dev/api/github/callback`, keep "Expire user authorization tokens" on, and create a client secret.
2. Save it as the GitHub Actions secret `ANVIL_GITHUB_CLIENT_SECRET`, and run the workflow `GitHub client secret` on `main`. It adds `clientSecret` next to the key of the App and prints only the names of the keys. It needs one release with the resource policy of that secret, which lets the deploy role read and write it.

Without the workflow, store it in CloudShell:

```sh
SECRET="$(aws cloudformation describe-stacks --region us-east-1 --stack-name Anvil \
  --query "Stacks[0].Outputs[?OutputKey=='GitHubAppSecret'].OutputValue" --output text)"
read -rsp 'Client secret: ' VALUE; echo
aws secretsmanager get-secret-value --region us-east-1 --secret-id "$SECRET" --query SecretString --output text |
  V="$VALUE" jq -c '. + {clientSecret: env.V}' |
  aws secretsmanager put-secret-value --region us-east-1 --secret-id "$SECRET" --secret-string file:///dev/stdin
unset VALUE
```

The publisher and the website each look for it at most once a minute, so the button shows within about two minutes, without a release. Removing `clientSecret` from that JSON turns the sign-in off in the same way. Tokens that have to be renewed then fail until it is back.

- A person is found only by their number on GitHub, never by an email address. A new number gets a new person who owns nothing yet. After GitHub they create a passkey, as after a code by email.
- Their tokens are in the secret `anvil/people/<user id>/github`. Only the publisher reads it. The website carries them once, sealed, and machines never get them. They last 8 hours, and a lease in the database lets one request at a time renew them.
- "Add project" lists what both the person and the App reach. Somebody with access to a repository of an existing installation installs nothing.

## Access to a repository

The publisher is the only holder of the App key, and `authorize` in `apps/publisher/src/authorize.ts` is its only door to a token of a repository. It asks GitHub for the repository with the token of the person: reading needs access and writing needs `push`. It reuses an answer for one minute. The backend also asks every 15 minutes about the projects of who has a token of their own, while that person has anvil open or the project works.

A clear 404 or 403 means that the access is lost. The turns of the project that run or wait in the queue stop, and its threads, flows, plans and files are hidden from that person. Nothing is deleted, and everything shows again when the access returns. A limit or an outage of GitHub changes nothing. A repository that moved keeps its project, because anvil knows its number.

Three callers have no token of their own:

- **Who used anvil before this sign-in** reaches the accounts in `people.legacy_accounts` until their first sign-in with GitHub, which empties it.
- **The test user** reaches only `Facundo-Barbera/anvil`. [e2e.md](e2e.md#rehearse-a-loss-of-access) says how to rehearse a loss.
- **A release** may only tag `Facundo-Barbera/anvil`.

A website from before its requests named a person still works with this publisher, for the four accounts that it used. Before going back with `infra_from` to a release that had the parameter `/anvil/github-accounts`, remove the client secret: that publisher does not check people.

## Dev servers on Fargate

Every release has them, switched off. The admin turns them on in Settings, "Dev servers", without a release. Turning them off there stops every one of them. What is left goes by itself: the disks within minutes, their snapshots after 4 hours, and the containers within the hour.

## Cost alert

The stack creates one budget of $40 a month. It covers the whole AWS account, not only anvil, and it only sends email. It stops nothing.
