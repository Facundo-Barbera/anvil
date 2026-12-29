#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
turbo run build --filter=worker
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
turbo prune worker --out-dir "$work/tree"
(cd "$work/tree" && npm ci --workspace=worker --omit=dev --ignore-scripts --no-audit --no-fund --os=linux --cpu=arm64 --libc=glibc)

if [ -e "$work/tree/apps/worker/node_modules" ]; then
  echo "The worker needs a dependency version that differs from the shared one" >&2
  exit 1
fi

stage="$work/stage"
mkdir "$stage"
mv "$work/tree/node_modules" "$stage"
rm -rf "$stage/node_modules/worker" "$stage/node_modules/@anvil"
mkdir -p "$stage/node_modules/@anvil/protocol"
cp -R ../../packages/protocol/package.json ../../packages/protocol/dist "$stage/node_modules/@anvil/protocol"
cp -R package.json dist scripts "$stage"
mkdir -p release
COPYFILE_DISABLE=1 tar -czf release/worker.tgz -C "$stage" .
shasum -a 256 release/worker.tgz
