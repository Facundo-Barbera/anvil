# anvil

anvil is a lightweight, MCP-first software factory. Its core is an MCP server that agents use to create tasks, review HTML implementation plans, approve them, and collect artifacts; the web UI is a thin view over the same API.

## Run

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill it in. `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` also work in place of the newer key names.
3. `npm run dev`

`npm run check` runs the type check, lint and build. Passkeys are tied to `anvil.bixku.dev` and do not work on localhost with the production Supabase project.

Pushing never deploys. `npm run deploy` does.

## Webhooks and the skill

anvil tells a bot about its own threads through a Grok Bot routine. `ANVIL_WEBHOOK_HOSTS` is a comma-separated list of allowed hosts; when it is empty, nothing is sent. `ANVIL_WEBHOOK_SEALING_KEY` is 32 random bytes in base64 (`openssl rand -base64 32`). `ANVIL_SWEEPER_TOKEN` protects the retry tick.

`npm run e2e:webhooks` needs Docker and `openssl`. It uses its own temporary database and removes it afterwards. `skill/README.md` explains how to install the skill in a bot.
