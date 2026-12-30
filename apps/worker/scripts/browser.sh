#!/bin/bash
# Chromium and the command browse: a tool for the agent. The worker never uses them and starts without them.
set -euo pipefail
umask 022

version=1.66.1
home=/opt/browser
mkdir -p "$home"
install -m 0644 "$(dirname "$0")/browse.mjs" "$home"
[ "$(cat "$home/.version" 2> /dev/null)" != "$version" ] || exit 0

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL --proto '=https' --retry 3 --max-time 300 -o "$work/playwright.tgz" \
  "https://registry.npmjs.org/playwright-core/-/playwright-core-$version.tgz"
echo "278b23535e0c0047aba3e773dc6733320afcc029d045664ee56b6e0d272ec743  $work/playwright.tgz" | sha256sum --check --quiet
dnf install -y -q alsa-lib at-spi2-atk at-spi2-core atk dejavu-sans-fonts gzip libX11 libXcomposite libXdamage \
  libXext libXfixes libXrandr libxcb libxkbcommon mesa-libgbm nspr nss tar

rm -rf "$home/node_modules" "$home/browsers"
mkdir -p "$home/node_modules/playwright-core"
tar -xzf "$work/playwright.tgz" -C "$home/node_modules/playwright-core" --strip-components=1 --no-same-owner
HOME="$work" PLAYWRIGHT_BROWSERS_PATH="$home/browsers" \
  timeout 300 node "$home/node_modules/playwright-core/cli.js" install chromium-headless-shell > /dev/null
chmod -R go=rX "$home"

cat > /usr/local/bin/browse <<'COMMAND'
#!/bin/bash
PLAYWRIGHT_BROWSERS_PATH=/opt/browser/browsers exec node /opt/browser/browse.mjs "$@"
COMMAND
chmod 0755 /usr/local/bin/browse
echo "$version" > "$home/.version"
