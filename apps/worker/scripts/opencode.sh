#!/bin/bash
# OpenCode, for the threads that work with it. An image of a machine has it, and the worker runs this on one that lacks it.
set -euo pipefail
umask 022

version=2.7.0
sha256=15ed34ebf68256a86b808ccbd99d32e9ab654186487c06d8199acb662edb498a
home=/opt/opencode
[ "$(cat "$home/.version" 2> /dev/null)" != "$version" ] || exit 0

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL --proto '=https' --retry 3 --max-time 300 -o "$work/opencode.tgz" \
  "https://github.com/anomalyco/opencode/releases/download/v$version/opencode-linux-arm64.tar.gz"
echo "$sha256  $work/opencode.tgz" | sha256sum --check --quiet
mkdir -p "$home"
tar -xzf "$work/opencode.tgz" -C "$home" --no-same-owner opencode
chmod 755 "$home/opencode"
echo "$version" > "$home/.version"
