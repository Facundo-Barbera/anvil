#!/bin/bash
set -euo pipefail

# Asks the publisher to tag $SOURCE as $1. Needs the role Anvil-github-release.
publisher="$(aws cloudformation describe-stacks --stack-name Anvil --output text \
  --query "Stacks[0].Outputs[?OutputKey=='GitHubActionName'].OutputValue")"
jq -n --arg tag "$1" '{action: "create-tag", caller: {system: "release"}, repository: env.GH_REPO, tag: $tag, commit: env.SOURCE}' \
  > "$RUNNER_TEMP/tag.json"
aws lambda invoke --function-name "$publisher" --cli-binary-format raw-in-base64-out \
  --payload "file://$RUNNER_TEMP/tag.json" "$RUNNER_TEMP/tagged.json" > /dev/null
if ! jq -e '.ok == true' "$RUNNER_TEMP/tagged.json" > /dev/null; then
  echo "::error::The publisher did not create the tag $1: $(jq -r '.message // .errorMessage // "no reason"' "$RUNNER_TEMP/tagged.json")"
  exit 1
fi
