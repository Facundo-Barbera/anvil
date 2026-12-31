# packages/protocol

The messages and names that two parts of anvil must agree on: web, the worker, the publisher and infra.
It is mostly types, with a few constants and small helpers. Import it from `@anvil/protocol`.

Read first, in `packages/protocol/src`:
- `worker.ts`: what a machine gets for a turn, and what it reports back
- `machines.ts`: starting, stopping and watching the machines of threads
- `publisher.ts`: what the publisher is asked to do on GitHub, and its answers
