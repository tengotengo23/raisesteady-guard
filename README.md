# RaiseSteady Guard

Free, open-source child-safe browsing for Windows and Linux computers: one installer (or package) and one browser extension. A parent installs it once. It makes the child's browsers safer and keeps browsing within an age-based daily time. There is also an app for Android phones and tablets: see [Android](#android).

Made with AI, provided without any guarantee, and supported on a voluntary basis: see [About this project](#about-this-project).

**Version 0.7.3** rotates age-matched videos on each visit. Use **Show different videos** for another set. From age nine, regular Focus mode can check additional YouTube suggestions when a recommended video ends. Turn on the screened list to keep suggestions within the included collection. [Download the latest desktop release](https://github.com/tengotengo23/raisesteady-guard/releases/latest). Check the extension version and last report for each browser on the parent page after installation. Browser policies alone cannot confirm that the extension is running.

## Try the new family features

1. Open the parent page on the child's computer and sign in with your PIN. Select the account. Today’s overview links to requests, limits, pause, browser checks and the seven-day report. Linux browser policies can affect every account on the computer.
2. Choose **Learning and AI**. You can restrict YouTube to the age list, include optional reading and stories from age nine and block known AI services. Screening uses titles and descriptions. A video can still contain material the filter misses. In managed screened mode a child can request one video for 15 minutes. Review the exact ID. You can end access early. A permanent site approval is broader.
3. With the AI switch on, the extension blocks listed chat and answer sites. The desktop agent also closes recognized ChatGPT, Claude Desktop and LM Studio processes in covered accounts. Save open work first. Built-in assistants, unlisted or renamed apps, new websites, other devices and some embeds may still be available.
4. In a new tab, predict which way a lever will move, try maths hints, or open a RaiseSteady story, quiz or game. From age nine, enter the three numbers of a simple equation and solve a new one without hints. Basic exercises and hints run locally and stay free.
5. Open **Family audiobook** in a new tab to add a recording you may use. A parent chooses the file and confirms with a PIN. Listen on this profile and resume from the bookmark. Pause and bedtime close the shelf.

### A little time to finish

At the daily browsing or video limit, a parent can enter the PIN on the blocked page or answer a time request from the desktop parent panel. Choose the short extension for **5 minutes**, then **3 minutes** at the next stop, then **1 last minute**. The separate longer parent grants are unchanged.

To let your child take these steps independently, turn on **Let my child take short extensions without a PIN** under **Learning and AI** and save. It starts off. In a standalone browser use the extension settings. Both the managed extension and desktop agent need version 0.7.1 or later. Today's overview shows the number taken.

- The clock starts when the extension is granted, even if the page is closed. Each step has to finish before the next one can start. Browsing and video share one sequence per day and protected account. A standalone extension tracks its own browser profile.
- The timer ends early at bedtime, homework time or midnight. If just 30 seconds remain before bedtime, that is all the time available. Pauses and content restrictions still apply. PC game limits stay separate.
- When the last minute ends, the regular limits return. A new sequence is available the next day when the daily limit is reached again.

### Guard AI maths preview

Open **Guard AI** in the PIN-protected parent panel. Choose the protected profile, then **Enable for this profile**. Check that the managed browser reports the 0.7.1 extension. A child can then choose **Maths** on a new tab.

Try the equation 3 × ? + 5 = 20. If the learner enters 25 when asked to take away the extra amount, the tutor asks which operation undoes addition. Once they find the two steps themselves, a new question tests whether they can repeat the reasoning without help. A later visit starts with a fresh unaided check. In the parent view, “1 / 3” means one out of three. Another try never changes the first-try count.

The model estimates when to offer more steps or a harder problem. It uses a short history and a small library of written prompts. It cannot read a worksheet, accept chat messages or grade a child. A shared computer profile has a shared report. **Turn off and erase progress** clears that profile’s practice history. Basic practice and the parental setting for blocking known AI services work independently.

The parent controls are local. Phone pairing and remote commands are future work. To help, [join development](CONTRIBUTING.md) or use **Submit an idea** on the parent page.

## What it does

**On the child's Windows account** (on Linux: every account on the computer, see [Install on Linux](#install-on-linux)), checked again every 5 minutes:
- Google safe search and YouTube Restricted Mode in Chrome, Edge and Brave; Bing safe search in Edge. In Firefox, and for Bing in Chrome and Brave, safe search comes from the family DNS filter (and from the extension once it is installed).
- the family DNS filter (AdGuard DNS Family) in all four browsers, unless the parent switches it off
- no search suggestions while typing in the address bar in Chrome, Edge, Brave and Firefox: the browser shows only the child's own history and bookmarks
- no private or guest windows and no other extensions; pop-ups and notification requests are blocked; developer tools are off under 13
- in Chrome, Edge and Brave the child also cannot delete browsing history or add browser profiles, and dangerous downloads are blocked
- learning and play bookmarks (Khan Academy, TypingClub, TED-Ed and others)
- other browsers (Opera, Tor Browser, Yandex, Vivaldi and more) are closed in the child's account
- PC games and chat apps: Roblox, Minecraft, the Epic Games Launcher with Fortnite, Steam, Battle.net, Riot Client (League of Legends, Valorant), EA app, Ubisoft Connect, Discord, Telegram Desktop and WhatsApp. The parent sets each to Allowed, Game time or Blocked. Game time is a daily limit (at first the video time of the age; extra minutes a parent gives count for games too); apps on game time are closed when it is used up, at bedtime, in homework time and while the internet is paused, and blocked apps are always closed, with a short message to the child and one warning 5 minutes before game time ends. Chat apps start blocked under the minimum age in their own terms (Discord and WhatsApp 13, Telegram 18) and allowed from it

**The browser extension:**
- blocks adult, gambling and filter-bypass sites from open block lists (about 170,000 sites), and checks each page as it opens
- daily browsing time and video time for the child's age, a bedtime, and a break reminder every 20 to 45 minutes
- weekend times (optional): other minutes on Saturday and Sunday, and another bedtime on Friday and Saturday nights
- homework time (optional): a window on school days (Monday to Friday) when only learning sites and the parent's allowed sites open
- "Pause the internet" for 30 minutes, 1 or 2 hours, or until 06:00 the next morning: every site shows a calm "paused" page
- "Ask a parent" on the block page and the time-is-up page: the child can send a request (this site, or more time) with a short note; the parent answers on the parent page, or with the PIN on the spot
- no search suggestions in the search boxes of Google, Bing, DuckDuckGo, Yahoo, Ecosia and Yandex
- the words the child searches for on Google, Bing, DuckDuckGo, Yahoo, Ecosia, Yandex and YouTube, for the parent's report (on unless the parent switches it off; the extension's window tells the child)
- YouTube with a single search box, selected learning videos in place of the feed and no Shorts feed. The age list ships with the extension. Use **Show different videos** to rotate choices. The list also changes with each new visit. Some optional stories can appear from age nine with parent approval, once on Wednesday and once on Saturday at most. In screened mode, including ages 3–5, only listed watch IDs or a temporary parent approval can play through the supported watch page. Other ages can use the broader Focus mode.
- a topic filter with six groups, all on for every age (3 to 17): sexual content (always on); sexual orientation and gender identity; violence, horror and fighting; evolution and the Big Bang; yoga and meditation practices, horoscopes, tarot, witchcraft and Halloween; pranks, conspiracies, brain-rot and dangerous challenges. The parent can switch off any group except the first, one by one. It blocks searches, pages and YouTube videos in these groups, in English, Georgian and Russian (the newer words also in Spanish, Chinese, Greek and Serbian)
- the topic filter reads the search words, the page title and description, the main headings, the web address and YouTube titles. It uses fixed word and site lists on the PC: no AI, nothing is sent anywhere. It also sees through common spelling tricks (gaps, dots or emoji between letters, digits for letters, look-alike letters, repeated letters, hidden characters, hashtags)
- helplines (findahelpline.com, child helplines on 116 111, Samaritans and others) are never blocked by the extension, at bedtime and in a pause too. No child screen sends children to a helpline: the topic, bedtime and pause pages say "In an emergency, call 112 from a phone" (the number for the country; the list starts at the browser's region, and the child can pick another country). A parent can allow a site with the PIN
- social networks (Instagram, Facebook, X, Snapchat, Reddit, Discord, Pinterest and others) are blocked at every age. A parent can allow one with the PIN; it then opens without the feed. Short-video sites (TikTok, Likee, Triller and others) and the reels, clips and Shorts pages of other sites stay blocked even when the site is allowed
- nothing the extension recommends (new-tab videos, the YouTube list) belongs to a blocked group
- an ad blocker
- learning sites do not count towards the daily time

**For the parent:** a settings page on the PC, behind a PIN, with the child's open requests first, "Pause the internet", and a 7-day report (time per day, game minutes, and for a picked day the searches and the apps that were closed). Nothing is sent to us.

Default daily times (a parent can change them):

| Age | Browsing | Video | Bedtime | Social networks | Short video |
|---|---|---|---|---|---|
| 3-5 | 60 min | 30 min | 19:30-07:00 | blocked | blocked |
| 6-8 | 90 min | 45 min | 20:00-07:00 | blocked | blocked |
| 9-12 | 120 min | 60 min | 21:00-07:00 | blocked | blocked |
| 13-15 | 120 min | 90 min | 22:00-06:30 | blocked | blocked |
| 16-17 | 120 min | 90 min | 23:00-06:30 | blocked | blocked |

Video time is part of browsing time, not added to it. The defaults are based on the WHO guidelines for children under 5 (2019) and the Canadian 24-Hour Movement Guidelines for ages 5 to 17.

## What it does not do

- It covers web browsers and the PC games and chat apps listed above. Other programs are not covered.
- On Windows a listed app is found by its file name and by the product name inside the file, so renaming it does not get round it; a changed copy is not covered. On Linux it is found by its program name, Flatpak id or snap name, so a renamed copy in a home folder is not caught. Of the listed apps only Steam, Minecraft, Discord and Telegram Desktop have Linux versions from their makers.
- Closing Steam does not always close a game started from it, and games bought on Steam are not listed one by one. Game time counts while a listed game or launcher is open, also minimized.
- Search suggestions are switched off, not filtered. In the search boxes of other search sites, and in browsers without the extension, the site's own suggestions can still show; on Android only the separate suggestion addresses (Google's, YouTube's, Bing's, Ecosia's, Yandex's) are blocked, not the suggestions a search site sends from its own address.
- Pause, homework time, searches and "Ask a parent" are in the browser extension, so they work only where it is installed (see below). PC apps are closed by the service in any case.
- Requests stay on the PC: a parent sees them on the parent page of the same computer, not on a phone.
- The short-video rows that Google and Bing put inside their search results are not removed; opening one leads to a blocked page or a normal video page.
- Short-video addresses on a listed social site the parent allowed (/reel, /reels, /shorts, /stories, /clips, /spotlight) open the block page, also when the site moves there inside the page without loading a new one. Short videos that play inside a feed or a post without changing the address are not caught, and on sites outside the list the extension sees only the address.
- With "Everyone on this PC" on Windows, and always on Linux, the PC apps, the pause and the searches apply to every account, the parent's too.
- Roblox is covered from roblox.com and from the Microsoft Store (by its install folder); Minecraft only through Mojang's own launcher, not through other launchers.
- The child needs a standard account, not an administrator one (on Linux: no sudo). An administrator can remove it.
- It does not follow clock changes. The day and bedtime use the clock offset set at install, so changing the time zone gives a child no extra time. When summer or winter time starts, change the offset on the parent page.
- The topic filter works on words only. Pictures, videos without a telling title, sound, and pages with few words are not checked. Fixed rules cannot understand meaning: new slang, invented spellings, other languages and indirect wording get through, and a page about something else can be blocked by mistake (a parent can allow it with the PIN). It does not read the body text of pages, so a long article that mentions the topic once is not blocked. Apps other than browsers are not covered. A family DNS filter or another filter set up on the PC or the router is outside the extension and could still block a helpline.
- No filter is perfect. Stay close and talk with your child.

## About this project

- **Made with AI.** The code was written by an AI assistant and checked with automated tests and reviews. No independent expert has audited it.
- **No guarantees.** It is provided "as is", without any guarantee or warranty of any kind, to the extent permitted by law. It may miss unsuitable sites, a child may find a way round it, and it may not work on every PC. Nexodyne Limited and the contributors take no responsibility for any loss or damage from installing or using it, to the extent permitted by law (see also sections 15 and 16 of the [GPL-3.0](LICENSE)).
- **Part of RaiseSteady.** Guard comes from [RaiseSteady](https://raisesteady.com), where families find learning games, bedtime stories and quizzes, free with an account.
- **Support is voluntary.** Questions and bug reports are welcome in [Issues](../../issues), but there is no promise of an answer or a fix. Installed copies update themselves when a new release is published, as long as we publish one (see Privacy).

## Before it fully works on a home PC

On a home PC, Chrome, Edge and Brave install a required extension only from their own stores, and Firefox only one signed by Mozilla.

- **Linux (from 0.4.2):** Chrome, Chromium, Edge, Brave and Yandex Browser install the extension from the Chrome Web Store, and Firefox from addons.mozilla.org. Nothing is left to do by hand.
- **Windows, Firefox:** the extension is signed by Mozilla and comes with the installer. Firefox installs it by itself the next time it starts.
- **Windows, Chrome, Edge and Brave:** the installer sets browser policies. Check the version and last report on the parent page. If the extension is missing, install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/kjfgpfhdfdilbkibcegclnbnlfkokcke) and check again. Time limits, page checks and YouTube controls need a working extension.

## Install on Windows

1. Download `RaiseSteadyGuardSetup.exe` from [Releases](../../releases).
2. Release files are not code-signed yet, so Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**.
3. Windows asks for an administrator. Choose the child's Windows account, the child's age and a PIN, and whether to use the family DNS filter.

The parent page is in the Start menu as "Parent settings". Languages: English, Georgian, Russian.

Keep the PIN safe: changing the settings and removing it need it (updates arrive by themselves and do not ask for it), and there is no way to reset it yet. Five wrong PINs lock it for 15 minutes. Browsers do not offer to save the PIN (from 0.4.3). If Firefox saved it before, remove it: Firefox menu, Passwords, search for 127.0.0.1, and remove the entry. In Chrome or Edge: Settings, Passwords (Password Manager), the same search.

## Install on Linux

For 64-bit Linux with systemd (Intel and AMD, or ARM: take the files marked arm64 or aarch64). From [Releases](../../releases):

- **Ubuntu, Debian, Linux Mint:** download `raisesteady-guard_<version>-1_amd64.deb`, double-click it, choose Install and type your password. No terminal is needed. (In a terminal: `sudo apt install ./raisesteady-guard_<version>-1_amd64.deb`.)
- **Fedora and other RPM systems:** `raisesteady-guard-<version>-1.x86_64.rpm`: double-click it, or `sudo dnf install ./raisesteady-guard-<version>-1.x86_64.rpm`
- **Other Linux (Arch and others):** `raisesteady-guard-<version>-linux-amd64.tar.gz`, unpack it, then `sudo ./install.sh` in that folder

That is the whole install. The browsers are protected at once: safe search, the family DNS filter, no private windows, and the extension, which each browser installs by itself from its store the next time it starts (this needs an internet connection).

Then the parent page opens in your browser. Read the terms, choose your child's age and a PIN, and keep or switch off the family DNS filter. The time limits start when you finish this. If the page does not open, choose "RaiseSteady Guard" in the app menu, or go to http://127.0.0.1:47615/parent. Until you choose the PIN, anyone at the computer can finish the setup, so do it straight after the install.

Chrome and browsers like it then show "Your browser is managed by your organization". That is RaiseSteady Guard: it is how the safe settings stay locked.

On Linux, browsers read these settings for the whole computer, so they apply to every account on it, including the parent's. It is made for the computer the child uses. Protected browsers: Chrome, Chromium, Edge, Brave, Yandex Browser and Firefox from their deb, rpm or snap packages, and the Firefox Flatpak installed for all users. Other browsers (Vivaldi, Opera, Tor Browser and more), and copies of the protected ones elsewhere, are closed. A browser that cannot see the settings (a trick some advanced users try) is closed too. In Yandex Browser, protected mode is switched off, because it turns extensions off. The parent page is in English, Georgian or Russian.

For advanced users, `sudo raisesteady-guard setup` in a terminal still does the same setup (see [docs/DEVELOPING.md](docs/DEVELOPING.md)).

## Android

RaiseSteady Guard for Android (version 1.0.0, Android 10 or later) is an app the parent installs on the child's phone or tablet. No account, no cloud and no parent phone: the parent uses a PIN on the child's device. Nothing is sent to us. Status: early; tested in automated runs on Android emulators (Android 10 and 16), not yet by families on real phones.

**What it does:**
- A site filter on the whole device, run as a local VPN that sees only the names of the sites looked up (DNS): adult, gambling and filter-bypass sites are blocked; Google, Bing and DuckDuckGo use safe search; YouTube uses Restricted Mode (Google documents that this also covers the YouTube app; we test the addresses, not every video); social network and short-video sites are blocked at every age; sites mainly about these topics (sexuality and gender identity, horoscopes, tarot, yoga) are blocked at every age (the "Sensitive topics" switch on the parent page, as in the browser extension). The family DNS filter (AdGuard DNS Family) is on unless the parent switches it off. Helplines are never blocked. The parent can block or allow single sites.
- Apps: each app is Allowed, on Game time or Blocked. Games start on Game time, social and short-video apps start blocked at every age, chat apps under the age in their own terms, known filter-bypass apps (Tor, Psiphon, Opera with its built-in VPN) are blocked. Game time is one daily time for all of them, with a bedtime, weekend times and homework time, a warning 5 minutes before it ends, and a calm screen for the child that says why an app is closed. The parent can pause game-time apps or give 15 or 30 more minutes with the PIN.
- Without the PIN, the app cannot be removed (it is a device admin app) and its own pages in Settings are covered by a PIN screen: App info, its accessibility page, VPN, Private DNS, date and time, developer options and others. The Accessibility list itself stays open, so a child can always turn on TalkBack and other aids.
- A report on the device for the parent: minutes of game time and the apps used most, today and for the last 7 days. The sites opened are not kept.

**What it cannot do on Android** (without becoming the device's owner app, planned for later):
- stop a factory reset or safe mode, both of which remove or switch off the app;
- switch on Always-on VPN or set Private DNS by itself: setup shows the parent where to switch them on;
- protect guest users, other users or a private space (the filter covers one user);
- protect cloned or dual apps and a work profile (they run as another user);
- stop someone who uses USB debugging (adb) from switching it off;
- block installing apps (new games start on Game time; use the Play Store's parental controls so new apps need your OK);
- remove Shorts inside the YouTube app (the filter sees only site names, and Shorts use the same names as other YouTube videos);
- remove reels inside the Instagram app once the parent has allowed Instagram (same reason);
- filter apps that use their own encrypted DNS or fixed addresses, or see inside apps and pages;
- keep time limits on in Advanced Protection mode (Android 16), which switches off accessibility services that are not accessibility tools;
- close a video that keeps playing in picture-in-picture after its app left the screen (planned for 1.1).

Another VPN app replaces the filter unless Always-on VPN is on for RaiseSteady Guard; known VPN and proxy apps start Blocked.

No filter is perfect: stay close and talk with your child about what they see online. Made with AI, provided "as is" without any guarantee, support voluntary: see [About this project](#about-this-project).

**Install from GitHub:**
1. On the child's phone or tablet, open [Releases](../../releases) and download `raisesteady-guard-android-<version>.apk`. The release notes give its certificate SHA-256, to compare if you wish.
2. Open the file. Android asks to allow **Install unknown apps** for the browser or files app you used: allow it, go back and tap **Install**. (You can switch that permission off again afterwards.)
3. Open RaiseSteady Guard and follow the setup (about 5 minutes): the child's age, a PIN, the family DNS filter, then each Android permission with one plain sentence on why it is needed.
4. **Restricted setting:** Android 13 and later protect accessibility access for apps installed from a file. If the switch for RaiseSteady Guard in Accessibility is greyed out or says "Restricted setting", open Settings, Apps, RaiseSteady Guard (App info), tap the menu at the top right, then **Allow restricted settings**, and switch it on again. The setup step has an "Open App info" button for this.
5. For the strongest filter, switch on **Always-on VPN** and **Block connections without VPN** for RaiseSteady Guard in Settings, Network, VPN (the setup step opens it).

Remove: open the app, For the parent (PIN), Turn protection off; then Settings, Apps, RaiseSteady Guard, Uninstall.

## Remove

Windows: Settings, Apps, "RaiseSteady Guard", Uninstall. An administrator and the PIN are needed. Everything it set is removed, and settings that were there before are put back.

Linux: for now this needs one line in a terminal: `sudo apt remove raisesteady-guard` or `sudo dnf remove raisesteady-guard` (from the .tar.gz: `sudo /opt/raisesteady-guard/uninstall.sh`). Removing it from the App Center is not checked yet. An administrator is needed. Everything it set is removed; Firefox policies set by another tool are put back. One file can stay: where the app found a hidden copy of its shortcut in a home folder, it renamed that copy to `raisesteady-guard.desktop.hidden`, and the copy does nothing.

## Privacy

On Android, the same holds: the site filter runs on the device and looks only at site names; with the family DNS filter on, the names go to AdGuard DNS over an encrypted connection; minutes per app are kept on the device for 30 days, without site names.

This program does not send information to other networked systems unless the person installing or operating it chooses it, apart from the update check below, which is always on. The cases below, apart from updates, are offered when Guard is set up (on Linux they start with the install), and each can be switched off on the parent page:
- **Family DNS filter** (on unless the parent switches it off): the child's browsers look up site names through [AdGuard DNS](https://adguard-dns.io/en/privacy.html), a free public service. AdGuard sees the site names and your internet address, as any DNS service does. If AdGuard DNS cannot be reached (an outage, or a network that blocks it), sites do not open until it is back or a parent switches the filter off.
- **Chosen YouTube videos** in Focus mode come from the checked age list. Guard loads thumbnails from YouTube. To vary the choices, the browser remembers up to 144 recently offered video IDs for the session. It stores only the last offer date for the optional story limit.
- **After a recommended video ends**, Guard can use suggestions on that YouTube page. In regular Focus mode from age nine, Guard may request up to three public video pages from YouTube without account cookies or a referring page. YouTube can see the internet address and video IDs requested. Guard checks the source, age group, title, description, tags, duration, category and YouTube’s flags on the device. These checks can miss material in the video itself. Guard keeps autoplay off. For the checked age list alone, turn on screened mode. Children under nine always get suggestions from that list alone. Guard sends no recommendation data to RaiseSteady.
- **Updates** (always on, no switch; Windows, Linux and Android): about every 6 hours (on Windows and Linux also shortly after it starts) the program reads one small file, `update.json`, and its signature from this project's GitHub releases. When a newer version is there, it downloads that release file from GitHub, checks the signature, the size and the checksum, and installs it, so that fixes reach every installed copy. On Windows and Linux this happens without asking; on Android it waits on the parent page, behind the PIN, until a parent confirms it. Nothing about the family or the device is sent. GitHub (Microsoft) sees your internet address and the file asked for, as with any download. A file whose signature does not match our update key is never installed. Copies installed before this feature (up to 0.4.4 on Windows and Linux, 1.0.0 on Android) need one manual update first. The browser extensions are updated by their own stores.
- **News from RaiseSteady** is optional. When the parent opens the unlocked page with news on, Guard checks the existing announcements and the public blog index in English, Georgian or Russian. Successful reads are cached for six hours. Failures retain the last good articles and wait ten minutes before retrying. A request includes the language path. It contains no child activity, account token or cookies. The site and its network provider receive your internet address. Turn news off to stop future requests.

The optional maths tutor starts off. The browser sends skill names, practice outcomes and requests for the next exercise to the local desktop agent. The agent keeps up to seven calendar days of counts and first attempts per protected account, clearing stale records on startup and at the next daily cleanup. Equations and answers stay on the lesson page. There is no tutor network request beyond this computer. An adult using a family-pass build visits the separate family account page to provide a computer code. The preview needs no subscription.

The optional YouTube playback list starts off. If enabled, the extension tells the child on the new tab and in the popup. It samples visible playing videos on supported watch pages. Only the latest 20 distinct public IDs are kept in agent memory for the day. Switching off or restarting clears them. An account’s pending request can include a video ID and an optional note for up to seven days. A link opens YouTube only if you choose it. Activity cannot establish who was watching.

The audiobook player keeps one recording, file name and position in the browser profile. Anyone using that profile can listen. To remove the copy, use the parent controls under Family audiobook. A website receives a normal browser visit if you follow a link. The idea button opens an email draft you can edit. It attaches no account or activity data.

Other local records include minutes used per day, the names of sites visited (not full addresses), blocked pages, search words, game minutes and the apps that were closed, kept for 30 days, and the child's requests, kept for 7 days, all readable by administrators only. Search words are read from the address of a search result page only (never from the page), cut to 100 characters, at most 50 different ones a day; a parent can switch this off on the parent page, and then nothing is recorded. The child is told in the extension's window. The block lists are built into the extension, and pages are checked on the PC, never sent anywhere.

## Code signing policy

We plan to sign the Windows release files with SignPath Foundation's free certificate for open-source projects. Signing is not active yet: until it is, release files are unsigned.

Once active: Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- Committers and reviewers: [tengotengo23](https://github.com/tengotengo23) (project owner).
- Approvers: [tengotengo23](https://github.com/tengotengo23). Every signing request will be approved by hand.
- Only files built from this repository by its GitHub build will be signed.

## Licence

The code is under the [GNU General Public License v3.0](LICENSE). The block-list data keeps its own licences: see [SOURCES.md](SOURCES.md) and [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

The names "RaiseSteady" and "RaiseSteady Guard" are not covered by the licence: a changed version needs its own name.

## Build and change it

See [docs/DEVELOPING.md](docs/DEVELOPING.md).
