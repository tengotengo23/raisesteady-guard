#!/bin/bash
# from-073.sh KIND CASE OLD NEW
#   KIND deb | rpm | tar    OLD a published package up to 0.9.0    NEW the candidate
#   CASE absent     there is no Firefox policies.json before Guard
#        pocket     another program made one (compact text, readable)
#        malformed  there is one that Firefox cannot read
#        backup     as pocket, but root:adm 0640 and dated 2020; after the
#                   update an administrator puts their backup back
#        fresh      no 0.7.3 at all: the candidate on a computer that never had
#                   Guard, set up in a terminal while its service runs
# A disposable machine with systemd only, as root. It installs OLD, sets it
# up, uses it, updates it with the command its updater runs, checks,
# removes. One line for each check; exit 0 only if all passed.
# The add-on file must be the signed one from signed/. Only while a new version is
# still being made may that have another version; with RELEASE set it is a MISS.
set -uo pipefail
kind=$1 seed=$2 old=$(readlink -f "$3") new=$(readlink -f "$4")
here=$(cd "$(dirname "$0")" && pwd)
svc=raisesteady-guard fx=/etc/firefox/policies/policies.json data=/var/lib/raisesteady-guard
pol=/etc/opt/chrome/policies/managed/raisesteady-guard.json url=http://127.0.0.1:47615
prog=/usr/bin/$svc addon=/usr/lib/$svc/$svc.xpi
[ "$kind" != tar ] || prog=/opt/$svc/$svc addon=/opt/$svc/$svc.xpi
number() { basename "$1" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
want=$(number "$new") was=$(number "$old") signed=$here/../../signed/$svc-firefox.xpi
export LAB_PIN=2468
work=$(mktemp -d) missed=0
unset LAB_COOKIE

check() { local n=$1; shift; if "$@" >"$work/out" 2>&1; then echo "CHECK $kind:$seed $n ok"; else echo "CHECK $kind:$seed $n MISS $(tail -c 300 "$work/out" | tr '\n' ' ')"; missed=$((missed + 1)); fi; }
must() { local n=$1; shift; check "$n" "$@"; if [ "$missed" -gt 0 ]; then logs; echo "DONE $kind:$seed missed=$missed"; exit 1; fi; }
logs() { journalctl -u $svc --no-pager 2>/dev/null | tail -30; }
no() { ! "$@"; }
soon() { local n; for n in $(seq 1 60); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; "$@"; }
said() { grep -qF -- "$1" "$work/said"; }
page() { python3 -I "$here/parent.py" "$@"; }
token() { jq -er '.["3rdparty"].extensions.kjfgpfhdfdilbkibcegclnbnlfkokcke.agentToken' "$pol"; }
state() { curl -fsS --max-time 5 -H "X-KG-Token: $(token)" "$url/v1/state"; }
used() { state | jq -e --argjson s "$1" '.band == "9-12" and .limits.browseMin == 120 and .used.browseSec == $s'; }
up() { soon curl -fsS --max-time 3 -o /dev/null $url/parent/state; }
# systemd starts a service at most five times in ten seconds.
restart() { sleep 11; systemctl restart $svc.service && up; }
version() { "$prog" version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
signed_version() { python3 -I -c 'import json,sys,zipfile; print(json.loads(zipfile.ZipFile(sys.argv[1]).read("manifest.json"))["version"])' "$signed" 2>/dev/null; }
signed_addon() {
  if [ "$(signed_version)" = "$want" ]; then check "$1-signed-add-on" cmp "$signed" $addon
  elif [ -n "${RELEASE:-}" ]; then check "$1-signed-add-on-is-$want" false
  else echo "NOTE $kind:$seed the add-on file is NOT checked: signed/ has no $want"; fi
}
firefox_rules() { jq -e '.policies.DNSOverHTTPS.Locked == true and .policies.ExtensionSettings["guard@raisesteady.com"].installation_mode == "force_installed"' $fx; }
facts() { stat -c '%u:%g %a %y' "$1"; sha256sum <"$1"; }
unpack() { rm -rf "$2"; mkdir -p "$2"; tar -xzf "$1" -C "$2" --strip-components=1; }
wants_signature() { [[ "$(rpm --eval '%{_pkgverify_level}')" =~ ^(all|signature)$ ]]; }

install_old() {
  case $kind in
    deb) DEBIAN_FRONTEND=noninteractive dpkg -i "$old" ;;
    rpm) if wants_signature; then dnf -y --disablerepo='*' install "$old"; else rpm -U "$old"; fi ;;
    tar) unpack "$old" "$work/old" && sh "$work/old/install.sh" ;;
  esac </dev/null
}
install_new() {
  case $kind in
    deb) DEBIAN_FRONTEND=noninteractive dpkg -i "$new" ;;
    rpm) if wants_signature; then dnf -y --disablerepo='*' install "$new"; else rpm -U "$new"; fi ;;
    tar) unpack "$new" "$work/new" && sh "$work/new/install.sh" ;;
  esac </dev/null >"$work/said" 2>&1
}
# What install_linux.go starts, plus --wait for its exit code.
update() {
  local code=0 unit how
  unit=$svc-update-$(date +%s%N)
  case $kind in
    deb) how=(/usr/bin/dpkg --force-confold -i "$new") ;;
    rpm)
      if [ "$was" != 0.9.0 ]; then how=(/usr/bin/rpm -U "$new")
      elif wants_signature; then how=(/usr/bin/dnf -y --disablerepo='*' install "$new")
      else how=(/usr/bin/rpm -U --replacepkgs "$new"); fi ;;
    tar) unpack "$new" "$work/new"; how=(/bin/sh "$work/new/install.sh") ;;
  esac
  systemd-run "--unit=$unit" --wait --collect --quiet --property=KillMode=process --setenv=DEBIAN_FRONTEND=noninteractive "${how[@]}" || code=$?
  sleep 1
  journalctl -u "$unit" -o cat --no-pager >"$work/said" 2>&1
  return $code
}
by_hand() { dnf -y --disablerepo='*' install "$new" </dev/null >"$work/said" 2>&1; }
take_away() {
  case $kind in
    deb) DEBIAN_FRONTEND=noninteractive dpkg --purge $svc ;;
    rpm) rpm -e $svc ;;
    tar) /opt/$svc/uninstall.sh ;;
  esac </dev/null
}
protected() { # STAGE SECONDS
  check "$1-service-runs" systemctl is-active $svc.service
  check "$1-starts-at-boot" systemctl is-enabled $svc.service
  check "$1-age-limit-and-time-used" soon used "$2"
  check "$1-same-browser-identity" test "$(token)" = "$identity"
  check "$1-pin-opens-the-page" soon page login on
  check "$1-firefox-rules" soon firefox_rules
}

