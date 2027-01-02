#!/bin/bash
# Builds anvil for the user pool anvil-rehearsal and the database that `bash database/fresh.sh anvil-sign-in 54322` makes here,
# and runs the check of the sign-in against it. What follows is the folder for the screenshots. See docs/e2e.md.
set -euo pipefail
cd "$(dirname "$0")/.."
export PGHOST=127.0.0.1 PGPORT=54322 PGUSER=postgres PGPASSWORD=postgres PGDATABASE=postgres
export DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE" NEXT_PUBLIC_COGNITO_POOL
NEXT_PUBLIC_COGNITO_POOL="$(aws cognito-idp list-user-pools --region us-east-1 --max-results 60 --query "UserPools[?Name=='anvil-rehearsal'].Id" --output text)"
# anvil only connects with all of them. These lead nowhere, so the check can start no machine.
for name in CLAUDE_TOKEN_ROLE_ARN CLAUDE_TOKEN_SECRET_ARN SECRETS_ROLE_ARN THREAD_STORAGE_ROLE_ARN FILES_BUCKET MACHINES_NAME; do
  export "ANVIL_AWS_$name=rehearsal"
done
# The check answers in place of the publisher, the only function that the website calls for a sign-in.
export ANVIL_AWS_GITHUB_ACTION_NAME=rehearsal AWS_ENDPOINT_URL_LAMBDA=http://127.0.0.1:3202
export ANVIL_AWS_BACKEND_URL=http://127.0.0.1:3201 ANVIL_WORKER_TICKET_KEY="$(openssl rand -hex 32)" ANVIL_WORKER_RELEASE_URL=https://anvil.test/worker ANVIL_WORKER_RELEASE_SHA256=rehearsal

npx turbo run build --filter=web --output-logs=errors-only
node scripts/sign-in.mjs "$@"
