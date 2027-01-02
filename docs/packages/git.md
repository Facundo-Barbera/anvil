# packages/git

How the worker and the publisher run Git, in one place (`@anvil/git`).

- `IDENTITY`: the name and email that anvil commits with.
- `COMMITTER`: the same identity as `-c` arguments of a Git command.
- `gitEnvironment(token?)`: the variables a Git command gets. No system or
  global config, no prompt, English output. With a token, it signs in over HTTP.
