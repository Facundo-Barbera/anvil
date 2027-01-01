# packages/git

What the worker and the publisher share to run Git: the identity of anvil (`IDENTITY`, and `COMMITTER` as `-c` arguments) and `gitEnvironment`, which ignores the system and global Git configuration, never prompts, and sends a GitHub token as a header if it gets one. It runs no command itself.

Read first:
- `packages/git/src/index.ts`: the whole package
- `apps/worker/repo/git.ts`: how the worker runs Git, without a token from here
- `apps/publisher/src/git.ts`: how the publisher runs Git, with the token
