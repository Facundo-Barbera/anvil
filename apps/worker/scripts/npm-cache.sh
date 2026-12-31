#!/bin/bash
# Fills the npm cache of the agent with what anvil depends on, so that a new machine downloads little. Only the machine
# images run it. Any other machine starts sooner without it.
set -euo pipefail

cd /home/anvil-agent
node -e '
  const fits = (wanted, own) => !wanted || wanted.includes(own);
  const { packages } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const found = Object.values(packages).filter(({ resolved, os, cpu, libc }) =>
    resolved?.startsWith("https:") && fits(os, process.platform) && fits(cpu, process.arch) && fits(libc, "glibc"));
  console.log([...new Set(found.map(({ resolved }) => resolved))].join("\n"));
' "$(dirname "$0")/../package-lock.json" |
  runuser -u anvil-agent -- env HOME=/home/anvil-agent xargs -n 100 npm cache add
