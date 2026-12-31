#!/bin/bash
# gh, bun and pnpm, which Amazon Linux does not package: tools for the agent. The worker starts without them. The build
# of a machine image runs this again, so that no image lacks one. An argument installs below that folder, not below /.
set -euo pipefail
umask 022

gh=2.108.0
bun=1.5.0
pnpm=12.31.0
root="${1:-}"
home="$root/opt/tools"
bin="$root/usr/local/bin"
versions="gh $gh, bun $bun, pnpm $pnpm"
[ "$(cat "$home/.version" 2> /dev/null)" != "$versions" ] || exit 0

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() {
  curl -fsSL --proto '=https' --retry 3 --max-time 300 -o "$work/$1" "https://github.com/$2"
  echo "$3  $work/$1" | sha256sum --check --quiet
}

fetch gh.tgz "cli/cli/releases/download/v$gh/gh_${gh}_linux_arm64.tar.gz" \
  46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02
fetch bun.zip "oven-sh/bun/releases/download/bun-v$bun/bun-linux-aarch64.zip" \
  24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159
fetch pnpm.tgz "pnpm/pnpm/releases/download/v$pnpm/pnpm-linux-arm64.tar.gz" \
  5bc2b54b4840527a9490445953c73c15613042f90a17a046aa80d01ea7677327

rm -rf "$home"
mkdir -p "$home/gh" "$home/pnpm" "$bin"
tar -xzf "$work/gh.tgz" -C "$home/gh" --strip-components=1 --no-same-owner
unzip -q -j "$work/bun.zip" -d "$home/bun"
tar -xzf "$work/pnpm.tgz" -C "$home/pnpm" --no-same-owner
chmod -R go=rX "$home"
ln -sfn "$home/gh/bin/gh" "$home/bun/bun" "$home/pnpm/pnpm" "$bin"
ln -sfn "$home/bun/bun" "$bin/bunx"
echo "$versions" > "$home/.version"
