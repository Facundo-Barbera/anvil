#!/bin/bash
set -euo pipefail

account=800407728644
region=us-east-1
role="arn:aws:iam::$account:role/cdk-hnb659fds-lookup-role-$account-$region"

deployer=("AWS_ACCESS_KEY_ID=$AWS_ACCESS_KEY_ID" "AWS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY"
  "AWS_SESSION_TOKEN=$AWS_SESSION_TOKEN")
read -r AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN < <(
  aws sts assume-role --role-arn "$role" --role-session-name anvil-release \
    --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text
)
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_REGION="$region"

stack="$(aws cloudformation describe-stacks --stack-name Anvil \
  --query 'Stacks[0].Outputs' --output json | jq -c 'map({(.OutputKey): .OutputValue}) | add')"
echo "stack=$stack" >> "$GITHUB_OUTPUT"

stages() {
  aws secretsmanager describe-secret --secret-id "$(jq -r ".$1" <<< "$stack")" --output json |
    jq -r '[(.VersionIdsToStages // {})[][]] | join(" ")'
}

missing_secrets() {
  [[ "$(stages ClaudeTokenSecret)" == *AWSCURRENT* ]] || echo "Claude token"
  [ "$(aws ssm describe-parameters --parameter-filters Key=Name,Values=/anvil/sweeper-token \
    --query 'length(Parameters)' --output text)" = 1 ] || echo "sweeper token"
}

deadline=$((SECONDS + 30 * 60))
told=""
while missing="$(missing_secrets | paste -sd , -)" && [ -n "$missing" ]; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::Not stored in AWS after 30 minutes: $missing. Store it as docs/deploy.md shows and run Release again"
    exit 1
  fi
  if [ "$missing" != "$told" ]; then
    echo "::notice::Waiting up to 30 minutes for: $missing. Store it as docs/deploy.md shows and the release goes on by itself"
    told="$missing"
  fi
  sleep 15
done

env "${deployer[@]}" infra/scripts/build-images.sh \
  "$(jq -r .MachinesSubnet <<< "$stack")" "$(jq -r .MachinesSecurityGroup <<< "$stack")" ||
  echo "::warning::The machine images were not updated, so new machines install what is missing and start slower"
