# Working in anvil

## Rules
- One way to do each thing. Use the pattern that exists. If you
  replace it, remove the old one in the same commit.
- Delete before adding. Look for what the change makes unnecessary.
- No abstraction until two real callers need it.
- No code for later. Git remembers what you delete.
- No duplication between apps. If two need it, it goes in a package.
- Apps import packages. Packages never import apps. Apps never
  import each other.
- Screens use packages/ui. No Radix, shadcn or own copies in web.

## Where code goes
- apps/web: pages, and the routes that only pages ask, in one container on
  AWS. Who has no session gets a file or a redirect of next.config.ts.
  What goes on without a page is in apps/backend, and web only wakes it
  with wake of packages/server. The browser never asks the
  database. What a machine asks all the time goes to apps/backend with
  askDirect of packages/protocol
- apps/backend: the two functions on AWS: one answers MCP, machines, the
  GitHub proxy and webhooks of GitHub, and the other does the flows. CloudFront sends the public addresses on
- packages/server: what web and backend share, anything that asks the
  database. Always with database/client.ts, and every question says whose
  data it wants: nothing behind it checks that again
- apps/worker: what runs on a machine
- apps/publisher: the only code that writes to GitHub
- packages/protocol: messages and names two parts must agree on
- packages/recipes: the neutral engine and the helpers of scripts. The
  recipes are data in the database, never code here. The engine never
  reads a result. See docs/recipes.md
- packages/turbo-cache: the shared cache of turbo, for the worker and CI
- packages/git: how the worker and the publisher run Git
- packages/ui: every component (shadcn/ui on UI SDK and BiXKU tokens).
  Never edit tokens here. No data loading. The standard controls are in
  src/components/ui: add one with npx shadcn add in packages/ui, and
  give it the BiXKU look. No raw button, input or dialog anywhere else.
  Before using UI SDK, read node_modules/@ui-sdk/react/docs/llms.txt
- The agent of a browser can use these components (agent-bridge.tsx). Put
  data-agent-confirm on what only a person decides, and data-agent-secret
  or data-agent-hidden on what it must not read
- packages/config: TypeScript and lint settings
- scripts: checks and tools of production, with types and lint too
- infra: AWS resources. database/migrations: never edited once applied

## Testing in production
- Bots sign in as `e2e@anvil.bixku.dev`, never as the owner. See
  docs/e2e.md. Never print its token or cookies

## Files to keep
- Put reports and screenshots in artifacts/. anvil keeps them with the
  thread after each turn (.anvil/workflow.yml), and Git ignores them

## Before pushing
- npm run check, once: boundaries, types, lint, build and knip. It also prints
  sizes, which are information and never fail. Until then only the packages that
  changed, such as npx turbo run typecheck lint --filter=web
- No test suites. No secrets. No deploys outside the Release workflow
- A push to main deploys: Release starts when CI succeeds there. Verify
  runs once a day and by hand. See docs/deploy.md
