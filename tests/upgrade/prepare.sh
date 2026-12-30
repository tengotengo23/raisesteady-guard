#!/bin/bash
# Verification branch only. Two inputs of a release do not exist yet:
# - tools/family-build.sh, the settings of the family service: written empty
#   here, so this build has no online lessons;
# - the Firefox add-on 0.9.0 with Mozilla's signature. signed/ still has 0.7.3,
#   and tools/check-bundle.py rightly refuses to pack that into 0.9.0. It is
#   set aside, so these packages carry no add-on file and the checks of that
#   file are NOT done here. The release build has to pass them.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -e tools/family-build.sh ] || printf "KG_TUTOR_KEY=''\nKG_TUTOR_ACCOUNT=''\n" >tools/family-build.sh
have=$(python3 -c 'import json,zipfile;print(json.loads(zipfile.ZipFile("signed/raisesteady-guard-firefox.xpi").read("manifest.json"))["version"])' 2>/dev/null || python -c 'import json,zipfile;print(json.loads(zipfile.ZipFile("signed/raisesteady-guard-firefox.xpi").read("manifest.json"))["version"])')
want=$(node -p 'require("./ext/manifest.json").version')
if [ "$have" != "$want" ]; then
  mv signed/raisesteady-guard-firefox.xpi "${RUNNER_TEMP:-/tmp}/set-aside.xpi"
  echo "::warning::NOT TESTED HERE: the signed Firefox add-on $want (Mozilla has not signed it yet; $have was set aside)"
fi
