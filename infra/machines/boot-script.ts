import type { Boot, WantedTemplate } from "@anvil/protocol";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const fetchRelease = ({ url, sha256 }: Boot["release"]) => `curl -fsSL --proto '=https' --retry 3 --max-time 300 -o /run/anvil/worker.tgz ${quote(url)}
echo ${quote(`${sha256}  /run/anvil/worker.tgz`)} | sha256sum --check --quiet
umask 022
rm -rf /opt/anvil
mkdir -p /opt/anvil
tar -xzf /run/anvil/worker.tgz -C /opt/anvil --no-same-owner
rm /run/anvil/worker.tgz`;

export const installRelease = (release: Boot["release"]) => `${fetchRelease(release)}
/opt/anvil/scripts/install.sh
echo ${quote(release.sha256)} > /opt/anvil/.release`;

// Without a setup to report about it says nothing. It never stops the script, and the key is no argument of a command.
function reporting(setup: Boot["setup"]) {
  if (!setup) return "report() { :; }";
  const address = new URL("/rest/v1/rpc/report_setup", setup.url);
  if (address.protocol !== "https:") throw new Error("Machines only use HTTPS");
  return `report() {
  printf '{"p_key":"%s","p_steps":[%s],"p_over":%s}' ${quote(setup.key)} "$1" "\${2:-false}" | curl -sS --retry 3 --max-time 10 -o /dev/null \\
    -H 'Content-Type: application/json' -H ${quote(`apikey: ${setup.apikey}`)} --data-binary @- ${quote(address.href)} > /dev/null 2>&1 || true
}`;
}

const reportFailure = `report "{\\"step\\":\\"worker\\",\\"state\\":\\"failed\\",\\"began\\":0,\\"ended\\":0,\\"note\\":\\"Could not $doing (exit code $status)\\"}" true`;
const loading = (note: string) => `{"step":"worker","state":"running","began":0,"note":"${note}"}`;

export function bootScript({ url, code, release, setup }: Boot) {
  if (!/^[0-9a-f]{64}$/.test(release.sha256)) throw new Error("The worker release needs a SHA-256");
  if (![url, release.url].every((address) => new URL(address).protocol === "https:")) {
    throw new Error("Machines only use HTTPS");
  }

  return `#!/bin/bash
set -euo pipefail
umask 077
${reporting(setup)}
leave() {
  local status=$?
  ${reportFailure}
  printf 'header = "Authorization: Bearer %s"\\n' ${quote(code)} | curl --config - -sS --retry 3 --max-time 30 \\
    -H 'Content-Type: application/json' -d '{"message":"The machine could not be prepared"}' \\
    ${quote(new URL("/api/worker/leave", url).href)} || true
}
doing='prepare the machine'
trap leave ERR
# The seconds since the kernel started, as milliseconds.
read -r up _ < /proc/uptime
up="\${up/./}0"
booted="{\\"step\\":\\"start\\",\\"state\\":\\"done\\",\\"began\\":$up,\\"ended\\":$up},{\\"step\\":\\"boot\\",\\"state\\":\\"done\\",\\"began\\":$up,\\"ended\\":0}"
mkdir -p /run/anvil
printf '%s' ${quote(JSON.stringify({ url, code, setup }))} > /run/anvil/boot.json
if [ "$(cat /opt/anvil/.release 2> /dev/null)" != ${quote(release.sha256)} ]; then
report "$booted,"${quote(loading("This release was not on the machine yet, so it is installed now"))} &
doing='install the worker'
${installRelease(release)}
else
  report "$booted,"${quote(loading("Already on the machine, so nothing is installed"))} &
  /opt/anvil/scripts/warm.sh &
fi
if findmnt -n -t tmpfs /tmp > /dev/null; then
  umount -l /tmp || true
  systemd-tmpfiles --create --boot --prefix=/tmp || true
fi
systemctl start --no-block anvil-worker
`;
}

