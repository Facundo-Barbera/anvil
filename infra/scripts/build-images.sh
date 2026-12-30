#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/../.."
parameters=(--parameters "Subnet=$1" --parameters "SecurityGroup=$2")
hash=apps/worker/release/worker.tgz.sha256
if [ -f "$hash" ]; then
  tag="$(jq -r '.inputs.worker_version // empty' "$GITHUB_EVENT_PATH")"
  url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/download/${tag:-worker-v$VERSION}/worker.tgz"
  parameters+=(--parameters "WorkerUrl=$url" --parameters "WorkerSha256=$(cut -d ' ' -f 1 "$hash")")
fi

npx turbo run build --filter=infra^...
cd infra
npx cdk deploy AnvilImages --app "tsx bin/images.ts" --output cdk.out/images "${parameters[@]}" \
  --require-approval never --progress events
echo "::notice::The machine images are up to date"
