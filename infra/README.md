# anvil infrastructure

One CDK stack for `us-east-1`, ARM only: a private bucket, a network with no inbound ports, roles, an empty Claude token secret, the sweeper and a $40 monthly budget alert.

`npm install`, then `npm run check` runs the type check, lint and build. The build is a synth with example values; it needs no AWS credentials and deploys nothing.

## Deploy

Only the `Release` workflow deploys. See [docs/deploy.md](../docs/deploy.md), which also explains how to store the Claude token, the sweeper token and the GitHub App credentials. [bootstrap/](bootstrap/README.md) gives the workflow its access to AWS.

The Vercel project must use the team OIDC issuer. Only its production environment can use the app role. `-c artifactStorage=s3` or `supabase` selects where artifacts go; until that is decided, no role can reach `artifacts/`.

## Bucket layout

| Prefix | Access |
| --- | --- |
| `sessions/<thread>/` | The thread storage role, for the thread in its `thread_id` session tag |
| `plans/` | The app role |
| `artifacts/<thread>/` | Only with `artifactStorage=s3`: the thread writes, the app reads |

## Sweeper

It runs every 5 minutes on instances tagged `anvil:managed=true`. The launch template sets that tag and `anvil:limit-minutes`.

| Machine | Action |
| --- | --- |
| Running past its limit since its last start | Stop |
| Running, `anvil:idle-since` at least 10 minutes old | Stop |
| Stopped, saved, `anvil:idle-since` at least 4 hours old | Terminate |
| Stopped without a save | Keep, and report as `unsaved` |

`anvil:idle-since` and `anvil:saved-at` are ISO 8601 times. Values older than the last start are ignored. Clear both when a turn begins on a machine that is still running.

Then it posts what it did to `/api/internal/tick`. Without a stored sweeper token it skips that call and still stops machines.

## Adding to the stack

`AnvilStack` implements `contracts/base.ts`. Write a construct that takes an `AnvilBase` and create it in `bin/anvil.ts`. `addWorkerTemplate` creates an ARM launch template and lets the app role launch it.
