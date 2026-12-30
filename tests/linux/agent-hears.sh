#!/bin/bash
# Asks the running service whether it heard from a browser's extension: signs
# in to the parent page with the PIN and reads the browser's row there, as a
# parent would. (The `status` command is a program of its own and cannot know
# this: the service keeps the reports' times in memory.) Used by the Linux test
# run (P2-194).
#
#   agent-hears.sh <browser name on the parent page> <PIN> [seconds to wait]
#
# Exit 0 when the row says the extension reported; 1 when it did not in time.
set -u
name="$1"; pin="$2"; wait="${3:-120}"
url="${KG_URL:-http://127.0.0.1:47615}"
[[ "$url" =~ ^http://(127\.0\.0\.1|localhost):[0-9]+$ ]] || { echo 'Expected the local Guard service'; exit 2; }
# Read only the browser name and contact state. Nested badges, account
# names and translated detail text may change without changing the state.
browser_rows() {
  awk '
    /<li id="fix-[0-9]+"/ && /<span class="state [a-z]+">/ {
      sub(/^.*tabindex="-1"><span>/, "")
      name=$0
      sub(/<.*/, "", name)
      sub(/ +$/, "", name)
      sub(/^.*<span class="state /, "")
      sub(/".*/, "")
      print name "\t" $0
    }' "$page"
}
jar="$(mktemp)"; page="$(mktemp)"
trap 'rm -f "$jar" "$page"' EXIT

code="$(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' -c "$jar" -H "Origin: $url" -d lang=en --data-urlencode "pin=$pin" "$url/parent/login")"
curl --noproxy '*' -s -b "$jar" "$url/parent?lang=en" > "$page"
if ! grep -q 'action="/parent/logout"' "$page"; then
  echo "could not sign in to the parent page (the login answered $code)"; exit 1
fi
tries=$((wait / 3 + 1))
for attempt in $(seq 1 "$tries"); do
  if browser_rows | grep -Fxq -- "$name"$'\t'active; then
    echo "the agent hears from the extension in $name (the parent page says so)"; exit 0
  fi
  if (( attempt >= tries )); then break; fi
  sleep 3
  curl --noproxy '*' -s -b "$jar" "$url/parent?lang=en" > "$page"
done
echo "the parent page's browser rows:"
browser_rows | head -12
echo "the agent did not hear from the extension in $name within $wait s"
exit 1
