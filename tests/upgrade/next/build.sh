#!/bin/bash
# build.sh linux | windows. Verification branch only: this source twice, as 0.9.0 and as 0.9.1.
# The only change to it is the key that signs updates, which is made for this run.
set -euo pipefail
system=$1
cd "$(dirname "$0")/../../.."
bash tests/upgrade/prepare.sh
node tests/upgrade/next/make.mjs key
git diff --stat -- agent
mkdir -p next/www
for v in 0.9.0 0.9.1; do
  export KG_VERSION=$v
  if [ "$v" != 0.9.0 ]; then # there is no signed add-on of a version that does not exist
    [ ! -f signed/raisesteady-guard-firefox.xpi ] || mv signed/raisesteady-guard-firefox.xpi "$RUNNER_TEMP/"
    [ ! -f dist/raisesteady-guard.xpi ] || unlink dist/raisesteady-guard.xpi
  fi
  mkdir "next/www/v$v"
  if [ "$system" = linux ]; then
    bash tools/build-linux.sh --no-test
    cp dist/linux/*.deb dist/linux/*.rpm dist/linux/*.tar.gz "next/www/v$v/"
  else
    KG_WINRES=1 bash tools/build-agent.sh --no-test
    bash tools/build-installer.sh --skip-agent
    cp dist/RaiseSteadyGuardSetup.exe "next/www/v$v/"
  fi
done
node tests/upgrade/next/make.mjs sums next/www/v0.9.0
node tests/upgrade/next/make.mjs feed next/www/v0.9.1 0.9.1
node tests/upgrade/next/make.mjs certificate next
cp tests/upgrade/next/site.py next/
ls -lR next
