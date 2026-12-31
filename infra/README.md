# anvil infrastructure

The `Anvil` CDK stack for `us-east-1`, ARM only: a private bucket, a network with no inbound ports, roles, an empty Claude token secret, the `machines` Lambda and a $40 monthly budget alert.

`npm run check`, at the root, covers it. Its build is a synth with example values; it needs no AWS credentials and deploys nothing.

## Deploy

Only the `Release` workflow deploys. See [docs/deploy.md](../docs/deploy.md), which also explains how to store the Claude token, the sweeper token and the GitHub App credentials. [bootstrap/](bootstrap/README.md) gives the workflow its access to AWS.

The Vercel project must use the team OIDC issuer. Only its production environment can use the app role.

## Bucket layout

| Prefix | Access |
| --- | --- |
| `sessions/<thread>/` | The thread storage role, for the thread in its `thread_id` session tag |
| `plans/` | The app role |
| `artifacts/<thread>/` | The thread writes, the app reads |

## Turbo cache

The bucket `anvil-turbo-cache-800407728644` holds what turbo built, for the machines of threads and CI, and deletes it after 14 days. Nothing in it is needed: without it turbo builds again.

| Prefix | Writes | Reads |
| --- | --- | --- |
| `ci/<owner>/<name>/` | CI of `main` | CI, machines |
| `threads/<owner>/<name>/` | Machines | Machines |

CI never reads what a thread wrote, because a thread could store a result that hides an error. `packages/turbo-cache` serves the Remote Cache API of turbo on localhost and signs every artifact with the secret `anvil/turbo-cache-key`, which the stack generates. One that does not match counts as missing. The signature of turbo itself is not used, because its key would have to be in the environment of the agent. The worker and `run.js` in CI keep the key and the AWS credentials to themselves.

## Machines

`machines/` is the only code that starts, stops and destroys instances, and the only role that can. Web invokes it to start, stop or delete the machine of a thread, and to open its desktop. A schedule invokes it every minute to clean up:

| Machine | Action |
| --- | --- |
| Running with nothing to do and no desktop viewer for 10 minutes | Stop |
| Running, and its worker silent for 10 minutes | Stop. Web queues the turn again, and the machine starts from its disk. The third loss since the last message fails the thread |
| Stopped with work that is not saved | Start it to save, at most 3 times with each worker release, 10 minutes apart. Then leave a notice and keep the disk until a later release saves it or the owner deletes it |
| Stopped for 4 hours with its work saved, or with no work | Destroy it and its disk |

Each minute it sends what it sees to the database (`watch_machines`), which answers with the state of each thread and whether there is work that only web can do (`private.work_is_due`): a thread that needs a machine, a flow, a webhook, an email, a change to look for in GitHub. Only then, or when it stopped something or has to save, it calls `/api/internal/tick`. Its key for the database comes from web and is kept only in memory, so a new instance of the function asks web first. The saved turn comes from `sessions/<thread>/snapshot.json`. A follow-up that arrives while its machine is being stopped stays queued, and the machine starts again from its disk once it is off. If the database does not answer it asks web, and if web does not either, idle machines still stop, but nothing is destroyed. The desktop uses a Session Manager session to port 5901 of the machine. Only `machines` can start one, only with the `AWS-StartSSHSession` document, and it returns the address and token of that session to web. The same cleanup ends the sessions it started more than 60 seconds ago that are not connected or have no viewer.

Without a stored sweeper token no machine starts, because nothing could clean it up.

### What it cost

The page of the machines adds up a month from the hours in the database and the list prices in `packages/protocol/src/machines.ts`. That is an estimate. Every day at 09:00 UTC a second schedule makes `machines` ask Cost Explorer what AWS billed this month and the one before, and web keeps the answer in `aws_bills`. It asks twice, for the whole account and for what has the tag `anvil:managed`, and AWS charges $0.01 for each question. The role can only read (`ce:GetCostAndUsage`). The client of Cost Explorer comes with the runtime of the function.

The tag is on the stack, the machines, their disks and their network interfaces, which carry the public address. AWS tells costs apart by it only once the owner activates it, in the console or in CloudShell. The second command does the same for the days before:

```sh
aws ce update-cost-allocation-tags-status --cost-allocation-tags-status TagKey=anvil:managed,Status=Active
aws ce start-cost-allocation-tag-backfill --backfill-from 2026-12-01T00:00:00Z
```

The stack `AnvilImages`, the machines that build images and the snapshots of the images do not have the tag: a builder with it would be taken for a machine of a thread. They are only in the figure of the whole account.

### No room in AWS

anvil has no limit of its own on threads or machines. When AWS answers that it has no capacity or that a quota of the account is full (the codes in `machines/room.ts`), `machines` first tries the other subnets if the answer is about one zone. If none has room, the thread stays queued with the reason, tries again every minute and starts by itself. This never counts as a failed start. Any other error does, and the third one fails the thread.

A full volume quota often appears only after EC2 accepted the machine, which then ends at once. The cleanup finds those machines every minute and treats them the same way.

### /tmp

Amazon Linux keeps `/tmp` in memory, up to half of it. The install masks that mount. The boot script also unmounts it on every start, so machines from an older image and machines that start again have `/tmp` on the disk too.

The types that `runs-on` accepts, with their prices, are in `packages/protocol/src/machines.ts`.

### Images

The stack `AnvilImages` holds one machine image for each type in `computeTypes`: Amazon Linux with the system packages, Node, git, Claude Code, Chromium and the worker already installed. EC2 Image Builder makes them with the same commands a machine runs for itself, and they contain no secrets. They also hold an npm cache with what anvil depends on (`scripts/npm-cache.sh` of the worker). `machines` starts new machines from the newest image with the tags `anvil:managed` and `anvil:runs-on`:

| Newest image | A new machine |
| --- | --- |
| Has the worker web asks for | Starts the worker at once |
| Has another worker | Replaces the worker, and keeps the system packages |
| Does not exist, or cannot be looked up | Starts from Amazon Linux and installs everything |

A release builds new images when the worker, its package list or the image definition changed. Nothing builds them on a timer. The images they replace are deleted with their snapshots.
