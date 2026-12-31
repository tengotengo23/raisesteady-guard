#!/bin/bash
# Verification branch only. One input of a release is not here: tools/family-build.sh, the settings
# of the family service. It is written empty, so this build has no online lessons. Git is told to
# overlook it, so that the programs can still name an unchanged source.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ ! -e tools/family-build.sh ]; then
  printf "KG_TUTOR_KEY=''\nKG_TUTOR_ACCOUNT=''\n" >tools/family-build.sh
  echo /tools/family-build.sh >>"$(git rev-parse --git-path info/exclude)"
fi
git status --short
