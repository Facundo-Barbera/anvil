#!/bin/bash
set -euo pipefail

# Needs the deploy role, and WORKER_URL and WORKER_SHA256 of the worker that new machines run.
cd "$(dirname "$0")/../.."
account=800407728644
export AWS_REGION=us-east-1

# Only the lookup role reads the outputs. The subshell keeps the deploy role for the rest.
stack="$(
  read -r AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN < <(
    aws sts assume-role --role-arn "arn:aws:iam::$account:role/cdk-hnb659fds-lookup-role-$account-$AWS_REGION" \
      --role-session-name anvil-images --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text
  )
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
  aws cloudformation describe-stacks --stack-name Anvil --query 'Stacks[0].Outputs' --output json
)"
output() {
  jq -er --arg key "$1" '.[] | select(.OutputKey == $key) | .OutputValue' <<< "$stack"
}
subnet="$(output MachinesSubnet)"
security_group="$(output MachinesSecurityGroup)"

npx turbo run build --filter=infra^...
cd infra
npx cdk deploy AnvilImages --app "tsx bin/images.ts" --output cdk.out/images \
  --parameters "Subnet=$subnet" --parameters "SecurityGroup=$security_group" \
  --parameters "WorkerUrl=$WORKER_URL" --parameters "WorkerSha256=$WORKER_SHA256" \
  --require-approval never --progress events
echo "::notice::The machine images are up to date"
