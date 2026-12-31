# Glossary

- **Thread**: a conversation with an agent about one piece of work in a project, which starts with a message and goes on with each new one. See [the README](../README.md#threads-in-the-browser).
- **Turn**: one round of work in a thread, which runs the steps of its [workflow file](workflow.md) after a message, or continues them after an approval, and ends when the thread finishes, fails, is stopped or waits for a person.
- **Machine**: the EC2 computer where the worker runs Claude Code for a thread; it is saved and stopped when idle after a turn, and a follow-up starts it again. See [the README](../README.md#machines).
- **Recipe**: a script, stored as data with its versions, that runs threads, code and waits in order; on screen it is called a flow. See [recipes](recipes.md).
- **Artifact**: a file or folder that anvil keeps from the work of a thread or a recipe step, such as a report or a screenshot; the `artifacts` of the [workflow file](workflow.md) are kept after each turn, and `save_artifacts` keeps files at once.
