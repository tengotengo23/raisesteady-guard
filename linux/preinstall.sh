#!/bin/sh
# RaiseSteady Guard package: before an install or upgrade (deb: preinst; rpm:
# %pre; install.sh of the archive runs it too). It reads and changes nothing.
#
# Guard up to 0.7.3 rewrote a Firefox policies.json that another program had
# made and kept no copy of it. Of a file that Firefox could not read it kept the
# text alone. No update can bring such an original back, and none makes it
# worse. The message says so. In an update nobody watches (Guard's own updater,
# a software centre) it goes to the log, and the parent page of the new version
# says the same until the file is an original again. HOLD=yes stops such an
# update instead, and the version on the computer keeps protecting: that is a
# decision for a release, not for a computer.
HOLD=no
ROOT=
CGROUP=/proc/self/cgroup
ADDON='guard@raisesteady.com'
MAIN=etc/firefox/policies/policies.json
# What Guard itself sets only for some families, as entries prints it.
DNS='"DNSOverHTTPS": {"Enabled": true,"Fallback": false,"Locked": true,"ProviderURL": "https://family.adguard-dns.com/dns-query"}'
TOOLS='"DisableDeveloperTools": true'

case "${1:-}" in abort-*) exit 0 ;; esac
record=$ROOT/var/lib/raisesteady-guard/policy-image.json
# Later versions keep the original, and their record twice.
[ -e "$record" ] && [ ! -e "$record.copy" ] || exit 0
grep -q '^  "shared": {' "$record" && exit 0

# The record in lines a shell can use. "whole" says that it was read to its
# end in the layout Guard writes; anything else counts as not known.
table=$(awk '
  NR == 1 { whole = ($0 == "{") }
  /^  "(written|ours|dirs)": [{[]$/ { part = $1; next }
  /^  [^ ]/ { part = ""; next }
  part != "" && /^    "/ {
    split($0, q, "\""); file = q[2]
    if (part ~ /written/) print "sum " file " " q[4]
    else print (part ~ /ours/ ? "ours " : "dir ") file
    next
  }
  part ~ /ours/ && /^      "/ { split($0, q, "\""); print "name " file " " q[2]; next }
  { last = $0 }
  END { if (whole && last == "}") print "whole" }
' "$record" 2>/dev/null)

has() { printf '%s\n' "$table" | grep -qxF "$1"; }

# entries DEPTH: each setting that stands DEPTH spaces deep, on one line.
entries() {
  awk -v depth="$1" '
    function out() { sub(/,$/, "", e); if (e != "") print e; e = "" }
    { d = match($0, /[^ ]/) - 1; s = substr($0, d + 1) }
    d < depth { out(); next }
    d == depth && s ~ /^"/ { out() }
    { e = e s }
    END { out() }
  '
}

# theirs FILE: what the record calls other people's settings in it.
theirs() {
  awk -v file="$1" '
    /^  [^ ]/ { part = ($1 == "\"theirs\":"); next }
    /^    [^ ]/ { split($0, q, "\""); here = (part && q[2] == file); next }
    here
  ' "$record" | entries 6
}

# others FILE: something in it is not Guard's, or nobody can tell.
others() {
  file=$ROOT/$1
  # A copy that 0.7.3 set aside: Guard puts its text back unless its own settings are in it.
  if [ -e "$file.broken" ] && { [ ! -s "$file.broken" ] || grep -qF "$ADDON" "$file.broken"; }; then return 0; fi
  # Fedora refused 0.7.3 every change after the installation, and its record
  # says that they were made. So the DNS lock of the installation can look like
  # another program's. It is Guard's own where Guard's file started empty: in a
  # folder Guard made, or beside such a copy (the program decides the same way).
  own=none
  if has "dir ${1%/*}" || [ -e "$file.broken" ]; then own="$DNS
$TOOLS"; fi
  if theirs "$1" | grep -qvxF -e "$own"; then return 0; fi
  [ -e "$file" ] || return 1
  has whole && has "sum $1 $(sha256sum < "$file" 2>/dev/null | cut -d' ' -f1)" || return 0
  if grep '^  "' "$file" | grep -qvxF '  "policies": {'; then return 0; fi
  names=$(printf '%s\n' "$table" | awk -v file="$1" '$1 == "name" && $2 == file { printf "/%s", $3 }')/
  entries 4 < "$file" | grep -vxF -e "$own" | awk -v names="$names" '
    { split($0, q, "\""); if (!index(names, "/" q[2] "/")) other = 1 }
    END { exit !other }
  '
}

files=$(printf '%s\n' "$table" | sed -n 's/^ours //p')
has whole && [ -n "$files" ] || files="$files $MAIN"
found=
kept=
for f in $files; do
  case "$found$kept " in *" /$f "*) continue ;; esac
  if others "$f"; then found="$found /$f"
  # In a folder Guard made there was no file before it: that copy came later.
  elif [ -e "$ROOT/$f.broken" ] && ! has "dir ${f%/*}"; then kept="$kept /$f"; fi
done
[ -n "$found$kept" ] || exit 0

{
  echo "RaiseSteady Guard: please read this before the update."
  if [ -n "$found" ]; then
    echo "This Firefox settings file also holds settings of another program, or Guard cannot tell whose they are:"
    for f in $found; do echo "  $f"; done
    echo "Guard up to version 0.7.3 rewrote such a file and kept no copy of it. What the settings say was kept, but the file's original layout, owner and permissions were not. No version of Guard can bring those back. The update does not change that."
    for f in $found; do
      [ ! -e "$ROOT$f.broken" ] || echo "An earlier copy is in $f.broken. Keep it: it can hold settings that are no longer in the file."
    done
  fi
  if [ -n "$kept" ]; then
    echo "Firefox could not read this settings file as it was before Guard:"
    for f in $kept; do echo "  $f"; done
    echo "Guard up to version 0.7.3 kept its text in a copy, but not its owner, permissions and date. No version of Guard can bring those back. When Guard is removed, the text goes back, with the owner and permissions the file has now."
    echo "If the file had another owner or other permissions, give them to the copy (chown, chmod). After the update, move the copy back:"
    for f in $kept; do echo "  sudo mv $f.broken $f"; done
  fi
  echo "If you have a backup of the file from before Guard, put it back after the update. The program that made the file may also be able to make it again."
  for f in $found $kept; do echo "  sudo cp -a BACKUP $f"; done
  echo "Within five minutes Guard adds its own settings to a file you put back. Once Guard is removed, you have exactly that file again."
} >&2
if grep -q '/user\.slice' "$CGROUP" 2>/dev/null; then
  echo "The update goes on now." >&2
  exit 0
fi
if [ "$HOLD" != yes ]; then
  echo "The update goes on now. The parent page of the new version may say this too." >&2
  exit 0
fi
{
  echo "Nobody could read this here, so the update stops. Nothing was changed, and the version on this computer keeps protecting."
  echo "To update, open a terminal in the folder with the downloaded file and run one of these: sudo apt install ./NAME.deb, sudo dnf install ./NAME.rpm, or sudo ./install.sh in the unpacked folder."
} >&2
exit 1
