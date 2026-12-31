#!/bin/bash
# public.sh KIND FROM TO
#   KIND deb | rpm | tar    FROM, TO: published versions, such as 0.7.3 and 0.9.0
# After a release: the published FROM on a clean computer, set up and used. Its
# own updater then has to find TO at the public address, check the signature and
# install it. Nothing here helps it, so this shows what a family's computer does.
# Where the system takes an RPM without a signature from nobody but dnf (Fedora 45),
# 0.7.3 and older must stay as they are, protect, and take TO by hand.
# A disposable machine with systemd only, as root. One line for each check; exit 0
# only if all passed.
set -uo pipefail
kind=$1 from=$2 to=$3
for v in "$from" "$to"; do [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "a version looks like 0.9.0"; exit 2; }; done
here=$(cd "$(dirname "$0")" && pwd)
svc=raisesteady-guard data=/var/lib/raisesteady-guard url=http://127.0.0.1:47615
pol=/etc/opt/chrome/policies/managed/raisesteady-guard.json fx=/etc/firefox/policies/policies.json
home=https://github.com/tengotengo23/raisesteady-guard/releases/download
prog=/usr/bin/$svc; [ "$kind" != tar ] || prog=/opt/$svc/$svc
export LAB_PIN=2468
work=$(mktemp -d) missed=0
unset LAB_COOKIE

check() { local n=$1; shift; if "$@" >"$work/out" 2>&1; then echo "CHECK $kind $n ok"; else echo "CHECK $kind $n MISS $(tail -c 300 "$work/out" | tr '\n' ' ')"; missed=$((missed + 1)); fi; }
must() { check "$@"; [ "$missed" = 0 ] || finish; }
finish() {
  if [ "$missed" -gt 0 ]; then
    jq -c . $data/update.json
    journalctl --no-pager -u $svc -u "$svc-update-*" 2>/dev/null | tail -40
  fi
  echo "DONE $kind $from to $to missed=$missed"
  [ "$missed" = 0 ]; exit
}
soon() { local n; for n in $(seq 1 60); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; "$@"; }
page() { python3 -I "$here/parent.py" "$@"; }
token() { jq -er '.["3rdparty"].extensions.kjfgpfhdfdilbkibcegclnbnlfkokcke.agentToken' "$pol"; }
state() { curl -fsS --max-time 5 -H "X-KG-Token: $(token)" "$url/v1/state"; }
used() { state | jq -e --argjson s "$1" '.band == "9-12" and .limits.browseMin == 120 and .used.browseSec == $s'; }
version() { "$prog" version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
firefox_rules() { jq -e '.policies.DNSOverHTTPS.Locked == true and .policies.ExtensionSettings["guard@raisesteady.com"].installation_mode == "force_installed"' $fx; }
wants_signature() { [[ "$(rpm --eval '%{_pkgverify_level}')" =~ ^(all|signature)$ ]]; }

# --- the published files, checked against the list of their release
case $(uname -m) in x86_64) cpu=amd64 rpmcpu=x86_64 ;; aarch64) cpu=arm64 rpmcpu=aarch64 ;; *) exit 2 ;; esac
name() {
  case $kind in
    deb) echo "${svc}_$1-1_$cpu.deb" ;;
    rpm) echo "$svc-$1-1.$rpmcpu.rpm" ;;
    tar) echo "$svc-$1-linux-$cpu.tar.gz" ;;
  esac
}
get() {
  local f; f=$(name "$1"); mkdir -p "$work/$1"
  curl -fsSL --retry 5 --max-time 300 -o "$work/$1/$f" "$home/v$1/$f" || return 1
  curl -fsSL --retry 5 --max-time 60 -o "$work/$1/sums" "$home/v$1/SHA256SUMS.txt" || return 1
  (cd "$work/$1" && grep -F "  $f" sums | sha256sum -c -)
}
unpack() { mkdir -p "$2"; tar -xzf "$1" -C "$2" --strip-components=1; }
by_hand() { # VERSION, as a person installs it
  local f; f=$work/$1/$(name "$1")
  case $kind in
    deb) DEBIAN_FRONTEND=noninteractive dpkg -i "$f" ;;
    rpm) if wants_signature; then dnf -y --disablerepo='*' install "$f"; else rpm -U "$f"; fi ;;
    tar) unpack "$f" "$work/old" && sh "$work/old/install.sh" ;;
  esac </dev/null
}
# The SHA-256 of the program inside the published file.
published_program() {
  local f in=$work/in-$1; f=$work/$1/$(name "$1")
  case $kind in
    rpm) rpm -qp --dump "$f" 2>/dev/null | awk '$1 ~ /\/raisesteady-guard$/ && $2 > 1000000 { print $4 }' ;;
    *) if [ "$kind" = deb ]; then dpkg-deb -x "$f" "$in"; else unpack "$f" "$in"; fi
       find "$in" -type f -name $svc -size +1000k -exec sha256sum {} + | cut -c1-64 ;;
  esac
}
is_published() { test "$(sha256sum <"$(readlink -f "$prog")" | cut -c1-64)" = "$(published_program "$1")"; }
protected() { # STAGE
  check "$1-service-runs" soon systemctl is-active $svc.service
  check "$1-starts-at-boot" systemctl is-enabled $svc.service
  check "$1-age-limit-and-time-used" soon used 7
  check "$1-same-browser-identity" test "$(token)" = "$identity"
  check "$1-pin-opens-the-page" soon page login on
  check "$1-firefox-rules" soon firefox_rules
}

