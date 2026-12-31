# packages/git

How the worker and the publisher run Git (`@anvil/git`).

- `IDENTITY` and `COMMITTER`: the name and email of anvil, as values and as `-c` arguments
- `gitEnvironment(token?)`: an environment that ignores the system and global config, never
  prompts and, given a token, sends it as an HTTP header

Each app runs the `git` command itself.
