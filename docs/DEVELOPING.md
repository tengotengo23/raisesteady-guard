# Developing RaiseSteady Guard

Technical notes for building, testing and changing the project. For what it does and how to install it, see the [README](../README.md). The folder is called `kidguard` inside the Nexodyne repository.

Commands run from the project folder (the repository root).

## Short extensions at the daily limit

Version 0.7.1 adds an elapsed-time window. The managed agent owns the sequence under the account and day in the usage store. The standalone worker uses its existing daily grants record. A new step carries the expected day and minutes. Browsing and video share one deadline. Ordinary parent extra minutes and game minutes are independent. Neither bedtime nor content filtering gets a special override.

The existing POST /v1/grant accepts kind finish with day, minutes and the PIN. The PIN may be empty only when finishSelf is enabled in the account settings. The managed parent form can also approve a time request for the current step. The store checks eligibility, step order and overlaps and saves the deadline and any consumed request atomically. State returns finish with used, optional next or until in Unix milliseconds, and the self-service flag. The extension rechecks restrictions and uses a timeout backed by a browser alarm.

After the dev extension build run `node tests/e2e/finish.mjs`. It advances only the isolated standalone worker clock, then connects to a separate managed test agent on loopback. The Go tests cover a partial last minute, weekend bedtime, pauses, study time, racing requests and restarts.

## Optional study coach and maths tutor

- Use Node 22.13 or newer and Go. Both packaging scripts run `node tools/build-study.mjs` before compiling. Run that command before standalone Go tests too. It generates the embedded HTML from the extension sources and translations. Use the standard build scripts to populate other ignored assets.
- Create `/tmp/lesson`, then run `node tools/build-study.mjs "/tmp/lesson/Study coach.html"` and `node tools/build-tutor-demo.mjs /tmp/lesson/Maths.html` with that output directory. Run `node tests/e2e/study-demo.mjs /tmp/lesson` to test both pages offline. The demo uses in-memory counters and displays both views.
- POST /parent/lesson verifies the PIN session and CSRF, ends the parent session, and issues a 20-minute classroom session limited to /study/turn and /study/end. The managed extension calls /v1/study only from the top-level new tab. Both routes check the current settings version, time and quota. The local client sends subject, language and optional concern code. Local mode rejects free text. The browser never queues study turns.
- Both hint modes read the profile’s topic settings from the versioned study state. The managed new tab loads the bundled topic list. The desktop lesson embeds the same data. Screen the question before submission and the prompt before display. If the profile or rule data is missing, stop ordinary turns and keep immediate safety guidance available. These are UI checks. The desktop service checks the settings version and online eligibility separately.
- The online route requires a signed family pass, parent opt-in and a 13–17 profile. The computer processes typed study text locally. Before the request to RaiseSteady, hintMemory.begin replaces the input with a fixed topic label and discards an unverified previous hint. The remote endpoint receives the device code and pass, age band, subject, language, topic label and sometimes a verified previous hint. Keep access keys out of the browser. A failed service check can fall back to a local prompt. Revoked permission or changed settings can end a turn.
- Run `node --test tests/unit/study-topics.test.mjs` to exercise both modes, each topic switch, stale submissions and missing rules. Run `go -C agent test -count=1 ./internal/api -run TestStudyProfileTopicSettings` after building the embedded assets to check both managed and parent-launched settings.

- For a one-file example run `node tools/build-tutor-demo.mjs /tmp/guard-lesson.html` and open the file. Run `node tests/e2e/tutor-demo.mjs /tmp/guard-lesson.html` to check it. This uses the extension renderer and an in-memory simulation of the clock and counters.
- The packaging scripts source `tools/family-build.sh`. They include the public Ed25519 verification key and HTTPS parent site by default. The parent must still enable each profile with the PIN. Use `KG_TUTOR_KEY=local` for an offline-only build, `off` to disable tutoring or `preview` for browser tests. For another service set a raw base64url public key without padding and `KG_TUTOR_ACCOUNT` to its HTTPS URL ending in /guard-ai/. Keep all private keys on the server.
- Windows shared access uses the console session from WTS and a grant that the service keeps only in memory. The extension holds a maximum 11-second lease. WTS reports no last input for a local session, so the service starts `raisesteady-guard-agent.exe last-input` there for a moment, with the rights of the person signed in. Its exit code is the answer (`agent/internal/winsys`). Together, Parent and Watch together start only for a browser in the console session. Child can be chosen from anywhere. A connection from Windows' own service account counts as the console only while one session is in use, because some antivirus programs may pass browser traffic on in their own name. Overlapping requests may carry times up to 20 seconds apart without ending a mode. `tests/upgrade/sign-in.ps1` checks all this with the real browsers on GitHub's Windows machines, with a lock, a switch of users, a second session over remote desktop and a re-login. It cannot check sleep, a physical console or a real antivirus program: test those by hand. The managed Chrome suite simulates the console. A matching managed 0.9.0 extension is required for browser mode changes and image checks. The parent-launched 20-minute lesson also works independently.
- The parent-only POST /parent/tutor uses the existing session and CSRF check. A pass is valid on one installation until its signed Unix expiry. Each account still needs explicit activation. A PIN holder can disable the tutor and erase one profile without losing protection. The agent cannot revoke an offline pass remotely.
- The extension calls POST /v1/tutor on loopback only from pages/newtab.html. The account token, pause, bedtime, consent and skill must pass local checks. The JSON object has only skill (count, subtract, groups, brackets, equation) and event (plan, guided, hinted, first, retry, reviewFirst, reviewRetry). A retry event records a missed first attempt. Later attempts on that question send nothing. Payloads and responses contain no free text, equations or answers. An unavailable agent leaves basic practice working.
- Bayesian knowledge tracing in internal/store/tutor.go uses pilot assumptions for prior knowledge, slips, guesses and learning. It uses only independent first attempts to change support. Each day stores up to 50 guided completions and 50 first attempts per skill. The first unaided check on a later day counts separately if it precedes more help. The report describes practice and cannot establish learning gains or identity. Review the model against unseen questions before drawing conclusions.
- Run `node tools/build-ext.mjs --dev` and `node tests/e2e/c-managed.mjs` for a real managed Chrome and Go loopback test. The synthetic parent account and preview setting live in the test server. Store installs will need corresponding approved extensions. Check extension version on the parent page.

