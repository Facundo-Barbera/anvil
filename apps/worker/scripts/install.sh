#!/bin/bash
set -euo pipefail

mapfile -t packages < "$(dirname "$0")/packages.txt"
rpm -q "${packages[@]}" > /dev/null ||
  dnf install -y -q "${packages[@]}"
id anvil-agent > /dev/null 2>&1 || useradd --create-home anvil-agent
chown -R root:root /opt/anvil
chmod -R u=rwX,go=rX /opt/anvil
bash "$(dirname "$0")/browser.sh" || echo "Chromium was not installed. The worker does not need it." >&2

cat > /etc/systemd/system/anvil-worker.service <<'UNIT'
[Unit]
Description=anvil worker
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
ExecStartPre=/usr/sbin/iptables -I OUTPUT -d 169.254.169.254 -m owner --uid-owner anvil-agent -j REJECT
ExecStart=/usr/bin/node /opt/anvil/dist/src/main.js
ExecStopPost=/usr/bin/node /opt/anvil/dist/src/last-words.js
Restart=no
OOMPolicy=continue
LimitCORE=0
UNIT

systemctl daemon-reload
