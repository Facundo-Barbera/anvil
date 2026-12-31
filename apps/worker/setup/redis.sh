#!/bin/bash
# Redis for the commands of a thread. The file of the package listens only on localhost.
set -euo pipefail

dnf install -y -q redis6
# It loads modules, so its user must not reach the role of the machine either.
mkdir -p /etc/systemd/system/redis6.service.d
cat > /etc/systemd/system/redis6.service.d/anvil.conf <<'UNIT'
[Service]
ExecStartPre=+/usr/sbin/iptables -I OUTPUT -d 169.254.169.254 -m owner --uid-owner redis6 -j REJECT
ExecStopPost=-+/usr/sbin/iptables -D OUTPUT -d 169.254.169.254 -m owner --uid-owner redis6 -j REJECT
UNIT
systemctl daemon-reload
systemctl enable --now redis6
