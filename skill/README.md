# Installing the anvil skill in a Grok Bot

1. In a one-to-one chat with the bot, attach or paste `SKILL.md` and send: "Save this as a private skill named anvil, without changing it."
2. Check that `anvil` appears in the bot's skills and that its text matches this file.
3. Connect the bot to `https://anvil.bixku.dev/api/mcp` with its own token.

## Waking the bot with events

1. The host of the endpoint must be in `WEBHOOK_HOSTS` of `.github/workflows/release.yml`, or that must be `*` for any public host. A change there on `main` is released by itself. `ANVIL_WEBHOOK_SEALING_KEY` must be set in Vercel, and a change there needs `Release` with `force_all`.
2. Create a routine that starts from a webhook in the bot's app and copy its URL and key. Any https endpoint that accepts a JSON `POST` works too.
3. Ask the bot to call `register_webhook` with `url` and, if the endpoint needs a key, `auth_header`: `{"url": "https://<host>/<path>", "auth_header": "Bearer <key>"}`. anvil stores the key encrypted and never shows it again. The result has a `signing_secret`: have the bot save it directly to a secret store, not in the chat or a log. `rotate_webhook_secret` replaces it. A bot that runs in several places registers one endpoint for each, with a `name`, and each gets every event.
4. Check it on `https://anvil.bixku.dev/settings/tokens`, in "Webhooks" on the bot's card. It shows each address and the events that were not delivered to it, and "Remove" turns that one off.

Each bot has one endpoint, and registering again replaces it. Until it has one, ask the bot to call `status` when you want news.

## Write access to a repository

A new bot can read the repositories of your projects but cannot push to them. Write access is per bot and per project, and off by default.

1. The bot calls `list_projects`. `write_access` says whether it can push to that project now.
2. When it needs to push and `write_access` is false, it asks the owner in the chat: which project, what it wants to push and why, with the link `https://anvil.bixku.dev/settings/write`.
3. The owner opens "Write access" there, chooses "Turn on" next to the bot, sets a last day if wanted, and confirms with a passkey.
4. The bot calls `list_projects` again and creates the thread with `access` "write".

Without write access, `create_thread` with `access` "write" fails with `write_not_granted`. "Turn off" works from the bot's next call and also blocks the next push of threads that are already running. Every grant, revoke and push is in the audit log.

## Updating

Repeat steps 1 and 2 of the installation when `SKILL.md` changes. Each bot needs its own token: from Settings, or from another bot with `issue_bot_token`: one with write access to the project, or one with write access to anvil if the bot can already use the project.
