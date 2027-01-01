# packages/git

`@anvil/git` is how the worker (`apps/worker`) and the publisher (`apps/publisher`) run Git.

It holds the identity that commits as anvil (`IDENTITY`, and `COMMITTER` as `-c` arguments)
and `gitEnvironment(token?)`: an environment that ignores system and global Git config,
never prompts, and signs in with the token when one is given.
