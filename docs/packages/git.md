# packages/git

`@anvil/git` holds the Git settings shared by the worker and the publisher: anvil's commit identity (`IDENTITY`, `COMMITTER`) and `gitEnvironment(token?)`, an environment for running Git that ignores system and global config, never prompts, and can pass a token as an HTTP authorization header.

Read first:

1. `packages/git/src/index.ts`: the whole package.
2. `apps/worker/repo/git.ts` and `apps/worker/repo/workspace.ts`: use in the worker.
3. `apps/publisher/src/git.ts` and `apps/publisher/src/publish.ts`: use in the publisher.
