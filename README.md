# anvil

anvil is a lightweight, MCP-first software factory. Its core is an MCP server that agents use to create tasks, review HTML implementation plans, approve them, and collect artifacts; the web UI is a thin view over the same API.

## Run

1. `npm install`
2. Copy `apps/web/.env.example` to `apps/web/.env.local` and fill it in. `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` also work in place of the newer key names.
3. `npm run dev`

`npm run check` runs the type check, lint and build of every part, and checks unused code and size limits. Turbo skips what did not change. Passkeys are tied to `anvil.bixku.dev` and do not work on localhost with the production Supabase project.

Pushing never deploys. The `Release` workflow does, after approval. See [docs/deploy.md](docs/deploy.md). The rules for changing the code are in [AGENTS.md](AGENTS.md).

## Layout

| Folder | What it is |
| --- | --- |
| `apps/web` | The website, the MCP server and the webhooks, on Vercel |
| [`apps/worker`](apps/worker/README.md) | The program that runs Claude Code on each machine |
| `apps/publisher` | The Lambda that pushes to GitHub |
| `packages/protocol` | The messages and names those parts agree on |
| `packages/ui` | The components, on BiXKU tokens |
| `packages/config` | TypeScript and lint settings |
| [`infra`](infra/README.md) | AWS, with CDK |
| `supabase` | Database migrations |

## Machines

Threads stay queued until every variable below is set in Vercel. The `Release` workflow sets them, together with `ANVIL_AWS_DEVSERVER_TEMPLATE_ID` and `ANVIL_AWS_GITHUB_ACTION_NAME`. Set `ANVIL_WORKER_TICKET_KEY` yourself: a random key of at least 32 bytes.

| Variable | Stack output or source |
| --- | --- |
| `ANVIL_AWS_APP_ROLE_ARN` | `AppRoleArn` |
| `ANVIL_AWS_CLAUDE_TOKEN_ROLE_ARN` | `ClaudeTokenRoleArn` |
| `ANVIL_AWS_CLAUDE_TOKEN_SECRET_ARN` | `ClaudeTokenSecret` |
| `ANVIL_AWS_THREAD_STORAGE_ROLE_ARN` | `ThreadStorageRoleArn` |
| `ANVIL_AWS_FILES_BUCKET` | `FilesBucket` |
| `ANVIL_AWS_WORKER_SUBNETS` | `WorkerSubnets` |
| `ANVIL_AWS_CODE_TEMPLATE_ID` | `CodeWorkerTemplateId` |
| `ANVIL_WORKER_RELEASE_URL`, `ANVIL_WORKER_RELEASE_SHA256` | The `worker.tgz` of the GitHub Release, and the hash in its `.sha256` file |

`ANVIL_AWS_DEVSERVER_TEMPLATE_ID` is optional and comes from `DevserverWorkerTemplateId`. Without it, `devserver` threads fail.

## Plans and approval

A thread created with `ask_first` starts with a planning turn. The agent cannot use the editing tools and hands in a proposal. The thread then waits, and its machine is saved and stopped like after any other turn. Once the proposal is approved, the next turn gets the exact version that was approved. If changes are requested, the next turn is another planning turn. This also applies to a thread without `ask_first` whose latest plan is not approved.

- A bot can only see and act on the threads it created. Its token belongs to the bot, not to a project.
- Every plan needs an owner, taken from the bot or the project of its thread. A thread with neither cannot store a plan.
- A bot can never decide a plan it submitted itself, even with a delegation. The refusal is `own_plan` and is not logged as a decision.

## Webhooks and the skill

anvil tells a bot about its own threads through a Grok Bot routine. `ANVIL_WEBHOOK_HOSTS` is a comma-separated list of allowed hosts; when it is empty, nothing is sent. `ANVIL_WEBHOOK_SEALING_KEY` is 32 random bytes in base64 (`openssl rand -base64 32`). `ANVIL_SWEEPER_TOKEN` (32 characters or more) protects the retry tick.

`skill/README.md` explains how to install the skill in a bot.

## Repository access

A GitHub App gives threads access to chosen repositories. The machine only ever gets a one-hour, read-only token for one repository. When a thread has write access, a trusted Lambda (`apps/publisher`) pushes the commits the machine saved, and opens a pull request only if whoever requested the thread asked for one. It never pushes to the default branch and never overwrites history.

Write access is off by default and belongs to one bot on one project. The owner turns it on and off under "Repository write access" on `/delegations`, with a fresh passkey check to turn it on. anvil checks it when a thread is created and again right before each push, and records every grant, revoke and push in the audit log.

1. Create a private GitHub App with repository permissions Contents (read and write) and Pull requests (read and write), and no webhook.
2. Install it on the chosen repositories only.
3. After the infrastructure is deployed, store `{"appId": "...", "privateKey": "..."}` in the secret named by the `GitHubAppSecret` output, as [docs/deploy.md](docs/deploy.md) shows. Until then, threads that ask for repository access fail.