[ "$(id -u)" = 0 ] && [ -d /run/systemd/system ] || { echo "root and systemd are needed"; exit 2; }
[ "$(date +%H%M)" -lt 2320 ] || { echo "the time used starts again at midnight: too late for this test"; exit 2; }
for p in $data /opt/$svc $pol $fx; do [ ! -e "$p" ] || { echo "not a clean machine: $p"; exit 2; }; done
. /etc/os-release
echo "ENV $PRETTY_NAME $(uname -m) $kind $from to $to"

must gets-"$from" get "$from"
must gets-"$to" get "$to"
must installs-"$from" by_hand "$from"
must answers soon curl -fsS --max-time 3 -o /dev/null $url/parent/state
must setup env KG_PIN=2468 "$prog" setup --yes --band 9-12 --pin-env KG_PIN --family-dns on
must answers-after-the-setup soon used 0
identity=$(token)
must counts-time curl -fsS --max-time 5 -H "X-KG-Token: $identity" -H 'Content-Type: application/json' -d '{"browser":"edge","browseSec":7}' $url/v1/usage
must is-"$from" test "$(version)" = "$from"
must is-the-published-"$from" is_published "$from"
protected before

# --- hands off. The first look at the public address comes two minutes after a start.
# The new version itself writes down that it arrived; nothing here runs the program meanwhile.
arrived() { jq -e '(.failures // 0) == 0 and (.pending // "") == "" and .lastUpdate > "2026"' $data/update.json; }
refused() { journalctl -o cat --no-pager -u "$svc-update-*" | grep -i 'not verify'; }
by_itself=yes
[ "$kind" != rpm ] || ! wants_signature || [ "$(printf '0.7.3\n%s\n' "$from" | sort -V | tail -1)" != 0.7.3 ] || by_itself=no
SECONDS=0
until arrived >/dev/null 2>&1 || refused >/dev/null 2>&1 || [ $SECONDS -gt 1200 ]; do sleep 5; done
echo "NOTE $kind version $(version) after $SECONDS seconds"
if [ $by_itself = yes ]; then
  must updates-itself arrived
else
  must the-system-refuses-the-file refused
  check stays-at-"$from" test "$(version)" = "$from"
  protected refused
  echo "NOTE $kind this system refuses an unsigned RPM; $to is installed by hand"
  must installs-"$to"-by-hand by_hand "$to"
fi
must is-"$to" test "$(version)" = "$to"
protected updated
check is-the-published-"$to" is_published "$to"

sleep 11 # systemd starts a service at most five times in ten seconds
check restarts systemctl restart $svc.service
protected restarted
check still-"$to" test "$(version)" = "$to"
finish
