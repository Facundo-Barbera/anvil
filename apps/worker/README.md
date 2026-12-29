# anvil worker

Runs one thread on one ARM machine: gets its work from anvil, runs Claude Code, reports the response, and waits up to 20 minutes for a reply before it shuts the machine down.

Run `npm run check` at the root of the repository. The messages it exchanges with web are in `packages/protocol`.

## Boot

1. The user data of the machine holds a single-use boot code that expires in 10 minutes. The worker reads it from `/run/anvil/boot.json` and deletes the file.
2. Credentials that outrank the Claude token are removed, the managed settings are written, and both are checked. If a check fails, the worker reports `boot_failed` and never asks for the token.
3. The boot code is exchanged at `/api/worker/boot` for the prompt, a token for this thread, and 15-minute STS credentials that can read one secret.
4. The Claude token is read once, kept in memory, and given to the official binary as `CLAUDE_CODE_OAUTH_TOKEN`.

The worker runs as root and Claude Code as `anvil-agent`, which cannot reach the instance metadata.

The checks in step 2 run again before every turn, because the agent could have changed files in between.

## Saved sessions

`lifecycle/` keeps the conversation and the files in S3, and `src/session.ts` connects it. The local state is in `/var/lib/anvil`. The worker saves before it reports a turn, and a machine started only to save never receives the Claude token.

## Planning turns

When the grant has a `plan`, the turn must end with a proposal. The agent loses the editing tools and gets `submit_plan`, which asks `/api/worker/plan` to check the draft so the agent can correct it. The accepted proposal is stored when the worker reports the turn, after the session is saved. A planning turn without a proposal fails.

## Devserver machines

After `install.sh`, a `devserver` machine also runs `devserver/setup.sh`, which installs Docker without root. The agent gets one extra tool, `show_web_app`. Its pictures reach the agent, but they are not kept until artifact storage is decided.

## Where model calls can go

`src/managed-settings.ts` is written to `/etc/claude-code`. It allows only Anthropic's own API, pins the endpoint, proxy and certificate variables, and blanks every setting that runs a helper command. `allowedProviders` alone is not enough: a project `apiKeyHelper` runs with the token in its environment, and a proxy is not checked.

Project settings are also not loaded at all. Keep it that way when repositories arrive.

## Release

`npm run release --workspace worker`, at the root, writes `release/worker.tgz` for Linux ARM and prints its SHA-256. The `Release` workflow runs it and publishes both as a GitHub Release. `ANVIL_WORKER_RELEASE_URL` and `ANVIL_WORKER_RELEASE_SHA256` point there, and the router needs them to start a machine.
