# packages/protocol

The messages, names and prices that two parts of anvil must agree on: the website, the worker, the publisher and infra.
It is mostly types and constants, with a few small helpers, and everything is exported from `packages/protocol/src/index.ts`. Read first:

1. `packages/protocol/src/worker.ts`: what the website and the worker on a machine send each other, from the grant of a turn to its report
2. `packages/protocol/src/machines.ts`: what the website and the machines function say about EC2 machines, with their tags and prices
3. `packages/protocol/src/publisher.ts`: what the publisher is asked to write to GitHub, and its errors
4. `packages/protocol/src/environment.ts` and `packages/protocol/src/servers.ts`: what `.anvil/environment.yml` sets up, and the dev servers on Fargate
