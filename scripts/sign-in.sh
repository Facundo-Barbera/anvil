#!/bin/bash
# Builds anvil for the user pool anvil-rehearsal and the database that `supabase start` left on this machine, and runs the check
# of the sign-in against it. What follows is the folder for the screenshots. See docs/e2e.md.
set -euo pipefail
cd "$(dirname "$0")/.."
setting() { jq -r ".$1" <<< "$database"; }
database="$(supabase status --output json --workdir "${DATABASE_FOLDER:-.}" 2> /dev/null)"
export PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres PGDATABASE=postgres PGPORT
PGPORT="$(sed -E 's#.*:([0-9]+)/.*#\1#' <<< "$(setting DB_URL)")"
export NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY SUPABASE_SECRET_KEY NEXT_PUBLIC_COGNITO_POOL
NEXT_PUBLIC_SUPABASE_URL="$(setting API_URL)"
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="$(setting PUBLISHABLE_KEY)"
SUPABASE_SECRET_KEY="$(setting SECRET_KEY)"
export DATABASE_URL
DATABASE_URL="$(setting DB_URL)"
NEXT_PUBLIC_COGNITO_POOL="$(aws cognito-idp list-user-pools --region us-east-1 --max-results 60 --query "UserPools[?Name=='anvil-rehearsal'].Id" --output text)"
# anvil only connects with all of them. These lead nowhere, so the check can start no machine.
for name in CLAUDE_TOKEN_ROLE_ARN CLAUDE_TOKEN_SECRET_ARN SECRETS_ROLE_ARN THREAD_STORAGE_ROLE_ARN FILES_BUCKET MACHINES_NAME; do
  export "ANVIL_AWS_$name=rehearsal"
done
export ANVIL_AWS_BACKEND_URL=http://127.0.0.1:3201 ANVIL_WORKER_TICKET_KEY="$(openssl rand -hex 32)" ANVIL_WORKER_RELEASE_URL=https://anvil.test/worker ANVIL_WORKER_RELEASE_SHA256=rehearsal

npx turbo run build --filter=web --output-logs=errors-only
node scripts/sign-in.mjs "$@"