// Makes the disk of a machine ready to be an image, and turns it off. It has no role and no secrets, and the setup of the
// project cannot read the links, because it reaches neither this script nor the metadata. Its result is what counts: a
// machine that is off without one has failed.
export const buildScript = ({ key, url, resultUrl }: Pick<WantedTemplate, "key" | "url" | "resultUrl">) => `#!/bin/bash
set -uo pipefail
umask 077
trap 'systemctl poweroff' EXIT
iptables -I OUTPUT -d 169.254.169.254 -m owner --uid-owner anvil-agent -j REJECT || exit 1
mkdir -p /run/anvil
ok=false
/opt/anvil/scripts/apply-environment.sh ${quote(key)} ${quote(url)} && ok=true
jq -n --argjson ok "$ok" --arg log "$(tail -c 4000 /var/log/anvil-environment.log)" '{ok: $ok, log: $log}' > /run/anvil/result.json
curl -fsS --proto '=https' --retry 3 --max-time 60 -o /dev/null -T /run/anvil/result.json ${quote(resultUrl)} || exit 1
dnf clean all > /dev/null
rm -rf /tmp/* /var/tmp/* /home/anvil-agent/workspace /var/lib/cloud /var/lib/amazon/ssm /var/log/journal/* /var/log/cloud-init* \
  /var/log/anvil-environment.log /etc/ssh/ssh_host_* /root/.bash_history
truncate -s 0 /etc/machine-id
sync
`;

// Makes a container for dev servers, sends it to the registry and turns the machine off. Its role can only do that, and
// nothing of the project reaches it: the setup runs in the container, without root.
export const containerBuildScript = (image: string, template: { key: string; url: string } | null, resultUrl: string) => `#!/bin/bash
set -uo pipefail
umask 077
trap 'systemctl poweroff' EXIT
iptables -I OUTPUT -d 169.254.169.254 -m owner --uid-owner anvil-agent -j REJECT || exit 1
mkdir -p /run/anvil
log=/run/anvil/container.log
build() {
  set -e
  bash /opt/anvil/dist/setup/docker.sh
  export DOCKER_HOST=unix:///run/anvil-docker/docker.sock HOME=/root
  bash /opt/anvil/scripts/build-container.sh ${quote(image)} ${template ? `${quote(template.key)} ${quote(template.url)}` : ""}
  aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin ${quote(image.split("/")[0]!)} 2> /dev/null
  docker push -q ${quote(image)}
}
(build) > "$log" 2>&1
[ $? -eq 0 ] && ok=true || ok=false
jq -n --argjson ok "$ok" --arg log "$(tail -c 4000 "$log")" '{ok: $ok, log: $log}' > /run/anvil/result.json
curl -fsS --proto '=https' --retry 3 --max-time 60 -o /dev/null -T /run/anvil/result.json ${quote(resultUrl)}
`;

// What a dev server runs first: the worker release has its program, so the container does not have to be made again for
// a new one.
export const serverScript = ({ release, setup }: Boot) => `set -euo pipefail
umask 077
${reporting(setup)}
leave() {
  local status=$?
  ${reportFailure}
}
doing='download the worker'
trap leave ERR
report ${quote(loading("Downloaded for each start, because the container does not have it"))} &
mkdir -p /run/anvil
${fetchRelease(release)}
exec node /opt/anvil/dist/src/dev-server.js`;

export function userData(script: string) {
  const boundary = "anvil-boot";
  const part = (type: string, body: string) =>
    `--${boundary}\nContent-Type: ${type}; charset="utf-8"\nMIME-Version: 1.0\n\n${body}\n`;
  return [
    `Content-Type: multipart/mixed; boundary="${boundary}"\nMIME-Version: 1.0\n\n`,
    part("text/cloud-config", "#cloud-config\ncloud_final_modules:\n- [scripts-user, always]"),
    part("text/x-shellscript", script),
    `--${boundary}--\n`,
  ].join("");
}
