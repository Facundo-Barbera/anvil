# packages/git

`@anvil/git` is how the worker and the publisher run Git. It holds what both
have to agree on:

- `IDENTITY` and `COMMITTER`: the name and email anvil commits as
- `gitEnvironment(token?)`: an environment that ignores the system and global
  Git config, never prompts, and signs HTTP requests with the token if given
