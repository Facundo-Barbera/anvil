# packages/git

How the worker and the publisher run Git, so that both do it the same way.

- `IDENTITY` and `COMMITTER`: the name and email anvil commits with, as values and as `-c` arguments
- `gitEnvironment(token?)`: the environment for a Git process. It ignores system and global
  config, never prompts, and sends the token, if given, as an HTTP header
