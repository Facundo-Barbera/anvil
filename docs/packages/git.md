# packages/git

What the worker and the publisher share to run Git: the name and email of anvil's commits (`IDENTITY`, and
`COMMITTER` as `-c` arguments), and an environment that ignores the system and global configuration, never
prompts, and sends a GitHub token as a header (`gitEnvironment`). It runs no command itself; each app does.

Read first:
1. `packages/git/src/index.ts`: the whole package
2. `apps/worker/repo/git.ts` and `apps/publisher/src/git.ts`: how each app runs Git with it
