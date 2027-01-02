# packages/git

How the worker and the publisher run Git, so that both do it the same way:

- the identity that anvil commits with
- an environment that ignores the machine's Git settings, never prompts and,
  given a token, signs in to the remote with it
