# packages/protocol

`@anvil/protocol` holds the types and constants that the web app, worker, publisher, infra and recipes share, so both sides of each exchange agree.

Read first, in `packages/protocol/src/`:

- `worker.ts`: what a worker is granted for a turn or a save, what it reports back, and storage keys.
- `machines.ts`: machine requests and replies, the cleanup tick, instance types, prices and tags.
- `publisher.ts`: publish and repository-change requests, their results and error codes.
