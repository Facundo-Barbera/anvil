# anvil

anvil is a lightweight, MCP-first software factory. Its core is an MCP server that agents use to create tasks, review HTML implementation plans, approve them, and collect artifacts; the web UI is a thin view over the same API.

## Run

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill it in. `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` also work in place of the newer key names.
3. `npm run dev`

`npm run check` runs the type check, lint and build. Passkeys are tied to `anvil.bixku.dev` and do not work on localhost with the production Supabase project.

`npm run e2e:mcp` builds the app, starts it on a free port with a fake worker, drives `/api/mcp` with a real MCP client, and stops it. The fake worker keeps threads in memory, needs `ANVIL_FAKE_WORKER=1` and `ANVIL_FAKE_BOTS`, and never runs on Vercel. Until the real thread core is connected, `/api/mcp` answers 401 everywhere else.

Pushing never deploys. `npm run deploy` does.
