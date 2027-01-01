# packages/protocol

The messages, names and limits that two parts of anvil must agree on. The apps, infra, packages/recipes and packages/turbo-cache import it, so a change here can reach all of them.

Read these first, in packages/protocol/src:
- `worker.ts`: what the website and the worker on a machine tell each other, from the grant of a turn to its report
- `machines.ts`: what the website and the machines function ask and answer, and the types of machines
- `publisher.ts`: what the publisher, the only code that writes to GitHub, is asked and answers
- `environment.ts`: what `.anvil/environment.yml` becomes, which the others use
