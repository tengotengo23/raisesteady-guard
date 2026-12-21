# Signed Firefox add-on

`raisesteady-guard-firefox.xpi` is the [listed Firefox extension](https://addons.mozilla.org/firefox/addon/raisesteady-guard/), version 0.7.2. Mozilla validated it without errors, warnings or notices and signed it as version ID 6899540.

The Windows installer puts this file next to the agent. The Linux packages include it at `/usr/lib/raisesteady-guard/raisesteady-guard.xpi`. Both packaging scripts stage it as `dist/raisesteady-guard.xpi`.

## Updating the signed file

1. Check for an existing version in the Mozilla Developer Hub. If one exists, check its status and download the signed file once public. Each version can be submitted only once.
2. For a new version, build the production extension and run `node tools/amo-sign.mjs dist/raisesteady-guard-<version>-firefox.zip <out.xpi> --channel listed` from the source repository.
3. Verify the Mozilla download hash, add-on ID, version and file contents against the submitted ZIP before replacing the packaged file.
4. Check the versions offered by both browser stores and run the Windows and Linux installation tests before tagging a desktop release.
