# packages/protocol

The messages, names and prices that two parts of anvil must agree on: the website, the worker, the publisher and infra.
It is mostly types and constants, with a few small helpers, and everything is exported from `src/index.ts`. Read first:

1. `src/worker.ts`: what the website and the worker on a machine send each other, from the grant of a turn to its report
2. `src/machines.ts`: what the website and the machines function say about EC2 machines, with their tags and prices
3. `src/publisher.ts`: what the publisher is asked to write to GitHub, and its errors
4. `src/environment.ts` and `src/servers.ts`: what `.anvil/environment.yml` sets up, and the dev servers on Fargate
