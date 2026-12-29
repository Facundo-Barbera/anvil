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

Threads stay queued until every variable below is set in Vercel. The `Release` workflow sets them, together with `ANVIL_AWS_GITHUB_ACTION_NAME`. Set `ANVIL_WORKER_TICKET_KEY`, a random key of at least 32 bytes, and `ANVIL_SWEEPER_TOKEN` yourself.

| Variable | Stack output or source |
| --- | --- |
| `ANVIL_AWS_APP_ROLE_ARN` | `AppRoleArn` |
| `ANVIL_AWS_CLAUDE_TOKEN_ROLE_ARN` | `ClaudeTokenRoleArn` |
| `ANVIL_AWS_CLAUDE_TOKEN_SECRET_ARN` | `ClaudeTokenSecret` |
| `ANVIL_AWS_THREAD_STORAGE_ROLE_ARN` | `ThreadStorageRoleArn` |
| `ANVIL_AWS_FILES_BUCKET` | `FilesBucket` |
| `ANVIL_AWS_MACHINES_NAME` | `MachinesName` |
| `ANVIL_WORKER_RELEASE_URL`, `ANVIL_WORKER_RELEASE_SHA256` | The `worker.tgz` of the GitHub Release, and the hash in its `.sha256` file |

Only the `machines` Lambda starts, stops and destroys machines; web and the worker ask it. There is no maximum of machines, no budget block and no time limit. A start that fails is tried 3 times and never holds back other threads. A thread that works for 4 hours leaves one notice.

`GET /api/machines` lists the machines with their time on, estimated cost and current step, the notices, and the spend of this month per day a machine was created. `POST /api/machines` takes `launch`, `stop`, `desktop` and `dismiss`. Both need the owner's passkey.

## What runs on a machine

Every machine has the worker, Git, Node.js and Claude. The rest comes from `.anvil/workflow.yml` on the default branch of the project's repository, read once, when the first machine of a thread starts. Every key is optional. Without the file, or without access to the repository, a thread is one agent step on `ec2-small`.

```yaml
runs-on: ec2-large
setup: [docker]
desktop: true
steps:
  - run: npm ci
  - run: npm run dev
    background: true
  - approval: Propose the change first
  - agent: Make the change and test it in the browser
  - run: npm run screenshots
artifacts: [screenshots/]
```

| Key | Meaning |
| --- | --- |
| `runs-on` | `ec2-small` (2 vCPU, 4 GB) or `ec2-large` (4 vCPU, 16 GB) |
| `setup` | What needs root to install. Only `docker` for now |
| `desktop` | Allows a remote screen. It stays off until the owner opens it |
| `steps` | In order: `run` a command, ask the `agent`, or wait for `approval` of a plan. A `background` command runs until the turn ends |
| `artifacts` | Files or folders kept after each turn |

A new message runs the steps again from the first one. An approval continues with the next one. A failed command fails the thread. Commands run without root, without credentials, and cannot see the Claude process.

## Plans and approval

A thread created with `ask_first` starts with a planning turn. The agent cannot use the editing tools and hands in a proposal. The thread then waits, and its machine is saved and stopped like after any other turn. Once the proposal is approved, the next turn gets the exact version that was approved. If changes are requested, the next turn is another planning turn. This also applies to a thread without `ask_first` whose latest plan is not approved.

- A bot can only see and act on the threads it created. Its token belongs to the bot, not to a project.
- Every plan needs an owner, taken from the bot or the project of its thread. A thread with neither cannot store a plan.
- A bot can never decide a plan it submitted itself, even with a delegation. The refusal is `own_plan` and is not logged as a decision.

## Webhooks and the skill

anvil tells a bot about its own threads through a Grok Bot routine. `ANVIL_WEBHOOK_HOSTS` is a comma-separated list of allowed hosts; when it is empty, nothing is sent. `ANVIL_WEBHOOK_SEALING_KEY` is 32 random bytes in base64 (`openssl rand -base64 32`). `ANVIL_SWEEPER_TOKEN` (32 characters or more) protects the call that the `machines` Lambda makes every minute.

`skill/README.md` explains how to install the skill in a bot.

## Repository access

A GitHub App gives threads access to chosen repositories. The machine only ever gets a one-hour, read-only token for one repository. When a thread has write access, a trusted Lambda (`apps/publisher`) pushes the commits the machine saved, and opens a pull request only if whoever requested the thread asked for one. It never pushes to the default branch and never overwrites history.

Write access is off by default and belongs to one bot on one project. The owner turns it on and off under "Write access" on `/bots`, with a fresh passkey check to turn it on. anvil checks it when a thread is created and again right before each push, and records every grant, revoke and push in the audit log, along with every token issued or revoked.

1. Create a private GitHub App with repository permissions Contents (read and write) and Pull requests (read and write), and no webhook.
2. Install it on the chosen repositories only.
3. After the infrastructure is deployed, store `{"appId": "...", "privateKey": "..."}` in the secret named by the `GitHubAppSecret` output, as [docs/deploy.md](docs/deploy.md) shows. Until then, threads that ask for repository access fail.
