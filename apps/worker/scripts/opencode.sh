#!/bin/bash
# OpenCode, the agent of the threads that choose it. Every machine image has it. A machine without an image gets it when such
# a thread starts, so that no other thread waits for it. An argument installs below that folder, not below /.
set -euo pipefail
umask 022

version=2.7.0
home="${1:-}/opt/opencode"
[ "$(cat "$home/.version" 2> /dev/null)" != "$version" ] || exit 0

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL --proto '=https' --retry 3 --max-time 300 -o "$work/opencode.tgz" \
  "https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-$version.tgz"
echo "c6ce12e19eb0f8fd62f2f6e9c711c468ffded55ab4c1e76dc1b44c034f8446e6  $work/opencode.tgz" | sha256sum --check --quiet
tar -xzf "$work/opencode.tgz" -C "$work" --no-same-owner package/bin/opencode
rm -rf "$home"
mkdir -p "$home"
install -m 0755 "$work/package/bin/opencode" "$home/opencode"
echo "$version" > "$home/.version"