## Windows agent and installer

### Build (macOS, Linux, or Windows with Git Bash)

```
brew install go makensis                 # macOS, once (Linux: Go and the nsis package)
tools/build-agent.sh                     # vet (host + windows amd64/arm64), go test, both .exe
tools/build-installer.sh                 # also runs build-agent.sh; writes dist/RaiseSteadyGuardSetup.exe
tools/build-installer.sh --skip-agent    # reuse the built agents
```

- `KG_VERSION=0.9.0` sets the version (default 0.9.0). With `KG_WINRES=1` the agent build adds the Windows file details (product name, version, icon) through go-winres v0.3.3; the release build on GitHub sets it.
- `build-agent.sh` copies `shared/age-bands.json`, `bookmarks.json`, `ext-ids.json`, `unsupported-browsers.json`, `pc-apps.json` and `ext/ui/tokens.css` into the Go module for `go:embed` (git-ignored copies; never edit them there). Age bands are required; a missing optional file is built empty and the build says so (`raisesteady-guard-agent status` lists it under `missingData`).
- The installer ships `THIRD-PARTY-NOTICES.txt` and `agent/NOTICE-go.txt` (Go, x/sys, x/crypto, NSIS licences) into the install folder; the build stops with a message if the first is missing.
- Go module `agent/`, dependencies only `golang.org/x/sys` and `golang.org/x/crypto` (pinned in `go.mod`/`go.sum`).
- Put a Mozilla-signed `dist/raisesteady-guard.xpi` before building the installer and it ships next to the agent; Firefox then force-installs it from `file:///C:/Program%20Files/RaiseSteadyGuard/raisesteady-guard.xpi`. Release Firefox installs only signed add-ons. Another location: `install --firefox-xpi <url>` (for example an addons.mozilla.org download URL).
- Chrome, Edge and Brave force-install only store extensions on a home PC. The policies name `chromeStoreId` from `shared/ext-ids.json` (the Chrome Web Store item, set in 0.4.2; Edge uses `edgeStoreId` when it is set, otherwise the Chrome Web Store item). Only a build without a store id names the development id, which the stores do not know. `agent/internal/core/store_test.go` and `agent/internal/policy/store_test.go` fail when the policy id is not the published one. All other policies work without the store.

### Install options

Interactive: welcome page with the limits, the Windows accounts to protect (standard accounts ticked, administrators not, "everyone on this PC" only as an option), age and PIN (4 to 8 digits, twice), then the family DNS filter (on by default; the page says what AdGuard DNS sees). The Start menu gets "Parent settings" (`http://127.0.0.1:47615/parent`). Languages: English, Georgian, Russian.

Silent: `RaiseSteadyGuardSetup.exe /S /ACCOUNTS=all /BAND=9-12 /PIN=1234 [/DNS=off]` (or `/ACCOUNTS=S-1-5-21-...,S-1-5-21-...`). `/DNS=off` starts new accounts without the AdGuard resolver.

Uninstall: Settings, Apps, or `"C:\Program Files\RaiseSteadyGuard\uninstall.exe" /S /PIN=1234`. It needs an administrator and the PIN, removes every policy value the agent wrote (values that were there before are put back), the service, `C:\ProgramData\RaiseSteadyGuard`, the shortcut and the uninstall entry.

### What runs

