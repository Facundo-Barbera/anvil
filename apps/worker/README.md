# anvil worker

Runs one thread on one ARM machine: gets its work from anvil, runs its agent, Claude Code or OpenCode, runs the steps its project declares, reports the result, and waits for the next turn. It never turns the machine off: it asks web, which asks `machines`.

Between turns it asks the database every 2 seconds whether there is something for it (`worker_beat`), and takes a follow-up from `/api/worker/next` as soon as it arrives. Heartbeats and what the agent writes also go to the database (`worker_progress`), with a key that opens only those functions and only for this thread, and that ends when another machine starts for it. Web, whose computing time is limited, is asked only for what it alone can do, and whenever the database has no good answer. Web starts a machine only when no worker is listening. A machine skips the install if its disk already has the same release, because it was stopped before or because it started from an [image](../../infra/README.md#images). It then runs `scripts/warm.sh`, which reads Node and Claude Code in parallel, since the disk of a new machine is filled from its snapshot as it is read.

Run `npm run check` at the root of the repository. The messages it exchanges with web are in `packages/protocol`.

## Boot

1. The user data of the machine holds a boot code that expires in 10 minutes. It gives the same turn again until the worker sent its first heartbeat, in case the answer was lost, and nothing after that. The worker reads it from `/run/anvil/boot.json` and deletes the file.
2. Credentials that outrank the Claude token are removed, the managed settings are written, and both are checked. If a check fails, the worker leaves and never asks for the token.
3. The boot code is exchanged at `/api/worker/boot` for the steps, a token for this thread, and 15-minute STS credentials that can read one secret.
4. The Claude token is read once, kept in memory, and given to the official binary as `CLAUDE_CODE_OAUTH_TOKEN`.

The worker runs as root and Claude Code as `anvil-agent`, which cannot reach the instance metadata. Git on the machine commits as `anvil <anvil@mail.bixku.dev>`, and Claude Code adds no attribution to commits or pull requests.

The checks in step 2 run again before every agent step, because the agent could have changed files in between.

## Progress of the setup

Each start of a machine has a row in `setups` and one for each step in `setup_steps`, with the times at which things really happened (migration `setups`). The steps and their order are in `packages/protocol/src/setup.ts`, and whoever does a step reports it to the database function `report_setup`:

| Who | Steps of a thread, on EC2 | Steps of a dev server, on Fargate |
| --- | --- | --- |
| Web, with what `machines` sees in AWS | `request`, `start`: until EC2 says that the instance runs, with its status checks | `request`, `container`, `provision`, `pull`, `start`: from the times of the ECS task |
| The boot script, from its first line | `start` and `boot` by the uptime of the kernel, `worker` | `worker` |
| The worker | `connect`, `code`, `secrets`, `environment`, `dependencies`, `services`, `agent` | `connect`, `secrets`, `code`, `dependencies`, `server` |

While a task of ECS starts, the note of the step says its `lastStatus` as ECS gives it, and a step that is over keeps the ones it saw. When a service does not start, only `services` failed, with what the service said, and the other steps that were going on are `skipped` as interrupted.

- **Key:** each start has its own, which only reports about that start. It is in the user data next to the boot code, and the worker hides it like a secret.
- **Speed:** nobody waits for a report. Each one has all steps of its sender, so a lost one is made good by the next. Nothing of it locks or writes `threads`, `thread_runs` or `machines`.
- **Estimates:** until the instance or the task of ECS runs, a step shows the median of the last 50 times it was done in a start of the same type, and says that it is an estimate. A start that skipped it does not count, and without an earlier one it shows none. An estimate never ends a step.
- **Failures:** the step keeps the reason, without the values of secrets. A thread that ended without a word of its machine gives its own reason (`packages/server/src/setup.ts`).

Open pages get it with their look at the turn, and bots as `setup` in `status` of MCP. A turn on a machine that is already on has no setup.

## Git and gh

No token of GitHub is on the machine. `src/github.ts` is a relay on `127.0.0.1:9418` for git and on the socket `/run/anvil-gh.sock` for gh, and neither needs a login. It passes each request to `/api/proxy` of web and adds the token of the worker, which stays in the worker's process. That token also opens the rest of `/api/worker` for the thread, so the relay refuses every address that would leave the proxy.

- The Git settings of the system replace `https://github.com/<owner>/<name>` with the relay, only for the repository of the thread. The worker's own clone and fetch name the relay themselves.
- gh talks to the socket through its setting `http_unix_socket`. `GH_REPO` names the repository, because gh does not recognize the address of the relay. `GH_HOST` would not work: gh then insists on HTTPS.

In `packages/server`, `src/github/proxy.ts` has the list of what can be read: clone, fetch and LFS downloads, the contents and history, Actions with logs and artifacts, and checks. It takes the repository from the thread, and only while its turn runs. Everything else is refused, also pushes, pull requests and GraphQL. For each operation the publisher mints a token for that repository with one permission (`proxy-token`), and web revokes it when the answer ends. Web follows redirects itself, without the token, so signed addresses do not reach the machine either. If an account has not accepted a permission, the refusal says where to accept it. An answer can take 300 seconds, also a clone.

The log of web has the thread, the kind of operation, the status and the bytes.

An earlier website sends an address at GitHub and a token for it. The relay then uses those for git, and gh has no API.

## Saved sessions

`lifecycle/` keeps the conversation and the files in S3, and `src/session.ts` connects it. The local state is in `/var/lib/anvil`. At the end of a turn, `repo/workspace.ts` commits what the agent left uncommitted. The worker saves before it reports a turn. Between turns it saves again every 9 minutes, because a machine is deleted after 10 idle minutes and something can change files after the turn. If that fails it leaves and says why, and the machine is kept and started only to save, which never receives the Claude token. What Git ignores and what is outside the workspace is not saved, so the next machine does not have it.

While a command runs, Claude Code's sandbox holds the place of protected files that do not exist, such as `.bashrc` or `.mcp.json`, with empty files, and they can stay on the disk. `removeSandboxLeftovers` in `repo/workspace.ts` deletes them when a session opens, before a delivery and before a save, and logs their names. It never deletes a file with content:

| Empty file with one of those names | Deleted |
| --- | --- |
| New, at the root | Always |
| New, in another folder | Only if it is read-only, as the sandbox creates it |
| Had content in the last commit | Only if it is read-only. The delivery then deletes the file instead of emptying it |
| Already empty in the last commit | Only if a delivery of anvil added it |

The sandbox also makes some files read-only for commands, such as `scripts/`, `.github/`, `package.json` and the lockfiles, so that no command plants code there. It comes with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which keeps the Claude token away from commands and stays on. The names that are missing at the root, such as `yarn.lock`, `pnpm-lock.yaml`, `.npmrc` and `.env`, stay there as empty files while the agent works, and Claude Code lists them in `.git/info/exclude`. So a tool that guesses the package manager from the lockfiles has to be told which one to use, as `infra/constructs/machines.ts` does. The agent changes those files with its editing tools or in the index of Git (`src/instructions.ts`). Before a delivery, `writeIndexedChanges` in `repo/workspace.ts` writes to the disk what is only in the index, when the file on the disk is exactly an older version, and logs the names. Otherwise `git add --all` would take the change back.

In a workspace without a repository the sandbox also holds the place of `.git`, with an empty folder, and it writes files of its own into a `.git` that exists. When the machine goes off during a command they stay on the disk, and every save would fail because Git finds a broken repository. `repairGit` runs when a session opens and before a save, and only when Git cannot read `.git`. It deletes a `.git` with nothing but what the sandbox wrote. Any other becomes the folder `broken-git-<time>`, which is saved like the rest of the files.

A machine that was started only to save says how it ended. A failure is in `machines.save_error` and in the `machine` of the thread's status.

## Messages

People and bots can write to a thread at any time. Web keeps every message in `thread_messages`, and it stays undelivered until the worker reports that the agent read it.

1. The grant of a turn has the messages that wait, and every heartbeat, one every 5 seconds, says when there are new ones.
2. `src/agent.ts` gives them to Claude Code with streaming input, the way the Agent SDK supports for a session that is running. Claude Code reads them between two steps. Nothing is interrupted.
3. Each message has its own id in the conversation. `src/inbox.ts` counts it as read when that id is in the stored conversation, and the next heartbeat reports it. The conversation is stored after every entry for this (`sessionStoreFlush: "eager"`).
4. Before the agent ends, the worker asks for messages once more. One that arrives later starts the next turn, in the database transaction that ends this one (`continue_after_turn`).

Whoever wrote a message can want it back (`remove_message`). One that no worker got is removed in the database. For one that a worker has, a heartbeat names it, and the worker asks every 2 seconds while the agent has something to read. The worker takes it out of the queue of Claude Code with `cancelAsyncMessage`, which the Agent SDK has and its types do not list, and reports it as removed. Claude Code can answer no and still drop a message that had just arrived, so `src/agent.ts` also follows its `command_lifecycle` events. If the agent read it first, it is reported as read, and that stays.

If the worker or its machine is lost in between, the next turn gets the same messages again and first looks for their ids in the conversation, so the agent gets each one once.

A part `data-message` in the progress marks where the agent read a message, and the website shows it there.

## Agents

`src/agent.ts` has what every agent does here: it takes a turn, streams what happens, gets messages in the middle of it, stops when somebody cancels, and says what it used. `AgentRuntime` is what each one brings:

- **Claude Code**, `src/claude.ts`, through the Agent SDK. It is what a thread runs without a choice.
- **OpenCode**, `src/opencode.ts`, as `opencode acp`. They speak the Agent Client Protocol over stdio (`src/acp.ts`), and `src/opencode-events.ts` turns its updates into the same parts that Claude gives, so a conversation looks the same.

The tools of anvil (`src/tools.ts`) are an MCP server named `anvil` on `127.0.0.1`, with a password of its turn. Both agents use that one.

OpenCode starts without saved logins. Without an account it has only its free models, and with one it gets the API key in its environment, which its commands do not see. It names its models itself, and anvil stores that list for the next choice. A message in the middle of a turn goes in with `_session/steering`; if OpenCode refuses it, its prompt is canceled and the message goes in the next one. Its conversation is a SQLite database: at each save the worker makes a copy with the backup of SQLite (`src/opencode-data.ts`), which is whole also while OpenCode writes, and the next machine starts from that copy. The cost of a turn is what OpenCode says. `scripts/opencode.sh` puts a fixed version in the image.

## What the model took

`src/model-calls.ts` measures every call to the model from the messages of the Agent SDK: the tokens read, cached, written to the cache, written and thought, the effort that Claude Code applied, whether it answered in fast mode and why not, how long until the answer began and until it ended, and every compaction and retried call. A heartbeat brings them to `model_calls` once a minute and at the end of a turn, with numbers only. The details of a thread show the totals (`thread_pace`). A machine that is lost takes the calls of its last seconds with it.

## Threads that stand still

`src/stall.ts` notices a turn that did nothing new for 30 minutes, and tells it once with `worker_stall`, and once more when it moves again. New is a tool that ended, a text or a message that the agent read, also of its helpers. A command that already ran in this turn is not new, also with another `sleep`, and neither is a text between two of them. Time in which the owner has the desktop does not count. It only tells: nothing is stopped, paused or limited. The worker looks at each heartbeat, at what it already knows, so anvil is asked only at the start and the end of a stall. If the turn ends first, the database says so (`private.stall_ends`). See [Webhooks](../../README.md#webhooks-and-the-skill).

In the week before 2027-01-01, 99% of 7016 pauses in 215 turns were under 2.3 minutes and 99.9% under 10. The longest of a healthy turn was 14.1, and the one of a turn that was stuck was 101.

## Planning turns

When the grant has a `plan`, the turn must end with a proposal. The agent loses the editing tools and gets `submit_plan`, which asks `/api/worker/plan` to check the draft so the agent can correct it. The accepted proposal is stored when the worker reports the turn, after the session is saved. A planning turn without a proposal fails.

## Steps

`src/steps.ts` runs the steps of the grant in order. Commands run as `anvil-agent` in their own process namespace (`src/isolated.ts`), so neither they nor anything they leave behind can read the environment of the Claude process. Everything a step started ends with the turn.

What the agent starts with `start_process` (`src/processes.ts`) runs the same way, but belongs to the worker: it outlives the turn and ends when the worker leaves. Its output is in `~/.anvil/processes`, written and read as `anvil-agent`. It does not count as work, so an idle machine stops as before. `wait_process` waits for one of them without asking again and again.

Before the steps, `src/template.ts` runs `scripts/apply-environment.sh` if the project has an [environment](../../docs/environment.md) and the machine did not start from its image, and `setup/` starts its services. A template that fails does not stop the thread: the agent and the page get the end of the log. Then `src/dependencies.ts` installs the dependencies of a repository with a lockfile of npm, and `src/turbo.ts` gives its turbo the [shared cache](../../infra/README.md#turbo-cache). The thread works without either.

`scripts/packages.txt` lists the system packages that every machine has, and `scripts/tools.sh` installs gh, bun and pnpm, pinned by version and SHA-256, in `/opt/tools`. A machine starts without the three if a download fails, and the build of an image fails.

`scripts/browser.sh` installs Chromium and the command `browse` in `/opt/browser`. The worker never uses them, and starts without them if that install fails.

`setup: [docker]` runs `setup/docker.sh`, which installs Docker without root. `src/desktop.ts` starts a virtual screen on `localhost:5901` only while the owner has the desktop open. While the owner controls it, `src/control.ts` holds the agent: the worker learns it from the heartbeat, interrupts Claude Code, and resumes the session with a note once control is back. `src/artifacts.ts` keeps the declared files, read as `anvil-agent`.

The token of the worker lasts 12 hours and is renewed with every answer of web, which the worker asks at least once an hour, so a turn has no time limit.

When anvil or its database does not answer, the worker keeps the turn and goes on asking, also to report it, until it gets an answer or is refused. The pauses grow to 30 seconds and are never the same for two workers, so they do not all come back in the same moment. Only one heartbeat is on its way at a time.

## Secrets

`src/secrets.ts` reads the [secrets](../../docs/deploy.md#secrets) of the person and the project once per turn. Commands get them, and the environment of the Claude process does not. `start_process`, the steps and the install of dependencies get them directly. What `start_process` started keeps the values it began with.

For Bash they are in `/run/anvil/secrets.sh`, in memory and readable only by `anvil-agent`, until the turn ends. `CLAUDE_ENV_FILE` points at a second file that only sources it. This was tried with Claude Code 0.3.358 of the Agent SDK and `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` on:

| Tried | Result |
| --- | --- |
| `BASH_ENV`, in the environment or in the settings | The command itself does not have the variables. Only a shell that it starts does |
| `CLAUDE_ENV_FILE` with the values in it | Works. But its text goes in front of every command, and with more than 128 KB no command runs |
| `CLAUDE_ENV_FILE` with a line that sources the values | Works, also with 160 KB |

`src/redact.ts` replaces a value with `[redacted]`: plain, in base64, as in a URL or in JSON, and each line of a value with several. It covers the live conversation, answers, outputs, plans, failures, the output of processes, the log of the worker, and text files kept as artifacts. Text is cleaned before it is cut, and the live text holds back an end that could be the start of a value. It does not cover what the agent itself reads: its conversation and its files are saved in S3 as they are, where only its thread reads them.

Before a delivery, `findInCommits` in `repo/workspace.ts` looks for the values in what the new commits add, one by one, also in their messages. If one is there, nothing is uploaded and the same agent gets the names of the files and rewrites the commits. The worker then looks again. If the agent changes nothing or says that it cannot, the delivery fails and says where the value is.

## Delivery

The worker saves the commits, and web has the publisher put them on top of the latest default branch and push them. If others push in the meantime, the publisher starts over until it is first. If the commits conflict, nothing is pushed and the answer to `finish` is the conflict: the turn stays open.

`src/landing.ts` then replays the commits in the workspace (`repo/catch-up.ts`) and asks the same agent, in the same conversation, to solve each stop: it gets the files, both sides and the commits of the default branch that changed them. The worker runs the Git commands, because the sandbox does not let the agent's own write every file. Once all commits are in place the agent runs the checks again, and the worker reports again. This repeats as often as the default branch moves. Commits that include a merge are merged and not rebased, so that nothing solved there is lost.

If the agent answers `CANNOT RESOLVE`, the workspace goes back to the commits as they were, they are pushed to `anvil/<thread id>`, and the thread fails with `delivery_conflict` and the files. A machine that is lost in between undoes the unfinished replay when it starts again.

If the database, GitHub or AWS does not work at that moment (`packages/server/src/passing.ts`), the answer to `finish` is 503 with the reason. The turn stays open, the conversation says why, and the worker reports again every 15 to 30 seconds until the commits are delivered or somebody stops the thread. The bundle in S3 is the same each time. `published_deliveries` keeps what a turn pushed, so a report that comes again after a push gets the same answer and pushes nothing. A refusal is final at once.

## When the worker or its machine is lost

If memory runs out, the kernel ends a command of the agent before the worker (`choom`), and `OOMPolicy=continue` keeps systemd from stopping the worker because of it. The agent sees that its command was killed and goes on.

If the worker itself ends without leaving, systemd runs `src/last-words.ts`. It sends anvil the result systemd saw, the last out-of-memory line of the kernel and the last lines of the worker's log. A machine that freezes or goes off cannot send anything, so the worker also sends figures while it runs (`src/vitals.ts`): memory, disk, load, the biggest processes by name only, and the out-of-memory events of the kernel. anvil keeps the latest, with the step. Arguments and environments are never read, because they can hold secrets.

A turn is lost when its machine is off and the worker has been silent for a minute, or after 10 minutes of silence. Time in which anvil itself could not look at its turns does not count as silence (`turn_watch`). anvil then stores a row in `lost_machines` with the last figures, and `machines` adds the state and reason in EC2, its status checks and the kernel lines of the console. When the machine starts again, `src/journal.ts` sends when the log of the earlier start ended and its last kernel lines. The log is on the disk for this. The cause says "Unknown" when none of this proves one.

In every case the turn is queued again with the code `machine_lost`, at most twice after each message, and continues from the same disk and conversation. `machine` in the MCP tool `status` shows the machine, its last figures and every loss with its cause, also after the thread recovered. The page of the thread and the Machines page show the same.

## Where model calls can go

`src/managed-settings.ts` is written to `/etc/claude-code`. It allows only Anthropic's own API, pins the endpoint, proxy and certificate variables, and blanks every setting that runs a helper command. `allowedProviders` alone is not enough: a project `apiKeyHelper` runs with the token in its environment, and a proxy is not checked.

The same file sets how the agent works: 10 minutes for a Bash command and up to 60 if it asks, and at most 16,000 characters of its output in the conversation. Longer output goes to a file.

The model, its effort and fast mode are not in it, because each thread has its own. The grant of a turn names them, a message can change them in the middle of one, and `src/agent.ts` gives them to Claude Code. A worker says `choices` when it asks for work. One that does not is from before them: anvil leaves it only the turns it can do, Opus or Sonnet in medium.

Project settings are also not loaded at all. Keep it that way when repositories arrive.

## Dev servers on Fargate

The release has a second program, `dist/src/dev-server.js`, which runs in a container of [Fargate](../../infra/README.md#dev-servers-on-fargate) instead of the worker. It gets one run of one dev server from `/api/servers/boot`, gets the code, runs `install` and `dev.run` as `anvil-agent`, and tells web when it is ready, unused or broken. Its log goes through the same redactor as that of the worker. `server-gate.ts` is the only thing that listens to the outside.

## Release

`npm run release --workspace worker`, at the root, writes `release/worker.tgz` for Linux ARM and prints its SHA-256. The `Release` workflow runs it and publishes both as a GitHub Release. `ANVIL_WORKER_RELEASE_URL` and `ANVIL_WORKER_RELEASE_SHA256` point there, and the router needs them to start a machine.
