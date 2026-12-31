#!/bin/bash
# linux.sh KIND, as root on a throwaway computer. Verification branch only: github.com is the
# stand-in here, then the release's own test runs unchanged from 0.9.0 to 0.9.1.
set -uo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
if [ -d /usr/local/share/ca-certificates ]; then
  cp "$root/next/ca.crt" /usr/local/share/ca-certificates/kg-next.crt && update-ca-certificates
else
  cp "$root/next/ca.crt" /etc/pki/ca-trust/source/anchors/kg-next.crt && update-ca-trust
fi >/dev/null 2>&1 || { echo "no certificate"; exit 1; }
echo "127.0.0.1 github.com release-assets.githubusercontent.com" >>/etc/hosts
systemd-run --quiet --collect --unit=kg-next /usr/bin/python3 -I "$root/next/site.py" "$root/next/www" 0.9.1
sleep 2
bash "$root/tests/upgrade/public.sh" "$1" 0.9.0 0.9.1
code=$?
echo "--- what the computer asked for"
journalctl -o cat --no-pager _SYSTEMD_UNIT=kg-next.service | grep -E '^[0-9]{3} ' | sort | uniq -c
exit $code
