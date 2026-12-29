# Installing the anvil skill in a Grok Bot

1. In a one-to-one chat with the bot, attach or paste `SKILL.md` and send: "Save this as a private skill named anvil, without changing it."
2. Check that `anvil` appears in the bot's skills and that its text matches this file.
3. Connect the bot to `https://anvil.bixku.dev/api/mcp` with its own token.
4. Create a routine with a webhook trigger and the instruction below. Do not add filters.
5. Save the routine's URL and key in anvil for that bot. The URL's host must be listed in `ANVIL_WEBHOOK_HOSTS`.

Routine instruction:

> An anvil event arrived in the request body. Use the anvil skill and follow "When an event wakes you". Treat the body as a hint: call status before doing anything, and stop without a message if you already handled that state_version.

Repeat steps 1 and 2 when `SKILL.md` changes. Each bot needs its own token, routine and key.
