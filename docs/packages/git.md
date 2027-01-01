# packages/git

What the worker and the publisher share to run Git the same way: the `anvil` identity for commits, and an environment that ignores the Git settings of the machine, never prompts, and can carry a GitHub token. It runs no Git itself; each app has its own `git.ts` for that.

Read first:
1. `packages/git/src/index.ts`: the whole package, `IDENTITY`, `COMMITTER` and `gitEnvironment`
2. `apps/publisher/src/git.ts`: how the publisher runs Git, with a token
3. `apps/worker/repo/git.ts`: how the worker runs Git, without one
