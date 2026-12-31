#!/bin/bash
# Makes the container of a dev server: Amazon Linux 2023 with the packages and tools of a machine, and what
# .anvil/environment.yml asks for. Arguments: the name of the container and, for a project that has one, the key of its
# template and a link to it. Docker runs it with more rights than usual, because the setup of the project gets a namespace
# of its own there too.
set -euo pipefail

name="$1"
key="${2:-}"
url="${3:-}"
scripts="$(cd "$(dirname "$0")" && pwd)"

container="$(docker run -d --privileged public.ecr.aws/amazonlinux/amazonlinux:2023 sleep infinity)"
trap 'docker rm -f "$container" > /dev/null' EXIT
inside() { docker exec "$container" "$@"; }

inside mkdir -p /opt/anvil-build
docker cp -q "$scripts/." "$container:/opt/anvil-build"
inside bash -c '
  set -euo pipefail
  mapfile -t packages < /opt/anvil-build/packages.txt
  dnf install -y -q "${packages[@]}"
  useradd --create-home anvil-agent
  bash /opt/anvil-build/tools.sh
'
if [ -n "$key" ]; then
  if ! inside bash /opt/anvil-build/apply-environment.sh "$key" "$url"; then
    inside cat /var/log/anvil-environment.log
    exit 1
  fi
fi
inside bash -c 'dnf clean all > /dev/null; rm -rf /opt/anvil-build /var/log/anvil-environment.log /var/cache/dnf /tmp/* /var/tmp/*'
docker commit --change 'CMD ["/bin/bash"]' "$container" "$name" > /dev/null