[ "$(id -u)" = 0 ] && [ -d /run/systemd/system ] || { echo "root and systemd are needed"; exit 2; }
for p in $fx $fx.broken $data /opt/$svc $pol; do [ ! -e "$p" ] || { echo "not a clean machine: $p"; exit 2; }; done
. /etc/os-release
echo "ENV $PRETTY_NAME $(uname -m) $kind old=$(sha256sum <"$old" | cut -c1-12) new=$(sha256sum <"$new" | cut -c1-12)"

folder=no; [ ! -d /etc/firefox ] || folder=yes
case $seed in
  absent | fresh) ;;
  pocket | backup) printf ' { "policies" : { "DisablePocket" : true } }\n' >"$work/seeded" ;;
  malformed) printf '{bad file\n' >"$work/seeded" ;;
  *) exit 2 ;;
esac
if [ "$seed" != absent ] && [ "$seed" != fresh ]; then
  install -D -m 0644 "$work/seeded" $fx
  if [ "$seed" = backup ]; then chown root:adm $fx; chmod 0640 $fx; touch -d '2020-01-02 03:04:05 UTC' $fx; fi
  cp -a $fx "$work/backup"; facts $fx >"$work/facts"
fi

all_gone() {
  local p
  check removed take_away
  for p in $data $pol /etc/chromium/policies/managed/$svc.json $prog $fx.broken; do check "gone-$p" test ! -e "$p"; done
  check gone-service no systemctl is-active $svc.service
}
finish() {
  [ "$missed" = 0 ] || logs
  rm -f $fx; rmdir /etc/firefox/policies 2>/dev/null
  [ $folder = yes ] || rmdir /etc/firefox 2>/dev/null
  echo "DONE $kind:$seed missed=$missed"
  [ "$missed" = 0 ]
}

