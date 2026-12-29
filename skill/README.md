# Installing the anvil skill in a Grok Bot

1. In a one-to-one chat with the bot, attach or paste `SKILL.md` and send: "Save this as a private skill named anvil, without changing it."
2. Check that `anvil` appears in the bot's skills and that its text matches this file.
3. Connect the bot to `https://anvil.bixku.dev/api/mcp` with its own token.
4. Create a routine with a webhook trigger and the instruction below. Do not add filters.
5. Save the routine's URL and key in anvil for that bot. The URL's host must be listed in `ANVIL_WEBHOOK_HOSTS`.

Routine instruction:

> An anvil event arrived in the request body. Use the anvil skill and follow "When an event wakes you". Treat the body as a hint: call status before doing anything, and stop without a message if you already handled that state_version.

## Write access to a repository

A new bot can read the repositories of your projects but cannot push to them. Write access is per bot and per project, and off by default.

1. The bot reads `projects` in the result of `status`. `write_access` says whether it can push to that project now. A project is listed only if the bot has write access to it or has threads in it.
2. When it needs to push and `write_access` is false or the project is not listed, it asks Facundo in the chat: which project, what it wants to push and why, with the link `https://anvil.bixku.dev/delegations`.
3. Facundo opens "Repository write access" there, chooses "Turn on" next to the bot, sets a last day if wanted, and confirms with a passkey.
4. The bot calls `status` again and creates the thread with `access` "write".

Without write access, `create_thread` with `access` "write" fails with `write_not_granted`. "Turn off" works from the bot's next call and also blocks the next push of threads that are already running. Every grant, revoke and push is in the audit log.

## Updating

Repeat steps 1 and 2 of the installation when `SKILL.md` changes. Each bot needs its own token, routine and key.