- Service `RaiseSteadyGuard` (LocalSystem, automatic start, restarts after 5, 10, 30 s on failure; a standard user cannot stop it). Every 5 minutes, at start and when a protected user signs in: finds the browsers, writes the policies, only values that differ.
- Policies per protected account under `HKU\<SID>\Software\Policies\...` (mode "users"), or under `HKLM` (mode "all"). Every key the agent writes in a user's hive is owned by SYSTEM with SYSTEM and Administrators full control and the user read only, inheritance off. A signed-out child's hive is loaded for a moment only by `install`, `apply-once` and `uninstall`, never by the service loop. An account that has never signed in has no profile yet: its policies are written at its first sign-in.
- New tab videos follow the focus switch: with focus mode off the extension shows none and asks YouTube for nothing. Since P2-367 it reads no channel feeds at all; with focus mode on only the thumbnails load.
- Family DNS filter: per account (`familyDnsOff` in `config.json`, a switch on the parent page). When on, Chromium browsers get `DnsOverHttpsMode` secure with AdGuard DNS Family and Firefox the locked `DNSOverHTTPS` policy; when off, those values are removed and nothing else changes.
- Browsers protected: Chrome, Edge, Brave, Firefox. Vivaldi does not document its policy support, so it is treated like Opera, Tor Browser, Yandex and the rest of `shared/unsupported-browsers.json`: closed within 3 seconds in a protected account's session, with a short message in English, Georgian or Russian.
- Clock: the day, bedtime and `now` follow a fixed UTC offset recorded at install (`utcOffsetMin`, editable on the parent page), never the Windows time zone, which a standard user may change. Summer time is not followed.
- Parent page browser list: "Active" only when that browser's extension reported in the last 15 minutes; otherwise "Settings set · extension not active yet" (or "Settings follow at the child's next sign-in").
- Update or reinstall (needs the PIN): accounts that stay keep their settings, lists, switches and token; the installer ticks the accounts already protected; the age chosen applies only to new accounts.
- Process guard: every 3 seconds, matched by exe name, version-info product name or path (a Tor Browser `firefox.exe` is matched by its path).
- PC games and chat apps (0.3.0): `shared/pc-apps.json` lists them (Windows exe, product and path; Linux program name, Flatpak id, snap name; chat apps carry `minAge` and their `terms` URL). Per account `apps` keeps only the parent's changes from the defaults (games: game time; chat apps: blocked under `minAge`), `gameMin` the daily game time (absent: the band's video minutes). The guard loop adds the seconds since its last tick (at most 10) while a game-time app runs in the account, closes game-time apps when the game time (plus granted extra minutes) is used up, at bedtime, in homework time and while paused, and blocked apps always, with the usual message at most once a minute per app and session, and one warning 5 minutes before game time ends. Game minutes and closed apps go to `usage.json`.
- Weekend, homework time and pause (0.3.0): `weekend` (`on`, minutes, bedtime of Friday and Saturday nights), `homework` (`on`, `start` before `end`, Monday to Friday) and `pauseUntil` (RFC 3339) per account. `/v1/state` sends today's limits and bedtime, `paused`, `pausedUntil`, `homework`, `homeworkEnd`, `searches` and a `schedule` the extension uses when the agent has not answered for 3 minutes. Old config files load with all of these off.
- Topic filter (0.3.1): `shared/topics.json` holds the words (en, ka, ru; `[id, pattern, weight, unless, needs]`: `unless` in the same text cancels the term, `needs` must be in it too; write `{L}` for more letters, never `\p{L}`, because a pattern that does not compile is skipped without a message), the topic sites and the helplines; `ext/content/topics.js` is the matcher (fixed rules only, no AI and no network: spelling tricks are undone first, then a search or a title with one clear word blocks, descriptions and headings need a score of 4, body text is never read). Per account `topicsOff` (absent: on); `/v1/state` sends `topics`. Blocked topic pages count under the reason `topic`. Tests: `tests/unit/e-topics.test.mjs`.
- Values terms (P2-175): term ids starting `v-` (yoga and eastern meditation, mindfulness, new age, the occult, horoscopes and tarot, Halloween, horror; en ka ru es zh el sr) and `valuesDomains` (also listed in `domains`, which Android reads). A hit made only of `v-` terms has the kind `values`: the block page says "This page isn't for your age." without the emergency line (`blocked.html?reason=topic&kind=values`; DNR rule 22 for the values sites). A Han (Chinese) pattern is matched without word edges. The parent switch is "Sensitive topics". Our recommendations are always filtered with the whole list (`ctx.feedTopics`), also with the switch off. Tests: `tests/unit/g-values.test.mjs`, `tests/e2e/d-topics.mjs`.
- Built-in videos (0.3.1; screened since P2-367): `node tools/update-videos.mjs --out candidates.json [--per 12] [--cache dir]` reads each curated channel's Videos tab with `tools/yt-public.mjs` (no outside code; `YTDLP=/path/to/yt-dlp` still uses yt-dlp). `node tools/screen-videos.mjs --in candidates.json --cache dir [--report file.md] [--dry-run]` checks every video and writes `shared/videos.json` and `shared/values-videos.json` with a `screened` header (screen version, lists used, counts, `suspended` channel ids, `drop` video ids). The ordinary grid uses these two lists, leaves out the suspended channels whole and blocks the dropped ids in the 3-5 curated mode (search results and watch pages); a list without the header gives nothing, and the build refuses a list without the current screen version. Re-run both before each release.
- Video screen (P2-367): `tools/screen-lib.mjs` reads each video's public watch page (title, description, tags, length, category, the family-safe flag, playability; captions are never fetched) and fails it on fixed rules, no AI. Page facts fail by default: no family-safe flag, under 60 seconds, live or a recorded stream, not playable, YouTube's age gate or content warning, an unreadable page, the categories News & Politics and Gaming. Any other sign-in page (private or members-only videos, YouTube's not-a-bot check) is never a verdict on the video: it counts as unreadable and is not cached. Word lists: `shared/topics.json` (the topic filter) and `tools/screen-terms.json` (politics, war, activism, profanity, game and sponsor hooks, format words, romance, origins, magic). A clear term (weight 2) fails a video anywhere; softer terms add up by field (title and tags 2 points, description 1; 2 points fail; one term counts once per field); sponsor words count only in titles and tags. A description line with a web address describes the linked page (gear, sources, contest rules): only identity, activism and politics terms are read in it (a term list may add categories with `linkLineCats`); a line of ten or more short comma-separated names (supporters, credits) is not read; the extension's feed terms (ids `f-...`, written for titles) count in titles and tags only and cost only the video; format words (`format/title`: asmr, let's play) count only in titles. A term's `unless` cancels it when found in any folded form of the text (`ext/content/topics.js`). Each term's level says what goes: the video, or its channel too (one severe failure, or 3 failures or more than a fifth of those checked, at the creator level); on a reviewed channel (pri 1 or 2) sexual, identity, occult, violence and activism hits cost only the video and an age gate counts at the creator level. Our own builds add a private term list (`GUARD_PRIVATE_TERMS`, not in this repository): without it the screen run stops unless `--public-only` is given, and such lists build only as a dev package (`node tools/build-ext.mjs --dev --dev-public-only`). The run is slow on purpose: one page every 3 seconds (`--workers`, `--spacing`); on HTTP 429 or the not-a-bot page it waits 2, 4, 6 … up to 15 minutes and stops at the 12th in a row with nothing written (the cache keeps every page read); more than 20% unreadable pages stop it too. Values entries whose page could not be read stay under `held` and are checked again next run; an entry without a valid `channelId` is left out; a video that passes again leaves the drop list. On the 3-5 curated pages only screened videos show and play (`kg:focus:channels` sends them with `screenedOnly`). Tests: `tests/unit/p-screen.test.mjs`.
- In 0.7.3 the grid and sidebar start with accessible demonstrations. See ext/background/discovery.js for the age and source checks. The channel’s screening priority is independent of recommendation order. Roughly one in ten places is for cartoons or stories. The optional family setting allows one selected story on Wednesdays and Saturdays from age nine. The browser holds the last offer date locally and up to 144 recent card IDs in session storage.
- On completion of a recent recommendation, the watch page can suggest up to three checked videos among ten cards. For children under nine and in screened mode, accept only included videos. In regular Focus mode from age nine, the worker can request up to three public YouTube watch pages with credentials omitted. It checks channel IDs and age bands, educational subject, metadata and topic rules on the device. The build-only checks remain separate. No captions are read. Test with tests/unit/r-discovery.test.mjs and tests/e2e/discovery.mjs.
- Values videos (P2-175): `shared/values-videos.json`, reviewed fables, parables and stories on the twelve themes of the RaiseSteady book. `node tools/update-values-videos.mjs --cache dir --candidates out.json` searches (`shared/values-queries.json`) and filters (length, views, topic list, junk, religious, dropped channels, caps); a review fills `approve`, `reject` and `rejectChannels` in `shared/values-review.json`; `--build out.json` writes the pool from approved ids only. Since P2-367 they share the cartoon group's place (one suggestion in ten) with the cartoon channels, a new pick every day (`valuesPicks`: seeded by day, band and language; own language first, then English; varied channels and themes). In the 3-5 curated mode these videos play like curated channels. Tests: `tests/unit/h-values-feed.test.mjs`.
- Files in `C:\ProgramData\RaiseSteadyGuard\` (SYSTEM and Administrators only): `config.json` (settings, argon2id PIN hash, one random 64-hex token per account), `state.json` (every value the agent wrote, for a clean uninstall), `usage.json` (30 days), `lockout.json`, `agent.log` (no PIN, no tokens).

Keep config, state and update records together with their protected `.copy` files. A `.damaged` file may contain sensitive data. Restrict access to administrators. Do not send it in support logs.

### Commands (`raisesteady-guard-agent.exe`)

`service`, `install --accounts all|SID,SID --band ID (--pin PIN | --pin-env KG_PIN) [--family-dns on|off]`, `uninstall`, `verify-pin`, `apply-once`, `status` (JSON, no secrets), `list-accounts [--ini PATH]`, `last-input` (used by the service itself; its exit code is the answer), `version`. Exit codes: 0 ok, 1 error, 2 usage, 3 wrong PIN, 4 PIN locked (5 wrong tries, 15 minutes), 5 needs an administrator. The installer passes the PIN in the environment variable `KG_PIN`, not on a command line.

### Localhost API (127.0.0.1 only)

Endpoints: `/v1/state`, `/v1/usage`, `/v1/event`, `/v1/grant`, `/v1/pin`, `/v1/request` for the extension (JSON, header `X-KG-Token`), and `/parent` for the parent page. Code: `agent/internal/api/`.
- Every response: `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. Hosts other than `127.0.0.1:<port>` and `localhost:<port>` get 421 (DNS rebinding).
- `Origin` absent, `chrome-extension://<our id>` or `moz-extension://<uuid>`: allowed, the origin is echoed in `Access-Control-Allow-Origin` (never `*`). Any other origin, and any preflight from one: 403.
- Token missing or unknown: 401. More than 300 calls a minute per token: 429. POST bodies must be `application/json`, at most 16 KB.
- `/v1/usage`: each field capped to the seconds since that browser's last report, at most 120 (a browser's first report: 60).
- `/v1/pin`: right PIN `200 {"ok":true}`; wrong `200 {"ok":false,"error":"pin","triesLeft":n}`; locked `429 {"ok":false,"locked":true,"retryAfterSec":n}`. `/v1/grant` answers a wrong PIN with 403 and the same body. The lock is shared by the API, the parent page and the uninstaller.
- `/v1/grant` extra: 1 to 120 minutes, at most 240 a day; `resume` ends a pause. `/v1/event` reasons: adult, gambling, bypass, social, content, video, time, bedtime, homework, paused, parent (at most 5000 a day).
- The usage endpoint discards legacy search text. With reporting enabled, a current extension can send a scoped, deduplicated batch of counts for learning, nature and creative searches. Counts come in groups of five. Many searches do not count. Old words can be deleted without viewing and expire after 30 days. Browser and provider histories are separate.
- `/v1/request` (no PIN): `{"kind":"site","domain":...,"note":...}` or `{"kind":"time","note":...}`; note at most 140 characters; up to 20 open per account, dropped after 7 days, the same request as the newest one is not added twice (`"dup":true`). The parent page answers it (`/parent/request`).
- PIN tries are counted per source (parent page, each extension token, the installer); the parent page shows today's wrong tries.
- Parent page `/parent`: PIN login, session cookie `HttpOnly; SameSite=Strict; Path=/parent` without Max-Age (10 minutes absolute), PIN inputs `autocomplete="off"`, a CSRF token in every form, same-origin checks (Origin and Sec-Fetch-Site), CSP `default-src 'none'`, no JavaScript. Saving applies the policies at once.

### Tests

- `.github/workflows/upgrade.yml` runs on every change to `main` that touches the program and again in every release. On nine Linux systems and three Windows systems it installs the published 0.7.3, sets it up, updates it with the command that 0.7.3's own updater uses, and compares settings, PIN, today's time and browser policies (`tests/upgrade/from-073.sh`, `tests/upgrade/rehearse-upgrade.ps1`). Known losses that 0.7.3 itself caused are listed as such. The older versions that update themselves (0.4.6, 0.4.7, 0.5.0, 0.7.1 and 0.7.2) go straight to the new one on Ubuntu, Fedora and Windows; their files are pinned in `tests/upgrade/published.sha256`. Use these scripts only on computers that can be thrown away.
- `go test ./...` in `agent/` (fake registry, fake processes, httptest): policy maps per band and browser, the family DNS switch, per-user versus HKLM, rewrite only on change, uninstall removes only ours, install and uninstall flows, API token, origin, preflight, caps, PIN lockout, parent-page CSRF and cookies.
- `.github/workflows/windows.yml` (in the Nexodyne repository: `kidguard-windows.yml`), on windows-latest: build, silent install for everyone, service and recovery, Chrome, Edge and Firefox policies and managed config, ACL of the data folder, API with the token, web origin refused, wrong PIN refused, uninstall, HKLM\SOFTWARE\Policies equal to before; then per-user mode with `/DNS=off` for a new standard user, owner and ACL of the keys, that user failing to change, create or delete policy keys, and Edge (and Chrome) started as that user showing the policies on edge://policy / chrome://policy (reported as not verified when the runner cannot start a browser as that user).

## Linux packages

### Build

```
go install github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.47.0   # once
NFPM="$(go env GOPATH)/bin/nfpm" tools/build-linux.sh       # vet, go test, programs, .deb, .rpm, .tar.gz in dist/linux/
tools/build-linux.sh --no-packages                          # programs only (no nFPM needed)
```

`KG_VERSION=0.4.4` sets the version (default 0.4.4). The Mozilla-signed add-on in `signed/` (or `dist/raisesteady-guard.xpi`) ships in the packages as `/usr/lib/raisesteady-guard/raisesteady-guard.xpi`; it is used only where a parent asks for it (see Firefox below).

### Install with no terminal (0.4.2, P2-194)

- The package asks nothing (no debconf, no terminal questions). `linux/postinstall.sh` runs `raisesteady-guard package-install` and never fails the package manager.
- `package-install` on a new install writes a waiting configuration (`setupPending`: every account, the oldest age band's content rules, no time limits, no PIN), writes the browser policies, enables and starts `raisesteady-guard.service`, and opens the parent page for the person at the screen. On an update it keeps the settings, rewrites the policies with the current ids and restarts the service. Where systemd is not running (an image being built) the unit is only enabled.
- Opening the page: root asks logind for the active graphical session, then starts `raisesteady-guard open-page --wait` in that person's own systemd user manager (it holds the desktop's environment on GNOME, Wayland and X11). `open-page` tries `xdg-open`, `gio open`, the desktop portal (`OpenURI`), and last shows a notification with the address.
- `/etc/xdg/autostart/raisesteady-guard-setup.desktop` runs `open-page --login` at sign-in: it opens the page only while the setup waits and only for an administrator, and it makes the app-menu shortcut visible again if a copy in the person's own folder hides it (`Hidden=true` or `NoDisplay=true` in `~/.local/share/applications/raisesteady-guard.desktop`; the copy is renamed, not deleted). No code of ours writes such a copy.
- First-run setup on the parent page: while `setupPending` is set, `/parent` shows only the setup (terms, age, PIN twice, family DNS filter). `POST /parent/setup` sets the PIN and the chosen age's limits for every account; the account token does not change, so the browsers keep working. `GET /parent/state` answers `{"app":"RaiseSteady Guard","setup":true|false}`. Until the PIN is set, anyone at the computer can finish the setup.
- `sudo raisesteady-guard setup` (terminal) still works, before or after the page; nothing needs it.

### Browsers and policy files

| Browser | Policy file | Extension from |
|---|---|---|
| Google Chrome | `/etc/opt/chrome/policies/managed/raisesteady-guard.json` | Chrome Web Store |
| Chromium (deb, rpm) | `/etc/chromium/policies/managed/raisesteady-guard.json` | Chrome Web Store |
| Chromium (Ubuntu, snap) | `/etc/chromium-browser/policies/managed/raisesteady-guard.json` | Chrome Web Store |
| Microsoft Edge | `/etc/opt/edge/policies/managed/raisesteady-guard.json` | Chrome Web Store (`edgeStoreId` when set) |
| Brave | `/etc/brave/policies/managed/raisesteady-guard.json` | Chrome Web Store |
| Yandex Browser | `/etc/opt/yandex/browser/policies/managed/raisesteady-guard.json` | Chrome Web Store |
| Chromium families with other policies | `zzz-raisesteady-guard.json` in the managed directories above when a later file is needed | Same store as above |
| Firefox (deb, rpm, snap), Firefox ESR | `/etc/firefox/policies/policies.json`, `/etc/firefox-esr/policies/policies.json` (merged, other tools' values kept) | addons.mozilla.org |
| Firefox (Flatpak, all users) | `/var/lib/flatpak/extension/org.mozilla.firefox.systemconfig/<arch>/stable/policies/policies.json` | addons.mozilla.org |

- Chromium family: `ExtensionInstallForcelist` is `<chromeStoreId>;https://clients2.google.com/service/update2/crx`, the allowlist and the managed settings (`3rdparty.extensions.<id>`) use the same id, the blocklist is `*`.
- Yandex Browser (Linux only): `YandexProtectedMode` is false, because protected mode opens pages with extensions switched off and a person can turn it on by hand. The store's extension up to 0.4.1 reports itself as `chrome`; the agent reads `YaBrowser/` in the request's User-Agent and counts it as `yandex`. The beta (`/opt/yandex/browser-beta/`) and copies elsewhere are closed.
- Vivaldi and Opera stay closed: nothing shows that they honour these policies at run time, both have a built-in VPN without a documented policy, and Vivaldi's own settings can ignore Chromium policies. Tor Browser and the rest of `shared/unsupported-browsers.json` stay closed too.
- Firefox: `install_url` is `https://addons.mozilla.org/firefox/downloads/latest/raisesteady-guard/latest.xpi` for every Firefox. A snap or Flatpak Firefox cannot read a file of the system, so it never gets a `file:` address. For a PC without internet and a deb or rpm Firefox: `sudo raisesteady-guard setup --firefox-xpi file:///usr/lib/raisesteady-guard/raisesteady-guard.xpi`; the choice is kept across updates.

### Release rule: the stores first

The package installs whatever the stores serve, so the stores must have the package's extension version before a release:

```
cd agent && KG_ONLINE=1 KG_EXPECT_EXT_VERSION=0.4.4 go test ./internal/core -run TestStoresPublishTheseIDs -v
```

It asks the Chrome Web Store and addons.mozilla.org for the ids in `shared/ext-ids.json` and fails when an id is not public or a store serves a different version. The release job also compares downloaded packages against the new ZIPs with `python3 tools/check-store-payloads.py`. addons.mozilla.org version numbers can be used once: a version signed as unlisted cannot be listed later, so a listed release takes a new number.

### The release itself

Needed on the computer: `gh` (signed in), Node, `python3`, `curl`, the signing key (`--key FILE`), Java 17 and the Android SDK's `apksigner` (`JAVA_HOME`, `ANDROID_HOME`).

1. Both stores serve the new extension. Commit Mozilla's signed file as `signed/raisesteady-guard-firefox.xpi`. The packages carry it.
2. All workflows on `main` have passed. Tag that commit `vX.Y.Z`. Never move a tag.
3. `.github/workflows/release.yml` builds everything from the tag, compares it with the stores, updates the published 0.7.3 on every system and only then makes a **draft** release. Nobody is offered anything yet. It refuses if the tag already has a release. Never publish the draft on the GitHub page: only `--publish` in step 5 makes sure that the feed is there.
4. In a clean checkout of the tag, `node tools/release-check.mjs vX.Y.Z` prints every reason against the release: the source, the run and each of its jobs, every file against the run's own files, the stores, the Android entry and the public feed. It changes nothing.
5. `node tools/sign-update.mjs vX.Y.Z` asks the same questions each time and stops at the first reason. Use it in this order: `--dry-run` prints the feed (it needs the key too, and refuses a wrong one), `--out FOLDER` writes it signed for a rehearsal with a real installed copy, no option attaches it to the draft, `--publish` makes the draft public and reads the address that installed copies use.
6. `gh workflow run public-update.yml -f from=0.7.3 -f to=X.Y.Z` installs the published older version on clean Linux and Windows computers and only waits: its own updater has to find the new version at the public address, install it and keep the settings, PIN and time used (`tests/upgrade/public.sh`, `tests/upgrade/public.ps1`).

If a step stops:

- Before `--publish`, installed copies see nothing. Correct the cause and run the step again. After a change of the source, the version needs a new number once its tag is public.
- The release run has to run again: first delete its draft, then start the whole run again, not only the failed jobs. The files and the tests must come from one run.
- The draft has only one of the two feed files: delete that file from the draft and run step 5 again.
- The release is public without its feed, or step 6 fails: `gh release edit vX.Y.Z --draft=true`. Then `https://github.com/tengotengo23/raisesteady-guard/releases/latest` must lead to the version before, and copies that have not updated are offered nothing new. Look at the logs and go on at step 4. Copies that have already updated stay on the new version.

Installed copies ask for the feed every six hours, so a public release without its feed would offer them nothing, and a wrong file would reach them all. A bad release needs a higher version signed with the same key. Never replace a signed file.

### Check on a real desktop

The Linux workflow (`.github/workflows/linux.yml`; in the Nexodyne repository: `kidguard-linux.yml`) installs the .deb with no questions and checks the service, the policy files, the browsers and the removal. It has no desktop session, so one check stays by hand, on Ubuntu with GNOME on Wayland: double-click the .deb, type the password, and the parent page must open by itself; then finish the setup on the page, look at the extension in each browser, and sign out and in again to see the app-menu shortcut.

## Extension

One Manifest V3 codebase in `ext/` for Chrome, Edge, Brave and Firefox (140+); Vivaldi is closed as unsupported (see above).

Build (Node 20+):

```
node tools/build-ext.mjs          # dev and store builds, zips
node tools/build-ext.mjs --dev    # dev builds only
```

- `dist/chromium-dev/`, `dist/firefox-dev/`: dev builds. The Chromium one carries the development public key (stable id in `shared/ext-ids.json`) and turns on the test hook `kg:core:test`. Load unpacked for testing only. The matching private key is kept outside the repository.
- `dist/chromium/`, `dist/firefox/` and `dist/raisesteady-guard-<version>-{chromium,firefox}.zip`: store builds, without the key and without the test hook.
- The build copies `shared/*.json` into `ext/data/` (never edit `ext/data/` by hand), writes the display name from `ext/ui/brand.js` (`APP_NAME`) into `_locales`, makes the icons if missing, and checks every file the manifest names, the rulesets (valid JSON, unique ids, 12 MB in total at most) and the translation keys.
- Block lists: `tools/build-lists.mjs` rebuilds `ext/rules/*.json` from the open lists named in [SOURCES.md](../SOURCES.md); `tools/build-cosmetic.mjs` rebuilds `ext/rules/cosmetic.css` from EasyList.

Modes:

- Managed (the Windows agent wrote the browser policy): settings come from `storage.managed` (`ext/managed_schema.json`) and the agent at `http://127.0.0.1:<agentPort>` with `X-KG-Token`. Parent settings are on the agent's `/parent` page.
- Standalone (no policy, for example a Mac or a test machine): the options page sets age, PIN (PBKDF2-SHA256, 150 000 rounds), limits, bedtime and lists in `storage.local`. Without the Windows app a child who can open the extension settings can remove the extension; the options page says so.

Tests:

```
npm install                       # puppeteer, for the Chrome tests
node --test tests/unit/
node tools/build-ext.mjs --dev && node tests/e2e/a-e2e.mjs && node tests/e2e/b-e2e.mjs
node tests/e2e/c-managed.mjs      # managed mode against the Go test server (needs Go)
npx -y web-ext@10.8.0 lint -s dist/firefox
```

The Chrome tests map every host to a local server, so no real site is contacted (`b-e2e.mjs` also opens live YouTube when it can). `c-managed.mjs` starts `TestServeForE2E` (the real API and parent page on 127.0.0.1:47616, PIN 2468, a clock moved to a Wednesday), puts the dev build in managed mode through the dev-only test hook, and checks "Ask a parent", the paused page, the homework page, the searches in the report and the popup lines.

Permissions and why (for store review):

| Permission | Why |
|---|---|
| `storage` | settings, today's time, the offline queue for the agent |
| `declarativeNetRequest` | block listed sites, safe search, the YouTube Restricted Mode header, time and bedtime blocks |
| `webNavigation` | remember which site a tab tried to open, so the block page can name it and a parent can allow it |
| `alarms` | count time every 30 seconds, start a new day at midnight, check bedtime |
| `notifications` | the 5-minute warning, break and bedtime reminders |
| `idle` | stop counting browsing time when nobody uses the computer (60 s) |
| host `<all_urls>` | the page check on each page, the video timer, redirect rules and headers, and the local agent on 127.0.0.1 |

No `tabs`, `scripting`, `cookies` or `history` permission is used.

## Android app (`android/`)

Kotlin and Jetpack Compose, minSdk 29, targetSdk 36. The build needs only JDK 17 and the Android SDK (no Node): `android/build-logic` packs `shared/` and `ext/rules/` into the app's assets at build time.

```sh
cd android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug   # JVM tests, lint (MissingTranslation is an error), debug APK
./gradlew :e2e:assembleDebug :e2e:assembleDebugAndroidTest           # the test app and its end-to-end tests
E2E_OUT=build/e2e bash tools/e2e.sh                                  # on one chosen emulator, never on a phone (E2E_SERIAL names it)
```

- End-to-end tests (`android/e2e`, another app so its traffic goes through the filter): SetupTest, FilterTest, GameTimeTest, GuardTest, ReportTest, ParentTest, LookTest. CI runs them on emulators with API 36 and 29 (`.github/workflows/android.yml`); LookTest saves screenshots of every screen at font scale 1.0 and 2.0, light and dark, in the `e2e-api*` artefacts (`screens/look/`).
- Debug builds only have test hooks (`app/src/debug`): settings and filter start, a clock offset, the child screens, a status and look log receiver. Release builds have none.
- Texts: `app/src/main/res/values*/strings*.xml` in English, Georgian and Russian; every string needs all three.
- RS emoji: `bash tools/emoji-to-vd.sh` converts the repo's `emoji/svg` files to `res/drawable/rs_*.xml` (svg2vectordrawable 2.9.1, pinned); commit the output.
- Version: `android/version.properties` (`versionName`; versionCode = major x 1,000,000 + minor x 1,000 + patch). Release tags do not set it.
- Signed release APK (owner's Mac): the key is `~/Developer/keys/guard-android/guard-release.p12` (PKCS12, RSA 4096, 30 years), its passwords in `passwords.env` next to it (mode 600), never in the repository. `bash tools/sign-release.sh` builds `raisesteady-guard-android-<version>.apk`, checks it with `apksigner verify` and prints the certificate SHA-256. Keep this key: Android updates and a later Play listing ("use my own key") need the same one.
- Releases: `.github/workflows/release.yml` (job `android`) signs the APK only when the repository secrets `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` exist; otherwise it builds the APK for the record and the release notes say the Android app is not in that release.
- Emergency numbers (P2-251): no helpline on any child screen. `shared/emergency.json` (built by `tools/update-emergency.mjs`; `--from file.wiki` for an offline copy) feeds `ext/ui/emergency.js`, which fills `#sos` on the topic, bedtime and pause pages; the country list starts at the country of the time zone, then the browser's region (`navigator.languages`) and the child's choice is kept in localStorage `kg-sos-country`. PIN boxes are `type="text"` with `.kg-pin` (`-webkit-text-security: disc`, Firefox 114+), so no browser offers to save the parent PIN; the agent also writes Firefox's `PasswordManagerExceptions` for its parent page. Known trade-off: a screen reader reads the digits of a `type="text"` box aloud, and the text can be copied; accepted, as the PIN is typed by the parent. A PIN a browser saved before 0.4.3 stays until the parent removes it (README). Tests: `tests/unit/k-emergency-pin.test.mjs`, `tests/e2e/d-topics.mjs`.
- News from RaiseSteady (P2-252): one public file, `https://raisesteady.com/guard/news.json` (`{"v":1,"items":[...]}`; at most 5 items, id `[0-9a-z-]{1,40}`, YYYY-MM-DD dates, hidden on and after `until` by the local date, title 80 and body 600 characters of plain text, links only `https://raisesteady.com/...` or `https://github.com/tengotengo23/...` without dot segments). Read only when the unlocked parent page (agent: `internal/news`, cache file, 6 h, 3 s, no cookies, no redirects) or the standalone options page (`ext/ui/news.js`, `storage.local` `newsCache`, `newsChoice`, `newsHidden`) opens with news on; never on a child screen or a timer; managed mode shows nothing. The choice is asked at setup (unchecked by default); installs from before 0.4.4 stay unchosen until the parent turns it on. Text is shown as text only (Go templates; `textContent` in the extension); the parent page stays without JavaScript and its CSP is unchanged. The feed address is fixed; only Go tests change it. Tests: `agent/internal/news`, `agent/internal/api/news_test.go`, `tests/unit/l-news.test.mjs`.
