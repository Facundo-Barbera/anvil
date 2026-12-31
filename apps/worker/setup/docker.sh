#!/bin/bash
set -euo pipefail
# The machine that makes containers calls this with 077, and the user of Docker has to reach its programs.
umask 022

agent=anvil-agent
owner=anvil-docker
root=/opt/anvil-docker
socket=/run/anvil-docker/docker.sock
plugins=/usr/local/lib/docker/cli-plugins

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() {
  curl -fsSL --proto '=https' --retry 3 --max-time 300 -o "$work/$1" "$2"
  echo "$3  $work/$1" | sha256sum --check --quiet
}

static=https://download.docker.com/linux/static/stable/aarch64
github=https://github.com/docker
downloads=()
fetch docker.tgz "$static/docker-29.10.2.tgz" \
  99b00c61e432feedd1c723fb95c9d8b639e7d46948d527346764f467611d205f & downloads+=($!)
fetch rootless.tgz "$static/docker-rootless-extras-29.10.2.tgz" \
  9cdadfde2a77c27308ed06d0b610e9ddaf8b21449cb38f99f674020de91fc932 & downloads+=($!)
fetch docker-compose "$github/compose/releases/download/v5.8.1/docker-compose-linux-aarch64" \
  e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce & downloads+=($!)
fetch docker-buildx "$github/buildx/releases/download/v0.39.1/buildx-v0.39.1.linux-arm64" \
  05c88e0f9152825e609a1cdb391faf14d5f94d23d071eaecb87bae69d98da8b8 & downloads+=($!)

dnf install -y -q acl iproute iptables-nft passt procps-ng shadow-utils tar gzip util-linux
for download in "${downloads[@]}"; do wait "$download"; done

id "$agent" > /dev/null 2>&1 || useradd --create-home "$agent"
id "$owner" > /dev/null 2>&1 || useradd --create-home --home-dir "/var/lib/$owner" --shell /sbin/nologin "$owner"
for map in /etc/subuid /etc/subgid; do
  grep -q "^$owner:" "$map" 2> /dev/null || echo "$owner:1000000:65536" >> "$map"
done

install -d -m 0700 -o "$owner" -g "$owner" "/var/lib/$owner"
uid="$(id -u "$owner")"
loginctl enable-linger "$owner"

mkdir -p "$root" "$plugins"
tar -xzf "$work/docker.tgz" -C "$root" --strip-components=1 --no-same-owner
tar -xzf "$work/rootless.tgz" -C "$root" --strip-components=1 --no-same-owner
install -m 0755 "$root/docker" /usr/local/bin/docker
install -m 0755 "$work/docker-compose" "$work/docker-buildx" "$plugins"

workspace="/home/$agent/workspace"
install -d -o "$agent" -g "$agent" "$workspace"
setfacl -m "u:$owner:x" "/home/$agent"
setfacl -m "u:$owner:rwX,d:u:$owner:rwX,d:u:$agent:rwX" "$workspace"

cat > /etc/systemd/system/anvil-docker.service <<UNIT
[Unit]
Description=Docker for anvil threads, without root
After=network-online.target user@$uid.service
Wants=network-online.target
Requires=user@$uid.service

[Service]
Type=notify
NotifyAccess=all
User=$owner
Delegate=yes
RuntimeDirectory=anvil-docker
RuntimeDirectoryMode=0711
Environment=HOME=/var/lib/$owner XDG_RUNTIME_DIR=/run/user/$uid PATH=$root:/usr/sbin:/usr/bin:/sbin:/bin
Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus
Environment=DOCKERD_ROOTLESS_ROOTLESSKIT_NET=pasta
ExecStartPre=+/usr/sbin/iptables -I OUTPUT -d 169.254.169.254 -m owner --uid-owner $owner -j REJECT
ExecStopPost=-+/usr/sbin/iptables -D OUTPUT -d 169.254.169.254 -m owner --uid-owner $owner -j REJECT
ExecStart=$root/dockerd-rootless.sh --host=unix://$socket --data-root=/var/lib/$owner/data
ExecStartPost=+/usr/bin/chgrp $agent $socket
ExecStartPost=+/usr/bin/chmod 0660 $socket
TimeoutStartSec=120
Restart=on-failure
LimitNOFILE=1048576
LimitCORE=0

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now anvil-docker || {
  # The log of a container keeps its last 4000 bytes. The status and the end of the journal, which has the reason, fit in
  # them together.
  systemctl status --no-pager --full --lines=0 anvil-docker | head -c 1200 >&2 || true
  echo >&2
  journalctl --no-pager --output=cat --lines=30 -u anvil-docker | tail -c 2500 >&2 || true
  exit 1
}

as_agent() { (cd / && runuser -u "$agent" -- env HOME="/home/$agent" "$@"); }
as_agent docker context inspect anvil > /dev/null 2>&1 ||
  as_agent docker context create anvil --docker "host=unix://$socket" > /dev/null
as_agent docker context use anvil > /dev/null
