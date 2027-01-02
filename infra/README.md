# anvil infrastructure

The `Anvil` CDK stack for `us-east-1`, ARM only: a private bucket, a network with no inbound ports, roles, an empty Claude token secret, the website, the `anvil-backend`, `anvil-flows` and `machines` Lambdas and a $300 monthly budget alert on what anvil costs.

`npm run check`, at the root, covers it. Its build is a synth with example values; it needs no AWS credentials and deploys nothing.

## Deploy

Only the `Release` workflow deploys. See [docs/deploy.md](../docs/deploy.md), which also explains how to store the Claude token and the GitHub App credentials. [bootstrap/](bootstrap/README.md) gives the workflow its access to AWS.

## Bucket layout

| Prefix | Access |
| --- | --- |
| `sessions/<thread>/` | The thread storage role, for the thread in its `thread_id` session tag |
| `plans/` | The app role |
| `artifacts/<thread>/` | The thread writes, the app reads |
| `passing/` | Large answers of the GitHub proxy. The app role writes them and gives signed links, and the bucket deletes them after a day |
| `mockups/<version>/` | The app role writes, reads and deletes. See [mockups](../packages/server/src/mockups/README.md) |
| `environments/` | The app role, which gives signed links to one template. `machines` reads the results |

## The website

`constructs/web.ts` has it: `anvil.bixku.dev` is a distribution of CloudFront, which asks an internal load balancer over a VPC origin, and that the one container of `apps/web` on Fargate, ARM with half a CPU and 1 GB. It is always on.

- **Who reaches it:** only CloudFront reaches the load balancer, and only that the container. The container has a public address to reach the internet without a NAT, and lets nobody in by it.
- **What CloudFront keeps:** the files of a build (`/_next/static`) and whether people can sign in with GitHub. Everything else is asked every time. It also adds the security headers.
- **A release:** the new container answers before the old one goes. One that does not come up is taken back.
- **Its log** is the log group in `Anvil/Web/Logs`, for two weeks.

## The backend

`apps/backend` is one bundle with two Lambdas. Both run only when something calls them, on ARM with 1 GB, and have the app role, like the website.

| Lambda | What it does | Who calls it |
| --- | --- | --- |
| `anvil-backend` (`index.ts`) | Answers: MCP, what workers and dev servers ask, the GitHub proxy and the webhook of GitHub | Everybody over its own address, where each route asks who it is. Directly, only the release (`BackendRequest` in `packages/protocol`) |
| `anvil-flows` (`flows.ts`) | Goes on by itself: the flows, the threads that wait for a machine, the webhooks of bots, and the ticks of `machines` | `anvil-backend`, `machines` and the website, directly (`FlowsRequest`). It has no address |

