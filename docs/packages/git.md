# packages/git

`@anvil/git` holds the Git settings that the worker and the publisher share: anvil's commit identity,
and the environment that isolates Git from system and global config and passes a token as an HTTP header.

Read first:

1. `packages/git/src/index.ts`: the whole package (`IDENTITY`, `COMMITTER`, `gitEnvironment`).
2. `apps/worker/repo/git.ts`: how the worker runs Git with them.
3. `apps/publisher/src/git.ts`: how the publisher does.
