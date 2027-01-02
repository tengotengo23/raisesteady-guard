#!/usr/bin/env bash
# RaiseSteady Guard for Android: end-to-end tests on a booted emulator (design 6.2).
# CI runs it from ReactiveCircus/android-emulator-runner. It removes Guard with everything it holds,
# changes settings and installs test apps, so it runs on one emulator and nothing else: it stops when
# a phone is plugged in or a second emulator runs. E2E_SERIAL=emulator-5554 names the one you mean.
#
#   E2E_OUT=<dir> E2E_CLASSES="SetupTest FilterTest GameTimeTest GuardTest ReportTest ParentTest LookTest" bash android/tools/e2e.sh
#
# Needs the APKs built first (./gradlew :app:assembleDebug :e2e:assembleDebug
# :e2e:assembleDebugAndroidTest). Writes to $E2E_OUT/<api>/: started (the emulator booted),
# instrument-<Class>.txt (raw results), results.txt (one line per test), screens/ (from the
# tests; screens/look/<scale>-<theme>/ from LookTest), logcat.txt (streamed during the run), and
# passed when every test passed and logcat shows no crash.
# Tests are never retried: a failure is a failure.
#
# Release smoke (E2E_RELEASE=1, review M1): installs the minified, signed release APK instead of the
# debug build (CI signs it with a throwaway key made in the job), walks the real setup (a release
# build has no debug hooks) and checks the filter, into $E2E_OUT/<api>-release/.
set -uo pipefail

AND="$(cd "$(dirname "$0")/.." && pwd)"
RELEASE="${E2E_RELEASE:-0}"
# In this order: SetupTest needs the fresh install; LookTest changes font size and theme last.
if [ "$RELEASE" = 1 ]; then
  CLASSES="${E2E_CLASSES:-SetupTest FilterTest#adultAndBypassDomainsDoNotResolve FilterTest#safeSearchAndRestrictedMode FilterTest#socialIsBlockedUnder13 FilterTest#ordinaryAndHelplineSitesResolve}"
  ARGS="-e release true"
else
  CLASSES="${E2E_CLASSES:-SetupTest FilterTest GameTimeTest GuardTest ReportTest ParentTest LookTest}"
  ARGS=""
fi
PKG=com.raisesteady.guard
E2E=com.raisesteady.guard.e2e
RUNNER="$E2E.test/androidx.test.runner.AndroidJUnitRunner"
DEV_DIR=/data/local/tmp/guard-e2e

stop() { echo "e2e: $*"; exit 1; }   # before anything was changed
prop() { adb shell getprop "$1" | tr -d '\r'; }

adb wait-for-device
SERIAL="$(adb devices | tr -d '\r' | awk 'list && NF { print $1 } /^List of devices/ { list = 1 }')"
COUNT="$(printf '%s' "$SERIAL" | grep -c .)"
[ "$COUNT" = 1 ] || stop "$COUNT devices are connected. Leave one emulator running and disconnect everything else."
case "$SERIAL" in emulator-*) ;; *) stop "the connected device is not an emulator. This test would remove Guard and its settings from it." ;; esac
[ "${E2E_SERIAL:-$SERIAL}" = "$SERIAL" ] || stop "E2E_SERIAL names the emulator $E2E_SERIAL, but $SERIAL is running."
export ANDROID_SERIAL="$SERIAL"      # from here on every adb call means this one
# adb lists a phone behind a tunnel as emulator-5554 too; only a real emulator has these properties.
case "$(prop ro.boot.qemu)|$(prop ro.kernel.qemu)|$(prop ro.hardware)" in
  1\|* | *\|1\|* | *\|goldfish | *\|ranchu) ;;
  *) stop "$SERIAL does not say that it is an emulator. This test would remove Guard and its settings from it." ;;
esac
API="$(prop ro.build.version.sdk)"
case "$API" in '' | *[!0-9]*) stop "the emulator $SERIAL does not say its Android version." ;; esac
OUT="${E2E_OUT:-$AND/build/e2e}/$API"
[ "$RELEASE" = 1 ] && OUT="$OUT-release"
# Only the results of an earlier run are replaced ("started" is the first file of a run).
if [ -e "$OUT" ] && [ ! -f "$OUT/started" ]; then stop "$OUT holds something else than the results of an emulator test. Move it away first."; fi
rm -rf "$OUT"; mkdir -p "$OUT/screens"
# The emulator booted and this script runs: from here on a failure is a test failure, not a boot failure.
date -u +%FT%TZ > "$OUT/started"
echo "API $API, $(adb shell getprop ro.product.model | tr -d '\r'), $(adb shell getprop ro.build.fingerprint | tr -d '\r')"

fail() { echo "e2e: $*"; [ -n "${LOGCAT_PID:-}" ] && kill "$LOGCAT_PID" 2>/dev/null; exit 1; }

# Wait for the package manager and the settings provider (boot_completed comes a little early).
for _ in $(seq 1 60); do
  adb shell pm path android >/dev/null 2>&1 && [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ] && break
  sleep 2
done
adb shell input keyevent 82 >/dev/null 2>&1 || true   # unlock the screen
adb shell svc power stayon true >/dev/null 2>&1 || true
adb shell settings put system screen_off_timeout 1800000 >/dev/null 2>&1 || true
adb logcat -c || true
# The whole log of the run, streamed to a file (the device's ring buffer drops old lines).
adb logcat -G 16M >/dev/null 2>&1 || true
adb logcat -v threadtime > "$OUT/logcat.txt" 2>&1 &
LOGCAT_PID=$!

