# anvil

anvil is a lightweight, MCP-first software factory. Its core is an MCP server that agents use to create tasks, review HTML implementation plans, approve them, and collect artifacts; the web UI is a thin view over the same API.

## Run

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill it in. `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` also work in place of the newer key names.
3. `npm run dev`

`npm run check` runs the type check, lint and build. Passkeys are tied to `anvil.bixku.dev` and do not work on localhost with the production Supabase project.

Pushing never deploys. `npm run deploy` does.

## Repository access

A GitHub App gives threads access to chosen repositories. The machine only ever gets a one-hour, read-only token for one repository. When a thread has write access, a trusted Lambda (`lib/github/action`) pushes the commits the machine saved, and opens a pull request only if whoever requested the thread asked for one. It never pushes to the default branch and never overwrites history.

1. Create a private GitHub App with repository permissions Contents (read and write) and Pull requests (read and write), and no webhook.
2. Install it on the chosen repositories only.
3. After the infrastructure is deployed, store `{"appId": "...", "privateKey": "..."}` in the `AppSecret` secret.

`npm run e2e:repo-access` checks the access rules against a local GitHub stand-in with real git. It needs no account.
