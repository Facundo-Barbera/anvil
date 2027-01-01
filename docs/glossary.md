# Glossary

- **Thread**: a conversation with an agent that works on a task, in a project, and belongs to one person. See [Threads in the browser](../README.md#threads-in-the-browser).
- **Turn**: one round of work in a thread: a message starts it, the steps of the [workflow](workflow.md) run, and its artifacts are kept when it ends.
- **Machine**: the EC2 computer that a thread runs on, with the worker, Git, Node.js, Claude and what its [environment](environment.md) adds. It stops when idle and starts again with the same disk.
- **Recipe**: a script, stored in the database with its versions, that runs threads, code and waits in order. On screen it is called a flow. See [recipes](recipes.md).
- **Artifact**: a file, such as a report or a screenshot, that anvil keeps with its thread: after each turn if the [workflow](workflow.md) lists it in `artifacts`, or at once with `save_artifacts`.
