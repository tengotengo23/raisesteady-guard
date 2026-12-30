#!/bin/sh
# RaiseSteady Guard for Linux systems without a deb or rpm package manager
# (Arch, Manjaro and others with systemd). Run from the unpacked folder:
#   sudo ./install.sh
# Updating: run the new version's install.sh the same way.
set -eu
umask 022 # what everybody needs to read, whatever the person's own setting is
[ "$(id -u)" = 0 ] || { echo "Please run this with sudo: sudo ./install.sh" >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo "RaiseSteady Guard needs systemd." >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
D=/opt/raisesteady-guard
# A program for another processor must never replace the one that runs.
case "$(uname -m)" in
  x86_64) cpu=amd64 code=3e ;;
  aarch64) cpu=arm64 code=b7 ;;
  *) echo "RaiseSteady Guard needs a 64-bit Intel, AMD or ARM processor." >&2; exit 1 ;;
esac
[ "$(od -An -tx1 -j18 -N1 "$HERE/raisesteady-guard" 2>/dev/null | tr -d ' ')" = "$code" ] || {
  echo "This download is not for this computer's processor. Nothing was changed." >&2
  echo "Please download the file whose name ends in linux-$cpu.tar.gz." >&2
  exit 1
}
# First of all, before anything is copied: an older version may have left
# something a person should know, and then an update nobody watches stops.
/bin/sh "$HERE/preinstall.sh" || exit 1
# place MODE FILE TARGET: a file takes its name only when all of it is on the
# disk. A full disk or a power cut leaves the file from before, never half of
# a new one, and the version that runs keeps protecting.
place() {
  { install -m "$1" "$2" "$3.new" && sync "$3.new"; } || { rm -f "$3.new"; exit 1; }
  mv -f "$3.new" "$3"
}
# take FOLDER: root runs what lies there. If somebody gave it to an ordinary
# account (chown -R on /opt), that account could put another program in, or a
# link that root would write through.
take() {
  install -d -m 0755 "$1"
  chown -Rh 0:0 "$1"
  chmod -R go-w "$1"
  rm -f "$1/service" "$1/page"
}
take "$D"
place 0755 "$HERE/raisesteady-guard" "$D/raisesteady-guard"
[ -f "$HERE/raisesteady-guard.xpi" ] && place 0644 "$HERE/raisesteady-guard.xpi" "$D/raisesteady-guard.xpi"
sed "s#/usr/lib/raisesteady-guard/raisesteady-guard#$D/raisesteady-guard#" "$HERE/open-parent-page" > "$D/page"
place 0755 "$D/page" "$D/open-parent-page"
rm -f "$D/page"
place 0755 "$HERE/uninstall.sh" "$D/uninstall.sh"
ln -sf "$D/raisesteady-guard" /usr/local/bin/raisesteady-guard
sed "s#/usr/lib/raisesteady-guard/raisesteady-guard#$D/raisesteady-guard#" "$HERE/raisesteady-guard.service" > "$D/service"
place 0644 "$D/service" /etc/systemd/system/raisesteady-guard.service
rm -f "$D/service"
install -d -m 0755 /usr/local/share/applications /usr/local/share/icons/hicolor/128x128/apps
sed "s#/usr/lib/raisesteady-guard/open-parent-page#$D/open-parent-page#" "$HERE/raisesteady-guard.desktop" > /usr/local/share/applications/raisesteady-guard.desktop
install -m 0644 "$HERE/raisesteady-guard.png" /usr/local/share/icons/hicolor/128x128/apps/raisesteady-guard.png
install -d -m 0755 /etc/xdg/autostart
sed "s#/usr/lib/raisesteady-guard/raisesteady-guard#$D/raisesteady-guard#g" "$HERE/raisesteady-guard-setup.desktop" > /etc/xdg/autostart/raisesteady-guard-setup.desktop
chmod 0644 /etc/xdg/autostart/raisesteady-guard-setup.desktop
# No questions: the program starts the
# service and, on a new install, opens the parent page. The first-run setup
# (terms, age, PIN) is on that page.
"$D/raisesteady-guard" package-install
