#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
npm run build
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp package.json package-lock.json "$stage"
cp -R dist scripts "$stage"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=linux --cpu=arm64 --libc=glibc)
mkdir -p release
COPYFILE_DISABLE=1 tar -czf release/worker.tgz -C "$stage" .
shasum -a 256 release/worker.tgz
