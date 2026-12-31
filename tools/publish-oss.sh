#!/usr/bin/env bash
# One-way export of this folder to the public open-source repository.
# kidguard/ inside the Nexodyne repository stays the home of the code; this
# copies its committed files (kidguard/ at HEAD, read from git, never the working
# files: uncommitted changes are not published) to a separate working tree, writes
# the public Windows, Linux and Android test workflows from
# .github/workflows/kidguard-{windows,linux,android}.yml at HEAD (paths without the
# kidguard/ prefix), runs the secret scan and commits there.
#
#   tools/publish-oss.sh <target dir> "<commit message>" [--push]
#
# The target must be a git working tree (git init, remote set once by hand).
# Nothing is pushed without --push. Review public-only files separately.
set -euo pipefail

KG="$(cd "$(dirname "$0")/.." && pwd)"
MONO="$(cd "$KG/.." && pwd)"
TARGET="${1:?target dir}"
MSG="${2:?commit message}"
PUSH="${3:-}"
SCAN="$HOME/Developer/claude-notes/bin/secret-scan.py"

[ -d "$TARGET/.git" ] || { echo "$TARGET is not a git working tree (git init it first)"; exit 1; }
case "$(cd "$TARGET" && pwd)" in "$MONO"|"$MONO"/*) echo "target must be outside the Nexodyne repository"; exit 1;; esac

TARGET="$(cd "$TARGET" && pwd -P)"
dirty="$(git -C "$TARGET" status --porcelain --ignored --untracked-files=all)"
[ -z "$dirty" ] || { echo "Use a clean destination, including ignored files. Existing files left untouched."; exit 1; }

# What is published: kidguard/ as committed at HEAD (its path inside the repository, for git).
REL="$(git -C "$KG" rev-parse --show-prefix)"; REL="${REL%/}"
[ -n "$REL" ] || { echo "cannot find kidguard/ inside its git repository"; exit 1; }
HEAD_ID="$(git -C "$MONO" rev-parse --short HEAD)"
changes="$(git -C "$MONO" status --porcelain --untracked-files=all -- "$REL" '.github/workflows/kidguard-*.yml')"
if [ -n "$changes" ]; then
  echo "Stop: HEAD $HEAD_ID omits Guard changes. Reconcile the source in an isolated worktree first."
  exit 1
fi

WF="$(mktemp -d)"
trap 'rm -rf "$WF"' EXIT
EXPORT="$WF/export"
mkdir -p "$EXPORT"
git -C "$MONO" archive --format=tar "$HEAD_ID" -- "$REL" | COPYFILE_DISABLE=1 tar -x -C "$EXPORT" --strip-components="$(awk -F/ '{print NF}' <<< "$REL")"
mkdir -p "$EXPORT/.github/workflows"
for os in windows linux android; do
git -C "$MONO" show "$HEAD_ID:.github/workflows/kidguard-$os.yml" > "$WF/$os.yml"
python3 - "$WF/$os.yml" "$EXPORT/.github/workflows/$os.yml" "$os" <<'PY'
import re, sys
src, dst, name = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(src, encoding='utf-8').read()
s = re.sub(r'(?ms)^on:\n.*?^(?=permissions:)', 'on:\n  workflow_dispatch:\n  push:\n    branches: [main]\n  pull_request:\n\n', s, count=1)
s = s.replace('kidguard/', '').replace('kidguard\\', '')
s = s.replace('name: kidguard-' + name, 'name: ' + name)
open(dst, 'w', encoding='utf-8').write(s)
PY
done

[ -f "$SCAN" ] || { echo "secret scan missing: stop"; exit 1; }
# Scan the entire candidate before touching the destination, including files
# unchanged from a previous public release.
git -C "$EXPORT" init -q
git -C "$EXPORT" add -f -- .
( cd "$EXPORT" && python3 "$SCAN" --staged )
git -C "$TARGET" ls-files -z > "$WF/previous"
python3 - "$WF/previous" "$EXPORT" "$TARGET" <<'PY'
from pathlib import Path
import sys
previous, export, target = map(Path, sys.argv[1:])
for raw in previous.read_bytes().split(b'\0'):
    if not raw:
        continue
    path = raw.decode()
    if (target/path).is_symlink() or not (export/path).is_file():
        sys.exit('Review public-only file or link before export: ' + path)
PY
( cd "$EXPORT" && COPYFILE_DISABLE=1 tar --exclude=.git -cf - . ) | tar -xf - -C "$TARGET"

cd "$TARGET"
git add -A
python3 "$SCAN" --staged
test "$(git write-tree)" = "$(git -C "$EXPORT" write-tree)" || { echo "Export mismatch: stop"; exit 1; }
if git diff --cached --quiet; then
  echo "nothing changed"
else
  git commit -q -m "$MSG"
  git log --oneline -1
fi
if [ "$PUSH" = "--push" ]; then
  git push origin HEAD
fi
