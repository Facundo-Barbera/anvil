# Glossary

- **Thread**: one conversation in which an agent works on a task, on a machine of its own.
- **Turn**: one round of work in a thread, started by a message or an approval, after which the machine is saved and stopped.
- **Machine**: the EC2 computer a thread runs on, with the worker, Git, Node.js and Claude.
- **Recipe**: a versioned script that runs threads, code and waits in order.
- **Artifact**: a file or folder kept after a turn of a thread.
