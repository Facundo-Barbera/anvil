# packages/protocol

The types and constants that anvil's parts share when they talk to each other: the web app, worker, publisher and infra.

Read first, in `packages/protocol/src/`:

1. `worker.ts`: what a worker is granted for a turn, and what it reports back.
2. `machines.ts`: requests to start, stop and delete machines, the periodic tick, and machine tags.
3. `publisher.ts`: requests to publish commits and change repositories, and their errors.
