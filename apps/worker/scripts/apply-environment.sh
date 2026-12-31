#!/bin/bash
# Puts what .anvil/environment.yml asks for on this machine: the machine of a thread, or the one that builds an image of
# it. Arguments: the key of the template and a link to it. A part that fails does not hold back the others. The log is in
# /var/log/anvil-environment.log, and the exit code says whether everything worked.
set -uo pipefail
umask 022

key="$1"
url="$2"
agent=anvil-agent
home="/home/$agent"
# Belongs to root, because it is in the PATH of the agent before the tools of anvil.
root=/opt/anvil-environment

(umask 077 && : > /var/log/anvil-environment.log)
exec > /var/log/anvil-environment.log 2>&1 < /dev/null

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
chmod 0711 "$work"
template="$work/template.json"
files="$work/files"
staged="$work/tools"

if ! curl -fsSL --proto '=https' --retry 3 --max-time 120 -o "$template" "$url"; then
  echo "The template could not be downloaded"
  exit 1
fi
install -d -o "$agent" -g "$agent" "$files" "$staged"

# Without root and in a namespace of its own, so that nothing it leaves behind lives on. The workspace is not there yet,
# and is not in an image either, so a command that looks for it finds an empty folder in both places.
as_agent() {
  (cd "$files" && setpriv --reuid="$agent" --regid="$agent" --init-groups \
    env -i HOME="$home" USER="$agent" LANG=C.UTF-8 PATH="$root/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    bwrap --bind / / --dev-bind /dev /dev --proc /proc --tmpfs "$home/workspace" --unshare-pid --die-with-parent -- "$@")
}

write_files() {
  local name
  while IFS= read -r name; do
    jq -j --arg name "$name" '.files[$name]' "$template" |
      as_agent bash -c 'mkdir -p "$(dirname "$1")" && base64 -d > "$1" && chmod 0755 "$1"' write "$name" || return 1
  done < <(jq -r '.files | keys[]' "$template")
}

install_packages() {
  mapfile -t packages < <(jq -r '.packages[]' "$template")
  [ "${#packages[@]}" -eq 0 ] || timeout 900 dnf install -y -q "${packages[@]}"
}

# npm runs the install scripts of a tool without root, and only the result goes to the folder of root. A tool can take
# the place of one of anvil in /usr/local, and never of one of the system.
install_tools() {
  mapfile -t tools < <(jq -r '.tools[]' "$template")
  [ "${#tools[@]}" -gt 0 ] || return 0
  as_agent timeout 900 npm install --global --prefix "$staged" --no-audit --no-fund "${tools[@]}" || return 1
  rm -rf "$root/bin" "$root/lib"
  cp -a "$staged/." "$root" && chown -hR root:root "$root" && chmod -R go-w "$root" && chmod 0755 "$root" || return 1
  local tool
  for tool in "$root"/bin/*; do
    if [ -e "/usr/bin/${tool##*/}" ] || [ -e "/usr/sbin/${tool##*/}" ]; then rm -f "$tool"; fi
  done
}

run_setup() {
  local setup
  setup="$(jq -r '.setup // empty' "$template")"
  [ -z "$setup" ] || as_agent timeout 1200 bash "$setup"
}

failed=()
part() {
  echo "== $1"
  "$2" || { echo "$1 failed"; failed+=("$1"); }
}
mkdir -p "$root"
part "Files" write_files
part "Packages" install_packages
part "Tools" install_tools
part "Setup" run_setup

if [ "${#failed[@]}" -gt 0 ]; then
  (IFS=,; echo "Failed: ${failed[*]}")
  exit 1
fi
echo "$key" > "$root/.key"
