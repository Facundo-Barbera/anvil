# Deploy

Every deploy goes through the `Release` workflow (`.github/workflows/release.yml`). Nobody deploys from a personal machine. The workflow runs only on `main`, and starts in two ways:

- By itself, when `CI` succeeds for a push to `main`. It releases only the head of `main`: if a newer commit is already there, it deploys nothing and that commit gets its own release after its `CI`. **Every push to `main` that passes `CI` therefore reaches production.**
- By hand, with "Run workflow". `force_all` and going back work only this way.

It has two jobs. `Plan` has no secrets: it compares `main` with the last release and lists what will run. It also waits for `CI` on that commit and stops if it did not pass. `Deploy` starts right after it, **without asking for approval**, and runs only the steps in that list, in this order:

| Step | Runs when this changed | What it does |
| --- | --- | --- |
| 1. Migrations | `supabase/migrations` | `supabase db push`, through `scripts/migrate.sh` |
| 2. Infra | `infra`, `apps/publisher`, or a package they use | Shows the diff, deploys `Anvil` |
| 3. Worker | `apps/worker`, or a package it uses | Publishes `worker.tgz` for ARM and its SHA-256 as `worker-v<date>-<n>` |
| 4. Web | `apps/web`, any package it uses, or after 2 or 3 | Sets the variables that come from AWS and the worker, builds, deploys |

anvil works on the same tables while 1 runs. A migration that does not get a table within half a second gives up, everything it did is undone, and it is tried again for up to 10 minutes. This keeps it out of a deadlock with a call that waits for it. Change one table per migration where you can, so that it never holds one table while it waits for another. When it needs several, take them all at the top, in the order that anvil uses (`threads`, `thread_runs`, `thread_messages`, `machines`). Otherwise it may never find a quiet moment:

```sql
do $$ begin lock table public.thread_runs, public.machines; end $$;
```