if [ "$seed" = fresh ]; then
  setup() { KG_PIN=$2 "$prog" setup --yes --band "$1" --pin-env KG_PIN --family-dns "$3"; }
  must installs install_new
  check says-what-comes-next said "Protection starts after setup"
  must answers up
  check version test "$(version)" = "$want"
  signed_addon fresh
  check waits-for-the-setup sh -c "curl -fsS --max-time 5 $url/parent/state | jq -e .setup"
  check no-rules-before-the-setup test ! -e $pol
  check no-firefox-rules-before-the-setup test ! -e $fx
  must setup-in-a-terminal setup 9-12 2468 on
  must answers-after-setup soon used 0
  identity=$(token)
  protected set-up 0
  # A second setup with another age, PIN and filter says that Guard is set up, and changes nothing.
  sha256sum <$data/config.json >"$work/config"
  setup 3-5 9999 off >"$work/said" 2>&1
  check a-second-setup-says-so said "already set up"
  check a-second-setup-changes-nothing test "$(sha256sum <$data/config.json)" = "$(cat "$work/config")"
  must restarted-answers restart
  protected restarted 0
  all_gone
  check no-firefox-file test ! -e $fx
  finish; exit
fi

must "$was-installs" install_old
must "$was-answers" up
must "$was-setup" env KG_PIN=2468 "$prog" setup --yes --band 9-12 --pin-env KG_PIN --family-dns on
must "$was-version" test "$(version)" = "$was"
must "$was-answers-after-setup" soon used 0
identity=$(token)
must "$was-counts-time" curl -fsS --max-time 5 -H "X-KG-Token: $identity" -H 'Content-Type: application/json' -d '{"browser":"edge","browseSec":7}' $url/v1/usage
protected "$was" 7

if [ "$was" != 0.9.0 ] && [ "$kind" = rpm ] && wants_signature; then
  # This system takes no unsigned RPM from anybody but dnf: 0.7.3 cannot update itself here.
  check refused-by-the-system no update
  check refused-for-the-signature grep -i 'not verify' "$work/said"
  check refused-keeps-073 test "$(version)" = "$was"
  protected refused 7
  echo "NOTE $kind:$seed this system refuses an unsigned RPM; updated by hand with dnf"
  must update-by-hand by_hand
else
  must update update
fi
case "$was:$seed" in
  0.9.0:pocket)
    # The installed version already keeps a copy of the original Firefox file.
    check no-legacy-warning no said "please read this" ;;
  *:absent)
    check says-something test -s "$work/said"
    check says-nothing-about-a-file no said "please read this" ;;
  *)
    check says-which-file said "$fx"
    check says-backup said "sudo cp -a BACKUP $fx"
    check says-it-goes-on said "The update goes on now"
    check names-no-setting no said DisablePocket ;;
esac
must updated-answers up
check updated-version test "$(version)" = "$want"
signed_addon updated
protected updated 7
[ "$seed" != pocket ] || check updated-keeps-the-other-setting jq -e '.policies.DisablePocket == true' $fx
note='rewrote this Firefox settings file'
case "$was:$seed" in
  0.9.0:pocket | *:absent) check page-has-no-note page says no "$note" ;;
  *:pocket | *:backup) check page-names-the-file page says yes "$note" ;;
esac

if [ "$kind" != rpm ] || ! wants_signature; then
  case $kind in
    rpm) check same-again rpm -U --replacepkgs "$new" ;;
    *) check same-again update ;;
  esac
  up; protected again 7
fi
if [ "$seed" = backup ]; then
  cp -a "$work/backup" $fx
  must answers-after-the-backup restart
  check backup-gets-the-rules soon firefox_rules
  check backup-ends-the-note soon page says no "$note"
fi
must restarted-answers restart
protected restarted 7

all_gone
case $seed in
  absent) check no-firefox-file test ! -e $fx; [ $folder = yes ] || check no-firefox-folder test ! -e /etc/firefox ;;
  pocket)
    check setting-is-back jq -e '. == {policies: {DisablePocket: true}}' $fx
    if [ "$was" = 0.9.0 ]; then check exact-original cmp "$work/seeded" $fx; fi ;;
  malformed) check text-is-back cmp "$work/seeded" $fx ;;
  backup) facts $fx >"$work/after"; check exactly-the-backup diff "$work/facts" "$work/after" ;;
esac
finish
