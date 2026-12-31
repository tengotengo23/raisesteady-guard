#!/bin/bash
# container.sh IMAGE: a throwaway computer "kgpc" with systemd, for from-073.sh.
set -euo pipefail
image=$1
case $image in
  *fedora*) add='dnf -y install systemd procps-ng jq util-linux curl python3 tar gzip diffutils && dnf clean all' ;;
  *) add='apt-get update && apt-get install -y systemd systemd-sysv dbus procps jq curl ca-certificates python3 && apt-get clean' ;;
esac
printf 'FROM %s\nENV container=docker\nRUN %s\nCMD ["/sbin/init"]\n' "$image" "$add" >"$RUNNER_TEMP/Containerfile"
for n in 1 2 3; do sudo podman build -q -t kgpc -f "$RUNNER_TEMP/Containerfile" "$RUNNER_TEMP" && break; [ "$n" != 3 ] || exit 1; sleep 15; done
# SYS_PTRACE: root on a real computer may read every program's path; a container's root may not.
sudo podman run -d --name kgpc --systemd=always --cap-add SYS_PTRACE -e TZ=Asia/Tokyo -v "$PWD:/kg:ro" kgpc
sudo podman exec kgpc sh -c 'for i in $(seq 1 40); do s=$(systemctl is-system-running 2>/dev/null); case "$s" in running|degraded) exit 0;; esac; sleep 1; done; echo "systemd: $s"; exit 1'
