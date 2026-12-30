# packages/git

`@anvil/git` holds the Git settings the worker and the publisher share: anvil's identity, the `-c` flags to commit as it, and an environment that ignores system and global config, never prompts and can carry a token.

Read first:

1. `packages/git/src/index.ts`: the whole package.
2. `apps/worker/repo/git.ts` and `apps/publisher/src/git.ts`: how each runs Git with it.
3. `apps/worker/lifecycle/run-as.ts`: the worker's other runner, which sets its own identity.
