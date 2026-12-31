# packages/git

How the worker and the publisher run Git: the same identity, and an environment that ignores the machine's own Git settings and never asks for a password. It only exports values. Each app runs Git itself.

Read first:

1. `packages/git/src/index.ts`: all of it. `IDENTITY` is the name and email, `COMMITTER` the same as `-c` arguments, and `gitEnvironment(token)` the environment, with the GitHub token as a header if there is one
2. `apps/worker/repo/git.ts`: how the worker uses it
3. `apps/publisher/src/git.ts`: how the publisher uses it
