#!/usr/bin/env bash
# Waits until production has the commit in GITHUB_SHA, so that a check never looks at the version before it. A release that
# passed is not enough: one that found a newer commit deploys nothing. Fails when that commit is not going to get there.
set -euo pipefail

last() {
  gh run list --workflow "$1" --branch main --limit 50 --json conclusion,createdAt,event,headSha,updatedAt,url --jq "map(select($2))[0] // empty"
}

while :; do
  open="$(gh run list --branch main --limit 50 --json status,workflowName \
    --jq 'map(select(.status != "completed" and (.workflowName == "CI" or .workflowName == "Release"))) | length')"
  git fetch --quiet --force --tags origin main
  tag="$(git tag --contains "$GITHUB_SHA" --list 'release-*' --sort=version:refname | sed -n 1p)"
  if [ -n "$tag" ]; then
    echo "$tag deployed $GITHUB_SHA."
    exit 0
  fi
  if [ "$open" = 0 ]; then
    ci="$(last ci.yml '.conclusion == "success" and .event == "push"')"
    release="$(last release.yml '.conclusion != "skipped"')"
    # Right after CI, its release is not there yet.
    if jq -en --argjson ci "${ci:-null}" --argjson release "${release:-null}" '$release.createdAt >= $ci.updatedAt' > /dev/null; then
      if ! git merge-base --is-ancestor "$GITHUB_SHA" "$(jq -r .headSha <<< "$ci")"; then
        echo "::error::CI did not pass for $GITHUB_SHA, so production does not have it"
        exit 1
      fi
      if [ "$(jq -r .conclusion <<< "$release")" != success ]; then
        echo "::error::The release did not pass, so production does not have $GITHUB_SHA: $(jq -r .url <<< "$release")"
        exit 1
      fi
      echo "Nothing in $GITHUB_SHA had to be deployed."
      exit 0
    fi
  fi
  sleep 15
done
