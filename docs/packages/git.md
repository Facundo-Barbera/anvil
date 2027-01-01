# packages/git

`@anvil/git` holds what the worker and the publisher share to run Git:

- `gitEnvironment(token?)`: the environment for Git, without system or global
  config and without prompts. A token is sent as an HTTP header.
- `IDENTITY`: the name and email of anvil.
- `COMMITTER`: the same identity, as `-c` arguments for Git.
