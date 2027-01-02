# Signing in as a bot

A bot can use https://anvil.bixku.dev in a real browser as `e2e@anvil.bixku.dev`, without a passkey. It is a user of its own, with the same list, counters and filters as the owner: it sees only its own threads, plans, machines and bots, and never those of another person. Its threads are marked as tests, so no notice about them is emailed. They are real: they start machines, cost money and push branches to `Facundo-Barbera/anvil`, the only repository it can use.

There is a second test person, `e2e-2@anvil.bixku.dev`, to check that nobody sees what is of somebody else: open an address with an id of the first one as the second, and it has to say that there is no such thing. It has no Claude account, so its threads stop before a machine starts. Sign in as it with `?person=2`. Both only exist in the table `people` because a migration put them there.

## Get a session

`POST /api/e2e/session` with the token as a bearer. The token is the secret `anvil/e2e-token` in AWS Secrets Manager. The answer sets the normal session cookies, which work for 24 hours. `?person=2` signs in the second person with the same token. Any number of sign-ins at the same time work: a user has one sign-in link at a time, so one that was replaced by a newer one asks again.

Never print the token or the cookies, and do not pass the token as an argument of a command. With curl:

```sh
umask 077; JAR="$(mktemp)"
aws secretsmanager get-secret-value --profile focaltec-edu --region us-east-1 \
  --secret-id anvil/e2e-token --query SecretString --output text |
  sed 's/.*/header = "Authorization: Bearer &"/' |
  curl --config - -sS -o /dev/null -w '%{http_code}\n' -c "$JAR" -X POST https://anvil.bixku.dev/api/e2e/session
curl -sS -o /dev/null -w '%{http_code}\n' -b "$JAR" https://anvil.bixku.dev/machines
rm "$JAR"
```

In Playwright, requests of the context share its cookies with the pages:

```js
import { execFileSync } from "node:child_process";

const token = execFileSync("aws", ["secretsmanager", "get-secret-value", "--profile", "focaltec-edu", "--region", "us-east-1",
  "--secret-id", "anvil/e2e-token", "--query", "SecretString", "--output", "text"], { encoding: "utf8" }).trim();
await context.request.post("https://anvil.bixku.dev/api/e2e/session", { headers: { Authorization: `Bearer ${token}` } });
await page.goto("https://anvil.bixku.dev/threads");
```