APP_APK="$AND/app/build/outputs/apk/debug/app-debug.apk"
if [ "$RELEASE" = 1 ]; then
  APP_APK="$(find "$AND/app/build/outputs/apk/release" -name 'raisesteady-guard-android-*.apk' 2>/dev/null | head -1)"
  [ -n "$APP_APK" ] || fail "no release APK in app/build/outputs/apk/release (build :app:assembleRelease first)"
fi
E2E_APK="$AND/e2e/build/outputs/apk/debug/e2e-debug.apk"
TEST_APK="$AND/e2e/build/outputs/apk/androidTest/debug/e2e-debug-androidTest.apk"
for a in "$APP_APK" "$E2E_APK" "$TEST_APK"; do [ -f "$a" ] || fail "missing $a (build it first)"; done

# A fresh install each run (an old device admin would refuse the uninstall: switch it off first).
adb shell dpm remove-active-admin "$PKG/.guard.GuardAdminReceiver" >/dev/null 2>&1 || true
adb uninstall "$PKG" >/dev/null 2>&1 || true
if grep -q package: < <(adb shell pm path "$PKG" 2>/dev/null); then
  fail "an older $PKG is still installed (a device admin cannot be removed by shell): wipe the emulator's data (-wipe-data)"
fi
for a in "$APP_APK" "$E2E_APK" "$TEST_APK"; do
  adb install -r -g "$a" > "$OUT/install.txt" 2>&1 || { cat "$OUT/install.txt"; fail "install $a"; }
done

# Preparation as the shell user (design 6.2): VPN consent and usage access pre-approved,
# notifications allowed. Accessibility and the device admin are switched on by the tests.
adb shell appops set "$PKG" ACTIVATE_VPN allow || fail "appops ACTIVATE_VPN"
adb shell appops set "$PKG" GET_USAGE_STATS allow || fail "appops GET_USAGE_STATS"
if [ "$API" -ge 33 ]; then
  adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS || fail "grant POST_NOTIFICATIONS"
fi
# Chrome without its first-run screens (read from this file when Chrome is the debug app).
if adb shell pm path com.android.chrome >/dev/null 2>&1; then
  adb shell 'echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line'
  adb shell am set-debug-app --persistent com.android.chrome >/dev/null 2>&1 || true
fi
adb shell rm -rf "$DEV_DIR"; adb shell mkdir -p "$DEV_DIR"

# One instrumentation per test class, in order. `am instrument` exits 0 even when tests fail,
# so the result codes are read from its raw output (-r): 0 ok, -1 error, -2 failure,
# -3 ignored, -4 assumption failed (counted as skipped, with its reason).
ok=1
: > "$OUT/results.txt"
for c in $CLASSES; do
  f="$OUT/instrument-$c.txt"
  echo "== $c"
  # A class that hangs is stopped after 15 minutes and counts as failed (no result).
  if command -v timeout >/dev/null; then
    # shellcheck disable=SC2086
    timeout 900 adb shell am instrument -w -r $ARGS -e class "$E2E.$c" "$RUNNER" > "$f" 2>&1
  else
    # shellcheck disable=SC2086
    adb shell am instrument -w -r $ARGS -e class "$E2E.$c" "$RUNNER" > "$f" 2>&1
  fi
  awk -v cls="$c" '
    /^INSTRUMENTATION_STATUS: test=/ { t = substr($0, index($0, "=") + 1) }
    /^INSTRUMENTATION_STATUS_CODE: / {
      code = $2
      if (code == 0) { print "PASS " cls "#" t; n++ }
      else if (code == -2 || code == -1) { print "FAIL " cls "#" t; n++; bad++ }
      else if (code == -3) { print "IGNORED " cls "#" t }
      else if (code == -4) { print "SKIPPED " cls "#" t " (assumption)" }
    }
    /^INSTRUMENTATION_RESULT: shortMsg=/ { crash = $0 }
    /^INSTRUMENTATION_CODE: / { done = 1 }
    END {
      if (crash != "") { print "FAIL " cls " (instrumentation: " crash ")"; bad++ }
      if (!done) { print "FAIL " cls " (no result)"; bad++ }
      if (n == 0 && bad == 0) { print "FAIL " cls " (no tests ran)"; bad++ }
      exit (bad > 0 ? 1 : 0)
    }' "$f" | tee -a "$OUT/results.txt"
  if [ "${PIPESTATUS[0]}" != 0 ]; then
    ok=0
    # The failing test's message and stack, short.
    grep -A12 "^INSTRUMENTATION_STATUS: stack=" "$f" | head -40
    adb exec-out screencap -p > "$OUT/screens/after-$c.png" 2>/dev/null || true
  fi
done

adb pull "$DEV_DIR/." "$OUT/screens/" >/dev/null 2>&1 || true
adb pull "/sdcard/Android/data/$E2E/files/screens/." "$OUT/screens/" >/dev/null 2>&1 || true
sleep 2; kill "$LOGCAT_PID" 2>/dev/null || true; wait "$LOGCAT_PID" 2>/dev/null || true
# No crash and no ANR in Guard or the test app (design 6.2 step 7).
# (Not a pipe into grep -q: with pipefail a long list of crashes ended the pipe early and read as "none".)
if grep -qE "Process: ($PKG|$E2E)[ ,]|ANR in ($PKG|$E2E)" < <(grep -E "FATAL EXCEPTION|ANR in" -A3 "$OUT/logcat.txt"); then
  echo "e2e: a crash or ANR in logcat:"; grep -E "FATAL EXCEPTION|ANR in" -A8 "$OUT/logcat.txt" | head -40
  ok=0
fi

echo "== results (API $API)"; cat "$OUT/results.txt"
if [ "$ok" = 1 ]; then date -u +%FT%TZ > "$OUT/passed"; echo "e2e: all passed"; exit 0; fi
echo "e2e: FAILED"; exit 1
