# packages/git

How the worker and the publisher run Git, shared so that both do it the same way.

It holds anvil's commit identity and the environment Git runs in: a fixed locale,
no system or global config, no prompts and, when there is a token, its header.
