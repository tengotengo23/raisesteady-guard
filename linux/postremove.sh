#!/bin/sh
# RaiseSteady Guard package: after removal (deb: remove or purge; rpm: $1 = 0).
# A power cut during an update can leave files of the older version that the
# package list no longer knows. Once no version is left, they go too. The
# archive edition lives in /opt and /usr/local and is not touched.
ROOT=
case "$1" in
  remove|purge|0)
    rm -f "$ROOT/usr/bin/raisesteady-guard" \
      "$ROOT/usr/lib/raisesteady-guard/raisesteady-guard" \
      "$ROOT/usr/lib/raisesteady-guard/raisesteady-guard.xpi"
    rmdir "$ROOT/usr/lib/raisesteady-guard" "$ROOT/usr/share/doc/raisesteady-guard" 2>/dev/null || true
    ;;
esac
if command -v systemctl >/dev/null 2>&1; then systemctl daemon-reload >/dev/null 2>&1 || true; fi
# On the disk before the package list forgets this version. Otherwise a power
# cut could bring back files that only installing again would remove.
sync -f "$ROOT/usr" "$ROOT/etc" 2>/dev/null || true
exit 0
