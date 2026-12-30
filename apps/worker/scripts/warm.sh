#!/bin/bash
set -euo pipefail

for file in /usr/lib64/libnode.so.* /opt/anvil/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64/claude; do
  seq 0 8 "$(($(stat -Lc %s "$file") >> 20))" |
    xargs -P 16 -I{} dd if="$file" of=/dev/null bs=1M count=8 skip={} status=none
done
