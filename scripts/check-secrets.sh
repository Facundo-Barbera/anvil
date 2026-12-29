#!/bin/bash
set -euo pipefail

account=800407728644
region=us-east-1
role="arn:aws:iam::$account:role/cdk-hnb659fds-lookup-role-$account-$region"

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

missing=0
if [[ "$(stages ClaudeTokenSecret)" != *AWSCURRENT* ]]; then
  echo "::error::The Claude token is not stored in AWS"
  missing=1
fi
if [ "$(aws ssm describe-parameters --parameter-filters Key=Name,Values=/anvil/sweeper-token \
  --query 'length(Parameters)' --output text)" != 1 ]; then
  echo "::error::The sweeper token is not stored in AWS"
  missing=1
fi
if [ "$missing" = 1 ]; then
  echo "::error::Store it as docs/deploy.md shows, then choose Re-run failed jobs"
  exit 1
fi

if [[ "$(stages GitHubAppSecret)" == *AWSPREVIOUS* ]]; then
  echo "repositories=true" >> "$GITHUB_OUTPUT"
else
  echo "repositories=false" >> "$GITHUB_OUTPUT"
  echo "::warning::The GitHub App key is not stored, so anvil goes live without access to repositories"
fi
