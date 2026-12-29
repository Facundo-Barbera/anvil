import type { Profile } from "@/worker/src/protocol";

type BootInstructions = {
  url: string;
  code: string;
  release: { url: string; sha256: string };
  profile: Profile;
};

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

export function userData({ url, code, release, profile }: BootInstructions) {
  if (!/^[0-9a-f]{64}$/.test(release.sha256)) throw new Error("The worker release needs a SHA-256");
  if (new URL(release.url).protocol !== "https:") throw new Error("The worker release needs HTTPS");

  const setup = profile === "devserver" ? "bash /opt/anvil/dist/devserver/setup.sh\n" : "";

  return `#!/bin/bash
set -euo pipefail
trap 'shutdown -h now' ERR
umask 077
mkdir -p /run/anvil
printf '%s' ${quote(JSON.stringify({ url, code }))} > /run/anvil/boot.json
curl -fsSL --proto '=https' --retry 3 --max-time 300 -o /run/anvil/worker.tgz ${quote(release.url)}
echo ${quote(`${release.sha256}  /run/anvil/worker.tgz`)} | sha256sum --check --quiet
umask 022
rm -rf /opt/anvil
mkdir -p /opt/anvil
tar -xzf /run/anvil/worker.tgz -C /opt/anvil --no-same-owner
rm /run/anvil/worker.tgz
/opt/anvil/scripts/install.sh
${setup}systemctl start --no-block anvil-worker
`;
}
