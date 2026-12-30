import type { Boot } from "@anvil/protocol";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

export const installRelease = ({ url, sha256 }: Boot["release"]) => `curl -fsSL --proto '=https' --retry 3 --max-time 300 -o /run/anvil/worker.tgz ${quote(url)}
echo ${quote(`${sha256}  /run/anvil/worker.tgz`)} | sha256sum --check --quiet
umask 022
rm -rf /opt/anvil
mkdir -p /opt/anvil
tar -xzf /run/anvil/worker.tgz -C /opt/anvil --no-same-owner
rm /run/anvil/worker.tgz
/opt/anvil/scripts/install.sh
echo ${quote(sha256)} > /opt/anvil/.release`;

function script({ url, code, release }: Boot) {
  if (!/^[0-9a-f]{64}$/.test(release.sha256)) throw new Error("The worker release needs a SHA-256");
  if (![url, release.url].every((address) => new URL(address).protocol === "https:")) {
    throw new Error("Machines only use HTTPS");
  }

  return `#!/bin/bash
set -euo pipefail
umask 077
leave() {
  printf 'header = "Authorization: Bearer %s"\\n' ${quote(code)} | curl --config - -sS --retry 3 --max-time 30 \\
    -H 'Content-Type: application/json' -d '{"message":"The machine could not be prepared"}' \\
    ${quote(new URL("/api/worker/leave", url).href)} || true
}
trap leave ERR
mkdir -p /run/anvil
printf '%s' ${quote(JSON.stringify({ url, code }))} > /run/anvil/boot.json
if [ "$(cat /opt/anvil/.release 2> /dev/null)" != ${quote(release.sha256)} ]; then
${installRelease(release)}
else
  /opt/anvil/scripts/warm.sh &
fi
if findmnt -n -t tmpfs /tmp > /dev/null; then
  umount -l /tmp || true
  systemd-tmpfiles --create --boot --prefix=/tmp || true
fi
systemctl start --no-block anvil-worker
`;
}

export function userData(boot: Boot) {
  const boundary = "anvil-boot";
  const part = (type: string, body: string) =>
    `--${boundary}\nContent-Type: ${type}; charset="utf-8"\nMIME-Version: 1.0\n\n${body}\n`;
  return [
    `Content-Type: multipart/mixed; boundary="${boundary}"\nMIME-Version: 1.0\n\n`,
    part("text/cloud-config", "#cloud-config\ncloud_final_modules:\n- [scripts-user, always]"),
    part("text/x-shellscript", script(boot)),
    `--${boundary}--\n`,
  ].join("");
}
