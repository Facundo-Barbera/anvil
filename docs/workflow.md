# .anvil/workflow.yml

This file says what one thread runs on its machine. To run several threads in order, see [recipes](recipes.md).

What the machine has installed is in another file, [.anvil/environment.yml](environment.md).

Every machine has the worker, Git, Node.js, Claude and OpenCode. What it runs comes from this file, on the default branch of the project's repository, read once, when the first machine of a thread starts. Every key is optional. Without the file, or without access to the repository, a thread is one agent step on `ec2-small`.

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
| `runs-on` | `ec2-small` (2 vCPU, 8 GB) or `ec2-large` (4 vCPU, 16 GB) |
| `setup` | What needs root to install. Only `docker`. The same as in `services` of [the environment](environment.md) |
| `desktop` | Allows a remote screen. It stays off until the owner opens it |
| `steps` | In order: `run` a command, ask the `agent`, or wait for `approval` of a plan. A `background` command runs until the turn ends |
| `artifacts` | Files or folders kept after each turn |
| `ci` | The name or the file of the GitHub Actions workflow that [flows wait for as CI](recipes.md#ci), such as `ci: tests.yml`. `CI` without it. Threads do not use it, and flows read it again at every look |

A new message runs the steps again from the first one. Only `approval` and `plan_first` make a thread wait for a decision, of a person or of the bot that launched it; without them everything runs on its own. An approval continues with the next step. A thread created with `plan_first`, or with "Plan first" on the website, asks for approval of a plan once before the first step, also without an `approval` step; if the file has one, only that step asks. A longer proposal has `details`: sections in Markdown, whose tables, code and `mermaid` blocks the page Plans shows. A failed command fails the thread. Commands run without root, without credentials, and cannot see the Claude process.

## Dependencies

A project can name its own command with `install` in [the environment](environment.md). Otherwise:

If the root of the repository has a `package-lock.json`, the worker runs `npm ci --ignore-scripts` before the first step, unless `node_modules` is already up to date. If that fails, the thread goes on and the log of the worker says why. A dependency that needs its install script needs a step, such as `run: npm rebuild sharp`. Later, the agent installs with `start_process`: in its Bash tool the sandbox holds `node_modules/.bin`, and npm fails with `EBUSY`.

## Dev servers and the browser

These need nothing in the file. Agents are told about them in `apps/worker/src/instructions.ts`.

- A command of the agent ends with everything it started, also with `nohup` or `setsid`: each one has its own process namespace, which keeps the Claude token out of its reach. `start_process` starts a command in a namespace that belongs to the worker instead, so a dev server stays up between turns. `list_processes` shows what runs and the end of its output, `stop_process` ends it, and `wait_process` returns when it ends by itself or when somebody writes to the thread. Long checks run this way too, while the agent works on something else.
- It does not keep the machine on. The next machine of the thread does not have the server, and the agent can start it again.
- `browse http://localhost:3000` opens a page in Chromium without Docker, on `ec2-small` too, and runs the Playwright code it gets. Chromium is a tool of the machine: anvil works without it. No port is open to the outside.
- `save_artifacts` keeps files at once, such as screenshots, also when `artifacts` does not list them.
