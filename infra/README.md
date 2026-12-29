# anvil infrastructure

One CDK stack for `us-east-1`, ARM only: a private bucket, a network with no inbound ports, roles, an empty Claude token secret, the sweeper and a $40 monthly budget alert.

`npm install`, then `npm run check` runs the type check, lint and build. The build is a synth with example values; it needs no AWS credentials and deploys nothing.

## Deploy

Only the owner deploys.

```sh
npx cdk deploy -c vercelTeam=<team slug> -c vercelProject=<project name> -c alertEmail=<address>
```

The Vercel project must use the team OIDC issuer. Only its production environment can use the app role. `-c artifactStorage=s3` or `supabase` selects where artifacts go; until that is decided, no role can reach `artifacts/`.

After the first deploy, store the two values that CDK never sees. Each command waits for the value on standard input:

```sh
aws secretsmanager put-secret-value --secret-id anvil/claude-token --secret-string file:///dev/stdin
aws ssm put-parameter --name /anvil/sweeper-token --type SecureString --value file:///dev/stdin
```

End the input without a newline: paste, then press Ctrl-D twice.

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