- **Why two:** an instance takes one call at a time. What goes on by itself can take seconds or minutes, and whoever asked something in that time found no instance and waited over a second for a new one.
- **Cold starts:** nothing keeps them warm on purpose, and at rest nothing calls them. AWS takes an instance away after about 5 to 7 minutes without a call, and calls that arrive together or after a release start new ones, which takes over a second.
- **Addresses:** those on `anvil.bixku.dev` are the same as before: CloudFront sends them to the function, without the website. New machines get the address of the function itself.
- **What goes on after an answer:** `later` of `packages/server` keeps it, and the function ends when it is done. For a flow, a thread or a webhook it only sends a `wake` to `anvil-flows`, which AWS takes without an answer. A call that fails is not repeated: the next minute of [the database](#at-rest) does it.
- **Large answers:** AWS ends an answer at 200 MB and sends all but its first 6 MB slowly. What the GitHub proxy reads over 5 MB therefore goes to `passing/`, and the relay of the worker reads it there with a signed link.
- **Settings:** see [deploy.md](../docs/deploy.md#the-settings).

## At rest

With nothing to do, no machine runs, only the website and the database. The database decides when that changes, and AWS asks it each minute. Every piece of work is a row there, such as a queued thread, a flow that can go on, a webhook to send or a machine that is on. Each minute EventBridge Scheduler calls `anvil-flows`, which asks the database `is_anything_due`. That settles threads (`settle_by_rules`), and says whether something is due (`private.aws_is_due` and `private.work_is_due`). Only then it starts the cleanup of `machines` and, with it, the flows.

- **Nothing stays asleep:** there is nothing to turn on or off. The row that makes work is what wakes anvil, whoever wrote it, and while it is due the call is made again every minute. AWS can have a machine whose row was never written, so `claim_thread` leaves a mark before it is asked for, and anvil looks for 5 more minutes after that and after the last machine is gone (`worked_at`). What is launched also wakes the flows at once, without waiting for the minute.
- **What does not count as work:** a flow that waits for an answer, a thread that waits for the limit of its Claude account until that ends, and a machine that is off because its work could not be saved, until a release brings another worker.
- **What waits for somebody to look:** whether the access to a repository was lost, and whether the change of an ended thread landed, are asked of GitHub while its person has anvil open (`people.looked_at`), while the project works, or when GitHub says that somebody pushed.
- **A release** tells the database that it was there (`mark_release`). A new kind of work that AWS has to do needs its line in one of those two functions.

## Who asks the database

RDS is in private subnets, without a way in or out. Everything of anvil asks it through `packages/server/src/database/client.ts`, and with the same three lines of settings nobody notices where it is:

| Who | How | Settings |
| --- | --- | --- |
| The website | It is in the same network and keeps two connections | `DATABASE_HOST`, `DATABASE_NAME`, `DATABASE_USER` |
| `anvil-backend`, `anvil-flows` | They need GitHub, so they stay outside of the network and ask the function `anvil-database`, which is inside (`constructs/database-access.ts`) | `DATABASE_FUNCTION` |
| A machine, the machines function | `/api/direct/<function>` of the backend, with a key for one thread or for the review. Only the functions in `packages/protocol/src/direct.ts` | None |
| Anything else, such as a database on this machine | One address | `DATABASE_URL` |

- **No NAT:** a function inside the network has no internet without one, which costs $33 a month as a service, or about $7 as a small machine to look after. `anvil-database` costs only its calls.
- **No password:** they connect as `anvil_app` with a token that is signed with their role.
- **No grants in a migration:** `anvil_app` has the rows of every table of `public` and can call every function, also of new ones, by the default privileges of `postgres` there. Whose row it is, the question itself has to say.
- **`anvil-database` runs what it is given**, so its role can do nothing but connect and write its log, and only the role of the website and the backend can call it. An answer has at most 6 MB, and no transaction goes over two calls: what belongs together is one statement or one function of the database.
- **The rehearsal:** `anvil-backend-rehearsal`, `anvil-flows-rehearsal` and a machines function of their own work on the database `rehearsal`, a copy of the data, at the address in the output `RehearsalUrl`. Their machines have the tag `anvil:stage`, so neither side sees those of the other. Their settings are in `/anvil/rehearsal-settings`, without a key for emails. Nothing calls them by itself: `aws lambda invoke --function-name anvil-flows-rehearsal --payload '{"minute":true}'` does what the schedule does in production. Empty `webhook_endpoints` and `webhook_outbox` after each copy.
- **The signatures of the functions** are in `packages/server/src/database/schema.ts`. After a migration that changes one, `DATABASE_URL=... node packages/server/scripts/schema.mjs` writes it again, from a database that has every migration.

## When the database does not answer

`rows` of `packages/server/src/database/client.ts`, through which the website and the backend ask everything, counts each question that failed or took over 3 s in the CloudWatch metric `anvil/database` `Trouble`. The alarm on it goes on with 3 in a minute. Silence does not end it: while it is on, `anvil-flows` asks the database once a minute (`recovery.ts`) and counts 3 when it did not answer within a second. Only after 5 good answers in a row it counts 0, which ends the incident. It calls `anvil-flows` at both moments, which tells the webhook endpoint with the name `delta` of the admin of anvil (`packages/server/src/webhooks/incident.ts`): `anvil.unwell` once, and `anvil.recovered` once, both with `wake` true and the start of the incident in the id. CloudWatch keeps what is an incident, so nothing of anvil has to remember it.

The database may be what is down, so the endpoint is read from the settings of the backend in Parameter Store, sealed as it is in the database. Each release and each change of an endpoint writes it there. What a page asks the database itself, from the browser, is not counted. One alarm and one metric are within what AWS gives for free.

## Sign-in

`constructs/sign-in.ts` makes two user pools of Cognito with the same settings: `anvil`, and `anvil-rehearsal` for the workflow [Sign-in](../docs/e2e.md#the-sign-in-itself). Nobody signs up by themselves. The name of a user is their id in the database, so nothing there has to know Cognito.

- **How a session began:** the pool has one client for each way, `code`, `passkey` and `server`. The signed token names its client and the time of the sign-in, and `apps/web/lib/access.ts` decides with both what the session opens. Each client has a secret, so only the server can use one, and it reads the secrets from the pool with the app role.
- **Sessions that the server begins:** after the sign-in with GitHub, and for test people. The client `server` needs no answer from the person.
- **Passkeys** work only at `anvil.bixku.dev`. Another `passkeyRelyingPartyId` makes all of them useless. Cognito looks for one only by the address of its person, so the sign-in asks for it and the browser remembers it.
- **Emails** come from Cognito itself, `no-reply@verificationemail.com`, which sends at most 50 a day for the whole account. SES needs a verified domain and to be let out of its sandbox in `us-east-1`.

## Turbo cache

The bucket `anvil-turbo-cache-800407728644` holds what turbo built, for the machines of threads and CI, and deletes it after 14 days. Nothing in it is needed: without it turbo builds again.

| Prefix | Writes | Reads |
| --- | --- | --- |
| `ci/<owner>/<name>/` | CI of `main` | CI, machines |
| `threads/<user id>/<owner>/<name>/` | Machines of that person | Machines of that person |

CI never reads what a thread wrote, and no thread what one of another person wrote, because a thread could store a result that hides an error. All machines have one role, so it is the worker that keeps to the folder of its person: the agent reaches neither the credentials of the machine nor the cache but through it. `packages/turbo-cache` serves the Remote Cache API of turbo on localhost and signs every artifact with the secret `anvil/turbo-cache-key`, which the stack generates. One that does not match counts as missing. The signature of turbo itself is not used, because its key would have to be in the environment of the agent. The worker and `run.js` in CI keep the key and the AWS credentials to themselves.

## Machines

Each machine has the tags `anvil:thread` and `anvil:owner`, the thread and the user id of its person.

`machines/` is the only code that starts, stops and destroys instances, and the only role that can. The backend and the website invoke it to start, stop or delete the machine of a thread, and to open its desktop. While there is [something to do](#at-rest) it is invoked every minute to clean up:

| Machine | Action |
| --- | --- |
| Its thread was settled or canceled, or is a test whose turn ended, with the work saved and no desktop viewer | Destroy it and its disk, on or off |
| Running with nothing to do and no desktop viewer for 10 minutes, with the work saved | Destroy it and its disk |
| The same, with work that is not saved | Stop, and then the next line |
| Running a turn, and its worker silent for 10 minutes | Stop. The backend queues the turn again, and the machine starts from its disk. The third loss since the last message fails the thread |
| Stopped with work that is not saved | Start it to save, at most 3 times with each worker release, 10 minutes apart. Then leave a notice and keep the disk until a later release saves it or the owner deletes it |
| Stopped with its work saved, or with no work | Destroy it and its disk |

No machine is kept off to start faster: it is off only for the minutes that it takes to save its work or to recover a lost turn, or for as long as its work cannot be saved.

A later message to a thread without a machine starts a new one, which gets the saved work back. A test is a thread with `threads.is_test` or `is_rehearsal`. One that a check writes to again has `threads.keeps_machine` until the check is done with it, and its machine lives like that of a real thread.

With each look, `machines` also writes the memory and disk that each machine on uses to its log, and CloudWatch makes the metrics `MemoryUsed` and `DiskUsed` of the namespace `anvil/machines` from those lines, in MB, with the dimension `RunsOn`. They are what the worker said last, so a peak between two looks is not in them. `oomKills` in `machines.vitals` counts what the kernel killed for lack of memory. The lines also have the id of the machine and whether a check made it, for Logs Insights. They stay two weeks, and the metrics 15 months.

Each minute it sends what it sees to the database (`watch_machines`), which answers with the state of each thread and whether there is work that only the backend can do (`private.work_is_due`): a thread that needs a machine, a flow, a webhook, an email, a change to look for in GitHub. Only then, or when it stopped something or has to save, it calls the backend, and then wakes the flows in a call of its own. Its key for the database comes from the backend and is kept only in memory, so a new instance of the function asks the backend first. The saved turn comes from `sessions/<thread>/snapshot.json`. A follow-up that arrives while its machine is being deleted stays queued and gets another one. If the machine only goes off, it starts again from its disk. If the database does not answer it asks the backend, and if that does not either, idle machines stop, and nothing is destroyed until somebody can say that its work is saved. The desktop uses a Session Manager session to port 5901 of the machine. Only `machines` can start one, only with the `AWS-StartSSHSession` document, and it returns the address and token of that session to web. The same cleanup ends the sessions it started more than 60 seconds ago that are not connected or have no viewer.

### What it cost

The page of the machines adds up a month from the hours that anvil measured, which are in the database, and the prices that AWS publishes, which are in `packages/protocol/src/machines.ts`. **It is an estimate, and the page says so.** anvil never asks AWS for the bill: AWS tells costs apart by a tag only if the management account of the organization allows it, and it does not.

The stack, the machines, their disks and their network interfaces have the tag `anvil:managed`. It costs nothing, and the permissions of `machines` and the search for images depend on it. The images have it too, but not the stack `AnvilImages`, the machines of Image Builder and their snapshots: a builder with it would be taken for a machine of a thread.

### No room in AWS

anvil has no limit of its own on threads or machines. When AWS answers that it has no capacity or that a quota of the account is full (the codes in `machines/room.ts`), `machines` first tries the other subnets if the answer is about one zone. If none has room, the thread stays queued with the reason, tries again every minute and starts by itself. This never counts as a failed start. Any other error does, and the third one fails the thread.

A full volume quota often appears only after EC2 accepted the machine, which then ends at once. The cleanup finds those machines every minute and treats them the same way.

### /tmp

Amazon Linux keeps `/tmp` in memory, up to half of it. The install masks that mount. The boot script also unmounts it on every start, so machines from an older image and machines that start again have `/tmp` on the disk too.

The types that `runs-on` accepts, with their prices, are in `packages/protocol/src/machines.ts`.

### Images

The stack `AnvilImages` holds the one machine image that every type in `computeTypes` starts from: Amazon Linux with the system packages, Node, git, gh, bun, pnpm, Claude Code, Chromium and the worker already installed. EC2 Image Builder makes it with the same commands a machine runs for itself, and it contains no secrets. It also holds an npm cache with what anvil depends on (`scripts/npm-cache.sh` of the worker). `machines` starts new machines from the newest image with the tags `anvil:managed` and `anvil:base`:

| Newest image | A new machine |
| --- | --- |
| Has the worker web asks for | Starts the worker at once |
| Has another worker | Replaces the worker, and keeps the system packages |
| Does not exist, or cannot be looked up | Starts from Amazon Linux and installs everything |

After a release, the [`Images` workflow](../docs/deploy.md) builds a new image if the worker, its package list or the image definition changed. Nothing builds them on a timer. The image it replaces is deleted with its snapshot.

### Images of environments

A project with [`.anvil/environment.yml`](../docs/environment.md) gets an image of its own. `machines` makes it, without Image Builder (`machines/environments.ts`):

1. When a thread starts and no image has the key of its template, the thread starts from the base image and installs the template itself, and a second machine of type `ec2-small` starts to build the image. It has the tags `anvil:environment` and `anvil:repository`, by which the cleanup of threads leaves it alone.
2. That machine has no role, no secrets and no GitHub token. It gets the template over a signed link, runs `scripts/apply-environment.sh` of the worker, as the thread does, writes its result over another signed link, removes its traces and turns off.
3. The cleanup of each minute makes the image from its disk, deletes the earlier images of the repository with their snapshots once the new one is ready, and destroys the machine. It tells web how it ended. A machine that is not ready after an hour has failed.
4. Once an hour, images go whose repository is nobody's project any more, or has no template any more.

The key is the hash of the template with the tag `anvil:base` of the base image: a hash of the files in `apps/worker/scripts` that decide what is installed. So another worker does not change it, and a new package list does. A base image without that tag gets no images of environments. An image whose disk is not that of `ec2-small`, from before that size changed, counts as missing. While EC2 still shows the machine of a build, about an hour, no other starts for the same key, so a template that fails is not tried by every thread.

Only images with the tag `anvil:environment` can be deleted by `machines`. The templates in S3 are small and stay, because a thread can come back to an earlier one. The hours of these machines are in `environment_builds` and count for the person whose thread caused them. The storage of the images is not in the estimate.

### Dev servers on Fargate

`constructs/dev-servers.ts` has what they need before one runs: a registry, a cluster, roles, a security group, and a function of CloudFront with its store. None of it costs anything while it is empty. The switch is a row of the database (`dev_server_switch`), so turning it on needs no release. While it is off web asks for no server, and the hourly cleanup deletes the containers.

1. Web sends `start-server` to `machines` with a code that starts one run of one project. If no container has the key of the template and of the base image, a second machine makes one: Amazon Linux 2023, the package list of the base image and `apply-environment.sh`. Its role can only write to the registry. The server starts by itself when the container is there.
2. `machines` starts one task with a public address and a disk of its own. Only CloudFront reaches it. The program `dev-server.js` of the worker gets the code of the project through the GitHub proxy, with a ticket that works only while that run is on, and the secrets through a session for only the paths of that project. The task itself has no role.
3. Each project has a distribution of CloudFront, found by its comment, and so an address that stays. The function looks up which task has the server now and sends the request there. Without one it sends the browser to Settings.
4. The task lets in only who brings a ticket of web, which web gives only to the owner. It works once, for a minute, and becomes a cookie that ends with the run.

**CloudFront reaches the task over plain HTTP**, because a task without a domain of its own has no certificate. The browser always uses HTTPS.

The cleanup of each minute works for them too (`machines/servers.ts`), with the times of `machines/policy.ts`:

| What | Action |
| --- | --- |
| A server without a request or an open connection for 10 minutes | It says so to web, which stops it |
| One that does not answer its health check any more | Stop |
| The disk of a server that is off | Make a snapshot, then delete the disk, because Fargate cannot attach a disk that exists |
| A snapshot 4 hours old, or replaced by a newer one | Delete |
| A container that no server used for a week, or any while Fargate is off | Delete, at most once an hour |

The distribution of a project stays, and costs nothing. Tasks, disks, snapshots and distributions have the tag `anvil:owner`. The hours of servers and of the machines that make containers are in `dev_server_runs` and `dev_server_builds`, and count for that person on the page of the machines. The snapshots and the registry are not in the estimate.
