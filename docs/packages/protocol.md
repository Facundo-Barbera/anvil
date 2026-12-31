# packages/protocol

The messages and names that two parts of anvil must agree on: the website, the worker, the publisher, the machines function and the database. It is mostly types, with a few shared constants and small helpers. If only one part needs something, it does not go here.

Read first, in `packages/protocol/src`:

1. `worker.ts`: what a machine gets for a turn (`TurnGrant`), its heartbeats, and how it reports the end (`FinishReport`).
2. `machines.ts`: the types and prices of machines, and the requests that start, stop and review them.
3. `publisher.ts`: what the publisher can be asked to do on GitHub, and its answers.
