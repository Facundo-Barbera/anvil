# packages/protocol

The messages and names that the website, the worker, the Lambdas and the database agree on, so each is defined once.
Change a shape here, then check every side that sends or reads it.

Read first, in `packages/protocol/src`:

1. `worker.ts`: what a turn is granted, and what the worker reports back.
2. `machines.ts`: starting, stopping and watching the machines.
3. `publisher.ts`: requests and replies for work on GitHub repositories.
