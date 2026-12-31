#!/bin/bash
# PostgreSQL 17 for the commands of a thread, only on localhost and without a password. Its data is on the disk of the
# machine and goes with it.
set -euo pipefail

data=/var/lib/pgsql/data
dnf install -y -q postgresql17-server
if [ ! -e "$data/PG_VERSION" ]; then
  install -d -m 0700 -o postgres -g postgres "$data"
  (cd / && runuser -u postgres -- initdb --pgdata="$data" --encoding=UTF8 --locale=C.UTF-8 --auth=trust > /dev/null)
fi
# Its superuser runs programs, so its user must not reach the role of the machine either.
mkdir -p /etc/systemd/system/postgresql.service.d
cat > /etc/systemd/system/postgresql.service.d/anvil.conf <<'UNIT'
[Service]
ExecStartPre=+/usr/sbin/iptables -I OUTPUT -d 169.254.169.254 -m owner --uid-owner postgres -j REJECT
ExecStopPost=-+/usr/sbin/iptables -D OUTPUT -d 169.254.169.254 -m owner --uid-owner postgres -j REJECT
UNIT
systemctl daemon-reload
systemctl enable --now postgresql
