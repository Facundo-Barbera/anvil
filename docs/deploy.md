# Deploy

Every deploy goes through the `Release` workflow (`.github/workflows/release.yml`). Nobody deploys from a personal machine, and pushing never deploys. The workflow starts only by hand, only on `main`.

It has two jobs. `Plan` has no secrets: it compares `main` with the last release and lists what will run. `Deploy` waits for **one approval**, and then runs only the steps in that list, in this order:

| Step | Runs when this changed | What it does |
| --- | --- | --- |
| 1. Migrations | `supabase/migrations` | `supabase db push` |
| 2. Worker | `apps/worker`, `packages/protocol` | Publishes `worker.tgz` for ARM and its SHA-256 as `worker-v<date>-<n>` |
| 3. Infra | `infra`, `apps/publisher`, `packages/protocol` | Shows the diff, deploys `Anvil` |
| 4. Web | `apps/web`, any package it uses, or after 2 or 3 | Sets the variables that come from AWS and the worker, builds, deploys |

Everything runs on the first release and with `force_all`. At the end, the release gets the tag `release-<date>-<n>`, which the next one compares with. A failed release gets no tag.

A failure stops the rest, and nothing is rolled back: a migration stays applied if a later step fails, so migrations must also work with the version that is still running. Fix the cause and choose "Re-run failed jobs", which asks for approval again. Finished steps change nothing the second time. Only one release runs at a time.

## Going back

| Part | How |
| --- | --- |
| Web | In Vercel, promote the previous deployment. It keeps the values it was built with. |
| Worker | Run `Release` with `worker_version`, such as `worker-v20261229-1`. |
| AWS | Run `Release` with `infra_from`, such as `release-20261229-1`. |
| Database | Write a new migration. |

With `worker_version` or `infra_from`, web is built again from the last release, not from `main`, and nothing else is deployed. That part stays on the earlier version until it changes again or a release uses `force_all`.

`CI` checks pushes to `main` and pull requests. It has no secrets and no environment.

## GitHub settings

The repository has to stay public. On the Free, Pro and Team plans, GitHub offers required reviewers only for public repositories, and machines download `worker.tgz` without signing in. Workflow logs, summaries and releases are public too. They show the AWS account id, ARNs and resource ids, but no secret values.

In Settings, Environments, create `production`:

- Required reviewers: Facundo. Leave "Prevent self-review" off, or nobody can approve.
- Turn off "Allow administrators to bypass configured protection rules".
- Deployment branches and tags: "Selected branches and tags", with only the branch `main`.

Add these to the environment, not to the repository:

| Secret | Source |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` | supabase.com/dashboard/account/tokens |
| `SUPABASE_DB_PASSWORD` | Supabase project, Database settings. It can only be reset, not read. |
| `VERCEL_TOKEN` | vercel.com/account/tokens, limited to the team `bixku-projects`, with an expiry date |

| Variable | Value |
| --- | --- |
| `SUPABASE_PROJECT_REF` | Supabase project, General settings: the project ID |
| `AWS_DEPLOY_ROLE_ARN` | Output of [infra/bootstrap](../infra/bootstrap/README.md) |
| `VERCEL_ORG_ID` | Vercel team `bixku-projects`, Settings: the Team ID |
| `VERCEL_PROJECT_ID` | Vercel project `anvil`, Settings: the Project ID |
| `vercelTeam` | `bixku-projects` |
| `vercelProject` | `anvil` |
| `alertEmail` | Address for the budget alert |
| `artifactStorage` | Optional: `s3` or `supabase`. Empty means undecided. |

GitHub shows variable names in capitals. Variables are visible in the logs. To keep the address for the budget alert out of them, store `alertEmail` as a secret with the same name instead.

In Settings, Actions, General, require approval for workflows from all outside contributors, and require actions to be pinned to a full-length commit SHA. In Settings, Rules, protect `main`: whoever can change it can change what a release does.

Keep the automatic deploy of Supabase's GitHub integration off, so that migrations run only from a release. `apps/web/vercel.json` does the same for Vercel.

## First release

1. Follow [infra/bootstrap](../infra/bootstrap/README.md) in CloudShell.
2. Set up the GitHub environment as above.
3. In Vercel, set the production variables that the release does not set:
   - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Do not mark these two as Sensitive: the build needs them, and `vercel pull` cannot read sensitive values.
   - `SUPABASE_SECRET_KEY`, `ANVIL_OWNER_EMAIL`, `ANVIL_SWEEPER_TOKEN`, `ANVIL_WORKER_TICKET_KEY`, and the webhook variables if they are used. See the [README](../README.md).
4. In Vercel, set the Root Directory to `apps/web`.
5. In Actions, Release, choose "Run workflow" on `main`, read the list and approve.
6. The release creates the stack and then **stops before web**, because the AWS secrets are empty. Store them as shown below and choose "Re-run failed jobs".

The Claude token and the sweeper token are required. Without the GitHub App key the release continues with a warning, and threads that ask for repository access fail. Once it is stored, run `Release` with `force_all` to turn that access on.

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
