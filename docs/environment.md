# .anvil/environment.yml

This file says what the machine of a thread has. [`.anvil/workflow.yml`](workflow.md) says what the thread runs on it. Every key is optional, and so is the file.

```yaml
packages: [ImageMagick, python3.12]
tools:
  turbo: 2.11.17
  wrangler: 4.59.0
setup: .anvil/setup.sh
cache_on: [requirements.txt]
services: [docker, postgres]
install: pnpm install --frozen-lockfile
secrets: [DATABASE_URL]
dev:
  run: npm run dev
  port: 3000
  ready: /api/health
```

| Key | Meaning | In the image |
| --- | --- | --- |
| `packages` | Packages of Amazon Linux 2023. anvil installs them as root | Yes |
| `tools` | npm packages with commands for the whole machine, each with an exact version. One can take the place of gh, bun or pnpm, and never of a command of the system | Yes |
| `setup` | A script of the repository, or a text of several lines. It runs with bash, without root | Yes |
| `cache_on` | Other files that change the result | Yes |
| `services` | `docker`, `postgres` (17, at localhost:5432, user `postgres`, no password) or `redis` (6, at localhost:6379) | No |
| `install` | Installs the dependencies, before the first step, in place of the automatic `npm ci` | No |
| `secrets` | Names of the variables that the project needs. Never values. The agent is told the names | No |
| `dev` | The dev server: its command, its port, a path that answers when it is ready, `on`: `machine` (the default) or `fargate`, and `cpu`: 1 (the default), 2 or 4, for Fargate. The agent is told, and starts it on its machine when it needs it | No |

`setup` does not see the repository. It runs in a folder with only the script and the files of `cache_on`, at their paths, so it does the same on every machine. Together they can have 1 MB. Keep what it installs in the home folder.

## When it is read

From the default branch, when the first machine of a thread starts, like `workflow.yml`. The thread keeps what it read. A mistake fails the thread and says the line.

| The project has | What happens |
| --- | --- |
| No `environment.yml` | A standard machine, and `npm ci --ignore-scripts` if there is a `package-lock.json` |
| One without `install` | The environment, then the same automatic install |
| One with `install` | The environment, then that command. It runs again when the machine starts again and after a conflict with the default branch |

## The image

The first thread installs `packages`, `tools` and `setup` on its own machine. Meanwhile another machine makes an image, and later threads start from it with everything installed. A change of the file, of `setup` or of a file in `cache_on` makes a new image, and so does a new list of packages of anvil. The newest one replaces the earlier one. It goes when nobody has the project any more or the file is gone.

People with the same repository share the image. It holds only what the default branch says, and never a secret or a GitHub token. See [how it is made](../infra/README.md#images-of-environments).

## The dev server on Fargate

With `on: fargate` a project can have its dev server in a container of its own, at an address that only its owner can open. Settings, "Dev servers" starts, stops and opens it. **It is off until the admin turns it on there.** While it is off, the dev server only runs on the machines of threads, the page says why, and nothing is made or costs anything in AWS.

- It runs one branch, the default one if you name no other. It gets the code, runs `install`, or without one the same automatic install as a thread, and then `dev.run`, with the secrets of the project, and is ready when `dev.ready` answers.
- `dev.cpu` has 4 GB of memory for each vCPU: 4, 8 or 16 GB.
- The first start makes a container with `packages`, `tools` and `setup`, which takes minutes. So does the first address of a project.
- Docker does not run on Fargate. `postgres` and `redis` run beside the server, at the same addresses as on a machine.
- It stops after 10 minutes without a request or an open connection. For 4 hours it starts again with its files, on the same branch. After that they are deleted.

See [how it works](../infra/README.md#dev-servers-on-fargate).

## When something fails

The thread goes on without it. The agent and the page of the thread get the end of the log, and Settings, "Projects and write access" shows the state of the environment of each project. The first thread that starts an hour later tries the image again. A service that does not start fails the turn.