Without an AWS profile, `Verify` can do it: `scripts/browse.mjs` signs in from GitHub Actions. See [deploy.md](deploy.md#verify).

### In a thread of anvil

Every thread and machine of a project for `Facundo-Barbera/anvil` with write access has test sessions by itself: a thread that somebody starts on the website or with `create_thread`, each reply to it, and every job of any recipe. Nothing has to be asked for or declared, and neither AWS nor the token is needed. Its commands have a ticket in `ANVIL_TEST_SESSION`, which the same address takes as the bearer, also with `?person=2`. The agent is told how to use it with what it knows about its machine (`USES_SESSION` in `packages/server/src/recipes/session.ts`).

- **Who gets it:** a step that its run still waits for, in a run with write access to the project, whatever the access of the step. Any other thread needs access `write`, and if a bot started it, that bot needs write access to the project at that moment (`getsSession` in the same file). A thread that only reads gets none.
- **Reading the MCP as the test account:** `ANVIL_TEST_BOT_TOKEN`, which comes with it, is a bearer at `/api/mcp` with `status` and `list_recipes`. It sees every thread and flow of `e2e@anvil.bixku.dev`, also those started on the website, which a bot of that account does not see. It cannot sign in or write.
- **How long it works:** both, while that turn runs, and at most 3 hours. Each turn gets new ones. Nothing is stored, so there is nothing to revoke or clean up: once the turn ends the answer is 401. Sessions that it opened last as long as all others.
- **What the session opens:** the two test people, and [reading the MCP](recipes.md#what-a-thread-of-anvil-reads) as the owner of the thread. No AWS credentials. Deleting `anvil/e2e-token` turns the sessions off too.
- **Where it shows:** nowhere. The worker hides both like a [secret](../apps/worker/README.md#secrets).

| Status | Meaning |
| --- | --- |
| 200 | Signed in |
| 401 | Wrong token, or a ticket whose turn ended |
| 404 | The secret does not exist or is deleted, so this access is off |

It can revoke a token that a bot issued. It cannot do what asks for a fresh passkey: issue bot tokens, give write access or let a bot approve. Those would outlive the token.

## Rehearse a loss of access

Only the owner of the database can do it, with `bash scripts/with-database.sh anvil psql`. The publisher then answers as if GitHub had refused the test user:

```sql
update public.projects set rehearses_access_loss = true, access_checked_at = null
where repository = 'Facundo-Barbera/anvil' and owner_id = (select user_id from public.people where email = 'e2e@anvil.bixku.dev');
```

Within about a minute its running turns stop and the project disappears for the test user. The same with `false` brings it back.

## Rehearse a failure of the database

`scripts/browse-outage.mjs` shows what a person sees when the database fails after their session was checked. It needs no access to anything: it builds anvil, serves it on this machine with stand-ins for Cognito and the database, signs in with an email code, and lets the database refuse, break, cut, garble or never answer. anvil itself has no switch for failures.

```sh
PLAYWRIGHT=/opt/browser/node_modules/playwright-core PLAYWRIGHT_BROWSERS_PATH=/opt/browser/browsers node scripts/browse-outage.mjs artifacts/outage
```

Those two variables are for a machine of anvil. Elsewhere, `NODE_PATH` can lead to an installed `playwright`. It fails if a page does not answer, answers with plain text, tells something internal, or does not come back with "Try again", and if a page without a session does not lead to the sign-in. A new page that asks the database something goes into its list `PAGES`.

| What failed | What shows |
| --- | --- |
| A page | `app/failed.tsx`, and the sidebar stays (`error.tsx` of each group) |
| A layout | The same words alone (`app/error.tsx`, and `app/global-error.tsx` for the root) |
| What the browser loads by itself: threads and flows | `app/(app)/stale.tsx` in its place |
| The check of the session, or the way into a dev server | `lib/not-answering.ts` |
| Everything, before a page begins | `pages/500.tsx` |

Every question is given up after 10 s (`packages/server/src/database/connection.ts`), so no page waits longer for a silent database.

## Create, change and revoke the token

anvil never reads the token. It reads the tag `sha256` of the secret, which holds its hash. This creates the token without showing it:

```sh
TOKEN="$(openssl rand -hex 32)"
HASH="$(printf %s "$TOKEN" | openssl dgst -sha256 -r | cut -d ' ' -f 1)"
printf %s "$TOKEN" | aws secretsmanager create-secret --profile focaltec-edu --region us-east-1 \
  --name anvil/e2e-token --secret-string file:///dev/stdin --tags "Key=sha256,Value=$HASH" --query Name
unset TOKEN HASH
```

To revoke it, delete the secret. New sign-ins stop at once, without a release, and open sessions end within 24 hours:

```sh
aws secretsmanager delete-secret --profile focaltec-edu --region us-east-1 \
  --secret-id anvil/e2e-token --force-delete-without-recovery
```

To change it, delete it and create it again.

## The sign-in itself

The workflow **Sign-in** (`gh workflow run sign-in.yml`) signs in with Cognito as a person does, in a real browser: with a code from an email, by making a passkey, with that passkey and with GitHub, where the check answers in place of the publisher. It also signs in as both test people and calls MCP with the token of a bot. It touches nothing of production: its user pool is `anvil-rehearsal`, its database is an empty Postgres on the runner with the migrations of this commit (`database/fresh.sh`), and it serves its own build of anvil. The browser takes that one for `anvil.bixku.dev`, because a passkey works nowhere else. Screenshots and the log of the website are in the artifact `sign-in-evidence`.

Nobody can read an email there, so that pool gives its codes to `infra/sign-in/codes.ts`, which keeps them in Parameter Store under `/anvil/rehearsal-codes`. The user pool of production has no such function.
