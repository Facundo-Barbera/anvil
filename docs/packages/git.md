# packages/git

How the worker and the publisher run Git, so both do it the same way.

- `IDENTITY`: the name and email anvil commits as
- `COMMITTER`: that identity as `-c` arguments for a git command
- `gitEnvironment(token?)`: environment that ignores the machine's system and
  global Git config, never prompts, and sends the token as a header if given
