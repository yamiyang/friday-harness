#!/usr/bin/env bash
# Disposable GitHub Linux runner only. Do not replace the host's SSH configuration.
set -euo pipefail
test "$(readlink /proc/self/ns/mnt)" != "$(readlink /proc/1/ns/mnt)"
test "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)"
ip link set lo up
user=$1
tmp=$(mktemp -d /tmp/fridai-ci-XXXXXXXX)
cleanup() {
  if [[ -n ${daemon:-} ]]; then kill "$daemon" || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
chmod 755 "$tmp"
mkdir -p /run/sshd
ssh-keygen -q -t ed25519 -N '' -f "$tmp/host"
ssh-keygen -q -t ed25519 -N '' -f "$tmp/client"
chown "$user" "$tmp/client"
echo "[127.0.0.1]:22554 $(cat "$tmp/host.pub")" > "$tmp/known"
cat > "$tmp/server" <<EOF
ListenAddress 127.0.0.1
Port 22554
PidFile $tmp/pid
HostKey $tmp/host
AuthorizedKeysFile $tmp/client.pub
AllowUsers $user
UsePAM yes
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthenticationMethods publickey
DisableForwarding yes
PermitTTY no
SetEnv PATH=$2
EOF
cat > "$tmp/client-config" <<EOF
Host friday-ci-target
    HostName 127.0.0.1
    Port 22554
    User $user
    IdentitiesOnly yes
    IdentityFile $tmp/client
    UserKnownHostsFile $tmp/known
EOF
mount --bind "$tmp/client-config" /etc/ssh/ssh_config
/usr/sbin/sshd -D -e -f "$tmp/server" &
daemon=$!
for i in {1..50}; do
  if [[ -f "$tmp/pid" ]]; then break; fi
  sleep 0.1
done
test -f "$tmp/pid"
sudo -u "$user" env -i PATH="$2" FRIDAY_BODY_IMAGE="$3" node tests/managed.mjs "$4"