Before 4, the step "Wait for the secrets stored in AWS" also deploys `AnvilImages`, the [images](../infra/README.md#images) that new machines start from. When the worker, its package list or the image definition changed, it builds them and waits, which should take 10 to 20 minutes; otherwise nothing changes. If that fails, the release shows a warning and goes on: machines keep starting from the earlier images, or install everything themselves. The next worker release builds them again, or `force_all` does.

Every part uses `packages/config`, so a change there runs 2, 3 and 4. `supabase/templates` is not deployed: copy it to the email templates of the Supabase project by hand.

Everything runs on the first release and with `force_all`. At the end, the release gets the tag `release-<date>-<n>`, which the next one compares with. A failed release gets no tag. The publisher creates this tag and the one of the worker, called with the role `Anvil-github-release` (`infra/constructs/access.ts`), which can only call it, read the outputs of the stack, and read what the notice below shows. The token of the workflow cannot: if `main` gets other workflow files while a release runs, GitHub refuses that token a tag on the released commit. That is why 3 comes after 2, which deploys the publisher.

The last step prints the notice "AWS quotas" (`scripts/quotas.sh`): the applied quota of On-Demand Standard vCPUs, the vCPUs in use, and the quota of gp3 storage. It is only information. It never stops a release, and anvil limits nothing because of it.

A failure stops the rest, and nothing is rolled back: a migration stays applied if a later step fails, so migrations must also work with the version that is still running. Fix the cause and run `Release` again. Finished steps change nothing the second time. Only one release runs at a time and only one waits: a newer one replaces the waiting one, even if that was started by hand.

## Verify

`Verify` (`.github/workflows/verify.yml`) runs real threads against production: one through the MCP server with a follow-up, and one created the way the composer does. It counts the list of the owner before and after the run, without titles, and fails if one of its own threads is in it. It also says how many threads the cleanup of the first release with settled threads moved. The bot settles a thread, brings it back, brings it back again with a message, and has to be refused while a thread works. Two more threads, each on a machine of its own, rehearse a failure: in one a command of the agent runs out of memory and the worker has to go on; in the other the worker is killed, and the thread has to report why and recover the same disk and conversation. Their evidence is in the summary of the run. The worker is killed with `machines.crash_requested = 'worker'`, which only the owner of the database can set. Another thread has its whole machine turned off with `'machine'`, and its status has to show the last figures, the state and reason in EC2, and the log of the earlier start. Its machine must then stop and stay off, which shows that its work was saved. The run also gives that thread and the one created like the composer a "work not saved" notice: the first is marked as a test and must be emailed to nobody, and the second must select the owner. Only the address of that second email is replaced, with `threads.rehearsed_recipient`, by one of Resend that reaches nobody. Machines of earlier runs whose work could not be saved must first be saved by the current worker, by themselves, and then get one more turn that has to save too. One thread of this repository checks that its new machine reports about 8 GB of memory, that `/tmp` is on the disk and that its report is kept as an artifact. Another runs the full check in the background without the turbo cache, and fails if the check does not pass in its workspace, or if its agent waits with `sleep`, meets `EBUSY` or installs dependencies again. Its summary has the time of the turn, how long it was prepared, and what its calls to the model took. One more waits for room in AWS: `threads.rehearsed_aws_error`, which also only the owner of the database can set, makes `machines` fail with that AWS error at the call that starts the machine. The account is never really filled. The thread has to wait through four tries, say why, and start by itself once the error is gone. A message that the lost turn had read must not reach the agent again. Two more threads check messages: one gets a message while it is queued and another while it runs, and has to do both in that same turn; in the other the turn ends before the message is read, and it has to start the next one. One more starts a dev server, opens it in Chromium in a later command, keeps a screenshot in the artifact `recipe-evidence`, finds the same server in a follow-up, and starts it again after the idle machine stopped. It starts by itself after every successful `Release`, also one that had nothing to deploy, and can be started by hand. After a `Release` it checks out the commit of that run (`head_sha`) and verifies it only if nothing in it is left to release compared with the last release tag; otherwise it says so in its summary and ends without starting threads. Started by hand, it verifies the head of `main` without that comparison. It logs how long new machines took from the message to the start of the work, before and after its own threads. The page of a thread shows the same median of the last 3 new machines as its estimate. It also saves a [recipe](recipes.md), starts it, and edits and deletes it while it runs. Each version of the recipes it knows runs until it passes once, on a scratch branch that it deletes, with write access that lasts for that run. The pictures of `visual-evidence` are the artifact `recipe-evidence` of the run. It blocks nothing, and only one runs at a time. While it waits it asks the database and not the website, whose computing time is limited, and then reads what it waited for the way a bot does. It uses the bot `release-check`, whose token lasts for that run only. With `register_all`, only by hand, it also registers every repository the GitHub App can see.

A second job, "Use the website in a browser", signs in as the [e2e user](e2e.md) with `scripts/browse.mjs`. It creates five threads without a project, so without a repository. It writes to one while it works, stops another, sends a follow-up, opens the details and the palette, and fails if a stopped thread says Failed, if something covers the conversation, if "Latest message" is on text, if a message does not show at once, or if the sidebar does not say Done with the thread. First it signs in four times at once, and all four have to work. It also measures the time from a click to the content: from the sidebar to a thread, between threads, and from a thread to settings. Then it creates ten threads at the size of a phone, and measures from Send until the composer takes text and until the thread has its address: every value, the median and the worst are in the summary, with how long anvil needed to store the thread. It also holds the answer to a new thread back for 5 seconds, writes and stops meanwhile, once with the page loaded again, and both have to reach the thread. Then it does the same as a person with a phone, with touch, at 393x852, 375x667, 412x915 and 852x393, light and dark, each on a thread of its own: it opens the menu inside a thread and closes it with Back, reads an answer with code and a table, opens the details, writes with the height that a keyboard leaves, sends, stops, and opens every section of Settings from the page. It fails if a control is smaller than 44 px, a field has text under 16 px, a word of a table is split, a column is too narrow to read, a state takes the room of a title in the menu or shares its shape with another, or something wide does not say in words that there is more. Between the two, `scripts/browse-places.mjs` settles, undoes, searches, brings back with a message, pins, snoozes and opens the filter "Tests" at 1440x900 and 393x852, light and dark, with the answer of anvil held back to see that nothing waits for it. It makes those threads in the database, already ended, so no machine starts for them, moves their clocks 3 days back, and waits for the real job: what is old and what belongs to a merged or closed pull request has to settle, and what works, waits, failed unseen, is pinned, snoozed or fresh has to stay. It uses the menus with the accessibility tree of Chromium on, and fails if the console has a warning. The pictures are `places-*`. With `scripts/browse-files.mjs` it also stores two pictures, a log and a PDF the way the composer does, opens them in the viewer at both sizes, and fails if one opens a tab or if anvil is asked for a file. Those pictures are `viewer-*`. At the end it settles its threads. This is Chromium that behaves like a phone, not Safari, and it has no real keyboard. At the end it uses [Flows](recipes.md#flows) with `scripts/browse-flows.mjs`: it turns a recipe off and on, starts runs on the screen, follows them on a page that is never loaded again, answers them, cancels one, and reads the audit log. `one-pr` runs at 1440x900 and is sent back once before it is merged, `visual-evidence` runs at 393x852, `ten-one-two-one` runs with three parts, and one more `one-pr` is made to fail. They work on a scratch branch, and a version that passed is not run again. The screen is looked at every time, with the runs of earlier checks and with two answered questions shown as if they were open. What is sent there is held back. It then deletes the branches it made with `tidy`, which closes their pull requests. The first job checks that every run of a check has the mark of a test, and no other run does. The tables are in the summary of the run, also with the share of the screen that is not conversation, and a click that took over a second says which request it waited for. The artifact `browser-evidence` has every timing, the main screens at 1440x900, 1024x640 and 390x844, those of the phones as `phone-*`, and those of Flows as `flows-*`, light and dark. It stops the machines of its threads even when a check fails. Like the first job, it runs only if nothing in the commit is left to release, or by hand. So a commit that only changes this check is used too. Playwright is installed on the runner and is not a dependency of anvil.

The first release that keeps threads in the browser also measures the website it replaces, right before "4. Web", into the artifact `browser-before`. That step turns itself off after that release and never stops one.

The job reads the e2e token with the role `Anvil-github-e2e` (`infra/constructs/access.ts`), which can read that secret and nothing else. The job also connects to the database with the same secret as `Release` and the first job, to move those clocks. The role trusts the same jobs as the deploy role: those of `main` in the environment `production`. **Whoever can run a workflow on `main` can therefore sign in as the e2e user.**

## Bot tokens

`Issue bot token` (`.github/workflows/issue-bot-token.yml`) issues a token without the Settings page or a passkey. It takes the bot's name, a secret id under `anvil/bots/` and, optionally, a repository the bot may write to. It creates the bot if needed, revokes its earlier token and stores the new one, valid for 90 days, only in that AWS secret. **Whoever can run a workflow on `main` can therefore get a token that acts as the owner.**

## Going back

| Part | How |
| --- | --- |
| Web | In Vercel, promote the previous deployment. It keeps the values it was built with. |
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
   - `SUPABASE_SECRET_KEY`, `ANVIL_OWNER_EMAIL`, `ANVIL_SWEEPER_TOKEN`, `ANVIL_WORKER_TICKET_KEY`, `RESEND_API_KEY` and `ANVIL_EMAIL_FROM` for the notices by email, and the webhook variables if they are used. See the [README](../README.md).
4. In Vercel, set the Root Directory to `apps/web`.
5. In Actions, Release, choose "Run workflow" on `main`.
6. The release creates the stack and then **waits up to 30 minutes** for the AWS secrets that are missing. Store them as shown below and it goes on by itself. If the time runs out, store them and run `Release` again.

The Claude token and the sweeper token are required. The sweeper token does not depend on the stack, so it can be stored before the first release. The GitHub App key is optional: without it threads that ask for repository access fail, and once it is stored they work without another release.

Step 4 writes the stack outputs, the worker address and its hash to the Vercel project through the Vercel API. None of them are secret. They must not already exist in Vercel as Sensitive variables; if they do, delete them once.

## AWS secrets

Only the owner stores these, in CloudShell. Each command asks for the value without showing it, so it stays out of the command history.

The Claude token, from `claude setup-token`:

```sh
read -rsp 'Claude token: ' VALUE; echo
printf %s "$VALUE" | aws secretsmanager put-secret-value --region us-east-1 \
  --secret-id anvil/claude-token --secret-string file:///dev/stdin
unset VALUE
```

The sweeper token, at least 32 characters. It must equal `ANVIL_SWEEPER_TOKEN` in Vercel:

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

## Cost alert

The stack creates one budget of $40 a month. It covers the whole AWS account, not only anvil, and it only sends email. It stops nothing.
